"use strict";
// 公開される画面のコード。案やアプリの名前、鍵、実データはここに書かない。
// 端末に保存する名前は全部 factory. で始める（同じ住所に別のアプリがあるため）。

const API = "https://api.github.com";
const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const LEVEL = {5: "承認済", 1: "先に作りたい", 2: "有望", 3: "貯めておく", 4: "今は弱い"};
const VERDICT = {ok: "OK", later: "あとで", ng: "NG"};   // 「あとで」は前に送った分の記録にだけ使う
const RUBRIC = [["売れそうか", 35], ["需要の根拠", 25], ["違いを出せるか", 20], ["審査の通りやすさ", 10], ["あなたの関心", 10]];
const SORT = {"": "点数の高い順", new: "番号の新しい順", old: "番号の古い順"};
const PRICES = {a: ["$2未満", 0, 2], b: ["$2〜4", 2, 4], c: ["$4〜6", 4, 6], d: ["$6以上", 6, Infinity]};
// 料金の形。名前は Mac 側（scores.json の price.type、案の f と pricing.recommend）と同じにする
const FORMS = {paid: ["先に払う", "ダウンロードの時に1回払います。中では何も売りません"], "one-time": ["無料＋買い切り", "ダウンロードは無料で、中で1回払うと全部開きます"], subscription: ["サブスク", "続けて使う間、年または月ごとに払います"]};
const NOFORM = "形は作る時に決める";
const STAGES = "骨組み、中心の機能、残りの機能、課金と設定、仕上げの5段階";
const ICON = {next: "M9 6l6 6-6 6", up: "M6 14l6-6 6 6", down: "M6 10l6 6 6-6"};
const icon = k => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;

// ───── 端末の保存 ─────
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("factory." + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem("factory." + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem("factory." + k); },
};
let dbp;
const db = () => dbp ||= new Promise((ok, ng) => {
  const r = indexedDB.open("factory.cache", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error);
});
async function kv(mode, fn) {
  const t = (await db()).transaction("kv", mode), r = fn(t.objectStore("kv"));
  return new Promise((ok, ng) => { t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => ng(t.error); });
}
const cacheGet = k => kv("readonly", s => s.get(k)).catch(() => undefined);
const cachePut = (k, v) => kv("readwrite", s => s.put(v, k)).catch(() => {});

const owner = location.hostname.endsWith(".github.io") ? location.hostname.split(".")[0] : "";
const cfg = () => ({repo: store.get("repo", owner ? `${owner}/app-factory-desk` : ""), token: store.get("token", "")});

// ───── GitHub ─────
class ApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
async function api(path, opt = {}) {
  const {repo, token} = cfg();
  let r;
  try {
    r = await fetch(`${API}/repos/${repo}${path}`, {
      method: opt.method || "GET", body: opt.body && JSON.stringify(opt.body), cache: "no-store", referrerPolicy: "no-referrer",
      headers: {Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28",
        Accept: opt.raw ? "application/vnd.github.raw+json" : "application/vnd.github+json"}});
  } catch { throw new ApiError("GitHubにつながりません", 0); }
  if (r.ok) return r;
  const body = await r.text().catch(() => "");
  if (r.status === 401) throw new ApiError("鍵が間違っているか、期限が切れています。GitHubで作り直し、設定に貼ってください", 401);
  if (r.status === 429 || (r.status === 403 && /rate limit/i.test(body))) throw new ApiError("GitHubの回数の上限です。1時間ほど待ってください", 429);
  if (r.status === 403) throw new ApiError("鍵の権限が足りません。ContentsをRead and writeにしてください", 403);
  if (r.status === 404) throw new ApiError("見つかりません", 404);
  throw new ApiError(`GitHubがエラーを返しました（${r.status}）`, r.status);
}
const file = path => api(`/contents/out/${path}`, {raw: true});
const NO_REPO = "置き場が見つかりません。置き場の名前と、鍵の対象に置き場が入っているかを確かめてください";

// ───── データ ─────
let S = {board: null, ideas: [], meta: null, weekly: null, pages: null, biz: null, at: null, stale: false};
let problem = "", loading = false;

async function boot() {
  const c = await cacheGet("state");
  if (c) S = {...c, stale: true};
  render();
  if (cfg().token) load();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(readPush).catch(() => {});
    navigator.serviceWorker.addEventListener("message", e => { if (/^#\/[\w/-]*$/.test(e.data?.go || "")) location.hash = e.data.go; });
  }
}
async function load(quiet) {   // quiet が true の時は、変わった時だけ描き直す
  if (loading || !cfg().token) return;
  quiet = quiet === true;
  const mark = () => S.board?.generatedAt + JSON.stringify([S.pages?.pages, S.biz]);
  const before = S.stale || problem ? null : mark();
  loading = true; if (!quiet) { $("#reload").classList.add("spin"); showStatus(); }
  try {
    let board;
    try { board = await (await file("board.json")).json(); }
    catch (e) {
      if (e.status !== 404) throw e;
      try { await api(""); } catch (x) { throw x.status === 404 ? new ApiError(NO_REPO, 404) : x; }
      throw new ApiError("置き場に今の状態がまだありません。Macから一度送ってください", 404);
    }
    const same = S.ideas.length && S.meta && S.board?.ideasAt === board.ideasAt;
    const [biz, pages, weekly, ideas, meta] = await Promise.all([
      file("business.json").then(r => r.json()).catch(e => { if (e.status === 404) return null; throw e; }),
      file("pages/index.json").then(r => r.json()).catch(e => { if (e.status === 404) return null; throw e; }),
      file("ideas/weekly.json").then(r => r.json()),
      same ? S.ideas : file("ideas/index.json").then(async r => (await r.json()).ideas),
      same ? S.meta : file("ideas/meta.json").then(r => r.json())]);
    S = {board, weekly, ideas, meta, pages, biz, at: new Date().toISOString(), stale: false};
    if (!same) dropOld(board.ideasAt);
    if (pages) dropPages();
    problem = "";
    settle(); readPush().catch(() => {});
    cachePut("state", S);
  } catch (e) { S.stale = true; problem = e.message || String(e); }
  loading = false; $("#reload").classList.remove("spin");
  if (!quiet || problem || before !== mark()) refresh();
  flush();
}
// 返事が届いた判断は、返事のほうを表示に使う
function settle() {
  const done = new Set(S.board.receipts.map(r => r.id));
  store.set("sent", sent().filter(x => !done.has(x.d.id)));
}
function refresh() {   // 入力の途中では描き直さない
  const a = document.activeElement;
  if (a && $("#view").contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { showStatus(); badge(); } else render(true);
}

// 案の部品（詳細、絵の部品、最初の30案の絵）。必要になった時に1回だけ読み、端末に控える
const parts = new Map();
function part(name) {
  const key = `${name}@${S.board?.ideasAt}`;
  if (!parts.has(key)) {
    const p = (async () => {
      let v = await cacheGet(key);
      if (!v) { v = await (await file(`ideas/${name}.json`)).json(); cachePut(key, v); }
      return v;
    })();
    parts.set(key, p); p.catch(() => parts.delete(key));
  }
  return parts.get(key);
}
const detail = async n => (await part("d/" + String(Math.floor((n - 1) / 20) + 1).padStart(2, "0"))).find(x => x.n === n);
// 案が新しくなったら、前の版の控えを消す
function dropOld(at) {
  kv("readwrite", s => { const r = s.getAllKeys(); r.onsuccess = () => r.result.filter(k => /^(d\/\d+|icons|old)@/.test(k) && !k.endsWith("@" + at)).forEach(k => s.delete(k)); return r; }).catch(() => {});
}
// 確認ページと今週の案。開いた時に読み、版が変わるまで端末の控えを使う
const pageOf = id => S.pages?.pages?.[id];
function pageData(id) {
  const key = `page:${id}@${pageOf(id).v}`;
  if (!parts.has(key)) {
    const p = (async () => {
      let v = await cacheGet(key);
      if (!v) { v = await (await file(`pages/${id}.json`)).json(); cachePut(key, v); }
      return v;
    })();
    parts.set(key, p); p.catch(() => parts.delete(key));
  }
  return parts.get(key);
}
const picPath = name => `pages/img/${name}`;   // 名前は中身から決まるので、版は要らない
function dropPages() {
  const keep = new Set([...Object.entries(S.pages.pages).map(([id, p]) => `page:${id}@${p.v}`), ...S.pages.imgs.map(n => picPath(n) + "@")]);
  kv("readwrite", s => { const r = s.getAllKeys(); r.onsuccess = () => r.result.filter(k => /^(page:|pages\/img\/)/.test(k) && !keep.has(k)).forEach(k => s.delete(k)); return r; }).catch(() => {});
}
const urls = new Map();
async function shot(path, rev) {
  const key = `${path}@${rev}`;
  if (!urls.has(key)) {
    let buf = await cacheGet(key);
    if (!buf) { buf = await (await file(path)).arrayBuffer(); cachePut(key, buf); }
    urls.set(key, URL.createObjectURL(new Blob([buf], {type: "image/jpeg"})));
  }
  return urls.get(key);
}

// ───── 判断を送る（電波がなければ予約） ─────
const pad = n => String(n).padStart(2, "0");
const sent = () => store.get("sent", []);
function stamp(d = new Date()) {
  const o = -d.getTimezoneOffset(), z = `${o < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(o) / 60))}:${pad(Math.abs(o) % 60)}`;
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const rnd = [...crypto.getRandomValues(new Uint8Array(2))].map(b => b.toString(16).padStart(2, "0")).join("");
  return {at: `${day}T${t}${z}`, id: `${day}T${t}`.replace(/[-:]/g, "") + "-" + rnd};
}
function send(type, target, value, note, label) {
  const {at, id} = stamp();
  const d = {schema: 1, id, at, type, target, value, note: (note || "").trim(), seenRev: type === "app.release" ? appOf(target)?.rev : S.board?.rev};
  store.set("sent", [...sent(), {d, label, state: "queued"}]);
  closeSheet(); render(true); flush(true);
}
const inPath = id => `/contents/in/${id.slice(0, 4)}-${id.slice(4, 6)}/${id}.json`;
const b64 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
let flushing = false;
async function flush(tell) {
  if (flushing || !cfg().token) return;
  flushing = true;
  let ok = 0, err = "";
  for (let x; (x = sent().find(x => x.state === "queued"));) {
    try {
      await api(inPath(x.d.id), {method: "PUT", body: {message: `in: ${x.d.id}`, content: b64(JSON.stringify(x.d, null, 2) + "\n")}});
    } catch (e) {
      if (e.status !== 422) { err = e.status ? e.message : ""; break; }   // 422 = 同じIDがもう届いている
    }
    store.set("sent", sent().map(y => y.d.id === x.d.id ? {...y, state: "sent"} : y));
    ok++;
  }
  flushing = false;
  if (err) { problem = err; toast("まだ送れていません。端末に残してあります"); }
  else if (ok) toast(ok > 1 ? `${ok}件送りました` : "送りました");
  else if (tell && sent().some(x => x.state === "queued")) toast("電波がないため予約しました。つながったら送ります");
  if (ok || err) refresh();
}
async function undo(id) {   // Mac が読む前の判断を取り消す
  const x = sent().find(x => x.d.id === id);
  if (!x || flushing) return toast("送っている途中です。少し待ってください");
  try {
    if (x.state === "sent") {
      await load();
      if (S.board?.receipts.some(r => r.id === id)) return toast("もうMacが読んでいました");
      const f = await (await api(inPath(id))).json();
      await api(inPath(id), {method: "DELETE", body: {message: `cancel: ${id}`, sha: f.sha}});
    }
  } catch (e) { if (e.status !== 404) return toast(e.status ? e.message : "電波がないため取り消せません"); }
  store.set("sent", sent().filter(x => x.d.id !== id));
  toast("取り消しました"); render(true);
}

// 送ったがまだ返事のない判断を、今の状態に重ねて見せる
const waiting = (type, target) => [...sent()].reverse().find(x => x.d.type === type && (target == null || x.d.target === target));
function verdicts() {
  const v = {};
  for (const [k, x] of Object.entries(S.board?.decisions || {})) if (x.verdict !== "later") v[k] = x.verdict;
  for (const x of sent()) if (x.d.type === "idea.verdict") { if (x.d.value === "cancel" || x.d.value === "later") delete v[x.d.target]; else v[x.d.target] = x.d.value; }
  return v;
}
function queue() {
  let q = [...(S.board?.queue || [])];
  for (const {d} of sent()) {
    if (d.type === "idea.verdict") { if (d.value !== "ok") q = q.filter(i => i !== d.target); else if (!q.includes(d.target)) q.push(d.target); }
    if (d.type === "queue.order") q = [...d.value.filter(i => q.includes(i)), ...q.filter(i => !d.value.includes(i))];
  }
  return q;
}
const appOf = slug => S.board?.apps.find(a => a.slug === slug);
const num = id => id.startsWith("P") ? id.slice(1) : id;
const label = id => id.startsWith("P") ? `${num(id)}番` : id;
function ideaOf(id) {
  if (!id) return;   // 却下の作り直しなど、元の案がないアプリがある
  if (id.startsWith("P")) return S.ideas.find(i => i.n === +num(id));
  const w = S.weekly?.ideas.find(i => i.id === id);
  return w && {t: w.title, w};
}
const nameOf = id => ideaOf(id)?.t || label(id);
// 案の点数（100点）。月曜の案は自分の点、作り終えた案は控えの点を使う
const total = id => { const i = ideaOf2(id); return i?.w ? i.w.total : i?.s5 ? i.s5.reduce((a, b) => a + b) : S.meta?.totals?.[id]; };
const byTotal = (a, b) => (total(b) ?? -1) - (total(a) ?? -1) || (ideaOf2(b)?.s5?.[0] || 0) - (ideaOf2(a)?.s5?.[0] || 0);
// 作り始めた案はアプリの記録の形、それまでは案に書かれたお勧めの形
function formOf(id) {
  const i = ideaOf2(id), k = S.board?.apps.find(a => a.idea === id)?.price?.type || (i?.w ? i.w.pricing?.recommend : i?.f);
  return FORMS[k] ? k : "";
}
const formTag = k => `<span class="form ${k ? `f-${k}` : ""}">${k ? FORMS[k][0] : NOFORM}</span>`;
const isStarted = id => !!S.board?.started.includes(id);
// 承認済の案を、実装中、実装済、これから作る、に分ける。手直し中は実装中に入れる
function approved() {
  const apps = [...(S.board?.apps || [])].sort((a, b) => byTotal(a.idea, b.idea)), making = a => a.status === "building";
  const ready = (S.board?.started || []).filter(id => !apps.some(a => a.idea === id) && ideaOf(id) && ideaOf(id).T !== 5);   // 決まったが、アプリの記録がまだない案
  return {doing: apps.filter(making), ready, done: apps.filter(a => !making(a)), next: queue()};
}

// ───── 通知 ─────
// 宛先は置き場（非公開）を通して Mac に渡し、Mac が Apple の通知の窓口へ直接送る。
let push = {on: false, id: ""};
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
async function readPush() {   // この端末の今の宛先を読む
  if (!canPush()) return;
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  const id = sub ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sub.endpoint)))].slice(0, 6).map(b => b.toString(16).padStart(2, "0")).join("") : "";
  const same = sub && (!S.board?.push || b64url(sub.options.applicationServerKey) === S.board.push.key);
  const old = push; push = {on: !!same, id};
  if (old.on !== push.on || old.id !== push.id) refresh();
}
function pushState() {
  if (!canPush()) return ["使えません", "Safariの共有ボタンから「ホーム画面に追加」し、そのアイコンから開くと使えます", ""];
  if (Notification.permission === "denied") return ["止められています", "iPhoneの設定 > 通知 > アプリ工場 で「通知を許可」をオンにしてください", ""];
  if (!S.board?.push) return ["Macの準備待ち", "Macで通知の設置が済むと、ここで始められます", ""];
  if (!push.on) return [store.get("push") ? "切れています" : "オフ", "承認待ちと急ぎの知らせ、今週の案が出た時に知らせます", "on"];
  if (S.board.push.subs.includes(push.id)) return ["届きます", "承認待ちと急ぎの知らせ、今週の案が出た時に知らせます", "off"];
  if (waiting("push.subscribe")) return ["Macの受け取り待ち", "Macが次に読んだ時に、最初の通知が届きます", ""];
  return ["切れています", "もう一度オンにしてください", "on"];
}
const pushLost = () => store.get("push") && canPush() && S.board?.push && !S.stale && pushState()[0] === "切れています";
async function pushOn() {
  try {
    if (await Notification.requestPermission() !== "granted") { render(true); return toast("通知が許可されませんでした"); }
    const pm = (await navigator.serviceWorker.ready).pushManager;
    await (await pm.getSubscription())?.unsubscribe();   // 切れた宛先や、前の鍵の宛先を使い回さない
    const k = S.board.push.key.replace(/-/g, "+").replace(/_/g, "/");
    const sub = await pm.subscribe({userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(k), c => c.charCodeAt(0))});
    store.set("push", true);
    send("push.subscribe", "push", [sub.endpoint, b64url(sub.getKey("p256dh")), b64url(sub.getKey("auth"))], "", "通知を受け取る");
    await readPush();
  } catch (e) { toast(`通知を始められませんでした（${e.name || "エラー"}）`); }
}
async function pushOff() {
  try {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (sub) { await sub.unsubscribe(); send("push.unsubscribe", "push", [sub.endpoint], "", "通知を止める"); }
    store.del("push"); await readPush(); render(true);
  } catch { toast("通知を止められませんでした"); }
}

