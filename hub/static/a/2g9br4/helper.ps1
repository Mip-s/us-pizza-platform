# Live helper for the monitor setup page. While this window is open, the page (opened on THIS POS) can read the
# programs running here and the devices on this POS's network. Nothing is sent anywhere else: it only answers the
# page in this PC's own browser, on 127.0.0.1, and only for the US Pizza setup page addresses below.
$ErrorActionPreference = 'SilentlyContinue'
$PORT = 47615
$ORIGINS = @('https://ops.mipelysium.pp.ua', 'https://us-pizza-operations.fazdagroll.workers.dev')
$MINUTES = 30

function Get-Apps {
  # Like Task Manager: apps with a window first, then background programs outside the Windows folder
  $win = $env:WINDIR
  Get-Process | Where-Object { $_.Path -and -not ($win -and $_.Path.StartsWith($win, [StringComparison]::OrdinalIgnoreCase)) } |
    Group-Object { Split-Path $_.Path -Leaf } | ForEach-Object {
      $w = $_.Group | Where-Object { $_.MainWindowTitle } | Select-Object -First 1
      [pscustomobject]@{ exe = $_.Name; title = $(if ($w) { [string]$w.MainWindowTitle } else { '' }); app = [bool]$w }
    } | Sort-Object @{ e = { -[int]$_.app } }, exe
}

function Get-Onvif {
  # CCTV answer ONVIF discovery with their name / model: IP -> "CCTV <model> <name>"
  $m = @{}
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
        $x = [regex]::Match($r, 'onvif://www\.onvif\.org/' + $k + '/([^\s<]+)')
        if ($x.Success) { $parts += [Uri]::UnescapeDataString($x.Groups[1].Value) }
      }
      if ($parts) { $m[$ep.Address.ToString()] = 'CCTV ' + (($parts | Select-Object -Unique) -join ' ') }
    }
    $u.Close()
  } catch {}
  return $m
}

function Get-Devices {
  $c = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1
  if (-not $c) { return @{ me = ''; devices = @() } }
  $me = @($c.IPv4Address)[0].IPAddress
  $gw = @($c.IPv4DefaultGateway)[0].NextHop
  $p = ($me -split '\.')[0..2] -join '.'
  Write-Host "  scanning $p.1-254 ..."
  for ($round = 0; $round -lt 2; $round++) {
    $t = 1..254 | ForEach-Object { (New-Object Net.NetworkInformation.Ping).SendPingAsync("$p.$_", 800) }
    try { [void][Threading.Tasks.Task]::WaitAll($t) } catch {}
  }
  $onvif = Get-Onvif
  Start-Sleep -Seconds 1
  $n = @(Get-NetNeighbor -AddressFamily IPv4 | Where-Object {
      $_.IPAddress -like "$p.*" -and $_.LinkLayerAddress -and $_.LinkLayerAddress -notmatch '^(00-00-00-00-00-00|FF-FF-FF-FF-FF-FF)$' -and $_.State -notin 'Unreachable', 'Incomplete'
    } | Sort-Object { [version]$_.IPAddress } -Unique)
  $jobs = @{}
  foreach ($d in $n) { $jobs[$d.IPAddress] = [Net.Dns]::GetHostEntryAsync($d.IPAddress) }
  try { [void][Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($jobs.Values), 4000) } catch {}
  $out = foreach ($d in $n) {
    $ip = $d.IPAddress
    $info = @()
    if ($ip -eq $gw) { $info += 'router (gateway)' }
    if ($onvif[$ip]) { $info += $onvif[$ip] }
    $j = $jobs[$ip]
    if ($j -and $j.Status -eq 'RanToCompletion' -and $j.Result.HostName -ne $ip) { $info += $j.Result.HostName }
    [pscustomobject]@{ ip = $ip; mac = $d.LinkLayerAddress.ToUpper().Replace(':', '-'); info = ($info -join ' / ') }
  }
  return @{ me = $me; devices = @($out) }
}

