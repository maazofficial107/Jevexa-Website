@echo off
setlocal
title JEVEXA - private staging setup
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -File "%~dp0Configure-Staging.ps1"
pause
