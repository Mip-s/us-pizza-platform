"""
16/10: trains the v4 SetFit models (category + sentiment) on training_data_v5.csv, on THREE base models in
parallel (one T4 each), and scores every test review (eval_texts_v4.json: holdout, holdout2, holdout3, holdout4,
realday, spot) with each, so they can be compared before anything goes live. v3 (train_modal.py) is kept.

  minilm  sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2   (same base as v3: shows the data's effect)
  mpnet   sentence-transformers/paraphrase-multilingual-mpnet-base-v2  (bigger sibling, same 50+ languages)
  labse   sentence-transformers/LaBSE                                  (built for 100+ languages incl. Malay, Tamil)

v4 trains on EVERY row (--val-split 0): the holdout sets are the real test, and v3's 15-20% validation split
threw away training examples.

    modal run train_modal_v4.py                 # all three  -> v5_scores_minilm.json, v5_scores_mpnet.json, v5_scores_labse.json
    modal run train_modal_v4.py --only mpnet    # just one
    (then, only after comparing)  point CAT_MODEL / SENT_MODEL in modal_app.py at the winner and `modal deploy modal_app.py`

Models are saved to the Modal volume "review-watcher-models" as review_watcher_model_v5_<key> and
review_watcher_sentiment_model_v5_<key>. Roughly 10-40 min per model on a T4 (well under US$1 for all three).
"""
import json
import pathlib

import modal

app = modal.App("review-watcher-train-v5")
vol = modal.Volume.from_name("review-watcher-models", create_if_missing=True)

HERE = pathlib.Path(__file__).parent
image = (
    modal.Image.debian_slim(python_version="3.11")
    # SAME pinned versions as train_modal.py / modal_app.py (the classifier head is a pickled scikit-learn model)
    .pip_install(
        "setfit==1.2.0",
        "sentence-transformers==6.1.0",
        "transformers==5.19.0",
        "torch==2.9.0",
        "scikit-learn==1.9.1",
        "datasets==5.1.0",
        "pandas>=2.0.0",
    )
    .add_local_file(HERE / "training_data_v5.csv", "/root/setfit/training_data_v5.csv")
    .add_local_file(HERE / "train.py", "/root/setfit/train.py")
    .add_local_file(HERE / "train_sentiment.py", "/root/setfit/train_sentiment.py")
    .add_local_file(HERE / "eval_texts_v4.json", "/root/setfit/eval_texts_v4.json")
)

BASES = {
    "minilm": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
    "mpnet": "sentence-transformers/paraphrase-multilingual-mpnet-base-v2",
    "labse": "sentence-transformers/LaBSE",
}
CATEGORIES = ["FOOD_QUALITY", "SERVICE", "DELIVERY", "PRICE", "CLEANLINESS", "OTHER", "FOOD_SAFETY"]
SENTIMENT_LABELS = ["negative", "neutral", "positive"]  # class_encode_column() = alphabetical


@app.function(image=image, gpu="T4", volumes={"/models": vol}, timeout=3 * 3600)
def train_and_score(key: str):
    import subprocess

    from setfit import SetFitModel

    base = BASES[key]
    cat_dir = f"/models/review_watcher_model_v5_{key}"
    sent_dir = f"/models/review_watcher_sentiment_model_v5_{key}"
    work = "/root/setfit"
    common = ["--data", "training_data_v5.csv", "--base", base, "--val-split", "0"]
    subprocess.run(["python", "train.py", *common, "--out", cat_dir], cwd=work, check=True)
    subprocess.run(["python", "train_sentiment.py", *common, "--out", sent_dir], cwd=work, check=True)
    vol.commit()

    cat = SetFitModel.from_pretrained(cat_dir)
    sent = SetFitModel.from_pretrained(sent_dir)
    names = list(getattr(sent, "labels", None) or SENTIMENT_LABELS)
    rows = json.load(open(f"{work}/eval_texts_v4.json", encoding="utf-8"))
    texts = [r["comment"] for r in rows]
    cp, sp = cat.predict_proba(texts), sent.predict_proba(texts)
    for r, c, s in zip(rows, cp, sp):
        c, s = [float(x) for x in c.tolist()], [float(x) for x in s.tolist()]
        r["scores"] = dict(zip(CATEGORIES, c))
        r["sentiment_scores"] = dict(zip(names, s))
        r["sentiment"] = names[max(range(len(s)), key=lambda j: s[j])]
    return key, rows


@app.local_entrypoint()
def main(only: str = ""):
    keys = [k for k in BASES if not only or k == only]
    if not keys:
        raise SystemExit(f"--only must be one of {list(BASES)}")
    for key, rows in train_and_score.map(keys):
        out = HERE / f"v5_scores_{key}.json"
        out.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"[{key}] saved {len(rows)} scored reviews to {out.name}")
        for r in rows:
            if r["set"] == "spot":
                print(f'  {r["comment"][:40]:40}  {r["sentiment"]:8}  food_safety={r["scores"]["FOOD_SAFETY"]:.2f}')
