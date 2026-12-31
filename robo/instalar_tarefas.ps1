# Cria as duas tarefas do robô no Agendador do Windows (chamado pelo instalar.bat).
param([string]$Hora = '07:30')
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyw = (Get-Command pyw.exe -ErrorAction SilentlyContinue).Source
if (-not $pyw) { $pyw = 'pyw.exe' }
$quem = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
$cfg = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

# 1) Todo dia no horário escolhido. Se o computador estiver desligado nessa hora,
#    roda assim que ele for ligado (StartWhenAvailable).
$acao = New-ScheduledTaskAction -Execute $pyw -Argument '"robo_estoque.py"' -WorkingDirectory $dir
$quando = New-ScheduledTaskTrigger -Daily -At $Hora
Register-ScheduledTask -TaskName 'Farmanet - Robo do estoque' -Action $acao -Trigger $quando -Settings $cfg -Principal $quem -Force | Out-Null

# 2) A cada minuto: atende o botão "Atualizar estoque" do Terminal de Revenda.
$acao2 = New-ScheduledTaskAction -Execute $pyw -Argument '"robo_estoque.py" --vigiar' -WorkingDirectory $dir
$quando2 = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName 'Farmanet - Botao do estoque' -Action $acao2 -Trigger $quando2 -Settings $cfg -Principal $quem -Force | Out-Null

Write-Host "Tarefas criadas: diaria as $Hora (ou quando o PC ligar) e o botao do Terminal (a cada minuto)."
