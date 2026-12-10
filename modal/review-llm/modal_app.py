"""
US Pizza — LLM for the Review Watcher weekly AI suggested fixes (and later other ops summaries).

vLLM OpenAI-compatible server on Modal, scaled to zero:
  - GPU: L40S (48 GB) — fits Qwen 35B-A3B FP8 (~35 GB). No auto-upgrade to H200.
  - min containers 0 (Modal default) + scaledown after 2 min idle -> you only pay while the weekly job runs.
  - Model weights cached on a Modal Volume -> later cold starts load from the Volume (~1-2 min), no re-download.
  - Auth: vLLM --api-key; callers send "Authorization: Bearer <LLM_API_KEY>" (the Worker's MODAL_LLM_KEY).

One-time setup (PowerShell, in this folder):
  modal secret create review-llm-api-key LLM_API_KEY=<a long random string>
  modal deploy modal_app.py
The deploy prints the URL, e.g. https://mip-s--review-watcher-llm-serve.modal.run
"""
import os
import subprocess

import modal

# Any vLLM-supported Hugging Face model. FP8 35B-A3B: ~3B active params -> fast, fits one L40S.
MODEL = "Qwen/Qwen3.6-35B-A3B-FP8"
GPU = "L40S"  # "H100!" if L40S runs out of memory ("!" = never auto-upgraded to H200)
PORT = 8000
MAX_MODEL_LEN = 8192  # prompts here are ~1-2k tokens; smaller context = less GPU memory
MAX_NUM_SEQS = 16  # requests handled at once (Worker sends max 6); vLLM's default 256 doesn't fit on an L40S

app = modal.App("review-watcher-llm")

image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("vllm", "huggingface-hub")
    .env({
        "HF_XET_HIGH_PERFORMANCE": "1",
        "HF_HOME": "/cache/hf",
        # FlashInfer's sampler compiles CUDA code on first use and needs nvcc, which this slim image
        # doesn't have (crash: "Could not find nvcc"). Use vLLM's built-in PyTorch sampler instead.
        "VLLM_USE_FLASHINFER_SAMPLER": "0",
    })
)

hf_cache = modal.Volume.from_name("review-llm-hf-cache", create_if_missing=True)
vllm_cache = modal.Volume.from_name("review-llm-vllm-cache", create_if_missing=True)


@app.function(
    image=image,
    gpu=GPU,
    scaledown_window=2 * 60,  # shut the GPU down after 2 min without requests
    timeout=15 * 60,
    volumes={"/cache/hf": hf_cache, "/root/.cache/vllm": vllm_cache},
    secrets=[modal.Secret.from_name("review-llm-api-key")],
    # min_containers is 0 by default: nothing runs (or bills) between jobs
)
@modal.concurrent(max_inputs=16)  # one container handles the Worker's 6 parallel requests
@modal.web_server(port=PORT, startup_timeout=10 * 60)  # requests wait while the model loads
def serve():
    cmd = [
        "vllm", "serve", MODEL,
        "--served-model-name", MODEL,
        "--host", "0.0.0.0",
        "--port", str(PORT),
        "--api-key", os.environ["LLM_API_KEY"],
        "--max-model-len", str(MAX_MODEL_LEN),
        "--gpu-memory-utilization", "0.92",
        "--max-num-seqs", str(MAX_NUM_SEQS),
        # text only: skip the image/video part of the model (saves GPU memory and ~25 s of startup)
        "--limit-mm-per-prompt", '{"image": 0, "video": 0}',
        # 14/10: --enforce-eager removed. It skipped torch.compile + CUDA graphs (faster cold start) but made replies
        # ~3x slower (measured 11.6 tokens/s) — too slow now that single reviews are AI-checked. The compile cache is
        # kept on the review-llm-vllm-cache Volume, so only the first start after a deploy pays the full compile time.
        # read the weights from the Volume in bulk (vLLM's own tip for Modal's 9P filesystem)
        "--safetensors-load-strategy", "prefetch",
    ]
    subprocess.Popen(cmd)
