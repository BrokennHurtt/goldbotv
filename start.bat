@echo off
title PUJIX GOLD launcher
cd /d C:\Users\heang\Downloads\goldbot

echo [1/2] starting market bridge...
start "PUJIX bridge" cmd /k python -m uvicorn bridge:app --host 127.0.0.1 --port 5001
timeout /t 4 /nobreak >nul

echo [2/2] starting web server...
start "PUJIX server" cmd /k node server.js
timeout /t 3 /nobreak >nul

start "" http://localhost:3000
echo.
echo Both windows must stay open. Close them to stop.
timeout /t 6 /nobreak >nul
exit