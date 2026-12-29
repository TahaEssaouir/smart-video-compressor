@echo off
cd /d "%~dp0"
docker compose down
echo Smart Video Compressor est arrete.
if "%~1"=="" pause
