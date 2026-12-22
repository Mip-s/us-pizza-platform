@echo off
setlocal
title LAN scan - monitor setup page
REM Double-click on the outlet POS. Finds the devices on its network and copies the list for the
REM monitor setup page (/a/2g9br4/monitor), with the running programs. The scan script is at the end of this file.
set "SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText($env:SELF); $m=[regex]::Match($s,'(?s)::==FILE scan.ps1==\r\n(.*?)\r\n::==END=='); if(-not $m.Success){exit 1}; [IO.File]::WriteAllText($env:TEMP+'\usp-scan.ps1',$m.Groups[1].Value)" || goto :fail
powershell -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\usp-scan.ps1"
echo.
pause
exit /b 0
:fail
echo *** Could not start the scan. Take a photo of this window and send it to Faaiz. ***
pause
exit /b 1
::==FILE scan.ps1==
# Scan for the monitor setup page. Finds every device on this POS's network (ping sweep + ARP), asks CCTV for
# their names (ONVIF), looks up host names, lists the running programs, then copies it all for the page's scan box.
$ErrorActionPreference = 'SilentlyContinue'
$c = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1
if (-not $c) { Write-Host 'No network with a gateway found on this PC.'; exit 1 }
$me = @($c.IPv4Address)[0].IPAddress
$gw = @($c.IPv4DefaultGateway)[0].NextHop
$p = ($me -split '\.')[0..2] -join '.'
Write-Host "Scanning $p.1-254 from this POS ($me) ..."
for ($round = 0; $round -lt 2; $round++) {
  $t = 1..254 | ForEach-Object { (New-Object Net.NetworkInformation.Ping).SendPingAsync("$p.$_", 800) }
  try { [void][Threading.Tasks.Task]::WaitAll($t) } catch {}
}
# CCTV answer ONVIF discovery with their name / model
$onvif = @{}
try {
  $u = New-Object Net.Sockets.UdpClient(0)
  $u.Client.ReceiveTimeout = 500
  $msg = '<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><s:Header><a:MessageID>uuid:' + [guid]::NewGuid() + '</a:MessageID><a:To s:mustUnderstand="1">urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To><a:Action s:mustUnderstand="1">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action></s:Header><s:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></s:Body></s:Envelope>'
  $b = [Text.Encoding]::UTF8.GetBytes($msg)
  [void]$u.Send($b, $b.Length, '239.255.255.250', 3702)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt 3) {
    try { $ep = New-Object Net.IPEndPoint([Net.IPAddress]::Any, 0); $r = [Text.Encoding]::UTF8.GetString($u.Receive([ref]$ep)) } catch { continue }
    $parts = @()
    foreach ($k in 'hardware', 'name') {
      $m = [regex]::Match($r, 'onvif://www\.onvif\.org/' + $k + '/([^\s<]+)')
      if ($m.Success) { $parts += [Uri]::UnescapeDataString($m.Groups[1].Value) }
    }
    if ($parts) { $onvif[$ep.Address.ToString()] = 'CCTV ' + (($parts | Select-Object -Unique) -join ' ') }
  }
  $u.Close()
} catch {}
Start-Sleep -Seconds 1
$n = Get-NetNeighbor -AddressFamily IPv4 | Where-Object {
  $_.IPAddress -like "$p.*" -and $_.LinkLayerAddress -and $_.LinkLayerAddress -notmatch '^(00-00-00-00-00-00|FF-FF-FF-FF-FF-FF)$' -and $_.State -notin 'Unreachable', 'Incomplete'
} | Sort-Object { [version]$_.IPAddress } -Unique
$dns = @{}
$jobs = @{}
foreach ($d in $n) { $jobs[$d.IPAddress] = [Net.Dns]::GetHostEntryAsync($d.IPAddress) }
try { [void][Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($jobs.Values), 4000) } catch {}
foreach ($k in $jobs.Keys) { if ($jobs[$k].Status -eq 'RanToCompletion' -and $jobs[$k].Result.HostName -ne $k) { $dns[$k] = $jobs[$k].Result.HostName } }
$lines = @('#usp-scan ' + $p + '.0 from ' + $me)
$rows = foreach ($d in $n) {
  $ip = $d.IPAddress
  $mac = $d.LinkLayerAddress.ToUpper().Replace(':', '-')
  $info = @()
  if ($ip -eq $gw) { $info += 'router (gateway)' }
  if ($onvif[$ip]) { $info += $onvif[$ip] }
  if ($dns[$ip]) { $info += $dns[$ip] }
  $note = ($info -join ' / ') -replace '\t', ' '
  $lines += ($ip + "`t" + $mac + "`t" + $note)
  [pscustomobject]@{ IP = $ip; MAC = $mac; Info = $note }
}
$rows | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
# Running programs (Task Manager): apps with a window first, then background programs outside the Windows folder,
# so the page can offer them as the POS app to watch
$win = $env:WINDIR
$procs = Get-Process | Where-Object { $_.Path -and -not $_.Path.StartsWith($win, [StringComparison]::OrdinalIgnoreCase) } |
  Group-Object { Split-Path $_.Path -Leaf } | ForEach-Object {
    $w = $_.Group | Where-Object { $_.MainWindowTitle } | Select-Object -First 1
    if ($w) { [pscustomobject]@{ Exe = $_.Name; Title = $w.MainWindowTitle; App = 1 } }
    else { [pscustomobject]@{ Exe = $_.Name; Title = ''; App = 0 } }
  } | Sort-Object @{ e = { -$_.App } }, Exe
foreach ($a in $procs) { $lines += ('#app' + "`t" + $a.Exe + "`t" + (($a.Title -replace '\t', ' ').Trim()) + "`t" + $(if ($a.App) { 'app' } else { 'background' })) }
Write-Host ("$(@($procs | Where-Object App).Count) apps open, $(@($procs).Count) programs running.")
$text = $lines -join "`r`n"
try { Set-Clipboard -Value $text } catch { $text | clip.exe }
$out = Join-Path ([Environment]::GetFolderPath('Desktop')) 'lan-scan.txt'
try { Set-Content -Path $out -Value $text -Encoding ASCII } catch {}
Write-Host ("$(@($rows).Count) devices found. The list is COPIED: on the monitor setup page click the scan box and press Ctrl+V.")
Write-Host "(Also saved to $out)"
::==END==
