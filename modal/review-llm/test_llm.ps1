# Test the Review Watcher LLM on Modal (wakes it, then asks one sample question like the weekly job).
#
# Usage (PowerShell, in this folder):
#   .\test_llm.ps1                      -> asks for the key (wk-....ws-...)
#   $env:LLM_API_KEY="wk-....ws-..."; .\test_llm.ps1
# If Windows blocks the script:  powershell -ExecutionPolicy Bypass -File .\test_llm.ps1

$Url   = "https://mip-s--review-watcher-llm-serve.modal.run"
$Model = "Qwen/Qwen3.6-35B-A3B-FP8"

$Key = $env:LLM_API_KEY
if (-not $Key) { $Key = Read-Host "LLM_API_KEY (wk-....ws-...)" }
$Headers = @{ Authorization = "Bearer $Key" }

# 1) Wake up + wait until the model is loaded (cold start can take a few minutes)
Write-Host "`n[1/2] Waking the endpoint (cold start can take 2-6 min)..." -ForegroundColor Cyan
$sw = [Diagnostics.Stopwatch]::StartNew()
try {
    $models = Invoke-RestMethod -Uri "$Url/v1/models" -Headers $Headers -TimeoutSec 900
    Write-Host ("Ready after {0:N0} s. Model: {1}" -f $sw.Elapsed.TotalSeconds, $models.data[0].id) -ForegroundColor Green
} catch {
    Write-Host ("Failed after {0:N0} s: {1}" -f $sw.Elapsed.TotalSeconds, $_.Exception.Message) -ForegroundColor Red
    Write-Host "401 = wrong key. 5xx / timeout = check: modal app logs review-watcher-llm"
    exit 1
}

# 2) One sample outlet, same prompt style as the Worker (thinking off)
Write-Host "`n[2/2] Sample weekly-fix request..." -ForegroundColor Cyan
$system = @"
You are an operations advisor for US Pizza, a pizza restaurant chain in Malaysia and Singapore.
You get several outlets, each with its customer complaint reviews from one week. Reviews may be in English, Malay or Manglish.
For EVERY outlet, write:
- summary: one sentence in English (max 30 words) naming the main recurring problem(s) customers describe.
- fix: 1-2 concrete actions the outlet manager can do this week (max 45 words), in English.
Base each outlet only on its own reviews. Do not invent details, names or numbers.
Reply with ONLY a JSON object, no other text:
{"outlets": [{"code": "<outlet code>", "summary": "...", "fix": "..."}]}
"@
$user = @"
1 outlet(s). Answer for every outlet code listed.

### Outlet code: 999 - US Pizza Test Outlet
Week: 2026-09-21 to 2026-09-27
Reviews this week: 3, average rating: 1.7
Complaints by category: food quality 2, service 0, delivery 1, cleanliness 0
Top complaint driver: FOOD_QUALITY

Complaint reviews:
1. 1* grab [FOOD_QUALITY, DELIVERY]: Pizza sampai sejuk, cheese dah keras. Tunggu hampir 1 jam.
2. 2* google [FOOD_QUALITY]: Crust burnt at the bottom, toppings very little for the price.
3. 2* foodpanda [FOOD_QUALITY]: Order pepperoni tapi dapat chicken, rasa pun tak sedap.
"@
$body = @{
    model = $Model
    temperature = 0.3
    max_tokens = 650
    chat_template_kwargs = @{ enable_thinking = $false }
    messages = @(
        @{ role = "system"; content = $system },
        @{ role = "user"; content = $user }
    )
} | ConvertTo-Json -Depth 6

$sw.Restart()
try {
    $r = Invoke-RestMethod -Uri "$Url/v1/chat/completions" -Method Post -Headers $Headers `
        -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 600
    Write-Host ("Answered in {0:N1} s  (tokens: {1} in / {2} out)" -f $sw.Elapsed.TotalSeconds, $r.usage.prompt_tokens, $r.usage.completion_tokens) -ForegroundColor Green
    Write-Host "`n--- Model reply ---"
    Write-Host $r.choices[0].message.content
} catch {
    Write-Host ("Request failed: {0}" -f $_.Exception.Message) -ForegroundColor Red
    exit 1
}
Write-Host "`nIt stays warm about 2 min. Click Rebuild this week now to use it while it is up." -ForegroundColor Yellow