// ───── 表示の部品 ─────
function when(iso) {
  if (!iso) return "不明";
  const d = new Date(iso), n = new Date(), hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  return d.toDateString() === n.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
const inDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
let toastT;
function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 3200); }
function showStatus() {
  const s = $("#status");
  s.className = problem ? "err" : "";
  const old = S.at ? `${when(S.at)}に読んだ内容を出しています` : "";
  s.textContent = problem ? [problem, old].filter(Boolean).join("。") : loading ? "読んでいます…" : S.stale && old ? old : "";
}
const list = a => `<ul class="list">${(a || []).map(x => `<li>${esc(x)}</li>`).join("")}</ul>`;
const block = (h, body) => body ? `<h2>${h}</h2>${body}` : "";
const para = t => t ? `<p class="txt">${esc(t)}</p>` : "";
const safeUrl = u => /^https:\/\/(apps\.apple\.com|itunes\.apple\.com)\//.test(u || "") ? u : null;
const webUrl = u => /^https:\/\//.test(u || "") ? u : null;
const CC = {US: "アメリカ", UK: "イギリス", DE: "ドイツ", JP: "日本", KR: "韓国", FR: "フランス", IN: "インド", AU: "オーストラリア", BR: "ブラジル", IT: "イタリア", CA: "カナダ", SE: "スウェーデン", ES: "スペイン", TW: "台湾", NO: "ノルウェー", NL: "オランダ", ID: "インドネシア", TH: "タイ", CH: "スイス", PH: "フィリピン", MX: "メキシコ", FI: "フィンランド", NZ: "ニュージーランド", TR: "トルコ", PL: "ポーランド", AT: "オーストリア", SG: "シンガポール", VN: "ベトナム", CZ: "チェコ", IE: "アイルランド", AR: "アルゼンチン", PT: "ポルトガル", GR: "ギリシャ", ZA: "南アフリカ", BE: "ベルギー", DK: "デンマーク", AE: "アラブ首長国連邦", RU: "ロシア", MY: "マレーシア", IL: "イスラエル", NG: "ナイジェリア", FJ: "フィジー"};
const KIND = {a1: "強くした", a2: "向きを変えた", a3: "練り直しても弱い", a4: "1001〜1200番に足した", a5: "1201番から後に足した", kn: "競合が見つからない"};
const inKind = (i, k) => k[0] === "a" ? i.a === +k[1] : i.k === k[1];
const catOf = i => S.meta?.cats[i.c]?.n || "";
// 「見出し：説明」の形は見出しを太くする
const lead2 = x => { const i = x.indexOf("："); return i < 0 ? esc(x) : `<b>${esc(x.slice(0, i))}</b><br>${esc(x.slice(i + 1))}`; };
const points = a => a?.length ? `<ul class="list">${a.map(x => `<li>${lead2(x)}</li>`).join("")}</ul>` : "";
const pairs = a => `<dl class="pairs">${a.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
const ideaRow = (n, small) => { const i = ideaOf2(`P${n}`); return i ? `<a class="row" href="#/idea/P${n}"><span class="num">${n}</span><span class="g"><b>${esc(i.t)}</b>${small ? `<small>${small}</small>` : ""}</span><span class="end">${esc(pOf(`P${n}`))}</span></a>` : ""; };
// 保存してある読み物の HTML は、決めた印だけを残して作り直す
const TAGS = new Set(["P", "DL", "DT", "DD", "B", "UL", "OL", "LI", "H2", "H3", "SMALL", "STRONG", "SPAN", "DIV", "I"]);
function clean(html) {
  const go = n => [...n.childNodes].map(c => {
    if (c.nodeType === 3) return esc(c.data);
    if (c.nodeType !== 1 || /^(SCRIPT|STYLE)$/.test(c.tagName)) return "";
    const body = go(c), t = c.tagName.toLowerCase(), u = c.tagName === "A" && webUrl(c.getAttribute("href"));
    return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${body}</a>` : TAGS.has(c.tagName) ? `<${t}>${body}</${t}>` : body;
  }).join("");
  return `<div class="prose">${go(new DOMParser().parseFromString(html, "text/html").body)}</div>`;
}
// ページの文は印（**太字** と `文字`）だけを使う。ほかはそのまま文字として出す
const rich = t => esc(t).replace(/\*\*(.+?)\*\*/gs, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\n/g, "<br>");
const pageRow = (id, t, s) => pageOf(id) ? `<a class="row" href="#/page/${esc(id)}"><span class="g"><b>${esc(t)}</b><small>${esc(s)}</small></span>${icon("next")}</a>` : "";
const pics = (a, wide) => `<div class="shots${wide ? " wide" : ""}">${a.map(s => `<figure><button type="button" data-act="pic" data-id="${esc(s.img)}" data-cap="${esc(s.cap || "")}" aria-label="${esc(s.cap || "画像")}を大きく見る"><img data-pic="${esc(s.img)}" alt="${esc(s.cap || "")}"></button>${s.cap ? `<figcaption>${esc(s.cap)}</figcaption>` : ""}</figure>`).join("")}</div>`;
const PART = {
  h: v => `<h3>${esc(v)}</h3>`, p: v => `<p class="txt">${rich(v)}</p>`, note: v => `<p class="note">${rich(v)}</p>`,
  list: v => `<ul class="list">${v.map(x => `<li>${rich(x)}</li>`).join("")}</ul>`, steps: v => `<ol class="list">${v.map(x => `<li>${rich(x)}</li>`).join("")}</ol>`,
  pairs: v => pairs(v.map(([k, x]) => [esc(k), rich(x)])),
  gates: v => `<div class="card">${v.map(([k, s, x, ok]) => `<div class="item"><div class="top"><b>${esc(k)}</b><span class="tag${ok ? "" : " w"}">${esc(s)}</span></div><p class="sub">${rich(x)}</p></div>`).join("")}</div>`,
  bars: v => `<div class="card bars">${v.map(([k, n, max]) => `<div class="item"><div class="top"><b>${esc(k)}</b><small>${n} / ${max}</small></div><meter min="0" max="${max}" value="${n}" aria-label="${esc(k)}">${n} / ${max}</meter></div>`).join("")}</div>`,
  table: v => `<div class="scroll" tabindex="0"><table><thead><tr>${v[0].map(x => `<th scope="col">${rich(x)}</th>`).join("")}</tr></thead><tbody>${v.slice(1).map(r => `<tr>${r.map(x => `<td>${rich(x)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
  shots: (v, b) => pics(v, b.wide),
  fold: (v, b) => `<details class="old"><summary>${esc(v)}</summary>${b.items.map(([k, x]) => `<h3>${esc(k)}</h3><p class="txt pre">${esc(x)}</p>`).join("")}</details>`,
  doc: (v, b) => `<details class="old"><summary>${esc(v)}</summary>${partBody(b.body)}</details>`,
};
const partBody = body => body.map(b => { const k = Object.keys(PART).find(k => k in b); return k ? PART[k](b[k], b) : ""; }).join("");
const empty = t => `<p class="empty">${t}</p>`;
function segs(a) {
  return `<span class="seg" role="img" aria-label="5段階のうち${a.stage}まで">${[1, 2, 3, 4, 5].map(n => `<i class="${n <= a.stage ? "f" : n === a.stage + 1 && a.status === "building" ? "h" : ""}"></i>`).join("")}</span>`;
}
// auto があれば、確認なしで審査に出す仕組みが Mac に入っている。送ったばかりの「出さない」「出す」も先に映す
const READY = ["review-ready", "approved-for-submit"];
const heldOf = a => { const x = waiting("app.release", a.slug); return x ? x.d.value === "hold" : !!a.auto?.hold; };
function stateOf(a) {
  if (a.auto && READY.includes(a.status)) {
    if (heldOf(a)) return ["出さない", "w"];
    if (a.status === "approved-for-submit") return /^止まりました/.test(a.release?.note || "") ? ["提出が停止", "w"] : ["提出の途中", ""];
    return a.fixes.length ? ["手直しを待つ", "s"] : !a.auto.ready ? ["提出の準備中", "s"] : a.auto.joined ? ["提出の順番待ち", ""] : ["登録待ち", ""];
  }
  if (a.status === "review-ready") return waiting("app.release", a.slug) ? ["出してよいを送りました", ""] : ["確認待ち", "w"];
  if (a.status === "approved-for-submit") return [a.release?.note ? "提出の途中" : "出してよい", ""];
  if (a.status === "submitted") return ["審査に出しました", ""];
  if (a.status === "building") return [a.stage >= 5 ? "手直し中" : a.stage ? `段階${a.stage}まで` : "段階1の途中", "s"];
  return [a.status, "s"];
}
// 承認待ちの理由を、種類、手順、押した時に起きること、に分ける（書き方は Mac 側の一覧の頭にある）
function parseAsk(q) {
  const r = {kind: "", where: "", later: null, steps: [], notes: [], text: [], effect: {}};
  for (const line of (q?.reason || "").split(/<br\s*\/?>/).map(x => x.trim()).filter(Boolean)) {
    const step = /^\d+\. *(.+)$/.exec(line), later = /^後で\(([0-9a-f]+)\)[:：] *(.+)$/.exec(line), m = /^(種類|場所|OK|見送る|終わった|注意|費用|あなたの作業)[:：] *(.+)$/.exec(line);
    if (step) r.steps.push(step[1]);
    else if (later) r.later = {rev: later[1], why: later[2]};
    else if (!m) r.text.push(line);
    else if (m[1] === "種類") r.kind = m[2];
    else if (m[1] === "場所") r.where = m[2];
    else if (/注意|費用|作業/.test(m[1])) r.notes.push([m[1], m[2]]);
    else r.effect[m[1]] = m[2];
  }
  return r;
}
const askOf = slug => S.board?.asks.find(q => q.app === slug);
// 「後で」は書いた時の版の間だけ効く。次の版になったら、自動で今の番に戻る
const laterOf = a => { const l = parseAsk(askOf(a.slug)).later; return l && l.rev === a.rev ? l.why : ""; };
// Mac に提出の仕組みが入っていれば、board のアプリに release がある（まだ何もなければ null）
const autoRelease = a => "release" in a;
const payForm = p => FORMS[p?.type]?.[0] || "";
const money = p => [p.JPY && `¥${p.JPY.toLocaleString("ja-JP")}`, p.USD && `$${p.USD}`, p.GBP && `£${p.GBP}`, p.EUR && `${p.EUR} €`].filter(Boolean).join(" / ");
const priceText = p => !p ? "" : p.type !== "subscription" ? money(p) : [`年額 ${money(p)}`, p.monthly && `月額 ${money(p.monthly)}`, p.trialDays && `${p.trialDays}日間は無料`].filter(Boolean).join("、");
const reviewable = a => !a.auto && a.status === "review-ready" && !waiting("app.release", a.slug);
function todo() {   // 今やること。手直し中のアプリと「後で」のアプリは入れない
  const b = S.board; if (!b) return [];
  return [...b.asks.filter(q => !q.app && !waiting("ask.answer", q.id)), ...b.apps.filter(a => reviewable(a) && !laterOf(a)).map(a => ({app: a.slug}))];
}
const todoLater = () => (S.board?.apps || []).filter(a => reviewable(a) && laterOf(a));
function badge() { const n = todo().length, b = $("#badge"); b.hidden = !n; b.textContent = n; b.setAttribute("aria-label", `あなたの番 ${n}件`); }

function macLine() {
  const m = S.board.mac, last = new Date(m.lastRunAt), n = new Date();
  if (m.stopped) return `<p class="mac bad"><i></i>開発は止まっています。最後の作業 ${when(m.lastRunAt)}</p>`;
  if (!m.readTimes.length) return `<p class="mac"><i></i>Macの最後の作業 ${when(m.lastRunAt)}。判断を読む予定は、まだ登録されていません</p>`;
  const slots = [-2, -1, 0, 1, 2].flatMap(k => m.readTimes.map(t => { const [h, mi] = t.split(":"); return new Date(n.getFullYear(), n.getMonth(), n.getDate() + k, +h, +mi); }))
    .filter(t => !m.readDays || m.readDays.includes(t.getDay()));   // 読まない曜日（日曜）は数えない
  const missed = slots.filter(t => +t + 60 * 6e4 < n && t > last).length, next = slots.find(t => t > n);
  return missed ? `<p class="mac bad"><i></i>Macが止まっているようです。最後の作業 ${when(m.lastRunAt)}</p>`
    : `<p class="mac"><i></i>Macの最後の作業 ${when(m.lastRunAt)}。次に読むのは ${when(next)}</p>`;
}
function expiry() {
  const e = store.get("tokenExp"); if (!e) return "";
  const left = Math.ceil((new Date(e + "T00:00") - Date.now()) / 864e5);
  return left <= 14 ? `<p class="banner">${left > 0 ? `鍵の期限まであと${left}日です` : "鍵の期限が切れています"}。GitHubで作り直し、設定に貼ってください</p>` : "";
}

// Mac が反映しなかった判断のうち、まだ「送った判断」で見ていないもの
const refused = () => (S.board?.receipts || []).filter(r => r.status !== "applied" && !(store.get("seenRefused") || []).includes(r.id));

// ───── 事業 ─────
// 売上、審査、レビューは Mac が日曜に読んだもの（business.json）。開発の数は今の状態から数える
const yen = p => { const k = Object.keys(p).sort((a, b) => (b === "JPY") - (a === "JPY") || a.localeCompare(b)); return k.map(c => { try { return new Intl.NumberFormat("ja-JP", {style: "currency", currency: c}).format(p[c]); } catch { return `${p[c]} ${c}`; } }); };
const addDays = (day, n) => { const [y, m, d] = day.split("-").map(Number), x = new Date(Date.UTC(y, m - 1, d + n)); return x.toISOString().slice(0, 10); };
const md = day => `${+day.slice(5, 7)}/${+day.slice(8, 10)}`;
const weekName = day => `${md(addDays(day, -6))}〜${md(day)}`;   // 記録の日付は、週の終わりの日曜
function sumSales(rows) {
  const r = {downloads: 0, purchases: 0, refunds: 0, proceeds: {}};
  for (const x of rows) {
    for (const k of ["downloads", "purchases", "refunds"]) r[k] += x[k];
    for (const [c, n] of Object.entries(x.proceeds)) r.proceeds[c] = Math.round(((r.proceeds[c] || 0) + n) * 100) / 100;
  }
  return r;
}
const moneyLines = p => yen(p).map(x => `<b>${esc(x)}</b>`).join("") || "<b>0</b>";
function bizSales(z, live) {
  const rows = Object.values(z?.apps || {}).flatMap(a => a.sales), lost = (z?.failed || []).some(x => x.includes("売上とダウンロード"));
  if (!rows.length) {
    const why = !live && !Object.keys(z?.apps || {}).length ? "まだ公開したアプリがないため、売上はありません" : z && !z.vendor ? "売上を読む番号がまだMacに入っていないため、読めません" : lost ? "売上を読めませんでした。0円という意味ではありません" : "売上はまだ読んでいません。日曜にまとめて読みます";
    return `<h2>売上</h2><div class="card pad"><b>まだ数字がありません</b><p class="sub">${why}</p></div>`;
  }
  const weeks = [...new Set(rows.map(r => r.week))].sort().reverse(), top = weeks[0], of = w => sumSales(rows.filter(r => r.week === w));
  const now = of(top), before = weeks.includes(addDays(top, -7)) ? of(addDays(top, -7)) : null, all = sumSales(rows);
  const line = [...Array(8)].map((_, k) => addDays(top, -7 * k)).filter(w => w >= weeks[weeks.length - 1]).map(w => [w, weeks.includes(w) ? of(w) : null]);
  const max = Math.max(1, ...line.map(([, x]) => x?.downloads || 0)), prev = k => before ? `<br>前の週 ${before[k]}` : "";
  return (lost ? `<p class="banner">最新の週の売上は読めませんでした。下は前に読めた週の数字です</p>` : "") +
    `<h2>売上（${weekName(top)}）</h2><div class="card pad money">${moneyLines(now.proceeds)}<p class="sub">手数料を引いた、受け取る額${before ? `。前の週は ${esc(yen(before.proceeds).join("、") || "0")}` : ""}</p></div>
    <div class="k3 flat"><div><b>${now.downloads}</b><small>ダウンロード${prev("downloads")}</small></div><div><b>${now.purchases}</b><small>アプリ内の購入${prev("purchases")}</small></div><div><b>${now.refunds}</b><small>返金${prev("refunds")}</small></div></div>
    <h2>週ごとのダウンロード</h2><div class="card bars">${line.map(([w, x]) => `<div class="item"><div class="top"><b>${weekName(w)}</b><small>${x ? `${x.downloads}件、購入${x.purchases}件` : "読めなかった週"}</small></div>${x ? `<meter min="0" max="${max}" value="${x.downloads}" aria-label="${weekName(w)}のダウンロード">${x.downloads}</meter>` : ""}</div>`).join("")}</div>
    <h2>記録のある${weeks.length}週の合計</h2><div class="card pad money">${moneyLines(all.proceeds)}<p class="sub">ダウンロード${all.downloads}件、アプリ内の購入${all.purchases}件、返金${all.refunds}件</p></div>` +
    (S.board.apps.some(a => a.price?.type === "paid") ? `<p class="note">「先に払う」アプリは、ダウンロードがそのまま購入です</p>` : "");
}

// ───── 画面 ─────
const V = {
  biz() {
    const b = S.board, z = S.biz, info = a => z?.apps?.[a.slug], v = verdicts(), g = approved();
    const live = b.apps.filter(a => info(a)?.live), rest = b.apps.filter(a => !info(a)?.live), n = (...s) => rest.filter(a => s.includes(a.status)).length;
    const auto = b.apps.some(a => a.auto), okd = b.apps.filter(a => ["approved-for-submit", "submitted"].includes(a.status) || a.auto?.ready).length, good = b.apps.filter(a => a.rating >= 4).length;
    const goal = (t, x, need) => `<div class="row"><span class="g"><b>${t}</b></span><span class="tag ${x >= need ? "" : "w"}">${x} / ${need}本</span></div>`;
    const before = z?.joined || live.length || n("submitted") ? "" : `<h2>売り始めるまで</h2><div class="card"><div class="row"><span class="g"><b>Apple Developer Program</b><small>登録すると、審査に出して売れるようになります${z?.decideOn ? `。${esc(z.decideOn)}に登録するか決めます` : ""}</small></span><span class="tag w">未登録</span></div>${auto ? goal("自動の点検を全部通ったアプリ", okd, 2) : goal("審査前の確認でOKにしたアプリ", okd, 2) + goal("iPhoneで4点以上をつけたアプリ", good, 1)}</div><p class="note">登録するかを決める条件のうち、数えられるものです。</p>`;
    const idea = {none: 0, ng: 0}; for (const id of allIds()) if (!isStarted(id) && v[id] !== "ok") idea[v[id] || "none"]++;
    const appRow = a => {
      const x = info(a), s = x?.sales[0], c = x?.crashes, [t, k] = stateOf(a), word = x?.live && x.state !== "公開中" ? `公開中（次の版: ${x.state || "不明"}）` : x?.state || t;
      const more = x ? [s ? `${weekName(s.week)}: ダウンロード${s.downloads}、購入${s.purchases}` : "", `クラッシュ ${c?.length ? `${c[0].total}件` : "数字なし"}`].filter(Boolean).join("。") : "";
      return `<a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b><small>${esc([a.price?.JPY && `${a.price.type === "subscription" ? "年額 " : ""}¥${a.price.JPY.toLocaleString("ja-JP")}`, payForm(a.price)].filter(Boolean).join("、") || "値段はまだ")}</small>${more ? `<small>${esc(more)}</small>` : ""}</span><span class="tag ${/却下|受け付け/.test(word) ? "w" : x?.state ? "" : k}">${esc(word)}</span></a>`;
    };
    const stars = [5, 4, 3, 2, 1].map(k => [k, Object.values(z?.apps || {}).reduce((s, a) => s + (a.stars[k] || 0), 0)]), votes = stars.reduce((s, [, x]) => s + x, 0);
    const reviews = !Object.keys(z?.apps || {}).length ? "" : `<h2>レビュー <b>${votes}</b></h2>` + (votes ? `<div class="card bars">${stars.map(([k, x]) => `<div class="item"><div class="top"><b>星${k}</b><small>${x}件</small></div><meter min="0" max="${votes}" value="${x}" aria-label="星${k}">${x}</meter></div>`).join("")}</div>
      <h2>新しく見つけたレビュー</h2><div class="card">${z.reviews.map(r => `<div class="item"><div class="top"><b>${esc(r.title)}</b><small>星${+r.rating}</small></div><p class="quote">${esc(r.body)}</p><p class="sub">${esc([appOf(r.app)?.name || r.app, CC[{gb: "UK"}[r.country] || r.country.toUpperCase()] || r.country, `${when(r.at)}に見つけた`].join("、"))}</p></div>`).join("")}</div>` : `<p class="note">見つかったレビューはまだありません</p>`) + `<p class="note">文のあるレビューだけです。星1は平日も、ほかは日曜に、日本、アメリカ、イギリス、ドイツ、フランスの分を読みます。</p>`;
    return bizSales(z, live.length) + before +
      `<h2>アプリ <b>${b.apps.length}</b></h2><div class="k3 k4"><div><b>${live.length}</b><small>公開中</small></div><div><b>${n("submitted", "approved-for-submit")}</b><small>審査と準備</small></div><div><b>${n("review-ready")}</b><small>${auto ? "提出待ち" : "確認待ち"}</small></div><div><b>${n("building")}</b><small>開発中</small></div></div>` +
      (b.apps.length ? `<div class="card wide-gap">${[...live, ...rest].map(appRow).join("")}</div>` : "") + reviews +
      `<h2>案</h2><div class="k3 flat"><div><b>${idea.none}</b><small>未確認</small></div><div><b>${g.ready.length + g.next.length}</b><small>これから作る</small></div><div><b>${idea.ng}</b><small>NG</small></div></div>` +
      (z?.failed?.length ? `<h2>読めなかったもの</h2>${list(z.failed)}` : "") +
      `<p class="note">${z?.checkedAt ? `売上とクラッシュは ${when(z.checkedAt)} に読んだものです。` : ""}審査の状態、売上、クラッシュは日曜に1回、アプリの段階と案は作業のたびに新しくなります。</p>`;
  },
  today() {
    const b = S.board, rows = todo(), q = queue();
    const row = r => {
      if (r.app) {
        const a = appOf(r.app), t = a.tests;
        return `<a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b><small>iPhoneで触って、審査に出してよいか決める${t ? `。テスト${t.passed}件に合格${t.failed ? `、${t.failed}件が不合格` : ""}` : ""}</small></span>${icon("next")}</a>`;
      }
      const p = parseAsk(r), what = p.kind === "作業" ? `作業${p.steps.length ? `（手順${p.steps.length}つ）` : ""}${p.where ? `。${p.where}` : ""}` : p.kind === "返事" ? "返事をするだけ" : `${r.date.slice(5).replace("-", "/")}から`;
      return `<button type="button" class="row" data-act="ask" data-id="${esc(r.id)}"><span class="g"><b>${esc(r.title)}</b><small>${esc(what)}</small></span>${icon("next")}</button>`;
    };
    const wait = todoLater();
    const dev = b.apps.filter(a => a.status === "building");
    const no = refused().length;
    return expiry() + (pushLost() ? `<p class="banner">通知が切れています。<a href="#/set">設定</a>でもう一度オンにしてください</p>` : "") + macLine() + (no ? `<div class="card"><a class="row" href="#/ask"><span class="g"><b>反映されなかった判断が${no}件あります</b><small>理由を見る</small></span>${icon("next")}</a></div>` : "") +
      `<h2>あなたの番 <b class="${rows.length ? "hot" : ""}">${rows.length}</b></h2>` + (rows.length ? `<div class="card">${rows.map(row).join("")}</div>` : `<p class="note">今やることはありません</p>`) +
      (wait.length ? `<h2>後でお願いするもの <b>${wait.length}</b></h2><div class="card">${wait.map(a => `<a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b><small>${esc(laterOf(a))}</small></span>${icon("next")}</a>`).join("")}</div>` : "") +
      `<h2>開発中 <b>${dev.length}</b></h2>` + (dev.length ? `<div class="card">${dev.map(a => `<a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b>${segs(a)}</span><span class="tag s">${esc(stateOf(a)[0])}</span></a>`).join("")}</div>` : `<p class="note">開発中のアプリはありません</p>`) +
      (q.length ? `<h2>次に作る順番 <b>${q.length}</b></h2><div class="card"><a class="row" href="#/queue"><span class="g"><b>${esc(label(q[0]))} ${esc(nameOf(q[0]))}</b><small>${q.length > 1 ? `ほか${q.length - 1}件。` : ""}順番を見る、変える</small></span>${icon("next")}</a></div>` : "") +
      (pageOf("weekly") ? `<h2>読む</h2><div class="card">${pageRow("weekly", pageOf("weekly").title, `${pageOf("weekly").date.slice(5).replace("-", "/")}の内容`)}</div>` : "");
  },
  page(id) {
    const p = pageOf(id); if (!p) return empty("このページは見つかりません");
    return `<div id="page" data-page="${esc(id)}" aria-live="polite"><h2 class="lead">${esc(p.title)}</h2><p class="note">読んでいます…</p></div>`;
  },
  ideas() {
    const f = filter, v = verdicts(), g = approved(), count = {none: 0, ok: 0, ng: 0, done: g.done.length};
    for (const id of allIds()) if (!isStarted(id)) count[v[id] || "none"]++;
    count.ok = g.doing.length + g.ready.length + g.next.length;
    const ls = [...new Set(S.ideas.flatMap(i => i.l))].sort(), n = l => S.ideas.filter(i => i.T == l).length;
    const opt = (val, t, cur) => `<option value="${esc(val)}"${String(cur) === String(val) ? " selected" : ""}>${esc(t)}</option>`;
    return `<div class="find"><input id="q" type="search" enterkeyhint="search" placeholder="番号や言葉で探す" aria-label="番号や言葉で探す" value="${esc(f.q)}">
      <div class="tabs">${[["none", "未確認"], ["ok", "承認済"], ["ng", "NG"], ["done", "実装済"]].map(([k, t]) => `<button type="button" data-act="seg" data-id="${k}" aria-pressed="${f.v === k}">${t}<br>${count[k]}</button>`).join("")}</div></div>
      <div class="card"><a class="row" href="#/browse"><span class="g"><b>まとめから探す</b><small>分野、次に作るならこの案、売る時期、一緒に売る組</small></span>${icon("next")}</a></div>
      <div class="picks"${f.v === "ok" || f.v === "done" ? " hidden" : ""}><select id="fs" aria-label="並び順">${Object.entries(SORT).map(([k, t]) => opt(k, t, f.s)).join("")}</select><select id="fT" aria-label="おすすめ度">${opt("", "おすすめ度", f.T)}${opt("w", "今週の3案", f.T)}${[1, 2, 3, 4].map(l => opt(l, `${LEVEL[l]} ${n(l)}`, f.T)).join("")}</select>
      <select id="fl" aria-label="国">${opt("", "国", f.l)}${ls.map(l => opt(l, CC[l] || l, f.l)).join("")}</select>
      <select id="ff" aria-label="料金の形">${opt("", "料金の形", f.f)}${Object.entries(FORMS).map(([k, t]) => opt(k, `${t[0]} ${S.ideas.filter(i => i.f === k).length}`, f.f)).join("")}</select>
      <select id="fp" aria-label="値段">${opt("", "値段", f.p)}${Object.entries(PRICES).map(([k, p]) => opt(k, p[0], f.p)).join("")}</select>
      <select id="fc" aria-label="分野">${opt("", "分野", f.c)}${(S.meta?.cats || []).map((c, k) => opt(k, `${c.n} ${S.ideas.filter(i => i.c === k).length}`, f.c)).join("")}</select>
      <select id="fo" aria-label="売れる時期">${opt("", "時期", f.o)}${[...Array(12)].map((_, k) => opt(k + 1, `${k + 1}月`, f.o)).join("")}</select>
      <select id="fa" aria-label="種類">${opt("", "種類", f.a)}${Object.entries(KIND).map(([k, t]) => opt(k, `${t} ${S.ideas.filter(i => inKind(i, k)).length}`, f.a)).join("")}</select></div>
      <div id="list"></div>`;
  },
  browse() {
    const m = S.meta; if (!m) return empty("まとめをまだ読めていません");
    const go = (k, v, t, n) => `<button type="button" class="tile" data-act="pick" data-id="${k}" data-val="${v}"><b>${esc(t)}</b><small>${n}案</small></button>`, cnt = f => S.ideas.filter(f).length;
    return `<h2>次に作るならこの${m.top.length}案</h2><div class="shots strip">${m.top.map(n => { const i = ideaOf2(`P${n}`); return i ? `<a href="#/idea/P${n}"><span data-mock="${n}"></span><b>${n} ${esc(i.t)}</b><small>${esc(pOf(`P${n}`))}</small></a>` : ""; }).join("")}</div>
      <h2>すすめる理由</h2><div class="card">${m.why.map((w, k) => `<a class="row" href="#/read/why${k}"><span class="g"><b>${esc(w.t)}</b><small>選んだ理由と、先に確かめること</small></span>${icon("next")}</a>`).join("")}<a class="row" href="#/read/sets"><span class="g"><b>一緒に作って一緒に売る${m.sets.length}組</b></span>${icon("next")}</a></div>
      <h2>分野</h2><div class="tiles">${m.cats.map((c, k) => go("c", k, c.n, cnt(i => i.c === k))).join("")}</div>
      <h2>売れる時期</h2><div class="tiles mon">${[...Array(12)].map((_, k) => go("o", k + 1, `${k + 1}月`, cnt(i => i.T != 4 && i.o?.includes(k + 1)))).join("")}</div><p class="note">店に出すのは、この1か月から2か月前が目安です。「今は弱い」案は除いています。</p>
      <h2>種類</h2><div class="tiles">${Object.entries(KIND).map(([k, t]) => go("a", k, t, cnt(i => inKind(i, k)))).join("")}</div>
      <h2>読み物</h2><div class="card">${m.pages.map(p => `<a class="row" href="#/read/${esc(p.id)}"><span class="g"><b>${esc(p.t)}</b></span>${icon("next")}</a>`).join("")}</div>`;
  },
  read(id) {
    const m = S.meta, w = /^why\d$/.test(id) && m?.why[id[3]], p = m?.pages.find(p => p.id === id);
    if (w) return `<h2 class="lead">${esc(w.t)}</h2>${w.list.map(([n, why, check], k) => `<div class="card">${ideaRow(n, `${k + 1}位`)}<div class="item"><p>${esc(why)}</p><p class="quote">先に確かめること：${esc(check)}</p></div></div>`).join("")}`;
    if (id === "sets" && m) return `<h2 class="lead">一緒に作って一緒に売る組</h2><p class="note">同じ人が続けて買いそうで、部品も使い回せる案を組にしました。1本目が売れてから2本目を作る順がおすすめです。</p>${m.sets.map(s => `<h2>${esc(s.t)}</h2><p class="txt">${esc(s.w)}</p><div class="card">${s.n.map(n => ideaRow(n)).join("")}</div>`).join("")}`;
    return p ? `<h2 class="lead">${esc(p.t)}</h2>${clean(p.html)}` : empty("この読み物は見つかりません");
  },
  queue() {
    const q = order || queue(), pend = waiting("queue.order");
    if (!q.length) return empty("これから作る案はまだありません");
    return `<p class="note">上から順に作ります。今の開発が終わり次第、始めます（週2本まで）。</p><h2>作る順番</h2><div class="card">${q.map((id, i) => `<div class="row"><span class="num">${i + 1}</span><a class="g" href="#/idea/${esc(id)}"><b>${esc(nameOf(id))}</b><small>${esc(label(id))}</small></a>
      <span class="move"><button type="button" data-act="move" data-id="${i}" data-to="-1" aria-label="${esc(nameOf(id))}を上へ"${i ? "" : " disabled"}>${icon("up")}</button><button type="button" data-act="move" data-id="${i}" data-to="1" aria-label="${esc(nameOf(id))}を下へ"${i < q.length - 1 ? "" : " disabled"}>${icon("down")}</button></span></div>`).join("")}</div>
      ${order ? `<button type="button" class="btn ok wide" data-act="saveOrder">この順番を送る</button><button type="button" class="btn text wide" data-act="resetOrder">元に戻す</button>` : pend ? `<p class="note">並べ替えを送りました。Macの返事を待っています</p>` : ""}`;
  },
  idea(id) {
    const i = ideaOf(id); if (!i) return empty("この案は見つかりません");
    const v = verdicts()[id], p = waiting("idea.verdict", id), made = S.board.apps.find(a => a.idea === id);
    const mark = made && made.status !== "building" ? "実装済" : isStarted(id) ? `承認済${made?.status === "building" ? "（実装中）" : ""}` : v ? `${VERDICT[v]}にしました${p ? "。Macの返事を待っています" : ""}` : "";
    const note = S.board.decisions[id]?.note;
    const top = (tag, lead) => `<p class="tag">${esc(tag)}</p><h2 class="lead">${esc(i.t)}</h2>${para(lead)}${mark ? `<p class="note"><b>${mark}</b>${note && !p ? `「${esc(note)}」` : ""}</p>` : ""}`;
    if (i.w) {
      const w = i.w;
      return top(`${S.weekly.week} の${w.rank}位、${w.total}点`, w.problem) + `${w.pricing ? "" : `<div class="card pad"><b>${esc(w.monetization)}</b></div>`}${pricing(w.pricing)}<div id="weekly" data-idea="${esc(id)}" aria-live="polite"></div>` + block("だれのため", para(w.who)) + block("ほかとの違い", para(w.differentiation)) + block("お金を払う理由", para(w.whyPay)) + block("売れている証拠", para(w.proofNote)) +
        block("競合", `<div class="card">${(w.competitors || []).map(c => `<div class="row"><span class="g"><b>${esc(c.name)}</b><small>${esc(c.complaint)}</small></span></div>`).join("")}</div>`);
    }
    return top([i.s5 ? `${total(id)}点` : "", LEVEL[i.T], catOf(i)].filter(Boolean).join("　"), i.d + "。") + `<div class="shots mocks" data-mock="${i.n}" data-all="1"></div><div class="k3"><div><b>${esc(pOf(id))}</b><small>${formOf(id) ? FORMS[formOf(id)][0] : "値段"}</small></div><div><b>${esc(CC[i.l[0]] || i.l[0])}</b><small>売る国${i.l.length > 1 ? ` ほか${i.l.length - 1}` : ""}</small></div><div><b id="v1n">…</b><small>最初の機能</small></div></div><div id="detail" aria-live="polite"><p class="note">くわしい内容を読んでいます…</p></div>`;
  },
  apps() {
    return (S.board.apps.length ? S.board.apps.map(a => { const [t, c] = stateOf(a); return `<div class="card"><a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b><small>${esc(a.about || "")}</small>${segs(a)}</span><span class="tag ${c}">${esc(t)}</span></a></div>`; }).join("") : empty("アプリはまだありません")) + `<p class="note">${STAGES}</p>`;
  },
  app(slug) {
    const a = appOf(slug); if (!a) return empty("このアプリは見つかりません");
    const page = pageOf(`review-${slug}`), points = page?.ask.length ? page.ask : a.points, strip = page?.strip || [];
    const t = a.tests, pr = a.price?.JPY, rate = waiting("app.rating", slug)?.d.value ?? a.rating, review = a.status !== "building", fixes = [...a.fixes.map(f => f.note), ...sent().filter(x => x.d.type === "app.fix" && x.d.target === slug).map(x => x.d.note + "（送信中）")];
    const why = a.auto ? "" : laterOf(a), info = parseAsk(askOf(slug)).text;
    const held = a.auto && heldOf(a);
    // 本人の確認は求めない（12/27）。点数と「特に見てほしい点」は、前の仕組みの記録だけに残す
    const guide = a.auto && READY.includes(a.status) ? `<h2>リリース</h2><div class="card pad"><b>${held ? "審査には出しません" : "確認なしで、自動で審査に出ます"}</b><p class="sub">${held ? "「出す」を押すまで止めておきます" : `テストと点検を全部通ると審査に出て、審査に通ると公開されます。${a.auto.joined ? "" : "Apple Developer Program の登録が済むまでは出しません。"}止めたい時は、下の「出さない」を押してください`}</p>${!held && a.release?.note ? `<p class="txt pre">${esc(a.release.note)}</p>` : ""}</div>${a.auto.unchecked.length ? `<h2>本物の端末で確かめていないこと</h2><p class="note">確かめてもらう必要はありません。記録として残しています</p>${list(a.auto.unchecked)}` : ""}` : !reviewable(a) ? "" : why ? `<h2>やること</h2><div class="card pad"><b>今はありません</b><p class="sub">${esc(why)}</p></div>` :
      `<h2>やること</h2><ol class="list"><li>iPhoneで「${esc(a.name)}」を開いて触る</li>${points.length ? "<li>下の「特に見てほしい点」を確かめる</li>" : ""}<li>いちばん下で1〜5点をつける</li><li>「出してよい」か「直してほしい」を押す</li></ol><p class="note">${autoRelease(a) ? "「出してよい」を押すと、価格の設定から審査への提出まで自動で進みます" : "「出してよい」を押しても、審査にはまだ出ません"}</p>`;
    const sending = a.release?.note && !(a.auto && READY.includes(a.status)) && ["approved-for-submit", "submitted"].includes(a.status) ? `<h2>審査への提出</h2><div class="card pad"><p class="txt pre">${esc(a.release.note)}</p></div>` : "";
    return `<p class="tag ${why ? "s" : stateOf(a)[1]}">${why ? "作り直しの前" : esc(stateOf(a)[0])}</p>${para(a.about)}${segs(a)}${guide}${sending}` +
      (strip.length ? `<h2>画面</h2>${pics(strip.map((img, i) => ({img, cap: `画面${i + 1}`})))}` : a.shots.length ? `<h2>画面</h2><div class="shots">${a.shots.map((s, i) => `<button type="button" data-act="photo" data-id="${i}" aria-label="画面${i + 1}を大きく見る"><img data-shot="${esc(s)}" alt="${esc(a.name)}の画面${i + 1}"></button>`).join("")}</div>` : "") +
      `<div class="k3"><div><b>${t ? `${t.passed}件` : "不明"}</b><small>テスト合格${t?.failed ? `、${t.failed}件不合格` : ""}</small></div><div><b>${a.lookScore != null ? `${a.lookScore}点` : "まだ"}</b><small>見た目の点</small></div><div><b>${pr ? `¥${pr.toLocaleString("ja-JP")}` : "まだ"}</b><small>${pr && payForm(a.price) || "値段"}</small></div></div>` +
      (a.provisional ? `<p class="note">名前は仮です</p>` : "") +
      (points.length ? `<h2>${a.auto ? "気になる点" : "特に見てほしい点"}</h2><ul class="list">${points.map(x => `<li>${rich(x)}</li>`).join("")}</ul><p class="note">${esc((page?.date || a.pointsDate || "").slice(5).replace("-", "/"))}に確認ページを作った時の内容です</p>` : "") +
      (info.length ? `<h2>知っておいてほしいこと</h2>${info.map(para).join("")}` : "") +
      (page ? `<h2>くわしく見る</h2><div class="card">${pageRow(`review-${slug}`, "審査前のまとめ", "検索での見え方、関門の結果、点数、ストアの文")}</div>` : "") +
      (fixes.length ? `<h2>直す点</h2>${list(fixes)}` : "") +
      (review && !a.auto ? `<h2>iPhoneで触った点数</h2><div class="stars">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-act="rate" data-id="${n}" aria-pressed="${rate === n}" aria-label="${n}点">${n}</button>`).join("")}</div>` : "");
  },
  ask() {
    const TYPE = {"push.subscribe": () => "通知を受け取る", "push.unsubscribe": () => "通知を止める", "idea.verdict": r => r.value === "cancel" ? `${nameOf(r.target)}の判断を取り消した` : `${nameOf(r.target)}を${VERDICT[r.value] || r.value}にした`, "queue.order": () => "作る順番を変えた", "app.rating": r => `${appOf(r.target)?.name || r.target}に${r.value}点をつけた`, "app.release": r => `${appOf(r.target)?.name || r.target}を${r.value === "hold" ? "出さない" : "出してよい"}にした`, "app.fix": r => `${appOf(r.target)?.name || r.target}を直してほしい`, "ask.answer": r => `承認待ちに「${{ok: "OK", none: "見送る", done: "終わった"}[r.value] || r.value}」と答えた`};
    const track = (n, last, bad) => `<span class="track"><i class="f">${n ? "送信" : "予約"}</i><i class="${n > 1 ? "f" : ""}">受け取り</i><i class="${bad ? "x" : n > 2 ? "f" : ""}">${last}</i></span>`;
    const mine = [...sent()].reverse().map(x => `<div class="item"><div class="top"><b>${esc(x.label)}</b><small>${when(x.d.at)}</small></div>${x.d.note ? `<p class="quote">${esc(x.d.note)}</p>` : ""}${track(x.state === "sent" ? 1 : 0, "反映")}<button type="button" class="btn text" data-act="undo" data-id="${esc(x.d.id)}">取り消す</button></div>`);
    const done = [...(S.board?.receipts || [])].reverse().map(r => { const bad = r.status !== "applied"; return `<div class="item"><div class="top"><b>${esc(TYPE[r.type]?.(r) || "形の分からない判断")}</b><small>${when(r.at)}</small></div>${r.note ? `<p class="quote">${esc(r.note)}</p>` : ""}${track(3, {applied: "反映", "needs-check": "確認が要る"}[r.status] || "断った", bad)}<p class="note">${esc(r.summary)}</p></div>`; });
    return `<h2>まだ返事がないもの <b>${mine.length}</b></h2>${mine.length ? `<div class="card">${mine.join("")}</div>` : `<p class="note">ありません</p>`}
      <h2>Macの返事</h2>${done.length ? `<div class="card">${done.join("")}</div><p class="note">覚えのない判断があれば、GitHubで鍵を消してください</p>` : `<p class="note">まだありません</p>`}`;
  },
  set() {
    const c = cfg(), exp = store.get("tokenExp"), q = sent().filter(x => x.state === "queued").length;
    return `${c.token ? expiry() : `<p class="txt">最初に、置き場の名前と鍵を入れてください。鍵はこの端末の中だけに保存します。</p>`}
      <h2>つながり</h2><form id="conn"><label class="field"><span>連絡用の置き場</span><input id="repo" value="${esc(c.repo)}" placeholder="名前/リポジトリ" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off"></label>
      <label class="field"><span>鍵${c.token ? "（保存済み。変える時だけ貼る）" : ""}</span><input id="token" type="password" placeholder="${c.token ? "••••••••" : "ここに貼る"}" autocomplete="off"></label>
      <label class="field"><span>鍵の期限（作る時に選んだ日）</span><input id="exp" type="date" value="${esc(exp || inDays(90))}"></label>
      <button class="btn ok wide">保存してつなぐ</button></form>
      ${c.token ? `<div class="card wide-gap"><div class="row"><span class="g"><b>状態</b></span><span class="tag ${problem ? "w" : ""}">${problem ? "つながらない" : S.at && !S.stale ? "読めています" : "確認中"}</span></div><div class="row"><span class="g"><b>鍵の期限</b><small>14日前から知らせます</small></span><span class="end">${exp ? esc(exp.replaceAll("-", "/")) : "不明"}</span></div><div class="row"><span class="g"><b>まだ送れていない判断</b></span><span class="end">${q}件</span></div>
      <a class="row" href="#/ask"><span class="g"><b>送った判断</b><small>Macの返事を見る、取り消す${sent().length ? `。返事待ち${sent().length}件` : ""}</small></span>${icon("next")}</a></div>
      <h2>通知</h2><div class="card"><div class="row"><span class="g"><b>この端末への通知</b><small>${esc(pushState()[1])}</small></span><span class="tag">${esc(pushState()[0])}</span></div></div>
      ${{on: `<button type="button" class="btn ok wide" data-act="pushOn">通知を受け取る</button>`, off: `<button type="button" class="btn text wide" data-act="pushOff">通知を止める</button>`}[pushState()[2]] || ""}
      <h2>開発</h2><div class="card"><div class="row"><span class="g"><b>開発を止める、再開する</b><small>次の段階で使えます</small></span></div></div>
      <h2>この端末</h2><div class="card"><button type="button" class="row" data-act="wipe"><span class="g"><b>鍵と控えを消す</b><small>なくした時や機種変更の時</small></span></button></div>` : ""}`;
  },
};
const TITLE = {today: "今日", ideas: "案", browse: "まとめ", read: "読み物", queue: "作る順番", page: "ページ", apps: "アプリ", biz: "事業", ask: "送った判断", set: "設定"};
const pageTab = id => id.startsWith("review-") ? "apps" : "ideas";
const TAB = {page: "", idea: "ideas", browse: "ideas", read: "ideas", queue: "ideas", app: "apps", ask: "set", set: ""};

