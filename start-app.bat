@echo off
rem Double-click this file on Windows to start the AI Delivery Platform.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Install the LTS version from https://nodejs.org/en/download and try again. & pause & exit /b 1)
if not exist node_modules call npm install
call npm start
pause
