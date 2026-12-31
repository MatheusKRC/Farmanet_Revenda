@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo == Robo do estoque Farmanet ==
where py >nul 2>nul || (echo Instale o Python 3 em python.org marcando "Add to PATH" e rode de novo. & pause & exit /b 1)
py -m pip install -r requirements.txt || (echo Falhou ao instalar as bibliotecas. & pause & exit /b 1)
if not exist config.ini (copy config.exemplo.ini config.ini >nul & echo Criei o config.ini: preencha as chaves e rode de novo. & notepad config.ini & pause & exit /b 0)
set HORA=07:30
set /p HORA=Horario diario (HH:MM) [07:30]: 
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar_tarefas.ps1" -Hora %HORA% || (echo Falhou ao criar as tarefas. & pause & exit /b 1)
echo Pronto. Para testar agora sem enviar: py robo_estoque.py --teste
pause
