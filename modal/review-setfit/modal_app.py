"""
Serves BOTH Review Watcher SetFit models as one serverless API on Modal:
  - category model  (multi-label: FOOD_QUALITY, SERVICE, DELIVERY, PRICE, CLEANLINESS, OTHER)
  - sentiment model (single-label: negative / neutral / positive)

Both load once per container (@modal.enter), so one request = one cold start at most, and the
idle "keep warm" time is shared — about the same Modal cost as running one model.

Called by the review-watcher Cloudflare Worker every 5 minutes with a batch of texts.
Request:  POST {"texts": ["..."], "api_key": "<SETFIT_API_KEY>"}   (header X-API-Key also accepted)
Response: {"results": [{"text", "categories", "scores", "sentiment", "sentiment_scores"}]}

Setup (one-time):
  pip install modal
  modal setup
  modal secret create setfit-api-key SETFIT_API_KEY=<your-shared-secret>

Deploy (URL stays the same as before — same app/class/method names):
  modal deploy modal_app.py

Handover to the company: push both model folders to a private Hugging Face Hub repo and replace the
two add_local_dir lines with SetFitModel.from_pretrained("<org>/<repo>") so deploys don't depend on
this laptop's D: drive.
"""

import modal

app = modal.App("review-watcher-setfit")

MODEL_DIR = r"D:\USPIZZA\Review\review_watcher_setfit"

image = (
    modal.Image.debian_slim(python_version="3.11")
    # 15/10: pinned to the same versions train_modal.py trains with (pickled scikit-learn head must match).
    # The old pins (setfit>=1.1.0, torch 2.5.1) only worked from Modal's image cache: a fresh build pulls
    # transformers 5.x, which needs torch 2.6+.
    .pip_install(
        "fastapi==0.115.0",
        "setfit==1.2.0",
        "sentence-transformers==6.1.0",
        "transformers==5.19.0",
        "torch==2.9.0",
        "scikit-learn==1.9.1",
    )
    # 14/10: v2 models were uploaded from D:\ (add_local_dir). To go back to v2, put these back and the
    # from_pretrained() paths below to "/model" and "/sentiment_model":
    # .add_local_dir(MODEL_DIR + r"\review_watcher_model_v2", remote_path="/model")
    # .add_local_dir(MODEL_DIR + r"\review_watcher_sentiment_model_v2", remote_path="/sentiment_model")
)

# 15/10: v3 models (short praise/slang, calm food-safety reports) are trained on Modal by train_modal.py
# and stay in this volume: nothing uploaded from the laptop on deploy.
models_vol = modal.Volume.from_name("review-watcher-models")
# 16/10: v4 MiniLM (train_modal_v4.py: 700 rows, trained on every row; compare_v4.py: sentiment vs AI 73% -> 77%,
# food-safety ranking 0.908 -> 0.923, safe with the gate's food-safety threshold at 0.5). To go back: the v3 paths.
# 3/11: v5 MiniLM (add_v5.py, +133 rows): SetFit-alone holdout4 critical recall 32% -> 69%, accuracy 72% -> 75.5%, false critical alerts 10 -> 22. Rollback: the v4 paths below.
CAT_MODEL = "/models/review_watcher_model_v5_minilm"
SENT_MODEL = "/models/review_watcher_sentiment_model_v5_minilm"
# CAT_MODEL = "/models/review_watcher_model_v4_minilm"
# SENT_MODEL = "/models/review_watcher_sentiment_model_v4_minilm"
# CAT_MODEL = "/models/review_watcher_model_v3"
# SENT_MODEL = "/models/review_watcher_sentiment_model_v3"

CATEGORIES = ["FOOD_QUALITY", "SERVICE", "DELIVERY", "PRICE", "CLEANLINESS", "OTHER", "FOOD_SAFETY"]  # same order as train.py
THRESHOLD = 0.5

# train_sentiment.py used datasets' class_encode_column(), which numbers the labels in
# ALPHABETICAL order -> 0 = negative, 1 = neutral, 2 = positive. The saved model has no label
# names (config_setfit.json "labels": null), so we map the numbers here.
SENTIMENT_LABELS = ["negative", "neutral", "positive"]


def _row(values):
    return [float(v) for v in (values.tolist() if hasattr(values, "tolist") else values)]


@app.cls(
    image=image,
    secrets=[modal.Secret.from_name("setfit-api-key")],
    scaledown_window=300,
    memory=3072,  # two ~0.5 GB models + torch
    volumes={"/models": models_vol},
)
class Classifier:
    @modal.enter()
    def load_models(self):
        from setfit import SetFitModel

        self.model = SetFitModel.from_pretrained(CAT_MODEL)
        self.sentiment_model = SetFitModel.from_pretrained(SENT_MODEL)
        names = getattr(self.sentiment_model, "labels", None)
        self.sentiment_names = list(names) if names else SENTIMENT_LABELS

    @modal.fastapi_endpoint(method="POST")
    def predict(self, payload: dict, x_api_key: str = ""):
        import os
        from fastapi import HTTPException

        key = payload.get("api_key", x_api_key)
        if key != os.environ["SETFIT_API_KEY"]:
            raise HTTPException(status_code=401, detail="invalid or missing X-API-Key")

        texts = payload.get("texts", [])
        if not texts or not isinstance(texts, list):
            raise HTTPException(status_code=400, detail="texts must be a non-empty list")
        if len(texts) > 100:
            raise HTTPException(status_code=400, detail="at most 100 texts per request")

        cat_probs = self.model.predict_proba(texts)
        sent_probs = self.sentiment_model.predict_proba(texts)

        results = []
        for text, crow, srow in zip(texts, cat_probs, sent_probs):
            crow, srow = _row(crow), _row(srow)
            scores = {cat: crow[i] for i, cat in enumerate(CATEGORIES)}
            labels = [c for c, s in scores.items() if s >= THRESHOLD] or ["OTHER"]
            best = max(range(len(srow)), key=lambda j: srow[j])
            results.append(
                {
                    "text": text,
                    "categories": labels,
                    "scores": scores,
                    "sentiment": str(self.sentiment_names[best]),
                    "sentiment_scores": {str(self.sentiment_names[j]): srow[j] for j in range(len(srow))},
                }
            )
        return {"results": results}