// ───── 案の一覧 ─────
const NOFILTER = {q: "", v: "none", T: "", l: "", p: "", f: "", c: "", o: "", a: "", s: ""};
let filter = {...NOFILTER}, shown = 60, order = null;
const allIds = () => [...(S.weekly?.ideas || []).map(i => i.id), ...S.ideas.map(i => `P${i.n}`)];
function matches() {
  const f = filter, v = verdicts(), q = f.q.normalize("NFKC").trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean), isNum = /^\d+番?$/.test(q);
  const hit = allIds().filter(id => {
    const i = ideaOf2(id);
    if (isNum) return num(id) === String(parseInt(q, 10));
    if ((v[id] || "none") !== f.v || isStarted(id)) return false;
    if (f.f && formOf(id) !== f.f) return false;
    const y = parseFloat(pOf(id).replace(/[^\d.]/g, "")), p = PRICES[f.p], inPrice = !p || (y >= p[1] && y < p[2]);
    if (i.w) return (!f.T || f.T === "w") && !f.l && inPrice && !f.c && !f.o && !f.a && words.every(x => `${i.t} ${i.w.problem}`.toLowerCase().includes(x));
    return f.T !== "w" && (!f.T || i.T == f.T) && (!f.l || i.l.includes(f.l)) && inPrice &&
      (f.c === "" || i.c === +f.c) && (!f.o || (i.o?.includes(+f.o) && (f.T || i.T != 4))) && (!f.a || inKind(i, f.a)) &&
      words.every(x => `${i.t} ${i.on || ""} ${i.d} ${catOf(i)} ${i.l.map(l => CC[l] || l).join(" ")}`.toLowerCase().includes(x));
  });
  if (f.s) hit.sort((a, b) => ((ideaOf2(a).n || 1e9) - (ideaOf2(b).n || 1e9)) * (f.s === "new" ? -1 : 1));   // 番号のない今週の案は、いちばん新しい扱い
  else hit.sort(byTotal);
  return hit;
}
let byId = new Map(), byIdFor = null;
function ideaOf2(id) {
  if (byIdFor !== S.ideas) { byId = new Map(S.ideas.map(i => [`P${i.n}`, i])); byIdFor = S.ideas; }
  return byId.get(id) || ideaOf(id);
}
// 一覧に出す値段。作り始めた案はアプリの値段、今週の案はお勧めの形の値段、ほかは案に書かれた値段
const PKEY = {paid: "paid", "one-time": "oneTime", subscription: "subscription"};
const short = p => p?.USD ? `$${p.USD}` : p?.JPY ? `¥${p.JPY.toLocaleString("ja-JP")}` : "";
function pOf(id) {
  const i = ideaOf2(id), k = formOf(id), p = short(S.board?.apps.find(a => a.idea === id)?.price) || (i?.w ? short(i.w.pricing?.[PKEY[k]]) : i?.p);
  return p ? p + (k === "subscription" ? "/年" : "") : "値段はまだ";
}
// 今週の案の、3つの形の比べ
function pricing(p) {
  if (!FORMS[p?.recommend]) return "";
  const row = ([k, key]) => {
    const x = p[key]; if (!x) return "";
    return `<div class="item"><div class="top"><b>${FORMS[k][0]}</b>${k === p.recommend ? `<span class="tag">お勧め</span>` : ""}</div>${money(x) ? `<p>${esc(priceText({...x, type: k}))}</p>` : ""}${[["良い点", x.good], ["弱い点", x.bad]].filter(([, v]) => v).map(([t, v]) => `<p class="sub">${t}：${esc(v)}</p>`).join("")}</div>`;
  };
  return `<h2>料金の形</h2><div class="card pad"><b>お勧めは「${FORMS[p.recommend][0]}」</b><p class="sub">${esc(p.why)}${p.confidence ? `（確かさ：${esc(p.confidence)}）` : ""}</p></div><div class="card wide-gap">${[["paid", "paid"], ["one-time", "oneTime"], ["subscription", "subscription"]].map(row).join("")}</div>`;
}
const points100 = (n, sub) => `<span class="pt"><b>${n ?? "−"}${n == null ? "" : "<i>点</i>"}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>`;
function drawList() {
  const box = $("#list"); if (!box) return;
  if (filter.v === "ok" || filter.v === "done") {
    const words = filter.q.normalize("NFKC").trim().toLowerCase().replace(/^(\d+)番$/, "$1").split(/\s+/).filter(Boolean), g = approved();
    const has = (...t) => words.every(x => t.join(" ").toLowerCase().includes(x)), hasIdea = id => has(nameOf(id), ideaOf(id)?.d || "", num(id));
    const app = a => { const [t, c] = stateOf(a); return `<a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b><small>${esc(a.about || "")}</small><small>${formTag(FORMS[a.price?.type] ? a.price.type : "")}<span class="tag ${c}">${esc(t)}</span></small></span>${points100(total(a.idea), a.idea ? pOf(a.idea) : short(a.price) || "値段はまだ")}</a>`; };
    const idea = id => `<a class="row" href="#/idea/${esc(id)}"><span class="num">${esc(num(id))}</span><span class="g"><b>${esc(nameOf(id))}</b><small>${esc(ideaOf(id)?.d || "")}</small><small>${formTag(formOf(id))}</small></span>${points100(total(id), pOf(id))}</a>`;
    const part = (t, rows, more = "") => rows.length ? `<h2>${t} <b>${rows.length}</b></h2><div class="card">${rows.join("")}${more}</div>` : "";
    const hitApp = a => has(a.name, a.about || "", num(a.idea || ""));
    if (filter.v === "done") {
      const rows = g.done.filter(hitApp).map(app);
      box.innerHTML = rows.length ? `<div class="card">${rows.join("")}</div>` : empty(words.length ? "当てはまるアプリはありません" : "実装済のアプリはまだありません");
      return;
    }
    box.innerHTML = part("実装中", [...g.doing.filter(hitApp).map(app), ...g.ready.filter(hasIdea).map(idea)]) +
      part("これから作る", g.next.filter(hasIdea).map(idea), `<a class="row" href="#/queue"><span class="g"><b>作る順番を変える</b></span>${icon("next")}</a>`) || empty(words.length ? "当てはまる案はありません" : "承認済の案はまだありません");
    return;
  }
  const all = matches();
  box.innerHTML = all.length ? `<div class="card">${all.slice(0, shown).map(id => { const i = ideaOf2(id); return `<a class="row" href="#/idea/${esc(id)}"><span class="num">${esc(num(id))}</span><span class="g"><b>${esc(i.t)}</b><small>${esc(i.w ? i.w.problem : i.d)}</small><small>${formTag(formOf(id))}${i.w ? "今週の3案" : esc([catOf(i), i.l.slice(0, 3).map(l => CC[l] || l).join("、")].filter(Boolean).join("　"))}</small></span>${points100(total(id), pOf(id))}</a>`; }).join("")}</div>${all.length > shown ? `<button type="button" class="btn wide" data-act="more">続きを出す（あと${all.length - shown}件）</button>` : ""}`
    : empty(filter.q || filter.T || filter.l || filter.p || filter.f || filter.c !== "" || filter.o || filter.a ? "当てはまる案はありません" : `${filter.v === "ng" ? "NG" : "未確認"}の案はありません`);
}
async function drawDetail(n) {
  const box = $("#detail"); if (!box) return;
  let x;
  try { x = await detail(n); } catch (e) { if ($("#detail") === box) { $("#v1n").textContent = "−"; box.innerHTML = `<p class="note">くわしい内容を読めませんでした。${esc(e.status ? e.message : "電波のある所でもう一度開いてください")}</p>`; } return; }
  if ($("#detail") !== box || !x) return;
  $("#v1n").textContent = x.v1.length;
  const comp = c => { const u = safeUrl(c.url), body = `<span class="g"><b>${esc(c.name)}</b><small>${esc([c.price, c.rate != null ? `評価${c.rate}（${(+c.cnt || 0).toLocaleString("ja-JP")}件）` : "", c.upd].filter(Boolean).join("、"))}</small><small>${esc(c.note)}</small></span>`; return u ? `<a class="row" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${body}${icon("next")}</a>` : `<div class="row">${body}</div>`; };
  const form = formOf(`P${n}`), u = x.up, i = ideaOf2(`P${n}`), dev = S.meta?.dev[n], app = S.board.apps.find(a => a.idea === `P${n}`);
  const voice = v => { const w = webUrl(v.url), s = esc([v.src, v.date].filter(Boolean).join("、")); return `<li>${esc(v.say)}<small>${w ? `<a href="${esc(w)}" target="_blank" rel="noopener noreferrer">${s}</a>` : s}</small></li>`; };
  box.innerHTML = (app ? `<div class="card wide-gap"><a class="row" href="#/app/${esc(app.slug)}"><span class="g"><b>${esc(app.name)}</b><small>この案から作ったアプリ</small></span>${icon("next")}</a></div>` : "") +
    (u ? block("勝つための核", `<div class="card pad core"><b>${esc(u.core)}</b>${u.chg ? `<p class="sub">${esc(u.chg)}</p>` : ""}${i.on ? `<p class="sub">前の名前：${esc(i.on)}</p>` : ""}${u.act === "弱い" ? `<p class="sub">調べた結果、今の形では勝ちにくいと見ています。</p>` : ""}</div>`) +
      block("調べた競合に見当たらない機能", u.only.length ? `<ul class="list">${u.only.map(o => `<li>${lead2(o.f)}<small>${esc(o.gap)}</small><small>真似されにくさ：${esc(o.hard)}</small></li>`).join("")}</ul>` : "") +
      block("開発中のアプリへの提案", points(u.prop)) +
      block("だれが、いつ困るか", para(u.need.who) + pairs([["どのくらい起きるか", esc(u.need.freq)], ["今のしのぎ方", esc(u.need.now)], ["お金を払っている証拠", esc(u.need.pay)]])) +
      block("見つけた声", (u.need.voices.length ? `<ul class="list">${u.need.voices.map(voice).join("")}</ul>` : para("困っている人の声は、今回は読めませんでした。")) + (u.need.guess ? `<p class="note">まだ推測の所：${esc(u.need.guess)}</p>` : "")) : block("困りごと", para(x.prob))) +
    block("点数", `${i.s5 ? `<div class="card">${RUBRIC.map(([t, m], k) => `<div class="row"><span class="g"><b>${t}</b><small>${esc(x.why?.[k])}</small></span>${points100(i.s5[k], `${m}点中`)}</div>`).join("")}</div><p class="note">合計${total(`P${n}`)}点（100点中）。調べた記録から決まった計算で付けた目安です。作りやすさは${["", "難しい", "ふつう", "やさしい"][x.ease] || "不明"}で、点には入れていません</p>` : ""}${x.ver ? `<p class="note">${esc(x.ver)}</p>` : ""}`) +
    block("心配な点", para(x.risk)) + block("使う流れ", list(x.flow)) + block("最初の機能", points(x.v1)) + block("後から足す機能", points(x.v2)) + block("画面の構成", points(x.scr)) + block("使うiPhoneの機能と許可", para(x.tech)) +
    block("料金の形と値段", `<div class="card pad"><b>${form ? FORMS[form][0] : NOFORM}</b>${form ? `<p class="sub">${FORMS[form][1]}</p>` : ""}</div>` + (app && pOf(`P${n}`) !== i.p ? para(`アプリの値段は${pOf(`P${n}`)}に決まりました。下は案の時の記録です。`) : "") + para(x.price) + (u?.oldp ? `<p class="note">前の値段は${esc(u.oldp)}</p>` : "") + `<p class="note">${form === "subscription" ? `月3万円に要るのは、年額を払っている人が約${need(i.p) * 12}人` : `月3万円に要る本数は約${need(i.p)}本`}。手数料15%で計算した目安です</p>`) +
    (u ? block("売り方", pairs([["売り方と値段の形", esc(u.sell.model)], ["売る国と言葉", `<b>${esc(i.l.map(l => CC[l] || l).join("、"))}</b><br>${esc(u.sell.lands)}`], ["店での名前", `<b>${esc(u.sell.name)}</b><br>${esc(u.sell.sub)}`], ["1枚目の絵の言葉", esc(u.sell.first)], ["検索の言葉", esc(u.sell.words.join("、"))], ["売れる時期", (u.mon.length ? `<b>${u.mon.map(m => m + "月").join("、")}</b><br>` : "") + esc(u.sell.when)], ["人にすすめたくなる仕組み", esc(u.sell.share)], ["一緒に売る案", esc(u.sell.series)]])) + (u.fam.length ? `<div class="card wide-gap">${u.fam.map(n => ideaRow(n)).join("")}</div>` : "") : "") +
    block("違いと勝てそうな所", para(x.diff)) +
    block("競合", x.st === "fail" ? para("まだ探していません。作る前に確かめます。") : x.comp.length ? `<div class="card">${x.comp.map(comp).join("")}</div>` : para("調べた言葉では、同じ用途のアプリは見つかりませんでした。")) +
    (x.also?.length ? `<p class="note">検索に出たが中を読んでいないもの：${esc(x.also.join("、"))}</p>` : "") + `<p class="note">検索した言葉：${esc(x.q.join("、"))}</p>` +
    (dev ? block("作り始めた時の記録", `<div class="card pad"><b>${esc(dev.stage)}</b><p class="sub">${esc(dev.text)}</p></div>${points(dev.feat)}${dev.comp ? `<p class="note">${esc(dev.comp)}</p>` : ""}`) : "");
  if (!i.s) part("old").then(o => { const y = o.find(y => y.n === n); if (y && $("#detail") === box) box.insertAdjacentHTML("beforeend", `<details class="old"><summary>最初に調べた時の内容</summary>${clean(y.text)}</details>`); }).catch(() => {});
}
const need = p => { const e = p[0] === "€", v = +p.slice(1) / (e ? 1.19 : 1); return Math.ceil(30000 / (v * .85 * (e ? 172.6 : 161.5))); };

