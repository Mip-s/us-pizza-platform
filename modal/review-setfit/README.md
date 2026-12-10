# review-setfit: Review Watcher categories + sentiment (SetFit)

Two small SetFit models (multilingual MiniLM, English / Malay / Manglish) served as one CPU endpoint:

- category model, multi-label: `FOOD_QUALITY, SERVICE, DELIVERY, PRICE, CLEANLINESS, OTHER, FOOD_SAFETY`
- sentiment model: `negative / neutral / positive`

Live model: **v5 MiniLM** (`/models/review_watcher_model_v5_minilm` and `/models/review_watcher_sentiment_model_v5_minilm`
on the Modal Volume `review-watcher-models`). Rollback paths to v4/v3 are commented in `modal_app.py`.

## Who calls it

`review/worker/classify.js`: `POST {SETFIT_API_URL}` with header `X-API-Key: SETFIT_API_KEY` and body
`{"texts": [...], "api_key": "..."}` (max 100 texts) -> `{"results": [{"text", "categories", "scores", "sentiment", "sentiment_scores"}]}`.
Today: `https://mip-s--review-watcher-setfit-classifier-predict.modal.run`.

## Deploy

```
modal secret create setfit-api-key SETFIT_API_KEY=<long random string>   # same value as the Worker secret SETFIT_API_KEY
modal deploy modal_app.py
```

| Modal secret | Env var | Worker secret with the same value |
|---|---|---|
| `setfit-api-key` | `SETFIT_API_KEY` | `SETFIT_API_KEY` |

## Models (not in git): copy them before the old workspace closes

The deploy reads the models from the Volume `review-watcher-models`; nothing is uploaded from a PC. To move them:

```
# signed in to the OLD workspace (mip-s)
modal volume get review-watcher-models review_watcher_model_v5_minilm ./models/
modal volume get review-watcher-models review_watcher_sentiment_model_v5_minilm ./models/
# signed in to the NEW workspace
modal volume create review-watcher-models
modal volume put review-watcher-models ./models/review_watcher_model_v5_minilm /review_watcher_model_v5_minilm
modal volume put review-watcher-models ./models/review_watcher_sentiment_model_v5_minilm /review_watcher_sentiment_model_v5_minilm
```

(Or retrain on the new workspace, see below.)

## Retraining

- `train.py` (categories) and `train_sentiment.py` (sentiment): the SetFit training scripts.
- `train_modal_v5.py`: runs both on a Modal T4 for three base models and writes `v5_scores_<key>.json` to compare;
  `modal run train_modal_v5.py --only minilm`. It needs `training_data_v5.csv` and `eval_texts_v4.json` next to it.
  Those files are review data and are **not in git** (they are in `D:\USPIZZA\Review\review_watcher_setfit` on mip's
  PC): hand them over separately.
- Library versions are pinned in the Modal images and must stay the same between training and serving (the
  classifier head is a pickled scikit-learn model).
