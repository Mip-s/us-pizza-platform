"""Exception Agent: Chronos-2 (Amazon, Apache 2.0) sales forecasting as a serverless API on Modal.

Given each outlet's recent daily net sales, it says what a normal day would look like (median + range). The Exception
Agent flags an outlet-day whose real sales are far below that.

API   POST <url>
      {"api_key": "<EXCEPTION_API_KEY>", "series":[{"id": "001-US Pizza Kelana Jaya", "dates": ["2026-09-01", ...], "values": [1662.04, ...]}],
       "horizon": 1}
  ->  {"forecasts": [{"id", "date", "p10", "p50", "p90"}]}
      Missing days inside a series are allowed (send only the days you have). Calendar inputs (payday, public holiday,
      weekend; salesdata.covariates) are added here for both the history and the forecast days.

Setup (once, on the PC with Modal set up):
  pip install modal pandas openpyxl
  modal secret create exception-api-key EXCEPTION_API_KEY=<a long random string>
Deploy:      modal deploy modal_app.py
Backtest:    modal run modal_app.py      (reads data/SalesSummary_*.xlsx on this PC; writes out/)
Endpoints:   forecast  (next days for each series)   expect  (what each past day should have been: the Exception Agent)

Runs on CPU (Chronos-2 is ~120M parameters): no GPU cost; the container sleeps after 5 idle minutes.
"""
import os
import modal

app = modal.App("exception-forecast")
MODEL_ID = "amazon/chronos-2"


def _download():
    from chronos import Chronos2Pipeline
    Chronos2Pipeline.from_pretrained(MODEL_ID, device_map="cpu")  # cached in the image


image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install("torch==2.9.0", index_url="https://download.pytorch.org/whl/cpu")
    .pip_install("chronos-forecasting==2.3.2", "pandas==2.3.3", "numpy<3", "openpyxl==3.1.5", "fastapi[standard]==0.115.0")
    .run_function(_download)
    .add_local_python_source("salesdata")
)


@app.cls(image=image, secrets=[modal.Secret.from_name("exception-api-key")], cpu=4.0, memory=4096, scaledown_window=300)
class Forecaster:
    @modal.enter()
    def load(self):
        import torch
        from chronos import Chronos2Pipeline
        torch.set_num_threads(4)
        self.pipe = Chronos2Pipeline.from_pretrained(MODEL_ID, device_map="cpu")

    @modal.method()
    def predict(self, series, horizon=1):
        return self._predict(series, horizon)

    @modal.fastapi_endpoint(method="POST")
    def forecast(self, body: dict):
        from fastapi import HTTPException
        key = os.environ.get("EXCEPTION_API_KEY", "")
        if not key or body.get("api_key") != key:
            raise HTTPException(status_code=401, detail="bad api key")
        horizon = max(1, min(int(body.get("horizon", 1)), 14))
        return {"forecasts": self._predict(body.get("series", []), horizon)}

    @modal.fastapi_endpoint(method="POST")
    def expect(self, body: dict):
        """What each outlet's sales should have been on each of `days`, judged only from the days before it.
        {"api_key", "series": [{"id", "dates", "values"}], "days": ["2026-10-20", ...]}  (max 31 days)
        -> {"expected": [{"id", "date", "p10", "p50", "p90"}]}   outlets with < 14 days of sales in the 90 days
        before a day, or no sale in the 14 days before it, are left out (the Worker uses its weekday baseline)."""
        from fastapi import HTTPException
        key = os.environ.get("EXCEPTION_API_KEY", "")
        if not key or body.get("api_key") != key:
            raise HTTPException(status_code=401, detail="bad api key")
        return {"expected": self._expect(body.get("series", []), list(body.get("days", []))[:31])}

    def _expect(self, series, days):
        import warnings
        import pandas as pd
        warnings.filterwarnings("ignore", category=DeprecationWarning)
        out = []
        for day in sorted(set(days)):
            d = pd.Timestamp(day)
            ctx, gaps = [], []
            for s in series:
                obs = pd.Series(s["values"], index=pd.to_datetime(s["dates"]), dtype=float)
                obs = obs[(obs.index < d) & (obs.index >= d - pd.Timedelta(days=90)) & (obs > 0)]
                if len(obs) < 14 or (d - obs.index.max()).days > 14:
                    continue
                gaps.append((d - obs.index.max()).days)
                ctx.append({"id": s["id"], "dates": [str(x.date()) for x in obs.index], "values": [float(v) for v in obs.values]})
            if not ctx:
                continue
            # one forecast for all outlets: far enough ahead to reach `day` for the outlet whose last sale is oldest
            for f in self._predict(ctx, max(gaps)):
                if f["date"] == str(d.date()):
                    out.append(f)
        return out

    def _predict(self, series, horizon):
        import pandas as pd
        from salesdata import covariates

        hist, fut = [], []
        for s in series:
            if not s["values"]:
                continue
            obs = pd.Series(s["values"], index=pd.to_datetime(s["dates"]), dtype=float).sort_index()
            obs = obs[~obs.index.duplicated(keep="last")]
            days = pd.date_range(obs.index.min(), obs.index.max(), freq="D")
            h = pd.DataFrame({"item_id": s["id"], "timestamp": days, "target": obs.reindex(days).values})  # NaN = no data that day
            hist.append(pd.concat([h, covariates(days)], axis=1))
            fdays = pd.date_range(days[-1], periods=horizon + 1, freq="D")[1:]
            fut.append(pd.concat([pd.DataFrame({"item_id": s["id"], "timestamp": fdays}), covariates(fdays)], axis=1))
        if not hist:
            return []
        out = self.pipe.predict_df(pd.concat(hist, ignore_index=True), future_df=pd.concat(fut, ignore_index=True),
                                   prediction_length=horizon, quantile_levels=[0.1, 0.5, 0.9], freq="D")
        col = lambda q: next(c for c in out.columns if str(c) in (str(q), f"{q:.1f}"))
        return [{"id": r["item_id"], "date": str(pd.Timestamp(r["timestamp"]).date()),
                 "p10": max(float(r[col(0.1)]), 0.0), "p50": max(float(r[col(0.5)]), 0.0), "p90": max(float(r[col(0.9)]), 0.0)}
                for _, r in out.iterrows()]


