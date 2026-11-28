// Phase 3a — the kingdoms' strategy (docs/REINOS.md §12 / §13): diplomacy, who owns each place, armies on the map,
// marches along the realm's roads, field battles and sieges resolved by numbers far from the players, conquest.
//
// game.realms (every peer; the state is replicated, decided on the host — game/mut/realms.js):
//   rel(a, b) → 'self'|'ally'|'neutral'|'war' · atWar(a, b) · relInfo(a, b) · owner(sid) · ownerAt(x, y) · alive(k)
//   armies (Map id → army: the home army 'g<sid>' of every place and the field armies 'a<n>') · fieldArmies()
//   capture(sid, k, { army, n }) (host) · report(id, { dn, dl, gd, halt, eng, gl, phase, camp, sd }) (host: 3b while an army
//   is `live` — deltas; a siege's phase, the camp it raised and its side, the town's guards it felled)
//   settle(id, { outcome: 'won' | 'lost' | 'taken' | 'lifted', x, y, rt }) (host: 3b's fight near the players is over — the
//   numbers resume at once: go home, hold the place taken, march on; rt: s of retreat its soldiers still play where they are)
//   besieged(sid) / siegeOf(sid) · holdRepair(sid) · placesOf(k) · capitalOf(k) · strength(k) · posOf(army) · etaOf(army)
//   newsText(row) · reward(pid, k, d, why) (host: reputation for helping a kingdom — 3b) · marketNews(day, roll, ev) (host:
//   eco.js) · siegeThreat(sid, prev) (host: people.js, the town defense faces the besiegers' camp) · dbg (tests)
// The hand-off to phase 3b (§12): an army (its battle / its siege) within WAR.live tiles of a player is `live` →
// game.warfare?.sync(army) every pass; nobody within WAR.liveOut → game.warfare?.dematerialize(id) → { dn, dl, gd, eng,
// siege } and the numbers go on from there. Without game.warfare everything stays numeric (live is never set).
// One clock (docs/REINOS.md §14 "Um só relógio"): a live march keeps its clock running like any other — the column of
// soldiers follows 3a's position and the march arrives, gathers, meets the enemy near the players too; liveness goes by
// engagement group (liveCheck: a battle's two sides together, a siege with its place). One identity (§14 "Os mesmos
// soldados"): a live army whose state changes (it arrives and besieges, meets an army, goes home after a fight: settle)
// keeps its force — the same soldiers take the new shape in place (warfare.js sync / morph; its roster H.ros); 3b sends
// deaths as deltas (dn), so 3a's own changes (a contingent merged, a garrison left) stand; a verdict on the ground is final.
//
// Host simulation (realmsSystem, sync 'host'): the world clock is followed in steps of WAR.step seconds (a time skip — a
// night slept, env.skip — is simulated for at most WAR.maxSkip days): marches (positions derived from the clock: the
// route and t0 / d0 / v in the army row — no op while marching), meetings of armies at war (battle rounds every 8 s),
// siege hours (engines, bombardment, the ram, assault, capture or retreat), campaign plans every WAR.planEvery game hours,
// and the daily diplomacy (tension, war, alliances, weariness, peace, recruits). Nothing per frame on the clients but the
// derived positions of the few armies in the field (every 0.25 s).
// The commanders (docs/ref/ARMY-AI-PLAN.md C.3–C.8, M5; rows with cmd 1 — campaigns of the plans / sendForce; every one
// of these rules off with WAR.cmd.on = false): an army's general thinks every game hour (armyThink, its own minute: a hash
// of its id; at once on an event — an arrival, a battle's end, a peace: H.wake) and keeps its goal (goal / gs) until it is
// done, impossible or clearly beaten: a march whose odds on the way and at the target fall below what it needs goes home
// ("recuou: inimigo forte demais"); an arrival too weak to lay the siege waits for the column of its kingdom heading there
// (camp 'wait') or goes home; a capture leaves a garrison (the stay formula) and marches on to the next place (continueFrom);
// a battle's winner thinks before going on; campaign morale (mor) wins and loses with the battles; a muster leaves only
// with the power the campaign needs (nd); a peace recalls the armies at once.
// M6 (C.6, C.8, C.9): a commander's column closing on a much stronger enemy turns home before they meet (contactPass, its
// think: an evasion — why 'odds', no new take for evadeCd hours: ec); an arrival with an enemy army where it stops fights it
// there; each kingdom's plan defends first (kingdomDefend: its threat map — the enemies coming within 24 h, weighted by how
// soon — a siege of its own relieved by an army sized to win, the garrison sallying to join it (sal); a column on a weak place
// met by a block camped across its road (mission defend, goal block, phase hold, st 'd') or a hold into the garrison; a
// threatened place keeps its men out of every raise: keepOf); an ally relieves when the owner cannot; a commander's siege
// answers a relief coming within reliefEta hours (besiegerThink: stand, storm now, or lift); two columns of a kingdom on one
// goal join in the field (fieldMerge).
// M8 (C.10, WAR.cmd.strategy): every war has a goal for each side (the rel row's ga / gb — realm.rel, realm.goal); a kingdom
// declares only with a goal in reach and the power for it (declareWar: Q ≥ declareRatio, homeRatio with a players'
// kingdom); its plan's offence (kingdomOffend) keeps a budget of campaigns across its wars, the most favourable first, the
// targets by their worth to the war (offendWar); the daily peace counts the goals, a hopeless side, a stale war
// (peaceChance), and the truce is longer after places changed hands (capturesBetween: the war's tally of places taken on the rel row).

import { WAR, capOf, powerOf, watchOf, wallKind } from './content/war.js';
import { realmsState, ownerOf, ownerAt, relKey, armyRow, siegeIndex, homeArmy } from './mut/realms.js';
import { canReach } from '../world/realm/realm.js';
import { realmNpcLevel } from './towns.js';
import { perimeterOf } from './defense.js';
import { allPlayers } from './players.js';
import { uidOf, profileOf } from './eco.js';
import { GI } from './content/eco.js';
import { DAY_LENGTH } from './calendar.js';
import { Heap } from '../world/planet/noise.js';
import { WAR as SW } from './content/soldiers.js';
import { fieldAt as fieldNear, fieldScore, siegeField as siegeNear } from './fieldsite.js';
import { solPass } from './soldier.js';
import { SIDES, siegeVerdict, stormOk, sideScore, isCmd, P as powerNow, survive, odds as oddsOf, sigma, agr as agrOf, placeValue, takeScore, morF, h01 as hc01, threatWeight, reliefBand, holdPoint, closing } from './command.js';

const DAYLEN = (game) => game.env?.dayLength || DAY_LENGTH;
const HOURLEN = (game) => DAYLEN(game) / 24;
const realmOf = (game) => game.towns?.realm || null;
const K_NAME = (game, k) => realmOf(game)?.kingdoms[k]?.name || '?';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const h01 = (...v) => { let h = 2166136261; for (const x of v) { h ^= x | 0; h = Math.imul(h, 16777619); h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15; } return (h >>> 0) / 4294967296; };

// ---------- the road graph (settlements = nodes, roads = edges) ----------
const GRAPH = new WeakMap();
function graphOf(realm) {
  let G = GRAPH.get(realm);
  if (G) return G;
  const W = 16384, adj = realm.settlements.map(() => []), len = new Float64Array(realm.roads.length);
  for (const R of realm.roads) {
    const P = R.pts;
    let L = 0;
    for (let i = 2; i < P.length; i += 2) { let dx = P[i] - P[i - 2]; if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W; L += Math.hypot(dx, P[i + 1] - P[i - 1]); }
    len[R.id] = L;
    adj[R.a].push([R.b, R.id, 1]); adj[R.b].push([R.a, R.id, 0]); // (to the other end: dir 1 = a → b)
  }
  G = { adj, len };
  GRAPH.set(realm, G);
  return G;
}
// Dijkstra from `src` (sids) over the roads (≤ maxD): dist, the previous node and the road taken to reach each node.
// pass(sid) false: a place no route goes THROUGH (reached, a dead end — an army never marches through a place of a kingdom
// at war with it: passFor; owner: "exércitos estão conseguindo passar por dentro de cidades do reino inimigo")
function dijkstra(realm, src, maxD = Infinity, pass = null) {
  const G = graphOf(realm), n = realm.settlements.length, isSrc = new Set(src);
  const dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), via = new Int32Array(n).fill(-1), vdir = new Int8Array(n);
  const open = [];
  for (const s of src) { dist[s] = 0; open.push(s); }
  const done = new Uint8Array(n);
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (dist[open[i]] < dist[open[bi]]) bi = i;
    const u = open[bi]; open[bi] = open[open.length - 1]; open.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (pass && !isSrc.has(u) && !pass(u)) continue; // (an enemy place on the way: not through it)
    for (const [v, rid, dir] of G.adj[u]) {
      const nd = dist[u] + G.len[rid];
      if (nd > maxD || nd >= dist[v]) continue;
      dist[v] = nd; prev[v] = u; via[v] = rid; vdir[v] = dir; open.push(v);
    }
  }
  return { dist, prev, via, vdir, pass };
}
// the places an army of kingdom k may march through: its own and those of kingdoms not at war with it
const passFor = (game, k) => (u) => { const o = ownerOf(game, u); return o === k || !atWar(game, k, o); };
// the route from place `from` to the source of a Dijkstra run made FROM the target (follow the previous nodes): roads
// from → … → target, each with the direction it is walked in
function routeFrom(D, from) {
  const r = [];
  for (let u = from, n = 0; D.prev[u] >= 0 && n < 60; u = D.prev[u], n++) r.push(D.via[u], D.vdir[u] ? 0 : 1); // (prev[u] → u was walked dir; u → prev[u] is the other way)
  return r;
}
// two places of one land mass with no road between them (kingdoms apart across free land): the army goes across country —
// A* over the planet's macro cells (land only; hills and mountains cost more), host only; the cells travel in the op
// (path.c) and every peer makes the same polyline from them
export function overland(game, from, to, pass = null) {
  const P = game.world.source?.planet, realm = realmOf(game);
  if (!P?.water || !realm) return null;
  const MW = 512, MH = 256, S = realm.settlements, cellOf = (s) => Math.max(0, Math.min(MH - 1, Math.floor(s.y / 32))) * MW + ((Math.floor(s.x / 32) % MW) + MW) % MW;
  const a = cellOf(S[from]), b = cellOf(S[to]), land = (i) => !P.water[i] && !P.ocean[i] && !P.lakeId[i];
  // (the cells of the places it may not march through — a kingdom at war with it: dijkstra's pass — the target aside)
  const block = new Set();
  if (pass) for (const s of S) {
    if (s.id === from || s.id === to || pass(s.id)) continue;
    const c = cellOf(s), cx = c % MW, cy = (c - cx) / MW, rr = Math.ceil(((s.ro || s.r || 20) + 6) / 32);
    for (let dy = -rr; dy <= rr; dy++) for (let dx = -rr; dx <= rr; dx++) {
      const x = cx + dx, y = cy + dy;
      if (y < 0 || y >= MH || Math.hypot((x + 0.5) * 32 - s.x, (y + 0.5) * 32 - s.y) > (s.ro || s.r || 20) + 22) continue;
      const j = y * MW + ((x % MW) + MW) % MW;
      if (j !== a && j !== b) block.add(j);
    }
  }
  if (P.comp[a] !== P.comp[b]) return null;
  const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1], DL = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
  const hd = (i) => { let dx = Math.abs((i % MW) - (b % MW)); if (dx > MW / 2) dx = MW - dx; return Math.hypot(dx, Math.floor(i / MW) - Math.floor(b / MW)); };
  const G = new Map([[a, 0]]), from_ = new Map(), H = new Heap(4096);
  H.push(hd(a), a);
  let n = 0;
  while (H.n) {
    const i = H.pop();
    if (i === b) break;
    if (++n > 40000) return null;
    const gi = G.get(i), x = i % MW, y = (i - x) / MW;
    for (let q = 0; q < 8; q++) {
      const yy = y + DY[q];
      if (yy < 0 || yy >= MH) continue;
      const j = yy * MW + (((x + DX[q]) % MW) + MW) % MW;
      if (j !== b && (!land(j) || block.has(j))) continue;
      const c = DL[q] * (1 + 3 * (P.relief?.[j] || 0) + 10 * (P.mtn?.[j] || 0) + (P.rkind?.[j] === 1 ? 1.5 : 0));
      const ng = gi + c;
      if (ng < (G.get(j) ?? Infinity)) { G.set(j, ng); from_.set(j, i); H.push(ng + hd(j), j); }
    }
  }
  if (!G.has(b)) return null;
  const cells = [];
  for (let i = from_.get(b); i != null && i !== a; i = from_.get(i)) cells.push(i);
  cells.reverse();
  return { f: from, t: to, r: [], c: cells.slice(0, 400) };
}
function geomOverland(game, path) {
  const realm = realmOf(game), W = game.world.W || 16384, A = realm.settlements[path.f], B = realm.settlements[path.t] || A;
  let P = [[A.x, A.y]];
  for (const i of path.c) {
    let x = (i % 512) * 32 + 16;
    const y = Math.floor(i / 512) * 32 + 16, px = P[P.length - 1][0];
    if (x - px > W / 2) x -= W; else if (px - x > W / 2) x += W;
    P.push([x, y]);
  }
  { let x = B.x; const px = P[P.length - 1][0]; if (x - px > W / 2) x -= W; else if (px - x > W / 2) x += W; P.push([x, B.y]); }
  for (let it = 0; it < 2; it++) { // (Chaikin: a winding track, not cell steps)
    const Q = [P[0]];
    for (let k = 0; k < P.length - 1; k++) { const [x0, y0] = P[k], [x1, y1] = P[k + 1]; Q.push([x0 * 0.75 + x1 * 0.25, y0 * 0.75 + y1 * 0.25], [x0 * 0.25 + x1 * 0.75, y0 * 0.25 + y1 * 0.75]); }
    Q.push(P[P.length - 1]);
    P = Q;
  }
  const pts = [];
  for (const [x, y] of P) pts.push(Math.round(x * 4) / 4, Math.round(y * 4) / 4);
  const m = pts.length / 2, cum = new Float64Array(m);
  for (let k = 1; k < m; k++) cum[k] = cum[k - 1] + Math.hypot(pts[k * 2] - pts[k * 2 - 2], pts[k * 2 + 1] - pts[k * 2 - 1]);
  return { pts, cum, len: cum[m - 1] || 0, end: path.t, overland: true };
}
// the geometry of a path { f, r: [roadId, dir, …] } (or { f, t, c: [cells] } across country): a continuous polyline (x may
// run past the seam), cumulative lengths
function geomOf(game, path) {
  if (path.c?.length || (path.t != null && !path.r.length)) return geomOverland(game, path);
  const realm = realmOf(game), W = game.world.W || 16384;
  const pts = [];
  let node = path.f;
  for (let i = 0; i + 1 < path.r.length; i += 2) {
    const R = realm.roads[path.r[i]];
    if (!R) break;
    const fwd = !!path.r[i + 1], P = R.pts, n = P.length / 2;
    const fx = P[(fwd ? 0 : n - 1) * 2];
    const refX = pts.length ? pts[pts.length - 2] : realm.settlements[node].x;
    const shift = Math.round((refX - fx) / W) * W;
    for (let k = 0; k < n; k++) {
      const j = fwd ? k : n - 1 - k;
      if (pts.length && k === 0) continue; // (the junction: the same settlement centre)
      pts.push(P[j * 2] + shift, P[j * 2 + 1]);
    }
    node = fwd ? R.b : R.a;
  }
  if (!pts.length) { const s = realm.settlements[path.f]; pts.push(s.x, s.y); }
  const m = pts.length / 2, cum = new Float64Array(m);
  for (let k = 1; k < m; k++) cum[k] = cum[k - 1] + Math.hypot(pts[k * 2] - pts[k * 2 - 2], pts[k * 2 + 1] - pts[k * 2 - 1]);
  return { pts, cum, len: cum[m - 1] || 0, end: node };
}
export function routeOf(game, a) {
  if (!a?.path) return null;
  const lw = Array.isArray(a.path.w) && a.path.w.length >= 2;
  const key = a.path.f + ':' + a.path.r.join(',') + (a.path.c ? '|' + a.path.t + ':' + a.path.c.join(',') : '') + (lw ? '|w' + a.path.s + ':' + a.path.w.join(',') : '');
  if (a._route?.key === key) return a._route;
  const g = lw ? leadIn(game, geomOf(game, a.path), a.path) : geomOf(game, a.path); // (a way of its own first: from a siege's camp round the walls)
  g.key = key;
  a._route = g;
  return g;
}
// a point at distance d along a route → [x (wrapped), y, heading]
const PT = [0, 0, 0];
function along(game, g, d) {
  const W = game.world.W || 16384, cum = g.cum, P = g.pts, m = cum.length;
  d = clamp(d, 0, g.len);
  let lo = 0, hi = m - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
  const seg = cum[hi] - cum[lo] || 1, t = clamp((d - cum[lo]) / seg, 0, 1);
  const x0 = P[lo * 2], y0 = P[lo * 2 + 1], x1 = P[hi * 2] ?? x0, y1 = P[hi * 2 + 1] ?? y0;
  PT[0] = (((x0 + (x1 - x0) * t) % W) + W) % W; PT[1] = y0 + (y1 - y0) * t; PT[2] = Math.atan2(y1 - y0, x1 - x0);
  return PT;
}
// the distance along a route nearest to (x, y) (3b hands an army back where its soldiers stood)
function project(game, g, x, y) {
  const w = game.world, P = g.pts;
  let best = 0, bd = Infinity;
  for (let k = 0; k + 1 < g.cum.length; k++) {
    const ax = P[k * 2], ay = P[k * 2 + 1], bx = P[k * 2 + 2], by = P[k * 2 + 3];
    const px = ax + w.dx(x, ax), dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    const t = clamp(((px - ax) * dx + (y - ay) * dy) / L2, 0, 1), qx = ax + dx * t, qy = ay + dy * t, d = Math.hypot(px - qx, y - qy);
    if (d < bd) { bd = d; best = g.cum[k] + t * Math.sqrt(L2); }
  }
  return best;
}
// where a marching army is at time t (the same on every peer: route + clock)
export function distAt(a, t) { return a.d0 + a.v * Math.max(0, t - a.t0); }
function placeArmy(game, a, t) {
  if (a.state === 'camp' && a.phase === 'hold') { // (a block's camp walking out: x, y where it stands now — the row's x, y, where it walks to, kept in _cx, _cy)
    const c = campAt(game, a, t);
    if (c) { if (a._cx == null) { a._cx = a.x; a._cy = a.y; } a.x = c[0]; a.y = c[1]; } else if (a._cx != null) { a.x = a._cx; a.y = a._cy; a._cx = a._cy = null; }
    return a;
  }
  if (a.state !== 'march' && a.state !== 'retreat') return a;
  const g = routeOf(game, a);
  if (!g) return a;
  const p = along(game, g, distAt(a, t));
  a.x = p[0]; a.y = p[1]; a._dir = p[2];
  return a;
}

// a block's camp walking out to its place (docs/ref/ARMY-AI-PLAN.md C.9 b — the "camp walk"): from (bx, by), the place's
// centre, to its row's (x, y) at v from t0 — derived from the clock on every peer, like a march (no field of its own);
// null: not walking (there already, or no camp walk)
export function campAt(game, a, t) {
  if (a.state !== 'camp' || a.phase !== 'hold' || !(a.v > 0) || !(a.bx || a.by)) return null;
  const X = a._cx != null ? a._cx : a.x, Y = a._cy != null ? a._cy : a.y; // (placeArmy moved x, y to the walk: its end kept)
  const w = game.world, dx = w.dx(X, a.bx), dy = Y - a.by, L = Math.hypot(dx, dy), d = a.v * Math.max(0, t - a.t0);
  if (L < 0.01 || d >= L) return null;
  const k = d / L, x = a.bx + dx * k;
  return [w.wrapPos ? w.wrapPos(x) : x, a.by + dy * k];
}

// ---------- queries ----------
const fallen = (game, k) => !!game.realms?.fallen?.has(k);
export function relOf(game, a, b) {
  if (a === b) return 'self';
  const r = game.realms?.rels?.get(relKey(a, b));
  return r ? (r.r === 'truce' ? 'neutral' : r.r) : 'neutral';
}
export const atWar = (game, a, b) => a !== b && game.realms?.rels?.get(relKey(a, b))?.r === 'war';
// (a peace signed: the truce that follows it — an army whose target is no longer at war tells "paz assinada" only then; a
//  place taken by another kingdom is "objetivo cumprido")
const truceWith = (game, a, b) => a !== b && game.realms?.rels?.get(relKey(a, b))?.r === 'truce';
export function placesOf(game, k) { const realm = realmOf(game); return realm ? realm.settlements.filter((s) => ownerOf(game, s.id) === k) : []; }
export function capitalOf(game, k) {
  const realm = realmOf(game), K = realm?.kingdoms[k];
  if (!K) return null;
  if (ownerOf(game, K.capital) === k) return realm.settlements[K.capital];
  return placesOf(game, k).find((s) => s.kind === 'city') || null;
}
const homeOf = (game, sid) => game.realms?.armies?.get('g' + sid) || null;
export function strength(game, k) { let p = 0; for (const a of game.realms?.armies?.values() || []) if (a.k === k) p += powerOf(a.n, a.lv); return p; }
const warsOf = (game, k) => { let n = 0; for (const [key, r] of game.realms.rels) if (r.r === 'war') { const [x, y] = key.split('.').map(Number); if (x === k || y === k) n++; } return n; };
const alliesOf = (game, k) => { const out = []; for (const [key, r] of game.realms.rels) if (r.r === 'ally') { const [x, y] = key.split('.').map(Number); if (x === k) out.push(y); else if (y === k) out.push(x); } return out; };
const enemiesOf = (game, k) => { const out = []; for (const [key, r] of game.realms.rels) if (r.r === 'war') { const [x, y] = key.split('.').map(Number); if (x === k) out.push(y); else if (y === k) out.push(x); } return out; };
export const inGrace = (game, k, day = game.env?.dayIndex | 0) => { const R = game.realms; return R.day0 >= 0 && day < R.day0 + WAR.quietDays; }; // (the world's calm first day, the same for every kingdom: k kept for the callers)
export function defenseOf(game, sid) {
  const s = realmOf(game).settlements[sid], g = homeOf(game, sid), sg = siegeIndex(game).get(sid);
  const n = (g?.n || 0) + Math.max(0, watchOf(s) - (sg?.dw || 0));
  return { n, pow: powerOf(n, g?.lv || 1) * WAR.siege.wallK[wallKind(s)] };
}
// the side a besieged place is attacked from (people.js: the town defense faces the camp)
function siegeThreat(game, sid, prev = null) {
  const a = siegeIndex(game).get(sid), s = realmOf(game)?.settlements[sid];
  if (!a || !s) return null;
  const dx = game.world.dx(a.x, s.x), dy = a.y - s.y, an = Math.atan2(dy, dx);
  let sector = ((Math.round(an / (Math.PI / 4)) % 8) + 8) % 8;
  if (prev && prev.sector != null) sector = prev.sector === sector ? prev.sector : sector;
  const sa = sector * (Math.PI / 4);
  return { fx: Math.cos(sa), fy: Math.sin(sa), sector, n: a.n, army: a.id };
}
export const holdRepair = (game, sid) => {
  const R = game.realms;
  if (!R?.armies) return false;
  if (siegeIndex(game).has(sid)) return true;
  const t = R.scar.get(sid);
  return t != null && game.worldTime - t < WAR.siege.repairHold * DAYLEN(game);
};

