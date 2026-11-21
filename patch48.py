import shutil, pathlib
root = pathlib.Path(__file__).resolve().parent
f = root / "lib" / "market.js"
src = f.read_text(encoding="utf-8")
shutil.copy2(f, root.parent / "goldbot_backup" / "market.js.bak1")

a = "const TTL = 5000;"
b = "Date.now() - hit.at < 10000"
print("a:", a in src, "b:", b in src)
src = src.replace(a, "const TTL = 1200;", 1)
src = src.replace(b, "Date.now() - hit.at < 1500", 1)
f.write_text(src, encoding="utf-8")
print("done")
