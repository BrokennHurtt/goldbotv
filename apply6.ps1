$p = "$env:USERPROFILE\Downloads\goldbot\server.js"
Copy-Item $p "$p.bak-req" -Force
$s = [IO.File]::ReadAllText($p)
if (-not $s.Contains("'/api/request-key'")) {
  $blk = "if (pathname === '/api/request-key' && req.method === 'POST') { let _b = {}; try { _b = JSON.parse(body || '{}'); } catch (e) {} const _em = String(_b.email || '').slice(0, 120); if (!_em || _em.indexOf('@') < 0) return send(res, 400, { ok: false }); try { const _tk = process.env.BOT_TOKEN; const _ch = process.env.ADMIN_CHAT_ID; if (_tk && _ch) { const _msg = 'New key request' + String.fromCharCode(10,10) + 'email: ' + _em + String.fromCharCode(10) + 'time: ' + new Date().toISOString() + String.fromCharCode(10,10) + '/newkey 1d'; await fetch('https://api.telegram.org/bot' + _tk + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: _ch, text: _msg }) }); } return send(res, 200, { ok: true }); } catch (e) { return send(res, 200, { ok: false, err: e.message }); } }" + [Environment]::NewLine + "    "
  $s = $s.Replace("if (pathname === '/api/price') {", $blk + "if (pathname === '/api/price') {")
  [IO.File]::WriteAllText($p, $s)
  Write-Host "OK: request-key"
} else { Write-Host "SKIP: exists" }