// ---------- news: the text of a news row [n, day, hour×10, type, a, b, sid, x] ----------
export function newsText(game, row) {
  const realm = realmOf(game);
  if (!realm) return '';
  const [, , , type, a, b, sid, x] = row, A = K_NAME(game, a), B = K_NAME(game, b), S = realm.settlements[sid];
  const sn = S ? S.name : '';
  switch (type) {
    case 'war': return `O Reino de ${A} declarou guerra ao Reino de ${B}${sn ? ` (quer tomar ${sn})` : ''}`; // (M8: the declarer's war goal)
    case 'peace': return `O Reino de ${A} e o Reino de ${B} assinaram a paz${x ? ` (trégua até o dia ${x})` : ''}`;
    case 'ally': return `O Reino de ${A} e o Reino de ${B} fizeram uma aliança`;
    case 'break': return `Acabou a aliança entre o Reino de ${A} e o Reino de ${B}`;
    case 'truce': return `Terminou a trégua entre o Reino de ${A} e o Reino de ${B}`;
    case 'march': return `Um exército do Reino de ${A} (${x} soldados) marcha sobre ${sn}, do Reino de ${B}`;
    case 'relief': return `O Reino de ${A} manda ${x} soldados socorrer ${sn}`;
    case 'defend': return `O Reino de ${A} marcha em defesa de ${sn} (${x} soldados)`;
    case 'siege': return `${sn} está sob cerco do Reino de ${A} (${x} soldados)`;
    case 'battle': return `Batalha entre os exércitos do Reino de ${A} e do Reino de ${B}${sn ? ` perto de ${sn}` : ''}`;
    case 'won': return `O exército do Reino de ${A} venceu o do Reino de ${B}${sn ? ` perto de ${sn}` : ''}`;
    case 'lift': return `O cerco de ${sn} terminou: o exército do Reino de ${A} recuou`;
    case 'capture': return `${sn} foi tomada pelo Reino de ${A}`;
    case 'retake': return `${sn} foi retomada pelo Reino de ${A}`;
    case 'fall': return `O Reino de ${A} caiu: suas terras passam ao Reino de ${B}`;
  }
  return '';
}
export const newsKinds = (row) => [row[4], row[5]]; // (the kingdoms a news row is about)

// ---------- install (every peer) ----------
export function installRealms(game) {
  const R = realmsState(game);
  const H = { acc: new Map(), lost: new Map(), placeLost: new Map(), planAt: new Map(), t: null, per: new Map(), held: new Map(), ros: new Map(), halt: new Map(), wake: new Map(), thinkQ: [], why: new Map(), stats: { ticks: 0, sum: 0, max: 0, steps: 0, maxSkip: 0, dayMs: 0, settled: 0, think: 0, thinkMs: 0, thinkMax: 0 } }; // (host-only bookkeeping; held: army id → the garrison it left in a place taken near the players; ros: the armies' rosters — game/warfare.js rosterOf; halt: id → { t0, cd } of a live column's halt; wake / thinkQ / why: the commanders' — armyThink)
  Object.assign(R, {
    H,
    rel: (a, b) => relOf(game, a, b), // (§12: 'self' | 'ally' | 'neutral' | 'war')
    relOf: (a, b) => relOf(game, a, b),
    atWar: (a, b) => atWar(game, a, b),
    relInfo: (a, b) => { const r = R.rels.get(relKey(a, b)); return { rel: relOf(game, a, b), r: r?.r || 'neutral', since: r?.since ?? -1, until: r?.until || 0, by: r?.by ?? -1, wa: a < b ? r?.wa | 0 : r?.wb | 0, wb: a < b ? r?.wb | 0 : r?.wa | 0, tension: R.tens.get(relKey(a, b)) ?? null, past: R.past.get(relKey(a, b)) || 0, reach: canReach(realmOf(game), a, b), ga: (a < b ? r?.ga : r?.gb) ?? -1, gb: (a < b ? r?.gb : r?.ga) ?? -1 }; }, // (M8: ga = the place a wants of b, gb = the one b wants of a — the war's goals)
    owner: (sid) => ownerOf(game, sid),
    ownerAt: (x, y) => ownerAt(game, x, y),
    alive: (k) => !!realmOf(game)?.kingdoms[k] && !fallen(game, k),
    fieldArmies: () => [...R.armies.values()].filter((a) => a.state !== 'home'),
    placesOf: (k) => placesOf(game, k),
    capitalOf: (k) => capitalOf(game, k),
    strength: (k) => strength(game, k),
    besieged: (sid) => siegeIndex(game).has(sid),
    siegeOf: (sid) => siegeIndex(game).get(sid) || null,
    holdRepair: (sid) => holdRepair(game, sid),
    siegeThreat: (sid, prev) => siegeThreat(game, sid, prev),
    defense: (sid) => defenseOf(game, sid),
    inGrace: (k) => inGrace(game, k),
    posOf: (a) => placeArmy(game, a, game.worldTime),
    distOf: (a) => distAt(a, game.worldTime), // (how far along its route a march is now: its clock)
    stopOf: (a) => { const g = routeOf(game, a); return g ? stopAt(game, a, g) : 0; }, // (where along its route it stops: outside its target)
    escorted: (a) => keepsMarching(game, a), // (the escort label: an enlisted follower marches with it — game/army.js)
    routeOf: (a) => routeOf(game, a),
    etaOf: (a) => etaOf(game, a),
    newsText: (row) => newsText(game, row),
    newsFor: (k, n = 8) => R.news.filter((r) => r[4] === k || r[5] === k || (r[6] >= 0 && ownerOf(game, r[6]) === k)).slice(-n).reverse(),
    capture: (sid, k, o = null) => { if (!game.net.auth) return false; const a = o?.army ? R.armies.get(o.army) : null; return hostCapture(game, sid, k, a, game.worldTime, a ? { live: true, n: o.n } : null); },
    report: (id, r) => hostReport(game, id, r),
    fieldAt: (mx, my, ux, uy) => fieldAt(game, mx, my, ux, uy), // (host: open ground for a battle near (mx, my) — game/warfare.js pairBattle; tests)
    fieldScore: (cx, cy, ux, uy) => fieldScore(game, cx, cy, ux, uy, GAP),
    settle: (id, r) => hostSettle(game, id, r),
    reward: (pid, k, d, why = '') => {
      if (!game.net.auth || !(k >= 0) || !d) return false;
      const u = uidOf(game, pid);
      if (!u) return false;
      game.net.emit('eco.rep', { u, k, d: Math.round(d), by: pid, toast: why ? `${d > 0 ? '+' : ''}${Math.round(d)} de reputação no Reino de ${K_NAME(game, k)}: ${why}` : undefined, toastKind: d > 0 ? 'good' : 'warn' });
      return true;
    },
    marketNews: (day, roll, ev) => marketNews(game, day, roll, ev),
    dbg: makeDebug(game),
  });
  return R;
}
// the time left of a march (s of game time) and its distance
function etaOf(game, a) {
  if (a.state !== 'march' && a.state !== 'retreat') return null;
  const g = routeOf(game, a);
  if (!g || !(a.v > 0)) return null;
  const stop = stopAt(game, a, g), d = distAt(a, game.worldTime);
  return { left: Math.max(0, stop - d), s: Math.max(0, stop - d) / a.v };
}
function stopAt(game, a, g) {
  if (a.mission === 'return' || a.mission === 'join' || a.mission === 'defend' || a.target < 0) return g.len; // (a defence goes to its place's middle: a block walks out from there)
  const T = realmOf(game).settlements[a.target];
  return Math.max(0, g.len - (T.r + WAR.stopOut));
}

// ---------- host: ops helpers ----------
const emitArmy = (game, a, extra = {}) => game.net.emit('realm.army', { a: armyRow(a), ...extra });
const copy = (a) => ({ ...armyRow(a) });
function lost(game, k, n) { const H = game.realms.H; H.lost.set(k, (H.lost.get(k) || 0) + Math.max(0, n)); }

// the way from place `from` to place T: by the roads (D: a Dijkstra run from T), else across country (same land mass)
function pathTo(game, D, from, T) {
  if (D && D.dist[from] < Infinity) { const r = routeFrom(D, from); return r.length ? { f: from, r } : null; }
  return overland(game, from, T, D?.pass || null);
}
// a new army leaves `from` toward `target` (host); muster: it waits there for the other contingents first (no path yet)
function launch(game, k, from, target, n, mission, D, news = null, t = game.worldTime, { grp = '', muster = false, fields = null } = {}) {
  const R = game.realms, g = homeOf(game, from), realm = realmOf(game);
  if (!g || n < 1) return null;
  const path = muster ? null : pathTo(game, D, from, target);
  if (!path && !muster) return null;
  const id = 'a' + (R.nid + 1);
  const T0 = Math.round(t * 100) / 100;
  const a = { ...homeArmy(game, from, n), id, k, n, n0: n, lv: g.lv, state: muster ? 'camp' : 'march', phase: muster ? 'muster' : '', target, mission, path, t0: T0, d0: 0, v: muster ? 0 : WAR.march, since: T0, grp: grp || id, ...(fields || {}) }; // (fields: the commander's — cmd, goal, gs, gt, mor, nd)
  const s = realm.settlements[from];
  a.x = s.x; a.y = s.y;
  emitArmy(game, a, { gar: [[from, g.n - n]], news: news || undefined });
  return R.armies.get(id);
}
// an army mustering at a place sets out for its target (the contingents came, or it waited long enough)
function depart(game, a, t, fields = {}) {
  const realm = realmOf(game), T = a.target, own = T >= 0 ? ownerOf(game, T) : -1;
  const goes = a.mission === 'relief' ? (own === a.k || (isCmd(a) && relOf(game, a.k, own) === 'ally')) && siegeIndex(game).has(T) : T >= 0 && atWar(game, a.k, own); // (M6: a commander's relief of an ally's place too)
  const path = goes ? pathTo(game, dijkstra(realm, [T], WAR.maxRoute * 1.5, passFor(game, a.k)), a.home, T) : null;
  if (!path) { mergeHome(game, a); return; } // (the war is over, the siege lifted, no way there: back to the garrison)
  const b = copy(a), T0 = Math.round(t * 100) / 100;
  Object.assign(b, { state: 'march', phase: '', path, t0: T0, d0: 0, v: WAR.march, since: T0, n0: a.n, ...fields });
  emitArmy(game, b, { news: a.mission === 'relief' ? ['relief', a.k, siegeIndex(game).get(T)?.k ?? -1, T, a.n] : ['march', a.k, own, T, a.n] });
}
// an army turns back home along the road it came by (from where it stands now)
// o.wait: s its clock stands where it starts first (a siege lifted on the ground: its soldiers play the retreat at the camp)
function goHome(game, a, t, extra = {}, o = {}) {
  const g = routeOf(game, a);
  if (!g || !a.path) { mergeHome(game, a, extra); return; }
  // (a siege camped on a side of the walls away from its road — sd: it goes back to where it stopped on the road, d0)
  const side = a.state !== 'march' && a.state !== 'retreat' && a.sd >= 0 && a.d0 > 0 && a.target >= 0;
  const hold = a.mission === 'defend' && a.state === 'camp' && (a.phase === 'hold' || a.phase === 'camp/hold'); // (M6: a block's camp out before its place)
  const d = a.state === 'march' || a.state === 'retreat' ? Math.min(distAt(a, t), g.len) : side ? Math.min(a.d0, g.len) : hold ? g.len : project(game, g, a.x, a.y);
  const rr = [];
  for (let i = a.path.r.length - 2; i >= 0; i -= 2) rr.push(a.path.r[i], a.path.r[i + 1] ? 0 : 1);
  const back = a.path.c ? { f: a.path.t, r: [], t: a.path.f, c: a.path.c.slice().reverse() } : { f: g.end, r: rr }; // (the way it came, backwards)
  let d0 = Math.round((g.len - d) * 100) / 100;
  // (its camp away from that stop: the way home starts at the camp, round the walls to the road — never a jump on the map)
  const lead = side ? leadWay(game, a, g, d) : hold ? [r2(a.x), r2(a.y)] : null; // (a block's camp: straight back to its place's middle first)
  if (lead) { back.w = lead; back.s = d0; d0 = 0; }
  const b = copy(a), T0 = Math.round((t + Math.max(0, Math.min(60, +o.wait || 0))) * 100) / 100;
  Object.assign(b, { state: 'retreat', mission: 'return', target: -1, path: back, t0: T0, d0, v: WAR.march, foe: '', phase: '', since: Math.round(t * 100) / 100, sd: -1 }); // (live as it was: liveCheck decides — a live army turns home with its soldiers)
  if (b.cmd) { Object.assign(b, { goal: 'return', gs: -1, ga: o.ga || '', gt: Math.round(t * 100) / 100, why: o.why || b.why || '', sal: 0 }); if (o.ec) b.ec = o.ec; if (o.why) setWhy(game, b.id, o.why); } // (the commander: home — and why; an evasion: from whom, and its cooldown)
  emitArmy(game, b, extra);
}
// the way from a siege's camp (a.x, a.y) back to where its road stopped (distance d along route g): on the arc round the
// walls at the camp's distance from the place's middle (the side of the walls it came round), in steps of ≤ 20° — the
// points [x, y, …] up to that stop (null: the camp is at the stop already)
function leadWay(game, a, g, d) {
  const s = realmOf(game).settlements[a.target], w = game.world;
  if (!s) return null;
  const p = along(game, g, d), jx = s.x + w.dx(p[0], s.x), jy = p[1], cx = s.x + w.dx(a.x, s.x), cy = a.y;
  if (Math.hypot(jx - cx, jy - cy) < 3) return null;
  const R = Math.max(Math.hypot(cx - s.x, cy - s.y), Math.hypot(jx - s.x, jy - s.y)), a0 = Math.atan2(cy - s.y, cx - s.x);
  let da = Math.atan2(jy - s.y, jx - s.x) - a0;
  da = Math.atan2(Math.sin(da), Math.cos(da));
  const k = Math.ceil(Math.abs(da) / (Math.PI / 9)), out = [Math.round(cx * 100) / 100, Math.round(cy * 100) / 100];
  for (let i = 1; i < k; i++) { const q = a0 + (da * i) / k; out.push(Math.round((s.x + Math.cos(q) * R) * 100) / 100, Math.round((s.y + Math.sin(q) * R) * 100) / 100); }
  return out;
}
// a route led in by a way of its own (path.w: points [x, y, …]; path.s: where on the route they join it): those points, then
// the route from s on
function leadIn(game, g, path) {
  const W = game.world.W || 16384, P = g.pts, cum = g.cum, s = clamp(+path.s || 0, 0, g.len), m = cum.length;
  let k = 0;
  while (k + 2 < m && cum[k + 1] <= s) k++;
  const seg = cum[k + 1] - cum[k] || 1, u = clamp((s - cum[k]) / seg, 0, 1);
  const jx = P[k * 2] + ((P[k * 2 + 2] ?? P[k * 2]) - P[k * 2]) * u, jy = P[k * 2 + 1] + ((P[k * 2 + 3] ?? P[k * 2 + 1]) - P[k * 2 + 1]) * u;
  const pts = [];
  for (let i = 0; i + 1 < path.w.length; i += 2) { const x = path.w[i]; pts.push(x + Math.round((jx - x) / W) * W, path.w[i + 1]); }
  pts.push(jx, jy);
  for (let j = k + 1; j < m; j++) if (cum[j] > s) pts.push(P[j * 2], P[j * 2 + 1]);
  const n = pts.length / 2, c2 = new Float64Array(n);
  for (let j = 1; j < n; j++) c2[j] = c2[j - 1] + Math.hypot(pts[j * 2] - pts[j * 2 - 2], pts[j * 2 + 1] - pts[j * 2 - 1]);
  return { ...g, pts, cum: c2, len: c2[n - 1] || 0 };
}
// an army back home: its soldiers join the home army (a lost home: the kingdom's nearest place)
function mergeHome(game, a, extra = {}, why = '') {
  const realm = realmOf(game);
  if (why) setWhy(game, a.id, why);
  let home = a.home;
  if (ownerOf(game, home) !== a.k) {
    const s0 = realm.settlements[home], own = placesOf(game, a.k);
    home = own.length ? own.sort((p, q) => Math.hypot(game.world.dx(p.x, s0.x), p.y - s0.y) - Math.hypot(game.world.dx(q.x, s0.x), q.y - s0.y))[0].id : -1;
  }
  const g = home >= 0 ? homeOf(game, home) : null;
  const gar = g ? [[home, Math.max(g.n, Math.min(capOf(realm.settlements[home]), g.n + a.n))]] : undefined;
  game.realms.H.acc.delete(a.id);
  game.net.emit('realm.army', { del: a.id, gar, ...extra });
}

