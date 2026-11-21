$p = "$env:USERPROFILE\Downloads\goldbot\Dockerfile"
Copy-Item $p "$p.bak-bot" -Force
$d = [IO.File]::ReadAllText($p)
if (-not $d.Contains("python-telegram-bot")) {
  $d = $d.Replace("websockets cryptography", "websockets cryptography python-telegram-bot")
  Write-Host "OK: pip"
} else { Write-Host "SKIP: pip" }
if (-not $d.Contains("bot.py")) {
  $d = $d.Replace("& node server.js", "& PYTHONUNBUFFERED=1 python3 bot.py > /tmp/bot.log 2>&1 & node server.js")
  Write-Host "OK: CMD"
} else { Write-Host "SKIP: CMD" }
[IO.File]::WriteAllText($p, $d)
Write-Host "=== DONE ==="
