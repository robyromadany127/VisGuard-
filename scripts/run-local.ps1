# Start VisGuard locally on Windows without Docker/Redis (MemoryStore + Local CV Worker + Vite FE)
$ErrorActionPreference = "Stop"

$UasRoot = Split-Path -Parent $PSScriptRoot
$WorkerDir = Join-Path $UasRoot "cv-worker"
$GoDir = Join-Path $UasRoot "backend-go"
$FeDir = Join-Path $UasRoot "frontend"
$ArtifactDir = Join-Path $UasRoot "data\artifacts"

New-Item -ItemType Directory -Force -Path $ArtifactDir | Out-Null

Write-Host "[1/3] Starting Python CV Forensic Worker on :8801..." -ForegroundColor Cyan
$env:ARTIFACT_DIR = $ArtifactDir
$env:OCR_BACKEND = "auto"
$env:LAZY_IDLE_TTL_SEC = "300"
$WorkerProc = Start-Process -FilePath "python" -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8801" -WorkingDirectory $WorkerDir -PassThru

Write-Host "[2/3] Starting Go API Gateway & SSE Broker on :8880 (MemoryStore fallback)..." -ForegroundColor Cyan
$env:PORT = "8880"
$env:REDIS_ADDR = ""
$env:WORKER_URL = "http://127.0.0.1:8801"
$GoBin = Join-Path $GoDir "visguard-api.exe"
if (-not (Test-Path $GoBin)) {
    Push-Location $GoDir
    go build -o $GoBin ./cmd/server
    Pop-Location
}
$GoProc = Start-Process -FilePath $GoBin -WorkingDirectory $GoDir -PassThru

Write-Host "[3/3] Starting React Vite Frontend on :8873..." -ForegroundColor Cyan
$FeProc = Start-Process -FilePath "npm.cmd" -ArgumentList "run", "dev" -WorkingDirectory $FeDir -PassThru

Write-Host ""
Write-Host "VisGuard Local Mode is running:" -ForegroundColor Green
Write-Host "  Frontend : http://localhost:8873"
Write-Host "  Go API   : http://localhost:8880/api/v1/health"
Write-Host "  CV Worker: http://127.0.0.1:8801/internal/health"
Write-Host "Press ENTER to stop all local services..." -ForegroundColor Yellow
Read-Host

foreach ($p in @($FeProc, $GoProc, $WorkerProc)) {
    if ($p -and -not $p.HasExited) {
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    }
}
Write-Host "All VisGuard local services stopped."
