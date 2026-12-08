@echo off
setlocal
title LAN scan - find device IPs
REM Run on an outlet POS (double-click). Lists every device that answers on the POS's network
REM so you can fill lan/lan_devices.csv. Saves the list to %USERPROFILE%\Desktop\lan-scan.csv
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$ip=(Get-NetIPConfiguration | Where-Object {$_.IPv4DefaultGateway} | Select-Object -First 1).IPv4Address.IPAddress; $p=($ip -split '\.')[0..2] -join '.'; Write-Host \"Scanning $p.1-254 from $ip ...\";" ^
 "$tasks=1..254 | ForEach-Object { (New-Object Net.NetworkInformation.Ping).SendPingAsync(\"$p.$_\",700) }; try{[void][Threading.Tasks.Task]::WaitAll($tasks)}catch{};" ^
 "Start-Sleep 2; $r=Get-NetNeighbor -AddressFamily IPv4 | Where-Object {$_.IPAddress -like \"$p.*\" -and $_.State -in 'Reachable','Stale','Permanent','Delay','Probe' -and $_.LinkLayerAddress -ne '00-00-00-00-00-00' -and $_.LinkLayerAddress -ne 'FF-FF-FF-FF-FF-FF'} | Sort-Object {[version]$_.IPAddress} | Select-Object IPAddress,LinkLayerAddress;" ^
 "$r | Format-Table -AutoSize; $r | Export-Csv \"$env:USERPROFILE\Desktop\lan-scan.csv\" -NoTypeInformation; Write-Host \"$($r.Count) devices. Saved to Desktop\lan-scan.csv\""
echo.
pause
