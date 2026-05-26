@echo off
title LinkedIn Automation Control Panel
color 0b

echo ===================================================
echo   LINKEDIN AUTOMATION LOCAL LAUNCHER
echo ===================================================
echo.
echo Setting up environment variables...

:: Define absolute paths relative to this batch file
set "WORKSPACE_ROOT=%~dp0"
set "DATA_DIR=%WORKSPACE_ROOT%data"

set "SQLITE_DB_PATH=%WORKSPACE_ROOT%pipeline\pipeline.db"
set "PIPELINE_DATA_DIR=%WORKSPACE_ROOT%pipeline"
set "PIPELINE_ROOT=%WORKSPACE_ROOT%pipeline"
set "PLAYWRIGHT_USER_DATA_DIR=%WORKSPACE_ROOT%browser-profile"
set "BROWSER_PROFILE_DIR=%WORKSPACE_ROOT%browser-profile"
set "PIPELINE_BROWSER_PROFILE_DIR=%WORKSPACE_ROOT%browser-profile"
set "LOG_DIR=%PIPELINE_DATA_DIR%\logs"
set "DEFAULT_RESUME_PATH=%PIPELINE_DATA_DIR%\resumes\default\resume.pdf"
set "PORT=3000"
set "PIPELINE_LINKEDIN_PYTHON=C:\Users\USER\AppData\Local\Programs\Python\Python311\python.exe"

:: Set Headless configuration. 
:: Set to 'true' so the browser runs in the background (headless) and you can monitor/login on the dashboard!
set "HEADLESS=true"
set "PIPELINE_CHROME_HEADLESS=true"

echo  - Database Path: %SQLITE_DB_PATH%
echo  - Workspace Root: %WORKSPACE_ROOT%
echo  - Headless Mode: %HEADLESS% (Browser runs in background; manage it on the dashboard!)
echo.

:: Ensure directories exist
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"
if not exist "%PIPELINE_DATA_DIR%" mkdir "%PIPELINE_DATA_DIR%"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%"

echo Starting services...
echo.

:: 1. Launch Next.js Dashboard UI
echo [1/3] Starting Dashboard Web Server on port %PORT%...
start "LinkedIn Automation Dashboard" cmd /c "cd /d "%WORKSPACE_ROOT%sendemailwith-code\email-automation-nodejs" && npm run dev"

:: Wait 3 seconds for the dashboard to initialize
timeout /t 3 /nobreak >nul

:: 2. Launch Python Worker
echo [2/3] Starting Python Automation Background Worker...
start "LinkedIn Automation Worker" cmd /c "cd /d "%WORKSPACE_ROOT%" && python worker.py"

:: 3. Launch Mobile Access Tunnel (Optional)
echo [3/3] Starting Localtunnel for Mobile Phone Access...
echo.
echo ===================================================
echo  MOBILE ACCESS:
echo  Once Localtunnel loads, copy the '.loca.lt' URL
echo  and open it on your phone!
echo ===================================================
echo.
start "Mobile Access Tunnel" cmd /c "npx localtunnel --port %PORT%"

echo.
echo ===================================================
echo   SERVICES INITIATED SUCCESSFULLY!
echo ===================================================
echo   - Local Dashboard URL: http://localhost:%PORT%
echo   - Keep this window open while the automation is running.
echo   - Close this window to stop all background processes.
echo ===================================================
echo.
pause