function Send($stream, $status, $origin, $body) {
  $bytes = [Text.Encoding]::UTF8.GetBytes([string]$body)
  $h = "HTTP/1.1 $status`r`nContent-Type: application/json; charset=utf-8`r`nCache-Control: no-store`r`nConnection: close`r`n"
  if ($origin) {
    $h += "Access-Control-Allow-Origin: $origin`r`nVary: Origin`r`nAccess-Control-Allow-Methods: GET`r`n"
    $h += "Access-Control-Allow-Private-Network: true`r`nAccess-Control-Allow-Headers: *`r`n"
  }
  $h += "Content-Length: $($bytes.Length)`r`n`r`n"
  $hb = [Text.Encoding]::ASCII.GetBytes($h)
  $stream.Write($hb, 0, $hb.Length)
  $stream.Write($bytes, 0, $bytes.Length)
}

function Json($o) { return (ConvertTo-Json -InputObject $o -Depth 4 -Compress) }

$l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $PORT)
try { $l.Start() } catch {
  Write-Host "Could not start (port $PORT busy?). Is the helper already open in another window?"
  exit 1
}
$until = (Get-Date).AddMinutes($MINUTES)
Write-Host ''
Write-Host '  US Pizza monitor setup helper is RUNNING.'
Write-Host '  On this POS, open the monitor setup page and click "Connect to this POS".'
Write-Host '  If the browser asks to let the page reach apps on this device, click Allow.'
Write-Host "  Close this window when you are done (it stops by itself after $MINUTES minutes)."
Write-Host ''
while ((Get-Date) -lt $until) {
  if (-not $l.Pending()) { Start-Sleep -Milliseconds 150; continue }
  $c = $l.AcceptTcpClient()
  try {
    $s = $c.GetStream()
    $s.ReadTimeout = 3000
    $r = New-Object IO.StreamReader($s, [Text.Encoding]::ASCII)
    $first = $r.ReadLine()
    $hdr = @{}
    while ($true) {
      $line = $r.ReadLine()
      if ($null -eq $line -or $line -eq '') { break }
      $i = $line.IndexOf(':')
      if ($i -gt 0) { $hdr[$line.Substring(0, $i).Trim().ToLower()] = $line.Substring($i + 1).Trim() }
    }
    $parts = ([string]$first) -split ' '
    $method = $parts[0]
    $path = ([string]$parts[1]) -replace '\?.*$', ''
    $origin = [string]$hdr['origin']
    # only the setup page may read this, and only through 127.0.0.1 / localhost (blocks other sites and DNS tricks)
    $hostOk = $hdr['host'] -in @("127.0.0.1:$PORT", "localhost:$PORT")
    if (-not $hostOk -or $ORIGINS -notcontains $origin) {
      Send $s '403 Forbidden' '' '{"error":"not allowed"}'
    } elseif ($method -eq 'OPTIONS') {
      Send $s '204 No Content' $origin ''
    } elseif ($method -ne 'GET') {
      Send $s '405 Method Not Allowed' $origin '{"error":"GET only"}'
    } elseif ($path -eq '/hello') {
      Write-Host ('  connected: ' + $origin)
      Send $s '200 OK' $origin (Json @{ ok = $true; pc = $env:COMPUTERNAME; until = $until.ToString('HH:mm') })
    } elseif ($path -eq '/apps') {
      Write-Host '  sent the running programs'
      Send $s '200 OK' $origin (Json @{ apps = @(Get-Apps) })
    } elseif ($path -eq '/devices') {
      try { $d = Get-Devices } catch { $d = @{ me = ''; devices = @(); error = [string]$_ } }
      Write-Host ('  sent ' + @($d.devices).Count + ' network devices')
      Send $s '200 OK' $origin (Json $d)
    } else {
      Send $s '404 Not Found' $origin '{"error":"unknown"}'
    }
  } catch {} finally { $c.Close() }
}
$l.Stop()
Write-Host 'Helper stopped.'
