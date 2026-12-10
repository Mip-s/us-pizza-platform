"""
Trains a single-label SetFit sentiment classifier (positive/negative/neutral),
separate from your category model, using the same base embedding model for
Malay/English/Manglish coverage.

Usage:
    python train_sentiment.py --epochs 4   (14/10 defaults: training_data_v2.csv -> review_watcher_sentiment_model_v2)

Expects a CSV with at least: text, sentiment
(the extra category / review_flag columns from labeling are ignored)
"""
import argparse
import csv

from datasets import Dataset
from setfit import SetFitModel, Trainer, TrainingArguments

BASE_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"


def load_data(path):
    texts, labels = [], []
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            text = (row.get("text") or "").strip()
            sentiment = (row.get("sentiment") or "").strip()
            if not text or not sentiment:
                continue
            texts.append(text)
            labels.append(sentiment)
    return Dataset.from_dict({"text": texts, "label": labels})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="training_data_v3.csv")  # 15/10: + short praise, calm food-safety reports
    ap.add_argument("--out", default="review_watcher_sentiment_model_v3")  # v2 kept
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--iterations", type=int, default=20)  # 14/10: pairs per review (all pairs = hours on CPU)
    ap.add_argument("--val-split", type=float, default=0.15)  # 16/10 (v4): 0 = train on every row
    ap.add_argument("--base", default=BASE_MODEL)  # 16/10 (v4): try other base models
    args = ap.parse_args()

    ds = load_data(args.data)
    ds = ds.class_encode_column("label")
    if args.val_split > 0:
        split = ds.train_test_split(test_size=args.val_split, seed=42, stratify_by_column="label")
        train_ds, eval_ds = split["train"], split["test"]
    else:
        train_ds, eval_ds = ds, None

    print(f"base {args.base} | Train: {len(train_ds)} rows | Eval: {len(eval_ds) if eval_ds else 0} rows")

    model = SetFitModel.from_pretrained(args.base)

    trainer = Trainer(
        model=model,
        args=TrainingArguments(
            batch_size=8,
            num_epochs=args.epochs,
            num_iterations=args.iterations,
        ),
        train_dataset=train_ds,
        eval_dataset=eval_ds,
    )

    trainer.train()
    if eval_ds is not None:
        metrics = trainer.evaluate()
        print("Eval metrics:", metrics)

    model.save_pretrained(args.out)
    print(f"Saved sentiment model to {args.out}")


if __name__ == "__main__":
    main()
