"""Reading the Codemax/FeedMe "Sales Summary Listing" export (outlet x business date) into a table.

load_sales(folder) -> DataFrame[outlet, date, gross, discount, net, tx, guests]  (MFM outlets left out, like the hub)
Outlet names are as printed in the report ("001-US Pizza Kelana Jaya"). The codes in this report are NOT the hub's
FeedMe codes (here 002 = Kota Warisan, in the hub 002 = Ampang): match outlets by name, not by code.
"""
import datetime as dt
import glob
import os

import numpy as np
import openpyxl
import pandas as pd

# Malaysian public holidays that move sales (add more as the data grows)
HOLIDAYS = {
    dt.date(2026, 6, 1), dt.date(2026, 5, 27), dt.date(2026, 6, 17),  # Agong's birthday, Hari Raya Haji, Awal Muharram
    dt.date(2026, 8, 25), dt.date(2026, 8, 31), dt.date(2026, 9, 16),  # Maulidur Rasul, Merdeka, Malaysia Day
    dt.date(2026, 11, 8), dt.date(2026, 12, 25),                       # Deepavali, Christmas
}


def _rows(path):
    ws = openpyxl.load_workbook(path, read_only=True, data_only=True).active
    outlet = None
    for r in ws.iter_rows(values_only=True):
        if isinstance(r[0], str) and r[0].startswith('Outlet:'):
            outlet = r[0][len('Outlet:'):].strip()
        elif outlet and isinstance(r[1], dt.datetime):
            yield dict(outlet=outlet, date=r[1].date(), gross=r[2], discount=r[3], net=r[4], tx=r[12], guests=r[13])


def load_sales(folder):
    files = sorted(glob.glob(os.path.join(folder, 'SalesSummary_*.xlsx')))
    if not files:
        raise SystemExit(f'no SalesSummary_*.xlsx in {folder}')
    df = pd.DataFrame([r for f in files for r in _rows(f)])
    df = df.drop_duplicates(['outlet', 'date'], keep='last')
    df = df[~df.outlet.str.contains(r'^\w+M-|Manhattan', regex=True)]
    df['date'] = pd.to_datetime(df.date)
    return df.sort_values(['outlet', 'date']).reset_index(drop=True)


def covariates(dates):
    """Known-in-advance calendar inputs for the model (same for every outlet)."""
    d = pd.DatetimeIndex(dates)
    return pd.DataFrame({
        'payday': ((d.day >= 25) | (d.day <= 2)).astype(float),
        'holiday': np.array([x.date() in HOLIDAYS for x in d], dtype=float),
        'weekend': (d.weekday >= 5).astype(float),
    })


def weekday_baseline(hist, outlets, dates):
    """Fallback 'B': the outlet's median day x how all outlets move by weekday (log scale). -> {(outlet, date): value}"""
    h = hist[hist.net > 0]
    y = np.log(h.net)
    lvl = y.groupby(h.outlet).median()
    dowf = (y - h.outlet.map(lvl)).groupby(h.date.dt.weekday).median()
    return {(o, d): float(np.exp(lvl[o] + dowf.get(d.weekday(), 0.0))) for o in outlets if o in lvl for d in dates}
