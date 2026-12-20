@echo off
chcp 65001 >nul
title BloodQ - Kiosk + TV call screen
REM ============================================================
REM  BloodQ: opens the ticket kiosk on the main screen and the
REM  call screen full-screen on the second screen (TV via HDMI),
REM  with sound enabled automatically and silent ticket printing.
REM  Requirement: Windows display mode = Extend (Win + P).
REM ============================================================

set "URL=https://bloodq.mmh-lab.workers.dev/"

REM --- find Chrome or Edge ---
set "BR="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BR=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BR if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BR=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined BR if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BR=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined BR if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BR=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BR if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BR=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not defined BR (
  echo Chrome or Edge was not found on this computer.
  pause
  exit /b 1
)

REM --- detect the second screen position (X,Y) ---
set "SX="
set "SY="
for /f "tokens=1,2 delims=," %%a in ('powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $s=[System.Windows.Forms.Screen]::AllScreens | Where-Object {-not $_.Primary} | Select-Object -First 1; if($s){''+$s.Bounds.X+','+$s.Bounds.Y}"') do (
  set "SX=%%a"
  set "SY=%%b"
)

REM --- 1) ticket kiosk on the main screen (silent printing to default printer) ---
start "" "%BR%" --user-data-dir="%LocalAppData%\BloodQ\kiosk" --no-first-run --kiosk --kiosk-printing --window-position=0,0 "%URL%#kiosk"

if not defined SX (
  echo.
  echo  No second screen found. Connect the TV with HDMI, press Win + P, choose "Extend", then run this file again.
  echo.
  timeout /t 10
  exit /b 0
)

timeout /t 3 /nobreak >nul

REM --- 2) call screen full-screen on the TV, sound plays without touching ---
start "" "%BR%" --user-data-dir="%LocalAppData%\BloodQ\display" --no-first-run --kiosk --autoplay-policy=no-user-gesture-required --window-position=%SX%,%SY% "%URL%#display"

exit /b 0
