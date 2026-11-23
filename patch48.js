const fs = require('fs');
const NL = String.fromCharCode(10);

let s = fs.readFileSync('lib/scalp-route.js', 'utf8');
const A = "    let ok = false;" + NL +
  "    try {" + NL +
  "      const k = await checkKey(key);" + NL +
  "      ok = !!k && !(typeof k === 'object' && k.ok === false);" + NL +
  "    } catch (e) { ok = false; }" + NL +
  "    if (!ok) return send(res, 401, { error: 'key required', got: key ? 'yes' : 'no' });";
if (s.indexOf(A) > -1) {
  const B = "    let reason = 'ok';" + NL +
    "    try {" + NL +
    "      const k = await checkKey(key);" + NL +
    "      if (!k) reason = 'wrong';" + NL +
    "      else if (typeof k === 'object' && k.ok === false) {" + NL +
    "        const exp = k.exp ? Date.parse(k.exp) : NaN;" + NL +
    "        reason = isFinite(exp) && exp < Date.now() ? 'expired' : 'wrong';" + NL +
    "      }" + NL +
    "    } catch (e) { reason = 'wrong'; }" + NL +
    "    if (reason !== 'ok') return send(res, 401, { error: reason === 'expired' ? 'key expired' : 'wrong key', reason: reason });";
  s = s.replace(A, B);
  fs.writeFileSync('lib/scalp-route.js', s);
  console.log('scalp OK');
} else console.log('scalp MISS');

let v = fs.readFileSync('lib/scanner-api.js', 'utf8');
const C = "async function auth(req, checkKey) {" + NL +
  "  try {" + NL +
  "    const k = await checkKey(req.headers['x-access-key']);" + NL +
  "    if (!k) return false;" + NL +
  "    if (typeof k === 'object' && k.ok === false) return false;" + NL +
  "    return true;" + NL +
  "  } catch (e) { return false; }" + NL +
  "}";
if (v.indexOf(C) > -1) {
  const D = "async function auth(req, checkKey) {" + NL +
    "  try {" + NL +
    "    const k = await checkKey(req.headers['x-access-key']);" + NL +
    "    if (!k) return 'wrong';" + NL +
    "    if (typeof k === 'object' && k.ok === false) {" + NL +
    "      const exp = k.exp ? Date.parse(k.exp) : NaN;" + NL +
    "      return isFinite(exp) && exp < Date.now() ? 'expired' : 'wrong';" + NL +
    "    }" + NL +
    "    return 'ok';" + NL +
    "  } catch (e) { return 'wrong'; }" + NL +
    "}";
  v = v.replace(C, D);
  v = v.replace("if (!(await auth(req, checkKey))) return send(res, 401, { error: 'key required' });",
    "const _rs = await auth(req, checkKey);" + NL + "  if (_rs !== 'ok') return send(res, 401, { error: _rs === 'expired' ? 'key expired' : 'wrong key', reason: _rs });");
  fs.writeFileSync('lib/scanner-api.js', v);
  console.log('scanner OK');
} else console.log('scanner MISS');