// ---------- host: the commanders (docs/ref/ARMY-AI-PLAN.md C.2–C.8, M5) ----------
// (host-only, never replicated: H.wake id → why (an event's think, at the next step), H.thinkQ (thinks past thinkCap),
//  H.why id → the last reason of an army — also of one gone: dbg.why)
const r2 = (v) => Math.round(v * 100) / 100;
const seedOf = (game) => realmOf(game)?.seed | 0;
const boldOf = (game, k) => agrOf(seedOf(game), k); // (a kingdom's boldness: offence thresholds ÷ it)
const morC = (m) => clamp(Math.round(Number.isFinite(m) ? m : 70), 0, 100);
function setWhy(game, id, why) {
  const H = game.realms.H, M = H.why || (H.why = new Map());
  M.delete(id); M.set(id, why);
  if (M.size > 400) M.delete(M.keys().next().value);
}
function wake(game, id, why = 'ev') { const H = game.realms.H; (H.wake || (H.wake = new Map())).set(id, why); }
const crowD = (game, x0, y0, x1, y1) => Math.hypot(game.world.dx(x0, x1), y0 - y1);
const posNow = (game, a, t) => { if (a.state === 'march' || a.state === 'retreat') return placeArmy(game, a, t); const c = campAt(game, a, t); return c ? { x: c[0], y: c[1] } : a; };
// terrain T: a siege camp dug in (past campHours), an army within 60 tiles of a walled place of its own
function terrainOf(game, a) {
  const C = WAR.cmd;
  if (a.state === 'siege' && a.hrs >= WAR.siege.campHours) return C.campK;
  if (a.phase === 'hold' || a.phase === 'camp/hold') return C.holdK; // (M6: a block's camp across the road)
  const S = realmOf(game).settlements;
  for (const s of S) if (s.walls && ownerOf(game, s.id) === a.k && crowD(game, s.x, s.y, a.x, a.y) <= (s.r || 20) + 60) return C.holdK;
  return 1;
}
// support of kingdom k at (x, y) against kingdom foe: the power of its field armies (and of its allies at war with foe) within
// supH game hours of there — not fighting, not going home; `skip`: the two armies counted on their own
function supportOf(game, k, foe, x, y, skip, t) {
  const C = WAR.cmd, lim = C.supH * HOURLEN(game) * WAR.march / 1.2;
  let s = 0;
  for (const q of game.realms.armies.values()) {
    if (q.state === 'home' || q.state === 'battle' || q.state === 'retreat' || skip.has(q.id) || q.mission === 'return') continue;
    if (q.k !== k && !(relOf(game, k, q.k) === 'ally' && atWar(game, q.k, foe))) continue;
    const p = posNow(game, q, t);
    if (crowD(game, p.x, p.y, x, y) <= lim) s += powerNow(q);
  }
  return s;
}
// field odds of row A against row B at (x, y) (their midpoint by default): ρ and its parts (dbg.odds)
function fieldOdds(game, A, B, t = game.worldTime, at = null) {
  const pa = posNow(game, A, t), pb = posNow(game, B, t), ax = pa.x, ay = pa.y, bx = pb.x, by = pb.y;
  const mx = at ? at[0] : bx + game.world.dx(ax, bx) / 2, my = at ? at[1] : (ay + by) / 2, skip = new Set([A.id, B.id]);
  const c = { PA: powerNow(A), PB: powerNow(B), supA: supportOf(game, A.k, B.k, mx, my, skip, t), supB: supportOf(game, B.k, A.k, mx, my, skip, t), TA: terrainOf(game, A), TB: terrainOf(game, B) };
  return { rho: oddsOf(c), ...c };
}
const sigmaOf = (game, a, sid) => sigma(powerNow(a), defenseOf(game, sid).pow);
// an army's game hours to place T (a march toward it: what its clock has left; else as the crow flies × 1.2)
function etaHours(game, q, T, t) {
  const hr = HOURLEN(game), s = realmOf(game).settlements[T];
  if (q.state === 'march' && q.target === T) { const e = etaOf(game, q); if (e) return e.s / hr; }
  if ((q.state === 'camp' || q.state === 'siege') && q.target === T && q.phase !== 'muster') return 0;
  const p = posNow(game, q, t);
  return crowD(game, p.x, p.y, s.x, s.y) * 1.2 / WAR.march / hr;
}
// an army of a's kingdom coming for place T within waitMax hours (its goal take / wait on T, or a muster for T): the friend
// to wait for (C.4 rule 6, C.5 rule 4)
function friendFor(game, a, T, t) {
  const C = WAR.cmd;
  let best = null, be = Infinity;
  for (const q of game.realms.armies.values()) {
    if (q.k !== a.k || q.id === a.id || q.state === 'home' || q.state === 'retreat' || q.mission === 'return' || q.mission === 'join') continue;
    const mine = (q.gs === T && (q.goal === 'take' || q.goal === 'wait')) || (q.state === 'camp' && q.phase === 'muster' && q.target === T) || (q.mission === 'attack' && q.target === T && !q.cmd);
    if (!mine) continue;
    const e = etaHours(game, q, T, t);
    if (e <= C.waitMax && e < be) { be = e; best = q; }
  }
  return best;
}
// what a place is worth to kingdom k (C.2: its kind, a capital, k's own place of old)
function valueFor(game, k, q) {
  const realm = realmOf(game);
  return placeValue({ kind: q.kind, capital: realm.kingdoms[q.k]?.capital === q.id, own: q.k === k });
}
// the last place a march passed on its route (where a battle's winner, standing on the road, turns from), else its start
function lastNode(game, a, t) {
  const realm = realmOf(game);
  if (!a.path) return a.home;
  if (!a.path.r.length) return a.path.c ? (distAt(a, t) > (routeOf(game, a)?.len || 0) / 2 ? a.path.t : a.path.f) : a.path.f;
  const G = graphOf(realm), g = routeOf(game, a), g0 = a.path.w ? geomOf(game, a.path) : g;
  const d = Math.max(0, distAt(a, t) + (g0.len - g.len)); // (a way of its own first: the route's distance past it)
  let node = a.path.f, cum = 0;
  for (let i = 0; i + 1 < a.path.r.length; i += 2) {
    const Rd = realm.roads[a.path.r[i]];
    if (!Rd) break;
    cum += G.len[a.path.r[i]];
    if (cum > d + 1) break;
    node = a.path.r[i + 1] ? Rd.b : Rd.a;
  }
  return node;
}
// a march on from node `node` (where the army stands, or the place it passed last) to place T2: the route from the node, led
// in by a way of its own from where the army is now (path.w) when that is off the new route — never a jump on the map
function marchTo(game, a, node, T2, t, fields = {}, extra = {}) {
  const realm = realmOf(game), D = dijkstra(realm, [T2], WAR.maxRoute * 1.5, passFor(game, a.k));
  const path = pathTo(game, D, node, T2);
  if (!path) return false;
  const p = posNow(game, a, t), x = p.x, y = p.y, g2 = geomOf(game, path);
  let d0 = 0;
  const sp = project(game, g2, x, y), q = along(game, g2, sp);
  if (crowD(game, q[0], q[1], x, y) > 2) { path.w = [r2(x), r2(y)]; path.s = r2(sp); } else d0 = r2(sp);
  const b = copy(a), T0 = r2(t);
  Object.assign(b, { state: 'march', phase: '', mission: 'attack', target: T2, path, t0: T0, d0, v: WAR.march, since: T0, sd: -1, foe: '', bn: 0, bx: 0, by: 0, hrs: 0, dw: 0, bp: 0, nk: 0, ...fields });
  if (fields.why) setWhy(game, b.id, fields.why);
  emitArmy(game, b, extra);
  return true;
}
// on to the next target from node `node` (C.7 / C.5 rule 5): the node must be ours, neutral or allied, or the place just
// taken (o.taken); from there, by road within WAR.muster, the enemy place of the best utility it is strong enough for
// (P / cont ≥ its defence / boldness; not besieged), against going home (utility 0, + 1 when morale is low). True when it went
function continueFrom(game, a, node, t, o = {}) {
  const C = WAR.cmd, realm = realmOf(game);
  if (!isCmd(a) || a.n < WAR.minArmy || node < 0 || !realm.settlements[node]) return false;
  const own = ownerOf(game, node);
  if (!(own === a.k || !atWar(game, a.k, own) || node === o.taken)) return false;
  const foes = enemiesOf(game, a.k);
  if (!foes.length) return false;
  const D = dijkstra(realm, [node], WAR.muster, passFor(game, a.k)), bold = boldOf(game, a.k), pw = powerNow(a), seed = seedOf(game);
  let best = null, bu = a.mor < C.mor.cont ? 1 : 0, bh = Infinity, rel = null;
  // (M6: relieve a besieged place of ours or an ally's, the army strong enough for it: U = 2 × its value + 1)
  if (C.reliefK) for (const S of [...siegeIndex(game).values()]) {
    const q = realm.settlements[S.target], ow = q ? ownerOf(game, q.id) : -1;
    if (!q || !(ow === a.k || relOf(game, a.k, ow) === 'ally') || !atWar(game, a.k, S.k) || !(D.dist[q.id] <= WAR.muster) || pw < needRelief(game, q.id, S, t)) continue;
    const U = 2 * valueFor(game, a.k, q) + 1;
    if (U > bu + 1e-9) { best = q; bu = U; rel = S; }
  }
  for (const q of realm.settlements) {
    if (t < (a.ec || 0)) break; // (M6: an evasion's cooldown — no new take)
    if (q.id === node || !foes.includes(ownerOf(game, q.id)) || siegeIndex(game).has(q.id)) continue;
    const road = D.dist[q.id];
    if (!(road <= WAR.muster)) continue;
    if (pw / C.cont < defenseOf(game, q.id).pow / bold) continue;
    const U = takeScore(valueFor(game, a.k, q), road), h = hc01(seed, a.k, q.id);
    if (U > bu + 1e-9 || (best && !rel && Math.abs(U - bu) <= 1e-9 && h < bh)) { best = q; bu = U; bh = h; rel = null; }
  }
  if (!best) return false;
  if (rel) return marchTo(game, a, node, best.id, t, { mission: 'relief', goal: 'relieve', gs: best.id, ga: '', gt: r2(t), why: 'cont', mor: a.mor, n0: a.n }, { ...(o.extra || {}), news: ['relief', a.k, rel.k, best.id, a.n] });
  return marchTo(game, a, node, best.id, t, { goal: 'take', gs: best.id, ga: '', gt: r2(t), why: 'cont', mor: a.mor, n0: a.n }, { ...(o.extra || {}), news: ['march', a.k, ownerOf(game, best.id), best.id, a.n] });
}
// the siege laid (an arrival, a wait camp that has its numbers now): the side of the walls (chooseSide: the breach already
// made, the broken gate, a gate for the ram, near the road's end) — its camp there; the side the road comes in on: where it
// stopped
function laySiege(game, a, t, here) {
  const T = a.target, g = routeOf(game, a), own = ownerOf(game, T);
  const cs = chooseSide(game, T, here), at = cs ? cs.at : here;
  const b = copy(a);
  Object.assign(b, { state: 'siege', phase: 'camp', hrs: 0, dw: 0, dn: defenseOf(game, T).n, x: Math.round(at[0] * 100) / 100, y: Math.round(at[1] * 100) / 100, since: Math.round(t * 100) / 100, v: 0, d0: Math.round((g ? stopAt(game, a, g) : a.d0) * 100) / 100, t0: Math.round(t * 100) / 100, bp: 0, sd: cs ? cs.sd : -1 });
  if (b.cmd) Object.assign(b, { goal: 'take', gs: T, ga: '' });
  emitArmy(game, b, { news: ['siege', a.k, own, T, b.n], scar: T, wt: Math.round(t) });
}
// what a march may expect to have when it gets there (C.5 rule 4): its power × what it keeps of each fight on the way — the
// enemy field armies (not going home) whose way passes within 30 tiles of its own before it gets there (their ETA to that
// point ≤ its own), each at the odds of that meeting
function expectOf(game, a, t) {
  const g = routeOf(game, a), R = game.realms;
  if (!g || !(a.v > 0)) return powerNow(a);
  const d = distAt(a, t), stop = stopAt(game, a, g), mine = [];
  for (let x = d, n = 0; x <= stop + 0.01 && n < 90; x += 20, n++) { const p = along(game, g, Math.min(x, stop)); mine.push([p[0], p[1], (Math.min(x, stop) - d) / a.v]); }
  let k = 1;
  for (const E of R.armies.values()) {
    if (E.state === 'home' || E.state === 'retreat' || E.mission === 'return' || !atWar(game, a.k, E.k)) continue;
    let hit = null;
    if (E.state === 'march') {
      const ge = routeOf(game, E);
      if (!ge || !(E.v > 0)) continue;
      const de = distAt(E, t), se = stopAt(game, E, ge);
      for (let x = de, n = 0; x <= se + 0.01 && n < 90 && !hit; x += 20, n++) {
        const p = along(game, ge, Math.min(x, se)), px = p[0], py = p[1], te = (Math.min(x, se) - de) / E.v;
        for (const m of mine) if (te <= m[2] && crowD(game, px, py, m[0], m[1]) <= 30) { hit = [m[0], m[1]]; break; }
      }
    } else for (const m of mine) if (crowD(game, E.x, E.y, m[0], m[1]) <= 30) { hit = [m[0], m[1]]; break; }
    if (hit) k *= survive(fieldOdds(game, a, E, t, hit).rho);
  }
  return powerNow(a) * k;
}
// is the army's goal still worth anything (C.5 rule 2)
function goalValid(game, a) {
  if (a.goal === 'relieve') { const S = siegeIndex(game).get(a.gs); return !!S && atWar(game, a.k, S.k); }
  // (M6: a block — the enemy it bars still comes for the place; a hold — the place still ours)
  if (a.goal === 'block') { const E = game.realms.armies.get(a.ga); return !!E && ownerOf(game, a.gs) === a.k && atWar(game, a.k, E.k) && E.state !== 'retreat' && E.mission !== 'return' && (E.target === a.gs || (E.state === 'battle' && E.foe === a.id)); }
  if (a.goal === 'hold') return a.gs >= 0 && ownerOf(game, a.gs) === a.k;
  const T = a.goal === 'take' || a.goal === 'wait' ? a.gs : a.target;
  if (a.goal === 'return' || a.mission === 'return' || !(T >= 0)) return true;
  return atWar(game, a.k, ownerOf(game, T));
}
// a battle's winner thinks before going on (C.7): to its target only with σ ≥ push / boldness (then C.5 rule 4 as on any
// march); else to a siege of its own within 600 road tiles (it joins it), else on from the place it stands at, else home
function afterBattle(game, a, t) {
  const C = WAR.cmd, realm = realmOf(game), bold = boldOf(game, a.k);
  if (a.goal === 'take' && a.gs >= 0 && a.target === a.gs && sigmaOf(game, a, a.gs) >= C.push / bold) return false;
  const node = lastNode(game, a, t), D = dijkstra(realm, [node], 600, passFor(game, a.k));
  for (const S of siegeIndex(game).values()) {
    if (S.k !== a.k || S.id === a.id || !(D.dist[S.target] <= 600)) continue;
    if (marchTo(game, a, node, S.target, t, { goal: 'take', gs: S.target, ga: S.id, gt: r2(t), why: 'reinf' })) return true;
  }
  const s = realm.settlements[node], p = posNow(game, a, t);
  if (s && crowD(game, s.x, s.y, p.x, p.y) <= (s.r || 20) + 40 && continueFrom(game, a, node, t)) return true;
  goHome(game, a, t, {}, { why: 'odds' });
  return true;
}
// a camp waiting for the army it awaits (C.4 'wait'): when that one came (merged), is gone, or past waitMax — the siege
// laid if the numbers are there now, else on to the next target / home
function waitThink(game, a, t, why) {
  const C = WAR.cmd, R = game.realms, f = R.armies.get(a.ga), late = t - a.gt > C.waitMax * HOURLEN(game);
  // (a siege of its own kingdom laid at the place meanwhile — another column's, on another side of the walls: it joins it)
  const S = siegeIndex(game).get(a.target);
  if (S && S.k === a.k && S.id !== a.id) { mergeInto(game, a, S); return true; }
  const gone = !f || f.state === 'retreat' || f.state === 'home' || f.mission === 'return';
  if (!(why === 'merge' || gone || late)) return false;
  if (sigmaOf(game, a, a.target) >= C.startK / boldOf(game, a.k)) { laySiege(game, a, t, [a.x, a.y]); return true; }
  const f2 = gone && !late ? friendFor(game, a, a.target, t) : null;
  if (f2) { const b = copy(a); b.ga = f2.id; emitArmy(game, b); return true; } // (another column comes: wait for that one)
  if (!continueFrom(game, a, a.target, t)) goHome(game, a, t, {}, { why: 'odds' });
  return true;
}
// ---------- host: the commanders II (docs/ref/ARMY-AI-PLAN.md C.6, C.8, C.9 — M6) ----------
// a column's heading now (a unit vector; [0, 0] standing still): its route's tangent at its clock
function headVec(game, a, t) {
  if ((a.state !== 'march' && a.state !== 'retreat') || !(a.v > 0)) return [0, 0];
  const g = routeOf(game, a);
  if (!g || !(g.len > 0)) return [0, 0];
  const h = along(game, g, Math.min(distAt(a, t), g.len))[2];
  return [Math.cos(h), Math.sin(h)];
}
// does X (a commander's march) turn home before Y (C.6): its odds at their midpoint below avoid × boldness, its cooldown
// past — never a defence standing near its place (a relief / a block within 60 tiles of it holds down to defendStand), never
// a relief before the siege it was raised against, a block before the army it was raised against (sized for them). Evading:
// home from where it stands, why 'odds', ga = Y, no new take for evadeCd hours (ec). True when it turned
function evadeTest(game, X, Y, t) {
  const C = WAR.cmd;
  if (!X || !Y || !isCmd(X) || X.state !== 'march' || t < (X.ec || 0) || X.mission === 'return' || X.mission === 'join') return false;
  if (X.goal === 'relieve' && Y.target === X.gs && (Y.state === 'siege' || (Y.phase || '').startsWith('siege/'))) return false;
  if (X.goal === 'block' && Y.id === X.ga) return false;
  const r = fieldOdds(game, X, Y, t).rho;
  if ((X.goal === 'relieve' || X.goal === 'block') && X.gs >= 0) {
    const s = realmOf(game).settlements[X.gs], p = posNow(game, X, t);
    if (s && crowD(game, p.x, p.y, s.x, s.y) <= (s.r || 20) + 60 && r >= C.defendStand) return false;
  }
  if (r >= C.avoid * boldOf(game, X.k)) return false;
  goHome(game, X, t, {}, { why: 'odds', ga: Y.id, ec: r2(t + C.evadeCd * HOURLEN(game)) });
  return true;
}
// the contact pass (step 2 of the host's tick, C.6): two columns of kingdoms at war, both marching, one of them at least a
// commander's, within scout tiles and closing in (their headings) — each commander's side weighs the other; a meeting (≤
// WAR.meet) is never declined
function contactPass(game, t) {
  const C = WAR.cmd, R = game.realms;
  if (C.on === false) return;
  const L = [];
  for (const a of R.armies.values()) if (a.state === 'march' && a.v > 0 && a.mission !== 'join' && a.mission !== 'return') L.push(a.id);
  for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const a = R.armies.get(L[i]), b = R.armies.get(L[j]);
    if (!a || !b || a.state !== 'march' || b.state !== 'march' || !(a.v > 0) || !(b.v > 0) || (!isCmd(a) && !isCmd(b)) || !atWar(game, a.k, b.k)) continue;
    const d = crowD(game, a.x, a.y, b.x, b.y);
    if (d > C.scout || d <= WAR.meet) continue;
    if (!closing(headVec(game, a, t), headVec(game, b, t), [game.world.dx(b.x, a.x), b.y - a.y])) continue;
    if (!evadeTest(game, a, b, t)) evadeTest(game, R.armies.get(b.id), R.armies.get(a.id), t);
  }
}
// C.5 rule 3 at a think: the same test against the enemy armies (marching, camped, besieging) within 3 game hours of it,
// closing in
function dangerThink(game, a, t) {
  const R = game.realms, hr = HOURLEN(game);
  if (t < (a.ec || 0)) return false;
  const p = posNow(game, a, t), px = p.x, py = p.y, uA = headVec(game, a, t);
  for (const id of fieldIds(R)) {
    const E = R.armies.get(id);
    if (!E || E.k === a.k || !(E.state === 'march' || E.state === 'camp' || E.state === 'siege') || E.mission === 'return' || E.mission === 'join' || !atWar(game, a.k, E.k)) continue;
    const q = posNow(game, E, t), d = crowD(game, px, py, q.x, q.y);
    if (d <= WAR.meet || d * 1.2 / WAR.march / hr > 3) continue;
    if (!closing(uA, headVec(game, E, t), [game.world.dx(q.x, px), q.y - py])) continue;
    if (evadeTest(game, R.armies.get(a.id), E, t)) return true;
  }
  return false;
}
// the reliefs coming at a's siege (marching, at war with it) within reliefEta game hours
function reliefsOn(game, a, t) {
  const C = WAR.cmd, out = [];
  for (const q of game.realms.armies.values()) {
    if (q.state !== 'march' || !(q.mission === 'relief' || q.mission === 'defend') || q.target !== a.target || !atWar(game, a.k, q.k)) continue;
    if (etaHours(game, q, a.target, t) <= C.reliefEta) out.push(q);
  }
  return out;
}
// a siege's state now for the verdict (siegeHour's numbers, without the hour's fighting)
function siegeNow(game, a) {
  const T = a.target, s = realmOf(game).settlements[T], g = homeOf(game, T), wk = wallKind(s), SG = WAR.siege, stone = wk === 'city' || wk === 'castle';
  const br = breached(game, T), towers = stone && a.eng[3] > 0 && a.hrs >= 8;
  const W = SG.wallK[wk] * (br.open ? SG.breachK : br.gate ? SG.gateK : towers ? SG.towerK : 1), D = (g?.n || 0) + Math.max(0, watchOf(s) - (a.dw | 0));
  return { aPow: powerOf(a.n, a.lv), dPow: powerOf(D, g?.lv || 1), W, open: wk === 'none' || br.open, gate: br.gate, towers };
}
// the besieger's answer to a relief coming (C.8; a commander's siege, at its think — woken when a relief comes within
// reliefEta hours): r = its power × campK / (the reliefs' + the garrison's sally): ≥ 1.1 it stands (st 'd'); < 0.9 it lifts
// the siege at once (why 'odds'); between, it storms now if it can (an opening or towers, aPow ≥ stormK × the defence behind
// its walls — phase assault, H.storm: siegeHour keeps it), else stands
function besiegerThink(game, a, t) {
  const C = WAR.cmd, H = game.realms.H, St = H.storm || (H.storm = new Set()), RL = reliefsOn(game, a, t);
  if (!RL.length) { St.delete(a.id); return false; }
  const g = homeOf(game, a.target), ps = g && RL.some((q) => isCmd(q)) ? powerOf(Math.floor(g.n * C.sally), g.lv) : 0;
  const pr = RL.reduce((s, q) => s + powerNow(q), 0) + ps, r = pr > 0 ? powerNow(a) * C.campK / pr : Infinity, band = reliefBand(r);
  if (band === 'lift') { St.delete(a.id); liftSiege(game, a, t, {}, { why: 'odds' }); return true; }
  if (band === 'storm' && a.phase !== 'camp') {
    const sv = siegeNow(game, a);
    if ((sv.open || sv.gate || sv.towers) && sv.aPow >= C.stormK * sv.dPow * sv.W) {
      St.add(a.id);
      if (a.phase === 'assault') return false;
      const b = copy(a); b.phase = 'assault'; b.st = 'a';
      emitArmy(game, b);
      return true;
    }
  }
  St.delete(a.id);
  if (a.st === 'd') return false;
  const b = copy(a); b.st = 'd';
  emitArmy(game, b);
  return true;
}
// where a block camps before place s against an enemy stopping at p (C.9 b, game/command.js holdPoint) — on passable ground:
// snapped within 8 tiles (the soldiers' ground where the chunks are loaded here, else the planet's water); null: none
function passAt(game, x, y) {
  const w = game.world, X = Math.floor(x), Y = Math.floor(y);
  const ci = w.chunkIndex ? w.chunkIndex(X, Y) : -1;
  if (ci >= 0 && w.isLoaded?.(ci)) return solPass(game, X, Y);
  const P = w.source?.planet;
  if (!P?.water) return true;
  const i = Math.max(0, Math.min(255, Math.floor(y / 32))) * 512 + ((Math.floor(x / 32) % 512) + 512) % 512;
  return !P.water[i] && !P.ocean?.[i] && !P.lakeId?.[i];
}
function holdAt(game, s, p) {
  const w = game.world, hp = holdPoint([s.x, s.y], s.r, [s.x + w.dx(p[0], s.x), p[1]]), wp = (x) => (w.wrapPos ? w.wrapPos(x) : x);
  for (const rr of [0, 2, 4, 6, 8]) for (let i = 0; i < (rr ? 8 : 1); i++) {
    const x = hp[0] + rr * Math.cos(i * Math.PI / 4), y = hp[1] + rr * Math.sin(i * Math.PI / 4);
    if (passAt(game, wp(x), y)) return [r2(wp(x)), r2(y)];
  }
  return null;
}
// where enemy E stops at (or passes nearest to) place sid, and in how many game hours: { p: [x, y], eta } | null
function enemyStop(game, E, sid, t) {
  const g = E.state === 'march' ? routeOf(game, E) : null, hr = HOURLEN(game), s = realmOf(game).settlements[sid];
  if (!g || !(E.v > 0)) return null;
  const d = distAt(E, t), stop = stopAt(game, E, g);
  if (E.target === sid) { const p = along(game, g, stop); return { p: [p[0], p[1]], eta: Math.max(0, stop - d) / E.v / hr }; }
  let best = null, bd = Infinity;
  for (let x = d, n = 0; x <= stop + 0.01 && n < 120; x += 10, n++) {
    const p = along(game, g, Math.min(x, stop)), dd = crowD(game, p[0], p[1], s.x, s.y);
    if (dd < bd) { bd = dd; best = { p: [p[0], p[1]], eta: (Math.min(x, stop) - d) / E.v / hr }; }
  }
  return best && bd <= (s.r || 20) + 40 ? best : null;
}
// a commander's defence back at its place (its goal done or gone): into the garrison up to its most, the rest home
function intoGarrison(game, a, t, why = '') {
  const T = a.target, s = realmOf(game).settlements[T], hg = homeOf(game, T);
  const room = hg && ownerOf(game, T) === a.k ? Math.max(0, capOf(s) - hg.n) : 0, stay = Math.min(room, a.n);
  if (why) setWhy(game, a.id, why);
  if (stay >= a.n) { game.realms.H.acc.delete(a.id); game.net.emit('realm.army', { del: a.id, gar: [[T, hg.n + stay]] }); return; }
  goHome(game, { ...copy(a), n: a.n - stay, state: 'camp' }, t, stay ? { gar: [[T, hg.n + stay]] } : {}, why ? { why } : {});
}
// a defence's arrival at its place (mission defend, C.9): a block whose enemy still comes camps across its road (phase
// hold — the camp walk from the place's middle out to the hold point, st 'd'); else (a hold, or no hold point: water) into
// the garrison up to its most, the rest home
function arriveDefend(game, a, t) {
  const T = a.target, s = realmOf(game).settlements[T], E = game.realms.armies.get(a.ga);
  if (ownerOf(game, T) !== a.k) { goHome(game, a, t, {}, { why: 'goal' }); return; }
  if (a.goal === 'block' && E && goalValid(game, a)) {
    const st = enemyStop(game, E, T, t), hp = st ? holdAt(game, s, st.p) : null;
    if (hp) {
      const b = copy(a), T0 = r2(t), g = routeOf(game, a);
      Object.assign(b, { state: 'camp', phase: 'hold', bx: r2(s.x), by: r2(s.y), x: hp[0], y: hp[1], t0: T0, v: WAR.march, since: T0, st: 'd', d0: r2(g ? g.len : a.d0) });
      emitArmy(game, b);
      return;
    }
  }
  intoGarrison(game, { ...copy(a), x: s.x, y: s.y }, t, a.goal === 'block' ? 'goal' : '');
}
// ---------- host: a kingdom's defence (docs/ref/ARMY-AI-PLAN.md C.9, M6 — in its plan, before the offence) ----------
// the threat on kingdom k's places: sid → { th (Σ P(E) × w(eta)), E: [[army id, its part]] } — the enemy field armies whose
// target / goal is the place, or whose way passes within 40 tiles of it, within 24 game hours (w: game/command.js
// threatWeight); a siege there counts in full. Cached per kingdom while nothing changes (R.v)
function threatOf(game, k, t) {
  const R = game.realms, H = R.H, hr = HOURLEN(game), C0 = H.thrC || (H.thrC = new Map()), c = C0.get(k);
  if (c && c.v === R.v && Math.abs(c.t - t) < 1) return c.m;
  const out = new Map(), mine = placesOf(game, k);
  const add = (sid, E, v) => { if (!(v > 0)) return; let o = out.get(sid); if (!o) out.set(sid, (o = { th: 0, E: [] })); o.th += v; o.E.push([E.id, v]); };
  for (const id of fieldIds(R)) {
    const E = R.armies.get(id);
    if (!E || E.state === 'home' || E.state === 'retreat' || E.mission === 'return' || E.mission === 'join' || !atWar(game, k, E.k)) continue;
    const pE = powerNow(E), sg = E.state === 'siege' || (E.state === 'battle' && (E.phase || '').startsWith('siege/'));
    if (sg) { if (E.target >= 0 && ownerOf(game, E.target) === k) add(E.target, E, pE); continue; }
    if (E.state === 'battle') continue;
    const seen = new Set();
    for (const sid of new Set([E.target, E.gs])) if (sid >= 0 && ownerOf(game, sid) === k) { seen.add(sid); add(sid, E, pE * threatWeight(etaHours(game, E, sid, t))); }
    const g = E.state === 'march' && E.v > 0 ? routeOf(game, E) : null;
    if (!g) continue;
    const d = distAt(E, t), stop = stopAt(game, E, g);
    for (let x = d, n = 0; x <= stop + 0.01 && n < 140; x += 20, n++) {
      const eta = (Math.min(x, stop) - d) / E.v / hr;
      if (eta > 24) break;
      const p = along(game, g, Math.min(x, stop)), px = p[0], py = p[1];
      for (const q of mine) if (!seen.has(q.id) && crowD(game, px, py, q.x, q.y) <= (q.r || 20) + 40) { seen.add(q.id); add(q.id, E, pE * threatWeight(eta)); }
    }
  }
  C0.set(k, { v: R.v, t, m: out });
  return out;
}
const wallKOf = (s) => WAR.siege.wallK[wallKind(s)];
// what place q keeps out of any raise (C.9 2): its share of its most (WAR.keep), at least ⌈keepThreat × its threat / wallK⌉
function keepOf(q, thr) {
  const base = Math.ceil(capOf(q) * WAR.keep[q.kind]), th = thr?.get(q.id)?.th || 0;
  return th > 0 ? Math.max(base, Math.ceil((WAR.cmd.keepThreat ?? 1) * th / wallKOf(q))) : base;
}
// the relief a siege S of place sid needs (C.8): reliefK × (its power + supK × its support near the camp) − the sally's
function needRelief(game, sid, S, t) {
  const C = WAR.cmd, g = homeOf(game, sid), sup = supportOf(game, S.k, ownerOf(game, sid), S.x, S.y, new Set([S.id]), t);
  return Math.max(0, C.reliefK * (powerNow(S) + C.supK * sup) - (g ? powerOf(Math.floor(g.n * C.sally), g.lv) : 0));
}
// the relief kingdom k raises for place sid besieged by S when the one coming is short (o.dry: only whether it could)
function reliefFor(game, k, sid, S, t, o = {}) {
  const R = game.realms, need = needRelief(game, sid, S, t);
  let en = 0;
  for (const q of R.armies.values()) {
    if (q.state === 'retreat' || q.state === 'home' || !atWar(game, q.k, S.k)) continue;
    const M = q.mission === 'join' ? R.armies.get(q.grp) : q;
    if (M && M.mission === 'relief' && M.target === sid) en += powerNow(q);
  }
  if (en >= need - 1e-6) return !!o.dry;
  return sendForce(game, k, sid, need - en, 'relief', ['relief', k, S.k, sid, 0], t, { dry: !!o.dry });
}
// the places of kingdom k a defence may come from to place sid (by road within WAR.muster): [road, sid, spare, lv]
function defenders(game, k, sid, D, thr) {
  const out = [];
  for (const q of placesOf(game, k)) {
    if (q.id === sid || siegeIndex(game).has(q.id) || !(D.dist[q.id] <= WAR.muster)) continue;
    const g = homeOf(game, q.id);
    if (!g) continue;
    const spare = g.n - keepOf(q, thr);
    if (spare >= 3) out.push([D.dist[q.id], q.id, spare, g.lv]);
  }
  return out.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
}
// b. a block (C.9 3b): one army from the nearest place with the spare for it — P × holdK ≥ engage × P(E) — that gets to its
// hold point an hour before E gets there (mission defend, goal block, ga = E, news "marcha em defesa de")
function raiseBlock(game, k, sid, E, t, thr) {
  const C = WAR.cmd, realm = realmOf(game), s = realm.settlements[sid], hr = HOURLEN(game);
  const st = enemyStop(game, E, sid, t), hp = st ? holdAt(game, s, st.p) : null;
  if (!hp) return false;
  const walk = crowD(game, hp[0], hp[1], s.x, s.y) / WAR.march / hr, need = C.engage * powerNow(E) / C.holdK, mf = morF(C.mor.start);
  const D = dijkstra(realm, [sid], WAR.muster, passFor(game, k));
  for (const [d, from, spare, lv] of defenders(game, k, sid, D, thr)) {
    if (d / WAR.march / hr + walk > st.eta - 1) break;
    const per = powerOf(1, lv) * mf, n = Math.min(spare, Math.max(WAR.minArmy, Math.ceil(need * 1.15 / per)));
    if (n * per < need || n < WAR.minArmy) continue;
    const T0 = r2(t), a = launch(game, k, from, sid, n, 'defend', D, ['defend', k, E.k, sid, n], t, { fields: { cmd: 1, goal: 'block', gs: sid, ga: E.id, gt: T0, mor: C.mor.start, nd: r2(need), why: 'threat', st: 'd' } });
    if (a) { setWhy(game, a.id, 'threat'); return true; }
  }
  return false;
}
// c. a hold (C.9 3c): an army that with the place's defence stands to E (defence + P × wallK ≥ P(E) / 1.3) and fits in the
// garrison (≤ its most), there before E — it joins the garrison; true too when the place needs nobody
function raiseHold(game, k, sid, E, t, thr) {
  const C = WAR.cmd, realm = realmOf(game), s = realm.settlements[sid], hr = HOURLEN(game), g = homeOf(game, sid);
  const needF = (powerNow(E) / 1.3 - defenseOf(game, sid).pow) / wallKOf(s), room = capOf(s) - (g?.n || 0), mf = morF(C.mor.start);
  if (needF <= 0) return true;
  const st = enemyStop(game, E, sid, t), eta = st ? st.eta : etaHours(game, E, sid, t);
  const D = dijkstra(realm, [sid], WAR.muster, passFor(game, k));
  for (const [d, from, spare, lv] of defenders(game, k, sid, D, thr)) {
    if (d / WAR.march / hr > eta) break;
    const per = powerOf(1, lv) * mf, n = Math.min(spare, room, Math.ceil(needF * 1.1 / per));
    if (n * per < needF || n < 3) continue;
    const T0 = r2(t), a = launch(game, k, from, sid, n, 'defend', D, ['defend', k, E.k, sid, n], t, { fields: { cmd: 1, goal: 'hold', gs: sid, ga: E.id, gt: T0, mor: C.mor.start, nd: r2(needF), why: 'threat', st: 'd' } });
    if (a) { setWhy(game, a.id, 'threat'); return true; }
  }
  return false;
}
// the kingdom's defence (C.9; in its plan, every planEvery hours, before the offence — dbg.kthink): its places by severity
// (threat / (WAR.force × defence)), from alarm up — a besieged place first (always): a relief sized to win; else against the
// strongest enemy coming not yet answered: a block across its road, else a hold, else hopeless (H.stats). An ally's place
// besieged by an enemy of k that its owner cannot relieve: k relieves it
function kingdomDefend(game, k, t) {
  const C = WAR.cmd, R = game.realms, H = R.H;
  if (C.on === false || fallen(game, k)) return;
  const t0 = performance.now(), thr = threatOf(game, k, t), L = [];
  for (const [sid, o] of thr) {
    if (ownerOf(game, sid) !== k) continue;
    const sg = siegeIndex(game).get(sid), sev = o.th / (WAR.force * Math.max(1e-6, defenseOf(game, sid).pow));
    if (sev >= C.alarm || (sg && atWar(game, k, sg.k))) L.push([sev, sid, o]);
  }
  L.sort((p, q) => q[0] - p[0] || p[1] - q[1]);
  const answered = new Set();
  for (const q of R.armies.values()) if (q.k === k && q.mission === 'defend' && q.state !== 'retreat' && q.ga) answered.add(q.ga);
  for (const [, sid, o] of L) {
    const sg = siegeIndex(game).get(sid);
    if (sg && atWar(game, k, sg.k)) { reliefFor(game, k, sid, sg, t); answered.add(sg.id); continue; }
    if ([...R.armies.values()].some((q) => q.k === k && q.mission === 'defend' && q.gs === sid && q.state !== 'retreat')) { for (const [id] of o.E) answered.add(id); continue; }
    const open = o.E.filter(([id]) => !answered.has(id) && R.armies.has(id)).sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1));
    if (!open.length) continue;
    const E = R.armies.get(open[0][0]);
    // (a block only against an army coming for the place itself — one only passing near it would leave the block's goal at
    //  once (goalValid): it is answered by a hold, if at all)
    if (E.target === sid && raiseBlock(game, k, sid, E, t, thr)) { answered.add(E.id); continue; }
    if (raiseHold(game, k, sid, E, t, thr)) { for (const [id] of o.E) answered.add(id); continue; }
    H.stats.hopeless = (H.stats.hopeless || 0) + 1;
    const HL = H.hopeless || (H.hopeless = []); HL.push([r2(t), k, sid, E.id]); if (HL.length > 40) HL.shift();
  }
  // (an ally's place besieged by an enemy of ours whose owner has nothing to send: we relieve it)
  for (const sg of [...siegeIndex(game).values()]) {
    const own = sg.target >= 0 ? ownerOf(game, sg.target) : -1;
    if (own < 0 || own === k || relOf(game, k, own) !== 'ally' || !atWar(game, k, sg.k)) continue;
    if (atWar(game, own, sg.k) && reliefFor(game, own, sg.target, sg, t, { dry: true })) continue;
    reliefFor(game, k, sg.target, sg, t);
  }
  const ms = performance.now() - t0, S = H.stats;
  S.kthink = (S.kthink || 0) + 1; S.kthinkMs = (S.kthinkMs || 0) + ms;
}
// the general's think (docs/ref/ARMY-AI-PLAN.md C.5; cmd rows marching, camped or besieging): the first rule that fires
// decides; a row is emitted only when it changes something. why: the event that woke it ('battle', 'merge', 'peace', …)
const THINKS = new Set(['march', 'camp', 'siege']);
function armyThink(game, a, t, why = '') {
  const C = WAR.cmd;
  if (!isCmd(a) || !THINKS.has(a.state) || a.mission === 'join' || a.mission === 'return' || a.phase === 'muster' || a.phase === 'halt') return false;
  // 1. spent: too few, or the heart gone out of them
  if (a.n < WAR.minArmy || a.mor < C.mor.low) {
    if (a.state === 'siege') liftSiege(game, a, t, {}, { why: 'spent' });
    else goHome(game, a, t, {}, { why: 'spent' });
    return true;
  }
  // 2. the goal still valid (a peace, the place taken by another, the siege relieved gone)
  if (!goalValid(game, a)) {
    const o = a.target >= 0 ? ownerOf(game, a.target) : -1, peace = o >= 0 && truceWith(game, a.k, o);
    if (a.state === 'siege') { liftSiege(game, a, t, {}, { why: peace ? 'peace' : 'goal' }); return true; }
    if (a.mission === 'attack' || a.goal === 'wait') { goHome(game, a, t, {}, { why: peace ? 'peace' : 'goal' }); return true; }
    if (a.mission === 'defend') { if (a.state === 'camp') intoGarrison(game, a, t, 'goal'); else goHome(game, a, t, {}, { why: 'goal' }); return true; } // (M6: its enemy gone — back into the place / home)
    return false; // (a relief whose siege is gone: its arrival strengthens the place)
  }
  if (a.state === 'camp' && a.phase === 'wait') return waitThink(game, a, t, why);
  if (a.state === 'camp') { // (a block's camp across the road: it waits for its enemy — one that came round it and besieges its place: it falls on its camp)
    const E = a.phase === 'hold' ? game.realms.armies.get(a.ga) : null;
    return !!(E && E.state === 'siege' && E.target === a.gs && startBattle(game, a, E, t, a.gs));
  }
  // (M6, C.8: a siege answers a relief coming — stand, storm or lift)
  if (a.state === 'siege') return besiegerThink(game, a, t);
  // 3. danger (M6, C.6): an enemy too strong coming at it within 3 game hours — home ('odds')
  if (a.state === 'march' && dangerThink(game, a, t)) return true;
  if (a.state !== 'march' || a.mission !== 'attack') return false;
  // 5 (no goal yet — an army the commander takes over on the road): its target
  if (!a.goal && a.target >= 0) { const b = copy(a); Object.assign(b, { goal: 'take', gs: a.target, gt: r2(t) }); emitArmy(game, b); a = game.realms.armies.get(a.id); }
  if (a.goal !== 'take' || a.gs < 0) return false;
  if (why === 'battle' && afterBattle(game, a, t)) return true;
  // 4. feasibility of the take while marching: what it may expect to have there against what it needs (× nk: the share of
  //    it its muster accepted when it set out at musterWait short of nd — C.3; it turns back only below that)
  const need = C.takeK / boldOf(game, a.k) * defenseOf(game, a.gs).pow * (a.nk > 0 && a.nk < 1 ? a.nk : 1), ex = expectOf(game, a, t);
  if (ex >= need) return false;
  if (friendFor(game, a, a.gs, t)) return false; // (a friend comes for it too: they join at the target — C.4)
  goHome(game, a, t, {}, { why: 'odds' });
  return true;
}
// the thinks of a simulation step (step 7 of the host's tick): every cmd army whose think slot falls in (t − dt, t] — every
// WAR.cmd.every game hours at its own minute — or woken by an event; at most thinkCap, the rest first in the next step
function thinkPass(game, t, dt) {
  const R = game.realms, H = R.H, C = WAR.cmd;
  if (C.on === false || H.noThink) return;
  const hr = HOURLEN(game), Pd = (C.every || 1) * hr, seed = seedOf(game), W = H.wake || (H.wake = new Map());
  // (a peace / a relation changed: the cmd armies whose goal is a kingdom no longer at war with them think now — C.10 recall)
  if (H.rvT !== R.rv) {
    H.rvT = R.rv;
    for (const id of fieldIds(R)) { const a = R.armies.get(id); if (isCmd(a) && THINKS.has(a.state) && !goalValid(game, a)) W.set(id, 'peace'); }
  }
  // (M6, C.8: a relief coming within reliefEta hours of a commander's siege — the besieger answers now)
  const RW = H.rlf || (H.rlf = new Set());
  for (const S of [...siegeIndex(game).values()]) {
    if (!isCmd(S) || S.state !== 'siege') continue;
    for (const q of reliefsOn(game, S, t)) { const key = S.id + '>' + q.id; if (!RW.has(key)) { RW.add(key); if (!W.has(S.id)) W.set(S.id, 'relief'); } }
  }
  if (RW.size > 400) for (const key of [...RW].slice(0, 200)) RW.delete(key);
  const due = new Map();
  for (const id of H.thinkQ || []) due.set(id, W.get(id) || 'slot');
  H.thinkQ = [];
  for (const [id, why] of W) due.set(id, why);
  W.clear();
  for (const id of fieldIds(R)) {
    if (due.has(id)) continue;
    const a = R.armies.get(id);
    if (!isCmd(a) || !THINKS.has(a.state)) continue;
    const off = hc01(seed, +id.slice(1) || 0, 7) * Pd;
    if (Math.floor((t + off) / Pd) !== Math.floor((t - dt + off) / Pd)) due.set(id, 'slot');
  }
  let n = 0;
  for (const [id, why] of due) {
    const a = R.armies.get(id);
    if (!a || !isCmd(a) || !THINKS.has(a.state)) continue;
    if (n >= (C.thinkCap || 6)) { H.thinkQ.push(id); if (why !== 'slot') W.set(id, why); continue; }
    n++;
    const t0 = performance.now();
    try { armyThink(game, a, t, why); } catch (e) { console.error(e); }
    const ms = performance.now() - t0, S = H.stats;
    S.think = (S.think || 0) + 1; S.thinkMs = (S.thinkMs || 0) + ms; S.thinkMax = Math.max(S.thinkMax || 0, ms);
    const L = H.thinkT || (H.thinkT = []); L.push(ms); if (L.length > 200) L.shift();
  }
}

