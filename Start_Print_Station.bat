@echo off
chcp 65001 >nul
title BloodQ - Print station
REM  BloodQ print station: prints tickets requested from phones.
REM  Set the ticket printer (EZPOS EZ-P003) as the Windows default printer.
set "URL=https://bloodq.mmh-lab.workers.dev/#station"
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
REM --- printer setup: make the ticket printer the default (first run only) ---
if not exist "%LocalAppData%\BloodQ\printer.ok" (
  powershell -NoProfile -Command "$t=@(Get-CimInstance Win32_Printer | Where-Object {$_.Name -match 'P003|EZ-?POS|POS-?80|80mm|Receipt'}); if($t.Count -eq 1){ $a=Read-Host ('Set ' + $t[0].Name + ' as the default printer? (Y/N)'); if($a -ne 'y'){exit 1}; Set-ItemProperty 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows' LegacyDefaultPrinterMode 1; Invoke-CimMethod -InputObject $t[0] -MethodName SetDefaultPrinter | Out-Null } else { Write-Host 'Ticket printer not detected. Choose it in the window that opens, then Set as default.'; Start-Process 'ms-settings:printers'; Read-Host 'Press Enter when done' }"
  if not errorlevel 1 (
    mkdir "%LocalAppData%\BloodQ" 2>nul
    echo ok> "%LocalAppData%\BloodQ\printer.ok"
  )
)
start "" "%BR%" --user-data-dir="%LocalAppData%\BloodQ\station" --no-first-run --kiosk-printing --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --window-size=640,820 --app="%URL%"
exit /b 0
