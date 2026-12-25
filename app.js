"use strict";
// 公開される画面のコード。案やアプリの名前、鍵、実データはここに書かない。
// 端末に保存する名前は全部 factory. で始める（同じ住所に別のアプリがあるため）。

const API = "https://api.github.com";
const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const LEVEL = {5: "開発中", 1: "先に作りたい", 2: "有望", 3: "貯めておく", 4: "今は弱い"};
const VERDICT = {ok: "OK", later: "あとで", ng: "NG"};
const PRICES = {a: ["$2未満", 0, 2], b: ["$2〜4", 2, 4], c: ["$4〜6", 4, 6], d: ["$6以上", 6, Infinity]};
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
let S = {board: null, ideas: [], weekly: null, at: null, stale: false};
let problem = "", loading = false;

async function boot() {
  const c = await cacheGet("state");
  if (c) S = {...c, stale: true};
  render();
  if (cfg().token) load();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
async function load(quiet) {   // quiet が true の時は、変わった時だけ描き直す
  if (loading || !cfg().token) return;
  quiet = quiet === true;
  const before = S.stale || problem ? null : S.board?.generatedAt;
  loading = true; if (!quiet) { $("#reload").classList.add("spin"); showStatus(); }
  try {
    let board;
    try { board = await (await file("board.json")).json(); }
    catch (e) {
      if (e.status !== 404) throw e;
      try { await api(""); } catch (x) { throw x.status === 404 ? new ApiError(NO_REPO, 404) : x; }
      throw new ApiError("置き場に今の状態がまだありません。Macから一度送ってください", 404);
    }
    const [weekly, ideas] = await Promise.all([
      file("ideas/weekly.json").then(r => r.json()),
      S.ideas.length && S.board?.ideasAt === board.ideasAt ? S.ideas : file("ideas/index.json").then(async r => (await r.json()).ideas)]);
    S = {board, weekly, ideas, at: new Date().toISOString(), stale: false};
    problem = "";
    settle();
    cachePut("state", S);
  } catch (e) { S.stale = true; problem = e.message || String(e); }
  loading = false; $("#reload").classList.remove("spin");
  if (!quiet || problem || before !== S.board?.generatedAt) refresh();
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

const detailCache = new Map();
async function detail(n) {
  const nn = String(Math.floor((n - 1) / 20) + 1).padStart(2, "0"), key = `d/${nn}@${S.board?.ideasAt}`;
  if (!detailCache.has(key)) {
    let v = await cacheGet(key);
    if (!v) { v = await (await file(`ideas/d/${nn}.json`)).json(); cachePut(key, v); }
    detailCache.set(key, v);
  }
  return detailCache.get(key).find(x => x.n === n);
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
  for (const [k, x] of Object.entries(S.board?.decisions || {})) v[k] = x.verdict;
  for (const x of sent()) if (x.d.type === "idea.verdict") { if (x.d.value === "cancel") delete v[x.d.target]; else v[x.d.target] = x.d.value; }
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
  if (id.startsWith("P")) return S.ideas.find(i => i.n === +num(id));
  const w = S.weekly?.ideas.find(i => i.id === id);
  return w && {t: w.title, w};
}
const nameOf = id => ideaOf(id)?.t || label(id);
const isStarted = id => !!S.board?.started.includes(id);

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
const safeUrl = u => /^https:\/\/(claude\.ai|apps\.apple\.com|itunes\.apple\.com)\//.test(u || "") ? u : null;
const linkRow = (u, t, s) => safeUrl(u) ? `<a class="row" href="${esc(u)}" target="_blank" rel="noopener noreferrer"><span class="g"><b>${t}</b><small>${s}</small></span>${icon("next")}</a>` : "";
const empty = t => `<p class="empty">${t}</p>`;
function segs(a) {
  return `<span class="seg" role="img" aria-label="5段階のうち${a.stage}まで">${[1, 2, 3, 4, 5].map(n => `<i class="${n <= a.stage ? "f" : n === a.stage + 1 && a.status === "building" ? "h" : ""}"></i>`).join("")}</span>`;
}
function stateOf(a) {
  if (a.status === "review-ready") return waiting("app.release", a.slug) ? ["出してよいを送りました", ""] : ["確認待ち", "w"];
  if (a.status === "approved-for-submit") return ["出してよい", ""];
  if (a.status === "building") return [a.stage ? `段階${a.stage}まで` : "段階1の途中", "s"];
  return [a.status, "s"];
}
function todo() {
  const b = S.board; if (!b) return [];
  const rows = b.asks.filter(q => !waiting("ask.answer", q.id) && !(q.app && waiting("app.release", q.app)));
  for (const a of b.apps) if (a.status === "review-ready" && !waiting("app.release", a.slug) && !rows.some(q => q.app === a.slug)) rows.unshift({app: a.slug});
  return rows;
}
function badge() { const n = todo().length, b = $("#badge"); b.hidden = !n; b.textContent = n; b.setAttribute("aria-label", `あなたの番 ${n}件`); }

function macLine() {
  const m = S.board.mac, last = new Date(m.lastRunAt), n = new Date();
  if (m.stopped) return `<p class="mac bad"><i></i>開発は止まっています。最後の作業 ${when(m.lastRunAt)}</p>`;
  if (!m.readTimes.length) return `<p class="mac"><i></i>Macの最後の作業 ${when(m.lastRunAt)}。判断を読む予定は、まだ登録されていません</p>`;
  const slots = [-1, 0, 1].flatMap(k => m.readTimes.map(t => { const [h, mi] = t.split(":"); return new Date(n.getFullYear(), n.getMonth(), n.getDate() + k, +h, +mi); }));
  const missed = slots.filter(t => +t + 30 * 6e4 < n && t > last).length, next = slots.find(t => t > n);
  return missed ? `<p class="mac bad"><i></i>Macが止まっているようです。最後の作業 ${when(m.lastRunAt)}</p>`
    : `<p class="mac"><i></i>Macの最後の作業 ${when(m.lastRunAt)}。次に読むのは ${when(next)}</p>`;
}
function expiry() {
  const e = store.get("tokenExp"); if (!e) return "";
  const left = Math.ceil((new Date(e + "T00:00") - Date.now()) / 864e5);
  return left <= 14 ? `<p class="banner">${left > 0 ? `鍵の期限まであと${left}日です` : "鍵の期限が切れています"}。GitHubで作り直し、設定に貼ってください</p>` : "";
}

// ───── 画面 ─────
const V = {
  today() {
    const b = S.board, rows = todo(), q = queue();
    const row = r => {
      if (r.app) {
        const a = appOf(r.app), t = a.tests;
        return `<a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b><small>審査に出してよいか${t ? `。テスト${t.passed}件に合格${t.failed ? `、${t.failed}件が不合格` : ""}` : ""}</small></span>${icon("next")}</a>`;
      }
      return `<button type="button" class="row" data-act="ask" data-id="${esc(r.id)}"><span class="g"><b>${esc(r.title)}</b><small>${esc(r.date.slice(5).replace("-", "/"))}から</small></span>${icon("next")}</button>`;
    };
    const dev = b.apps.filter(a => a.status === "building");
    return expiry() + macLine() +
      `<h2>あなたの番 <b class="${rows.length ? "hot" : ""}">${rows.length}</b></h2>` + (rows.length ? `<div class="card">${rows.map(row).join("")}</div>` : `<p class="note">待っているものはありません</p>`) +
      `<h2>開発中 <b>${dev.length}</b></h2>` + (dev.length ? `<div class="card">${dev.map(a => `<a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b>${segs(a)}</span><span class="tag s">${esc(stateOf(a)[0])}</span></a>`).join("")}</div>` : `<p class="note">開発中のアプリはありません</p>`) +
      (q.length ? `<h2>次に作る順番 <b>${q.length}</b></h2><div class="card"><a class="row" href="#/queue"><span class="g"><b>${esc(label(q[0]))} ${esc(nameOf(q[0]))}</b><small>${q.length > 1 ? `ほか${q.length - 1}件。` : ""}順番を見る、変える</small></span>${icon("next")}</a></div>` : "");
  },
  ideas() {
    const f = filter, v = verdicts(), count = {none: 0, ok: 0, later: 0, ng: 0};
    for (const id of allIds()) if (!isStarted(id)) count[v[id] || "none"]++;
    const ls = [...new Set(S.ideas.flatMap(i => i.l))].sort(), n = l => S.ideas.filter(i => i.T == l).length;
    const opt = (val, t, cur) => `<option value="${esc(val)}"${String(cur) === String(val) ? " selected" : ""}>${esc(t)}</option>`;
    return `<div class="find"><input id="q" type="search" enterkeyhint="search" placeholder="番号や言葉で探す" aria-label="番号や言葉で探す" value="${esc(f.q)}">
      <div class="tabs">${[["none", "まだ"], ["ok", "OK"], ["later", "あとで"], ["ng", "NG"]].map(([k, t]) => `<button type="button" data-act="seg" data-id="${k}" aria-pressed="${f.v === k}">${t}<br>${count[k]}</button>`).join("")}</div>
      <div class="picks"><select id="fT" aria-label="おすすめ度">${opt("", "おすすめ度", f.T)}${opt("w", "今週の3案", f.T)}${[1, 2, 3, 4, 5].map(l => opt(l, `${LEVEL[l]} ${n(l)}`, f.T)).join("")}</select>
      <select id="fl" aria-label="国">${opt("", "国", f.l)}${ls.map(l => opt(l, l, f.l)).join("")}</select>
      <select id="fp" aria-label="値段">${opt("", "値段", f.p)}${Object.entries(PRICES).map(([k, p]) => opt(k, p[0], f.p)).join("")}</select></div></div>
      ${f.v === "ok" && count.ok ? `<div class="card"><a class="row" href="#/queue"><span class="g"><b>作る順番を変える</b></span>${icon("next")}</a></div>` : ""}<div id="list"></div>`;
  },
  queue() {
    const q = order || queue(), pend = waiting("queue.order");
    if (!q.length) return empty("OKにした案はまだありません");
    return `<p class="note">上から順に作ります。始まるのは、今の開発が確認待ちになってからです。</p><h2>作る順番</h2><div class="card">${q.map((id, i) => `<div class="row"><span class="num">${i + 1}</span><a class="g" href="#/idea/${esc(id)}"><b>${esc(nameOf(id))}</b><small>${esc(label(id))}</small></a>
      <span class="move"><button type="button" data-act="move" data-id="${i}" data-to="-1" aria-label="${esc(nameOf(id))}を上へ"${i ? "" : " disabled"}>${icon("up")}</button><button type="button" data-act="move" data-id="${i}" data-to="1" aria-label="${esc(nameOf(id))}を下へ"${i < q.length - 1 ? "" : " disabled"}>${icon("down")}</button></span></div>`).join("")}</div>
      ${order ? `<button type="button" class="btn ok wide" data-act="saveOrder">この順番を送る</button><button type="button" class="btn text wide" data-act="resetOrder">元に戻す</button>` : pend ? `<p class="note">並べ替えを送りました。Macの返事を待っています</p>` : ""}`;
  },
  idea(id) {
    const i = ideaOf(id); if (!i) return empty("この案は見つかりません");
    const v = verdicts()[id], p = waiting("idea.verdict", id);
    const mark = isStarted(id) ? "もう作り始めています" : v ? `${VERDICT[v]}にしました${p ? "。Macの返事を待っています" : ""}` : "";
    const note = S.board.decisions[id]?.note;
    const top = (tag, lead) => `<p class="tag">${esc(tag)}</p><h2 class="lead">${esc(i.t)}</h2>${para(lead)}${mark ? `<p class="note"><b>${mark}</b>${note && !p ? `「${esc(note)}」` : ""}</p>` : ""}`;
    if (i.w) {
      const w = i.w;
      return top(`${S.weekly.week} の${w.rank}位、${w.total}点`, w.problem) + `<div class="card pad"><b>${esc(w.monetization)}</b></div>` + block("だれのため", para(w.who)) + block("ほかとの違い", para(w.differentiation)) + block("お金を払う理由", para(w.whyPay)) + block("売れている証拠", para(w.proofNote)) +
        block("競合", `<div class="card">${(w.competitors || []).map(c => `<div class="row"><span class="g"><b>${esc(c.name)}</b><small>${esc(c.complaint)}</small></span></div>`).join("")}</div>`) +
        (safeUrl(S.board.pages.proposals) ? `<h2>くわしいページ</h2><div class="card">${linkRow(S.board.pages.proposals, "今週の案", "画面のイメージつき")}</div>` : "");
    }
    return top(LEVEL[i.T], i.d + "。") + `<div class="k3"><div><b>${esc(i.p)}</b><small>値段</small></div><div><b>${esc(i.l.slice(0, 3).join(" "))}</b><small>売る国${i.l.length > 3 ? ` ほか${i.l.length - 3}` : ""}</small></div><div><b id="v1n">…</b><small>最初の機能</small></div></div><div id="detail" aria-live="polite"><p class="note">くわしい内容を読んでいます…</p></div>`;
  },
  apps() {
    return (S.board.apps.length ? S.board.apps.map(a => { const [t, c] = stateOf(a); return `<div class="card"><a class="row" href="#/app/${esc(a.slug)}"><span class="g"><b>${esc(a.name)}</b><small>${esc(a.about || "")}</small>${segs(a)}</span><span class="tag ${c}">${esc(t)}</span></a></div>`; }).join("") : empty("アプリはまだありません")) + `<p class="note">${STAGES}</p>`;
  },
  app(slug) {
    const a = appOf(slug); if (!a) return empty("このアプリは見つかりません");
    const t = a.tests, pr = a.price?.JPY, rate = waiting("app.rating", slug)?.d.value ?? a.rating, review = a.status !== "building", fixes = [...a.fixes.map(f => f.note), ...sent().filter(x => x.d.type === "app.fix" && x.d.target === slug).map(x => x.d.note + "（送信中）")];
    return `<p class="tag ${stateOf(a)[1]}">${esc(stateOf(a)[0])}</p>${para(a.about)}${segs(a)}` +
      (a.shots.length ? `<h2>画面</h2><div class="shots">${a.shots.map((s, i) => `<button type="button" data-act="photo" data-id="${i}" aria-label="画面${i + 1}を大きく見る"><img data-shot="${esc(s)}" alt="${esc(a.name)}の画面${i + 1}"></button>`).join("")}</div>` : "") +
      `<div class="k3"><div><b>${t ? `${t.passed}件` : "不明"}</b><small>テスト合格${t?.failed ? `、${t.failed}件不合格` : ""}</small></div><div><b>${a.lookScore != null ? `${a.lookScore}点` : "まだ"}</b><small>見た目の点</small></div><div><b>${pr ? `¥${pr.toLocaleString("ja-JP")}` : "まだ"}</b><small>${pr && a.price.type === "one-time" ? "買い切り" : "値段"}</small></div></div>` +
      (a.provisional ? `<p class="note">名前は仮です</p>` : "") +
      (a.points.length ? `<h2>特に見てほしい点</h2>${list(a.points)}<p class="note">${esc((a.pointsDate || "").slice(5).replace("-", "/"))}に確認ページを作った時の内容です</p>` : "") +
      (safeUrl(a.page) ? `<h2>くわしいページ</h2><div class="card">${linkRow(a.page, "審査前の確認", "関門の結果とストアの文")}</div>` : "") +
      (fixes.length ? `<h2>直す点</h2>${list(fixes)}` : "") +
      (review ? `<h2>iPhoneで触った点数</h2><div class="stars">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-act="rate" data-id="${n}" aria-pressed="${rate === n}" aria-label="${n}点">${n}</button>`).join("")}</div>` : "");
  },
  ask() {
    const TYPE = {"idea.verdict": r => r.value === "cancel" ? `${nameOf(r.target)}の判断を取り消した` : `${nameOf(r.target)}を${VERDICT[r.value] || r.value}にした`, "queue.order": () => "作る順番を変えた", "app.rating": r => `${appOf(r.target)?.name || r.target}に${r.value}点をつけた`, "app.release": r => `${appOf(r.target)?.name || r.target}を出してよいにした`, "app.fix": r => `${appOf(r.target)?.name || r.target}を直してほしい`, "ask.answer": r => `承認待ちに「${{ok: "OK", none: "なし", done: "済み"}[r.value] || r.value}」と答えた`};
    const track = (n, last, bad) => `<span class="track"><i class="f">${n ? "送信" : "予約"}</i><i class="${n > 1 ? "f" : ""}">受け取り</i><i class="${bad ? "x" : n > 2 ? "f" : ""}">${last}</i></span>`;
    const mine = [...sent()].reverse().map(x => `<div class="item"><div class="top"><b>${esc(x.label)}</b><small>${when(x.d.at)}</small></div>${x.d.note ? `<p class="quote">${esc(x.d.note)}</p>` : ""}${track(x.state === "sent" ? 1 : 0, "反映")}<button type="button" class="btn text" data-act="undo" data-id="${esc(x.d.id)}">取り消す</button></div>`);
    const done = [...(S.board?.receipts || [])].reverse().map(r => { const bad = r.status !== "applied"; return `<div class="item"><div class="top"><b>${esc(TYPE[r.type]?.(r) || "形の分からない指示")}</b><small>${when(r.at)}</small></div>${r.note ? `<p class="quote">${esc(r.note)}</p>` : ""}${track(3, {applied: "反映", "needs-check": "確認が要る"}[r.status] || "断った", bad)}<p class="note">${esc(r.summary)}</p></div>`; });
    return `<div class="card pad"><b>文章の指示</b><p class="sub">次の段階で使えます。それまでは、Claudeアプリから窓口に送ってください。</p></div>
      <h2>まだ返事がないもの <b>${mine.length}</b></h2>${mine.length ? `<div class="card">${mine.join("")}</div>` : `<p class="note">ありません</p>`}
      <h2>Macの返事</h2>${done.length ? `<div class="card">${done.join("")}</div><p class="note">覚えのない判断があれば、GitHubで鍵を消してください</p>` : `<p class="note">まだありません</p>`}`;
  },
  set() {
    const c = cfg(), exp = store.get("tokenExp"), q = sent().filter(x => x.state === "queued").length;
    return `${c.token ? expiry() : `<p class="txt">最初に、置き場の名前と鍵を入れてください。鍵はこの端末の中だけに保存します。</p>`}
      <h2>つながり</h2><form id="conn"><label class="field"><span>連絡用の置き場</span><input id="repo" value="${esc(c.repo)}" placeholder="名前/リポジトリ" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off"></label>
      <label class="field"><span>鍵${c.token ? "（保存済み。変える時だけ貼る）" : ""}</span><input id="token" type="password" placeholder="${c.token ? "••••••••" : "ここに貼る"}" autocomplete="off"></label>
      <label class="field"><span>鍵の期限（作る時に選んだ日）</span><input id="exp" type="date" value="${esc(exp || inDays(90))}"></label>
      <button class="btn ok wide">保存してつなぐ</button></form>
      ${c.token ? `<div class="card wide-gap"><div class="row"><span class="g"><b>状態</b></span><span class="tag ${problem ? "w" : ""}">${problem ? "つながらない" : S.at && !S.stale ? "読めています" : "確認中"}</span></div><div class="row"><span class="g"><b>鍵の期限</b><small>14日前から知らせます</small></span><span class="end">${exp ? esc(exp.replaceAll("-", "/")) : "不明"}</span></div><div class="row"><span class="g"><b>まだ送れていない判断</b></span><span class="end">${q}件</span></div></div>
      <h2>開発</h2><div class="card"><div class="row"><span class="g"><b>開発を止める、再開する</b><small>次の段階で使えます</small></span></div></div>
      ${S.board && safeUrl(S.board.pages.report) ? `<h2>くわしいページ</h2><div class="card">${linkRow(S.board.pages.report, "週のレポート", "Claudeで開きます")}${linkRow(S.board.pages.proposals, "今週の案", "Claudeで開きます")}</div>` : ""}
      <h2>この端末</h2><div class="card"><button type="button" class="row" data-act="wipe"><span class="g"><b>鍵と控えを消す</b><small>なくした時や機種変更の時</small></span></button></div>` : ""}`;
  },
};
const TITLE = {today: "今日", ideas: "案", queue: "作る順番", apps: "アプリ", ask: "指示", set: "設定"};
const TAB = {idea: "ideas", queue: "ideas", app: "apps", set: ""};

// ───── 案の一覧 ─────
let filter = {q: "", v: "none", T: "", l: "", p: ""}, shown = 60, order = null;
const allIds = () => [...(S.weekly?.ideas || []).map(i => i.id), ...S.ideas.map(i => `P${i.n}`)];
function matches() {
  const f = filter, v = verdicts(), q = f.q.normalize("NFKC").trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean), isNum = /^\d+番?$/.test(q);
  const hit = allIds().filter(id => {
    const i = ideaOf2(id);
    if (isNum) return num(id) === String(parseInt(q, 10));
    if ((v[id] || "none") !== f.v || (isStarted(id) && f.T !== "5")) return false;
    if (i.w) return (!f.T || f.T === "w") && !f.l && !f.p && words.every(x => `${i.t} ${i.w.problem}`.toLowerCase().includes(x));
    const y = parseFloat(i.p.replace(/[^\d.]/g, "")), p = PRICES[f.p];
    return f.T !== "w" && (!f.T || i.T == f.T) && (!f.l || i.l.includes(f.l)) && (!p || (y >= p[1] && y < p[2])) && words.every(x => `${i.t} ${i.d}`.toLowerCase().includes(x));
  });
  if (f.v === "ok") { const o = queue(); hit.sort((a, b) => o.indexOf(a) - o.indexOf(b)); }
  else if (!f.T) hit.sort((a, b) => (ideaOf2(a).T || 0) - (ideaOf2(b).T || 0));   // 同じおすすめ度の中は番号順
  return hit;
}
let byId = new Map(), byIdFor = null;
function ideaOf2(id) {
  if (byIdFor !== S.ideas) { byId = new Map(S.ideas.map(i => [`P${i.n}`, i])); byIdFor = S.ideas; }
  return byId.get(id) || ideaOf(id);
}
function drawList() {
  const box = $("#list"); if (!box) return;
  const all = matches();
  box.innerHTML = all.length ? `<div class="card">${all.slice(0, shown).map(id => { const i = ideaOf2(id); return `<a class="row" href="#/idea/${esc(id)}"><span class="num">${esc(num(id))}</span><span class="g"><b>${esc(i.t)}</b><small>${esc(i.w ? i.w.problem : i.d)}</small><small>${i.w ? "今週の3案" : esc(i.l.join(" "))}</small></span><span class="end">${esc(i.w ? `${i.w.total}点` : i.p)}</span></a>`; }).join("")}</div>${all.length > shown ? `<button type="button" class="btn wide" data-act="more">続きを出す（あと${all.length - shown}件）</button>` : ""}`
    : empty(filter.q || filter.T || filter.l || filter.p ? "当てはまる案はありません" : `${{ok: "OK", later: "あとで", ng: "NG"}[filter.v] || "まだ"}の案はありません`);
}
async function drawDetail(n) {
  const box = $("#detail"); if (!box) return;
  let x;
  try { x = await detail(n); } catch (e) { if ($("#detail") === box) { $("#v1n").textContent = "−"; box.innerHTML = `<p class="note">くわしい内容を読めませんでした。${esc(e.status ? e.message : "電波のある所でもう一度開いてください")}</p>`; } return; }
  if ($("#detail") !== box || !x) return;
  $("#v1n").textContent = x.v1.length;
  const comp = c => { const u = safeUrl(c.url), body = `<span class="g"><b>${esc(c.name)}</b><small>${esc([c.price, c.rate != null ? `評価${c.rate}（${(+c.cnt || 0).toLocaleString("ja-JP")}件）` : "", c.upd].filter(Boolean).join("、"))}</small><small>${esc(c.note)}</small></span>`; return u ? `<a class="row" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${body}${icon("next")}</a>` : `<div class="row">${body}</div>`; };
  box.innerHTML = block("すすめる理由", para(x.ver)) + block("心配な点", para(x.risk)) + block("困りごと", para(x.prob)) + block("使う流れ", list(x.flow)) + block("最初の機能", list(x.v1)) + block("後から足す機能", list(x.v2)) + block("画面の構成", list(x.scr)) + block("技術", para(x.tech)) + block("値段の考え方", para(x.price)) + block("違いと勝てそうな所", para(x.diff)) +
    block("競合", x.comp.length ? `<div class="card">${x.comp.map(comp).join("")}</div>` : para("調べた言葉では、同じ用途のアプリは見つかりませんでした。"));
}
async function drawShots(slug) {
  const a = appOf(slug);
  for (const img of document.querySelectorAll("#view img[data-shot]")) shot(img.dataset.shot, a.rev).then(u => { img.src = u; }).catch(() => {});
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
  $("#title").textContent = v === "idea" ? label(id) : v === "app" ? appOf(id)?.name || "アプリ" : TITLE[v];
  $("#back").hidden = !(v in TAB) || !cfg().token;
  $("#gear").hidden = v === "set"; $("#reload").hidden = !cfg().token;
  const tab = TAB[v] ?? v;
  for (const a of document.querySelectorAll("nav a")) a.dataset.tab === tab ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  view.innerHTML = !S.board && v !== "set" ? empty(problem || "読んでいます…") : V[v](id);
  const bar = $("#actions"); bar.hidden = true; bar.innerHTML = "";
  if (S.board && v === "ideas") drawList();
  if (S.board && v === "idea" && ideaOf(id)) {
    if (id.startsWith("P")) drawDetail(+num(id));
    if (!isStarted(id)) {
      const cur = verdicts()[id]; bar.hidden = false;
      bar.innerHTML = cur ? `<button type="button" class="btn" data-act="cancel">${VERDICT[cur]}を取り消す</button>` : `<button type="button" class="btn no" data-act="ng">NG</button><button type="button" class="btn" data-act="later">あとで</button><button type="button" class="btn ok" data-act="ok">OK</button>`;
    }
  }
  if (S.board && v === "app" && appOf(id)) {
    drawShots(id);
    const a = appOf(id);
    if (a.status !== "building") {
      bar.hidden = false;
      bar.innerHTML = `<button type="button" class="btn" data-act="fix">直してほしい</button>` + (a.status === "review-ready" && !waiting("app.release", id) ? `<button type="button" class="btn ok" data-act="release">出してよい</button>` : "");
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
  sheet.innerHTML = `<div><h2 class="lead" id="sheet-title">${title}</h2>${body}${button ? `<button type="button" class="btn ok wide" data-act="submit">${button}</button>` : ""}<button type="button" class="btn text wide" data-act="close">${button ? "やめる" : "閉じる"}</button>${button ? `<p class="note">Macが読む前なら取り消せます</p>` : ""}</div>`;
  sheet.showModal(); sheet.scrollTop = 0;
}
const closeSheet = () => sheet.open && sheet.close();
const noteBox = (t, ph = "") => `<label class="field"><span>${t}</span><textarea id="note" maxlength="2000" placeholder="${esc(ph)}"></textarea></label>`;
const noteVal = () => $("#note")?.value || "";

const ACT = {
  seg(k) { filter.v = k; shown = 60; render(true); },
  more() { shown += 100; drawList(); },
  ok() {
    const {id} = route(), q = queue(), at = q.length + 1;
    openSheet(`${esc(label(id))}をOKにする`, `<p>作る順番の<b>${at}番目</b>に入ります。始まるのは、今の開発が確認待ちになってからです。</p><h2>作る順番</h2><ol class="order">${q.slice(-3).map(x => `<li><b>${esc(num(x))}</b>${esc(nameOf(x))}</li>`).join("")}<li><b>${esc(num(id))}</b>${esc(nameOf(id))}<em>新しく入る</em></li></ol>${noteBox("一言（なくてもよい）")}`, "OKを送る",
      () => send("idea.verdict", id, "ok", noteVal(), `${nameOf(id)}をOKにした`));
  },
  ng() { const {id} = route(); openSheet(`${esc(label(id))}をNGにする`, noteBox("理由（なくてもよい）"), "NGを送る", () => send("idea.verdict", id, "ng", noteVal(), `${nameOf(id)}をNGにした`)); },
  later() { const {id} = route(); send("idea.verdict", id, "later", "", `${nameOf(id)}をあとでにした`); },
  cancel() {
    const {id} = route(), x = waiting("idea.verdict", id);
    if (x && x.d.value !== "cancel") undo(x.d.id); else send("idea.verdict", id, "cancel", "", `${nameOf(id)}の判断を取り消した`);
  },
  move(i, el) { const q = [...(order || queue())], a = +i, b = a + +el.dataset.to; [q[a], q[b]] = [q[b], q[a]]; order = q; render(true); },
  saveOrder() { const q = order; order = null; send("queue.order", "queue", q, "", "作る順番を変えた"); },
  resetOrder() { order = null; render(true); },
  rate(n) { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}に${esc(n)}点をつける`, noteBox("理由（なくてもよい）"), "点数を送る", () => send("app.rating", id, +n, noteVal(), `${a.name}に${n}点をつけた`)); },
  release() { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}を出してよいにする`, `<p>今見ている内容で「出してよい」を記録します。審査への提出は、この後も別の操作です。</p>${a.rating == null && !waiting("app.rating", id) ? `<p class="note">点数はまだついていません</p>` : ""}`, "出してよいを送る", () => send("app.release", id, "ok", "", `${a.name}を出してよいにした`)); },
  fix() { const {id} = route(), a = appOf(id); openSheet(`${esc(a.name)}を直してほしい`, noteBox("直してほしい点"), "送る", () => noteVal().trim() ? send("app.fix", id, "fix", noteVal(), `${a.name}を直してほしい`) : $("#note").focus()); },
  ask(id) {
    const q = S.board.asks.find(q => q.id === id);
    openSheet(esc(q.title), `<p class="sub">${esc(q.reason)}</p>${noteBox("一言（なくてもよい）")}<div class="half"><button type="button" class="btn no" data-act="answer" data-id="none">なし</button><button type="button" class="btn" data-act="answer" data-id="done">済み</button><button type="button" class="btn ok" data-act="answer" data-id="ok">OK</button></div>`, "", null);
    sheet.dataset.ask = id;
  },
  answer(v) { const q = S.board.asks.find(q => q.id === sheet.dataset.ask); send("ask.answer", q.id, v, noteVal(), `「${q.title.slice(0, 40)}」に${{ok: "OK", none: "なし", done: "済み"}[v]}と答えた`); },
  undo(id) { undo(id); },
  submit() { onSend?.(); },
  close() { closeSheet(); },
  async photo(i) { const a = appOf(route().id); try { const u = await shot(a.shots[+i], a.rev); openSheet(`画面${+i + 1}`, `<img src="${u}" alt="${esc(a.name)}の画面${+i + 1}">`, "", null, "photo"); } catch { toast("画像を読めませんでした"); } },
  wipe() { openSheet("鍵と控えを消す", `<p>この端末から鍵、読んだ内容、まだ送れていない判断を消します。もう一度使うには鍵を貼り直します。</p>`, "消す", wipe); sheet.querySelector(".note").textContent = "置き場とMacの記録は消えません"; },
};
async function wipe() {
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
document.addEventListener("change", e => { const k = {fT: "T", fl: "l", fp: "p"}[e.target.id]; if (k) { filter[k] = e.target.value; shown = 60; drawList(); } });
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
$("#back").addEventListener("click", () => { const {v} = route(); if (history.length > 1) history.back(); else location.hash = `#/${TAB[v] || "today"}`; });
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