// ---------- host: arrivals ----------
// army a joins army q of its kingdom (a camp waiting at the place, a siege of it): its numbers and engines add up (q fighting
// a relief at its camp: they join the battle); a's row deleted; live, its soldiers on the ground join q's force where they
// stand (warfare.js absorb)
function mergeInto(game, a, q) {
  const R = game.realms, b = copy(q);
  b.n += a.n; b.n0 += a.n; for (let i = 0; i < 4; i++) b.eng[i] += a.eng?.[i] || 0;
  if (b.state === 'battle') b.bn += a.n;
  R.H.acc.delete(a.id);
  emitArmy(game, b);
  game.net.emit('realm.army', { del: a.id });
  if (q.live) { try { game.warfare?.merge?.(a.id, q.id); game.warfare?.sync?.(R.armies.get(q.id)); } catch (e) { console.error(e); } }
}
// two columns of one kingdom in the field within WAR.meet with one goal (C.9 4, M6): both marching to take the same place, or a
// camp waiting and the column it waits for — the smaller joins the larger (the camp takes the column in, and thinks)
function fieldMerge(game, a, b, t) {
  if (!isCmd(a) || !isCmd(b) || a.id === b.id || a.live || b.live) return false;
  const waits = (x, y) => x.state === 'camp' && x.phase === 'wait' && x.ga === y.id && y.state === 'march';
  let into = null, from = null;
  if (a.state === 'march' && b.state === 'march' && a.mission === 'attack' && b.mission === 'attack' && a.goal === 'take' && b.goal === 'take' && a.gs >= 0 && a.gs === b.gs) {
    const pa = powerNow(a), pb = powerNow(b);
    [into, from] = pa > pb || (pa === pb && a.id < b.id) ? [a, b] : [b, a];
  } else if (waits(a, b)) { into = a; from = b; } else if (waits(b, a)) { into = b; from = a; }
  if (!into) return false;
  const p = posNow(game, a, t), q = posNow(game, b, t);
  if (crowD(game, p.x, p.y, q.x, q.y) > WAR.meet) return false;
  mergeInto(game, from, into);
  if (into.state === 'camp') wake(game, into.id, 'merge');
  return true;
}
function arrive(game, a, t) {
  const realm = realmOf(game), R = game.realms;
  if (a.mission === 'return' || a.target < 0) { mergeHome(game, a); return; }
  if (a.mission === 'join') { // (a contingent at its muster place: joins the main army, or follows it to the target)
    const M = R.armies.get(a.grp);
    if (M && M.state === 'camp' && M.phase === 'muster') {
      const b = copy(M); b.n += a.n; b.n0 += a.n;
      R.H.acc.delete(a.id);
      emitArmy(game, b);
      game.net.emit('realm.army', { del: a.id });
      // (live: the contingent's soldiers on the ground join its force where they stand, the rest come as reserves from the rear)
      if (M.live) { try { game.warfare?.merge?.(a.id, M.id); } catch (e) { console.error(e); } game.warfare?.sync?.(R.armies.get(M.id)); }
      return;
    }
    const path = M && M.target >= 0 && M.state !== 'retreat' ? pathTo(game, dijkstra(realm, [M.target], WAR.maxRoute * 1.5, passFor(game, a.k)), a.target, M.target) : null;
    if (!path) { mergeHome(game, a); return; }
    const b = copy(a), T0 = Math.round(t * 100) / 100;
    Object.assign(b, { mission: M.mission, target: M.target, path, t0: T0, d0: 0, v: WAR.march, since: T0 });
    emitArmy(game, b);
    return;
  }
  if (a.mission === 'defend') { arriveDefend(game, a, t); return; } // (M6, C.9: a block camps across the enemy's road, a hold joins the garrison)
  const T = a.target, own = ownerOf(game, T), s = realm.settlements[T];
  const g = routeOf(game, a), here = along(game, g, stopAt(game, a, g)).slice(); // (a copy: along's point is reused)
  if (a.mission === 'relief') {
    const S = siegeIndex(game).get(T);
    if (S && atWar(game, a.k, S.k) && S.state === 'siege') { startBattle(game, { ...copy(a), x: here[0], y: here[1] }, S, t, T); return; }
    if (S && atWar(game, a.k, S.k) && S.state === 'battle') {
      // the besiegers are fighting a relief at their camp (the siege stands: siegeIndex): this one joins the battle on its
      // own kingdom's side — its soldiers fight there (on the ground: the contingent joins that force) — never into the
      // garrison while the siege stands; another kingdom's relief there goes home
      const f = R.armies.get(S.foe);
      if (f && f.state === 'battle' && f.foe === S.id && f.k === a.k) {
        const b = copy(f); b.n += a.n; b.n0 += a.n; b.bn += a.n;
        R.H.acc.delete(a.id);
        emitArmy(game, b);
        game.net.emit('realm.army', { del: a.id });
        if (f.live) { try { game.warfare?.merge?.(a.id, f.id); game.warfare?.sync?.(R.armies.get(f.id)); } catch (e) { console.error(e); } }
        return;
      }
      goHome(game, { ...copy(a), x: here[0], y: here[1], state: 'camp' }, t);
      return;
    }
    // no siege any more: part of it stays to strengthen the place, the rest goes home
    const hg = homeOf(game, T), room = Math.max(0, capOf(s) - (hg?.n || 0)), stay = own === a.k ? Math.min(room, a.n) : 0;
    if (stay >= a.n) { R.H.acc.delete(a.id); game.net.emit('realm.army', { del: a.id, gar: [[T, hg.n + stay]] }); return; }
    goHome(game, { ...copy(a), n: a.n - stay, x: here[0], y: here[1], state: 'camp' }, t, stay ? { gar: [[T, hg.n + stay]] } : {});
    return;
  }
  // an attack
  if (own === a.k) { const hg = homeOf(game, T); R.H.acc.delete(a.id); game.net.emit('realm.army', { del: a.id, gar: [[T, Math.max(hg?.n || 0, Math.min(capOf(s), (hg?.n || 0) + a.n))]] }); return; }
  if (!atWar(game, a.k, own)) { // (taken by another kingdom first, or a peace: on to the next)
    // (the commander, C.7: on from T — neutral or allied now — with a goal of its own, else home)
    if (isCmd(a)) { if (!continueFrom(game, { ...copy(a), x: here[0], y: here[1], state: 'camp' }, T, t)) goHome(game, a, t, {}, { why: truceWith(game, a.k, own) ? 'peace' : 'goal' }); return; }
    if (!retarget(game, a, t)) goHome(game, a, t);
    return;
  }
  // (the commander, C.4 rule 1 — M6: an enemy army in the field where it stops — within WAR.meet, a block's camp within
  //  WAR.meetSiege — it fights it there, before any siege)
  if (isCmd(a)) {
    let E = null, bd = Infinity;
    for (const q of R.armies.values()) {
      if (q.k === a.k || (q.state !== 'march' && q.state !== 'camp') || q.mission === 'return' || !atWar(game, a.k, q.k)) continue;
      const p = posNow(game, q, t), d = crowD(game, p.x, p.y, here[0], here[1]);
      if (d <= (q.state === 'camp' && q.phase === 'hold' ? WAR.meetSiege : WAR.meet) && d < bd) { bd = d; E = q; }
    }
    if (E && startBattle(game, { ...copy(a), x: here[0], y: here[1] }, E, t, T)) return;
  }
  // (the commander, C.4 rule 2: a camp of ours waiting at T — this one, or any: by another road it stops on another side of
  //  the walls, far from it — it joins it, and that one thinks)
  if (isCmd(a)) {
    let W = null;
    for (const q of R.armies.values()) if (q.k === a.k && q.id !== a.id && q.state === 'camp' && q.phase === 'wait' && q.target === T && (!W || q.ga === a.id)) W = q;
    if (W) { mergeInto(game, a, W); wake(game, W.id, 'merge'); return; }
  }
  const S = siegeIndex(game).get(T);
  if (S && S.k === a.k) { mergeInto(game, a, S); return; } // (joins the siege already there)
  if (S) { if (!retarget(game, a, t)) goHome(game, a, t, {}, isCmd(a) ? { why: 'odds' } : {}); return; } // (another kingdom besieges it: not ours to join — on to the next)
  // (the commander, C.4 rules 5–7: the siege only with the numbers for it — σ = P / the defence behind its walls ≥ startK /
  //  boldness; else it waits outside for the column of its kingdom coming within waitMax hours, else on / home)
  if (isCmd(a)) {
    const C = WAR.cmd;
    if (sigmaOf(game, a, T) < C.startK / boldOf(game, a.k)) {
      const f = friendFor(game, a, T, t), T0 = r2(t), b = copy(a);
      if (f) {
        Object.assign(b, { state: 'camp', phase: 'wait', x: r2(here[0]), y: r2(here[1]), v: 0, d0: r2(stopAt(game, a, g)), t0: T0, since: T0, goal: 'wait', gs: T, ga: f.id, gt: T0, why: 'reinf' });
        setWhy(game, a.id, 'reinf');
        emitArmy(game, b);
        return;
      }
      const c = { ...b, x: here[0], y: here[1], state: 'camp' };
      if (!continueFrom(game, c, T, t)) goHome(game, a, t, {}, { why: 'odds' });
      return;
    }
  }
  laySiege(game, a, t, here);
}

