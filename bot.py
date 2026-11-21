import os, json, urllib.request
from telegram import Update, ReplyKeyboardMarkup
from telegram.ext import Application, CommandHandler, ContextTypes

BOT   = os.getenv("BOT_TOKEN", "")
ADMIN = int(os.getenv("ADMIN_CHAT_ID", "0") or 0)
SITE  = (os.getenv("SITE_URL") or "https://pujix.onrender.com").rstrip("/")
RKEY  = os.getenv("RENDER_API_KEY", "")
SID   = os.getenv("RENDER_SERVICE_ID", "")


KEYBOARD = ReplyKeyboardMarkup(
    [["/status", "/keys"], ["/newkey 1d", "/newkey 7d"], ["/newkey 1m", "/env"], ["/deploy", "/restart"]],
    resize_keyboard=True)
def rq(path, method="GET", body=None):
    url = "https://api.render.com/v1" + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": "Bearer " + RKEY,
        "Content-Type": "application/json",
        "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=45) as r:
        t = r.read().decode()
        return json.loads(t) if t.strip() else {}

def mask(v):
    v = str(v)
    return (v[:8] + "..." + v[-4:]) if len(v) > 16 else v

def ok(u):
    return u.effective_chat.id == ADMIN

def envlist():
    arr = rq("/services/" + SID + "/env-vars")
    out = []
    for it in arr:
        e = it.get("envVar", it)
        out.append({"key": e.get("key"), "value": e.get("value")})
    return out

async def start(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u):
        await u.message.reply_text("unauthorized")
        return
    await u.message.reply_text(
        "PUJIX admin bot\n\n"
        "/status - site + price\n"
        "/keys - env vars masked\n"
        "/setkey KEY VALUE - change\n"
        "/deploy - redeploy\n"
        "/restart - restart\n"
        "/logs - bridge log", reply_markup=KEYBOARD)

async def status(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u): return
    m = []
    try:
        with urllib.request.urlopen(SITE + "/api/price", timeout=60) as r:
            j = json.loads(r.read())
        m.append("site UP")
        m.append("price: " + str(j.get("price")))
    except Exception as e:
        m.append("site DOWN: " + str(e)[:120])
    try:
        d = rq("/services/" + SID)
        s = d.get("service", d)
        m.append("suspended: " + str(s.get("suspended", "?")))
    except Exception as e:
        m.append("render: " + str(e)[:120])
    await u.message.reply_text("\n".join(m))

async def keys(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u): return
    try:
        L = envlist()
        await u.message.reply_text("\n".join(x["key"] + " = " + mask(x["value"]) for x in L) or "(empty)")
    except Exception as e:
        await u.message.reply_text("ERR " + str(e)[:200])

async def setkey(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u): return
    if len(c.args) < 2:
        await u.message.reply_text("usage: /setkey FABLE_KEY sk-ant-...")
        return
    name, val = c.args[0], " ".join(c.args[1:])
    try:
        L = envlist()
        hit = False
        for x in L:
            if x["key"] == name:
                x["value"] = val
                hit = True
        if not hit:
            L.append({"key": name, "value": val})
        rq("/services/" + SID + "/env-vars", "PUT", L)
        await u.message.reply_text(name + " updated, redeploying")
    except Exception as e:
        await u.message.reply_text("ERR " + str(e)[:200])

async def deploy(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u): return
    try:
        rq("/services/" + SID + "/deploys", "POST", {"clearCache": "do_not_clear"})
        await u.message.reply_text("deploy started")
    except Exception as e:
        await u.message.reply_text("ERR " + str(e)[:200])

async def restart(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u): return
    try:
        rq("/services/" + SID + "/restart", "POST", {})
        await u.message.reply_text("restarting")
    except Exception as e:
        await u.message.reply_text("ERR " + str(e)[:200])

async def logs(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u): return
    try:
        with urllib.request.urlopen(SITE + "/api/blog", timeout=60) as r:
            j = json.loads(r.read())
        await u.message.reply_text((j.get("log") or j.get("err") or "empty")[-1500:])
    except Exception as e:
        await u.message.reply_text("ERR " + str(e)[:200])


import random, string
from datetime import datetime, timedelta

SB_URL = (os.getenv("SUPABASE_URL") or "").rstrip("/")
SB_KEY = os.getenv("SUPABASE_KEY") or ""

def sb_insert(row):
    req = urllib.request.Request(
        SB_URL + "/rest/v1/access_keys",
        data=json.dumps(row).encode(),
        method="POST",
        headers={"apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY,
                 "Content-Type": "application/json", "Prefer": "return=minimal"})
    with urllib.request.urlopen(req, timeout=45) as r:
        return r.status

async def newkey(u: Update, c: ContextTypes.DEFAULT_TYPE):
    if not ok(u): return
    if not c.args:
        await u.message.reply_text("usage: /newkey 1d | 7d | 1m")
        return
    plan = c.args[0].lower()
    days = {"1d": 1, "7d": 7, "1m": 30}.get(plan)
    if not days:
        await u.message.reply_text("plan must be 1d, 7d or 1m")
        return
    code = "PUJIX-" + "".join(random.choices(string.ascii_uppercase + string.digits, k=4)) + "-" + "".join(random.choices(string.ascii_uppercase + string.digits, k=4))
    exp = (datetime.utcnow() + timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        sb_insert({"code": code, "plan": plan, "expires_at": exp})
        await u.message.reply_text("new key (" + plan + ")\n\n" + code + "\nexpires " + exp)
    except Exception as e:
        await u.message.reply_text("ERR " + str(e)[:200])
def main():
    app = Application.builder().token(BOT).build()
    for n, f in [("start", start), ("status", status), ("keys", keys),
                 ("setkey", setkey), ("deploy", deploy),
                 ("restart", restart), ("logs", logs), ("newkey", newkey)]:
        app.add_handler(CommandHandler(n, f))
    app.run_polling()

if __name__ == "__main__":
    main()