@app.local_entrypoint()
def backtest(test_days: int = 7, flag_below: float = 0.5):
    """Same test as before (predict the last week from the days before it), Chronos-2 vs the weekday baseline,
    then flag every day of the data that is < flag_below of what Chronos-2 expected from the days before it."""
    import numpy as np
    import pandas as pd
    from salesdata import load_sales, weekday_baseline

    here = os.path.dirname(os.path.abspath(__file__))
    df = load_sales(os.path.join(here, "data"))
    df = df[df.net > 0]
    last = df.date.max()
    f = Forecaster()

    def run(cut, horizon):
        hist = df[df.date < cut]
        series = [{"id": o, "dates": [str(d.date()) for d in g.date], "values": [float(v) for v in g.net]}
                  for o, g in hist.groupby("outlet") if len(g) >= 14]
        return pd.DataFrame(f.predict.remote(series, horizon)), hist

    # 1) backtest on the last test_days days
    cut = last - pd.Timedelta(days=test_days - 1)
    fc, hist = run(cut, test_days)
    fc["date"] = pd.to_datetime(fc.date)
    truth = df[df.date >= cut].rename(columns={"outlet": "id"})[["id", "date", "net"]]
    j = truth.merge(fc, on=["id", "date"])
    base = weekday_baseline(hist, j.id.unique(), pd.date_range(cut, last))
    j["B"] = [base.get((o, d)) for o, d in zip(j.id, j.date)]
    lines = [f"backtest: {j.id.nunique()} outlets, predicted {cut.date()}..{last.date()} from the days before", "",
             "model                       median error   within 20%   within 40%"]
    for name, col in [("B outlet x weekday", "B"), ("Chronos-2", "p50")]:
        ape = (j[col] - j.net).abs() / j.net
        lines.append(f"{name:27} {ape.median()*100:9.1f}%   {(ape<=.2).mean()*100:8.0f}%   {(ape<=.4).mean()*100:8.0f}%")
    inside = ((j.net >= j.p10) & (j.net <= j.p90)).mean()
    lines.append(f"\nChronos-2 range p10..p90 contained the real sales on {inside*100:.0f}% of outlet-days (ideal: 80%)")

    # 2) flags: every day from day 15 on, each judged by a 1-day forecast from only the days before it
    flags = []
    for d in pd.date_range(df.date.min() + pd.Timedelta(days=14), last):
        fc1, _ = run(d, 1)
        if fc1.empty:
            continue
        fc1["date"] = pd.to_datetime(fc1.date)
        k = df[df.date == d].rename(columns={"outlet": "id"}).merge(fc1, on=["id", "date"])
        for r in k[k.net < flag_below * k.p50].itertuples():
            flags.append(dict(outlet=r.id, date=r.date.date(), net_sales=round(r.net, 2), expected=round(r.p50, 2),
                              usual_low=round(r.p10, 2), pct_of_expected=round(100 * r.net / r.p50), bills=r.tx))
    lines.append(f"exception days (< {int(flag_below*100)}% of the Chronos-2 expectation, from day 15): {len(flags)}")
    os.makedirs(os.path.join(here, "out"), exist_ok=True)
    pd.DataFrame(flags).to_csv(os.path.join(here, "out", "flags_chronos2.csv"), index=False)
    open(os.path.join(here, "out", "backtest_chronos2.txt"), "w").write("\n".join(lines) + "\n")
    print("\n".join(lines))
