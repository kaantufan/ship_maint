# Facility Maintenance System - Development Startup Script
# Runs both backend and frontend with colored logs

Write-Host ""
Write-Host "Facility Maintenance System - Starting Development Servers" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host ""

# Check if node_modules exist
if (-not (Test-Path "backend/node_modules")) {
    Write-Host "Installing backend dependencies..." -ForegroundColor Yellow
    Set-Location backend
    npm install
    Set-Location ..
}

if (-not (Test-Path "frontend/node_modules")) {
    Write-Host "Installing frontend dependencies..." -ForegroundColor Yellow
    Set-Location frontend
    npm install
    Set-Location ..
}

Write-Host "Starting Backend (port 3001)..." -ForegroundColor Green
Write-Host "Starting Frontend (port 5173)..." -ForegroundColor Blue
Write-Host ""
Write-Host "Press Ctrl+C to stop both servers" -ForegroundColor DarkGray
Write-Host ""

# Start backend in a background job
$backend = Start-Process -NoNewWindow -PassThru -FilePath "cmd.exe" -ArgumentList "/c cd backend && npm run dev"

# Start frontend in foreground
try {
    Set-Location frontend
    npm run dev
}
finally {
    # When frontend stops, also stop backend
    if ($backend -and -not $backend.HasExited) {
        Stop-Process -Id $backend.Id -Force -ErrorAction SilentlyContinue
    }
    Set-Location ..
    Write-Host ""
    Write-Host "All servers stopped." -ForegroundColor Yellow
}
