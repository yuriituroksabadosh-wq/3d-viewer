@echo off
chcp 65001 >nul
title M3 - card for payments
rem Card for paid kitchen estimates (200 UAH). Stored as worker secret CARD, never in git.
rem Type the card number (you can add the name, e.g. 4441 1111 2222 3333 Yurii T.) and press Enter.
cd /d "%~dp0notify-worker"
set "PATH=C:\Program Files\nodejs;%PATH%"
call npx -y wrangler@4 secret put CARD
echo.
pause
