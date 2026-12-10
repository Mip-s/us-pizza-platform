# Modal apps (Python, serverless)

Source for the three apps that run on Modal and are called by the Worker. **The Worker build and CI ignore this
folder**: `scripts/build-all.mjs` and the CI matrix only list the six web apps, and wrangler only bundles what
`worker.js` imports. Changing files here changes nothing live until someone runs `modal deploy`.

| Folder | Modal app | What it does | Called by (Worker var -> secret) |
|---|---|---|---|
| [`review-setfit/`](review-setfit/) | `review-watcher-setfit` | SetFit review categories + sentiment | review: `SETFIT_API_URL` -> `SETFIT_API_KEY` |
| [`review-llm/`](review-llm/) | `review-watcher-llm` | Qwen LLM (vLLM, L40S GPU): weekly trends + fallback | review: `MODAL_LLM_URL` -> `MODAL_LLM_KEY` |
| [`exception-forecast/`](exception-forecast/) | `exception-forecast` | Chronos-2 sales forecast (CPU) | exception: `MODAL_URL` -> `EXCEPTION_API_KEY` |

The live copies run in Modal workspace `mip-s` (URLs in the root `wrangler.jsonc` vars). The code here is exactly
what is deployed there (copied 10/12/2026 from mip's PC).

## Moving to a company Modal workspace

```
pip install modal
modal setup                                   # sign in as the company workspace
# per app, see its README for the secret name
modal secret create <secret-name> <ENV_NAME>=<long random string>
cd modal/<app> && modal deploy modal_app.py   # prints the new URL
```

Then put each new URL in the root `wrangler.jsonc` vars (`SETFIT_API_URL`, `MODAL_LLM_URL`, `MODAL_URL`) and the
matching secret value on the Worker (`npx wrangler secret put SETFIT_API_KEY` etc.). The URL contains the
workspace name, so it **will** change.

**Watch out:** the trained SetFit models are not in git and not on any PC: they live only in the Modal Volume
`review-watcher-models` in workspace `mip-s`. Volumes do not move between workspaces, so copy them before the old
account goes away (see [`review-setfit/README.md`](review-setfit/README.md)). The LLM and Chronos-2 download their
public weights from Hugging Face by themselves.

Never commit keys, model weights, training data or sales exports (`.gitignore` here blocks the usual files).
