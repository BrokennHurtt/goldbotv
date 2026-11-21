$p = "$env:USERPROFILE\Downloads\goldbot\public\index.html"
Copy-Item $p "$p.bak-oled" -Force
$s = [IO.File]::ReadAllText($p)
$n = 0

$pairs = @(
  @("--bg:#0b0f16","--bg:#000000"),
  @("--card:#0d1219","--card:#0a0a0a"),
  @("--line:#1e2733","--line:#1c1c1c"),
  @("--line2:#161d27","--line2:#141414"),
  @("background:#080b10","background:#000000"),
  @("'#0b0f16'","'#000000'"),
  @("'#161d27'","'#141414'"),
  @("'#1d2632'","'#1c1c1c'")
)
foreach ($pr in $pairs) { if ($s.Contains($pr[0])) { $s = $s.Replace($pr[0], $pr[1]); $n++ } }
Write-Host "OLED replacements: $n"

if (-not $s.Contains('class="mktchip"')) {
  $s = $s.Replace('<div class="live">LIVE</div>', '<div class="live">LIVE</div><div class="mktchip" id="mkt"></div>')
  Write-Host "OK: chip"
} else { Write-Host "SKIP: chip exists" }

if (-not $s.Contains('id="mktcss"')) {
  $css = '<style id="mktcss">.mktchip{display:none;align-items:center;gap:6px;font-size:11px;padding:4px 12px;border-radius:20px;border:1px solid #4a1c24;background:#2a1216;color:#ef8f99;white-space:nowrap}.mktchip.on{display:flex}.mktchip.ok{background:#12241a;border-color:#22452f;color:#8fd6a8}.mktchip i{width:6px;height:6px;border-radius:50%;background:#ef5f6d;flex:0 0 auto}.mktchip.ok i{background:#3ddc84}.mktchip b{font-weight:600}</style>'
  $s = $s.Replace("</body>", $css + "`r`n</body>")
  Write-Host "OK: css"
} else { Write-Host "SKIP: css exists" }

if (-not $s.Contains('/mkt.js')) {
  $s = $s.Replace("</body>", '<script src="/mkt.js"></script>' + "`r`n</body>")
  Write-Host "OK: script tag"
} else { Write-Host "SKIP: script exists" }

[IO.File]::WriteAllText($p, $s)
Write-Host "=== DONE ==="
