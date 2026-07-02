@echo off
cd /d "%~dp0"
echo Manga Translator OCR server - close this window to stop the server.
.venv\Scripts\python.exe server.py
pause
