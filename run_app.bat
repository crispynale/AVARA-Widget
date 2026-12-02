@echo off
setlocal
cd /d "%~dp0"
echo [TTS_TRACE] event=backend_runtime launcher=run_app.bat python=%~dp0backend\.venv\Scripts\python.exe server_file=%~dp0backend\server.py
echo ========================================
echo   Nika Widget - Quick Start
echo ========================================
if not exist "backend\.venv\Scripts\python.exe" (
  echo [Setup] Creating Python environment...
  where py >nul 2>nul
  if %errorlevel% equ 0 (
    py -3 -m venv backend\.venv
  ) else (
    where python >nul 2>nul
    if %errorlevel% neq 0 (
      echo [Error] Python 3.11 or newer is required but was not found in PATH.
      pause
      exit /b 1
    )
    python -m venv backend\.venv
  )
  call backend\.venv\Scripts\activate.bat
  python -m pip install --upgrade pip
  python -m pip install -r backend\requirements.txt
)
if not exist "node_modules" (
  echo [Setup] Installing frontend dependencies...
  call npm ci --legacy-peer-deps
)
echo [Start] Backend: http://127.0.0.1:8080
start "Nika Widget Backend" cmd /k "cd /d ""%~dp0backend"" && .venv\Scripts\python.exe server.py"
timeout /t 3 /nobreak >nul
echo [Start] Frontend: http://localhost:5173
start "Nika Widget Frontend" cmd /k "cd /d ""%~dp0"" && npm run dev -- --host 127.0.0.1 --port 5173"
echo Open http://localhost:5173 in your browser.
endlocal
