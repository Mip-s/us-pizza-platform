# review-llm: Review Watcher LLM (vLLM on Modal)

OpenAI-compatible vLLM server running `Qwen/Qwen3.6-35B-A3B-FP8` on one L40S GPU, scaled to zero (shuts down after
2 min idle, so it only bills while used). Weights download from Hugging Face once into the Volume
`review-llm-hf-cache`; the compile cache is in `review-llm-vllm-cache` (both created on first deploy).

## Who calls it

`review/worker/llm.js`: weekly AI trends/suggested fixes (`TRENDS_LLM_PROVIDER=modal`) and fallback when Workers AI
fails (`LLM_FALLBACK=modal`). `POST {MODAL_LLM_URL}/v1/chat/completions` with `Authorization: Bearer MODAL_LLM_KEY`,
model `MODAL_LLM_MODEL`. Today: `https://mip-s--review-watcher-llm-serve.modal.run`.

## Deploy

```
modal secret create review-llm-api-key LLM_API_KEY=<long random string>   # same value as the Worker secret MODAL_LLM_KEY
modal deploy modal_app.py
```

| Modal secret | Env var | Worker secret with the same value |
|---|---|---|
| `review-llm-api-key` | `LLM_API_KEY` | `MODAL_LLM_KEY` |

Test after deploy (Windows PowerShell): `$env:LLM_API_KEY="..."; .\test_llm.ps1` (edit `$Url` in the script to the
new URL first). The first cold start downloads ~35 GB and takes several minutes.

## Change model / GPU

Edit `MODEL` / `GPU` at the top of `modal_app.py` and deploy again; also update `MODAL_LLM_MODEL` in the root
`wrangler.jsonc`. If L40S runs out of memory use `GPU = "H100!"` (the `!` stops Modal upgrading it to an H200).