// an attack whose target another kingdom took or besieged first — most often one at war with the same enemy and nearer to it,
// the kingdom between them (owner: "o reino verde está em guerra com o azul ciano, porém não consegue chegar as tropas até lá
// por ter o reino vermelho no meio, que inclusive está em guerra com o azul ciano"): instead of marching all the way home it
// goes on, from where it stands, to the nearest place of a kingdom at war with it that it is strong enough to besiege (not
// besieged, ≤ WAR.muster away by road or across country). True when it went
function retarget(game, a, t) {
  const realm = realmOf(game), from = a.target, s0 = realm.settlements[from], foes = enemiesOf(game, a.k);
  if (!s0 || !foes.length || a.n < WAR.minArmy) return false;
  const pass = passFor(game, a.k), D = dijkstra(realm, [from], WAR.muster, pass), pw = powerOf(a.n, a.lv), cand = [];
  for (const q of realm.settlements) {
    if (q.id === from || !foes.includes(ownerOf(game, q.id)) || siegeIndex(game).has(q.id)) continue;
    const d = D.dist[q.id] < Infinity ? D.dist[q.id] : Math.hypot(game.world.dx(q.x, s0.x), q.y - s0.y) * WAR.overlandK;
    if (!(d <= WAR.muster) || defenseOf(game, q.id).pow * WAR.force > pw) continue;
    cand.push([d, q.id]);
  }
  cand.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  for (const [, T2] of cand.slice(0, 4)) {
    const path = pathTo(game, dijkstra(realm, [T2], WAR.maxRoute * 1.5, pass), from, T2);
    if (!path) continue;
    const b = copy(a), T0 = Math.round(t * 100) / 100;
    Object.assign(b, { state: 'march', phase: '', mission: 'attack', target: T2, path, t0: T0, d0: 0, v: WAR.march, since: T0, sd: -1 });
    if (isCmd(a)) { Object.assign(b, { goal: 'take', gs: T2, ga: '', gt: T0, why: 'cont', nk: 0 }); setWhy(game, b.id, 'cont'); } // (the commander: its goal is the new place)
    emitArmy(game, b, { news: ['march', a.k, ownerOf(game, T2), T2, a.n] });
    return true;
  }
  return false;
}

// ---------- host: field battles ----------
function nearSid(game, x, y) {
  const realm = realmOf(game);
  let best = -1, bd = 400;
  for (const s of realm.settlements) { const d = Math.hypot(game.world.dx(s.x, x), s.y - y); if (d < bd) { bd = d; best = s.id; } }
  return best;
}
// a's heading on its road now (radians), or null
function headingOf(game, a, t) {
  const g = (a.state === 'march' || a.state === 'retreat') ? routeOf(game, a) : null;
  return g && g.len > 0 ? along(game, g, Math.min(distAt(a, t), g.len))[2] : null;
}
// the field of a battle (docs/ref/ARMY-AI-PLAN.md C.11; owner: "as batalhas apenas juntam todos os soldados em um único
// ponto"): its centre (bx, by) on open ground near the meeting point — fieldAt (game/fieldsite.js: 9 candidates about the
// midpoint, the ground the soldiers walk; only where the chunks are loaded here — else the midpoint) — and the line
// between the two armies u (from a to b, turned with the field). Host only
const GAP = SW.battle.gap; // tiles between the two lines (3b deploys each side gap / 2 from the centre)
const OFF = SW.battle.campOff; // tiles: a battle about a siege — the besiegers' line before their camp's middle (the row stays at the camp)
// (tests: game.realms._noField — the field not looked for, as where the chunks are not loaded here: 3b's ground check on
//  materialize — warfare.js pairBattle, bf — then moves it)
function fieldAt(game, mx, my, ux, uy) {
  const f = game.realms._noField ? null : fieldNear(game, mx, my, ux, uy, GAP);
  return f ? { cx: f.cx, cy: f.cy, ux: f.ux, uy: f.uy, sc: f.sc } : { cx: mx, cy: my, ux, uy, sc: -1 };
}
// two armies at war meet (a march, a camp, a siege): both become state battle (their clocks stopped where they stand —
// d0 / t0: they go on from there), each deployed gap / 2 from the battle's centre on its own side, facing the other (3b
// plays it there near the players). A siege involved (a march passing its camp, a relief): the besiegers fight at their
// camp — on the ground the camp 3b raised (siegeAI.js plan: out of the walls' reach), else their row's place: their row
// stays there, their line forms campOff before it toward the other army, the battle's centre gap / 2 beyond, turned about
// the camp where that ground is closed (fieldsite.js siegeField: never into the place); the camp and the engines stand (the siege is suspended, not
// lifted — game/warfare.js morph). A muster camp at its place: the battle beside the place, toward the other army (the
// field near there — never centred in the town); else the field near the middle
function startBattle(game, a, b, t, sid = -1) {
  const H = game.realms.H, WF = game.warfare, w = game.world;
  // (a side whose fight 3b is ending — its siege took the place, its battle is a rout / a win — is not in the field yet:
  //  3b settles it first, then it may meet whoever is there)
  if (WF && [a, b].some((x) => { const F = WF.forces.get(x.id); return F && finishing(F); })) return false;
  const A = copy(a), B = copy(b);
  const R2 = (v) => Math.round(v * 100) / 100, wp = (x) => (w.wrapPos ? w.wrapPos(x) : x);
  // (M6: the stance hint for 3b — the side that should hold: a defence, a relief, a siege's camp, a block's camp — st 'd')
  if (WAR.cmd.on !== false) for (const o of [A, B]) o.st = o.mission === 'defend' || o.mission === 'relief' || o.state === 'siege' || o.phase === 'hold' ? 'd' : 'a';
  // (M6, C.8: a commander's relief fights the siege of sid — the garrison sallies to join it: half of it, in the same op;
  //  what is left of them goes back after the battle — endBattle)
  let gar, rel = null;
  const sg0 = [A, B].find((o) => o.state === 'siege') || null;
  if (sg0 && sid >= 0 && WAR.cmd.on !== false) {
    rel = [A, B].find((o) => o !== sg0 && o.mission === 'relief' && isCmd(o) && o.target === sid) || null;
    const g = rel ? homeOf(game, sid) : null, own = ownerOf(game, sid), sal = g && (own === rel.k || relOf(game, rel.k, own) === 'ally') ? Math.floor(g.n * WAR.cmd.sally) : 0;
    if (sal > 0) { rel.n += sal; rel.sal = (rel.sal || 0) + sal; gar = [[sid, g.n - sal]]; } else rel = null;
  }
  for (const [o, f] of [[A, B], [B, A]]) {
    const g = routeOf(game, o === A ? a : b);
    const d = (o.state === 'march' || o.state === 'retreat') && g ? Math.min(distAt(o, t), g.len) : o.d0;
    o.phase = (o.state + '/' + (o.phase || '')).slice(0, 16);
    Object.assign(o, { foe: f.id, bn: o.n, d0: Math.round(d * 100) / 100, t0: Math.round(t * 100) / 100, v: 0 });
  }
  // the besiegers (they stand at their camp): live, the camp 3b raised
  const sieger = [A, B].find((o) => o.phase.startsWith('siege/')) || null;
  const cp = sieger ? WF?.campOf?.(sieger.id) : null;
  if (cp) { sieger.x = R2(wp(cp[0])); sieger.y = R2(cp[1]); }
  let ux = w.dx(B.x, A.x), uy = B.y - A.y, ud = Math.hypot(ux, uy);
  if (ud < 0.5) { const h = headingOf(game, a, t) ?? headingOf(game, b, t), s = headingOf(game, a, t) != null ? 1 : -1; ux = h != null ? Math.cos(h) * s : 1; uy = h != null ? Math.sin(h) * s : 0; ud = Math.hypot(ux, uy) || 1; }
  ux /= ud; uy /= ud;
  let cx, cy;
  if (sieger) {
    // (v: from the camp toward the other army — u from A to B: v = u for A, −u for B)
    // (their row stays at the camp; their line forms SW.battle.campOff before it — game/warfare.js pairBattle)
    const s = sieger === A ? 1 : -1, f = game.realms._noField ? null : siegeNear(game, sieger.x, sieger.y, s * ux, s * uy, GAP, OFF);
    if (f) { ux = s * f.vx; uy = s * f.vy; }
    cx = sieger.x + s * ux * (OFF + GAP / 2); cy = sieger.y + s * uy * (OFF + GAP / 2);
  } else {
    let mx = B.x + w.dx(A.x, B.x) / 2, my = (A.y + B.y) / 2;
    // (a muster camp at its place, the other army there: the field out of the town toward it — its centre past the
    //  town's radius + 30, so the camp's line stands just outside the town and the other line beyond)
    const cm = [A, B].find((o) => o.phase.startsWith('camp/')) || null, sc = cm ? realmOf(game).settlements[nearSid(game, cm.x, cm.y)] : null;
    if (sc && Math.hypot(w.dx(cm.x, sc.x), cm.y - sc.y) < (sc.r || 20) + 8) {
      const o = cm === A ? B : A, s = cm === A ? 1 : -1;
      let vx = w.dx(o.x, sc.x), vy = o.y - sc.y, vl = Math.hypot(vx, vy);
      if (vl < 1) { vx = s * ux; vy = s * uy; vl = 1; }
      vx /= vl; vy /= vl;
      const D = (sc.r || 20) + 32;
      mx = sc.x + vx * D; my = sc.y + vy * D; ux = s * vx; uy = s * vy;
    }
    const f = fieldAt(game, mx, my, ux, uy); cx = f.cx; cy = f.cy; ux = f.ux; uy = f.uy;
  }
  for (const [o, s] of [[A, -1], [B, 1]]) {
    o.state = 'battle';
    if (o !== sieger) { o.x = R2(wp(cx + s * ux * GAP / 2)); o.y = R2(cy + s * uy * GAP / 2); }
    o.bx = R2(wp(cx)); o.by = R2(cy);
  }
  H.acc.set(A.id, { b: 0, s: 0 }); H.acc.set(B.id, { b: 0, s: 0 });
  const where = sid >= 0 ? sid : nearSid(game, cx, cy);
  emitArmy(game, A, rel === A ? { gar } : {});
  emitArmy(game, B, { news: A.n + B.n >= WAR.battle.newsMin ? ['battle', A.k, B.k, where, A.n + B.n] : undefined, ...(rel === B ? { gar } : {}) }); // (a skirmish of a few: no news)
  return true;
}
function battleRound(game, a, b, t, roll, round = 1) {
  // (no longer at war — a peace signed while they fight: both go back to what they were doing; the commanders think)
  if (!atWar(game, a.k, b.k)) {
    const H = game.realms.H;
    H.acc.delete(a.id); H.acc.delete(b.id);
    for (const o of [a, b]) { emitArmy(game, resume(game, copy(o), t)); if (isCmd(o)) wake(game, o.id, 'peace'); }
    return;
  }
  const B = WAR.battle, pa = powerNow(a), pb = powerNow(b); // (a commander's army: its morale counts — game/command.js P)
  const la = Math.min(a.n, Math.round(pb * B.kill * (0.7 + 0.6 * roll()))), lb = Math.min(b.n, Math.round(pa * B.kill * (0.7 + 0.6 * roll())));
  const A = copy(a), Bb = copy(b);
  A.n -= la; Bb.n -= lb;
  lost(game, a.k, la); lost(game, b.k, lb);
  const brokeA = A.n < Math.max(B.wipe, A.bn * B.morale), brokeB = Bb.n < Math.max(B.wipe, Bb.bn * B.morale);
  if (!brokeA && !brokeB) {
    // (the commander, C.7: after round 2 a cmd side whose odds now are below disengage leaves the field — home, no pursuit)
    if (round >= 2) for (const [X, Y] of [[A, Bb], [Bb, A]]) {
      if (!isCmd(X) || fieldOdds(game, X, Y, t, [X.bx || X.x, X.by || X.y]).rho >= WAR.cmd.disengage) continue;
      endBattle(game, Y, X, t, { withdraw: true });
      return;
    }
    emitArmy(game, A); emitArmy(game, Bb); return;
  }
  // the one that broke harder loses
  const loseA = brokeA && (!brokeB || A.n / Math.max(1, A.bn) <= Bb.n / Math.max(1, Bb.bn));
  const W = loseA ? Bb : A, L = loseA ? A : Bb;
  endBattle(game, W, L, t);
}
function resume(game, o, t) {
  const [st, ph] = (o.phase || 'march/').split('/');
  o.state = st === 'siege' || st === 'camp' ? st : st === 'retreat' ? 'retreat' : 'march';
  o.phase = ph && ph !== 'halt' ? ph : ''; o.foe = ''; o.bn = 0; o.bx = 0; o.by = 0; // (a column halted by a player fighting it: it marches on)
  if (o.state === 'camp' && o.phase === 'muster') { const s = realmOf(game).settlements[o.home]; if (s) { o.x = s.x; o.y = s.y; } } // (a muster back at its place: it fought beside the town)
  if (o.state === 'camp' && o.phase === 'wait') { const g = routeOf(game, o); if (g) { const p = along(game, g, Math.min(o.d0, g.len)); o.x = r2(p[0]); o.y = r2(p[1]); } } // (a camp waiting at its target: back where it stopped)
  if (o.state === 'march' || o.state === 'retreat') { o.t0 = Math.round(t * 100) / 100; o.v = WAR.march; }
  return o;
}
function endBattle(game, W, L, t, o = {}) {
  const H = game.realms.H, where = nearSid(game, W.x, W.y), C = WAR.cmd;
  H.acc.delete(W.id); H.acc.delete(L.id);
  const lostSiege = L.phase.startsWith('siege');
  // (the commanders, C.7: a cmd winner's pursuit of a beaten army — not of one that withdrew, not on the ground: 3b played it
  //  — and the campaign morale of both)
  if (isCmd(W) && !o.withdraw && !L.live && !W.live && L.n >= WAR.battle.wipe) {
    const lp = Math.round(L.n * C.pursuit * clamp(fieldOdds(game, W, L, t, [W.bx || W.x, W.by || W.y]).rho - 1, 0, 1));
    if (lp > 0) { L = { ...L, n: L.n - lp }; lost(game, L.k, lp); }
  }
  if (isCmd(L)) L = { ...L, mor: morC(L.mor + (o.withdraw ? C.mor.withdraw : C.mor.lose)) };
  if (isCmd(W) && !o.withdraw) W = { ...W, mor: morC(W.mor + C.mor.win) };
  // (M6, C.8: a relief's sally — what is left of the garrison's men goes back to it, won or lost: round(sal × n / bn), up to
  //  the place's most; one op with the winner's row)
  let gB = null;
  for (const side of ['W', 'L']) {
    const X = side === 'W' ? W : L;
    if (!(X.sal > 0) || !(X.target >= 0)) continue;
    const s = realmOf(game).settlements[X.target], g = homeOf(game, X.target), base = (g?.n || 0) + (gB?.n || 0);
    const back = g ? Math.max(0, Math.min(X.n, capOf(s) - base, Math.round(X.sal * Math.min(1, X.n / Math.max(1, X.bn))))) : 0;
    const Y = { ...X, n: X.n - back, sal: 0 };
    if (side === 'W') W = Y; else L = Y;
    if (back > 0) gB = { sid: X.target, n: (gB?.n || 0) + back };
  }
  const gBar = gB ? [[gB.sid, (homeOf(game, gB.sid)?.n || 0) + gB.n]] : undefined;
  // the loser: home with what is left (or nothing left)
  if (L.n < WAR.battle.wipe) game.net.emit('realm.army', { del: L.id, scar: lostSiege ? L.target : undefined, wt: Math.round(t) });
  else { const l = resume(game, { ...L }, t); goHome(game, l, t, lostSiege ? { scar: L.target, wt: Math.round(t) } : {}, o.withdraw ? { why: 'odds' } : {}); }
  // the winner: back to what it was doing (a relief that broke a siege: some stay to guard the place, the rest go home); a
  // commander's army thinks first (H.wake — game hours are not lost: at the next step)
  const w = resume(game, { ...W }, t);
  if (isCmd(W)) wake(game, W.id, 'battle');
  if (W.mission === 'relief' && lostSiege) {
    const T = L.target, realm = realmOf(game), hg = homeOf(game, T), h0 = (hg?.n || 0) + (gB && gB.sid === T ? gB.n : 0), room = Math.max(0, capOf(realm.settlements[T]) - h0);
    const stay = ownerOf(game, T) === W.k ? Math.min(room, w.n) : 0, gar = stay || (gB && gB.sid === T) ? [[T, h0 + stay]] : gBar;
    if (stay >= w.n) game.net.emit('realm.army', { del: w.id, gar, news: ['lift', L.k, W.k, T, 0] });
    else goHome(game, { ...w, n: w.n - stay, state: 'camp' }, t, { gar, news: ['lift', L.k, W.k, T, 0] });
    return;
  }
  emitArmy(game, w, { news: (W.bn || 0) + (L.bn || 0) >= WAR.battle.newsMin ? ['won', W.k, L.k, where, W.n] : undefined, ...(gBar ? { gar: gBar } : {}) });
}

// ---------- host: sieges by numbers ----------
function perimeter(game, sid) {
  const H = game.realms.H;
  let P = H.per.get(sid);
  if (P) return P;
  const realm = realmOf(game), L = game.towns.layout(sid); // (the plan: from the chunk worker when the place was ever near; else made here, once)
  if (!L) return null;
  P = perimeterOf({ L, sid, s: realm.settlements[sid] });
  H.per.set(sid, P);
  return P;
}
const pieceState = (game, sid, k) => game.towns?.state?.get(`t${sid}.${k}`) || null;
// the wall pieces facing the camp, nearest first (not gone) — a siege on a side of the walls (sd): the pieces of that side
// (their normal within 45° of it: the cut corners count for both sides); its gates first — a side with no gate standing:
// the ram goes round to the nearest gate
function facing(game, sid, a, gate = false) {
  const P = perimeter(game, sid);
  if (!P) return [];
  const w = game.world, fx = w.dx(a.x, P.cx), fy = a.y - P.cy, fl = Math.hypot(fx, fy) || 1, n = a.sd >= 0 ? SIDES[a.sd] : null;
  const out = [], other = [];
  for (const q of P.pieces.values()) {
    if (!!q.gate !== gate) continue;
    if (pieceState(game, sid, q.k)?.gone) continue;
    const e = [Math.hypot(w.dx(q.cx, a.x), q.cy - a.y), q];
    if (n) { if (q.fx * n[0] + q.fy * n[1] <= 0.7) { if (gate) other.push(e); continue; } }
    else if (!gate && (q.fx * fx + q.fy * fy) / fl < 0.35) continue; // (the walls facing the camp; the ram goes round to the nearest gate)
    out.push(e);
  }
  const L = out.length ? out : other;
  L.sort((p, q) => p[0] - q[0] || p[1].k - q[1].k);
  return L.map((e) => e[1]);
}
// the side of the walls of place T an army arriving at `here` (its road's stop) besieges (docs/ref/ARMY-AI-PLAN.md C.12):
// each of the four axis sides scored by its pieces (normal within 45°) — destroyed ones (a breach already made), the
// stretch most cracked, a gate (the ram's way in), the way round the walls from the road's end at radius r + 14, the side
// the road comes in on (game/command.js sideScore). Its camp: before that side, r + stopOut from the centre — or, the side
// the road comes in on, where it stopped. Null: no walls (or the commanders off — WAR.cmd.on): where it stopped, sd −1
function chooseSide(game, T, here) {
  if (WAR.cmd.on === false) return null;
  const P = perimeter(game, T), s = realmOf(game).settlements[T];
  if (!P || !P.walled || !s) return null;
  const w = game.world, ux = w.dx(here[0], s.x), uy = here[1] - s.y, a0 = Math.atan2(uy, ux), R0 = s.r + WAR.stopOut;
  let arr = 0;
  for (let i = 1; i < 4; i++) if (SIDES[i][0] * ux + SIDES[i][1] * uy > SIDES[arr][0] * ux + SIDES[arr][1] * uy) arr = i;
  let best = -1, bs = -Infinity;
  for (let i = 0; i < 4; i++) {
    const [nx, ny] = SIDES[i], on = [...P.pieces.values()].filter((q) => q.fx * nx + q.fy * ny > 0.7);
    if (!on.length) continue;
    let gone = 0, gate = 0;
    const dm = [];
    for (const q of on) { const st = pieceState(game, T, q.k); if (q.gate) gate = 1; if (st?.gone) gone++; else dm.push((st?.dmg || 0) / 100); }
    dm.sort((p, q) => q - p);
    let da = Math.atan2(ny, nx) - a0;
    da = Math.abs(Math.atan2(Math.sin(da), Math.cos(da)));
    const sc = sideScore({ gone, dmg: (dm[0] || 0) / 3 + (dm[1] || 0) / 3 + (dm[2] || 0) / 3, gate, detour: da * R0, arrival: i === arr });
    if (sc > bs + 1e-9) { bs = sc; best = i; }
  }
  if (best < 0) return null;
  const wp = (x) => (w.wrapPos ? w.wrapPos(x) : x);
  return { sd: best, at: best === arr ? [here[0], here[1]] : [wp(s.x + SIDES[best][0] * R0), s.y + SIDES[best][1] * R0], score: bs };
}
function breached(game, sid) {
  const P = perimeter(game, sid);
  if (!P) return { open: false, gate: false };
  let open = false, gate = false;
  for (const q of P.pieces.values()) if (pieceState(game, sid, q.k)?.gone) { if (q.gate) gate = true; else open = true; }
  return { open, gate };
}
function siegeHour(game, a, t, roll) {
  const realm = realmOf(game), S = WAR.siege, T = a.target, s = realm.settlements[T], own = ownerOf(game, T);
  if (own === a.k) { goHome(game, a, t, { scar: T, wt: Math.round(t) }); return; }
  if (!atWar(game, a.k, own)) { goHome(game, a, t, { news: ['lift', a.k, own, T, 0], scar: T, wt: Math.round(t) }); return; }
  const b = copy(a), g = homeOf(game, T);
  let gn = g?.n || 0;
  b.hrs++;
  const wk = wallKind(s), stone = wk === 'city' || wk === 'castle';
  if (b.phase === 'camp' && b.hrs >= S.campHours) b.phase = 'build';
  const hit = [], gone = [];
  const dmgOf = (q) => (pieceState(game, T, q.k)?.dmg || 0) / 100;
  const pending = new Map();
  const strike = (q, d) => { const v = Math.min(1, (pending.get(q.k) ?? dmgOf(q)) + d); pending.set(q.k, v); };
  if (b.phase === 'build' || b.phase === 'bombard') {
    // the engines the camp makes for these walls
    const want = S.want[wk === 'castle' ? 'stone' : wk] || {}, order = ['ram', 'cat', 'treb', 'tower'], idx = { treb: 0, cat: 1, ram: 2, tower: 3 };
    b.bp += b.n * S.buildPer;
    for (const e of order) {
      const need = (want[e] || 0) - b.eng[idx[e]];
      if (need > 0 && b.bp >= S.cost[e]) { b.bp -= S.cost[e]; b.eng[idx[e]]++; break; }
    }
    b.bp = Math.round(Math.min(b.bp, 30) * 100) / 100;
    if (b.eng.some((v) => v > 0) || wk === 'none') b.phase = 'bombard';
    // bombardment: trebuchets on stone, catapults on a palisade, the ram on the gate
    if (b.phase === 'bombard' && wk !== 'none') {
      const F = facing(game, T, b);
      const shots = [...Array(b.eng[0]).fill(S.treb), ...Array(stone ? 0 : b.eng[1]).fill(S.cat)];
      for (const sh of shots) {
        if (!F.length || roll() > sh.hit) continue;
        // the crews keep hitting the stretch already cracked (a breach), now and then another piece near it
        const near = F.slice(0, 6), worst = near.reduce((m, q) => ((pending.get(q.k) ?? dmgOf(q)) > (pending.get(m.k) ?? dmgOf(m)) ? q : m), near[0]);
        const q = roll() < 0.7 ? worst : near[Math.min(near.length - 1, Math.floor(roll() * near.length))];
        strike(q, sh.dmg * (0.7 + 0.6 * roll()));
      }
      if (b.eng[2] > 0) {
        const G = facing(game, T, b, true)[0];
        if (G) { strike(G, (/stone/.test(realm && game.towns.layout(T)?.structs[G.k]?.[0] || '') ? S.ram.stone : S.ram.wood) * (0.8 + 0.4 * roll())); b.n = Math.max(0, b.n - S.ramLoss); lost(game, b.k, S.ramLoss); }
      }
    }
  }
  for (const [k, d] of pending) { if (d >= 1) gone.push(k); else hit.push([k, Math.round(d * 1e4) / 1e4]); }
  // the fighting this hour
  const br = breached(game, T), towers = stone && b.eng[3] > 0 && b.hrs >= 8; // (towers at the wall: after the bombardment had its time)
  for (const k of gone) { const q = perimeter(game, T)?.pieces.get(k); if (q?.gate) br.gate = true; else if (q) br.open = true; }
  const W = S.wallK[wk] * (br.open ? S.breachK : br.gate ? S.gateK : towers ? S.towerK : 1);
  const watch = Math.max(0, watchOf(s) - b.dw), D = gn + watch, lv = g?.lv || 1;
  const dPow = powerOf(D, lv) * W, aPow = powerOf(b.n, b.lv);
  // (the verdict — game/command.js, the same rules 3b plays by: the assault before the hour's fighting, the lift after it)
  const sv = { aPow, dPow: powerOf(D, lv), W, open: wk === 'none' || br.open, gate: br.gate, towers, hrs: b.hrs, share: b.n / Math.max(1, b.n0), cmd: isCmd(b), mor: b.mor };
  let la, ld;
  const forced = isCmd(b) && game.realms.H.storm?.has(b.id) && (sv.open || sv.gate || sv.towers) && sv.aPow >= WAR.cmd.stormK * sv.dPow * sv.W; // (M6: a relief coming — besiegerThink storms now)
  if (b.phase !== 'camp' && (stormOk(sv) || forced)) { la = Math.round(dPow * S.assault.att * (0.8 + 0.4 * roll())); ld = Math.round(aPow * S.assault.def * (0.8 + 0.4 * roll())); b.phase = 'assault'; }
  else { la = b.phase === 'camp' ? 0 : Math.round(powerOf(D, lv) * S.shoot * S.wallK[wk] * (0.8 + 0.4 * roll())); ld = b.phase === 'camp' ? 0 : Math.round(aPow * S.bomb * (0.8 + 0.4 * roll())); if (b.phase === 'assault') b.phase = 'bombard'; }
  if (b.hrs > S.starveAfter) ld += Math.ceil(D * S.starve);
  la = Math.min(b.n, la); ld = Math.min(D, ld);
  b.n -= la; lost(game, b.k, la); lost(game, own, ld);
  const fromGar = Math.min(gn, ld); gn -= fromGar; b.dw += ld - fromGar;
  const Dleft = gn + Math.max(0, watchOf(s) - b.dw);
  if (hit.length || gone.length) game.net.emit('realm.wall', { sid: T, hit, gone, x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10 });
  if (Dleft <= 0 && b.n > 0) { emitArmy(game, b, { gar: [[T, 0]] }); hostCapture(game, T, b.k, game.realms.armies.get(b.id), t); return; }
  if (siegeVerdict({ ...sv, aPow: powerOf(b.n, b.lv), dPow: powerOf(Dleft, lv), share: b.n / Math.max(1, b.n0) }) === 'lift') { liftSiege(game, b, t, { gar: [[T, gn]] }); return; }
  emitArmy(game, b, { gar: [[T, gn]] });
}

