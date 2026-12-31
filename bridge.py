import asyncio, base64, hashlib, inspect, json, re, time, urllib.request, urllib.error
from datetime import datetime
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
import websockets
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

SYMBOL = "XAUUSD"
GW = "https://api.exness.com"
UA = "PujixGold/1.0"
ENVF = Path(__file__).with_name(".env")

try:
    HDR = ("additional_headers"
           if "additional_headers" in inspect.signature(websockets.connect).parameters
           else "extra_headers")
except Exception:
    HDR = "extra_headers"

TF = {"1m": "M1", "M1": "M1", "5m": "M5", "M5": "M5", "15m": "M15", "M15": "M15",
      "30m": "M30", "M30": "M30", "1h": "H1", "H1": "H1", "4h": "H4", "H4": "H4",
      "1d": "D1", "D1": "D1"}

def load_env():
    d = {}
    if ENVF.exists():
        for line in ENVF.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip()
            if s and not s.startswith("#") and "=" in s:
                k, v = s.split("=", 1)
                d[k.strip()] = v.strip().strip('"').strip("'")
    return d

ENVV = load_env()
ACC = ENVV.get("EXN_ACCOUNT", "").strip()
API_KEY = ENVV.get("EXN_API_KEY", "").strip()

def load_key():
    h = re.sub(r"[^0-9a-fA-F]", "", ENVV.get("EXN_PRIVATE_KEY", "")).lower()
    def ok(c):
        r = bytes.fromhex(c)
        k = Ed25519PrivateKey.from_private_bytes(r[:32])
        p = k.public_key().public_bytes(serialization.Encoding.Raw,
                                         serialization.PublicFormat.Raw)
        return k if p == r[32:] else None
    if len(h) == 128:
        k = ok(h)
        if k:
            return k
    for i in range(len(h)):
        c = h[:i] + h[i + 1:]
        if len(c) == 128:
            k = ok(c)
            if k:
                return k
    raise SystemExit("bad private key")

KEY = load_key()
STATE = {"ap": "", "ap_ts": 0.0, "bid": 0.0, "ask": 0.0, "tick_ts": 0.0,
         "last_close": 0.0}
CACHE = {}
LOCK = asyncio.Lock()
LAST_REQ = [0.0]

def b64u(b): return base64.urlsafe_b64encode(b).decode().rstrip("=")

class NR(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k): return None
OPENER = urllib.request.build_opener(NR)

def sign(path):
    ts = int(time.time() * 1000)
    pl = json.dumps({"api_key": API_KEY, "idempotency_key": "", "timestamp": ts,
                     "sign_version": 1, "method": "GET", "path": path,
                     "body_hash": b64u(hashlib.sha256(b"").digest())},
                    separators=(",", ":"), ensure_ascii=False).encode()
    return {"EXN-API-KEY": API_KEY, "EXN-IDEMPOTENCY-KEY": "",
            "EXN-TIMESTAMP": str(ts), "EXN-SIGN-VERSION": "1",
            "EXN-DATA": b64u(pl), "EXN-SIGN": b64u(KEY.sign(pl)),
            "User-Agent": UA, "Accept": "application/json"}

async def throttle():
    async with LOCK:
        wait = 0.55 - (time.time() - LAST_REQ[0])
        if wait > 0:
            await asyncio.sleep(wait)
        LAST_REQ[0] = time.time()

def _get(host, path, timeout=25):
    rq = urllib.request.Request(host + path, method="GET", headers=sign(path))
    try:
        with OPENER.open(rq, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "ignore")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "ignore")
    except Exception as e:
        return 0, repr(e)

async def access_point(force=False, timeout=25):
    if not force and STATE["ap"] and time.time() - STATE["ap_ts"] < 1800:
        return STATE["ap"]
    await throttle()
    st, b = await asyncio.to_thread(
        _get, GW, f"/v1/trading/access-point?account_id={ACC}", timeout)
    if st != 200:
        raise RuntimeError("discovery %d %s" % (st, b[:120]))
    STATE["ap"] = json.loads(b)["access_point"].rstrip("/")
    STATE["ap_ts"] = time.time()
    return STATE["ap"]

async def rest(path):
    ap = await access_point()
    await throttle()
    st, b = await asyncio.to_thread(_get, ap, path)
    if st in (401, 403):
        ap = await access_point(True)
        await throttle()
        st, b = await asyncio.to_thread(_get, ap, path)
    return st, b

def iso(off):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + off))