// ───── 画面のイメージ（案の s から描く。最初の30案は絵そのものを old.json に持つ） ─────
let IC = {};
const hex=(h,s,l)=>{h=(h%360+360)%360;s/=100;l/=100;const a=s*Math.min(l,1-l),f=n=>{const k=(n+h/30)%12;return Math.round(255*(l-a*Math.max(-1,Math.min(k-3,9-k,1)))).toString(16).padStart(2,'0')};return '#'+f(0)+f(8)+f(4)};
const em=s=>[...s].reduce((a,c)=>a+(c.charCodeAt(0)<0x2000?(c==' '?.3:.58):1),0);
function mock(r){
  const h=(S.meta?.cats[r.c]?.h||0)+(r.n*37%5-2)*9,dark=r.n%2,H=hex;
  const P=dark?{bg:H(h,42,14),fg:'#fff',ac:H(h+150+(r.n%3)*25,85,66),on:H(h,60,10),cd:H(h,34,23),so:H(h,28,78),li:H(h,26,36)}
              :{bg:H(h,60,95),fg:H(h,48,13),ac:H(h+(r.n%3)*14,62,(x=>x>40&&x<190?29:38)((h+(r.n%3)*14+360)%360)),on:'#fff',cd:'#fff',so:H(h,18,38),li:H(h,30,82)};
  let sd=r.n*7919%2147483647;const rnd=()=>(sd=sd*48271%2147483647)/2147483647;
  const R=(x,y,w,hh,rr,f,e='')=>`<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="${rr}" fill="${f}" ${e}/>`;
  const T=(x,y,s,t,f=P.fg,w=700,a='start',mx=192)=>{t=String(t??'');const k=Math.min(s,mx/Math.max(em(t),.5));return `<text x="${x}" y="${y}" font-size="${k.toFixed(1)}" font-weight="${w}" fill="${f}" text-anchor="${a}">${esc(t)}</text>`};
  const W=(x,y,s,t,f=P.fg,w=700,a='start',mx=192,lh=1.35)=>{t=String(t??'');if(em(t)*s<=mx)return T(x,y,s,t,f,w,a,mx);const c=[...t];let i=0,m=0,half=em(t)/2;while(m<half)m+=em(c[i++]);let b=i;for(let d=0;d<5;d++){if(c[i-d]==' '){b=i-d;break}if(c[i+d]==' '){b=i+d;break}}return T(x,y,s,c.slice(0,b).join('').trim(),f,w,a,mx)+T(x,y+s*lh,s,c.slice(b).join('').trim(),f,w,a,mx)};
  const I=(cx,cy,s,f=P.ac)=>`<g transform="translate(${cx-s/2} ${cy-s/2}) scale(${s/24})"><path fill="${f}" d="${IC[r.i]||''}"/></g>`;
  const B=(t,y=396)=>R(14,y,192,42,21,P.ac)+T(110,y+27,14.5,t,P.on,800,'middle',170);
  const [k,...a]=r.s.split(';'),kv=s=>{const i=s.indexOf('=');return i<0?[s,'']:[s.slice(0,i),s.slice(i+1)]};
  let g='';
  if(k=='L'){g=T(14,64,17,a[0],P.fg,800,'start',150)+I(188,58,28);const rows=a.slice(1),last=rows.length>3?rows.pop():'';
    rows.forEach((x,i)=>{const[p,q]=kv(x),y=86+i*70;g+=R(12,y,196,60,13,P.cd)+R(22,y+18,24,24,7,P.li)+`<circle cx="34" cy="${y+30}" r="5" fill="${P.ac}"/>`+T(56,y+(q?26:36),14,p,P.fg,700,'start',140)+(q?T(56,y+46,13.5,q,P.so,600,'start',140):'')});if(last)g+=B(last)}
  if(k=='B'){g=I(110,128,96)+T(110,214,15,a[0],P.so,600,'middle')+T(110,268,54,a[1],P.fg,800,'middle',188)+W(110,304,14,a[2],P.so,600,'middle',180)+(a[3]?B(a[3]):'')}
  if(k=='T'){const f=.25+rnd()*.5,c=2*Math.PI*74;g=T(110,66,16,a[0],P.fg,700,'middle')+`<g transform="rotate(-90 110 176)" fill="none" stroke-width="13"><circle cx="110" cy="176" r="74" stroke="${P.li}"/><circle cx="110" cy="176" r="74" stroke="${P.ac}" stroke-linecap="round" stroke-dasharray="${c*f} ${c}"/></g>`+I(110,146,34)+T(110,206,34,a[1],P.fg,800,'middle',112)+W(110,296,15,a[2],P.so,600,'middle')+(a[3]?B(a[3]):'')}
  if(k=='C'){g=R(0,0,220,300,0,P.li)+I(110,170,124,P.fg)+`<path d="M34 104 V76 H62 M158 76 H186 V104 M186 236 V264 H158 M62 264 H34 V236" fill="none" stroke="${P.ac}" stroke-width="5" stroke-linecap="round"/>`+R(0,300,220,160,0,P.bg)+T(14,332,14,a[0],P.so,600)+T(14,364,25,a[1],P.fg,800)+(a[2]?T(14,390,13.5,a[2],P.so,600):'')+`<circle cx="110" cy="420" r="17" fill="none" stroke="${P.ac}" stroke-width="5"/>`}
  if(k=='S'){g=T(110,64,17,a[0],P.fg,800,'middle')+R(12,84,196,158,16,P.cd)+R(12,254,196,158,16,P.ac)+I(110,140,74,P.li)+I(110,310,74,P.on)+W(110,212,16,a[1],P.fg,700,'middle',180,1.2)+W(110,382,16,a[2],P.on,800,'middle',180,1.2)}
  if(k=='M'){let p='';for(let i=0;i<4;i++)p+=`<path d="M${-10+rnd()*40} ${70+i*62} L${70+rnd()*50} ${60+i*64} L230 ${80+i*56+rnd()*26}" stroke="${P.li}" stroke-width="${9-i}" fill="none"/>`;const x=80+rnd()*60,y=140+rnd()*50;g=R(0,0,220,316,0,P.cd)+p+`<path d="M24 292 L${x-30} ${y+70} L${x} ${y+18}" stroke="${P.ac}" stroke-width="5" stroke-dasharray="2 9" stroke-linecap="round" fill="none"/><path d="M${x} ${y+30} C${x-38} ${y-6} ${x-30} ${y-48} ${x} ${y-48} C${x+30} ${y-48} ${x+38} ${y-6} ${x} ${y+30}Z" fill="${P.ac}"/>`+I(x,y-16,30,P.on)+R(10,322,200,116,18,P.cd)+T(24,352,14,a[0],P.so,600,'start',172)+T(24,384,22,a[1],P.fg,800,'start',172)+(a[2]?T(24,412,14,a[2],P.so,600,'start',172):'')}
  if(k=='F'){const[p,q]=kv(a[0]),[u,v]=kv(a[1]);g=I(110,84,56);[[p,q],[u,v]].forEach(([m,n],i)=>{const y=122+i*62;g+=R(12,y,196,52,13,P.cd)+T(26,y+32,14.5,m,P.so,600,'start',84)+T(196,y+33,18,n,P.fg,800,'end',94)});g+=R(12,254,196,126,18,P.ac)+T(110,290,15,a[2],P.on,700,'middle',170)+(em(a[3])*22>176?W(110,328,22,a[3],P.on,800,'middle',176):T(110,344,34,a[3],P.on,800,'middle',176))+T(110,416,13,'計算の根拠を見る',P.so,600,'middle')}
  if(k=='G'){const m=2+Math.floor(rnd()*4);g=T(14,64,16,a[0],P.so,700,'start',150)+I(188,58,28)+T(14,106,34,a[1],P.fg,800);for(let i=0;i<7;i++){const v=i==m?190:50+rnd()*110;g+=R(16+i*27.5,350-v,20,v,6,i==m?P.ac:P.li)}g+=R(14,354,192,2,1,P.li)+W(14,384,14.5,a[2]||'',P.fg,600)}
  if(k=='V'){let d='',y=300-rnd()*30,q=[];for(let i=0;i<8;i++){y+=(rnd()-.55)*52;y=Math.max(180,Math.min(318,y));q.push([14+i*27.4,y])}d=q.map((p,i)=>(i?'L':'M')+p[0].toFixed(1)+' '+p[1].toFixed(1)).join(' ');const e=q[5];g=T(14,64,16,a[0],P.so,700,'start',150)+I(188,58,28)+T(14,108,32,a[1],P.fg,800)+(a[2]?W(14,136,14,a[2],P.so,600):'')+`<path d="${d} V350 H14Z" fill="${P.ac}" opacity=".22"/><path d="${d}" fill="none" stroke="${P.ac}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${e[0]}" cy="${e[1]}" r="9" fill="${P.fg}"/>`+R(14,352,192,2,1,P.li)+[0,1,2,3].map(i=>R(18+i*52,366,28,5,2.5,P.li)).join('')}
  if(k=='N'){g=R(16,56,188,346,5,'#fffdf6')+R(16,56,188,10,5,P.ac)+I(110,136,82,H(h,55,34))+W(110,224,19,a[0],'#22201c',800,'middle',168)+R(36,262,148,1.5,1,'#cfc8ba')+W(110,294,15.5,a[1],'#3a362f',600,'middle',168)+(a[2]?W(110,350,14.5,a[2],'#5b554a',600,'middle',168):'')+T(110,428,13.5,'印刷する',P.so,700,'middle')}
  if(k=='P'){const st=a.slice(1);g=T(14,64,17,a[0],P.fg,800,'start',150)+I(188,58,28)+R(30,106,4,st.length*76-76,2,P.li);st.forEach((x,i)=>{const[p,q]=kv(x),y=106+i*76;g+=`<circle cx="32" cy="${y}" r="${i<2?11:9}" fill="${i<2?P.ac:P.bg}" stroke="${P.ac}" stroke-width="3"/>`+(q?T(56,y-4,13.5,p,P.so,700,'start',146)+T(56,y+17,17,q,P.fg,700,'start',146):T(56,y+6,16,p,P.fg,700,'start',146))});g+=R(14,410,192,28,14,P.cd)+T(110,429,13,st.length+'段階のうち 2',P.so,700,'middle')}
  if(k=='Q'){g=R(12,46,196,168,20,P.cd)+I(110,118,92)+W(110,194,16,a[0],P.fg,800,'middle',180,1.2);a.slice(1).forEach((x,i)=>{const o=x.endsWith('*'),y=236+i*56;g+=R(12,y,196,46,14,o?P.ac:P.cd)+T(26,y+30,16,x.replace('*',''),o?P.on:P.fg,700,'start',o?144:166)+(o?`<path d="M180 ${y+22} l6 7 l11 -13" fill="none" stroke="${P.on}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`:'')})}
  if(k=='X'){g=T(14,64,17,a[0],P.fg,800,'start',150)+I(188,58,28);a.slice(1,7).forEach((x,i)=>{const o=x.endsWith('*')||(i==0&&!a.some(z=>z.endsWith('*')));g+=R(12+i%2*101,86+Math.floor(i/2)*116,95,106,18,o?P.ac:P.cd)+W(59.5+i%2*101,143+Math.floor(i/2)*116,17,x.replace('*',''),o?P.on:P.fg,800,'middle',84,1.25)})}
  if(k=='I'){g=T(14,64,17,a[0],P.fg,800,'start',150)+I(188,58,28);a.slice(1,7).forEach((x,i)=>{const o=x.endsWith('*')||(i==(r.n%6)&&!a.some(z=>z.endsWith('*'))),X=12+i%3*67,Y=88+Math.floor(i/3)*150;g+=R(X,Y,62,140,14,o?P.ac:P.cd)+I(X+31,Y+48,36,o?P.on:P.li)+W(X+31,Y+(em(x)*13.5>54?100:110),13.5,x.replace('*',''),o?P.on:P.fg,700,'middle',56,1.25)});g+=T(110,418,13,'さわって入れ替える',P.so,600,'middle')}
  if(k=='A'){g=T(14,66,17,a[0],P.fg,800)+`<circle cx="110" cy="152" r="54" fill="${P.cd}"/>`+I(110,152,60);for(let i=0;i<26;i++){const v=8+Math.abs(Math.sin(i*.7+r.n))*52*(.4+rnd()*.6);g+=R(14+i*7.5,266-v/2,4,v,2,i<15?P.ac:P.li)}g+=W(110,330,16,a[1],P.fg,700,'middle')+(a[2]?B(a[2]):'')}
  if(k=='D'){const t=-70+rnd()*150;g=T(110,66,16,a[0],P.so,700,'middle')+`<g fill="none" stroke-width="16" stroke-linecap="round"><path d="M42 236 A84 84 0 1 1 178 236" stroke="${P.li}"/><path d="M42 236 A84 84 0 0 1 90 108" stroke="${P.ac}"/></g><g transform="rotate(${t.toFixed(0)} 110 186)"><path d="M104 186 L110 118 L116 186Z" fill="${P.fg}"/></g><circle cx="110" cy="186" r="10" fill="${P.fg}"/>`+I(110,240,34)+T(110,316,38,a[1],P.fg,800,'middle')+W(110,350,15,a[2]||'',P.so,600,'middle')}
  if(k=='K'){g=T(14,66,17,a[0],P.fg,800,'start',150)+I(188,60,28);const m=Math.floor(rnd()*31);for(let i=0;i<31;i++){const q=i+2,x=14+q%7*28,y=88+Math.floor(q/7)*50,on=(i*5+r.n)%7<2,t=i==m;g+=R(x,y,24,42,8,t?P.fg:on?P.ac:P.cd)+T(x+12,y+27,12,i+1,t?P.bg:on?P.on:P.so,700,'middle',22)}g+=R(12,350,196,80,16,P.cd)+W(26,a[1]&&em(a[1])*15>168?384:397,15,a[1]||'',P.fg,700,'start',170)}
  if(k=='W'){g=I(110,150,120)+T(110,262,40,a[0],P.fg,800,'middle')+W(110,300,17,a[1],P.fg,600,'middle')+(a[2]?T(110,352,14,a[2],P.so,600,'middle'):'')}
  if(k=='R'){g=T(14,64,17,a[0],P.fg,800,'start',150)+I(188,58,28);a.slice(1).forEach((x,i)=>{const o=x.endsWith('*'),y=90+i*76;g+=R(12,y,196,64,14,P.cd)+R(24,y+18,28,28,9,o?P.ac:'none',`stroke="${o?P.ac:P.li}" stroke-width="3"`)+(o?`<path d="M31 ${y+32} l6 7 l10 -13" fill="none" stroke="${P.on}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`:'')+W(64,y+(em(x)*15>134?28:38),15,x.replace('*',''),P.fg,700,'start',134,1.25)})}
  const top=k=='C'?P.fg:P.fg,id='m'+r.n;
  return `<svg viewBox="0 0 236 476" role="img" aria-label="${esc(r.t)}の画面イメージ"><rect x="1" y="1" width="234" height="474" rx="40" fill="#0c0c0e"/><rect x="2.5" y="2.5" width="231" height="471" rx="38.5" fill="none" stroke="#6b6b72" stroke-width="1.4"/><svg x="8" y="8" width="220" height="460" viewBox="0 0 220 460"><clipPath id="${id}"><rect width="220" height="460" rx="32"/></clipPath><g clip-path="url(#${id})"><rect width="220" height="460" fill="${P.bg}"/>${g}<rect x="78" y="10" width="64" height="19" rx="9.5" fill="#000"/><text x="26" y="24" font-size="11" font-weight="700" fill="${top}">9:41</text><rect x="172" y="15" width="20" height="10" rx="3" fill="${top}"/><rect x="74" y="449" width="72" height="4" rx="2" fill="${top}" opacity=".8"/></g></svg></svg>`;
}
async function drawMocks() {
  const spots = [...document.querySelectorAll("#view [data-mock]")]; if (!spots.length) return;
  const rows = spots.map(el => [el, ideaOf2(`P${el.dataset.mock}`)]).filter(([, r]) => r);
  try {
    if (rows.some(([, r]) => r.s) && !Object.keys(IC).length) IC = Object.fromEntries((await part("icons")).map(x => [x.k, x.d]));
    const old = rows.some(([, r]) => !r.s) ? await part("old") : [];
    for (const [el, r] of rows) {
      if (r.s) { el.innerHTML = mock(r); continue; }
      const pics = old.find(o => o.n === r.n)?.pics || [];
      for (const p of el.dataset.all ? pics : pics.slice(0, 1)) {   // 絵は画像として出し、中の命令が動かないようにする
        const svg = p.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" font-family="-apple-system, Hiragino Sans, sans-serif" '), img = new Image();
        img.alt = /aria-label="([^"]*)"/.exec(p)?.[1] || ""; img.className = p.includes('class="duo"') ? "duo" : "";
        img.onload = () => URL.revokeObjectURL(img.src);
        img.src = URL.createObjectURL(new Blob([svg], {type: "image/svg+xml"})); el.append(img);
      }
    }
  } catch { for (const el of spots) if (!el.children.length) el.hidden = true; }
}
async function drawShots(slug) {
  const a = appOf(slug);
  for (const img of document.querySelectorAll("#view img[data-shot]")) shot(img.dataset.shot, a.rev).then(u => { img.src = u; }).catch(() => {});
}

