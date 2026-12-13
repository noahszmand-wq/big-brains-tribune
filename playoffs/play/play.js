"use strict";
// BBT playoff games: bracket challenge, matchup picks, survivor, props, leaderboard, title odds, what-if simulator.
// Talks to the `tribune-playoffs` edge function. Helpers ($, esc, el, norm, store, badge, SLOT_OK) come from trade/core.js.
const PO_ENDPOINT = "https://eempzkiumbnffftkqdas.supabase.co/functions/v1/tribune-playoffs";
const app = $("#app");
const S = { word: store.get("word"), aword: store.get("aword"), rid: Number(store.get("po_rid")) || null, pin: store.get("po_pin"), d: null,
  tab: (location.hash || "#bracket").slice(1), draft: null, signin: null, wi: null, wiMode: "trade", wiTrade: null, wiA: null, wiB: null, busy: false };
const TABS = [["bracket", "Bracket"], ["picks", "Matchup picks"], ["survivor", "Survivor"], ["props", "Props"], ["board", "Leaderboard"], ["odds", "Title odds"], ["whatif", "What if"]];

async function papi(body) {
  const r = await fetch(PO_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ word: S.word, admin_word: S.aword || undefined, rid: S.rid || undefined, pin: S.pin || undefined, ...body }) });
  const j = await r.json().catch(() => ({ ok: false, error: "error" }));
  if (!j.ok) throw Object.assign(new Error(j.error || "error"), { code: j.error || "error" });
  return j;
}
const ERR = { wrong_word: "That's not the league password.", wrong_pin: "Wrong PIN.", pin_locked: "Too many wrong PINs. Try again in 10 minutes.", no_pin: "Sign in with your team first.",
  locked: "Too late, this one is locked.", used_team: "You already used that team.", eliminated: "You're already out of Survivor.", bad_pick: "That pick isn't allowed.", pin_taken: "Someone just set a PIN for that team. Enter it to sign in." };
const errMsg = (e) => ERR[e.code] || "Something went wrong. Try again in a minute.";

// ---------- menu ----------
const drawer = $("#ddrawer"), ddbg = $("#ddbg");
const openMenu = (o) => { drawer.hidden = !o; ddbg.hidden = !o; $("#menubtn").setAttribute("aria-expanded", String(o)); };
$("#menubtn").onclick = () => openMenu(true); $("#ddclose").onclick = () => openMenu(false); ddbg.onclick = () => openMenu(false);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") openMenu(false); });
fetch("/big-brains-tribune/issues.json", { cache: "no-store" }).then((r) => r.json()).then((j) => {
  const list = $("#dissues"), issues = [...(j.issues || [])].sort((x, y) => y.week - x.week); if (!issues.length) return;
  const li = (x, latest) => `<li><a href="${latest ? "/big-brains-tribune/" : `/big-brains-tribune/week-${x.week}/`}"><span class="mono">Issue No. ${x.issue}</span><b>Week ${x.week}</b>${latest ? "<em>Latest</em>" : ""}</a></li>`;
  list.innerHTML = li(issues[0], true);
}).catch(() => {});
window.addEventListener("hashchange", () => { const t = location.hash.slice(1); if (TABS.some(([k]) => k === t) && t !== S.tab) { S.tab = t; draw(); } });

