// Big Brains Tribune playoff games API: bracket challenge, matchup polls, survivor, props, title odds, what-if data.
// One keyless endpoint; every call carries the league word. Making picks also needs the team's 4-digit PIN.
// Editor calls carry the admin word. Data lives in tribune.po_* (RLS on, no policies: only this function reads it).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import postgres from "npm:postgres@3.4.4";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
class Fail extends Error { constructor(public code: string, public status = 400) { super(code); } }
const DAY = 864e5;

async function settings(): Promise<Record<string, string>> {
  const rows = await sql`select key, value from tribune.settings`;
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

// ---------- outside data (cached in memory per warm instance) ----------
const memo: Record<string, { at: number; v: any }> = {};
async function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const c = memo[key]; if (c && Date.now() - c.at < ttl) return c.v;
  try { const v = await fn(); memo[key] = { at: Date.now(), v }; return v; }
  catch (e) { if (c) return c.v; throw e; }
}
const SLEEPER = "https://api.sleeper.app/v1";
async function sleeper(path: string) {
  const r = await fetch(`${SLEEPER}${path}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Fail("sleeper_" + r.status, 502);
  return r.json();
}
// First kickoff of an NFL week (ESPN's public scoreboard). null if ESPN is unreachable.
async function espnKickoff(season: number, week: number): Promise<number | null> {
  return cached(`ko:${season}:${week}`, 6 * 3600e3, async () => {
    try {
      const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=${season}&seasontype=2&week=${week}`,
        { signal: AbortSignal.timeout(6000), headers: { "User-Agent": "Mozilla/5.0 (compatible; BBT-playoffs)", Accept: "application/json" } });
      if (!r.ok) return null;
      const j = await r.json();
      const ts = (j.events ?? []).map((e: any) => Date.parse(e.date)).filter((n: number) => Number.isFinite(n));
      return ts.length ? Math.min(...ts) : null;
    } catch { return null; }
  });
}
// Fallback: Thursday 7:15 PM Central of that week, counted from the season's first Thursday.
function fallbackKickoff(season: number, week: number) {
  const dow = new Date(Date.UTC(season, 8, 1)).getUTCDay();
  const laborDay = 1 + ((1 - dow + 7) % 7), opener = laborDay + 3; // NFL opens the Thursday after Labor Day
  return Date.UTC(season, 8, opener + 1, 1, 15) + (week - 1) * 7 * DAY; // 01:15 UTC Friday ≈ 7:15 PM Central Thursday
}

async function loadLeague(S: Record<string, string>) {
  const lid = S.league_id;
  return cached(`league:${lid}`, 90e3, async () => {
    const [league, wb, lb, state] = await Promise.all([
      sleeper(`/league/${lid}`), sleeper(`/league/${lid}/winners_bracket`), sleeper(`/league/${lid}/losers_bracket`), sleeper(`/state/nfl`)]);
    return { league, wb, lb, state };
  });
}
async function weekScores(lid: string, week: number, nflWeek: number) {
  const done = week < nflWeek;
  return cached(`mu:${lid}:${week}`, done ? 12 * 3600e3 : 60e3, () => sleeper(`/league/${lid}/matchups/${week}`));
}
async function teamsInfo(league: any, lid: string) {
  const c = (await sql`select value from tribune.cache where key = 'sleeper_league'`)[0]?.value;
  const byRid: Record<number, any> = {};
  for (const t of c?.teams ?? []) byRid[t.rid] = { rid: t.rid, name: t.name, k: t.k, c: t.c, seed: t.seed, wins: t.wins, losses: t.losses, pf: t.pf };
  if (Object.keys(byRid).length < (league.total_rosters ?? 10)) {
    const [rosters, users] = await cached(`ru:${lid}`, 3600e3, () => Promise.all([sleeper(`/league/${lid}/rosters`), sleeper(`/league/${lid}/users`)]));
    for (const r of rosters) if (!byRid[r.roster_id]) {
      const u = users.find((x: any) => x.user_id === r.owner_id);
      const name = u?.metadata?.team_name || u?.display_name || `Team ${r.roster_id}`;
      byRid[r.roster_id] = { rid: r.roster_id, name, k: name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase(), c: `--t${r.roster_id}`, seed: null };
    }
  }
  return byRid;
}