// 画像は見える所だけ読む。畳んである部分は、開いた時に読む
function drawPics(root) {
  for (const img of root.querySelectorAll("img[data-pic]")) {
    if (img.src || img.closest("details:not([open])")) continue;
    shot(picPath(img.dataset.pic), "").then(u => { img.src = u; }).catch(() => { img.closest("button").classList.add("lost"); });
  }
}
document.addEventListener("toggle", e => { if (e.target.open) { drawPics(e.target); keepOpen(e.target); } else keepOpen(e.target); }, true);
const opened = new Map();   // 読み直しで描き直しても、開いた所を保つ
function keepOpen(el) { const box = el.closest("#page"); if (box && el.dataset.part) opened.set(`${box.dataset.page}/${el.dataset.part}`, el.open); }
const readFail = e => `<p class="note">読めませんでした。${esc(e.status ? e.message : "電波のある所でもう一度開いてください")}</p>`;
async function drawPage(id, top) {
  const box = $("#page"); let p;
  try { p = await pageData(id); } catch (e) { if ($("#page") === box) box.lastElementChild.outerHTML = readFail(e); return; }
  if ($("#page") !== box) return;
  const review = id.startsWith("review-");
  const one = (x, i) => {
    if (x.idea && ideaOf(x.idea)) return `<h2 class="lead part">${esc(x.t)}</h2>${partBody(x.body)}<div class="card wide-gap"><a class="row" href="#/idea/${esc(x.idea)}"><span class="g"><b>この案をくわしく見る、選ぶ</b></span>${icon("next")}</a></div>`;
    return review ? `<details class="fold" data-part="${i}"${opened.get(`${id}/${i}`) ?? !i ? " open" : ""}><summary>${esc(x.t)}</summary>${partBody(x.body)}</details>` : `<section><h2 class="part">${esc(x.t)}</h2>${partBody(x.body)}</section>`;
  };
  box.innerHTML = `<h2 class="lead">${esc(p.title)}</h2>${p.lead ? `<p class="txt sub">${rich(p.lead)}</p>` : ""}` +
    (p.ask.length ? `<h2>気になる点</h2><ol class="list">${p.ask.map(x => `<li>${rich(x)}</li>`).join("")}</ol>` : "") + `<div class="parts">${p.parts.map(one).join("")}</div>` +
    (review && appOf(id.slice(7)) ? `<div class="card wide-gap"><a class="row" href="#/app/${esc(id.slice(7))}"><span class="g"><b>このアプリの状態を見る</b><small>確認は要りません。止める、直す点を送ることもできます</small></span>${icon("next")}</a></div>` : "");
  $("#view").scrollTop = top; drawPics(box);
}
async function drawWeekly(id) {   // 今週の案の画面イメージと点数の内訳
  const box = $("#weekly"); if (!pageOf("weekly")) return;
  try {
    const x = (await pageData("weekly")).parts.find(p => p.idea === id);
    if (!x || $("#weekly") !== box) return;
    box.innerHTML = partBody(x.body); drawPics(box);
  } catch (e) { if ($("#weekly") === box) box.innerHTML = readFail(e); }
}