// ---------- host: conquest ----------
function hostCapture(game, sid, k, army = null, t = game.worldTime, o = null) {
  const realm = realmOf(game), s = realm?.settlements[sid];
  if (!s || !realm.kingdoms[k] || fallen(game, k)) return false;
  const from = ownerOf(game, sid);
  if (from === k) return false;
  const H = game.realms.H;
  // the new garrison: from the winners (half of them, up to the place's most) — 3b's live count when it took it near the
  // players (o.n); a capture without an army (debug): 30 % of the place's most
  const wn = o && Number.isFinite(o.n) ? Math.max(0, Math.round(o.n)) : army?.n;
  // (a commander's army, C.8: what the place needs — WAR.keep of its most — or stayShare of the army, up to its most; the
  //  rest marches on. Else half of the winners)
  const cap = capOf(s), stay = army ? (isCmd(army) ? Math.max(1, Math.min(cap, wn, Math.max(Math.ceil(cap * (WAR.keep[s.kind] ?? 0.5)), Math.round(wn * WAR.cmd.stayShare)))) : Math.max(1, Math.min(cap, Math.round(wn * WAR.siege.hold)))) : Math.round(cap * 0.3);
  game.net.emit('realm.capture', { sid, k, from, n: stay });
  H.placeLost.set(from, (H.placeLost.get(from) || 0) + 1);
  H.placeLost.set(k, (H.placeLost.get(k) || 0) - 1);
  // the players' houses and plots there are lost (docs/REINOS.md §13: back on sale under the new kingdom)
  game.eco?.loseAt?.(sid, 'captured', k);
  // the people come back as the new kingdom's (their colours: game/people.js builds them again with the owner)
  const rec = game.people?.live?.get(sid);
  if (rec) { for (const m of [...rec.ents.values()]) game.people._drop(rec, m); game.people.live.delete(sid); }
  H.per.delete(sid);
  if (army && o?.live) { H.held.set(army.id, stay); } // (taken near the players: the victors hold the plaza a while — 3b settles the rest)
  else if (army) {
    const left = army.n - stay, C = WAR.cmd;
    // (a commander's army with soldiers and heart left: on to the next place from the one it took — C.8)
    if (isCmd(army) && left >= WAR.minArmy && army.mor >= C.mor.cont && continueFrom(game, { ...copy(army), n: left, mor: morC(army.mor + C.mor.take), state: 'camp' }, sid, t, { taken: sid, extra: { scar: sid, wt: Math.round(t) } })) { /* (marched on) */ }
    else if (left >= 5) goHome(game, { ...copy(army), n: left, state: 'camp', mor: isCmd(army) ? morC(army.mor + C.mor.take) : army.mor }, t, { scar: sid, wt: Math.round(t) }, isCmd(army) ? { why: 'goal' } : {});
    else { H.acc.delete(army.id); game.net.emit('realm.army', { del: army.id, scar: sid, wt: Math.round(t) }); }
  }
  // a kingdom without a city falls: what it has left goes to the one that took its last city
  if (!fallen(game, from) && !placesOf(game, from).some((q) => q.kind === 'city')) {
    game.net.emit('realm.fall', { k: from, to: k });
    game.eco?.dropKingdom?.(from);
  }
  return true;
}
// 3b → 3a while an army is live (game/warfare.js report, every 2 s and at each phase): DELTAS, never a total — dn the
// soldiers fallen since the last report (lost to the kingdom: the war's weariness), dl their roster indices, gd its general
// fell, halt 1 / 0 (a column a player attacks stops on the map too / marches on); its engines. Never the soldiers' middle
// as the army's place (a march's is its clock, a battle's / a siege's the row's — the camp, not the assault inside the
// walls), never its state (3a's: docs/ref/ARMY-AI-PLAN.md B.1)
const engRow = (e) => (Array.isArray(e) ? [0, 1, 2, 3].map((i) => Math.max(0, Math.round(e[i] || 0))) : e && typeof e === 'object' ? [e.treb | 0, e.cat | 0, e.ram | 0, e.tower | 0] : null);
function hostReport(game, id, r) {
  if (!game.net.auth || !r) return false;
  const R = game.realms, a = R.armies.get(id);
  if (!a) return false;
  const b = copy(a), t = game.worldTime;
  let ch = false;
  const dn = Number.isFinite(r.dn) ? Math.max(0, Math.round(r.dn)) : 0;
  if (dn) { b.n = Math.max(0, a.n - dn); lost(game, a.k, dn); ch = true; }
  const ros = R.H.ros?.get(id);
  if (ros && Array.isArray(r.dl)) for (const i of r.dl) if (Number.isInteger(i) && i >= 0 && i < ros.m) ros.dead.add(i);
  const eng = engRow(r.eng);
  if (eng && eng.join() !== b.eng.join()) { b.eng = eng; ch = true; }
  if (r.gd && !b.gd) { b.gd = 1; ch = true; }
  if (r.halt === 1) ch = haltOn(game, b, t) || ch;
  else if (r.halt === 0) ch = haltOff(game, b, t) || ch;
  // (a siege on the ground: its phase follows on the map — PHASE3A: its endings, a retreat, the victors in the plaza, are
  //  settled, never a phase; its camp and side once 3b planned them — the row stands at the camp it raised; the town's
  //  guards its soldiers felled, gl: the garrison first, then the watch — the owner's losses)
  let gar;
  if (b.state === 'siege' && r.kind === 'siege') {
    const ph = PHASE3A[r.phase], rk = PH_RANK[b.phase] ?? -1;
    if (ph && ph !== b.phase && (PH_RANK[ph] > rk || (ph === 'bombard' && b.phase === 'assault'))) { b.phase = ph; ch = true; } // (forward only: a siege taken up on the ground past its camp raises it again at once)
    if (Array.isArray(r.camp) && r.camp.length === 2 && r.camp.every(Number.isFinite)) {
      const w = game.world, x = Math.round((w.wrapPos ? w.wrapPos(r.camp[0]) : r.camp[0]) * 100) / 100, y = Math.round(r.camp[1] * 100) / 100;
      if (x !== b.x || y !== b.y) { b.x = x; b.y = y; ch = true; }
    }
    if (Number.isInteger(r.sd) && r.sd >= 0 && r.sd <= 3 && r.sd !== b.sd) { b.sd = r.sd; ch = true; }
  }
  const gl = Number.isFinite(r.gl) ? Math.max(0, Math.round(r.gl)) : 0;
  if (gl && b.target >= 0 && (b.state === 'siege' || (b.state === 'battle' && (b.phase || '').startsWith('siege/')))) { gar = guardsLost(game, b, gl); ch = true; }
  // (bf: 3b found the battle's ground too closed and picked open ground near it — once: the rows rewritten, this army
  //  gap / 2 behind the centre, its foe gap / 2 ahead; a battle about a siege: the besiegers stand at their camp — only
  //  the other side's row moves, 3b turned the field about the camp)
  let fo = null;
  if (Array.isArray(r.bf) && r.bf.length === 4 && r.bf.every(Number.isFinite) && b.state === 'battle') {
    const f = R.armies.get(b.foe), [cx, cy, ux0, uy0] = r.bf, ul = Math.hypot(ux0, uy0) || 1, ux = ux0 / ul, uy = uy0 / ul, w = game.world, R2 = (v) => Math.round(v * 100) / 100, wp = (x) => (w.wrapPos ? w.wrapPos(x) : x);
    const sb = (b.phase || '').startsWith('siege/'), sf = (f?.phase || '').startsWith('siege/');
    if (f && f.state === 'battle' && f.foe === id && !(sb && sf)) {
      Object.assign(b, { bx: R2(wp(cx)), by: R2(cy) });
      if (!sb) Object.assign(b, { x: R2(wp(cx - ux * GAP / 2)), y: R2(cy - uy * GAP / 2) });
      fo = copy(f); Object.assign(fo, { bx: b.bx, by: b.by });
      if (!sf) Object.assign(fo, { x: R2(wp(cx + ux * GAP / 2)), y: R2(cy + uy * GAP / 2) });
      ch = true;
    }
  }
  if (ch) emitArmy(game, b, gar ? { gar } : {});
  if (fo) emitArmy(game, fo);
  return true;
}
// 3b's siege map: its phase → 3a's (warfare.js PHASE3A — the same)
const PHASE3A = { march: 'camp', camp: 'camp', build: 'build', bombard: 'bombard', assault: 'assault' };
const PH_RANK = { camp: 0, build: 1, bombard: 2, assault: 3 };
// the guards of the besieged place b's soldiers felled on the ground (gl): off its garrison first, then off its watch (dw);
// the owner counts them lost (the war's weariness) → the new garrison row (op gar)
function guardsLost(game, b, gl) {
  const T = b.target, g = homeOf(game, T), s = realmOf(game).settlements[T], own = ownerOf(game, T);
  const fromG = Math.min(g?.n || 0, gl);
  b.dw = Math.min(watchOf(s), (b.dw | 0) + gl - fromG);
  lost(game, own, gl);
  return g ? [[T, g.n - fromG]] : undefined;
}
// a live column stops to fight a player (3b's halt: 1): v 0 where its clock has it now (phase 'halt' — the only reason a
// march stands still on the map besides a commander's order) · and marches on from there (halt: 0), the clock again
function haltOn(game, b, t) {
  if ((b.state !== 'march' && b.state !== 'retreat') || !(b.v > 0) || b.phase === 'halt') return false;
  const g = routeOf(game, b), d = g ? Math.min(distAt(b, t), g.len) : b.d0;
  Object.assign(b, { phase: 'halt', v: 0, d0: Math.round(d * 100) / 100, t0: Math.round(t * 100) / 100 });
  game.realms.H.halt.set(b.id, { t0: t, cd: 0 });
  return true;
}
function haltOff(game, b, t) {
  if (b.phase !== 'halt') return false;
  Object.assign(b, { phase: '', v: WAR.march, t0: Math.round(t * 100) / 100 });
  game.realms.H.halt.set(b.id, { t0: game.realms.H.halt.get(b.id)?.t0 ?? t, cd: t + WAR.cmd.halt.cd });
  return true;
}
// a siege given up (by numbers: siegeHour; on the ground: 3b's retreat → settle): home with what is left, the news, the walls
// stay broken a while
function liftSiege(game, a, t, extra = {}, o = {}) {
  const T = a.target;
  if (isCmd(a)) a = { ...a, mor: morC(a.mor + WAR.cmd.mor.lift) }; // (the commander: a siege given up costs heart)
  goHome(game, a, t, { news: T >= 0 ? ['lift', a.k, ownerOf(game, T), T, 0] : undefined, scar: T >= 0 ? T : undefined, wt: Math.round(t), ...extra }, o);
}

// 3b → 3a: a fight played near the players is over (game/warfare.js finishForce) — its verdict is final and goes through
// the same paths as the numbers' (the losses already came as deltas): a place taken (its garrison already left there: the
// rest go home), a siege given up (liftSiege), a battle (endBattle: the loser home, the winner back to what it was doing, a
// relief that broke a siege guarding the place); the force then takes its new shape in place (warfare.js sync)
function hostSettle(game, id, r = {}) {
  if (!game.net.auth) return false;
  const R = game.realms, a = R.armies.get(id), H = R.H;
  if (!a || a.state === 'home') return false;
  const t = game.worldTime, b = copy(a), out = r.outcome;
  H.stats.settled++;
  H.acc.delete(id);
  const wt = Math.round(t), T = a.target;
  if (out === 'taken') {
    b.n = Math.max(0, b.n - (H.held.get(id) || 0)); H.held.delete(id);
    const C = WAR.cmd;
    if (isCmd(b)) b.mor = morC(b.mor + C.mor.take);
    if (isCmd(b) && T >= 0 && b.n >= WAR.minArmy && b.mor >= C.mor.cont + C.mor.take && continueFrom(game, { ...b, state: 'camp' }, T, t, { taken: T, extra: { scar: T, wt } })) return true; // (on to the next place — C.8)
    if (b.n >= 5) goHome(game, { ...b, state: 'camp' }, t, { scar: T >= 0 ? T : undefined, wt }, isCmd(b) ? { why: 'goal' } : {});
    else game.net.emit('realm.army', { del: id, scar: T >= 0 ? T : undefined, wt });
    return true;
  }
  if (a.state === 'siege') { // (given up: home with what is left)
    if (b.n < WAR.battle.wipe) game.net.emit('realm.army', { del: id, news: T >= 0 ? ['lift', a.k, ownerOf(game, T), T, 0] : undefined, scar: T >= 0 ? T : undefined, wt });
    else liftSiege(game, b, t, {}, { wait: Number.isFinite(r.rt) ? r.rt : 0 }); // (rt: the retreat its soldiers still play at the camp — the map's clock waits for it)
    return true;
  }
  if (a.state === 'battle') {
    const f = R.armies.get(a.foe);
    if (f && f.state === 'battle' && f.foe === id) { const o = copy(f); if (out === 'won') endBattle(game, b, o, t); else endBattle(game, o, b, t); } // (both sides at once: the other's settle finds it done)
    else if (out === 'won') emitArmy(game, resume(game, b, t));
    else if (b.n < WAR.battle.wipe) game.net.emit('realm.army', { del: id });
    else goHome(game, resume(game, b, t), t);
    return true;
  }
  return true;
}

// ---------- host: the hand-off to phase 3b (§12) ----------
// a fight whose end 3b is playing out (the victors in the plaza, a rout, a retreat): 3b settles it — leave it be
const finishing = (F) => !F.done && !F.leaving && ((F.kind === 'siege' && (F.phase === 'held' || F.phase === 'retreat')) || (F.kind === 'battle' && (F.phase === 'rout' || F.phase === 'won')));
// does army a march with an enlisted follower of its own beside it (phase 3c: the escort label game/army.js shows) — or in
// the simulation (game/sim.js)? Every march keeps its clock now, live or not (owner: "esses dois exércitos ficaram
// travados", "dois exércitos passaram entre eles e não aconteceu nada", "um exército chegou em uma vila e não começou o
// cerco", "a fonte de verdade tem que começar no mundo de verdade"): this only names the escort
const keepsMarching = (game, a) => !!game.sim?.on || !!game.army?.escorted?.(a);
// the players that make the armies near them live (3b): in the simulation above 5x nobody (the world map only: the local world
// runs at 1x while the clock races — everything stays in the numbers)
const presentPlayers = (game) => allPlayers(game).filter((p) => p && !p.dead && !(p.ghost && game.sim?.on && game.sim.speed > 5));
// a march standing still with no commander's reason (an old save's frozen live march): its clock runs again from where it
// stands (3b never moves the clock: only explicit 'halt' / 'wait' rows stop it)
function runClock(b, t) {
  if ((b.state !== 'march' && b.state !== 'retreat') || b.v > 0 || b.phase === 'halt' || b.phase === 'wait') return false;
  b.t0 = Math.round(t * 100) / 100; b.v = WAR.march;
  return true;
}
// the engagement groups of the field armies (liveness goes by group, never by army: a battle's two sides are live together,
// a siege with the place it besieges): a march, a retreat, a camp alone — at its place on the clock; a battle: both armies
// (and the place, for a battle about a siege); a siege: its army and the place
function liveGroups(game, t) {
  const R = game.realms, S = realmOf(game).settlements, seen = new Set(), out = [];
  for (const id of fieldIds(R)) {
    if (seen.has(id)) continue;
    const a = R.armies.get(id);
    if (!a) continue;
    const ids = [id], f = a.state === 'battle' && a.foe ? R.armies.get(a.foe) : null;
    if (f && f.state === 'battle' && !seen.has(f.id)) ids.push(f.id);
    const pts = [];
    for (const q of ids) {
      seen.add(q);
      const x = placeArmy(game, R.armies.get(q), t), cw = campAt(game, x, t);
      pts.push(cw ? cw[0] : x.x, cw ? cw[1] : x.y);
      if (x.state === 'battle' && (x.bx || x.by)) pts.push(x.bx, x.by); // (the battle's centre)
      const s = x.target >= 0 && (x.state === 'siege' || (x.state === 'battle' && (x.phase || '').startsWith('siege'))) ? S[x.target] : null;
      if (s) pts.push(s.x, s.y);
    }
    out.push({ ids, pts });
  }
  return out;
}
const PENDING_MAX = 5; // s: a battle side waiting longer than this for its other side goes back to the numbers with its group
const HB_OUT = 60; // s: a siege handed back because 3b could not play it (its place not made here, its plan failing) stays in the numbers at least this long
// an army handed back to the numbers (nobody near): what 3b played is kept — the losses (deltas), the engines, the siege's
// progress, its general fallen; a fight 3b was ending is settled first (warfare.js dematerialize: a verdict is final); the
// march's clock never stopped (its place is the clock's — a halt ends: it marches on)
function handBack(game, a, t) {
  const WF = game.warfare, R = game.realms;
  let r = null;
  try { r = WF.dematerialize?.(a.id) || null; } catch (e) { console.error(e); }
  const cur = R.armies.get(a.id);
  if (!cur) { R.H.held.delete(a.id); return; }
  const b = copy(cur);
  b.live = 0;
  let gar;
  if (r) {
    const dn = Number.isFinite(r.dn) ? Math.max(0, Math.round(r.dn)) : 0;
    if (dn) { b.n = Math.max(0, b.n - dn); lost(game, b.k, dn); }
    const ros = R.H.ros?.get(a.id);
    if (ros && Array.isArray(r.dl)) for (const i of r.dl) if (Number.isInteger(i) && i >= 0 && i < ros.m) ros.dead.add(i);
    if (r.gd) b.gd = 1;
    const eng = engRow(r.eng);
    if (eng) b.eng = eng;
    const gl = Number.isFinite(r.gl) ? Math.max(0, Math.round(r.gl)) : 0;
    if (gl && b.target >= 0 && (b.state === 'siege' || (b.state === 'battle' && (b.phase || '').startsWith('siege/')))) gar = guardsLost(game, b, gl);
    if (b.state === 'siege' && r.siege && typeof r.siege === 'object') {
      for (const k of ['hrs', 'dw', 'bp']) if (Number.isFinite(r.siege[k])) b[k] = r.siege[k];
      if (r.siege.phase) b.phase = String(r.siege.phase).slice(0, 10);
    }
  }
  if (R.H.held.has(a.id)) { b.n = Math.max(0, b.n - R.H.held.get(a.id)); R.H.held.delete(a.id); } // (a place taken here: its garrison stays there)
  haltOff(game, b, t);
  runClock(b, t);
  if (b.n <= 0) { R.H.acc.delete(a.id); game.net.emit('realm.army', { del: a.id, gar }); } else emitArmy(game, b, gar ? { gar } : {});
}
function liveCheck(game, t) {
  const WF = game.warfare;
  if (!WF) return;
  const R = game.realms, H = R.H, P = presentPlayers(game), w = game.world;
  // the soldiers of an army that is no more in the field (merged into its campaign, back home, wiped): they walk away out of
  // sight; the rosters and halts of armies gone are forgotten
  for (const F of [...WF.forces.values()]) { if (!F.army || !/^a\d+$/.test(F.id)) continue; const a = R.armies.get(F.id); if (!a || a.state === 'home') { try { WF.leave?.(F.id); } catch (e) { console.error(e); } } }
  for (const id of [...H.ros.keys()]) { const a = R.armies.get(id); if ((!a || a.state === 'home') && !WF.forces.has(id)) H.ros.delete(id); }
  for (const [id, h] of [...H.halt]) if (!R.armies.has(id) || (t > h.cd && R.armies.get(id).phase !== 'halt')) H.halt.delete(id);
  // a halt with no column fighting on the ground any more (handed back, a force gone, past its longest): it marches on
  for (const id of fieldIds(R)) {
    const a = R.armies.get(id);
    if (!a || a.phase !== 'halt' || (a.state !== 'march' && a.state !== 'retreat')) continue;
    const F = WF.forces.get(id), h = H.halt.get(id);
    if (a.live && F?.kind === 'march' && !F.done && h && t - h.t0 <= WAR.cmd.halt.max + 5) continue;
    const b = copy(a);
    if (haltOff(game, b, t)) emitArmy(game, b);
  }
  // (a battle side still waiting for its other side: only for a moment — else its group goes back to the numbers)
  const stale = new Set();
  for (const F of WF.forces.values()) if (F.kind === 'pending' && t - (F.t0 ?? t) > PENDING_MAX) stale.add(F.id);
  // (a siege 3b cannot play goes back to the numbers — siegeAI.js handBack — and its group counts as out of range: its place
  //  not made here for 90 s ('ready'): HB_OUT s, then in again only once the place is ready here · its plan failing
  //  ('plan'): until the players leave · at least HB_OUT s either way — never a live / numbers cycle in front of them)
  const hb = H.hb || (H.hb = new Map());
  // (a cooldown is for that siege only: its army fighting a battle, gone home, at another place — forgotten)
  for (const [id, e] of [...hb]) { const a = R.armies.get(id); if (!a || a.state !== e.st || a.target !== e.tg) hb.delete(id); }
  for (const G of liveGroups(game, t)) {
    let d = Infinity;
    for (const p of P) for (let i = 0; i < G.pts.length; i += 2) d = Math.min(d, Math.hypot(w.dx(p.x, G.pts[i]), p.y - G.pts[i + 1]));
    const A = G.ids.map((id) => R.armies.get(id)), all = A.every((a) => a.live), any = A.some((a) => a.live);
    const ask = G.ids.map((id) => WF.forces.get(id)?.handBack).find(Boolean);
    if (!any) for (const id of G.ids) {
      const e = hb.get(id), a = R.armies.get(id);
      if (e && t >= e.u && (d > WAR.liveOut || (e.why === 'ready' && a?.target >= 0 && game.towns?.ready?.(a.target)))) hb.delete(id);
    }
    // (a cooling member keeps its group out only while none of it is live: one live member pulls the rest in — liveness is
    //  the group's, never one side on the ground and the other in the numbers)
    const cool = !any && G.ids.some((id) => hb.has(id));
    if (any && (d > WAR.liveOut || ask || G.ids.some((id) => stale.has(id)))) {
      const why = d > WAR.liveOut ? 'far' : ask ? 'ask:' + ask : 'stale';
      (H.hbLog || (H.hbLog = [])).push([+t.toFixed(1), G.ids.join('+'), why, Math.round(d)]); if (H.hbLog.length > 40) H.hbLog.shift();
      if (ask) for (const id of G.ids) { const a = R.armies.get(id); if (a) hb.set(id, { u: t + HB_OUT, why: ask === 'ready' ? 'ready' : 'plan', st: a.state, tg: a.target }); }
      for (const id of G.ids) { const a = R.armies.get(id); if (a) handBack(game, a, t); }
      continue;
    }
    if (!all && !cool && (d < WAR.live || (any && d <= WAR.liveOut))) {
      // in: every member live in one pass (a member already live pulls the rest in), then 3b plays each in its shape
      for (const id of G.ids) hb.delete(id);
      for (const a of A) if (!a.live) { const b = copy(a); b.live = 1; runClock(b, t); emitArmy(game, b); }
      for (const id of G.ids) { try { WF.sync?.(R.armies.get(id)); } catch (e) { console.error(e); } }
      continue;
    }
    // while live: 3b's force kept in the army's shape and numbers (a no-op when they match)
    if (all) for (const id of G.ids) {
      let a = R.armies.get(id);
      if (!a) continue;
      const b = copy(a);
      if (runClock(b, t)) { emitArmy(game, b); a = R.armies.get(id); }
      try { WF.sync?.(a); } catch (e) { console.error(e); }
    }
  }
}