// ---------- playoff structure ----------
type Game = { b: "w" | "l"; m: number; r: number; p?: number; t1: number | null; t2: number | null; t1_from?: any; t2_from?: any; w: number | null; l: number | null };
function roundWeeks(settingsL: any, rounds: number) {
  const start = Number(settingsL.playoff_week_start || 15), type = Number(settingsL.playoff_round_type || 0);
  const out: Record<number, number[]> = {}; let w = start;
  for (let r = 1; r <= rounds; r++) { const two = type === 2 || (type === 1 && r === rounds); out[r] = two ? [w, w + 1] : [w]; w += out[r].length; }
  return out;
}

// ---------- PIN ----------
async function sha(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const pinHash = (season: number, rid: number, pin: string) => sha(`bbt-playoffs:${season}:${rid}:${pin}`);
async function checkPin(season: number, rid: number, pin: unknown) {
  if (!Number.isInteger(rid) || rid < 1 || rid > 40) throw new Fail("bad_team");
  const p = String(pin ?? "");
  const row = (await sql`select * from tribune.po_players where season = ${season} and rid = ${rid}`)[0];
  if (!row?.pin_hash) throw new Fail("no_pin", 401);
  if (row.locked_until && Date.parse(row.locked_until) > Date.now()) throw new Fail("pin_locked", 429);
  if ((await pinHash(season, rid, p)) !== row.pin_hash) {
    const fails = row.fails + 1;
    await sql`update tribune.po_players set fails = ${fails >= 6 ? 0 : fails}, locked_until = ${fails >= 6 ? new Date(Date.now() + 10 * 60e3) : null} where season = ${season} and rid = ${rid}`;
    throw new Fail(fails >= 6 ? "pin_locked" : "wrong_pin", 401);
  }
  if (row.fails) await sql`update tribune.po_players set fails = 0 where season = ${season} and rid = ${rid}`;
  return rid;
}

// ---------- odds ----------
function rng(seed: number) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function normal(R: () => number) { let u = 0, v = 0; while (!u) u = R(); while (!v) v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  try {
    const b = await req.json().catch(() => { throw new Fail("bad_request"); });
    const S = await settings();
    if (norm(b.word) !== norm(S.league_word)) throw new Fail("wrong_word", 401);
    const admin = !!b.admin_word && norm(b.admin_word) === norm(S.admin_word);
    const season = Number(S.season), lid = S.league_id;
    const a = String(b.action ?? "state");
    const now = Date.now();

    const { league, wb, lb, state } = await loadLeague(S);
    const nflWeek = Number(state.week) || 0;
    const L = league.settings ?? {};
    const games: Game[] = [...wb.map((g: any) => ({ ...g, b: "w" })), ...lb.map((g: any) => ({ ...g, b: "l" }))]
      .map((g: any) => ({ b: g.b, m: g.m, r: g.r, p: g.p, t1: g.t1 ?? null, t2: g.t2 ?? null, t1_from: g.t1_from, t2_from: g.t2_from, w: g.w ?? null, l: g.l ?? null }));
    const rounds = Math.max(1, ...games.map((g) => g.r));
    const RW = roundWeeks(L, rounds);
    const weekRound: Record<number, number> = {}; for (const [r, ws] of Object.entries(RW)) for (const w of ws) weekRound[w] = Number(r);
    const allWeeks = Object.keys(weekRound).map(Number).sort((x, y) => x - y);
    const firstPO = allWeeks[0], lastPO = allWeeks[allWeeks.length - 1];
    const lockOf: Record<number, number> = {};
    await Promise.all(allWeeks.map(async (w) => {
      const o = Date.parse(S[`po_lock_w${w}`] ?? "");
      lockOf[w] = Number.isFinite(o) ? o : ((await espnKickoff(season, w)) ?? fallbackKickoff(season, w));
    }));
    const roundLock = (r: number) => lockOf[RW[r][0]];
    const weekDone = (w: number) => nflWeek > w || (state.season_type === "post") || (Number(state.season) > season);

    // Weekly points for every team, weeks 1..last playoff week that has started.
    const maxWeek = Math.min(lastPO, Math.max(nflWeek, 1));
    const pts: Record<number, Record<number, number>> = {}; // week -> rid -> points
    const raw: Record<number, any[]> = {};
    await Promise.all(Array.from({ length: maxWeek }, (_, i) => i + 1).map(async (w) => {
      const mu = await weekScores(lid, w, nflWeek).catch(() => []);
      raw[w] = mu; pts[w] = {};
      for (const x of mu) pts[w][x.roster_id] = Number(x.custom_points ?? x.points ?? 0);
    }));
    const P = (w: number, rid: number | null) => (rid != null && pts[w]?.[rid]) || 0;

    // Resolve the bracket: fill teams from earlier results, score each game, decide finished ones.
    const G = (bk: string, m: number) => games.find((g) => g.b === bk && g.m === m)!;
    const res = (g: Game, f: any): number | null => { if (!f) return null; const x = G(g.b, f.w ?? f.l); if (!x) return null; resolve(x); return f.w != null ? x.w : x.l; };
    const seen = new Set<Game>();
    function resolve(g: Game) {
      if (seen.has(g)) return; seen.add(g);
      if (g.t1 == null) g.t1 = res(g, g.t1_from); if (g.t2 == null) g.t2 = res(g, g.t2_from);
      const ws = RW[g.r]; (g as any).weeks = ws;
      (g as any).s1 = ws.reduce((s, w) => s + P(w, g.t1), 0); (g as any).s2 = ws.reduce((s, w) => s + P(w, g.t2), 0);
      const done = ws.every(weekDone);
      if (g.w == null && done && g.t1 != null && g.t2 != null && (g as any).s1 !== (g as any).s2) {
        const s1 = (g as any).s1, s2 = (g as any).s2;
        g.w = s1 > s2 ? g.t1 : g.t2; g.l = s1 > s2 ? g.t2 : g.t1;
      }
      (g as any).status = g.w != null ? "final" : now >= roundLock(g.r) ? "live" : "pre";
      (g as any).lock = roundLock(g.r);
    }
    games.forEach(resolve);
    const scoreWinner = (g: any) => g.s1 === g.s2 || g.status !== "final" ? (g.b === "w" ? g.w : null) : (g.s1 > g.s2 ? g.t1 : g.t2);

    const teams = await teamsInfo(league, lid);
    const rids = Object.keys(teams).map(Number).sort((x, y) => (teams[x].seed ?? 99) - (teams[y].seed ?? 99));

    // ---------- writes ----------
    if (a === "signin") {
      const rid = Number(b.rid);
      if (!teams[rid]) throw new Fail("bad_team");
      const row = (await sql`select pin_hash from tribune.po_players where season = ${season} and rid = ${rid}`)[0];
      if (!row?.pin_hash) {
        const pin = String(b.new_pin ?? "");
        if (!/^\d{4}$/.test(pin)) return json({ ok: true, needs_pin: true });
        const h = await pinHash(season, rid, pin);
        // Only the first caller sets it: a race can't overwrite an existing PIN.
        const r = await sql`insert into tribune.po_players (season, rid, pin_hash) values (${season}, ${rid}, ${h})
          on conflict (season, rid) do update set pin_hash = excluded.pin_hash, updated_at = now() where tribune.po_players.pin_hash is null returning rid`;
        if (!r.length) throw new Fail("pin_taken", 409);
        return json({ ok: true, created: true });
      }
      await checkPin(season, rid, b.pin);
      return json({ ok: true });
    }
    if (a === "reset_pin") {
      if (!admin) throw new Fail("not_admin", 403);
      await sql`update tribune.po_players set pin_hash = null, fails = 0, locked_until = null where season = ${season} and rid = ${Number(b.rid)}`;
      return json({ ok: true });
    }
    const bracketRound = Math.min(rounds, Math.max(1, Number(S.po_bracket_round || 2)));
    const pickable = (g: Game) => g.b === "w" && g.r >= bracketRound;
    // Teams that could fill a slot: picks mode follows the entrant's own picks, actual mode follows real results only.
    function slotCands(g: Game, slot: 1 | 2, picks: Record<string, number> | null): number[] {
      const fixed = (g as any)[`t${slot}`]; const f = (g as any)[`t${slot}_from`];
      if (!f) return fixed != null ? [fixed] : [];
      const x = G(g.b, f.w ?? f.l); const isW = f.w != null;
      if (picks && pickable(x)) {
        const pk = picks[String(x.m)];
        if (isW) return pk != null ? [pk] : [];
        const s1 = slotCands(x, 1, picks), s2 = slotCands(x, 2, picks);
        return s1.includes(pk) ? s2 : s2.includes(pk) ? s1 : [];
      }
      if (fixed != null) return [fixed];
      if (x.w != null) return [isW ? x.w : x.l!];
      return [...slotCands(x, 1, picks), ...slotCands(x, 2, picks)];
    }
    const bracketLock = roundLock(bracketRound);
    const bracketPts = (g: Game) => g.p === 1 ? 5 : g.p ? 1 : 2;

    if (a === "save_bracket") {
      const rid = await checkPin(season, Number(b.rid), b.pin);
      if (now >= bracketLock && !admin) throw new Fail("locked", 423);
      const picks: Record<string, number> = {};
      for (const g of games.filter(pickable).sort((x, y) => x.r - y.r)) {
        const v = Number(b.picks?.[String(g.m)]);
        if (!v) continue;
        const ok = [...slotCands(g, 1, picks), ...slotCands(g, 2, picks)];
        if (!ok.includes(v)) throw new Fail("bad_pick");
        picks[String(g.m)] = v;
      }
      const tb = b.tiebreak == null || b.tiebreak === "" ? null : Math.max(0, Math.min(2000, Math.round(Number(b.tiebreak)) || 0));
      await sql`insert into tribune.po_brackets (season, rid, picks, tiebreak) values (${season}, ${rid}, ${sql.json(picks)}, ${tb})
        on conflict (season, rid) do update set picks = excluded.picks, tiebreak = excluded.tiebreak, updated_at = now()`;
      return json({ ok: true, picks, tiebreak: tb });
    }
    if (a === "save_pick") {
      const rid = await checkPin(season, Number(b.rid), b.pin);
      const g = G(String(b.bracket) === "l" ? "l" : "w", Number(b.m));
      if (!g) throw new Fail("no_game", 404);
      if (now >= (g as any).lock) throw new Fail("locked", 423);
      const v = Number(b.pick);
      if (b.pick == null) { await sql`delete from tribune.po_game_picks where season = ${season} and bracket = ${g.b} and m = ${g.m} and rid = ${rid}`; return json({ ok: true }); }
      if (g.t1 == null || g.t2 == null || (v !== g.t1 && v !== g.t2)) throw new Fail("bad_pick");
      await sql`insert into tribune.po_game_picks (season, bracket, m, rid, pick_rid) values (${season}, ${g.b}, ${g.m}, ${rid}, ${v})
        on conflict (season, bracket, m, rid) do update set pick_rid = excluded.pick_rid, updated_at = now()`;
      return json({ ok: true });
    }

    // Survivor: which teams play in a week, and each team's opponent that week.
    const survStart = Math.max(firstPO, Number(S.po_survivor_start || firstPO + 1));
    const survWeeks = allWeeks.filter((w) => w >= survStart);
    const weekGames = (w: number) => games.filter((g) => RW[g.r].includes(w) && g.t1 != null && g.t2 != null);
    const oppIn = (w: number, rid: number) => { for (const g of weekGames(w)) { if (g.t1 === rid) return g.t2; if (g.t2 === rid) return g.t1; } return null; };

    if (a === "save_survivor") {
      const rid = await checkPin(season, Number(b.rid), b.pin);
      const w = Number(b.week);
      if (!survWeeks.includes(w)) throw new Fail("bad_week");
      if (now >= lockOf[w]) throw new Fail("locked", 423);
      const v = Number(b.pick);
      if (oppIn(w, v) == null) throw new Fail("bad_pick");
      const mine = await sql`select week, pick_rid from tribune.po_survivor where season = ${season} and rid = ${rid}`;
      if (mine.some((x) => x.week !== w && x.pick_rid === v)) throw new Fail("used_team");
      for (const pw of survWeeks.filter((x) => x < w)) {
        const pk = mine.find((x) => x.week === pw)?.pick_rid;
        if (now >= lockOf[pw] && !pk) throw new Fail("eliminated", 409);
        if (pk && weekDone(pw) && !(P(pw, pk) > P(pw, oppIn(pw, pk)))) throw new Fail("eliminated", 409);
      }
      await sql`insert into tribune.po_survivor (season, week, rid, pick_rid) values (${season}, ${w}, ${rid}, ${v})
        on conflict (season, week, rid) do update set pick_rid = excluded.pick_rid, updated_at = now()`;
      return json({ ok: true });
    }

    // Props: auto-graded kinds are worked out from the week's scores once the week is done.
    const props = await sql`select * from tribune.po_props where season = ${season} order by week, sort, id`;
    // Everyone who could be playing that week: known teams plus every team still in the running for an open slot.
    const playing = (w: number) => [...new Set(games.filter((g) => RW[g.r].includes(w)).flatMap((g) => [...slotCands(g, 1, null), ...slotCands(g, 2, null)]))];
    function propAnswer(p: any): string | null {
      if (p.answer != null && p.answer !== "") return String(p.answer);
      if (p.kind === "manual" || !weekDone(p.week)) return null;
      const ps = playing(p.week); if (!ps.length) return null;
      if (p.kind === "top_scorer") return String(ps.reduce((x, y) => (P(p.week, y) > P(p.week, x) ? y : x)));
      if (p.kind === "low_scorer") return String(ps.reduce((x, y) => (P(p.week, y) < P(p.week, x) ? y : x)));
      if (p.kind === "over") return ps.some((r) => P(p.week, r) >= Number(p.line)) ? "Yes" : "No";
      if (p.kind === "blowout") {
        const gs = weekGames(p.week); if (!gs.length) return null;
        const mg = (g: Game) => Math.abs(P(p.week, g.t1) - P(p.week, g.t2));
        const top = gs.reduce((x, y) => (mg(y) > mg(x) ? y : x));
        return `${top.b}${top.m}`;
      }
      return null;
    }
    function propOptions(p: any): { v: string; label?: string }[] {
      if (p.kind === "top_scorer" || p.kind === "low_scorer") {
        const ps = playing(p.week); return (ps.length ? ps : rids).map((r) => ({ v: String(r) }));
      }
      if (p.kind === "over") return [{ v: "Yes" }, { v: "No" }];
      if (p.kind === "blowout") return weekGames(p.week).map((g) => ({ v: `${g.b}${g.m}`, label: `${teams[g.t1!]?.k ?? g.t1} vs ${teams[g.t2!]?.k ?? g.t2}` }));
      return (p.options ?? []).map((o: any) => ({ v: String(o) }));
    }

    if (a === "save_prop") {
      const rid = await checkPin(season, Number(b.rid), b.pin);
      const p = props.find((x) => x.id === Number(b.prop_id));
      if (!p) throw new Fail("no_prop", 404);
      if (now >= (lockOf[p.week] ?? fallbackKickoff(season, p.week))) throw new Fail("locked", 423);
      const c = String(b.choice ?? "");
      if (!propOptions(p).some((o) => o.v === c)) throw new Fail("bad_pick");
      await sql`insert into tribune.po_prop_picks (prop_id, rid, choice) values (${p.id}, ${rid}, ${c})
        on conflict (prop_id, rid) do update set choice = excluded.choice, updated_at = now()`;
      return json({ ok: true });
    }
    if (a === "prop_save") {
      if (!admin) throw new Fail("not_admin", 403);
      const kind = ["top_scorer", "low_scorer", "over", "blowout", "manual"].includes(b.kind) ? b.kind : "manual";
      const q = String(b.question ?? "").replace(/[<>]/g, "").trim().slice(0, 160);
      const week = Number(b.week);
      if (!q || !weekRound[week]) throw new Fail("bad_prop");
      const opts = kind === "manual" ? (Array.isArray(b.options) ? b.options : []).map((o: unknown) => String(o).replace(/[<>]/g, "").trim().slice(0, 60)).filter(Boolean).slice(0, 10) : [];
      if (kind === "manual" && opts.length < 2) throw new Fail("need_options");
      const line = kind === "over" ? Number(b.line) || 150 : null;
      const pt = Math.max(1, Math.min(5, Number(b.points) || 1));
      if (b.id) await sql`update tribune.po_props set week = ${week}, question = ${q}, kind = ${kind}, line = ${line}, options = ${sql.json(opts)}, points = ${pt}, sort = ${Number(b.sort) || 0} where id = ${Number(b.id)}`;
      else await sql`insert into tribune.po_props (season, week, question, kind, line, options, points, sort) values (${season}, ${week}, ${q}, ${kind}, ${line}, ${sql.json(opts)}, ${pt}, ${Number(b.sort) || 0})`;
      return json({ ok: true });
    }
    if (a === "prop_delete") {
      if (!admin) throw new Fail("not_admin", 403);
      await sql`delete from tribune.po_props where id = ${Number(b.id)}`;
      return json({ ok: true });
    }
    if (a === "prop_answer") {
      if (!admin) throw new Fail("not_admin", 403);
      await sql`update tribune.po_props set answer = ${b.answer == null || b.answer === "" ? null : String(b.answer).slice(0, 60)} where id = ${Number(b.id)}`;
      return json({ ok: true });
    }

    if (a === "whatif") {
      // Regular-season box scores for the "what if" simulator: who started, every rostered player's points, pairings.
      const lastReg = firstPO - 1;
      const weeks: Record<number, any[]> = {};
      const need = new Set<string>();
      for (let w = 1; w <= lastReg; w++) {
        weeks[w] = (raw[w] ?? []).map((x: any) => {
          for (const id of x.players ?? []) need.add(id);
          return { rid: x.roster_id, mid: x.matchup_id, pts: Number(x.custom_points ?? x.points ?? 0), st: x.starters ?? [], pp: x.players_points ?? {} };
        });
      }
      const tr = (await sql`select value from tribune.cache where key = 'sleeper_trades_v2'`)[0]?.value ?? [];
      const trades = tr.filter((t: any) => Number(t.season) === season && t.week <= lastReg && new Date(t.at).toISOString().slice(0, 10) !== "2026-05-01");
      for (const t of trades) for (const id of [...Object.keys(t.adds ?? {}), ...Object.keys(t.drops ?? {})]) need.add(id);
      const pl = (await sql`select value from tribune.cache where key = 'sleeper_players'`)[0]?.value ?? {};
      const players: Record<string, any> = {};
      for (const id of need) { const p = pl[id]; players[id] = p ? { n: p.name, p: p.pos } : { n: id, p: isNaN(Number(id)) ? "DEF" : "?" }; }
      return json({ ok: true, season, teams: rids.map((r) => teams[r]), slots: league.roster_positions ?? [], playoff_teams: Number(L.playoff_teams || 5), last_reg: lastReg, weeks, trades, players });
    }
    if (a !== "state") throw new Fail("unknown_action", 404);

    // ---------- the full picture ----------
    let me: number | null = null;
    if (b.rid && b.pin) { try { me = await checkPin(season, Number(b.rid), b.pin); } catch { me = null; } }
    const [brs, gps, svs, pps, plays] = await Promise.all([
      sql`select rid, picks, tiebreak, updated_at from tribune.po_brackets where season = ${season}`,
      sql`select bracket, m, rid, pick_rid from tribune.po_game_picks where season = ${season}`,
      sql`select week, rid, pick_rid from tribune.po_survivor where season = ${season}`,
      sql`select pp.prop_id, pp.rid, pp.choice from tribune.po_prop_picks pp join tribune.po_props p on p.id = pp.prop_id where p.season = ${season}`,
      sql`select rid from tribune.po_players where season = ${season} and pin_hash is not null`]);

    const board: Record<number, { bracket: number; polls: number; props: number; pollsN: number; propsN: number }> = {};
    for (const r of rids) board[r] = { bracket: 0, polls: 0, props: 0, pollsN: 0, propsN: 0 };

    // Bracket entries.
    const finalG = games.find((g) => g.b === "w" && g.p === 1);
    const pickG = games.filter(pickable).sort((x, y) => x.r - y.r || x.m - y.m);
    const bracketOpen = now < bracketLock;
    const entries = brs.map((e) => {
      let score = 0, max = 0;
      for (const g of pickG) {
        const pk = e.picks[String(g.m)]; if (pk == null) continue;
        const pt = bracketPts(g);
        if (g.w != null) { if (g.w === pk) { score += pt; max += pt; } }
        else if ([...slotCands(g, 1, null), ...slotCands(g, 2, null)].includes(pk)) max += pt;
      }
      if (board[e.rid]) board[e.rid].bracket = score;
      const show = !bracketOpen || e.rid === me || admin;
      return { rid: e.rid, picks: show ? e.picks : null, tiebreak: show ? e.tiebreak : null, score, max, filled: Object.keys(e.picks).length, updated_at: e.updated_at };
    });
    const finalTotal = finalG && finalG.w != null ? (finalG as any).s1 + (finalG as any).s2 : null;
    entries.sort((x, y) => y.score - x.score || (finalTotal != null ? Math.abs((x.tiebreak ?? 1e9) - finalTotal) - Math.abs((y.tiebreak ?? 1e9) - finalTotal) : 0) || y.max - x.max);

    // Polls.
    const polls = games.filter((g) => g.t1 != null && g.t2 != null).map((g: any) => {
      const ps = gps.filter((x) => x.bracket === g.b && x.m === g.m);
      const mine = me ? ps.find((x) => x.rid === me)?.pick_rid ?? null : null;
      const open = now < g.lock;
      const win = scoreWinner(g);
      for (const x of ps) if (board[x.rid] && win != null) { board[x.rid].pollsN++; if (x.pick_rid === win) board[x.rid].polls++; }
      const showCounts = !open || mine != null || admin;
      return { b: g.b, m: g.m, open, mine, n: ps.length,
        counts: showCounts ? { [g.t1]: ps.filter((x) => x.pick_rid === g.t1).length, [g.t2]: ps.filter((x) => x.pick_rid === g.t2).length } : null,
        voters: !open || admin ? Object.fromEntries(ps.map((x) => [x.rid, x.pick_rid])) : null, winner: win };
    });

    // Survivor.
    const surv = rids.filter((r) => svs.some((x) => x.rid === r) || plays.some((x) => x.rid === r)).map((r) => {
      let alive = true, out: number | null = null; const picks: Record<number, any> = {};
      for (const w of survWeeks) {
        const pk = svs.find((x) => x.rid === r && x.week === w)?.pick_rid ?? null;
        const locked = now >= lockOf[w];
        let result: string | null = null;
        if (alive) {
          if (locked && pk == null) { alive = false; out = w; result = "none"; }
          else if (pk != null && weekDone(w)) { const won = P(w, pk) > P(w, oppIn(w, pk)); result = won ? "W" : "L"; if (!won) { alive = false; out = w; } }
        }
        picks[w] = { pick: locked || r === me || admin ? pk : (pk != null ? "hidden" : null), result };
      }
      return { rid: r, alive, out, picks };
    });

    // Props.
    const propsOut = props.map((p) => {
      const ps = pps.filter((x) => x.prop_id === p.id);
      const lock = lockOf[p.week] ?? fallbackKickoff(season, p.week);
      const open = now < lock, ans = propAnswer(p);
      const mine = me ? ps.find((x) => x.rid === me)?.choice ?? null : null;
      if (ans != null) for (const x of ps) if (board[x.rid]) { board[x.rid].propsN++; if (x.choice === ans) board[x.rid].props += p.points; }
      const counts: Record<string, number> = {}; for (const x of ps) counts[x.choice] = (counts[x.choice] || 0) + 1;
      return { id: p.id, week: p.week, question: p.question, kind: p.kind, line: p.line == null ? null : Number(p.line), points: p.points, options: propOptions(p), lock, open, answer: ans, manual_answer: p.answer, mine, n: ps.length,
        counts: !open || mine != null || admin ? counts : null, voters: !open || admin ? Object.fromEntries(ps.map((x) => [x.rid, x.choice])) : null };
    });

    // Title odds: a snapshot before each round that has started, simulated from what was known then.
    function teamModel(cut: number) {
      const all: number[] = []; const per: Record<number, number[]> = {};
      for (let w = 1; w <= cut; w++) for (const r of rids) { const v = pts[w]?.[r]; if (v > 0) { (per[r] ||= []).push(v); all.push(v); } }
      const lm = all.length ? all.reduce((s, x) => s + x, 0) / all.length : 120;
      const out: Record<number, { mu: number; sd: number }> = {};
      for (const r of rids) {
        const xs = per[r] ?? []; const n = xs.length; const mean = n ? xs.reduce((s, x) => s + x, 0) / n : lm;
        const sd = n > 2 ? Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)) : 25;
        out[r] = { mu: (n * mean + 2 * lm) / (n + 2), sd: Math.max(12, sd) };
      }
      return out;
    }
    function simulate(beforeRound: number, N = 20000) {
      const cut = RW[beforeRound][0] - 1, M = teamModel(cut), R = rng(season * 100 + beforeRound);
      const wgs = games.filter((g) => g.b === "w").sort((x, y) => x.r - y.r || x.m - y.m);
      const title: Record<number, number> = {}, fin: Record<number, number> = {};
      for (let i = 0; i < N; i++) {
        const W: Record<number, number> = {}, Lz: Record<number, number> = {};
        for (const g of wgs) {
          const known = g.r < beforeRound && g.w != null;
          if (known) { W[g.m] = g.w!; Lz[g.m] = g.l!; continue; }
          const side = (s: 1 | 2): number | null => { const f = (g as any)[`t${s}_from`]; if (!f) return (g as any)[`t${s}`]; return (f.w != null ? W[f.w] : Lz[f.l]) ?? null; };
          const t1 = side(1), t2 = side(2); if (t1 == null || t2 == null || !M[t1] || !M[t2]) continue;
          if (g.p === 1) { fin[t1] = (fin[t1] || 0) + 1; fin[t2] = (fin[t2] || 0) + 1; }
          let s1 = 0, s2 = 0; for (const _w of RW[g.r]) { s1 += M[t1].mu + M[t1].sd * normal(R); s2 += M[t2].mu + M[t2].sd * normal(R); }
          W[g.m] = s1 >= s2 ? t1 : t2; Lz[g.m] = s1 >= s2 ? t2 : t1;
          if (g.p === 1) title[W[g.m]] = (title[W[g.m]] || 0) + 1;
        }
      }
      const odds: Record<number, { title: number; final: number }> = {};
      for (const r of new Set([...Object.keys(title), ...Object.keys(fin)].map(Number))) odds[r] = { title: (title[r] || 0) / N, final: (fin[r] || 0) / N };
      return { cut, odds, model: M };
    }
    const snapshots: any[] = [];
    for (let r = 1; r <= rounds; r++) {
      if (r > 1 && !games.filter((g) => g.b === "w" && g.r === r - 1).every((g) => g.w != null)) break;
      const s = await cached(`odds:${season}:${r}:${games.filter((g) => g.b === "w" && g.r < r).map((g) => g.w).join(",")}`, 30 * 60e3, async () => simulate(r));
      snapshots.push({ label: r === rounds ? "Before the final" : r === 1 ? "Before Round 1" : `Before Round ${r}`, round: r, week: RW[r][0], through: s.cut, odds: s.odds });
    }
    if (finalG?.w != null) snapshots.push({ label: "Champion", round: rounds + 1, week: lastPO, through: lastPO, odds: { [finalG.w]: { title: 1, final: 1 }, [finalG.l!]: { title: 0, final: 1 } } });
    const model = snapshots.length ? (await cached(`model:${maxWeek}`, 10 * 60e3, async () => teamModel(Math.max(1, Math.min(maxWeek, nflWeek - 1))))) : {};

    const leaderboard = rids.map((r) => ({ rid: r, ...board[r], total: board[r].bracket + board[r].polls + board[r].props, joined: plays.some((x) => x.rid === r) }))
      .sort((x, y) => y.total - x.total || y.bracket - x.bracket);

    return json({
      ok: true, admin, season, now, me, nfl_week: nflWeek, teams: rids.map((r) => teams[r]), pinned: plays.map((x) => x.rid),
      rounds: Object.entries(RW).map(([r, ws]) => ({ r: Number(r), weeks: ws, lock: roundLock(Number(r)) })), locks: lockOf,
      games: games.map((g: any) => ({ b: g.b, m: g.m, r: g.r, p: g.p ?? null, t1: g.t1, t2: g.t2, t1_from: g.t1_from ?? null, t2_from: g.t2_from ?? null, s1: Math.round(g.s1 * 100) / 100, s2: Math.round(g.s2 * 100) / 100, w: g.w, l: g.l, status: g.status, lock: g.lock, weeks: g.weeks })),
      week_points: Object.fromEntries(allWeeks.filter((w) => pts[w]).map((w) => [w, pts[w]])),
      bracket: { round: bracketRound, lock: bracketLock, open: bracketOpen, entries, final_total: finalTotal, points: Object.fromEntries(pickG.map((g) => [g.m, bracketPts(g)])) },
      polls, survivor: { weeks: survWeeks, entries: surv }, props: propsOut, leaderboard,
      odds: { snapshots, model },
    });
  } catch (e) {
    const code = e instanceof Fail ? e.code : "server_error";
    if (!(e instanceof Fail)) console.error(e);
    return json({ ok: false, error: code, detail: e instanceof Fail ? undefined : String(e).slice(0, 300) }, e instanceof Fail ? e.status : 500);
  }
});