// ───── 行き来 ─────
const route = () => { const [, v = "today", id = ""] = decodeURIComponent(location.hash).split("/"); return {v: V[v] ? v : "today", id}; };
const scrolls = {};
let current = "";
function render(keep) {
  let {v, id} = route();
  if (!cfg().token) v = "set";
  const key = `${v}/${id}`, view = $("#view");
  if (current && current !== key) { scrolls[current] = view.scrollTop; if (!keep) order = v === "queue" ? order : null; }
  const top = current === key ? view.scrollTop : TITLE[v] ? scrolls[key] || 0 : 0;
  const moved = current !== key; current = key;
  $("#title").textContent = v === "idea" ? label(id) : v === "app" ? appOf(id)?.name || "アプリ" : v === "page" ? (id.startsWith("review-") ? "審査前のまとめ" : "今週の案") : TITLE[v];
  $("#back").hidden = !(v in TAB) || !cfg().token;
  $("#gear").hidden = v === "set"; $("#reload").hidden = !cfg().token;
  const tab = v === "page" ? pageTab(id) : TAB[v] ?? v;
  for (const a of document.querySelectorAll("nav a")) a.dataset.tab === tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  view.innerHTML = !S.board && v !== "set" ? empty(problem || "読んでいます…") : V[v](id);
  const bar = $("#actions"); bar.hidden = true; bar.innerHTML = "";
  if (S.board && v === "ask" && refused().length) store.set("seenRefused", S.board.receipts.filter(r => r.status !== "applied").map(r => r.id));
  if (S.board && v === "ideas") drawList();
  if (S.board) { drawMocks(); drawPics(view); }
  if (S.board && v === "page" && pageOf(id)) drawPage(id, top);
  if (S.board && $("#weekly")) drawWeekly(id);
  if (S.board && v === "idea" && ideaOf(id)) {
    if (id.startsWith("P")) drawDetail(+num(id));
    if (!isStarted(id)) {
      const cur = verdicts()[id]; bar.hidden = false;
      bar.innerHTML = cur ? `<button type="button" class="btn" data-act="cancel">${VERDICT[cur]}を取り消す</button>` : `<button type="button" class="btn no" data-act="ng">NG</button><button type="button" class="btn ok" data-act="ok">OK</button>`;
    }
  }
  if (S.board && v === "app" && appOf(id)) {
    drawShots(id);
    const a = appOf(id);
    if (a.status !== "building") {
      bar.hidden = false;
      if (a.auto) bar.innerHTML = `<button type="button" class="btn" data-act="fix">直してほしい</button>` + (!READY.includes(a.status) ? "" : heldOf(a) ? `<button type="button" class="btn ok" data-act="resume">出す</button>` : `<button type="button" class="btn no" data-act="hold">出さない</button>`);
      else bar.innerHTML = `<button type="button" class="btn" data-act="fix">直してほしい</button>` + (reviewable(a) && !laterOf(a) ? `<button type="button" class="btn ok" data-act="release">出してよい</button>` : "");
    }
  }
  view.scrollTop = top; showStatus(); badge();
  if (moved && document.activeElement && document.activeElement !== document.body) $("#title").focus({preventScroll: true});
}