def deep(o, names):
    if isinstance(o, dict):
        for k, v in o.items():
            if k.lower() in names:
                try:
                    return float(v)
                except Exception:
                    pass
            r = deep(v, names)
            if r is not None:
                return r
    elif isinstance(o, list):
        for i in o:
            r = deep(i, names)
            if r is not None:
                return r
    return None

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"],
                   allow_headers=["*"])

@app.get("/health")
def health():
    return {"ok": True, "bid": STATE["bid"], "ask": STATE["ask"],
            "age": round(time.time() - STATE["tick_ts"], 1) if STATE["tick_ts"] else -1,
            "ap": bool(STATE["ap"]), "hdr": HDR}

@app.get("/candles")
async def candles(tf: str = "M15", n: int = 200, tracker: bool = False):
    ex = TF.get(tf, "M15")
    n = max(1, min(int(n), 1000))
    ck = (ex, n)
    metadata = {"source_symbol": SYMBOL, "price_basis": "bid"} if tracker else {}
    hit = CACHE.get(ck)
    if hit and time.time() - hit[0] < 1.0:
        return {"candles": hit[1], **metadata}
    path = (f"/v1/market-data/accounts/{ACC}/candles?instrument={SYMBOL}"
            f"&timeframe={ex}&price_type=bid&from={iso(0)}&count=-{n}")
    if tracker:
        async def tracker_request():
            ap = await access_point(timeout=3)
            await throttle()
            return await asyncio.to_thread(_get, ap, path, 5)
        try:
            st, b = await asyncio.wait_for(tracker_request(), timeout=8)
        except (asyncio.TimeoutError, RuntimeError):
            return {"candles": [], "error": "tracker_timeout_or_discovery"}
    else:
        st, b = await rest(path)
    if st != 200:
        return {"candles": [], "error": st, "body": b[:200]}
    out = []
    try:
        for c in json.loads(b).get("candles", []):
            t = datetime.fromisoformat(c["time"]).timestamp() * 1000
            out.append({"t": int(t), "o": float(c["open"]), "h": float(c["high"]),
                        "l": float(c["low"]), "c": float(c["close"]),
                        "v": float(c.get("volume") or 0)})
    except Exception as e:
        return {"candles": [], "error": "parse", "body": repr(e)}
    if out:
        STATE["last_close"] = out[-1]["c"]
    CACHE[ck] = (time.time(), out)
    return {"candles": out, **metadata}

@app.get("/price")
def price():
    bid = STATE["bid"] or STATE["last_close"] or 0.0
    return {"price": float(bid), "bid": float(bid),
            "ask": float(STATE["ask"] or 0), "ts": STATE["tick_ts"]}

from exness_pair import PairedQuote
from fastapi.responses import JSONResponse

PAIRED = PairedQuote(SYMBOL)

@app.get("/price/paired")
async def paired_price():
    pair = PAIRED.current()
    if pair is None:
        return JSONResponse({"error": "No fresh paired Exness quote"}, status_code=503,
                            headers={"Cache-Control": "no-store"})
    return JSONResponse(pair, headers={"Cache-Control": "no-store"})

async def ws_loop():
    printed = 0
    while True:
        try:
            ap = await access_point()
            path = f"/v1/server-events/accounts/{ACC}/ws/ticks"
            url = ap.replace("https://", "wss://").replace("http://", "ws://") + path
            kw = {HDR: sign(path), "ping_interval": 20, "subprotocols": ["exness-ws-protocol"]}
            async with websockets.connect(url, **kw) as ws:
                PAIRED.reset()
                print("ws connected via", HDR)
                await ws.send(json.dumps({"id": "tick1",
                                          "subscribe": {"event": "ticks",
                                                        "instruments": [SYMBOL]}}))
                async for raw in ws:
                    if printed < 5:
                        print("tick:", str(raw)[:300])
                        printed += 1
                    try:
                        m = json.loads(raw)
                    except Exception:
                        continue
                    PAIRED.observe(m)
                    b = deep(m, {"bid", "b"})
                    a = deep(m, {"ask", "a"})
                    if b:
                        STATE["bid"] = b
                        STATE["tick_ts"] = time.time()
                    if a:
                        STATE["ask"] = a
                PAIRED.reset()
        except Exception as e:
            PAIRED.reset()
            print("ws err:", repr(e)[:200])
            await asyncio.sleep(3)

@app.on_event("startup")
async def boot():
    asyncio.create_task(ws_loop())
if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=5001)