// ---------- helpers ----------
const T = (rid) => (S.d && S.d.teams.find((t) => t.rid === rid)) || { rid, name: `Team ${rid}`, k: `T${rid}`, c: "--t10" };
const tb = (rid) => badge(T(rid));
const tname = (rid) => esc(T(rid).name);
const seed = (rid) => T(rid).seed ? `#${T(rid).seed} seed` : "";
const CT = { timeZone: "America/Chicago" };
const when = (ms) => new Date(ms).toLocaleString("en-US", { ...CT, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " CT";
const pct = (x) => x == null ? "–" : x >= 0.995 && x < 1 ? ">99%" : x > 0 && x < 0.005 ? "<1%" : `${Math.round(x * 100)}%`;
const pts = (n) => (Math.round(n * 100) / 100).toFixed(2);
const G = (b, m) => S.d.games.find((g) => g.b === b && g.m === m);
const roundName = (g) => {
  const R = Math.max(...S.d.games.filter((x) => x.b === g.b).map((x) => x.r));
  if (g.b === "w") return g.p === 1 ? "Championship" : g.p === 3 ? "3rd place" : g.r === R - 1 ? "Semifinal" : `Round ${g.r}`;
  return g.p === 1 ? "Consolation final" : g.p ? `Consolation · ${g.p}${g.p === 3 ? "rd" : "th"} place` : `Consolation R${g.r}`;
};
const weeksTxt = (g) => g.weeks.length > 1 ? `Weeks ${g.weeks[0]}–${g.weeks[g.weeks.length - 1]} combined` : `Week ${g.weeks[0]}`;
const statusChip = (status, lock) => status === "final" ? `<span class="chip final">Final</span>` : status === "live" || Date.now() >= lock ? `<span class="chip live">Live</span>` : `<span class="chip open">Open</span>`;
const signedIn = () => S.d && S.d.me != null;
const busy = async (btn, fn) => { if (S.busy) return; S.busy = true; if (btn) btn.disabled = true; try { await fn(); } finally { S.busy = false; if (btn) btn.disabled = false; } };

// ---------- boot ----------
function gate(err) {
  app.innerHTML = "";
  const v = el(`<div class="gate"><div class="card"><h1>Playoff Games</h1><p class="dim">League password, then make your picks.</p>
    <form id="gf"><div class="field"><label class="lab" for="gw">League password</label><input id="gw" type="password" autocapitalize="off" autocomplete="off" required></div>
    <button class="btn primary block" type="submit">Open</button><p class="msg err" id="gmsg">${esc(err || "")}</p></form></div></div>`);
  app.appendChild(v);
  $("#gf", v).onsubmit = async (e) => {
    e.preventDefault(); const w = norm($("#gw", v).value); if (!w) return;
    const b = $("button", v); b.disabled = true; S.word = w;
    try { await load(); store.set("word", w); draw(); } catch (err) { S.word = null; b.disabled = false; $("#gmsg", v).textContent = errMsg(err); }
  };
}
async function load() {
  S.d = await papi({ action: "state" });
  if (S.rid && S.pin && S.d.me == null) { S.pin = null; store.set("po_pin", null); }
  if (!S.d.admin) S.aword = null;
}
async function refresh() { try { await load(); draw(); } catch (e) { toast(errMsg(e)); } }
async function start() {
  if (!S.word) return gate();
  app.innerHTML = `<p class="dim" style="padding-top:24px"><span class="spin"></span> Loading the bracket…</p>`;
  try { await load(); draw(); } catch (e) { if (e.code === "wrong_word") { S.word = null; store.set("word", null); return gate(); } gate(errMsg(e)); }
}
let toastT;
function toast(msg) { let t = $("#toast"); if (!t) { t = el(`<div id="toast" style="position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:8px;font-weight:700;z-index:50;max-width:90vw;text-align:center"></div>`); document.body.appendChild(t); } t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2600); }

// ---------- frame ----------
function draw() {
  if (!S.d) return gate();
  try {
    app.innerHTML = "";
    app.appendChild(el(`<div><a class="back" href="../">← The playoff issue</a><div class="phead"><h1>Playoff <span>Games</span></h1><p>Bracket challenge, weekly picks, Survivor and props. Free, for bragging rights only.</p></div></div>`));
    app.appendChild(whoBar());
    if (S.signin) app.appendChild(signinCard());
    const tabs = el(`<nav class="ptabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" data-t="${k}" aria-current="${S.tab === k}">${l}${todo(k) ? `<span class="dot" title="Picks waiting"></span>` : ""}</button>`).join("")}</nav>`);
    tabs.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; S.tab = b.dataset.t; history.replaceState(null, "", "#" + S.tab); draw(); window.scrollTo({ top: 0 }); };
    app.appendChild(tabs);
    const body = el(`<div class="sec"></div>`); app.appendChild(body);
    ({ bracket: viewBracket, picks: viewPicks, survivor: viewSurvivor, props: viewProps, board: viewBoard, odds: viewOdds, whatif: viewWhatIf }[S.tab] || viewBracket)(body);
    $("#foot").innerHTML = `Updated ${new Date(S.d.now).toLocaleTimeString("en-US", { ...CT, hour: "numeric", minute: "2-digit" })} CT · <a href="#" id="rf">Refresh</a>${S.d.admin ? " · Editor mode" : ""}`;
    $("#rf").onclick = (e) => { e.preventDefault(); refresh(); };
  } catch (e) { renderError(e); }
}
// A dot on a tab when the signed-in player still has an open pick to make there.
function todo(k) {
  if (!signedIn()) return false; const d = S.d, me = d.me;
  if (k === "bracket") return d.bracket.open && !d.bracket.entries.some((e) => e.rid === me && e.filled >= Object.keys(d.bracket.points).length);
  if (k === "picks") return d.polls.some((p) => p.open && p.mine == null);
  if (k === "props") return d.props.some((p) => p.open && p.mine == null);
  if (k === "survivor") { const e = d.survivor.entries.find((x) => x.rid === me); const w = d.survivor.weeks.find((w) => Date.now() < d.locks[w]); return !!(w && (!e || (e.alive && !e.picks[w]?.pick))) && survivorOptions(w).length > 0; }
  return false;
}
function whoBar() {
  if (signedIn()) {
    const v = el(`<div class="who">Playing as ${tb(S.d.me)} <b>${tname(S.d.me)}</b><span class="sp"></span><button type="button" class="btn" id="so">Switch team</button></div>`);
    $("#so", v).onclick = () => { S.rid = null; S.pin = null; store.set("po_rid", null); store.set("po_pin", null); S.d.me = null; S.signin = { step: "team" }; draw(); };
    return v;
  }
  const v = el(`<div class="who"><span>You're just watching. Sign in with your team to make picks.</span><span class="sp"></span><button type="button" class="btn primary" id="si">Sign in to play</button></div>`);
  $("#si", v).onclick = () => { S.signin = { step: "team" }; draw(); };
  return v;
}
function signinCard() {
  const st = S.signin, d = S.d;
  if (st.step === "team") {
    const v = el(`<div class="card" style="margin-top:10px"><h2 style="margin-top:0">Which team is yours?</h2><div class="teams">${d.teams.map((t) => `<button type="button" class="tm" data-r="${t.rid}">${badge(t)}<span class="nm">${esc(t.name)}<small>${d.pinned.includes(t.rid) ? "PIN set" : "New player"}</small></span><span></span></button>`).join("")}</div>
      <div class="row" style="margin-top:10px"><button type="button" class="btn" id="x">Cancel</button></div></div>`);
    v.onclick = (e) => { const b = e.target.closest("[data-r]"); if (b) { S.signin = { step: d.pinned.includes(Number(b.dataset.r)) ? "pin" : "new", rid: Number(b.dataset.r) }; draw(); } };
    $("#x", v).onclick = () => { S.signin = null; draw(); };
    return v;
  }
  const isNew = st.step === "new";
  const v = el(`<div class="card" style="margin-top:10px"><h2 style="margin-top:0">${tb(st.rid)} ${tname(st.rid)}</h2>
    <form id="pf"><p class="dim">${isNew ? "First time here. Pick a 4-digit PIN so nobody else can make picks as you. You'll only need it on a new phone or browser." : "Enter your 4-digit PIN."}</p>
    <div class="field"><input class="pinin" id="p1" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" placeholder="••••" required></div>
    ${isNew ? `<div class="field"><label class="lab" for="p2">Same PIN again</label><input class="pinin" id="p2" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" placeholder="••••" required></div>` : ""}
    <div class="row"><button class="btn primary" type="submit">${isNew ? "Set PIN and play" : "Sign in"}</button><button type="button" class="btn" id="bk">Back</button></div>
    <p class="msg err" id="pm"></p>${isNew ? "" : `<p class="dim small">Forgot it? Ask the editor to reset your PIN.</p>`}</form></div>`);
  $("#bk", v).onclick = () => { S.signin = { step: "team" }; draw(); };
  $("#pf", v).onsubmit = (e) => { e.preventDefault(); busy($("button[type=submit]", v), async () => {
    const p1 = $("#p1", v).value.trim(), p2 = isNew ? $("#p2", v).value.trim() : p1;
    if (!/^\d{4}$/.test(p1)) return ($("#pm", v).textContent = "Four digits, please.");
    if (p1 !== p2) return ($("#pm", v).textContent = "Those two PINs don't match.");
    try {
      await papi({ action: "signin", rid: st.rid, pin: isNew ? undefined : p1, new_pin: isNew ? p1 : undefined });
      S.rid = st.rid; S.pin = p1; store.set("po_rid", String(st.rid)); store.set("po_pin", p1); S.signin = null;
      await load(); draw(); toast(isNew ? "PIN set. You're in." : "Signed in.");
    } catch (err) { if (err.code === "pin_taken") S.signin = { step: "pin", rid: st.rid }; $("#pm", v).textContent = errMsg(err); }
  }); };
  setTimeout(() => $("#p1", v)?.focus(), 30);
  return v;
}
const needSignin = () => { S.signin = { step: "team" }; draw(); window.scrollTo({ top: 0, behavior: "smooth" }); toast("Sign in with your team first."); };

// ---------- team button ----------
function teamBtn(rid, o = {}) {
  const cls = ["tm", o.sel && "sel", o.won && "won", o.lost && "lost", o.used && "used"].filter(Boolean).join(" ");
  return `<button type="button" class="${cls}" ${o.attrs || ""} ${o.disabled ? "disabled" : ""}>${tb(rid)}<span class="nm">${tname(rid)}${o.sub ? `<small>${o.sub}</small>` : ""}</span><span class="sc">${o.score ?? ""}</span></button>`;
}
function consensus(counts, t1, t2) {
  if (!counts) return "";
  const a = counts[t1] || 0, b = counts[t2] || 0, n = a + b; if (!n) return "";
  return `<div class="cons"><div class="bar"><i style="width:${(a / n) * 100}%;background:var(${T(t1).c})"></i><i style="width:${(b / n) * 100}%;background:var(${T(t2).c})"></i></div>
    <div class="lbl"><span>${Math.round((a / n) * 100)}% ${esc(T(t1).k)}</span><span>${n} pick${n === 1 ? "" : "s"}</span><span>${esc(T(t2).k)} ${Math.round((b / n) * 100)}%</span></div></div>`;
}
const voterList = (voters, rid) => { if (!voters) return ""; const vs = Object.entries(voters).filter(([, p]) => String(p) === String(rid)).map(([r]) => tb(Number(r))); return vs.length ? vs.join("") : `<span>nobody</span>`; };

// ---------- bracket ----------
const pickable = (g) => g.b === "w" && g.r >= S.d.bracket.round;
function slotCands(g, slot, picks) {
  const fixed = g[`t${slot}`], f = g[`t${slot}_from`];
  if (!f) return fixed != null ? [fixed] : [];
  const x = G(g.b, f.w ?? f.l), isW = f.w != null;
  if (picks && pickable(x)) {
    const pk = picks[x.m];
    if (isW) return pk != null ? [pk] : [];
    const s1 = slotCands(x, 1, picks), s2 = slotCands(x, 2, picks);
    return s1.includes(pk) ? s2 : s2.includes(pk) ? s1 : [];
  }
  if (fixed != null) return [fixed];
  if (x.w != null) return [isW ? x.w : x.l];
  return [...slotCands(x, 1, picks), ...slotCands(x, 2, picks)];
}
function cleanPicks(picks) {
  const out = {};
  for (const g of S.d.games.filter(pickable).sort((a, b) => a.r - b.r || a.m - b.m)) {
    const v = picks[g.m]; if (v == null) continue;
    if ([...slotCands(g, 1, out), ...slotCands(g, 2, out)].includes(v)) out[g.m] = v;
  }
  return out;
}
function viewBracket(root) {
  const d = S.d, B = d.bracket, me = d.me;
  const mine = B.entries.find((e) => e.rid === me);
  if (!S.draft || S.draft.rid !== me) S.draft = { rid: me, picks: { ...(mine?.picks || {}) }, tiebreak: mine?.tiebreak ?? "" };
  const P = S.draft.picks;
  const pg = d.games.filter(pickable).sort((a, b) => a.r - b.r || (a.p === 3) - (b.p === 3) || a.m - b.m);
  const total = Object.values(B.points).reduce((s, x) => s + x, 0);
  root.appendChild(el(`<div><h2>Bracket Challenge</h2><p class="lede">${B.open ? `Call every game from the semifinals on. Locks <b>${when(B.lock)}</b>.` : `Locked ${when(B.lock)}. Scores update as games finish.`}</p>
    <div class="rules"><b>Scoring:</b> ${pg.map((g) => `${roundName(g)} ${B.points[g.m]} pt${B.points[g.m] === 1 ? "" : "s"}`).filter((x, i, a) => a.indexOf(x) === i).join(" · ")}. ${total} points max. <b>Tiebreaker:</b> total points scored in the championship (both teams, ${weeksTxt(pg.find((g) => g.p === 1) || pg[0]).toLowerCase()}).</div></div>`));
  // Earlier rounds, for context.
  const early = d.games.filter((g) => g.b === "w" && g.r < B.round);
  if (early.length) {
    const w = el(`<div class="rnd" style="margin-bottom:14px"><span class="lab">Already underway</span><div class="games">${early.map((g) => gameCard(g, { readonly: true })).join("")}</div></div>`);
    root.appendChild(w);
  }
  const bk = el(`<div class="bk"></div>`); root.appendChild(bk);
  for (const g of pg) {
    const c1 = slotCands(g, 1, P), c2 = slotCands(g, 2, P);
    const pick = P[g.m];
    const lockedView = !B.open || !signedIn();
    const fin = g.w != null;
    const opt = (r) => teamBtn(r, { sel: pick === r, won: fin && g.w === r, lost: fin && g.l === r, attrs: `data-m="${g.m}" data-r="${r}"`, disabled: !B.open, sub: seed(r), score: g.status !== "pre" && (r === g.t1 || r === g.t2) ? pts(r === g.t1 ? g.s1 : g.s2) : "" });
    const side = (cs, from) => cs.length ? `<div class="opts">${cs.map(opt).join("")}</div>` : `<p class="dim small" style="margin:0">Pick the ${from} first.</p>`;
    const fromTxt = (slot) => { const f = g[`t${slot}_from`]; if (!f) return "earlier game"; const x = G("w", f.w ?? f.l); return `${f.w != null ? "winner" : "loser"} of the ${roundName(x).toLowerCase()}`; };
    const card = el(`<div class="game"><div class="gh">${roundName(g)} · ${weeksTxt(g)}<span class="sp"></span>${statusChip(g.status, g.lock)}<span class="chip">${B.points[g.m]} pt${B.points[g.m] === 1 ? "" : "s"}</span></div>
      <div class="slotpick">${side(c1, fromTxt(1))}<div class="vs">VS</div>${side(c2, fromTxt(2))}</div></div>`);
    card.onclick = (e) => { const b = e.target.closest("[data-r]"); if (!b || !B.open) return; if (!signedIn()) return needSignin(); P[g.m] = Number(b.dataset.r); S.draft.picks = cleanPicks(P); S.draft.dirty = true; draw(); };
    bk.appendChild(card);
    void lockedView;
  }
  if (B.open) {
    const tbx = el(`<div class="card"><label class="lab" for="tbv">Tiebreaker: championship total points</label><div class="tbreak"><input id="tbv" type="number" inputmode="numeric" min="0" max="2000" value="${esc(S.draft.tiebreak ?? "")}" placeholder="e.g. 520"><span class="dim small">Both teams, every week of the final added up.</span></div></div>`);
    $("#tbv", tbx).oninput = (e) => { S.draft.tiebreak = e.target.value; S.draft.dirty = true; const m = $("#bmsg"); if (m) m.textContent = "Unsaved changes"; };
    root.appendChild(tbx);
    const filled = Object.keys(S.draft.picks).length, need = pg.length;
    const bar = el(`<div class="savebar"><p class="msg" id="bmsg">${!signedIn() ? "Sign in to fill out a bracket." : S.draft.dirty ? "Unsaved changes" : mine ? `Saved · ${mine.filled}/${need} picks` : "Not saved yet"}</p><button type="button" class="btn primary" id="bsave">${signedIn() ? `Save bracket (${filled}/${need})` : "Sign in to play"}</button></div>`);
    $("#bsave", bar).onclick = (e) => { if (!signedIn()) return needSignin(); busy(e.currentTarget, async () => {
      try { await papi({ action: "save_bracket", picks: S.draft.picks, tiebreak: S.draft.tiebreak === "" ? null : Number(S.draft.tiebreak) }); S.draft = null; await load(); draw(); toast(filled < need ? `Saved. ${need - filled} pick${need - filled === 1 ? "" : "s"} still empty.` : "Bracket saved. Good luck."); }
      catch (err) { toast(errMsg(err)); }
    }); };
    root.appendChild(bar);
  }
  // Everyone's brackets.
  const es = B.entries;
  root.appendChild(el(`<div><h2>${B.open ? "Who's in" : "Everyone's brackets"}</h2>${es.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>#</th><th>Team</th>${B.open ? "<th>Picks</th>" : pg.map((g) => `<th>${esc(roundName(g).replace("Semifinal", "Semi"))}</th>`).join("") + "<th class='n'>TB</th>"}<th class="n">Pts</th><th class="n">Max</th></tr></thead><tbody>
    ${es.map((e, i) => `<tr class="${e.rid === me ? "me" : ""} ${i === 0 && !B.open ? "rk1" : ""}"><td>${i + 1}</td><td><span class="tn">${tb(e.rid)}<span class="nm">${tname(e.rid)}</span></span></td>
      ${B.open ? `<td>${e.filled}/${pg.length}${e.rid === me ? " (you)" : ""}</td>` : pg.map((g) => { const p = e.picks?.[g.m]; if (p == null) return "<td>–</td>"; const ok = g.w == null ? "" : g.w === p ? "res W" : "res L"; return `<td><span class="${ok}">${tb(p)}</span></td>`; }).join("") + `<td class="n">${e.tiebreak ?? "–"}</td>`}
      <td class="n big">${e.score}</td><td class="n">${e.max}</td></tr>`).join("")}</tbody></table></div>${B.open ? `<p class="dim small">Picks stay hidden until the bracket locks.</p>` : ""}` : `<p class="rules">Nobody has filled out a bracket yet. Be first.</p>`}</div>`));
}

// ---------- matchup picks ----------
function gameCard(g, o = {}) {
  const p = S.d.polls.find((x) => x.b === g.b && x.m === g.m) || {};
  const fin = g.status === "final", win = p.winner ?? (fin ? g.w : null);
  const showScore = g.status !== "pre";
  const btn = (r, s) => teamBtn(r, { sel: p.mine === r, won: win === r, lost: win != null && win !== r, attrs: o.readonly ? "" : `data-b="${g.b}" data-m="${g.m}" data-r="${r}"`, disabled: o.readonly || !p.open, sub: seed(r), score: showScore ? pts(s) : "" });
  return `<div class="game"><div class="gh">${roundName(g)} · ${weeksTxt(g)}<span class="sp"></span>${statusChip(g.status, g.lock)}</div>
    <div class="pick2">${btn(g.t1, g.s1)}${btn(g.t2, g.s2)}</div>
    ${!o.readonly && p.open && p.mine == null ? `<p class="dim small" style="margin:0">${p.n ? `${p.n} pick${p.n === 1 ? "" : "s"} in. ` : ""}Pick to see the split. Locks ${when(g.lock)}.</p>` : consensus(p.counts, g.t1, g.t2)}
    ${p.voters ? `<div class="voters">On ${esc(T(g.t1).k)}: ${voterList(p.voters, g.t1)} · On ${esc(T(g.t2).k)}: ${voterList(p.voters, g.t2)}</div>` : ""}</div>`;
}
function viewPicks(root) {
  const d = S.d;
  const ready = d.games.filter((g) => g.t1 != null && g.t2 != null);
  const rounds = [...new Set(ready.map((g) => g.r))].sort((a, b) => b - a);
  root.appendChild(el(`<div><h2>Matchup Picks</h2><p class="lede">Pick the winner of every playoff and consolation game. One point per correct pick, counted on the leaderboard. You see the crowd's split once you've picked; names show after lock.</p></div>`));
  const pending = d.games.filter((g) => g.t1 == null || g.t2 == null);
  for (const r of rounds) {
    const gs = ready.filter((g) => g.r === r).sort((a, b) => (a.b === "w" ? 0 : 1) - (b.b === "w" ? 0 : 1) || a.m - b.m);
    const sec = el(`<div style="margin-bottom:14px"><span class="lab" style="display:block;margin:0 0 6px">Round ${r} · ${weeksTxt(gs[0])}</span><div class="games two">${gs.map((g) => gameCard(g)).join("")}</div></div>`);
    sec.onclick = (e) => { const b = e.target.closest("[data-r]"); if (!b || b.disabled) return; if (!signedIn()) return needSignin();
      const pick = Number(b.dataset.r), p = d.polls.find((x) => x.b === b.dataset.b && x.m === Number(b.dataset.m));
      busy(null, async () => { try { await papi({ action: "save_pick", bracket: b.dataset.b, m: Number(b.dataset.m), pick: p?.mine === pick ? null : pick }); await load(); draw(); } catch (err) { toast(errMsg(err)); } }); };
    root.appendChild(sec);
  }
  if (pending.length) root.appendChild(el(`<p class="rules">${pending.length} more game${pending.length === 1 ? "" : "s"} open up here once the earlier rounds are settled.</p>`));
}

// ---------- survivor ----------
function survivorOptions(w) {
  const gs = S.d.games.filter((g) => g.weeks.includes(w) && g.t1 != null && g.t2 != null);
  return gs.flatMap((g) => [[g.t1, g.t2, g], [g.t2, g.t1, g]]);
}
function viewSurvivor(root) {
  const d = S.d, SV = d.survivor, me = d.me;
  const mine = SV.entries.find((e) => e.rid === me);
  root.appendChild(el(`<div><h2>Survivor</h2><p class="lede">Each week, pick one team to outscore its opponent that week. Right and you're through. Wrong, or no pick by kickoff, and you're out. You can't use the same team twice. Any playoff or consolation team counts.</p>
    <div class="rules"><b>Weeks:</b> ${SV.weeks.map((w) => `Week ${w} (locks ${when(d.locks[w])})`).join(" · ")}. In a two-week final, each week counts on its own. Last one standing wins; if everyone falls the same week, they all share it.</div></div>`));
  const used = new Set(mine ? Object.entries(mine.picks).filter(([, x]) => x.pick && x.pick !== "hidden").map(([, x]) => x.pick) : []);
  for (const w of SV.weeks) {
    const open = Date.now() < d.locks[w], opts = survivorOptions(w), cur = mine?.picks[w]?.pick ?? null;
    if (!open && !(mine && cur)) continue;
    if (!opts.length) { root.appendChild(el(`<div class="swk"><span class="lab">Week ${w}</span><p class="rules" style="margin:0">Teams for Week ${w} show up once the earlier round is settled.</p></div>`)); continue; }
    const dead = mine && !mine.alive && mine.out < w;
    const box = el(`<div class="swk"><span class="lab">Week ${w} ${open ? `· locks ${when(d.locks[w])}` : "· locked"}</span><div class="opts">${opts.map(([r, opp]) => teamBtn(r, { sel: cur === r, used: used.has(r) && cur !== r, attrs: `data-w="${w}" data-r="${r}"`, disabled: !open || dead || (used.has(r) && cur !== r), sub: `vs ${esc(T(opp).k)}`, score: !open ? pts((d.week_points[w] || {})[r] || 0) : "" })).join("")}</div></div>`);
    box.onclick = (e) => { const b = e.target.closest("[data-r]"); if (!b || b.disabled) return; if (!signedIn()) return needSignin();
      busy(null, async () => { try { await papi({ action: "save_survivor", week: w, pick: Number(b.dataset.r) }); await load(); draw(); toast(`Week ${w}: riding with ${T(Number(b.dataset.r)).name}.`); } catch (err) { toast(errMsg(err)); } }); };
    root.appendChild(box);
  }
  const es = [...SV.entries].sort((a, b) => (b.alive - a.alive) || ((b.out ?? 99) - (a.out ?? 99)));
  root.appendChild(el(`<div><h2>Still standing</h2>${es.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>Team</th>${SV.weeks.map((w) => `<th>Wk ${w}</th>`).join("")}<th>Status</th></tr></thead><tbody>
    ${es.map((e) => `<tr class="${e.rid === me ? "me" : ""} ${e.alive ? "" : "out"}"><td><span class="tn">${tb(e.rid)}<span class="nm">${tname(e.rid)}</span></span></td>${SV.weeks.map((w) => { const x = e.picks[w] || {}; return `<td>${x.pick === "hidden" ? "🔒" : x.pick ? `<span class="res ${x.result || ""}">${tb(x.pick)}${x.result === "W" ? "✓" : x.result === "L" ? "✗" : ""}</span>` : x.result === "none" ? `<span class="res none">No pick</span>` : "–"}</td>`; }).join("")}<td>${e.alive ? "<b>Alive</b>" : `Out wk ${e.out}`}</td></tr>`).join("")}</tbody></table></div><p class="dim small">🔒 = picked, hidden until kickoff.</p>` : `<p class="rules">Nobody's in yet.</p>`}</div>`));
}

// ---------- props ----------
function propLabel(p, v) { if (p.kind === "top_scorer" || p.kind === "low_scorer") return null; const o = p.options.find((x) => x.v === v); return esc(o?.label || v); }
function viewProps(root) {
  const d = S.d;
  root.appendChild(el(`<div><h2>Props</h2><p class="lede">Bragging-rights bets on the week. Each prop is worth the points shown and counts on the leaderboard. They lock at that week's first kickoff.</p></div>`));
  const weeks = [...new Set(d.props.map((p) => p.week))].sort((a, b) => b - a);
  if (!weeks.length) root.appendChild(el(`<p class="rules">No props posted yet. Check back before kickoff.</p>`));
  for (const w of weeks) {
    const ps = d.props.filter((p) => p.week === w);
    const sec = el(`<div style="margin-bottom:14px"><span class="lab" style="display:block;margin:0 0 6px">Week ${w} · ${Date.now() < d.locks[w] ? `locks ${when(d.locks[w])}` : "locked"}</span><div class="games">${ps.map(propCard).join("")}</div></div>`);
    sec.onclick = (e) => {
      const b = e.target.closest("[data-p]"); if (b && !b.disabled) { if (!signedIn()) return needSignin();
        busy(null, async () => { try { await papi({ action: "save_prop", prop_id: Number(b.dataset.p), choice: b.dataset.v }); await load(); draw(); } catch (err) { toast(errMsg(err)); } }); return; }
      const del = e.target.closest("[data-del]"); if (del && confirmInline(del)) busy(null, async () => { try { await papi({ action: "prop_delete", id: Number(del.dataset.del) }); await load(); draw(); } catch (err) { toast(errMsg(err)); } });
    };
    sec.onchange = (e) => { const s = e.target.closest("[data-ans]"); if (s) busy(null, async () => { try { await papi({ action: "prop_answer", id: Number(s.dataset.ans), answer: s.value || null }); await load(); draw(); toast("Answer saved."); } catch (err) { toast(errMsg(err)); } }); };
    root.appendChild(sec);
  }
  if (d.admin) root.appendChild(propAdmin());
}
// Two taps to delete: the first arms the button.
function confirmInline(b) { if (b.dataset.armed) return true; b.dataset.armed = "1"; b.textContent = "Tap again to delete"; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = "Delete"; } }, 3000); return false; }
function propCard(p) {
  const n = p.counts ? Object.values(p.counts).reduce((s, x) => s + x, 0) : 0;
  const opt = (o) => {
    const isTeam = p.kind === "top_scorer" || p.kind === "low_scorer", ct = p.counts ? p.counts[o.v] || 0 : null;
    const sel = p.mine === o.v, right = p.answer != null && p.answer === o.v, wrong = p.answer != null && sel && !right;
    const who = p.voters ? Object.entries(p.voters).filter(([, c]) => c === o.v).map(([r]) => tb(Number(r))).join("") : "";
    return `<button type="button" class="tm ${sel ? "sel" : ""} ${right ? "won right" : ""} ${wrong ? "lost" : ""}" data-p="${p.id}" data-v="${esc(o.v)}" ${p.open ? "" : "disabled"}>${isTeam ? tb(Number(o.v)) : "<span></span>"}<span class="nm">${isTeam ? tname(Number(o.v)) : propLabel(p, o.v)}${who ? `<small>${who}</small>` : ""}</span><span class="ct">${ct != null && n ? Math.round((ct / n) * 100) + "%" : ""}</span></button>`;
  };
  const ansTxt = p.answer == null ? "" : (p.kind === "top_scorer" || p.kind === "low_scorer") ? `${tb(Number(p.answer))} ${tname(Number(p.answer))}` : propLabel(p, p.answer);
  return `<div class="prop"><div class="q"><small>${p.points} pt${p.points === 1 ? "" : "s"}${p.open ? "" : " · locked"}${p.n ? ` · ${p.n} pick${p.n === 1 ? "" : "s"}` : ""}</small>${esc(p.question)}</div>
    <div class="opts">${p.options.map(opt).join("")}</div>
    ${p.answer != null ? `<p class="small" style="margin:0"><b>Answer:</b> ${ansTxt}</p>` : !p.open ? `<p class="dim small" style="margin:0">Graded once Week ${p.week} is final.</p>` : p.mine == null ? `<p class="dim small" style="margin:0">Pick to see the split.</p>` : ""}
    ${S.d.admin ? `<div class="admin"><span class="lab">Editor</span>${p.kind === "manual" ? `<select data-ans="${p.id}"><option value="">Answer: not graded</option>${p.options.map((o) => `<option value="${esc(o.v)}" ${p.manual_answer === o.v ? "selected" : ""}>${esc(o.v)}</option>`).join("")}</select>` : `<span class="dim">Auto-graded (${esc(p.kind.replace("_", " "))})</span>`}<button type="button" class="btn sm" data-del="${p.id}">Delete</button></div>` : ""}</div>`;
}
function propAdmin() {
  const d = S.d, weeks = Object.keys(d.locks).map(Number).filter((w) => Date.now() < d.locks[w]);
  const v = el(`<form class="adminbox"><span class="lab">Editor: add a prop</span>
    <div class="row2"><label>Week<select name="week">${weeks.map((w) => `<option>${w}</option>`).join("")}</select></label>
    <label>Type<select name="kind"><option value="manual">Custom answers (you grade it)</option><option value="top_scorer">Top scorer of the week</option><option value="low_scorer">Lowest scorer of the week</option><option value="over">Will anyone score X+?</option><option value="blowout">Biggest blowout game</option></select></label></div>
    <label>Question<input name="question" maxlength="160" placeholder="e.g. Will Horsecock's QB throw 3+ TDs?" required></label>
    <label data-k="manual">Answers, one per line<textarea name="options" rows="3" placeholder="Yes&#10;No"></textarea></label>
    <label data-k="over" hidden>Points line<input name="line" type="number" value="170"></label>
    <div class="row2"><label>Points<select name="points"><option>1</option><option>2</option><option>3</option></select></label><span></span></div>
    <button class="btn primary" type="submit">Add prop</button><p class="msg err"></p></form>`);
  if (!weeks.length) { v.innerHTML = `<span class="lab">Editor</span><p class="dim small">Every playoff week has kicked off, so no new props can be added.</p>`; return v; }
  const sync = () => { const k = v.kind.value; v.querySelectorAll("[data-k]").forEach((x) => (x.hidden = x.dataset.k !== k)); };
  v.kind.onchange = sync; sync();
  v.onsubmit = (e) => { e.preventDefault(); busy($("button[type=submit]", v), async () => {
    try { await papi({ action: "prop_save", week: Number(v.week.value), kind: v.kind.value, question: v.question.value, options: v.options.value.split("\n").map((x) => x.trim()).filter(Boolean), line: Number(v.line.value), points: Number(v.points.value) }); await load(); draw(); toast("Prop added."); }
    catch (err) { $(".msg", v).textContent = err.code === "need_options" ? "Give at least two answers." : errMsg(err); }
  }); };
  // PIN resets live here too.
  const r = el(`<div style="display:grid;gap:6px;margin-top:6px"><span class="lab">Editor: reset a team's PIN</span><div class="row2"><select id="rp">${d.teams.filter((t) => d.pinned.includes(t.rid)).map((t) => `<option value="${t.rid}">${esc(t.name)}</option>`).join("")}</select><button type="button" class="btn">Reset PIN</button></div></div>`);
  $("button", r).onclick = (e) => { const rid = Number($("#rp", r).value); if (!rid || !confirmInline(e.currentTarget)) return; busy(e.currentTarget, async () => { try { await papi({ action: "reset_pin", rid }); await load(); draw(); toast("PIN cleared. They set a new one next time."); } catch (err) { toast(errMsg(err)); } }); };
  if (d.pinned.length) v.appendChild(r);
  return v;
}