// ---------- host: campaign plans ----------
function plan(game, t) {
  const R = game.realms, realm = realmOf(game), H = R.H, hr = HOURLEN(game), defended = new Set(), offended = new Set();
  for (const [key, r] of [...R.rels]) {
    if (r.r !== 'war') continue;
    const [x, y] = key.split('.').map(Number);
    for (const [s, e] of [[x, y], [y, x]]) {
      if (fallen(game, s) || fallen(game, e)) continue;
      if (H.planOnly != null && s !== H.planOnly) continue; // (tests: the plans of one kingdom only)
      const at = H.planAt.get(s + '>' + e) || 0;
      if (t < at) continue;
      H.planAt.set(s + '>' + e, t + WAR.planEvery * hr * (0.8 + 0.4 * h01(s, e, Math.floor(t))));
      // (the commanders on — M6, C.9: the kingdom's defence first, once a plan: reliefs sized to win, blocks, holds)
      //  (M8, C.10: then its offence, once a plan, across all its wars — the goals, the budget, the best targets; the
      //  strategy off: the old attack below, the defence still kingdomDefend's)
      if (WAR.cmd.on !== false) {
        if (!defended.has(s)) { defended.add(s); kingdomDefend(game, s, t); }
        if (strategyOn()) { if (!offended.has(s)) { offended.add(s); kingdomOffend(game, s, t); } continue; }
      }
      // relief (the commanders off only): a place of ours besieged by them (live too: a siege played near the players is
      // relieved like any other)
      else for (const A of siegeIndex(game).values()) {
        if (A.k !== e || ownerOf(game, A.target) !== s) continue;
        if ([...R.armies.values()].some((q) => q.k === s && q.mission === 'relief' && q.target === A.target)) continue;
        sendForce(game, s, A.target, powerOf(A.n, A.lv) * WAR.reliefK, 'relief', ['relief', s, e, A.target, 0], t);
      }
      // an attack: one campaign at a time per war and side
      if ([...R.armies.values()].some((q) => q.k === s && q.mission === 'attack' && q.target >= 0 && ownerOf(game, q.target) === e)) continue;
      const mine = placesOf(game, s).map((q) => q.id);
      if (!mine.length) continue;
      const D = dijkstra(realm, mine, WAR.maxRoute, passFor(game, s));
      const cand = [];
      for (const q of realm.settlements) {
        if (ownerOf(game, q.id) !== e || siegeIndex(game).has(q.id)) continue;
        const d = D.dist[q.id] < Infinity ? D.dist[q.id] : crowDist(game, mine, q) * WAR.overlandK; // (no road: across country)
        if (!(d <= WAR.overland * WAR.overlandK)) continue;
        const def = defenseOf(game, q.id);
        // (the commanders on: no daily noise — the same target until it is taken or given up (goal memory); ties by a hash
        //  of the world, the kingdom and the place)
        const cm = WAR.cmd.on !== false, score = d + def.pow * 3 + (q.kind === 'city' ? 500 : q.kind === 'castle' ? 250 : 0) - (q.k === s ? 400 : 0) + (cm ? 0 : h01(q.id, s, R.day) * 120);
        cand.push([score, cm ? hc01(seedOf(game), s, q.id) : q.id, q.id, def.pow]);
      }
      cand.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
      for (const [, , T, dp] of cand.slice(0, 5)) if (sendForce(game, s, T, dp * WAR.force, 'attack', ['march', s, e, T, 0], t)) break;
    }
  }
}
// gather the soldiers of kingdom k's places near target T until `need` power: one army per contingent (≤ WAR.contingents)
// The commanders on (WAR.cmd.on, C.3): the armies are cmd 1 with the goal (take / relieve T); an attack needs takeK / boldness
// × the defence (o.fixed: the need given — dbg.attack) counted with the starting morale, the muster keeps it as nd and leaves
// only with it (simStep); its contingents are the places nearest the muster by road
function sendForce(game, k, T, need, mission, news, t, o = {}) {
  const far = mission === 'attack' && strategyOn() ? WAR.maxRoute : WAR.muster; // (M8: an offence's pool goes as far as its targets — one limit)
  const realm = realmOf(game), D = dijkstra(realm, [T], far, passFor(game, k)), sT = realm.settlements[T];
  const cm = WAR.cmd.on !== false, mf = cm ? morF(WAR.cmd.mor.start) : 1, pk = (n, lv) => powerOf(n, lv) * mf;
  if (cm && mission === 'attack' && !o.fixed) need = WAR.cmd.takeK / boldOf(game, k) * defenseOf(game, T).pow;
  const pool = [], byRoad = placesOf(game, k).some((q) => q.id !== T && D.dist[q.id] < Infinity), thr = cm ? threatOf(game, k, t) : null; // (M6: a threatened place keeps more)
  for (const q of placesOf(game, k)) {
    if (q.id === T || siegeIndex(game).has(q.id)) continue;
    // by road from the places within the muster distance; with no road to the target at all, across country from the
    // nearest places of the same land mass
    const d = D.dist[q.id] < Infinity ? D.dist[q.id] : byRoad ? Infinity : Math.hypot(game.world.dx(q.x, sT.x), q.y - sT.y) * WAR.overlandK;
    if (!(d <= (byRoad ? far : WAR.overland * WAR.overlandK))) continue;
    const g = homeOf(game, q.id);
    if (!g) continue;
    const keep = keepOf(q, thr), n = g.n - keep;
    if (n >= 3) pool.push([d, q.id, n, g.lv]);
  }
  pool.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (!pool.length) return false;
  // the muster: the strongest garrison among the places nearest the target (a castle before a village); the others within
  // WAR.joinRange of it join there, and the campaign marches as ONE army (fewer, bigger battles)
  const near = pool.filter((p) => p[0] <= pool[0][0] + 400).sort((p, q) => powerOf(q[2], q[3]) - powerOf(p[2], p[3]) || p[0] - q[0]);
  const [, msid, mn, mlv] = near.find((p) => pathTo(game, D, p[1], T)) || [];
  if (msid == null) return false;
  const Dm = dijkstra(realm, [msid], WAR.joinRange, passFor(game, k));
  let pow = pk(mn, mlv);
  const go = [];
  for (const [, sid, n, lv] of cm ? pool.slice().sort((p, q) => Dm.dist[p[1]] - Dm.dist[q[1]] || p[1] - q[1]) : pool) { // (the commanders: the places nearest the muster — never one far behind it)
    if (pow >= need * 1.15 || go.length + 1 >= WAR.contingents) break;
    if (sid === msid || n < 6 || !(Dm.dist[sid] < Infinity)) continue; // (a handful of villagers is not worth the march)
    go.push([sid, n]); pow += pk(n, lv);
  }
  if (pow < need || mn + go.reduce((s, q) => s + q[1], 0) < WAR.minArmy) return false; // (too weak, or a handful: no campaign)
  if (o.dry) return true; // (M6: only whether it could — an ally's relief)
  const T0 = Math.round(t * 100) / 100, goal = mission === 'relief' ? 'relieve' : 'take';
  const fields = cm ? { cmd: 1, goal, gs: T, gt: T0, mor: WAR.cmd.mor.start, nd: Math.round(need * 100) / 100, why: '' } : null;
  if (!go.length) { news[4] = mn; return !!launch(game, k, msid, T, mn, mission, D, news, t, { fields }); }
  const M = launch(game, k, msid, T, mn, mission, D, null, t, { muster: true, fields });
  if (!M) return false;
  for (const [sid, n] of go) launch(game, k, sid, msid, n, 'join', Dm, null, t, { grp: M.id, fields: cm ? { ...fields, nd: 0 } : null });
  return true;
}
// the straight distance from the nearest of `sids` to place q
function crowDist(game, sids, q) {
  const S = realmOf(game).settlements;
  let d = Infinity;
  for (const id of sids) { const s = S[id]; if (realmOf(game).kingdoms[s.k].comp !== realmOf(game).kingdoms[q.k].comp) continue; d = Math.min(d, Math.hypot(game.world.dx(s.x, q.x), s.y - q.y)); }
  return d;
}

// ---------- host: the kingdoms' strategy (docs/ref/ARMY-AI-PLAN.md C.10, M8 — behind WAR.cmd.strategy) ----------
// every war has a goal for each side (the rel row's ga / gb: the place it wants); the offence keeps a budget of campaigns
// across the wars, the most favourable war first, and picks its targets by what they are worth to the war; a war is
// declared only with a goal in reach and the power for it; the peace comes sooner once a goal is held or the war is
// hopeless, and the truce is longer after places changed hands
const strategyOn = () => WAR.cmd.on !== false && WAR.cmd.strategy !== false;
// kingdom k's goal in its war with e (−1: none)
function goalOf(game, k, e) { const r = game.realms.rels.get(relKey(k, e)); return r ? ((k < e ? r.ga : r.gb) ?? -1) : -1; }
// the roads out of kingdom k's places (≤ maxRoute, never through a place of its enemies)
function reachOf(game, k) { const mine = placesOf(game, k).map((q) => q.id); return mine.length ? { mine, D: dijkstra(realmOf(game), mine, WAR.maxRoute, passFor(game, k)) } : null; }
// how far place q is from those places: by road, else across country (the same land mass, ≤ WAR.overland) — else Infinity
function reachTo(game, rc, q) {
  const d = rc.D.dist[q.id];
  if (d < Infinity) return d;
  const c = crowDist(game, rc.mine, q) * WAR.overlandK;
  return c <= WAR.overland * WAR.overlandK ? c : Infinity;
}
// what place q is worth to kingdom k in its war (C.2): its kind, a capital, k's of old, k's war goal
const warValue = (game, k, q, goal) => placeValue({ kind: q.kind, capital: realmOf(game).kingdoms[q.k]?.capital === q.id, own: q.k === k, goal: q.id === goal });
// the aggressor's goal (C.10): the place of e in reach worth most to k for its road — value / (1 + road / 800); −1: none
function pickGoal(game, k, e, rc = reachOf(game, k)) {
  if (!rc) return -1;
  const seed = seedOf(game);
  let best = -1, bs = -Infinity, bh = Infinity;
  for (const q of placesOf(game, e)) {
    const d = reachTo(game, rc, q);
    if (!(d < Infinity)) continue;
    const s = warValue(game, k, q, -1) / (1 + d / 800), h = hc01(seed, k, q.id);
    if (s > bs + 1e-9 || (Math.abs(s - bs) <= 1e-9 && h < bh)) { best = q.id; bs = s; bh = h; }
  }
  return best;
}
// the victim's goal: a place of its own the aggressor took (the nearest its capital), else the aggressor's place nearest
// its capital
function victimGoal(game, vs, by) {
  const realm = realmOf(game), K = realm.kingdoms[vs], c = capitalOf(game, vs) || realm.settlements[K.capital];
  const d = (q) => crowD(game, q.x, q.y, c.x, c.y), theirs = placesOf(game, by).filter((q) => realm.kingdoms[q.k].comp === K.comp);
  const lost = theirs.filter((q) => q.k === vs), L = lost.length ? lost : theirs;
  return L.length ? L.reduce((a, q) => (d(q) < d(a) - 1e-9 || (Math.abs(d(q) - d(a)) <= 1e-9 && q.id < a.id) ? q : a)).id : -1;
}
// Q of a declaration (C.10): the aggressor's power against the victim's and its allies' that can reach the aggressor
function declareQ(game, by, vs, P = (k) => strength(game, k)) {
  const realm = realmOf(game);
  let d = P(vs);
  for (const x of alliesOf(game, vs)) if (x !== by && !fallen(game, x) && canReach(realm, x, by)) d += P(x);
  return d > 0 ? P(by) / d : Infinity;
}
// a declaration of war by `by` on `vs` (dayTick, dbg.declare): the strategy on — only with a goal in reach and
// Q ≥ declareRatio (homeRatio with a players' kingdom in the pair); the victim's allies join it (a defensive pact). True
// when declared
function declareWar(game, by, vs, day, o = {}) {
  const R = game.realms, realm = realmOf(game), net = game.net, C = WAR.cmd, P = o.P || ((k) => strength(game, k));
  let ga = -1, gb = -1;
  if (strategyOn()) {
    ga = pickGoal(game, by, vs);
    if (ga < 0) { R.H.stats.noGoal = (R.H.stats.noGoal || 0) + 1; return false; } // (nothing of theirs in reach: no war)
    if (declareQ(game, by, vs, P) < (o.home ? C.homeRatio : C.declareRatio)) { R.H.stats.noRatio = (R.H.stats.noRatio || 0) + 1; return false; }
    gb = victimGoal(game, vs, by);
  }
  net.emit('realm.rel', { a: by, b: vs, rel: 'war', by, why: 'declare', ...(strategyOn() ? { ga, gb } : {}) });
  // a defensive pact: the victim's allies join against the aggressor
  for (const x of alliesOf(game, vs)) {
    if (x === by || R.rels.get(relKey(x, by)) || !canReach(realm, x, by) || inGrace(game, x, day) || warsOf(game, x) >= WAR.maxWarsPer) continue;
    net.emit('realm.rel', { a: x, b: by, rel: 'war', by: x, why: 'pact', ...(strategyOn() ? { ga: pickGoal(game, x, by), gb: victimGoal(game, by, x) } : {}) });
  }
  return true;
}
// the places taken between kingdoms a and b in their war (the rel row's tally — la / lb / lc, counted by realm.capture: the
// news ring keeps only the world's last WAR.news events): { n (both ways), lostA (a's taken by b), lostB, last (the day of
// the last one, −1) }
function capturesBetween(game, a, b) {
  const r = game.realms.rels.get(relKey(a, b));
  if (!r || r.r !== 'war') return { n: 0, lostA: 0, lostB: 0, last: -1 };
  const lostA = (a < b ? r.la : r.lb) | 0, lostB = (a < b ? r.lb : r.la) | 0;
  return { n: lostA + lostB, lostA, lostB, last: r.lc ?? -1 };
}
// the chance of peace a day of the war a × b (C.10): the weariness above peaceAt, + a side holding its goal, + a hopeless
// side (under half the other's power, a place lost in this war), + a stale war (≥ 12 days, no place taken in 6)
function peaceChance(game, a, b, r, day, P) {
  const C = WAR.cmd, wmax = Math.max(r.wa, r.wb), cap = capturesBetween(game, a, b), ga = goalOf(game, a, b), gb = goalOf(game, b, a);
  let p = Math.max(0, (wmax - WAR.peaceAt) * WAR.peaceP);
  if ((ga >= 0 && ownerOf(game, ga) === a) || (gb >= 0 && ownerOf(game, gb) === b)) p += C.goalPeace;
  if ((P(a) < 0.5 * P(b) && cap.lostA >= 1) || (P(b) < 0.5 * P(a) && cap.lostB >= 1)) p += C.hopelessPeace;
  if (day - r.since >= 12 && !(cap.last >= day - 6)) p += C.stalePeace;
  return { p, cap: cap.n };
}
// kingdom k's offence (C.10; its plan, after its defence — dbg.offend): the war goals re-aimed where lost or out of reach;
// nothing while a place of its own is in grave danger (sev ≥ 1) with nobody answering; a budget of take campaigns
// (1 + one per perCampaign soldiers to spare, ≤ offMax) across its wars, the most favourable war first (its power against
// the enemy's), one campaign a war at a time (a siege of ours stuck below startK lets one more go to it: a reinforcement)
function kingdomOffend(game, k, t) {
  const C = WAR.cmd, R = game.realms, realm = realmOf(game), H = R.H;
  if (!strategyOn() || fallen(game, k)) return 0;
  const foes = enemiesOf(game, k).filter((e) => !fallen(game, e));
  const rc = foes.length ? reachOf(game, k) : null;
  if (!rc) return 0;
  // the goals: one a war (a goal held stays — the peace counts it; one taken by another kingdom or out of reach re-aims)
  for (const e of foes) {
    const g = goalOf(game, k, e), o = g >= 0 ? ownerOf(game, g) : -1;
    if (o === k || (o === e && reachTo(game, rc, realm.settlements[g]) < Infinity)) continue;
    const ng = pickGoal(game, k, e, rc);
    if (ng !== g) game.net.emit('realm.goal', { a: k, b: e, ga: ng });
  }
  // the defence first: a place of ours in grave danger with nobody coming to it — no offence now
  const thr = threatOf(game, k, t);
  for (const [sid, o] of thr) {
    if (ownerOf(game, sid) !== k || o.th < WAR.force * defenseOf(game, sid).pow) continue;
    if (![...R.armies.values()].some((q) => q.k === k && q.state !== 'retreat' && q.state !== 'home' && (q.mission === 'defend' || q.mission === 'relief') && (q.gs === sid || q.target === sid))) { H.stats.offHeld = (H.stats.offHeld || 0) + 1; return 0; }
  }
  // the budget
  let spare = 0, spareP = 0;
  for (const q of placesOf(game, k)) {
    if (siegeIndex(game).has(q.id)) continue;
    const g = homeOf(game, q.id), n = g ? g.n - keepOf(q, thr) : 0;
    if (n > 0) { spare += n; spareP += powerOf(n, g.lv); }
  }
  const budget = Math.min(C.offMax, 1 + Math.floor(spare / C.perCampaign)), bold = boldOf(game, k);
  const going = (q, e) => q.k === k && q.mission === 'attack' && q.state !== 'retreat' && q.state !== 'home' && q.target >= 0 && (e == null ? foes.includes(ownerOf(game, q.target)) : ownerOf(game, q.target) === e);
  const stuck = (q) => q.state === 'siege' && sigmaOf(game, q, q.target) < C.startK / bold;
  let act = 0;
  for (const q of R.armies.values()) if (going(q)) act++;
  if (act >= budget) return 0;
  // the wars, the most favourable first
  const Pk = strength(game, k), order = foes.map((e) => [Pk / Math.max(1e-6, strength(game, e)), e]).sort((p, q) => q[0] - p[0] || p[1] - q[1]);
  let sent = 0;
  for (const [, e] of order) {
    if (act >= budget) break;
    const mine = [...R.armies.values()].filter((q) => going(q, e));
    if (mine.some((q) => !stuck(q))) continue; // (one campaign a war at a time)
    if (offendWar(game, k, e, t, rc, spareP, mine.find(stuck) || null)) { act++; sent++; }
  }
  return sent;
}
// one campaign of kingdom k in its war with e: the targets by S(q) = value + 2 · [its goal] + [on the way to the goal] −
// road / 500 − defence / what k has to spare; the need takeK / boldness × the defence + supK × the enemy's support there
// (o: a siege of ours stuck there — only its place, the need less what besieges it)
function offendWar(game, k, e, t, rc, spareP, stuckAt = null) {
  const C = WAR.cmd, realm = realmOf(game), seed = seedOf(game), bold = boldOf(game, k), goal = goalOf(game, k, e);
  const gS = goal >= 0 && ownerOf(game, goal) === e ? realm.settlements[goal] : null;
  const Dg = gS ? dijkstra(realm, [goal], WAR.maxRoute * 1.5, passFor(game, k)) : null;
  let front = Infinity;
  if (Dg) for (const id of rc.mine) front = Math.min(front, Dg.dist[id]);
  const cand = [];
  for (const q of realm.settlements) {
    if (ownerOf(game, q.id) !== e) continue;
    const sg = siegeIndex(game).get(q.id);
    if (stuckAt ? q.id !== stuckAt.target : sg) continue; // (besieged: by others — no; by us — only stuck, to reinforce it)
    const road = reachTo(game, rc, q);
    if (!(road < Infinity) || (rc.D.dist[q.id] < Infinity && road > WAR.maxRoute)) continue;
    const def = defenseOf(game, q.id).pow;
    const S = warValue(game, k, q, goal) + (q.id === goal ? 2 : 0) + (Dg && front < Infinity && Dg.dist[q.id] < 0.6 * front ? 1 : 0) - road / 500 - def / Math.max(1, spareP);
    cand.push([S, hc01(seed, k, q.id), q.id, def]);
  }
  cand.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
  for (const [, , T, def] of cand.slice(0, 5)) {
    const s = realm.settlements[T];
    let need = C.takeK / bold * def + C.supK * supportOf(game, e, k, s.x, s.y, new Set(), t);
    if (stuckAt) need = Math.max(WAR.minArmy, need - powerNow(stuckAt));
    if (sendForce(game, k, T, need, 'attack', ['march', k, e, T, 0], t, { fixed: true })) return true;
  }
  return false;
}

