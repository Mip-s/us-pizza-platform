@echo off
setlocal
title Telegraf uptime agent - LucerneResidencePenang
REM One-step installer for LucerneResidencePenang POS. Right-click this file > Run as administrator.
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
set VER=1.40.3
set WANT=273867d9bb070625b8fc8627f3189899b1221c2c6540dd98f6e526108a89c9c3
set D=C:\Program Files\InfluxData\telegraf
set T=%TEMP%\telegraf-setup
if exist "%T%" rmdir /s /q "%T%"
mkdir "%T%"
echo [1/5] Downloading Telegraf %VER% ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest https://dl.influxdata.com/telegraf/releases/telegraf-%VER%_windows_amd64.zip -UseBasicParsing -OutFile '%T%\telegraf-%VER%_windows_amd64.zip'" || goto :fail
echo Checking download ...
set "GOT="
for /f "skip=1 tokens=*" %%H in ('certutil -hashfile "%T%\telegraf-%VER%_windows_amd64.zip" SHA256') do if not defined GOT set "GOT=%%H"
set "GOT=%GOT: =%"
if /i not "%GOT%"=="%WANT%" (
  echo Download checksum does not match - stopping.
  goto :fail
)
echo [2/5] Extracting to %D% ...
sc query telegraf >nul 2>&1
if not errorlevel 1 (
  echo Removing the old Telegraf service ...
  sc stop telegraf >nul 2>&1
  timeout /t 5 /nobreak >nul
  sc delete telegraf >nul 2>&1
)
if not exist "%D%" mkdir "%D%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Force '%T%\telegraf-%VER%_windows_amd64.zip' -DestinationPath '%D%'" || goto :fail
echo [3/5] Downloading config for LucerneResidencePenang ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest https://us-pizza-operations.fazdagroll.workers.dev/f/2g9br4/LucerneResidencePenang/POS/telegraf.conf -UseBasicParsing -OutFile '%D%\telegraf.conf'" || goto :fail
REM >>> LAN script
echo Downloading LAN check ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest https://us-pizza-operations.fazdagroll.workers.dev/f/2g9br4/LucerneResidencePenang/POS/lan.ps1 -UseBasicParsing -OutFile '%D%\lan.ps1'" || goto :fail
echo LAN check result ^(each device and the IP it was found on^):
powershell -NoProfile -ExecutionPolicy Bypass -File "%D%\lan.ps1"
REM <<< LAN script
echo [4/5] Installing the Windows service ...
"%D%\telegraf-%VER%\telegraf.exe" --service install --config "%D%\telegraf.conf" || goto :fail
sc config telegraf start= delayed-auto >nul
sc failure telegraf reset= 86400 actions= restart/60000/restart/60000/restart/60000 >nul
"%D%\telegraf-%VER%\telegraf.exe" --service start || goto :fail
echo [5/5] Status:
sc query telegraf
rmdir /s /q "%T%"
echo.
echo Done. Check the outlet POS-1 turns green on the uptime page in a few minutes.
echo Log file: %D%\telegraf.log
pause
exit /b 0
:fail
echo.
echo *** Something failed. Take a photo of this window and send it to Faaiz. ***
pause
exit /b 1