// ───── 下から出る確認 ─────
const sheet = $("#sheet");
let onSend = null;
function openSheet(title, body, button, fn, cls) {
  onSend = fn; sheet.className = cls || "";
  sheet.innerHTML = `<div><h2 class="lead" id="sheet-title" tabindex="-1" autofocus>${title}</h2>${body}${button ? `<button type="button" class="btn ok wide" data-act="submit">${button}</button>` : ""}<button type="button" class="btn text wide" data-act="close">${button ? "やめる" : "閉じる"}</button>${button ? `<p class="note">Macが読む前なら取り消せます</p>` : ""}</div>`;
  sheet.showModal(); $("#sheet-title").focus({preventScroll: true}); sheet.scrollTop = 0;   // 見出しに当てて、文章の欄でキーボードが開かないようにする
}
const closeSheet = () => sheet.open && sheet.close();
const noteBox = (t, ph = "") => `<label class="field"><span>${t}</span><textarea id="note" maxlength="2000" placeholder="${esc(ph)}"></textarea></label>`;
const noteVal = () => $("#note")?.value || "";

const ACT = {
  seg(k) { filter.v = k; shown = 60; render(true); },
  more() { shown += 100; drawList(); },
  pick(k, el) { filter = {...NOFILTER, [k]: el.dataset.val}; shown = 60; delete scrolls["ideas/"]; location.hash = "#/ideas"; },
  ok() {
    const {id} = route(), q = queue(), at = q.length + 1;
    openSheet(`${esc(label(id))}をOKにする`, `<p>作る順番の<b>${at}番目</b>に入ります。今の開発が終わり次第、始めます（週2本まで）。</p><h2>作る順番</h2><ol class="order">${q.slice(-3).map(x => `<li><b>${esc(num(x))}</b>${esc(nameOf(x))}</li>`).join("")}<li><b>${esc(num(id))}</b>${esc(nameOf(id))}<em>新しく入る</em></li></ol>${noteBox("一言（なくてもよい）")}`, "OKを送る",
      () => send("idea.verdict", id, "ok", noteVal(), `${nameOf(id)}をOKにした`));
  },
  ng() { const {id} = route(); openSheet(`${esc(label(id))}をNGにする`, noteBox("理由（なくてもよい）"), "NGを送る", () => send("idea.verdict", id, "ng", noteVal(), `${nameOf(id)}をNGにした`)); },
  cancel() {
    const {id} = route(), x = waiting("idea.verdict", id);
    if (x && x.d.value !== "cancel") undo(x.d.id); else send("idea.verdict", id, "cancel", "", `${nameOf(id)}の判断を取り消した`);
  },
  move(i, el) { const q = [...(order || queue())], a = +i, b = a + +el.dataset.to; [q[a], q[b]] = [q[b], q[a]]; order = q; render(true); },
  saveOrder() { const q = order; order = null; send("queue.order", "queue", q, "", "作る順番を変えた"); },
  resetOrder() { order = null; render(true); },
  rate(n) { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}に${esc(n)}点をつける`, noteBox("理由（なくてもよい）"), "点数を送る", () => send("app.rating", id, +n, noteVal(), `${a.name}に${n}点をつけた`)); },
  release() { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}を出してよいにする`, (autoRelease(a) ? `<p>今見ている内容で審査に出します。審査に通ると、自動で公開されます。</p><p>価格: ${esc(priceText(a.price))}${payForm(a.price) ? `（${payForm(a.price)}）` : ""}</p><p class="note">年齢制限の答えは「審査前の確認」にあります。提出した後は、App Store Connect でしか取り消せません</p>` : `<p>今見ている内容で「出してよい」を記録します。審査への提出は、この後も別の操作です。</p>`) + `${a.rating == null && !waiting("app.rating", id) ? `<p class="note">点数はまだついていません</p>` : ""}`, "出してよいを送る", () => send("app.release", id, "ok", "", `${a.name}を出してよいにした`)); },
  hold() { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}を出さない`, `<p>「出す」を押すまで、審査に出さずに止めておきます。</p>${noteBox("理由（なくてもよい）")}`, "出さないを送る", () => send("app.release", id, "hold", noteVal(), `${a.name}を出さない`)); },
  resume() { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}を出す`, `<p>テストと点検を全部通ると、確認なしで審査に出ます。審査に通ると、自動で公開されます。</p><p>価格: ${esc(priceText(a.price))}${payForm(a.price) ? `（${payForm(a.price)}）` : ""}</p>`, "出すを送る", () => send("app.release", id, "ok", "", `${a.name}を出す`)); },
  fix() { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}を直してほしい`, noteBox("直してほしい点"), "送る", () => noteVal().trim() ? send("app.fix", id, "fix", noteVal(), `${a.name}を直してほしい`) : $("#note").focus()); },
  ask(id) {
    const q = S.board.asks.find(q => q.id === id), p = parseAsk(q), work = p.kind === "作業";
    const btns = work ? [["none", "no", "やらない"], ["done", "ok", "終わった"]] : p.kind === "返事" ? [["none", "no", "見送る"], ["ok", "ok", "OK"]] : [["none", "no", "見送る"], ["done", "", "対応済み"], ["ok", "ok", "OK"]];
    const effect = Object.entries(p.effect);
    openSheet(esc(q.title), (p.where ? `<p class="tag">${esc(p.where)}で作業</p>` : "") + p.text.map(t => `<p>${esc(t)}</p>`).join("") +
      (p.steps.length ? `<h2>手順</h2><ol class="list">${p.steps.map(x => `<li>${esc(x)}</li>`).join("")}</ol>` : "") + (p.notes.length ? pairs(p.notes.map(([k, v]) => [k, esc(v)])) : "") +
      (effect.length ? `<h2>押すとどうなるか</h2>${pairs(effect.map(([k, v]) => [`「${k}」`, esc(v)]))}` : "") + noteBox("一言や指示（なくてもよい）", "平日10時の開発の回で読みます") +
      `<div class="half">${btns.map(([v, c, t]) => `<button type="button" class="btn ${c}" data-act="answer" data-id="${v}">${t}</button>`).join("")}</div>`, "", null);
    sheet.dataset.ask = id;
  },
  answer(v) { const q = S.board.asks.find(q => q.id === sheet.dataset.ask); send("ask.answer", q.id, v, noteVal(), `「${q.title.slice(0, 40)}」に${{ok: "OK", none: "見送る", done: "終わった"}[v]}と答えた`); },
  undo(id) { undo(id); },
  pushOn, pushOff,
  submit() { onSend?.(); },
  close() { closeSheet(); },
  async photo(i) { const a = appOf(route().id); try { const u = await shot(a.shots[+i], a.rev); openSheet(`画面${+i + 1}`, `<img src="${u}" alt="${esc(a.name)}の画面${+i + 1}">`, "", null, "photo"); } catch { toast("画像を読めませんでした"); } },
  async pic(name, el) { try { const u = await shot(picPath(name), ""), cap = el.dataset.cap; openSheet(esc(cap || "画面"), `<img src="${u}" alt="${esc(cap)}">`, "", null, "photo"); } catch { toast("画像を読めませんでした"); } },
  wipe() { openSheet("鍵と控えを消す", `<p>この端末から鍵、読んだ内容、まだ送れていない判断を消します。もう一度使うには鍵を貼り直します。</p>`, "消す", wipe); sheet.querySelector(".note").textContent = "置き場とMacの記録は消えません"; },
};
async function wipe() {
  if (canPush()) await navigator.serviceWorker.getRegistration().then(r => r?.pushManager.getSubscription()).then(s => s?.unsubscribe()).catch(() => {});
  Object.keys(localStorage).filter(k => k.startsWith("factory.")).forEach(k => localStorage.removeItem(k));
  await kv("readwrite", s => s.clear()).catch(() => {});
  if (self.caches) for (const k of await caches.keys()) if (k.startsWith("factory-")) await caches.delete(k);
  location.hash = ""; location.reload();
}

document.addEventListener("click", e => {
  if (e.target === sheet) return closeSheet();
  const b = e.target.closest("[data-act]");
  if (b && !b.disabled) ACT[b.dataset.act]?.(b.dataset.id, b);
});
document.addEventListener("input", e => { if (e.target.id === "q") { filter.q = e.target.value; shown = 60; drawList(); } });
document.addEventListener("change", e => { const k = {fT: "T", fl: "l", fp: "p", ff: "f", fc: "c", fo: "o", fa: "a", fs: "s"}[e.target.id]; if (k) { filter[k] = e.target.value; shown = 60; drawList(); } });
document.addEventListener("submit", e => {
  e.preventDefault();
  if (e.target.id !== "conn") return;
  const repo = $("#repo").value.trim().replace(/^https:\/\/github\.com\/|\.git$|\/$/g, ""), token = $("#token").value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return toast("置き場は「名前/リポジトリ」の形で入れてください");
  if (!token && !cfg().token) return toast("鍵を貼ってください");
  const first = !cfg().token;
  store.set("repo", repo); if (token) store.set("token", token);
  if ($("#exp").value) store.set("tokenExp", $("#exp").value);
  document.activeElement?.blur(); problem = "";
  if (first) location.hash = "#/today";
  render(); load();
});
$("#back").addEventListener("click", () => { const {v, id} = route(); if (history.length > 1) history.back(); else location.hash = id.startsWith("review-") && v === "page" ? `#/app/${id.slice(7)}` : `#/${(v === "page" ? pageTab(id) : TAB[v]) || "today"}`; });
// 拡大縮小をさせない（iPhone は viewport の指定だけでは止まらないことがある）
["gesturestart", "gesturechange", "gestureend"].forEach(t => document.addEventListener(t, e => e.preventDefault(), {passive: false}));
$("#reload").addEventListener("click", load);
addEventListener("hashchange", () => { closeSheet(); render(); });
addEventListener("online", load);
// 開いた時と戻った時はすぐ、開いている間は1分ごとに読み直す（iPhone は戻った時に pageshow や focus しか来ないことがある）
let triedAt = 0;
function fresh(gap) {
  if (document.hidden || !cfg().token || Date.now() - triedAt < gap) return;
  triedAt = Date.now(); load(true);
}
document.addEventListener("visibilitychange", () => fresh(5e3));
addEventListener("pageshow", () => fresh(5e3));
addEventListener("focus", () => fresh(5e3));
setInterval(() => fresh(55e3), 6e4);
boot();
