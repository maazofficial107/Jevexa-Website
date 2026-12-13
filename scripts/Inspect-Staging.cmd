@echo off
setlocal
title JEVEXA staging - read only
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -File "%~dp0Inspect-Staging.ps1"
pause
