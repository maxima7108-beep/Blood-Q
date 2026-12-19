@echo off
title BloodQ - Blood Draw Queue Server
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Download it from https://nodejs.org then run this file again. & pause & exit /b)
node server.js
pause
