$p = "$env:USERPROFILE\Downloads\goldbot\server.js"
Copy-Item $p "$p.bak-news" -Force
$s = [IO.File]::ReadAllText($p)
if (-not $s.Contains("'/api/news2'")) {
  $blk = "if (pathname === '/api/news2') { if (global.N2 && Date.now() - global.N2.at < 300000) return send(res, 200, global.N2.v); try { const K = process.env.FINNHUB_KEY; if (!K) return send(res, 200, { items: [], note: 'no FINNHUB_KEY' }); const rr = await fetch('https://finnhub.io/api/v1/news?category=general&token=' + K); const arr = await rr.json(); const items = (Array.isArray(arr) ? arr : []).slice(0, 40).map(function (x) { return { t: x.headline, img: x.image, url: x.url, src: x.source, at: (x.datetime || 0) * 1000 }; }); const out = { items: items, note: items.length ? '' : 'no news' }; global.N2 = { at: Date.now(), v: out }; return send(res, 200, out); } catch (e) { return send(res, 200, { items: [], note: e.message }); } }" + [Environment]::NewLine + "    "
  $s = $s.Replace("if (pathname === '/api/price') {", $blk + "if (pathname === '/api/price') {")
  [IO.File]::WriteAllText($p, $s)
  Write-Host "OK: /api/news2"
} else { Write-Host "SKIP: news2 exists" }

$h = "$env:USERPROFILE\Downloads\goldbot\public\index.html"
$t = [IO.File]::ReadAllText($h)
if (-not $t.Contains('/news.js')) {
  $t = $t.Replace("</body>", '<script src="/news.js"></script>' + [Environment]::NewLine + "</body>")
  [IO.File]::WriteAllText($h, $t)
  Write-Host "OK: script tag"
} else { Write-Host "SKIP: script exists" }
Write-Host "=== DONE ==="
