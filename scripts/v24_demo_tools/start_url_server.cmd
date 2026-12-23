@echo off
chcp 65001 >nul
title TexoS V2.4 demo server
python "%~dp0url_server.py"
pause
