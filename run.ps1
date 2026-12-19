param(
    [int]$Port = 8000
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
    Write-Host 'ArcWatcher needs its Python environment first.' -ForegroundColor Yellow
    Write-Host 'Create it with:'
    Write-Host '  py -3.13-64 -m venv .venv'
    Write-Host '  .\.venv\Scripts\python.exe -m pip install -r requirements.txt'
    exit 1
}

$frontend = Join-Path $root 'frontend\dist\index.html'
if (-not (Test-Path $frontend)) {
    Write-Host 'The frontend has not been built yet.' -ForegroundColor Yellow
    Write-Host 'Build it once with:'
    Write-Host '  cd frontend'
    Write-Host '  npm install'
    Write-Host '  npm run build'
    exit 1
}

Write-Host ""
Write-Host "  ArcWatcher  ->  http://127.0.0.1:$Port" -ForegroundColor Cyan
Write-Host "  Data stays in: $root\data"
Write-Host "  Press Ctrl+C to stop."
Write-Host ""

& $python 'backend\run.py' '--port' $Port