// ---------- leaderboard ----------
function viewBoard(root) {
  const d = S.d, me = d.me, lb = d.leaderboard.filter((x) => x.joined || x.total || x.pollsN || x.propsN || d.bracket.entries.some((e) => e.rid === x.rid));
  const sv = d.survivor.entries.filter((e) => e.alive);
  root.appendChild(el(`<div><h2>The Pick'em Cup</h2><p class="lede">Bracket points + one per correct matchup pick + prop points. Survivor has its own crown.</p>
    ${lb.length ? `<div class="scroll"><table class="tbl lbt"><thead><tr><th>#</th><th>Team</th><th class="n">Bracket</th><th class="n">Picks</th><th class="n">Props</th><th class="n">Total</th></tr></thead><tbody>
    ${lb.map((x, i) => `<tr class="${x.rid === me ? "me" : ""} ${i === 0 && x.total ? "rk1" : ""}"><td>${i + 1}</td><td><span class="tn">${tb(x.rid)}<span class="nm">${tname(x.rid)}</span></span></td><td class="n">${x.bracket}</td><td class="n">${x.polls}<span class="dim">/${x.pollsN}</span></td><td class="n">${x.props}</td><td class="n big">${x.total}</td></tr>`).join("")}</tbody></table></div>` : `<p class="rules">Nobody's on the board yet.</p>`}
    <h2>Survivor</h2><p class="lede">${d.survivor.entries.length ? `${sv.length} of ${d.survivor.entries.length} still alive${sv.length ? ": " + sv.map((e) => tb(e.rid)).join(" ") : "."}` : "Nobody's entered yet."}</p></div>`));
}

// ---------- odds ----------
function viewOdds(root) {
  const d = S.d, snaps = d.odds.snapshots;
  root.appendChild(el(`<div><h2>Championship Odds</h2><p class="lede">The Tribune's model, not a guarantee: each team's weekly score is drawn from a bell curve fitted to its season, and the rest of the bracket is played 20,000 times. A fresh snapshot is added before every round, so you can watch the odds move.</p></div>`));
  if (!snaps.length) { root.appendChild(el(`<p class="rules">Odds show up once the bracket is set.</p>`)); return; }
  const last = snaps[snaps.length - 1], prev = snaps.length > 1 ? snaps[snaps.length - 2] : null;
  const rows = Object.entries(last.odds).map(([r, o]) => ({ rid: Number(r), ...o })).sort((a, b) => b.title - a.title || b.final - a.final);
  const alive = rows.filter((x) => x.title > 0 || x.final > 0);
  root.appendChild(el(`<div class="card"><span class="lab">${esc(last.label)} · data through Week ${last.through}</span>
    ${alive.map((x) => { const pv = prev?.odds[x.rid]?.title; const mv = pv == null ? 0 : Math.round((x.title - pv) * 100);
      return `<div class="oddsrow"><div><div class="tn">${tb(x.rid)} ${tname(x.rid)}${mv ? `<span class="mv ${mv > 0 ? "up" : "dn"}">${mv > 0 ? "▲" : "▼"}${Math.abs(mv)}</span>` : ""}</div><div class="meter"><i style="width:${Math.max(1, x.title * 100)}%;background:var(${T(x.rid).c})"></i></div></div><div class="pct">${pct(x.title)}<small>Final ${pct(x.final)}</small></div></div>`; }).join("")}</div>`));
  if (snaps.length > 1) root.appendChild(oddsChart(snaps));
  const M = d.odds.model || {};
  const ms = alive.filter((x) => M[x.rid]);
  if (ms.length) root.appendChild(el(`<details class="defs"><summary><b>How strong is each team?</b><span>Average and swing per week</span></summary><div class="scroll"><table class="tbl"><thead><tr><th>Team</th><th class="n">Avg / wk</th><th class="n">Swing (±)</th></tr></thead><tbody>${ms.map((x) => `<tr><td><span class="tn">${tb(x.rid)}<span class="nm">${tname(x.rid)}</span></span></td><td class="n">${M[x.rid].mu.toFixed(1)}</td><td class="n">${M[x.rid].sd.toFixed(1)}</td></tr>`).join("")}</tbody></table></div><p class="dim small">Averages are pulled slightly toward the league average so one wild week doesn't dominate.</p></details>`));
}
function oddsChart(snaps) {
  const W = 420, H = 260, pl = 34, pr = 44, pt = 12, pb = 26, n = snaps.length;
  const x = (i) => pl + (i * (W - pl - pr)) / Math.max(1, n - 1), y = (v) => pt + (1 - v) * (H - pt - pb);
  const rids = [...new Set(snaps.flatMap((s) => Object.keys(s.odds).map(Number)))];
  const lines = rids.map((r) => { const ps = snaps.map((s, i) => [x(i), y(s.odds[r]?.title ?? 0)]); const end = ps[ps.length - 1];
    return `<polyline fill="none" stroke="var(${T(r).c})" stroke-width="3" stroke-linejoin="round" points="${ps.map((p) => p.join(",")).join(" ")}"/>${(snaps[n - 1].odds[r]?.title ?? 0) > 0 ? `<text x="${end[0] + 6}" y="${end[1] + 4}" style="fill:var(${T(r).c})">${esc(T(r).k)}</text>` : ""}`; }).join("");
  const grid = [0, 0.25, 0.5, 0.75, 1].map((v) => `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" stroke="var(--rule)"/><text x="${pl - 6}" y="${y(v) + 4}" text-anchor="end">${v * 100}%</text>`).join("");
  const labs = snaps.map((s, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(s.label.replace("Before ", "Pre-"))}</text>`).join("");
  return el(`<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Title odds over the playoffs">${grid}${lines}${labs}</svg>`);
}

// ---------- what if ----------
async function viewWhatIf(root) {
  root.appendChild(el(`<div><h2>What If…</h2><p class="lede">Rewrite the regular season. Undo a trade, or hand one team another team's schedule, and see how the standings and playoff seeds would have shaken out.</p></div>`));
  const box = el(`<div class="wi"></div>`); root.appendChild(box);
  if (!S.wi) {
    box.innerHTML = `<p class="dim"><span class="spin"></span> Pulling every box score from the regular season…</p>`;
    try { S.wi = await papi({ action: "whatif" }); } catch (e) { box.innerHTML = `<p class="rules">${esc(errMsg(e))}</p>`; return; }
    if (S.tab !== "whatif") return;
    box.innerHTML = "";
  }
  const W = S.wi;
  const seg = el(`<div class="seg" role="group" style="margin-bottom:10px"><button type="button" data-m="trade" aria-pressed="${S.wiMode === "trade"}">Undo a trade<small>Reverse one deal</small></button><button type="button" data-m="sched" aria-pressed="${S.wiMode === "sched"}">Swap schedules<small>Same scores, new opponents</small></button></div>`);
  seg.onclick = (e) => { const b = e.target.closest("button"); if (b) { S.wiMode = b.dataset.m; draw(); } };
  box.appendChild(seg);
  if (S.wiMode === "trade") wiTrade(box, W); else wiSched(box, W);
}
const actualWeek = (W) => { const out = {}; for (let w = 1; w <= W.last_reg; w++) { out[w] = {}; for (const x of W.weeks[w] || []) out[w][x.rid] = x.pts; } return out; };
function standings(W, scores, oppOf) {
  const rec = {}; for (const t of W.teams) rec[t.rid] = { rid: t.rid, w: 0, l: 0, t: 0, pf: 0 };
  for (let w = 1; w <= W.last_reg; w++) for (const t of W.teams) {
    const me = scores[w]?.[t.rid], o = oppOf(w, t.rid); if (me == null || o == null) continue;
    const them = scores[w][o]; rec[t.rid].pf += me;
    if (me > them) rec[t.rid].w++; else if (me < them) rec[t.rid].l++; else rec[t.rid].t++;
  }
  const rows = Object.values(rec).sort((a, b) => (b.w + b.t / 2) - (a.w + a.t / 2) || b.pf - a.pf);
  rows.forEach((r, i) => (r.seed = i + 1));
  return rows;
}
const realOpp = (W) => { const map = {}; for (let w = 1; w <= W.last_reg; w++) { map[w] = {}; const xs = W.weeks[w] || []; for (const a of xs) { const b = xs.find((y) => y !== a && y.mid != null && y.mid === a.mid); if (b) map[w][a.rid] = b.rid; } } return (w, r) => map[w]?.[r] ?? null; };
function compareTable(W, before, after, focus) {
  const by = Object.fromEntries(before.map((r) => [r.rid, r]));
  const cut = W.playoff_teams;
  return `<div class="scroll"><table class="tbl"><thead><tr><th>Seed</th><th>Team</th><th class="n">Record</th><th class="n">Move</th></tr></thead><tbody>
    ${after.map((r) => { const b = by[r.rid], mv = b.seed - r.seed; const rec = (x) => `${x.w}-${x.l}${x.t ? `-${x.t}` : ""}`;
      return `<tr class="${focus.includes(r.rid) ? "me" : ""}" ${r.seed === cut ? 'style="border-bottom:3px solid var(--pylon)"' : ""}><td>${r.seed}</td><td><span class="tn">${tb(r.rid)}<span class="nm">${tname(r.rid)}</span></span></td><td class="n"><b>${rec(r)}</b><br><small class="dim">real ${rec(b)}, #${b.seed}</small></td><td class="n"><span class="delta ${mv > 0 ? "up" : mv < 0 ? "dn" : ""}">${mv > 0 ? "▲" + mv : mv < 0 ? "▼" + -mv : "–"}</span></td></tr>`; }).join("")}</tbody></table></div>
    <p class="dim small">Orange line = playoff cut (top ${cut}). Seeds by record, then points for.</p>`;
}
function verdict(W, before, after, focus) {
  const by = Object.fromEntries(before.map((r) => [r.rid, r])), cut = W.playoff_teams, lines = [];
  for (const r of after) { const b = by[r.rid];
    if (b.seed <= cut && r.seed > cut) lines.push(`<b>${tname(r.rid)}</b> misses the playoffs (was the #${b.seed} seed).`);
    else if (b.seed > cut && r.seed <= cut) lines.push(`<b>${tname(r.rid)}</b> sneaks in as the #${r.seed} seed.`);
    else if (focus.includes(r.rid) && (r.w !== b.w || r.l !== b.l || r.seed !== b.seed)) lines.push(`<b>${tname(r.rid)}</b> goes ${r.w}-${r.l}${r.t ? `-${r.t}` : ""} instead of ${b.w}-${b.l}${b.t ? `-${b.t}` : ""}${r.seed !== b.seed ? `, #${r.seed} seed instead of #${b.seed}` : ""}.`); }
  if (after[0].rid !== before[0].rid) lines.push(`The No. 1 seed would have been <b>${tname(after[0].rid)}</b>.`);
  if (!lines.length) lines.push("Nothing that matters changes. The standings shrug it off.");
  return `<div class="verdictbox">${lines.join(" ")}</div>`;
}
function wiTrade(box, W) {
  const P = W.players, tlabel = (t) => { const side = (rid) => Object.entries(t.adds || {}).filter(([, r]) => r === rid).map(([id]) => P[id]?.n || id); const [a, b] = t.rids; const ga = side(a), gb = side(b);
    return `Wk ${t.week}: ${T(a).k} gets ${ga.join(", ") || "picks"} · ${T(b).k} gets ${gb.join(", ") || "picks"}`; };
  const trades = [...W.trades].filter((t) => Object.keys(t.adds || {}).length).sort((a, b) => b.at - a.at);
  if (!trades.length) { box.appendChild(el(`<p class="rules">No player trades this regular season to undo.</p>`)); return; }
  if (S.wiTrade == null || !trades[S.wiTrade]) S.wiTrade = 0;
  const sel = el(`<label class="lab" style="display:grid;gap:6px">Pick a trade<select>${trades.map((t, i) => `<option value="${i}" ${i === S.wiTrade ? "selected" : ""}>${esc(tlabel(t))}</option>`).join("")}</select></label>`);
  $("select", sel).onchange = (e) => { S.wiTrade = Number(e.target.value); draw(); };
  box.appendChild(sel);
  const t = trades[S.wiTrade];
  const { scores, swaps } = undoTrade(W, t);
  const opp = realOpp(W), before = standings(W, actualWeek(W), opp), after = standings(W, scores, opp);
  box.appendChild(el(`<div>${verdict(W, before, after, t.rids)}${compareTable(W, before, after, t.rids)}
    <details class="defs"><summary><b>What we changed</b><span>${swaps.length} lineup swap${swaps.length === 1 ? "" : "s"}</span></summary><ul class="swaplist">${swaps.map((s) => `<li>Wk ${s.w} ${esc(T(s.rid).k)}: ${esc(s.out)} (${s.op.toFixed(1)}) → ${esc(s.in)} (${s.ip.toFixed(1)})</li>`).join("") || "<li>No traded player ever started, so nothing changes.</li>"}</ul>
    <p class="dim small">The Tribune's estimate. Each week after the trade, any player a team got in the deal comes out of their lineup. In goes a player they gave up who fits the slot (with the points he actually scored that week), otherwise their best unused bench player. Everything else stays exactly as it happened.</p></details></div>`));
}
// Rebuild both teams' weekly scores as if the trade never happened.
function undoTrade(W, t) {
  const P = W.players, scores = actualWeek(W), swaps = [];
  const slots = (W.slots || []).filter((s) => !["BN", "IR", "TAXI"].includes(s));
  const ok = (slot, id) => (SLOT_OK[slot] || [slot]).includes(P[id]?.p);
  for (let w = t.week; w <= W.last_reg; w++) {
    const wk = W.weeks[w] || [];
    const ptsOf = (id) => { for (const x of wk) if (x.pp && id in x.pp) return Number(x.pp[id]) || 0; return 0; };
    for (const rid of t.rids) {
      const me = wk.find((x) => x.rid === rid); if (!me) continue;
      const got = new Set(Object.entries(t.adds || {}).filter(([, r]) => r === rid).map(([id]) => id));
      const gave = Object.entries(t.drops || {}).filter(([id, r]) => r === rid && !got.has(id)).map(([id]) => id);
      const usedBack = new Set(), benchUsed = new Set();
      let total = me.pts;
      me.st.forEach((id, i) => {
        if (!got.has(id)) return; const slot = slots[i] || "FLEX", op = Number(me.pp[id]) || 0;
        let pick = gave.filter((g) => !usedBack.has(g) && ok(slot, g)).sort((a, b) => ptsOf(b) - ptsOf(a))[0], ip = 0, name;
        if (pick) { usedBack.add(pick); ip = ptsOf(pick); name = P[pick]?.n || pick; }
        else {
          const bench = Object.keys(me.pp).filter((b) => !me.st.includes(b) && !got.has(b) && !benchUsed.has(b) && ok(slot, b)).sort((a, b) => me.pp[b] - me.pp[a])[0];
          if (bench) { benchUsed.add(bench); ip = Number(me.pp[bench]) || 0; name = `${P[bench]?.n || bench} (bench)`; } else { ip = 0; name = "empty slot"; }
        }
        total += ip - op; swaps.push({ w, rid, out: P[id]?.n || id, op, in: name, ip });
      });
      scores[w][rid] = Math.round(total * 100) / 100;
    }
  }
  return { scores, swaps };
}
function wiSched(box, W) {
  const ts = W.teams;
  if (S.wiA == null) S.wiA = S.d.me || ts[ts.length - 1].rid; if (S.wiB == null || S.wiB === S.wiA) S.wiB = ts.find((t) => t.rid !== S.wiA).rid;
  const opt = (sel) => ts.map((t) => `<option value="${t.rid}" ${t.rid === sel ? "selected" : ""}>${esc(t.name)}</option>`).join("");
  const f = el(`<div class="row2"><label class="lab" style="display:grid;gap:6px">Team<select id="wa">${opt(S.wiA)}</select></label><label class="lab" style="display:grid;gap:6px">Gets the schedule of<select id="wb">${opt(S.wiB)}</select></label></div>`);
  $("#wa", f).onchange = (e) => { S.wiA = Number(e.target.value); draw(); }; $("#wb", f).onchange = (e) => { S.wiB = Number(e.target.value); draw(); };
  box.appendChild(f);
  const A = S.wiA, B = S.wiB, opp = realOpp(W);
  if (A === B) { box.appendChild(el(`<p class="rules">Pick two different teams.</p>`)); return; }
  // A and B trade schedules: each plays the other's opponents; when they met, they still play each other.
  const swapped = (w, r) => { const o = opp(w, r === A ? B : r === B ? A : r); if (r !== A && r !== B) { return o === A ? B : o === B ? A : o; } return o === r ? (r === A ? B : A) : o; };
  const sc = actualWeek(W), before = standings(W, sc, opp), after = standings(W, sc, swapped);
  box.appendChild(el(`<div>${verdict(W, before, after, [A, B])}${compareTable(W, before, after, [A, B])}<p class="dim small">Every score stays exactly as it happened. Only the opponents move: ${esc(T(A).k)} plays ${esc(T(B).k)}'s schedule and vice versa. Weeks they played each other stay head-to-head.</p></div>`));
}

start();
