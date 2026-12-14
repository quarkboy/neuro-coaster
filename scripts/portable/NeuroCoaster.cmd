@echo off
setlocal DisableDelayedExpansion
if "%~1"=="" (
  "%~dp0app\node.exe" "%~dp0app\cli.mjs" watch --mock
) else (
  "%~dp0app\node.exe" "%~dp0app\cli.mjs" %*
)
if errorlevel 1 (
  echo See START-HERE.txt for setup instructions.
  if "%~1"=="" pause
  exit /b 1
)
