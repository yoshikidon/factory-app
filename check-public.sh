#!/bin/bash
# 公開する前の点検。案やアプリの名前、鍵の形、board.json の中身が入っていたら失敗にする。
# 調べる名前は app-factory 側から読む。このファイルには書かない。
#   ./check-public.sh    （app-factory の場所を変える時は APP_FACTORY_ROOT、置き場の写しは DESK_DIR）
set -euo pipefail
cd "$(dirname "$0")"
exec python3 -I - "${APP_FACTORY_ROOT:-$PWD/../..}" "${DESK_DIR:-}" <<'PY'
import json, re, subprocess, sys
from pathlib import Path

root, desk = Path(sys.argv[1]).resolve(), sys.argv[2]
def stop(m): sys.exit(f"点検できません: {m}")
def read(p):
    try: return json.loads(Path(p).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e: stop(f"{Path(p).name}（{type(e).__name__}）")
desk = Path(desk) if desk else next((d for d in (root / "desk", root / "apps/app-factory-desk") if (d / "out").is_dir()), None)
if not desk: stop("置き場の写しが見つかりません。DESK_DIR で教えてください")

words = {}   # 言葉 → 種類
OK_WORDS = {"審査に出しました"}   # Mac の決まり文句。画面の言葉と同じなので調べない
def add(w, kind, n=3):
    w = (w or "").strip() if isinstance(w, str) else ""
    if len(w) >= n and w not in OK_WORDS: words.setdefault(w.lower(), kind)

index = read(desk / "out/ideas/index.json")["ideas"]
if len(index) < 1000: stop(f"案が{len(index)}件しかありません")
for i in index: add(i["t"], "案の名前"); add(i["d"], "案の説明")
for f in (root / "ideas").glob("20*-W*.json"):
    for i in read(f)["ideas"]: add(i.get("title"), "案の名前")
for f in (root / "ideas/specs").glob("*.md"):
    m = re.match(r"#\s*(?:\S+\s+)?(.+?)(?:（|:|：|$)", f.read_text(encoding="utf-8").split("\n")[0])
    if m: add(m[1], "仕様の題名")
apps = read(root / "state/scores.json")["apps"]
if not apps: stop("アプリの名前がありません")
for a in apps:
    for k in ("slug", "displayName", "repo"): add(a.get(k), "アプリの名前")
board = read(desk / "out/board.json")
SHORT = {"schema", "rev", "generatedAt", "status", "stage", "readTimes", "started", "queue", "type", "value", "target"}
def walk(x, key=""):
    if isinstance(x, dict):
        for k, v in x.items():
            if k not in SHORT: walk(v, k)
    elif isinstance(x, list):
        for v in x: walk(v, key)
    else: add(x, "board.json の中身", 6)
walk(board)

KEYS = re.compile(r"github_pat_[A-Za-z0-9_]{8}|gh[pousr]_[A-Za-z0-9]{16}|AKIA[0-9A-Z]{16}|sk-ant-[\w-]{8}|-----BEGIN [A-Z ]*PRIVATE KEY|[\w.+-]+@[\w-]+\.(?:com|jp|net|org)\b")
OK_FILES = {"index.html", "app.js", "style.css", "sw.js", "manifest.webmanifest", "README.md", "check-public.sh", ".gitignore", ".nojekyll",
            "hooks/pre-push", "icon-180.png", "icon-192.png", "icon-512.png"}
bad = []
def look(name, data):
    if name not in OK_FILES: bad.append(f"{name}: 公開する予定のないファイル")
    text = data.decode("utf-8", "ignore")
    for m in KEYS.finditer(text): bad.append(f"{name}: 鍵かメールの形（{m[0][:11]}…）")
    low = text.lower()
    for w, kind in words.items():
        if w in low: bad.append(f"{name}: {kind}「{w[:30]}」")

def git(*a): return subprocess.run(["git", *a], capture_output=True, check=True).stdout
now = [n for n in git("ls-files", "-coz", "--exclude-standard").decode().split("\0") if n and Path(n).exists()]
for n in now: look(n, Path(n).read_bytes())
old = 0   # 前のコミットに残っているものも公開されるので見る
for line in git("rev-list", "--objects", "--all").decode().splitlines():
    sha, _, name = line.partition(" ")
    if name and git("cat-file", "-t", sha).strip() == b"blob":
        look(name, git("cat-file", "blob", sha)); old += 1
log = git("log", "--all", "--format=%B").decode() if old else ""
for mail in set(git("log", "--all", "--format=%ae%n%ce").decode().split()) if old else ():
    if not mail.endswith("@users.noreply.github.com"): bad.append("コミットの作者: 個人のメール（git config user.email を匿名のものにして作り直す）")
for w, kind in words.items():
    if w in log.lower(): bad.append(f"コミットの文: {kind}「{w[:30]}」")
if bad:
    print("\n".join(sorted(set(bad)))); sys.exit("公開できません。上を直してください")
print(f"問題なし: 今のファイル{len(now)}個、履歴{old}個を、{len(words)}語と鍵の形で調べました")
PY
