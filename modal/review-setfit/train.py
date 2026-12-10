"""
Trains a multi-label SetFit classifier for Review Watcher.

Categories: FOOD_QUALITY, SERVICE, DELIVERY, PRICE, CLEANLINESS, OTHER
(matches review_watcher.review_classifications.category)

Multi-label because one review can raise more than one issue at once
("food was cold and delivery was slow"), and classify.py inserts one
review_classifications row per category that clears the confidence threshold.

Base model is multilingual (paraphrase-multilingual-MiniLM-L12-v2) since
reviews mix English, Malay and Manglish.

Usage:
    pip install -r requirements.txt
    python make_seed_data.py   # writes training_data.csv
    python train.py            # writes ./review_watcher_model, 4 epochs by default
    python train.py --epochs 2 # faster iteration run while tweaking training data
"""
import argparse

import pandas as pd
from datasets import Dataset
from setfit import SetFitModel, Trainer, TrainingArguments

# 14/10: FOOD_SAFETY added (hair/insects/raw meat/spoiled/illness/allergic reaction/pests) — training_data_v2.csv.
# The order must match CATEGORIES in modal_app.py.
CATEGORIES = ["FOOD_QUALITY", "SERVICE", "DELIVERY", "PRICE", "CLEANLINESS", "OTHER", "FOOD_SAFETY"]
BASE_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
OUTPUT_DIR = "./review_watcher_model_v3"  # 15/10 (v2 kept)


def load_dataset(csv_path: str = "training_data_v3.csv") -> Dataset:
    df = pd.read_csv(csv_path)
    df["label"] = df[CATEGORIES].values.tolist()
    return Dataset.from_pandas(df[["text", "label"]])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--epochs", type=int, default=4,
        help="Lower (e.g. 2) for faster iteration while tweaking training_data.csv; "
             "use the default (4) or higher for a final/production run.",
    )
    parser.add_argument("--data", default="training_data_v3.csv")  # 15/10
    parser.add_argument("--out", default=OUTPUT_DIR)
    # 14/10: pairs per review. Without it SetFit builds ALL pairs (O(n²)): 334 rows took ~4 h on CPU.
    # 20 is SetFit's usual setting -> ~10k pairs per epoch, ~15-20 min per epoch on a laptop CPU.
    parser.add_argument("--iterations", type=int, default=20)
    # 16/10 (v4): try other base models; --val-split 0 = train on EVERY row (the holdout sets are the real test)
    parser.add_argument("--base", default=BASE_MODEL)
    parser.add_argument("--val-split", type=float, default=0.2)
    cli_args = parser.parse_args()

    dataset = load_dataset(cli_args.data)
    if cli_args.val_split > 0:
        split = dataset.train_test_split(test_size=cli_args.val_split, seed=42)
        train_ds, eval_ds = split["train"], split["test"]
    else:
        train_ds, eval_ds = dataset, None
    print(f"base {cli_args.base} | train {len(train_ds)} rows | eval {len(eval_ds) if eval_ds else 0}")

    model = SetFitModel.from_pretrained(
        cli_args.base,
        multi_target_strategy="one-vs-rest",
        labels=CATEGORIES,
    )

    args = TrainingArguments(
        batch_size=16,
        num_epochs=cli_args.epochs,
        num_iterations=cli_args.iterations,
        **({"evaluation_strategy": "epoch"} if eval_ds is not None else {}),
    )

    trainer = Trainer(
        model=model,
        args=args,
        train_dataset=train_ds,
        eval_dataset=eval_ds,
    )

    trainer.train()

    if eval_ds is not None:
        metrics = trainer.evaluate()
        print("Eval metrics:", metrics)

    model.save_pretrained(cli_args.out)
    print(f"Model saved to {cli_args.out}")

    # Sanity check on a few held-out style examples
    samples = [
        "Pizza sejuk dan rider lambat sangat.",
        "Great food, friendly staff, will come back!",
        "Toilet kotor dan mahal untuk portion sekecil ni.",
        "Ada rambut dalam pizza, geli betul",          # should be FOOD_SAFETY
        "Not raw at all, chicken cooked perfectly",   # should NOT be FOOD_SAFETY
    ]
    preds = model.predict_proba(samples)
    for text, probs in zip(samples, preds):
        scored = sorted(zip(CATEGORIES, probs.tolist()), key=lambda x: -x[1])
        print(text, "->", [f"{c}:{p:.2f}" for c, p in scored if p > 0.3])


if __name__ == "__main__":
    main()