// ---------- host: the daily diplomacy ----------
// the pairs of kingdoms that have relations: neighbours (a border, or a road across free land) and — on one land mass —
// rivals whose capitals are within WAR.rivalRange (no border: their tension grows slower, their armies march across
// country); `far` marks the latter
const PAIRS = new WeakMap();
function neighbourPairs(game) {
  const realm = realmOf(game);
  let base = PAIRS.get(realm);
  if (!base) {
    base = [];
    for (const K of realm.kingdoms) for (const j of K.neighbours) if (K.id < j && canReach(realm, K.id, j)) base.push([K.id, j, 0]);
    for (const A of realm.kingdoms) for (const B of realm.kingdoms) {
      if (A.id >= B.id || !canReach(realm, A.id, B.id) || base.some((p) => p[0] === A.id && p[1] === B.id)) continue;
      const a = realm.settlements[A.capital], b = realm.settlements[B.capital];
      if (Math.hypot(game.world.dx(a.x, b.x), a.y - b.y) <= WAR.rivalRange) base.push([A.id, B.id, 1]);
    }
    PAIRS.set(realm, base);
  }
  const out = base.slice();
  for (const [key] of game.realms.rels) { const [x, y] = key.split('.').map(Number); if (!out.some((p) => p[0] === x && p[1] === y)) out.push([x, y, 1]); }
  return out;
}
function dayTick(game, day, mult) {
  const R = game.realms, realm = realmOf(game), net = game.net, T = WAR.tension, H = R.H;
  const roll = () => net.roll();
  // the home armies: recruits (a place under siege recruits nobody), the level of the kingdom's people (§7b)
  const gar = [];
  for (const s of realm.settlements) {
    const g = homeOf(game, s.id);
    if (!g) continue;
    const cap = capOf(s), war = enemiesOf(game, g.k).length > 0;
    let n = g.n;
    if (!siegeIndex(game).has(s.id) && n < cap) n = Math.min(cap, n + Math.ceil(cap * WAR.recruit * (war ? WAR.recruitWar : 1) * mult));
    else if (n > cap) n = cap; // (never more than its maximum: the extra men go home — a garrison over it after a return / a test)
    gar.push([s.id, n, realmNpcLevel(game, s)]);
  }
  // tensions
  const pow = new Map();
  const P = (k) => { if (!pow.has(k)) pow.set(k, strength(game, k)); return pow.get(k); };
  const pairs = neighbourPairs(game).filter(([a, b]) => !fallen(game, a) && !fallen(game, b));
  const tens = [], home = homeKingdoms(game);
  for (const [a, b, far] of pairs) {
    const key = relKey(a, b), r = R.rels.get(key);
    let t = R.tens.get(key) ?? T.init[0];
    let d = (T.base[0] + (T.base[1] - T.base[0]) * h01(realm.seed, a, b, 7)) * (far ? WAR.rivalBase : 1);
    const pa = P(a), pb = P(b);
    if (pa > pb * 1.4 || pb > pa * 1.4) d += T.rival;
    d += T.grudge * Math.min(3, R.past.get(key) || 0);
    if (placesOf(game, a).some((q) => q.k === b) || placesOf(game, b).some((q) => q.k === a)) d += T.lostLand;
    if (home.has(a) || home.has(b)) d += T.home; // (the players' kingdom: the war comes to them too)
    if (r?.r === 'ally') d += T.ally;
    if (r?.r === 'truce') d += T.truce;
    if ((r?.r !== 'war') && (warsOf(game, a) || warsOf(game, b)) && !home.has(a) && !home.has(b)) d += T.busy;
    d += (roll() - 0.5) * T.noise;
    t = clamp(t * T.keep + d * mult, 0, 100);
    tens.push([key, Math.round(t * 10) / 10]);
  }
  // war weariness
  const weary = [];
  for (const [key, r] of R.rels) {
    if (r.r !== 'war') continue;
    const [a, b] = key.split('.').map(Number), Wy = WAR.weary;
    const wa = clamp(r.wa + (Wy.day + (H.lost.get(a) || 0) * Wy.perSoldier + (H.placeLost.get(a) || 0) * (H.placeLost.get(a) > 0 ? Wy.placeLost : -Wy.placeWon)) * 1, 0, 100);
    const wb = clamp(r.wb + (Wy.day + (H.lost.get(b) || 0) * Wy.perSoldier + (H.placeLost.get(b) || 0) * (H.placeLost.get(b) > 0 ? Wy.placeLost : -Wy.placeWon)) * 1, 0, 100);
    weary.push([key, Math.round(wa), Math.round(wb)]);
  }
  H.lost.clear(); H.placeLost.clear();
  net.emit('realm.day', { day, gar, tens, weary });
  if (H.noDiplo) return; // (tests: the AI's diplomacy paused — dbg.stop)
  // truces ending
  for (const [key, r] of [...R.rels]) if (r.r === 'truce' && day >= r.until) { const [a, b] = key.split('.').map(Number); net.emit('realm.rel', { a, b, rel: 'neutral', why: 'expire' }); }
  // peace: the weary sue for it
  for (const [key, r] of [...R.rels]) {
    if (r.r !== 'war') continue;
    const [a, b] = key.split('.').map(Number), wmax = Math.max(r.wa, r.wb);
    if (strategyOn()) { // (M8, C.10: the goals, a hopeless side, a stale war — and a longer truce after places changed hands)
      const { p, cap } = peaceChance(game, a, b, r, day, P);
      if (p > 0 && roll() < p) net.emit('realm.rel', { a, b, rel: 'truce', until: day + WAR.truceDays + 2 * cap, why: 'peace' });
      continue;
    }
    let p = wmax > WAR.peaceAt ? (wmax - WAR.peaceAt) * WAR.peaceP : 0;
    if (day - r.since >= 10) p += 0.15;
    if (p > 0 && roll() < p) net.emit('realm.rel', { a, b, rel: 'truce', until: day + WAR.truceDays, why: 'peace' });
  }
  // alliances made and broken
  for (const [a, b] of pairs) {
    const key = relKey(a, b), r = R.rels.get(key), t = R.tens.get(key) ?? 50;
    if (r?.r === 'ally') { if (t > WAR.breakAbove && roll() < WAR.breakP) net.emit('realm.rel', { a, b, rel: 'neutral', why: 'break' }); continue; }
    if (r || t > WAR.allyBelow || alliesOf(game, a).length >= WAR.maxAllies || alliesOf(game, b).length >= WAR.maxAllies) continue;
    const common = enemiesOf(game, a).some((e) => enemiesOf(game, b).includes(e));
    if (roll() < WAR.allyP * (common ? 3 : 1)) net.emit('realm.rel', { a, b, rel: 'ally', why: 'pact' });
  }
  // war: the strong declare on the weak when the tension runs high (never in the grace, never past the caps)
  const alive = realm.kingdoms.filter((K) => !fallen(game, K.id)).length, cap = Math.max(1, Math.ceil(alive / WAR.maxWarsK));
  const wars = () => [...R.rels.values()].filter((r) => r.r === 'war').length;
  const cand = pairs.map(([a, b]) => [R.tens.get(relKey(a, b)) ?? 0, a, b]).sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
  for (const [t, a, b] of cand) {
    if (t < WAR.declareAt - WAR.homeDeclare) break;
    const hm = home.has(a) || home.has(b), at = WAR.declareAt - (hm ? WAR.homeDeclare : 0); // (the players' kingdom: a lower bar, a double chance, one past the cap)
    if (t < at || wars() >= cap + (hm ? 1 : 0)) continue;
    if (R.rels.get(relKey(a, b)) || inGrace(game, a, day) || inGrace(game, b, day)) continue;
    if (warsOf(game, a) >= WAR.maxWarsPer || warsOf(game, b) >= WAR.maxWarsPer) continue;
    if (roll() >= Math.min(0.6, (t - at) * WAR.declareP * (hm ? 2 : 1))) continue;
    const by = P(a) >= P(b) ? a : b, vs = by === a ? b : a;
    declareWar(game, by, vs, day, { home: hm, P }); // (M8: only with a goal in reach and the power for it — else the next pair)
  }
}

// the players' kingdoms: where the world started (R.k0) and the ones a player belongs to (game/eco.js members) — the daily
// diplomacy pulls them into the wars (WAR.tension.home)
function homeKingdoms(game) {
  const R = game.realms, out = new Set();
  if (R?.k0 != null && R.k0 >= 0) out.add(R.k0);
  for (const r of game.eco?.pl?.values() || []) if (r.k >= 0) out.add(r.k);
  return out;
}

// ---------- host: war and the markets ("tudo se conversa") ----------
// each day of war: the places near the front want weapons and iron (a shortage in the market news, game/eco.js), a
// besieged place wants food
const ARMS = ['arrow', 'sword_iron', 'spear_iron', 'shield_iron', 'iron_bar', 'bow_wood', 'armor_leather'];
const FOOD = ['bread', 'wheat', 'meat'];
function marketNews(game, day, roll, ev) {
  const R = game.realms, realm = realmOf(game);
  if (!R?.rels || !realm || !game.eco) return [];
  const out = [], has = (sid, gi) => ev.some((e) => e[0] === sid && e[1] === gi) || out.some((e) => e[0] === sid && e[1] === gi);
  const push = (sid, id) => { const gi = GI[id]; if (gi == null || has(sid, gi) || out.length >= 6) return; const P = profileOf(game, sid); if (P && !P.deals[gi]) return; out.push([sid, gi, Math.round(2.1 * 100), day + 3]); };
  for (const A of siegeIndex(game).values()) push(A.target, FOOD[Math.floor(roll() * FOOD.length)]);
  for (const [key, r] of R.rels) {
    if (r.r !== 'war') continue;
    const [a, b] = key.split('.').map(Number);
    for (const [s, e] of [[a, b], [b, a]]) {
      const theirs = placesOf(game, e);
      const front = placesOf(game, s).filter((q) => q.kind !== 'village' || theirs.some((o) => Math.hypot(game.world.dx(o.x, q.x), o.y - q.y) < 700));
      if (!front.length) continue;
      const q = front[Math.floor(roll() * front.length)];
      push(q.id, ARMS[Math.floor(roll() * ARMS.length)]);
    }
  }
  return out;
}

// ---------- host: start / the clock ----------
function startTick(game) {
  const realm = realmOf(game), w = game.world, sp = w.spawn;
  const s0 = realm.settlements.find((s) => Math.hypot(w.dx(s.x, sp.x), s.y - sp.y) <= s.r + 2);
  const k0 = s0 ? s0.k : ownerAt(game, sp.x, sp.y);
  const tens = [];
  for (const [a, b, far] of neighbourPairs(game)) if (!far || h01(realm.seed, a, b, 5) < 0.6) tens.push([relKey(a, b), Math.round((WAR.tension.init[0] + (WAR.tension.init[1] - WAR.tension.init[0]) * h01(realm.seed, a, b, 3)) * 10) / 10]);
  game.net.emit('realm.start', { day0: game.env.dayIndex | 0, k0, tens });
}
// a big jump of the clock: only the last WAR.maxSkip days are simulated; the marches shift with the dropped time
function rebase(game, drop) {
  for (const a of [...game.realms.armies.values()]) {
    if (a.state !== 'march' && a.state !== 'retreat') continue; // (live ones too: one clock)
    const b = copy(a);
    b.t0 = Math.round((a.t0 + drop) * 100) / 100;
    emitArmy(game, b);
  }
}
// (every loop below walks a list of ids and takes each army as it is NOW: an op replaces an army's object, and one army's
// event — a battle's end, an arrival — changes others)
const fieldIds = (R) => { const out = []; for (const [id, a] of R.armies) if (a.state !== 'home') out.push(id); return out; };
function simStep(game, t, dt) {
  const R = game.realms, H = R.H, roll = () => game.net.roll();
  // marches: positions now, arrivals — live ones too: one clock for the map and the ground (the column of 3b follows it)
  for (const id of fieldIds(R)) {
    const a = R.armies.get(id);
    if (!a || (a.state !== 'march' && a.state !== 'retreat')) continue;
    const g = routeOf(game, a);
    if (!g) { mergeHome(game, a); continue; }
    placeArmy(game, a, t);
    if (distAt(a, t) >= stopAt(game, a, g)) arrive(game, a, t);
  }
  // contact (M6, C.6): a commander's column closing on a much stronger enemy turns home before they meet
  contactPass(game, t);
  // meetings: field armies of kingdoms at war this close fight (a retreating army is let go)
  const F = [...R.armies.values()].filter((a) => a.state === 'march' || a.state === 'siege' || a.state === 'camp'); // (live ones too: two columns meeting near a player fight there)
  for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) {
    const a = R.armies.get(F[i].id), b = R.armies.get(F[j].id);
    if (a && b && a.k === b.k && fieldMerge(game, a, b, t)) continue; // (M6, C.9 4: two columns of one kingdom on one goal join)
    if (!a || !b || a.state === 'battle' || b.state === 'battle' || a.state === 'home' || b.state === 'home' || !atWar(game, a.k, b.k)) continue;
    if (a.state === 'siege' && b.state === 'siege') continue;
    for (const q of [a, b]) if (q.state === 'camp' && q.phase === 'hold') placeArmy(game, q, t); // (a block's camp where it stands on its walk out)
    // a march passing a siege camp of its enemy turns on it (the camp spreads around the place: a wider reach); the battle is
    // at the camp, about the besieged place
    const S = a.state === 'siege' ? a : b.state === 'siege' ? b : null, M = S === a ? b : a;
    // (M6: a block's camp across the road spreads like a siege camp — a column marching near it is met, before any siege)
    const hc = (a.state === 'camp' && a.phase === 'hold' && b.state === 'march') || (b.state === 'camp' && b.phase === 'hold' && a.state === 'march');
    if (Math.hypot(game.world.dx(a.x, b.x), a.y - b.y) > ((S && M.state === 'march') || hc ? WAR.meetSiege : WAR.meet)) continue;
    if (S) startBattle(game, M, S, t, S.target);
    else startBattle(game, a, b, t);
  }
  // musters: the main army sets out when its contingents have come (or after WAR.musterWait hours)
  for (const id of fieldIds(R)) {
    const a = R.armies.get(id);
    if (!a || a.state !== 'camp' || a.phase !== 'muster') continue; // (live too: the gathering is not a fight — phase 3c)
    const waiting = [...R.armies.values()].some((q) => q.grp === a.id && q.mission === 'join' && q.state === 'march'), late = t - a.since > WAR.musterWait * HOURLEN(game);
    if (isCmd(a)) { // (the commander, C.3: it leaves with the power the campaign needs; at musterWait with 85 % of it, else the campaign is off)
      const pw = powerNow(a);
      if (!waiting && pw >= a.nd) depart(game, a, t);
      else if (late) { if (pw >= 0.85 * a.nd) depart(game, a, t, pw < a.nd ? { nk: Math.max(0.85, Math.floor(pw / a.nd * 100) / 100) } : {}); else mergeHome(game, a, {}, 'odds'); } // (nk: the share it accepted — armyThink rule 4)
      continue;
    }
    if (!waiting || late) depart(game, a, t);
  }
  // battles: a round every WAR.battle.round seconds
  for (const id of fieldIds(R)) {
    const a = R.armies.get(id);
    if (!a || a.state !== 'battle') continue;
    const b = R.armies.get(a.foe);
    if (!b || b.state !== 'battle') { const o = resume(game, copy(a), t); emitArmy(game, o); continue; }
    if (a.id > b.id || (a.live && b.live)) continue; // (the battle's group live: 3b plays it — liveCheck makes both sides live together)
    const acc = H.acc.get(a.id) || { b: 0, s: 0 };
    acc.b += dt;
    H.acc.set(a.id, acc);
    if (acc.b < WAR.battle.round) continue;
    acc.b -= WAR.battle.round;
    acc.r = (acc.r || 0) + 1;
    battleRound(game, a, b, t, roll, acc.r);
  }
  // sieges: an hour at a time
  const hr = HOURLEN(game);
  for (const id of fieldIds(R)) {
    const a = R.armies.get(id);
    if (!a || a.state !== 'siege' || a.live) continue;
    const acc = H.acc.get(a.id) || { b: 0, s: 0 };
    acc.s += dt;
    H.acc.set(a.id, acc);
    if (acc.s < hr) continue;
    acc.s -= hr;
    siegeHour(game, a, t, roll);
  }
  // the commanders: the armies whose think slot came, or an event woke (docs/ref/ARMY-AI-PLAN.md B.5 step 7)
  thinkPass(game, t, dt);
  if (!H.noPlan) plan(game, t);
}
export function realmsSystem() {
  let tick = 0, posT = 0;
  return {
    sync: 'host', // the kingdoms' strategy: decided here, replicated by the ops of mut/realms.js
    update(game, dt) {
      const R = game.realms, realm = realmOf(game);
      if (!R?.H || !realm) return;
      tick -= dt;
      if (tick > 0) return;
      tick = 0.5;
      if (R.day0 < 0) { startTick(game); return; }
      if (R.H.frozen) { R.H.t = game.worldTime; return; }
      const now = game.worldTime, H = R.H, max = WAR.maxSkip * DAYLEN(game);
      if (H.t == null || now < H.t) H.t = now;
      if (now - H.t > max) { const drop = now - H.t - max; H.t = now - max; rebase(game, drop); }
      const t0 = performance.now();
      let n = 0;
      while (H.t < now && n < 4000) { const st = Math.min(WAR.step, now - H.t); H.t += st; simStep(game, H.t, st); n++; }
      if ((posT -= 0.5) <= 0) { posT = 1; liveCheck(game, now); }
      const day = game.env.dayIndex | 0, t1 = performance.now();
      if (day > R.day && (game.env.hour >= 6.5 || day > R.day + 1)) { dayTick(game, day, Math.min(WAR.maxSkip, Math.max(1, day - R.day))); H.stats.dayMs = Math.round((performance.now() - t1) * 100) / 100; }
      // (cost: a tick every 0.5 s — the steps of the clock since the last one; the daily diplomacy apart)
      const ms = t1 - t0, S = H.stats;
      S.ticks++; S.sum += ms; S.max = Math.max(S.max, ms); S.steps = n; if (n > 1) S.maxSkip = Math.max(S.maxSkip, ms);
    },
  };
}
// every peer: the derived positions of the armies in the field (the map, the radar, 3b)
export function realmsPosSystem() {
  let t = 0;
  return {
    sync: 'all',
    update(game, dt) {
      const R = game.realms;
      if (!R?.armies?.size) return;
      t -= dt;
      if (t > 0) return;
      t = 0.25;
      for (const a of R.armies.values()) if (a.state === 'march' || a.state === 'retreat' || (a.state === 'camp' && a.phase === 'hold')) placeArmy(game, a, game.worldTime); // (a block's camp walking out too)
    },
  };
}

// ---------- tests / debug (host) ----------
function makeDebug(game) {
  const R = () => game.realms;
  return {
    war: (a, b) => game.net.emit('realm.rel', { a, b, rel: 'war', by: a, why: 'debug' }),
    peace: (a, b, days = WAR.truceDays) => game.net.emit('realm.rel', { a, b, rel: 'truce', until: (game.env.dayIndex | 0) + days, why: 'debug' }),
    ally: (a, b) => game.net.emit('realm.rel', { a, b, rel: 'ally', why: 'debug' }),
    neutral: (a, b) => game.net.emit('realm.rel', { a, b, rel: 'neutral', why: 'debug' }),
    // a campaign of kingdom k on place T now (its contingents from the places near it): true when it went
    attack: (k, T, need = 0) => sendForce(game, k, T, need || defenseOf(game, T).pow * WAR.force, 'attack', ['march', k, ownerOf(game, T), T, 0], game.worldTime, { fixed: !!need }),
    // one army of n soldiers from place `from` to place T (mission attack / relief); opts: { cmd: 1 (its commander on —
    // default 0), goal (default take / relieve), mor, nd }
    launch: (from, T, n, mission = 'attack', opts = {}) => {
      const k = ownerOf(game, from), D = dijkstra(realmOf(game), [T], Infinity, passFor(game, k)), T0 = Math.round(game.worldTime * 100) / 100;
      const fields = opts.cmd ? { cmd: 1, goal: opts.goal ?? (mission === 'relief' ? 'relieve' : mission === 'attack' ? 'take' : ''), gs: T, gt: T0, mor: opts.mor ?? WAR.cmd.mor.start, nd: opts.nd ?? 0, why: '' } : null;
      return launch(game, k, from, T, n, mission, D, mission === 'attack' ? ['march', k, ownerOf(game, T), T, n] : ['relief', k, -1, T, n], game.worldTime, { fields });
    },
    // the commanders (M5): an army's think now (its rules as at its hour: true when it decided something) · the field odds of
    // two armies (ρ and its parts) · the last reason of an army (also of one gone) · σ of an army against a place · a
    // kingdom's boldness · the stay of a capture
    think: (id, why = 'dbg') => { const a = R().armies.get(id); return a ? armyThink(game, a, game.worldTime, why) : false; },
    odds: (ia, ib) => { const a = R().armies.get(ia), b = R().armies.get(ib); if (!a || !b) return null; const o = fieldOdds(game, a, b); return { ρ: o.rho, rho: o.rho, PA: o.PA, PB: o.PB, supA: o.supA, supB: o.supB, TA: o.TA, TB: o.TB }; },
    why: (id) => R().armies.get(id)?.why || R().H.why?.get(id) || '',
    sigma: (id, sid = null) => { const a = R().armies.get(id); return a ? sigmaOf(game, a, sid ?? a.gs ?? a.target) : null; },
    bold: (k) => boldOf(game, k),
    power: (id) => { const a = R().armies.get(id); return a ? powerNow(a) : 0; },
    route: (from, T) => { const D = dijkstra(realmOf(game), [T], Infinity, passFor(game, ownerOf(game, from))); const p = pathTo(game, D, from, T); return p ? { ...p, len: geomOf(game, p).len, road: D.dist[from] < Infinity } : null; },
    pairs: () => neighbourPairs(game),
    garrison: (sid, n) => game.net.emit('realm.army', { gar: [[sid, n]] }),
    capture: (sid, k) => hostCapture(game, sid, k, null),
    day: () => dayTick(game, game.env.dayIndex | 0, 1), // (the diplomacy of today once more: the grace and the truces count the world's day)
    plan: () => { game.realms.H.planAt.clear(); plan(game, game.worldTime); },
    // the AI paused: true / false for all of it, or { plan, diplo, think } one by one (think: the armies' own decisions)
    stop: (on = true) => {
      const H = game.realms.H;
      if (on && typeof on === 'object') { if ('plan' in on) H.noPlan = !!on.plan; if ('diplo' in on) H.noDiplo = !!on.diplo; if ('think' in on) H.noThink = !!on.think; } else { H.noPlan = !!on; H.noDiplo = !!on; H.noThink = !!on; }
    },
    freeze: (on = true) => { game.realms.H.frozen = on; }, // (tests: nothing moves — a synthetic setup)
    grace: (k) => inGrace(game, k),
    pos: (id) => { const a = R().armies.get(id); return a ? placeArmy(game, a, game.worldTime) && [a.x, a.y] : null; },
    side: (T, x, y) => chooseSide(game, T, [x, y]), // (the side of T's walls an army arriving at (x, y) would besiege: { sd, at, score } | null)
    // M6: a kingdom's defence now (C.9: reliefs, blocks, holds) · its threat map [[sid, Th, sev]] (severity descending) · the
    // relief a siege's place needs · where a block would camp before place sid against army id
    kthink: (k) => kingdomDefend(game, k, game.worldTime),
    // M8: a declaration of war by k on e now by the real path (the goal in reach, Q — not the tension, the caps or the dice:
    // true when declared) · Q of that declaration · the goal k would pick in a war with e (−1: none in reach) · k's offence
    // now (the campaigns it sent) · the chance of peace of a war today · the players' kingdoms (R.k0, the members')
    declare: (k, e) => { const h = homeKingdoms(game); return !atWar(game, k, e) && !!realmOf(game)?.kingdoms[e] && canReach(realmOf(game), k, e) && declareWar(game, k, e, game.env.dayIndex | 0, { home: h.has(k) || h.has(e) }); },
    declareQ: (k, e) => declareQ(game, k, e),
    warGoal: (k, e) => pickGoal(game, k, e),
    offend: (k) => kingdomOffend(game, k, game.worldTime),
    peaceChance: (a, b) => { const r = R().rels.get(relKey(a, b)); return r?.r === 'war' ? peaceChance(game, Math.min(a, b), Math.max(a, b), r, game.env.dayIndex | 0, (k) => strength(game, k)) : null; },
    home: () => [...homeKingdoms(game)],
    threat: (k) => [...threatOf(game, k, game.worldTime)].map(([sid, o]) => [sid, r2(o.th), r2(o.th / (WAR.force * defenseOf(game, sid).pow))]).sort((p, q) => q[2] - p[2] || p[0] - q[0]),
    needRelief: (sid) => { const S = siegeIndex(game).get(sid); return S ? needRelief(game, sid, S, game.worldTime) : 0; },
    holdPoint: (sid, id) => { const E = R().armies.get(id), s = realmOf(game).settlements[sid], st = E && s ? enemyStop(game, E, sid, game.worldTime) : null; return st ? holdAt(game, s, st.p) : null; },
  };
}
