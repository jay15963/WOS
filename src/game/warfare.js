// War near the players (docs/REINOS.md §12 contract, §14 "Fase 3b — campo de batalha e cerco"): the armies of the
// kingdoms as real soldiers when they are near a player — field battles and the playable siege (game/siegeAI.js).
//
// game.warfare (every peer; the host decides):
//   sync(army) / materialize(army) / dematerialize(id) → { dn, dl, gd, eng, siege }   (game/realms.js of part 3a hands an
//       army over when it comes within ~120 tiles of a player — sync every pass while live: the force made, or changed in
//       place to the army's shape and numbers (morph / reconcile: the same soldiers) — and takes it back as numbers when
//       nobody is near) · leave(id) (its army gone: the soldiers walk away out of sight) · rosterOf / rosterList (an army's
//       roster: the same soldiers, names and faces every time — game.realms.H.ros)
//   forces                  Map id → force (host: the whole force; guests: its public row — op war.force)
//   startSiege(spec)        debug / tests: spec = { k, sid (the target), n, lv, eng { treb, ram, tower }, at: [x, y] }
//   startBattle(a, b)       debug / tests: a / b = { k, n, lv, at: [x, y] } (or armies of 3a)
//   decorate(e), label(e), mayHurt(player, e), forceOfEnt(e), threatOn(sid), towersOn(sid), siegeOn(sid), debug(id)
// Who is at war: game.realms.atWar(a, b) (3a); the owner of a place: game.realms.owner(sid) ?? the settlement's k.
// Reports go back with game.realms.report(id, { dn, dl, gd, halt, eng, … }) — deltas (the deaths since the last report).
//
// A force: its soldiers (identities from the seed: game/soldier.js), at most WAR.cap.side live creatures near the
// players (WAR.cap.total for every force together) — the others are numbers that step in as the live ones fall —, its
// phase, its morale and the general. Field battle: march in a column → deploy the lines (infantry in front, archers
// behind, the general with the standard) → advance, the archers' volleys → the clash → the morale breaks: rout and pursuit
// → the losses are reported. The siege: game/siegeAI.js.
//
// Shared state (mut/warfare.js): war.force (the public row of a force: kind, kingdom, target, phase, numbers, where),
// war.end, war.mark (structures of an army: o.realm), war.cry (a shout near the players), war.rep (reputation a player
// earned helping a side); snapshot / save `war`, digest part `war`. The soldiers are host creatures (net/entities.js).

import { WAR, CRIES, SHARE } from './content/soldiers.js';
import { WAR as RW, powerOf } from './content/war.js';
import { fieldAt, fieldScore, siegeField, siegeFieldScore } from './fieldsite.js';
import {
  spawnSoldier, decorateSoldier, soldierLabel, soldierBrain, separate, separateFoes, playerMayHurt, soldierHurt, crestOf, atWar, ownerOf, solNear,
  FIGHTING, isPlayer, identity, ROLE_OF,
} from './soldier.js';
import { siegeTick, siegeSetup, siegeEnd, siegeSuspend, siegeResume, siegeThreat, siegeTowers, siegeStatus, siegeReport, siegeLoad, planWhy } from './siegeAI.js';
import { allPlayers, inAnyView } from './players.js';
import { uidOf, memberOf } from './eco.js';
import { damageStructure, isEngineObj } from './siege.js';
import { drawStandard } from '../art/faces/camp.js'; // (the general's standard)
import { liftOf } from './levels.js';

const hash = (a, b = 0) => { let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; return h >>> 0; };
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const r2 = (v) => Math.round(v * 100) / 100;
export const PHASE_PT = {
  march: 'em marcha', camp: 'acampando', build: 'construindo as máquinas', bombard: 'bombardeio', assault: 'assalto', held: 'tomou o lugar', retreat: 'recuando',
  deploy: 'formando as linhas', advance: 'avançando', clash: 'combate', rout: 'em debandada', won: 'vitória', end: 'fim',
};

// ---------- install (every peer) ----------
export function installWarfare(game) {
  const W = {
    forces: new Map(), ids: new Map(), byNid: new Map(), tagOf: new Map(), // (tag → force id)
    // (droppedInView: a living soldier of an army taken off the ground where a player could see it — never, by design;
    //  morphs: a force that changed its shape in place — march ↔ siege ↔ battle — with the same soldiers; spawnedInView: an
    //  army's soldier that stepped in where a player sees it — only behind the rear rank after a wait of 4 s for a spot out
    //  of sight; spawnedInViewNoWait: one that did without that wait — never, by design; merged: soldiers of a contingent
    //  that joined a live army's force on the ground)
    stats: { ms: 0, msSum: 0, maxMs: 0, frames: 0, live: 0, peak: 0, spawned: 0, dropped: 0, brains: 0, last: [], flowMs: 0, droppedInView: 0, morphs: 0, spawnedInView: 0, spawnedInViewNoWait: 0, merged: 0 },
    materialize: (army) => materialize(game, army),
    dematerialize: (id) => dematerialize(game, id),
    sync: (army) => sync(game, army), // (3a → 3b, every pass while live: the force in the army's shape and numbers now)
    leave: (id) => { const F = W.forces.get(id); if (F) leave(game, F); },
    merge: (from, into) => absorb(game, W.forces.get(from), W.forces.get(into)), // (3a merged a contingent into an army: its soldiers on the ground join that army's force)
    campOf: (id) => { const F = W.forces.get(id), P = F?.sg?.plan; return P && !F.done && P.camp ? [P.camp.x, P.camp.y] : null; }, // (the camp a siege on the ground raised — game/realms.js startBattle: the besiegers fight there)
    rosterOf: (army) => rosterOf(game, army),
    rosterList: (army) => rosterList(game, army),
    startSiege: (spec) => startSiege(game, spec),
    startBattle: (a, b) => startBattle(game, a, b),
    startForce: (spec, kind, tick) => startForce(game, spec, kind, tick), // (a force with its own tick: a skirmish's garrison — game/skirmish.js)
    decorate: (e) => decorateSoldier(game, e),
    label: (e) => soldierLabel(game, e),
    mayHurt: (pl, e) => (game.creative ? 'Modo criativo' : playerMayHurt(game, pl, e)),
    mayHurtStruct: (pl, o) => playerMayHurtStruct(game, pl, o), // (a player's engine on an army's engines / camp: game/siege.js siegeCanDamage)
    forceOfEnt: (e) => (e?.soldier ? W.forces.get(e.soldier.f) || W.forces.get(W.tagOf.get(e.soldier.tag)) || null : null),
    crewEnt: (id) => crewEnt(game, id),
    onHurt: (m, src) => onHurt(game, m, src),
    onKilled: (m, killer) => onKilled(game, m, killer),
    threatOn: (sid) => threatOn(game, sid),
    towersOn: (sid) => { const F = siegeOn(game, sid); return F && F.phase !== 'retreat' ? siegeTowers(game, F) : []; }, // (the siege towers standing: where the defense waits on the wall walk)
    siegeOn: (sid) => siegeOn(game, sid),
    foeOfTown: (S, e) => !!e?.soldier && !e.dead && atWar(game, e.soldier.k, ownerOf(game, S.sid)),
    boltHits: (b, e) => boltHits(game, b, e),
    boltStruct: (b) => boltStruct(game, b),
    engineTargets: (S) => engineTargets(game, S),
    ents: () => game.entities.filter((e) => e.soldier && !e.dead),
    // a soldier a player took (the simulation, game/sim.js): out of its force without a death — the army counts it lost
    desert: (e) => {
      const F = W.forceOfEnt(e);
      if (!F) return false;
      const u = F.units[e.soldier.i];
      if (u && !u.dead) { u.dead = true; F.dead++; F.n = Math.max(0, F.n - 1); F.dl?.push(u.i); F.ros?.dead.add(u.i); }
      if (e.soldier.role === 'general') F.genDead = true;
      publish(game, F);
      dropSoldier(game, F, e, true);
      return true;
    },
    debug: (id) => debugForce(game, id),
    // tests: a section's morale held at v (null: its own again) — battleTick secTick (M7)
    secMorale: (id, k, v) => { const F = W.forces.get(id), q = F?.sec?.[k]; if (!q || !LCR.includes(k)) return false; q.ov = v == null ? null : +v; return true; },
    crest: (k) => crestOf(game, k),
    planWhy: () => planWhy(),
  };
  game.warfare = W;
  return W;
}

// ---------- the forces (host) ----------
// the roles of n soldiers: the general first (6+), engineers (sieges), archers, then infantry (spears and swords)
function rolesOf(n, siege, seed, share = SHARE.archer) {
  const out = [];
  const gen = n >= 6 ? 1 : 0, eng = siege ? clamp(Math.round(n * SHARE.eng), 2, 10) : 0;
  const arch = Math.round((n - gen - eng) * clamp(share, 0, 1)); // (share: a debug force's archers — spec.arch, tests)
  for (let i = 0; i < n; i++) {
    let role;
    if (i < gen) role = 'general';
    else if (i < gen + eng) role = 'eng';
    else if (i < gen + eng + arch) role = 'archer';
    else role = hash(seed, i) % 100 < SHARE.sword * 100 ? 'sword' : 'spear';
    out.push({ i, role, dead: false });
  }
  return out;
}
// the order the soldiers become creatures: the general and the engineers, then archers and infantry mixed in proportion
function spawnOrder(units) {
  const first = units.filter((u) => u.role === 'general' || u.role === 'eng'), A = units.filter((u) => u.role === 'archer'), I = units.filter((u) => u.role === 'spear' || u.role === 'sword');
  const out = first.slice(), na = A.length, ni = I.length;
  let a = 0, b = 0;
  while (a < na || b < ni) { if (b < ni && (a >= na || b / Math.max(1, ni) <= a / Math.max(1, na))) out.push(I[b++]); else out.push(A[a++]); }
  return out.map((u) => u.i);
}
// ---------- the roster of an army of 3a (host only, docs/ref/ARMY-AI-PLAN.md B.3 / D.3): who its soldiers are ----------
// The same soldiers through every shape and every hand-over (owner: "os mesmos soldados"): game.realms.H.ros, id → { m (how
// many it ever had), E (engineers), gen (a general at index 0), seed, dead (the indices gone: fallen, or left the army) }.
// Prefix-stable: index i's role depends only on the army's seed and i (the general, then the engineers, then by a hash) — a
// roster that grows appends new indices, the old keep their roles and faces. Lost on a load / a host change: rebuilt from
// the row (n0, n, gd) — the dead are the highest indices that are neither the general nor an engineer.
const ROS_MAX = 1500;
const armyNo = (id) => { const q = /^a(\d+)$/.exec(id || ''); return q ? +q[1] : 0; };
const isArmyId = (id) => typeof id === 'string' && /^a\d+$/.test(id);
const coreOf = (R, i) => i < (R.gen ? 1 : 0) + R.E;
function roleAt(R, i) {
  const g = R.gen ? 1 : 0;
  if (i < g) return 'general';
  if (i < g + R.E) return 'eng';
  if (hash(R.seed, i) % 1000 < (1000 * SHARE.archer) / (1 - SHARE.eng)) return 'archer';
  return hash(R.seed, i ^ 0x55) % 100 < SHARE.sword * 100 ? 'sword' : 'spear';
}
const rosters = (game) => { const H = game.realms?.H, W = game.warfare; return H ? H.ros || (H.ros = new Map()) : W.ros || (W.ros = new Map()); };
export function rosterOf(game, a) {
  const M = rosters(game);
  let R = M.get(a.id);
  if (!R) {
    const m = clamp(Math.max(a.n0 | 0, a.n | 0, 1), 1, ROS_MAX), gen = m >= 6;
    R = { m, gen, E: Math.min(clamp(Math.round(m * SHARE.eng), 2, 10), Math.max(0, m - (gen ? 1 : 0))), seed: hash(game.world.seed | 0, hash(a.k | 0, 0x40000000 | armyNo(a.id))), dead: new Set() };
    M.set(a.id, R);
  }
  if (a.gd && R.gen) R.dead.add(0);
  fitRoster(R, Math.max(0, a.n | 0));
  return R;
}
// the roster to n alive: grown at the end, or shrunk from the highest index (the general and the engineers last)
function fitRoster(R, n) {
  let alive = R.m - R.dead.size;
  if (alive < n) { const add = Math.max(0, Math.min(n - alive, ROS_MAX - R.m)); R.m += add; alive += add; }
  for (const core of [false, true]) for (let i = R.m - 1; i >= 0 && alive > n; i--) {
    if (R.dead.has(i) || (!core && coreOf(R, i))) continue;
    R.dead.add(i); alive--;
  }
  return alive;
}
// (R.as: index → { role, tag, i } — a soldier of a contingent that joined this army on the ground keeps its role, name and
//  face: its identity is the contingent's tag and index)
const unitAt = (R, i) => { const as = R.as?.get(i); return as ? { i, role: as.role, dead: R.dead.has(i), as } : { i, role: roleAt(R, i), dead: R.dead.has(i) }; };
const unitsOf = (R) => { const out = []; for (let i = 0; i < R.m; i++) out.push(unitAt(R, i)); return out; };
const LETTER_OF = Object.fromEntries(Object.entries(ROLE_OF).map(([l, r]) => [r, l]));
// tests / debug: the roster of an army row as [role, name] (index order)
function rosterList(game, a) {
  const R = rosterOf(game, a), out = [];
  for (let i = 0; i < R.m; i++) { const u = unitAt(R, i), id = identity(game, a.k | 0, u.as?.tag ?? a.id, LETTER_OF[u.role] || 'p', u.as?.i ?? i, 0); out.push([u.role, id?.name || '', u.dead ? 1 : 0]); }
  return out;
}
function newForce(game, spec, kind) {
  const W = game.warfare, net = game.net;
  // (an army of 3a: its id is the tag — the faces and names of its soldiers come from it and its seed, the same every time
  //  it comes on the ground; a debug force / a skirmish's side: a new tag)
  const A = spec.army && isArmyId(spec.army.id) ? spec.army : null;
  const fid = net.newId('W'), id = A ? A.id : spec.id || fid, tag = A ? A.id : fid.slice(1);
  const R = game.towns.realm, k = spec.k | 0;
  const ros = A ? rosterOf(game, A) : null;
  const units = ros ? unitsOf(ros) : null;
  const n0 = ros ? units.filter((u) => !u.dead).length : Math.max(spec.min ?? 4, Math.min(600, spec.n | 0 || 30)); // (min: a skirmish's small sides — game/skirmish.js)
  const lv = Math.max(1, spec.lv | 0 || realmLevelOf(game, k));
  const U = units || rolesOf(n0, kind === 'siege', hash(game.world.seed | 0, hash(k, +tag || 1)), Number.isFinite(spec.arch) ? spec.arch : SHARE.archer);
  const [x, y] = spec.at || [game.player.x, game.player.y];
  const gd = !!(ros && ros.gen && ros.dead.has(0));
  const F = {
    id, tag, k, kind, sid: spec.sid ?? null, foe: null, phase: 'march', lv, n0, n: n0, x, y, fx: 0, fy: 1,
    units: U, order: spawnOrder(U), live: new Map(), away: new Map(), dead: 0, killed: 0, morale: WAR.morale.start, rallyB: 0, rallyT: 0, genDead: gd, gdRep: gd,
    t: 0, T: 0, foes: [], army: spec.army || null, eng: engObj(spec.eng), pubT: -9, pubSig: '', rep: new Map(), name: R.kingdoms[k]?.name || '?',
    anchor: { x, y }, face: { x: 0, y: 1 }, cap: WAR.cap.side, spawnT: 0,
    ros, repDead: 0, dl: [], hitT: -1e9, // (ros: its army's roster; repDead / dl: the deaths already reported to 3a / the indices since; hitT: a player's last blow)
    // a skirmish (game/skirmish.js): keep = never ends for want of players near, kit = the gear of every soldier, hold = the
    // lines wait for the start, reach = how far it looks for the forces it fights, sk = the match
    keep: !!spec.keep, kit: spec.kit || null, hold: !!spec.hold, reach: spec.reach || 0, sk: spec.sk || null,
    // (stH: a debug force's stance hint, 'd' / 'a' — an army's is its row's st; none: it attacks — battleTick stance)
    stH: spec.st === 'd' || spec.st === 'a' ? spec.st : null,
  };
  W.forces.set(id, F);
  W.tagOf.set(tag, id);
  return F;
}
function realmLevelOf(game, k) {
  const R = game.towns?.realm, K = R?.kingdoms[k], s = K ? R.settlements[K.capital] : null;
  return s && game.towns.npcLevel ? game.towns.npcLevel(s.id) : 1;
}
// the public row of a force (op war.force; snapshot; digest)
export function pubRow(F) { return [F.id, F.tag, F.k, F.kind, F.sid ?? -1, F.foe || 0, F.phase, F.n, F.n0, F.lv, r2(F.x), r2(F.y), r2(F.fx), r2(F.fy)]; }
function publish(game, F, force = false) {
  const sig = `${F.phase}|${F.n}|${F.foe}|${Math.round(F.x / 4)}|${Math.round(F.y / 4)}`;
  if (!force && (sig === F.pubSig || game.worldTime - F.pubT < 1)) return;
  F.pubSig = sig; F.pubT = game.worldTime;
  game.net.emit('war.force', { row: pubRow(F) });
}
export function setPhase(game, F, ph, cry = null) {
  if (F.phase === ph) return;
  F.phase = ph; F.t = 0;
  publish(game, F, true);
  if (cry) shout(game, F, cry);
  report(game, F);
}
// a shout near the players (the general, a captain): op war.cry → a toast on the peers whose player is near
export function shout(game, F, list, x = F.x, y = F.y) {
  const L = Array.isArray(list) ? list : [list], s = L[Math.floor(game.net.roll() * L.length) % L.length] || ''; // (the host picks the line: the text goes in the op)
  game.net.emit('war.cry', { id: F.id, k: F.k, text: s.replace(/\{reino\}/g, F.name), x: r2(x), y: r2(y) });
}
// the state 3a knows (game/realms.js: 'march' | 'camp' | 'siege' | 'battle' | 'retreat') for a force's phase
// The numbers go to 3a as DELTAS (docs/ref/ARMY-AI-PLAN.md D.4): dn = the deaths since the last report, dl = their roster
// indices, gd = the general fell, halt = 1 / 0 (a live column stops to fight a player / marches on) — 3a's own changes to
// the army (a contingent merged, a garrison left) are never overwritten by a count from here
function report(game, F, phase = F.phase) {
  const eng = F.kind === 'siege' ? siegeReport(game, F) : engObj(F.eng);
  const st = F.army ? game.realms?.armies?.get(F.id)?.state || F.army.state : F.kind === 'battle' ? 'battle' : F.kind === 'siege' ? 'siege' : 'march';
  const dn = Math.max(0, (F.dead | 0) - (F.repDead | 0)), dl = F.dl?.length ? F.dl.splice(0) : [];
  F.repDead = F.dead;
  const r = { n: F.n, dn, dl, eng, state: st, x: Math.round(F.x), y: Math.round(F.y), lost: F.dead, killed: F.killed, kind: F.kind, sid: F.sid, phase };
  if (F.kind === 'battle') r.state = 'battle'; // (3a resolves the battle itself once it takes the armies back)
  if (F.genDead && !F.gdRep) { F.gdRep = true; r.gd = 1; }
  if (F.haltRep != null) { r.halt = F.haltRep; F.haltRep = null; }
  if ((F.gl | 0) > (F.glRep | 0)) { r.gl = F.gl - (F.glRep | 0); F.glRep = F.gl; } // (the town's guards its soldiers felled since the last report)
  const W = game.warfare;
  (W.reports || (W.reports = new Map())).set(F.id, r); // (tests / debug: the last report of each force, and a short log)
  const RL = W.reportLog || (W.reportLog = []);
  RL.push([F.id, r]); if (RL.length > 300) RL.splice(0, 100);
  if (F.army) game.realms?.report?.(F.id, r); // (3a: only its own armies — a debug force has none)
}
// 3a's engines: [treb, cat, ram, tower] or { treb, cat, ram, tower }
const engObj = (e) => (Array.isArray(e) ? { treb: e[0] | 0, cat: e[1] | 0, ram: e[2] | 0, tower: e[3] | 0 } : { treb: e?.treb | 0, cat: e?.cat | 0, ram: e?.ram | 0, tower: e?.tower | 0 });

// ---------- the API ----------
export function startSiege(game, spec) {
  if (!game.net.auth || !game.towns?.realm) return null;
  const s = game.towns.realm.settlements[spec.sid];
  if (!s) return null;
  const F = newForce(game, { ...spec, k: spec.k ?? s.k }, 'siege');
  siegeSetup(game, F, spec);
  publish(game, F, true);
  return F;
}
// a force with its own tick (kind: its name, tick(game, F) every 0.5 s after its foes are listed) — a skirmish's garrison
export function startForce(game, spec, kind, tick) {
  if (!game.net.auth || !game.towns?.realm) return null;
  const F = newForce(game, spec, kind);
  F.kindTick = tick;
  publish(game, F, true);
  return F;
}
export function startBattle(game, a, b) {
  if (!game.net.auth || !game.towns?.realm) return null;
  const p = game.player;
  const A = a.at || (a.x != null ? [a.x, a.y] : [p.x - 20, p.y]), B = b.at || (b.x != null ? [b.x, b.y] : [p.x + 20, p.y]);
  const armyOf = (s) => s.army || (s.k != null && s.home != null ? s : null); // (a 3a army: itself, or the spec materialize made of it)
  const FA = newForce(game, { ...a, id: a.id, at: A, army: armyOf(a) }, 'battle');
  const FB = newForce(game, { ...b, id: b.id, at: B, army: armyOf(b) }, 'battle');
  return pairBattle(game, FA, FB);
}
// two forces (new, or morphed from the columns they came in) set up as the two sides of one battle. Armies of 3a: each
// deploys at its row's place (3a put them gap / 2 either side of the battle's centre bx, by on open ground — realms.js
// startBattle; the besiegers campOff before their camp), facing the other; a debug force / a skirmish's side: the field is the middle between
// them, each deploys gap / 2 from it. Every side starts at once in deploy at its deploy point — the soldiers still away
// from their slots walk there without fighting (eng 0) until the line is formed (owner: "as batalhas apenas juntam todos
// os soldados em um único ponto"). The ground checked once (fieldOk): 3a's field picked far from the players (the chunks not
// loaded there) too closed (< 0.6 open) → open ground near it (fieldsite.js fieldAt; about a siege: siegeField, turned
// about the camp) and 3a rewrites the rows (bf: both, or only the besiegers' foe's)
function pairBattle(game, FA, FB) {
  FA.foe = FB.id; FB.foe = FA.id;
  const w = game.world, RR = game.realms, gap = WAR.battle.gap, ref = FA.anchor.x, nx = (x) => ref + w.dx(x, ref);
  const rowOf = (F) => { const a = F.army ? RR?.armies?.get(F.id) : null; return a && a.state === 'battle' ? a : null; };
  const ra = rowOf(FA), rb = rowOf(FB), rows = !!(ra && rb && ra.foe === FB.id && rb.foe === FA.id);
  const at = (F, a) => (a ? [nx(a.x), a.y] : [nx(F.anchor.x), F.anchor.y]);
  const A = at(FA, ra), B = at(FB, rb);
  let cx = (A[0] + B[0]) / 2, cy = (A[1] + B[1]) / 2, dx = B[0] - A[0], dy = B[1] - A[1];
  if (rows && (ra.bx || ra.by)) { cx = nx(ra.bx); cy = ra.by; }
  let d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
  let dA = rows ? { x: A[0], y: A[1] } : { x: cx - ux * gap / 2, y: cy - uy * gap / 2 }, dB = rows ? { x: B[0], y: B[1] } : { x: cx + ux * gap / 2, y: cy + uy * gap / 2 };
  // (a battle about a siege: the besiegers' row is their camp — their line forms campOff before it, toward the other
  //  side's row — realms.js startBattle)
  const siegeOf = (a) => (a?.phase || '').startsWith('siege/'), sA = rows && siegeOf(ra), sB = rows && siegeOf(rb), off = WAR.battle.campOff;
  const P = sA ? A : sB ? B : null, Q = sA ? B : A;
  let vx = 0, vy = 0;
  if (P && !(sA && sB)) {
    const ql = Math.hypot(Q[0] - P[0], Q[1] - P[1]) || 1;
    vx = (Q[0] - P[0]) / ql; vy = (Q[1] - P[1]) / ql;
    const dp = { x: P[0] + vx * off, y: P[1] + vy * off };
    if (sA) dA = dp; else dB = dp;
  }
  // (the ground, once: a battle by the rows — about a siege, the besiegers stay at their camp: the field turned about it,
  //  only the other side's row moves — fieldsite.js siegeField)
  if (rows && !FA.fieldOk && !FB.fieldOk && !(sA && sB) && game.net.auth) {
    FA.fieldOk = FB.fieldOk = true;
    let moved = false;
    if (P) {
      const sc = siegeFieldScore(game, P[0], P[1], vx, vy, gap, off);
      if (sc < 0.6) {
        const f = siegeField(game, P[0], P[1], vx, vy, gap, off);
        if (f && f.sc > sc + 0.05) {
          cx = f.cx; cy = f.cy; ux = sA ? f.vx : -f.vx; uy = sA ? f.vy : -f.vy; moved = true;
          const dp = { x: P[0] + f.vx * off, y: P[1] + f.vy * off }, dq = { x: P[0] + f.vx * (off + gap), y: P[1] + f.vy * (off + gap) };
          if (sA) { dA = dp; dB = dq; } else { dB = dp; dA = dq; }
        }
      }
    } else {
      const sc = fieldScore(game, cx, cy, ux, uy, gap);
      if (sc < 0.6) {
        const f = fieldAt(game, cx, cy, ux, uy, gap);
        if (f && f.sc > sc + 0.05) {
          cx = f.cx; cy = f.cy; ux = f.ux; uy = f.uy; moved = true;
          dA = { x: cx - ux * gap / 2, y: cy - uy * gap / 2 }; dB = { x: cx + ux * gap / 2, y: cy + uy * gap / 2 };
        }
      }
    }
    if (moved) { try { RR?.report?.(FA.id, { bf: [r2(w.wrapPos ? w.wrapPos(cx) : cx), r2(cy), r2(ux), r2(uy)] }); } catch (e) { console.error(e); } }
  }
  const bt = { cx, cy, ux, uy, t: 0, end: 0, winner: null };
  for (const [F, s, dp] of [[FA, -1, dA], [FB, 1, dB]]) {
    F.bt = bt; F.face = { x: -s * ux, y: -s * uy }; F.fx = F.face.x; F.fy = F.face.y;
    F.deploy = { x: dp.x, y: dp.y };
    F.anchor = { ...F.deploy }; F.phase = 'deploy'; F.t = 0; F.ready = false; F.formT = 0;
    F.cmd = null; F.sec = null; F.grid = null; // (the ground commander's stance, sections and clash line: new for every battle)
    for (const m of F.live.values()) { m._sec = null; m._res = false; }
    publish(game, F, true);
  }
  shout(game, FA, `Batalha! O Reino de ${FA.name} enfrenta o Reino de ${FB.name}`, cx, cy);
  return [FA, FB];
}
// 3a hands an army over (near a player — game/realms.js liveCheck): a siege where it besieges (what it has already built
// by numbers stands at once: the camp, the engines), a battle when it meets the other army of its battle, else a column on
// its road (marching / going home) or a camp (gathering)
// (eng: the engines it has — a battle or a column reports them back unchanged; 3a's row would lose them otherwise)
const specOf = (army) => ({ id: army.id, k: army.k, n: army.n, lv: army.lv, at: [army.x, army.y], sid: army.target >= 0 ? army.target : null, eng: engObj(army.eng), army });
// a siege 3a hands over: its engines by numbers (the trebuchets it has are the ones it wants; a ram and two towers as always),
// its phase and hours (what it built stands at once)
// (sd: the side of the walls 3a chose — realms.js chooseSide; the plan takes it when it has a lane there)
const siegeSpec = (army) => { const eng = engObj(army.eng); return { ...specOf(army), eng: { treb: Math.max(1, eng.treb), ram: 1, tower: 2 }, have: eng, ph: army.phase || 'camp', hrs: army.hrs || 0, sd: army.sd ?? -1 }; };
// a fight whose end 3b is playing out (the victors in the plaza, a retreat, a rout, the winners standing down): never cut
// short — 3b settles it (the same rule as game/realms.js finishing)
const finishing = (F) => !F.done && !F.leaving && ((F.kind === 'siege' && (F.phase === 'held' || F.phase === 'retreat')) || (F.kind === 'battle' && (F.phase === 'rout' || F.phase === 'won')));
export function materialize(game, army) {
  if (!game.net.auth || !army || game.warfare.forces.has(army.id)) return game.warfare.forces.get(army?.id) || null;
  const spec = specOf(army);
  if (army.state === 'siege' && army.target >= 0) return startSiege(game, siegeSpec(army));
  if (army.state === 'battle') {
    // the other army of the battle (army.foe): both sides in one call (3a makes the battle's group live together — no side
    // waits alone with nobody on the ground: "esses dois exércitos ficaram travados"); the other side's column, if it is on
    // the ground already, turns to the battle with its soldiers (morph)
    const W = game.warfare, foe = army.foe ? game.realms?.armies?.get(army.foe) : null;
    if (foe && foe.state === 'battle' && foe.foe === army.id) {
      let Fo = W.forces.get(foe.id);
      if (Fo && finishing(Fo)) return null; // (its other side is ending a fight here — a place taken, a rout: 3b settles that first)
      const F = newForce(game, spec, 'battle');
      if (!Fo || Fo.kind === 'pending' || !Fo.units) { if (Fo) W.forces.delete(foe.id); Fo = newForce(game, specOf(foe), 'battle'); }
      else { unleave(Fo); morph(game, Fo, 'battle', foe); }
      pairBattle(game, Fo, F);
      return F;
    }
    for (const F of W.forces.values()) {
      if (F.kind !== 'pending' || (army.foe ? F.id !== army.foe : Math.hypot(F.x - army.x, F.y - army.y) > 160 || !atWar(game, F.k, army.k))) continue;
      W.forces.delete(F.id);
      return startBattle(game, F.spec, spec)?.[1] || null;
    }
    // (its other side not in a battle with it any more: a moment's wait — realms.js liveCheck hands it back after a few s)
    const F = { id: army.id, kind: 'pending', spec, x: army.x, y: army.y, k: army.k, phase: 'march', live: null, units: null, n: army.n, foes: [], army, t0: game.worldTime };
    W.forces.set(army.id, F);
    return F;
  }
  if (army.state === 'home') return null;
  // a column on its road (it walks with 3a's clock: its anchor is the army's place on the route — marchTick), or standing
  // (a camp gathering the campaign)
  const F = newForce(game, spec, 'march');
  F.path = army.state === 'march' || army.state === 'retreat' ? routeAhead(game, army, F) : [];
  publish(game, F, true);
  return F;
}
// the points of an army's route ahead of where its clock has it now (game.realms.routeOf: pts / cum), the next ~200 tiles —
// never past where it stops (outside the walls of its target: realms.js stopAt). F.pathEnd: how far along they reach
function routeAhead(game, a, F = null, far = 200) {
  if (Array.isArray(a.path)) return a.path.filter((q) => Array.isArray(q) && q.length >= 2).map(([x, y]) => ({ x, y }));
  if (!a.path || !Array.isArray(a.path.r)) return [];
  const RR = game.realms, g = RR?.routeOf?.(a);
  if (!g?.pts || !g.cum) return [];
  const w = game.world, d0 = RR.distOf ? RR.distOf(a) : Number.isFinite(a.d0) ? a.d0 : 0, out = [];
  const stop = RR.stopOf ? Math.min(g.len, RR.stopOf(a)) : g.len, end = Math.min(stop, d0 + far);
  for (let k = 0; k + 1 < g.cum.length; k++) {
    if (g.cum[k + 1] <= d0) continue;
    if (g.cum[k] >= end) break;
    let x = g.pts[(k + 1) * 2], y = g.pts[(k + 1) * 2 + 1];
    if (g.cum[k + 1] > end) { const u = (end - g.cum[k]) / Math.max(1e-6, g.cum[k + 1] - g.cum[k]); x = g.pts[k * 2] + (x - g.pts[k * 2]) * u; y = g.pts[k * 2 + 1] + (y - g.pts[k * 2 + 1]) * u; }
    out.push({ x: w.near ? w.near(x, a.x) : x, y });
  }
  if (F) { F.pathEnd = end; F.pathStop = stop; }
  return out;
}
// 3a takes it back (nobody near): the soldiers become numbers again, the camp and the engines are struck, the numbers go on
// from what was played here
// (a siege's phase for 3a; its retreat and the victors in the plaza are endings — settled first, never a phase to resume:
//  a verdict on the ground is final)
const PHASE3A = { march: 'camp', camp: 'camp', build: 'build', bombard: 'bombard', assault: 'assault' };
export function dematerialize(game, id) {
  const W = game.warfare;
  let F = W.forces.get(id);
  if (!F) return null;
  if (F.kind === 'pending') { W.forces.delete(id); return { n: F.n, dn: 0 }; }
  // a fight whose end 3b is playing (a rout, the winners standing, a retreat, the victors in the plaza): its verdict goes to
  // 3a first (the same path as when it ends here), then the shape it settled into is taken back
  if (F.army && finishing(F)) {
    if (F.kind === 'battle') endBattle(game, F); else finishForce(game, F);
    F = W.forces.get(id);
    if (!F) return { dn: 0, settled: 1 };
  }
  const dn = Math.max(0, (F.dead | 0) - (F.repDead | 0)), dl = F.dl?.length ? F.dl.splice(0) : [];
  F.repDead = F.dead;
  const out = { n: F.n, dn, dl, gd: F.genDead ? 1 : 0, eng: F.kind === 'siege' ? siegeReport(game, F) : engObj(F.eng), lost: F.dead, killed: F.killed, state: F.army ? game.realms?.armies?.get(F.id)?.state || F.army.state : F.kind, x: Math.round(F.x), y: Math.round(F.y) };
  if ((F.gl | 0) > (F.glRep | 0)) { out.gl = F.gl - (F.glRep | 0); F.glRep = F.gl; }
  if (F.kind === 'siege') out.siege = { ...siegeStatus(game, F), phase: PHASE3A[F.phase] || 'bombard', hrs: (F.sg?.hrs0 || 0) + Math.floor(F.T / Math.max(1, (game.env?.dayLength || 780) / 24)), live: F.phase };
  endForce(game, F, true);
  return out;
}
// a force of 3a whose fight here is over (the battle won / lost, the place taken, the siege given up): the camp is struck
// (a real end), the last deaths reported, and 3a takes the verdict AT ONCE (game.realms.settle — the army goes home, holds
// the place, marches on, whoever stays near); the force then takes its new shape in place with the same soldiers (sync:
// a column going home, the winners marching on) — or, its army gone, they leave out of sight
export function finishForce(game, F, outcome = null) {
  if (!F.army) { endForce(game, F); return; }
  if (F.done) return;
  const W = game.warfare, out = outcome || (F.kind === 'siege' ? (F.sg?.captured ? 'taken' : 'lifted') : 'lost');
  if (F.kind === 'siege') siegeEnd(game, F);
  report(game, F);
  F.done = true;
  if (!F.settled) { F.settled = true; try { game.realms?.settle?.(F.id, { outcome: out, x: Math.round(F.x), y: Math.round(F.y) }); } catch (e) { console.error(e); } } // (a siege lifted on the ground was settled at its verdict: siegeAI.js)
  if (W.forces.get(F.id) !== F) return;
  const a = game.realms?.armies?.get(F.id);
  if (a && a.state !== 'home' && a.live) sync(game, a); else leave(game, F);
}
function endForce(game, F, quiet = false) {
  const W = game.warfare;
  if (F.kind === 'siege' || F.sg) siegeEnd(game, F); // (a siege suspended by a battle about it: its camp too)
  for (const m of [...(F.live?.values() || []), ...(F.away?.values() || [])]) dropSoldier(game, F, m);
  if (F.tag) W.tagOf.delete(F.tag);
  W.forces.delete(F.id);
  if (F.kind !== 'pending') game.net.emit('war.end', { id: F.id, quiet: quiet ? 1 : 0 });
  if (!quiet) report(game, F, 'end');
}

// ---------- one force through every shape (3a → 3b: docs/ref/ARMY-AI-PLAN.md D.3) ----------
// sync(army): the only call 3a makes while an army is live — its force made if there is none, its shape changed IN PLACE
// when the army's state changed (a column arrives and besieges, meets an army, goes home after a fight: the same soldiers,
// names and faces — owner: "ninguém some nem aparece na frente do jogador"), its numbers brought to the army's (a contingent
// merged in: reserves; a garrison left behind: those soldiers walk away out of sight)
const shapeOf = (a) => (a.state === 'siege' ? 'siege' : a.state === 'battle' ? 'battle' : 'march');
export function sync(game, a) {
  const W = game.warfare, RR = game.realms;
  if (!game.net.auth || !a) return null;
  let F = W.forces.get(a.id);
  if (!F) return materialize(game, a);
  if (F.kind === 'pending' || !F.units || !F.army) return F;
  if (a.state === 'home') { leave(game, F); return null; }
  unleave(F);
  if (finishing(F)) return F;
  const want = shapeOf(a);
  if (want === 'battle') {
    if (F.done || F.kind !== 'battle' || F.foe !== a.foe) {
      const foe = a.foe ? RR?.armies?.get(a.foe) : null;
      if (!foe || foe.state !== 'battle' || foe.foe !== a.id) return F; // (its other side not in the battle yet: next pass)
      let O = W.forces.get(foe.id);
      if (O && finishing(O)) return F;
      morph(game, F, 'battle', a);
      if (!O || O.kind === 'pending' || !O.units) { if (O) W.forces.delete(foe.id); O = newForce(game, specOf(foe), 'battle'); } else { unleave(O); morph(game, O, 'battle', foe); }
      pairBattle(game, O, F);
    }
  } else if (F.done || F.kind !== want) morph(game, F, want, a);
  else if (F.kind === 'march' && (a.state === 'march' || a.state === 'retreat') && F.routeKey !== RR?.routeOf?.(a)?.key) { F.path = routeAhead(game, a, F); F.routeKey = RR?.routeOf?.(a)?.key; } // (a new road: going home)
  const cur = RR?.armies?.get(a.id) || a; // (a morph reports the deaths so far: the row as it is now)
  F.army = cur;
  reconcile(game, F, cur);
  return F;
}
// a force takes another shape with the same soldiers (kind march / siege / battle): busy hands freed, the soldiers running
// from a fight (a rout, a retreat) leave out of sight, the ones over the new shape's cap too; the morale starts again from
// what is left
function morph(game, F, kind, a) {
  const W = game.warfare;
  W.stats.morphs++;
  report(game, F); // (the deaths so far, under the old shape)
  // (a siege into a battle about it — a relief at its camp, a march passing it: suspended, its camp and engines stand, the
  //  same plan taken up again if it wins · back to its siege: resumed · anything else — a real lift, a place taken: its
  //  camp struck)
  const about = (a?.phase || '').startsWith('siege/');
  if (F.sg && kind === 'battle' && F.kind === 'siege' && about) siegeSuspend(game, F);
  else if (F.sg && !(kind === 'siege' && F.sg.suspended && F.sg.sid === a.target) && !(kind === 'battle' && F.sg.suspended && about)) { siegeEnd(game, F); F.sg = null; }
  Object.assign(F, { ff: null, slotOf: null, rear: null, bt: null, deploy: null, ready: false, foe: null, path: [], kind, done: false, leaving: false, phase: kind === 'battle' ? 'deploy' : 'march', t: 0, T: 0, repT: 0, spawnWait: null, spawnBurst: null, fieldOk: false, foeGenT: -1e9, evMor: 0, handBack: 0, settled: false, cmd: null, sec: null });
  Object.assign(F, { n0: Math.max(1, F.n), dead: 0, repDead: 0, rallyB: 0, rallyT: 0, sid: a.target >= 0 ? a.target : null, army: a, eng: engObj(a.eng), lv: Math.max(1, a.lv | 0 || F.lv) });
  for (const m of [...F.live.values()]) {
    if (m.dead) continue;
    m.job = null; m.task = null;
    if (m.order?.k === 'flee') retire(game, F, m); else m.order = null;
  }
  const low = game.quality === 'low' ? WAR.cap.low : 1, cap = Math.max(4, Math.floor((kind === 'siege' ? WAR.cap.siege : WAR.cap.side) * low));
  const over = [...F.live.values()].filter((m) => !m.dead && m.soldier.role !== 'general').sort((p, q) => q.soldier.i - p.soldier.i);
  for (let c = aliveIn(F); c > cap && over.length; c--) retire(game, F, over.shift());
  if (kind === 'siege') { if (F.sg?.suspended) siegeResume(game, F); else siegeSetup(game, F, { ...siegeSpec(a), from: [F.anchor.x, F.anchor.y] }); } // (a column that arrived: from where it stands, round the walls to its camp)
  else if (kind === 'march') { F.path = a.state === 'march' || a.state === 'retreat' ? routeAhead(game, a, F) : []; F.routeKey = game.realms?.routeOf?.(a)?.key; }
  publish(game, F, true);
}
// the force's numbers brought to its army's (3a's n, less the deaths not reported yet): more → reserves (fillRanks brings
// them from the rear, out of sight); fewer → the last ones not on the ground go first, then the live ones walk away
function reconcile(game, F, a) {
  const R = F.ros;
  if (!R || F.done) return;
  const want = Math.max(0, (a.n | 0) - Math.max(0, (F.dead | 0) - (F.repDead | 0)));
  if (want === F.n) return;
  if (want > F.n) {
    const add = Math.min(want - F.n, ROS_MAX - R.m);
    for (let k = 0; k < add; k++) { const i = R.m++; F.units.push({ i, role: roleAt(R, i), dead: false }); }
    F.n += add; F.n0 += add;
    F.order = spawnOrder(F.units);
    return;
  }
  let rm = F.n - want;
  const n1 = rm;
  const pick = (ok) => {
    for (let i = F.units.length - 1; i >= 0 && rm > 0; i--) {
      const u = F.units[i];
      if (u.dead || !ok(u)) continue;
      u.dead = true; u.gone = true; R.dead.add(u.i); F.n--; rm--; // sync-ok: host-only force (its public row goes in war.force)
      const m = F.live.get(u.i);
      if (m && !m.dead) retire(game, F, m);
    }
  };
  pick((u) => !F.live.has(u.i) && !F.away.has(u.i) && !coreOf(R, u.i));
  pick((u) => !F.live.has(u.i) && !coreOf(R, u.i));
  pick((u) => !coreOf(R, u.i));
  pick(() => true);
  F.n0 = Math.max(F.n, F.n0 - (n1 - rm));
}
// a soldier leaves the ground: it walks away from the players (out of sight) and is taken off when nobody sees it (or after
// 60 s) — its unit stays in the force's numbers unless it left the army
function retire(game, F, m) {
  const i = m.soldier.i;
  if (F.live.get(i) === m) F.live.delete(i);
  m.job = null; m.task = null;
  let px = null, py = 0, bd = 1e9;
  for (const q of allPlayers(game)) { if (q.dead) continue; const d = Math.hypot(game.world.dx(q.x, m.x), q.y - m.y); if (d < bd) { bd = d; px = q.x; py = q.y; } }
  let ux = -(F.face?.x ?? 0), uy = -(F.face?.y ?? 1);
  if (px != null && bd > 0.5) { ux = game.world.dx(m.x, px) / bd; uy = (m.y - py) / bd; }
  // (a flee it already had — a retreat out of the camp, a rout — is kept only when it leads out of sight: a router running
  //  towards the players is turned away from them, else the 60 s limit would take it off in their sight)
  if (m.order?.k !== 'flee' || inAnyView(game, m.order.x, m.order.y, 4, 4)) m.order = { k: 'flee', x: m.x + ux * 60, y: m.y + uy * 60, fx: ux, fy: uy };
  m._awayT = game.worldTime;
  F.away.set(i, m);
}
// a force whose army is gone from the field (merged, home, wiped): its soldiers walk away out of sight, then it ends
function leave(game, F) {
  if (F.leaving) return;
  if (F.kind === 'pending' || !F.units || !F.live) { game.warfare.forces.delete(F.id); return; } // (a battle side still waiting for its other side: nobody on the ground)
  if (!F.army) { endForce(game, F, true); return; }
  if (F.sg) { siegeEnd(game, F); F.sg = null; }
  F.leaving = true; F.done = true; F.ff = null;
  for (const m of [...F.live.values()]) if (!m.dead) retire(game, F, m);
  if (F.phase !== 'end') { F.phase = 'end'; publish(game, F, true); }
}
// 3a merged a contingent into an army (game/realms.js arrive): the contingent's soldiers on the ground join that army's force
// where they stand — new indices of its roster that keep their own role, name and face (R.as), the same creatures (nid) —
// and walk into its ranks (owner: "ninguém some nem aparece na frente do jogador"); the rest of the contingent comes as
// reserves (sync → reconcile). Its general rides off (the army has its own): it walks away out of sight. Its deaths not
// reported yet go with the army's next report (the contingent's row is gone).
function absorb(game, C, M) {
  if (!C || !M || C === M) return 0;
  if (C.kind === 'pending' || !C.units || !C.live) { leave(game, C); return 0; }
  const R = M.ros;
  if (!R || !M.army || M.kind === 'pending' || !M.units || M.done || M.leaving || finishing(M) || M.units.length !== R.m) return 0;
  const dn = Math.max(0, (C.dead | 0) - (C.repDead | 0));
  C.repDead = C.dead; M.repDead = (M.repDead | 0) - dn;
  let moved = 0;
  for (const [i, m] of [...C.live]) {
    if (m.dead || m.soldier.role === 'general' || R.m >= ROS_MAX) continue;
    const j = R.m++, u0 = C.units[i], as = u0?.as || { role: m.soldier.role, tag: C.tag, i };
    (R.as || (R.as = new Map())).set(j, as);
    M.units.push({ i: j, role: as.role, dead: false, as });
    C.live.delete(i);
    if (u0) u0.gone = true; // sync-ok: host-only force (the contingent's, ending)
    m.soldier.i = j; m.soldier.f = M.id; m.order = null; m.job = null; m.task = null; m._slot = null;
    M.live.set(j, m);
    M.n++; M.n0++; moved++;
  }
  if (moved) { M.order = spawnOrder(M.units); game.warfare.stats.merged += moved; publish(game, M, true); }
  if (C.army) leave(game, C); else endForce(game, C, true);
  return moved;
}
// its army back in the field after all: the soldiers walking away turn back to it
function unleave(F) {
  if (!F.leaving) return;
  F.leaving = false; F.done = true;
  for (const [i, m] of [...F.away]) if (!m.dead && !F.units[i]?.dead && !F.live.has(i)) { F.away.delete(i); m.order = null; m._gone = false; F.live.set(i, m); }
}

// ---------- soldiers in and out (host) ----------
// (quiet: on purpose where it stands — a soldier a player took; else a living soldier of an army taken off in a player's
//  sight is counted: stats.droppedInView, never by design)
function dropSoldier(game, F, m, quiet = false) {
  const E = game.entities, i = E.indexOf(m);
  if (i >= 0) E.splice(i, 1); // sync-ok: host-only creature list (the soldier is a number again)
  if (F.live?.get(m.soldier.i) === m) F.live.delete(m.soldier.i);
  if (F.away?.get(m.soldier.i) === m) F.away.delete(m.soldier.i);
  game.warfare.byNid.delete(m.nid);
  if (game.player.target === m) { game.player.target = null; game.events.emit('target', { target: null }); }
  game.warfare.stats.dropped++;
  if (F.army && !m.dead && !quiet && inAnyView(game, m.x, m.y, 2, 3)) game.warfare.stats.droppedInView++;
}
function crewEnt(game, id) {
  if (typeof id !== 'string' || id[0] !== '~') return null;
  const nid = id.slice(1);
  if (!game.net.auth) return game.net.entsApi?.byNid?.(nid) || null;
  const m = game.warfare.byNid.get(nid);
  if (m) return m;
  for (const e of game.entities) if (e.npc && String(e.nid) === nid) return e; // (a town's catapult crew — npc.js catapultTask)
  return null;
}
const aliveIn = (F) => { let n = 0; if (F.live) for (const m of F.live.values()) if (!m.dead) n++; return n; };
const liveTotal = (game) => { let n = 0; for (const F of game.warfare.forces.values()) n += aliveIn(F) + (F.away?.size || 0); return n; }; // (the bodies on the ground do not count: they do not think)
// where a new soldier appears: its spot when nobody sees it, else behind its lines out of sight — an army's soldiers never
// pop up in a player's sight: they wait (up to 4 s) for a spot out of it, then step in behind the rear rank
function spawnSpot(game, F, u, want) {
  const now = game.worldTime, seen = (q) => inAnyView(game, q[0], q[1], 2, 3);
  F._spawnWaited = false;
  if (want && !inAnyView(game, want[0], want[1], 2, 3)) { const q = solNear(game, want[0], want[1], 3); if (q && !seen(q)) { F.spawnWait = null; return q; } }
  const back = F.rear ? F.rear(u) : [F.anchor.x - F.face.x * 10, F.anchor.y - F.face.y * 10];
  const at = (k) => solNear(game, back[0] - F.face.x * k * 3 + ((u.i % 5) - 2) * 0.9, back[1] - F.face.y * k * 3 + (((u.i / 5) | 0) % 3) * 0.9, 3);
  for (let k = 0; k < 6; k++) if (!inAnyView(game, back[0] - F.face.x * k * 3, back[1] - F.face.y * k * 3, 2, 3)) { const q = at(k); if (q && !seen(q)) { F.spawnWait = null; return q; } }
  if (!F.army) return at(5);
  // (every spot in sight: the wait starts again for every burst of reserves — one that ended lets the rest of that tick's
  //  burst step in with it; a wait not renewed for a moment — no reserve needed meanwhile — is stale)
  if (F.spawnBurst === now) { F._spawnWaited = true; return at(0); }
  if (F.spawnWait == null || now - (F.spawnWaitT ?? -1e9) > 2 * WAR.tick + 0.5) F.spawnWait = now;
  F.spawnWaitT = now;
  if (now - F.spawnWait < 4) return null;
  F.spawnWait = null; F.spawnBurst = now; F._spawnWaited = true;
  return at(0);
}
function fillRanks(game, F) {
  const W = game.warfare, low = game.quality === 'low' ? WAR.cap.low : 1;
  const nForces = [...W.forces.values()].filter((q) => q.live && q.kind !== 'pending' && q.phase !== 'end').length || 1;
  F.cap = Math.max(4, Math.floor(Math.min((F.kind === 'siege' ? WAR.cap.siege : WAR.cap.side) * low, (WAR.cap.total * low) / nForces))); // (a weak device: × low, once)
  if (F.phase === 'rout' || F.phase === 'retreat' || F.phase === 'end' || F.phase === 'held' && F.t > 10) return;
  let made = 0, total = liveTotal(game), alive = aliveIn(F);
  // (owner: "todos deveriam aparecer de uma vez" — a force that has nobody out yet comes out whole, at once; then the
  //  reserves step in as soldiers fall, a few a tick)
  const per = alive === 0 ? F.cap : WAR.spawnPerTick;
  for (const i of F.order) {
    if (alive >= F.cap || total >= WAR.cap.total * low || made >= per) break;
    const u = F.units[i];
    if (u.dead || F.live.has(i) || F.away?.has(i)) continue; // (one walking away: not twice on the ground)
    const at = spawnSpot(game, F, u, F.slotOf ? F.slotOf(u) : null);
    if (!at) continue;
    const m = spawnSoldier(game, F, u, at[0], at[1]);
    if (!m) continue;
    if (F.army && inAnyView(game, at[0], at[1], 2, 3)) { W.stats.spawnedInView++; if (!F._spawnWaited) W.stats.spawnedInViewNoWait++; }
    F.live.set(i, m); W.byNid.set(m.nid, m);
    made++; total++; alive++; W.stats.spawned++;
    F.onSpawn?.(game, F, m);
  }
}

// ---------- hurt, killed (host) ----------
function onHurt(game, m, src) {
  soldierHurt(game, m, src);
  if (isPlayer(game, src)) { repHit(game, m, src, false); const F = game.warfare.forceOfEnt(m); if (F) F.hitT = game.worldTime; } // (hitT: a column's halt waits for the players' blows to stop)
}
function onKilled(game, m, killer) {
  // a guard of a besieged place felled by a soldier of its siege (combat.js killMob): 3a counts it off the defence (gl)
  if (m?.npc) {
    const K = killer?.soldier ? game.warfare.forceOfEnt(killer) : null;
    if (K && K.kind === 'siege' && m.npc.guard && K.sid === m.npc.sid) K.gl = (K.gl | 0) + 1;
    return;
  }
  // (combat.js killMob → m.onDeath: only for a player's killing blow)
  const F = game.warfare.forceOfEnt(m), src = killer?.owner || killer || m.pfoe?.e || null;
  if (F && src) repHit(game, m, src, true);
}
// reputation for helping the side the soldier fights (docs/REINOS.md §14 "Jogadores"): with the kingdom it attacks (+) and
// with its own (−), gathered per player and sent at most every WAR.rep.every seconds (no spam)
function repHit(game, m, pl, killed) {
  const F = game.warfare.forceOfEnt(m);
  if (!F) return;
  const pid = pl === game.player ? game.net.pid : pl.pid, uid = uidOf(game, pid);
  if (!uid) return;
  const foeK = sideAgainst(game, F);
  const RP = WAR.rep;
  let B = F.rep.get(uid);
  if (!B) F.rep.set(uid, (B = { pid, hits: 0, d: 0, sent: 0, kills: 0, t: game.worldTime }));
  B.pid = pid;
  if (killed) { const role = m.soldier.role; B.d += role === 'general' ? RP.general : role === 'eng' ? RP.engineer : RP.kill; B.kills++; }
  else if (++B.hits % RP.hits === 0) B.d += RP.hit;
  B.foeK = foeK;
  flushRep(game, F, false);
}
// the kingdom a player helps by fighting force F: the owner of the place it besieges; in a battle, the other army's
function sideAgainst(game, F) {
  if (F.kind === 'siege' && F.sid != null) return ownerOf(game, F.sid);
  if (F.kind === 'battle' && F.foe) return game.warfare.forces.get(F.foe)?.k ?? -1;
  return -1;
}
function flushRep(game, F, all) {
  const RP = WAR.rep, now = game.worldTime;
  for (const [uid, B] of F.rep) {
    if (!B.d || (!all && now - B.t < RP.every)) continue;
    const room = Math.max(0, RP.cap - B.sent), d = Math.min(B.d, room);
    B.d = 0; B.t = now;
    if (!d) continue;
    B.sent += d;
    const R = game.towns.realm, place = F.kind === 'siege' && F.sid != null ? R.settlements[F.sid]?.name : null;
    const gk = B.foeK, gn = gk >= 0 ? R.kingdoms[gk]?.name : null;
    const mk = memberOf(game, uid);
    const toast = gn ? `+${d} reputação com o Reino de ${gn} — ${place ? 'defendendo ' + place : 'na batalha contra ' + F.name}${mk !== F.k ? ` · −${d} com ${F.name}` : ''}` : `Você lutou contra o exército de ${F.name}`;
    if (game.realms?.reward) {
      // (3a's reputation op: the side helped, with its notice; the attackers' kingdom quietly)
      if (gk >= 0) game.realms.reward(B.pid, gk, d, place ? `defendendo ${place}` : `na batalha contra o Reino de ${F.name}`);
      if (mk !== F.k) game.realms.reward(B.pid, F.k, -d, '');
    } else game.net.emit('war.rep', { u: uid, k: gk, d: gk >= 0 ? d : 0, k2: F.k, d2: mk === F.k ? 0 : -d, by: B.pid, toast });
  }
}
export function repelled(game, F) {
  // the attackers gave up: whoever fought them gets the bonus of having defended the place
  for (const B of F.rep.values()) if (B.kills || B.hits >= 3) B.d += WAR.rep.repelled;
  flushRep(game, F, true);
  game.army?.onOutcome?.('repelled', F); // (the defenders' enlisted players near the place: the bonus — game/army.js)
}

// ---------- the defense hooks (people.js / towns.js) ----------
function siegeOn(game, sid) {
  for (const F of game.warfare.forces.values()) if (F.kind === 'siege' && F.sid === sid && FIGHTING.has(F.phase) && F.phase !== 'held') return F;
  return null;
}
function threatOn(game, sid) { const F = siegeOn(game, sid); return F && F.phase !== 'retreat' ? siegeThreat(game, F) : null; }
// a ballista bolt (ballista.js): a town crew's hits the soldiers at war with the town; a player's, the ones the rule lets
function boltHits(game, b, e) {
  if (b.by === 'npc') { const o = game.world.objById.get(b.oid); const k = o?.town != null ? ownerOf(game, o.town) : o?.realm ?? null; return k != null && atWar(game, k, e.soldier.k); }
  const pl = (() => { for (const q of allPlayers(game)) if ((q === game.player ? game.net.pid : q.pid) === b.by) return q; return null; })();
  return !!pl && !playerMayHurt(game, pl, e);
}

// a town crew's ballista on the engines of an army besieging it (npc.js crewTask): { x, y, dead, o } of each
function engineTargets(game, S) {
  const F = siegeOn(game, S.sid);
  if (!F || !F.sg?.jobs) return [];
  const out = [];
  for (const j of F.sg.jobs) { const o = j.id ? game.world.objById.get(j.id) : null; if (isEngineObj(o) && !o.blueprint && j.role !== 'ws') out.push({ x: o.tx + o.fw / 2, y: o.ty + o.fh / 2, dead: false, o, z: 0, role: j.role }); }
  return out;
}
// a bolt stuck in a structure of an army (an engine, a tent): siege damage — a town's ballista (whoever shoots it) when its
// place is at war with that army; a player's own ballista when the player may hurt that army (playerMayHurtStruct)
const BOLT_SDMG = 240;
function boltStruct(game, b) {
  const w = game.world, x = b.x + b.ux * 0.5, y = b.y + b.uy * 0.5, tx = Math.floor(x), ty = Math.floor(y);
  if (!w.inBounds(tx, ty)) return;
  const o = game.build.grid.main.get(w.idx(tx, ty));
  if (!o || o.realm == null || o.removed || o.blueprint) return;
  const crew = game.world.objById.get(b.oid), k = crew?.town != null ? ownerOf(game, crew.town) : crew?.realm ?? null;
  if (k != null) { if (!atWar(game, k, o.realm)) return; }
  else { const pl = b.by && b.by !== 'npc' ? playerOfPid(game, b.by) : null; if (!pl || playerMayHurtStruct(game, pl, o)) return; }
  damageStructure(game, o, BOLT_SDMG, b.x, b.y);
}
const playerOfPid = (game, pid) => { for (const q of allPlayers(game)) if ((q === game.player ? game.net.pid : q.pid) === pid) return q; return null; };
// the force a structure of an army belongs to (its engines, the pieces of its camp)
function forceOfStruct(game, o) {
  for (const F of game.warfare.forces.values()) if (F.sg && (F.sg.jobs?.some((j) => j.id === o.id) || F.sg.camp?.includes(o.id))) return F;
  return null;
}
// may player pl damage the army structure o (its siege engines, its camp) with an engine of its own (a catapult's stone, a
// ballista's bolt — game/siege.js siegeCanDamage)? null = yes, else why not — the soldiers' rule (soldier.js
// playerMayHurt): a skirmish's other side; never its own kingdom's or an ally's; a kingdom at war with it; a traveller
// while the army is attacking a place (owner: "as torres de cerco podem receber dano de catapultas")
export function playerMayHurtStruct(game, pl, o) {
  const k = o?.realm;
  if (k == null) return 'Não é de um exército';
  if (game.creative) return 'Modo criativo';
  if (game.skirmish?.on) { const sk = game.skirmish.kOf?.(pl); if (sk != null) return sk < 0 ? 'Fora da partida' : sk === k ? 'É do seu lado' : null; }
  const pid = pl === game.player ? game.net.pid : pl?.pid || null, mk = memberOf(game, uidOf(game, pid));
  if (mk === k) return 'É do seu próprio reino';
  if (mk >= 0 && atWar(game, mk, k)) return null;
  if (mk >= 0 && game.realms?.rel?.(mk, k) === 'ally') return 'É de um reino aliado';
  const F = forceOfStruct(game, o);
  return F && FIGHTING.has(F.phase) ? null : 'Só se danifica o exército de um reino em guerra com o seu, ou que esteja atacando um lugar';
}

// ---------- the host system ----------
export function warfareSystem() {
  let tickT = 0, frame = 0;
  return {
    sync: 'host', // the soldiers are host creatures (guests: proxies); the shared state goes in ops
    update(game, dt) {
      const W = game.warfare;
      if (W?.saved && game.towns?.realm) restoreSaved(game);
      if (!W || !W.forces.size) { if (W) W.stats.live = 0; return; }
      const t0 = performance.now();
      frame++;
      tickT -= dt;
      const players = allPlayers(game).filter((q) => !q.dead);
      if (tickT <= 0) {
        tickT = WAR.tick;
        for (const F of [...W.forces.values()]) {
          if (F.leaving && W.forces.get(F.id) === F) { if (!aliveIn(F) && !F.away?.size) endForce(game, F, true); continue; } // (its army gone: once its soldiers are out of sight, it ends)
          if (F.kind === 'pending' || !F.units || F.done || W.forces.get(F.id) !== F) continue; // (one ended by another's tick meanwhile: a battle ends both)
          F.t += WAR.tick; F.T += WAR.tick;
          forceTick(game, F, players);
        }
      }
      let n = 0;
      for (const F of W.forces.values()) {
        if (!F.live || !F.units) continue;
        const list = F._list || (F._list = []);
        list.length = 0;
        for (const m of F.live.values()) {
          if (m.dead) { if (!m._goneAt) { m._goneAt = game.worldTime; death(game, F, m); } else if (game.worldTime - m._goneAt > 24 || (game.worldTime - m._goneAt > 8 && !inAnyView(game, m.x, m.y, 2, 3))) dropSoldier(game, F, m); continue; }
          if (m._gone) { dropSoldier(game, F, m); continue; }
          let d = 1e9;
          for (const q of players) { const dd = Math.abs(game.world.dx(q.x, m.x)) + Math.abs(q.y - m.y); if (dd < d) d = dd; }
          m._pd = d;
          m._acc += dt;
          list.push(m);
          if (d > WAR.nearR && (frame + m.id) % WAR.farK && m.state !== 'chase') continue;
          soldierBrain(game, F, m, m._acc);
          m._acc = 0;
          n++;
        }
        if (frame & 1) separate(game, list);
        if (F.ff) { const f0 = performance.now(); F.ff.tick(0.8); W.stats.flowMs += performance.now() - f0; }
        // (two lines in the clash: the soldiers of the two sides kept apart — the lines press, never one heap — M7)
        if (frame & 1 && F.kind === 'battle' && F.phase === 'clash' && F.foe && tacOn()) { const O = W.forces.get(F.foe); if (O && O.kind === 'battle' && O._list && O._sepF === frame) separateFoes(game, list, O._list); }
        F._sepF = frame;
        // the soldiers walking away (retired: over the cap, left the army, a rout over): off the ground once nobody sees them
        if (F.away?.size) for (const m of [...F.away.values()]) {
          const now = game.worldTime;
          if (m.dead) { if (!m._goneAt) { m._goneAt = now; death(game, F, m); } else if (now - m._goneAt > 24 || (now - m._goneAt > 8 && !inAnyView(game, m.x, m.y, 2, 3))) dropSoldier(game, F, m); continue; }
          if (m._gone || now - (m._awayT ?? now) > 60 || !inAnyView(game, m.x, m.y, 2, 3)) { dropSoldier(game, F, m); continue; }
          soldierBrain(game, F, m, dt);
          n++;
        }
      }
      const ms = performance.now() - t0, S = W.stats;
      S.frames++; S.msSum += ms; S.maxMs = Math.max(S.maxMs, ms); S.brains = n; S.ms = ms;
      S.live = liveTotal(game); S.peak = Math.max(S.peak, S.live);
      S.last.push(ms); if (S.last.length > 600) S.last.shift();
    },
  };
}
// every peer: the general's standard (a drawable beside the general, raised while it rallies — the 'cast' pose)
export function warfareFxSystem() {
  const pool = [], seen = new Set();
  let wired = false, cryT = -9, cryLast = '', lookT = 0;
  return {
    sync: 'cosmetic',
    update(game, dt) {
      // a force comes into view of the local player for the first time: what it is and what the player may do
      lookT -= dt;
      if (lookT <= 0 && game.warfare?.forces.size && game.towns?.realm) {
        lookT = 1;
        const p = game.player;
        for (const F of game.warfare.forces.values()) {
          if (!F.pub || seen.has(F.id) || p.dead || game.skirmish?.on || Math.hypot(game.world.dx(F.x, p.x), F.y - p.y) > 75) continue; // (a skirmish tells its own story: ui/skirmish.js)
          seen.add(F.id);
          game.events.emit('toast', { text: announce(game, F), kind: 'info' });
        }
      }
      if (!wired) {
        wired = true;
        // a shout of an army (op war.cry): a toast for the local player when it is near (the same line not twice in a row)
        game.events.on('warcry', ({ text, x, y }) => {
          const p = game.player;
          if (p.dead || !(Math.hypot(game.world.dx ? game.world.dx(x, p.x) : x - p.x, y - p.y) < 60)) return;
          if (game.time - cryT < 2.5 && cryLast === text) return;
          cryT = game.time; cryLast = text;
          game.events.emit('toast', { text, kind: 'warn' });
        });
      }
      for (const e of game.entities) {
        if (!e.soldier || e.soldier.role !== 'general') continue;
        const want = !e.dead && e.action?.type === 'cast' ? 1 : 0;
        e._rallyK = (e._rallyK || 0) + Math.max(-dt * 1.5, Math.min(dt * 3, want - (e._rallyK || 0)));
        e._rallyT = e._rallyK > 0 ? 1 : null;
      }
    },
    collect(game, list, v) {
      let n = 0;
      for (const e of game.entities) {
        if (!e.soldier || e.soldier.role !== 'general' || e.dead) continue;
        if (e.x < v.x0 - 2 || e.x > v.x1 + 2 || e.y < v.y0 - 2 || e.y > v.y1 + 4) continue;
        const d = pool[n] || (pool[n] = { x: 0, y: 0, e: null, draw(B, A, t) { drawStandard(B, A, this.e, this.e.crest, t, liftOf(this.e)); } });
        n++;
        d.e = e; d.x = e.x; d.y = e.y + (e.facing === 'n' ? 0.05 : -0.05);
        list.push(d);
      }
    },
  };
}
// "Cerco de Estrosa: o exército do Reino de Rabel (34 soldados) — acampando. Defenda o lugar: …"
function announce(game, F) {
  const R = game.towns.realm, K = R.kingdoms[F.k], kn = K ? K.name : '?', me = memberOf(game, uidOf(game, game.net.pid));
  const phase = PHASE_PT[F.phase] || F.phase, n = F.n | 0;
  if (F.kind === 'siege' && F.sid != null) {
    const s = R.settlements[F.sid], ok = ownerOf(game, F.sid), on = R.kingdoms[ok]?.name || '?';
    const hint = me === F.k ? 'É o exército do seu reino.' : me === ok ? `Defenda ${s.name}: lutar com os soldados dá reputação com o Reino de ${on}.` : `Quem lutar com os soldados ajuda a defender ${s.name} (reputação com o Reino de ${on}).`;
    return `Cerco de ${s.name}: o exército do Reino de ${kn} (${n} soldados) — ${phase}. ${hint}`;
  }
  if (F.kind === 'battle' && F.foe) {
    const O = game.warfare.forces.get(F.foe), on = R.kingdoms[O?.k]?.name || '?';
    return `Batalha: o Reino de ${kn} contra o Reino de ${on}. Lutar por um dos lados dá reputação com ele.`;
  }
  return `Um exército do Reino de ${kn} marcha por aqui (${n} soldados). Em paz com você: não ataca quem não o ataca.`;
}
// a save taken up again (host): its debug sieges start over from their place (the camp and engines still standing are
// adopted); the armies of 3a are 3a's to hand back
function restoreSaved(game) {
  const W = game.warfare, rows = W.saved;
  W.saved = null;
  for (const r of rows || []) {
    const sg = r[14];
    if (r[3] !== 'siege' || !Array.isArray(sg) || W.forces.has(r[0])) continue;
    const F = startSiege(game, { id: r[0], k: r[2], sid: sg[0], n: r[8], lv: r[9], at: [sg[1], sg[2]], eng: r[15] && typeof r[15] === 'object' ? r[15] : null });
    if (!F) continue;
    let lost = Math.max(0, r[8] - r[7]);
    for (let i = F.units.length - 1; i >= 0 && lost > 0; i--) if (F.units[i].role !== 'general' && F.units[i].role !== 'eng') { F.units[i].dead = true; F.dead++; F.n--; lost--; }
    publish(game, F, true);
  }
}
function death(game, F, m) {
  const u = F.units[m.soldier.i];
  if (F.sec && m._sec && F.sec[m._sec]) F.sec[m._sec].lost++; // (its section's losses: the section's morale)
  if (u && !u.dead) { u.dead = true; F.dead++; F.n = Math.max(0, F.n - 1); F.dl?.push(u.i); F.ros?.dead.add(u.i); }
  if (m.soldier.role === 'general' && !F.genDead) {
    F.genDead = true; F.rallyB = 0; // (no more rallies: what the general's shouts held up goes at once)
    shout(game, F, `O general do Reino de ${F.name} caiu!`, m.x, m.y);
    if (F.kind === 'battle' && F.foe) { const O = game.warfare.forces.get(F.foe); if (O) O.foeGenT = game.worldTime + WAR.morale.foeGenT; } // (the other side takes heart)
  }
  m.order = null; m.job = null;
  if (F.kind === 'battle' && F.foe) { const O = game.warfare.forces.get(F.foe); if (O) O.killed++; }
  publish(game, F);
}

// one force, every WAR.tick (0.5 s): its foes, its ranks, its phase, its morale
function forceTick(game, F, players) {
  const W = game.warfare;
  // nobody near any more (3a takes it back as numbers): a debug force simply ends
  let pd = 1e9;
  for (const q of players) pd = Math.min(pd, Math.hypot(game.world.dx(q.x, F.x), q.y - F.y));
  if (F.done) return; // (its fight is over: 3a takes it back — dematerialize)
  if (pd > WAR.dropR && !F.keep) { if (!F.army) endForce(game, F); return; } // (an army of 3a: 3a hands it back to the numbers when nobody is near; a skirmish's: kept)
  // the foes it may fight (a short list scanned by each soldier now and then: no scan of every creature per soldier)
  F.foes.length = 0;
  if (F.kind === 'battle' && F.foe) { const O = W.forces.get(F.foe); if (O) for (const m of O.live.values()) if (!m.dead) F.foes.push(m); }
  if (F.kind === 'siege' && F.sid != null) { const rec = game.people?.live?.get(F.sid); if (rec) for (const m of rec.ents.values()) if (!m.dead && m.npc.guard) F.foes.push(m); }
  for (const O of W.forces.values()) if (O !== F && O.live && O.id !== F.foe && atWar(game, O.k, F.k) && Math.hypot(O.x - F.x, O.y - F.y) < Math.max(90, F.reach, O.reach || 0)) for (const m of O.live.values()) if (!m.dead) F.foes.push(m); // (another army at war nearby: a relief force; a skirmish's garrison)
  if (game.army?.en?.size || game.skirmish?.on) for (const q of players) if (Math.hypot(game.world.dx(q.x, F.x), q.y - F.y) < Math.max(70, F.reach) && game.army.soldierFoe(F.k, q)) F.foes.push(q); // (an enlisted player of a kingdom at war with it — game/army.js; a skirmish's side)
  morale(game, F);
  if (F.kind === 'siege') siegeTick(game, F);
  else if (F.kind === 'battle') battleTick(game, F);
  else if (F.kind === 'march') marchTick(game, F);
  else if (F.kindTick) F.kindTick(game, F); // (startForce: a skirmish's garrison)
  if (W.forces.get(F.id) !== F) return; // (it ended in its own tick: nothing more to publish)
  fillRanks(game, F);
  flushRep(game, F, false);
  // where the force is (its living soldiers' middle) — the public row follows
  let sx = 0, sy = 0, c = 0;
  for (const m of F.live.values()) if (!m.dead) { sx += m.x; sy += m.y; c++; }
  if (c) { F.x = sx / c; F.y = sy / c; }
  publish(game, F);
  if (F.T - (F.repT || 0) > 2) { F.repT = F.T; report(game, F); } // (every 2 s: deltas — 3a's row changes only when something did)
}

// ---------- morale and the general ----------
function morale(game, F) {
  const M = WAR.morale, loss = (F.dead / Math.max(1, F.n0)) * 100;
  let out = 0;
  if (F.kind === 'battle' && F.foe) { const O = game.warfare.forces.get(F.foe); if (O && O.n > 0 && F.n < O.n * 0.6) out = M.outnumbered; }
  // the general rallies the line now and then while it wavers (a shout, the standard raised)
  const gen = [...F.live.values()].find((m) => m.soldier.role === 'general' && !m.dead);
  F.rallyT -= WAR.tick;
  F.rallyB = F.genDead ? 0 : F.rallyB * M.rallyDecay; // (a rally's heart fades between the shouts)
  F.bonus = game.worldTime < (F.foeGenT ?? -1e9) ? M.foeGen : 0; // (the enemy's general fell: + for a while)
  const base = M.start - loss * M.perLoss - (F.genDead ? M.general : 0) - out + F.bonus + (F.evMor || 0); // (evMor: a siege's events — siegeAI.js moraleEvents)
  if (gen && F.rallyT <= 0 && base + F.rallyB < 88 && FIGHTING.has(F.phase) && F.phase !== 'rout' && F.phase !== 'retreat') {
    F.rallyT = M.rallyEvery; F.rallyB = Math.min(32, F.rallyB + M.rally);
    gen.action = { type: 'cast', t: 0, dur: 1.2 }; gen._rallyT = game.worldTime;
    shout(game, F, CRIES.rally, gen.x, gen.y);
  }
  F.morale = clamp(base + F.rallyB, 0, 100);
}

// ---------- the field battle ----------
// The ground commander (docs/ref/ARMY-AI-PLAN.md C.11, M7; off — today's charge into one melee — with content/war.js
// WAR.cmd.on false): each side's stance (hold / attack) every WAR.battle.stanceEvery s from the strengths (powerOf of what
// it still has, standing and reserves) and the archers; the volley before the charge; a clash where the lines press on
// each other and keep their slots (no blob); a left, a centre and a right with their own morale and a reserve that steps
// in where a wing wavers; the commands shouted (content/soldiers.js CRIES). Skirmish and debug forces have no row: they
// attack (a debug force may carry a hint: spec.st).
const tacOn = () => RW.cmd?.on !== false;
const LCR = ['L', 'C', 'R'], MIRROR = { L: 'R', C: 'C', R: 'L' };
const archersOf = (G) => { let a = 0; for (const u of G.units) if (!u.dead && u.role === 'archer') a++; return a; };
const strengthOf = (G) => powerOf(Math.max(0, G.n), G.lv); // (S = (alive + reserve) · lvK: n is both)
// the stance hint: an army's row st ('d' = defend — set by 3a; a row without it: 'a'), a debug force's spec.st, else none
function stanceHint(game, F) {
  const a = F.army ? game.realms?.armies?.get(F.id) : null;
  if (a) return a.st === 'd' ? 'd' : 'a';
  return F.stH || null;
}
function stance(game, F, O) {
  const B = WAR.battle, C = F.cmd || (F.cmd = { st: 'attack', r: 1, e: 1, h: null, at: -1e9, stT: -1e9, both: 0, forced: false, vol: null, near: 0, hunt: false });
  if (!O || F.T - C.at < B.stanceEvery) return C;
  C.at = F.T;
  const r = strengthOf(F) / Math.max(1e-6, strengthOf(O)), e = (archersOf(F) + 1) / (archersOf(O) + 1), h = stanceHint(game, F);
  C.r = r; C.e = e; C.h = h;
  if (C.forced || F.phase === 'clash') return C; // (forced to attack by a stand-off · in the clash: no more choosing)
  // 1. a defender holds while it is not far the weaker · 2. much the stronger attacks · 3. many more archers: hold and loose
  const st = !h ? 'attack' : h === 'd' && r >= B.holdR ? 'hold' : r >= B.attackR ? 'attack' : e >= B.archK ? 'hold' : 'attack';
  // (a stance stands stanceDwell s before it may change again — no hold / attack flicker by the thresholds; leaving the
  //  attack ends a volley: the archers back behind the line)
  if (st !== C.st && F.T - C.stT >= B.stanceDwell) {
    C.st = st; C.stT = F.T;
    if (st !== 'attack' && C.vol && C.vol !== 'done') C.vol = 'done';
    if (F.phase === 'advance') shout(game, F, st === 'hold' ? CRIES.hold : CRIES.advance);
  }
  return C;
}
// both holding for holdMax s: the stronger attacks (a tie: the one that is not the defender; then the id)
function breakStandoff(game, F, O) {
  const a = F.cmd, b = O.cmd;
  const pick = a.r > b.r + 1e-9 ? F : b.r > a.r + 1e-9 ? O : a.h !== 'd' && b.h === 'd' ? F : b.h !== 'd' && a.h === 'd' ? O : F.id < O.id ? F : O;
  pick.cmd.forced = true; pick.cmd.st = 'attack'; pick.cmd.stT = pick.T; a.both = b.both = 0;
  shout(game, pick, CRIES.advance);
}
// the slot of each living soldier in its lines: infantry in front (W wide), the archers behind, the general between; in a
// battle with ≥ secMin infantry the line's columns are the left, the centre and the right (m._sec) and a reserve (m._res)
// stands reserveBack behind the centre — or, committed, just behind the front rank of the section it went to; at the
// volley the archers step volleyFront ahead of the line
function formation(game, F, column = false) {
  const inf = [], arch = [], gen = [];
  for (const m of F.live.values()) { if (m.dead) continue; const r = m.soldier.role; if (r === 'archer') arch.push(m); else if (r === 'general') gen.push(m); else inf.push(m); }
  inf.sort((a, b) => a.soldier.i - b.soldier.i); arch.sort((a, b) => a.soldier.i - b.soldier.i);
  const B = WAR.battle, fx = F.face.x, fy = F.face.y, rx = -fy, ry = fx, ax = F.anchor.x, ay = F.anchor.y;
  const S = !column && F.kind === 'battle' && tacOn() ? sections(F, inf) : null, line = S ? S.line : inf;
  // (the clash: each man keeps his column — lineGrid; before it, the slots by index)
  const Gd = !column && F.kind === 'battle' && F.phase === 'clash' && tacOn() ? lineGrid(F, line, clamp(Math.ceil(line.length / 2), 5, 16)) : null;
  const Wi = column ? 3 : Gd ? Gd.W : clamp(Math.ceil(line.length / 2), 5, 16), Wa = column ? 3 : clamp(Math.ceil(arch.length / 2), 4, 14);
  const rowsI = Gd ? Gd.cols.reduce((p, q) => Math.max(p, q.length), 0) : Math.ceil(line.length / Wi);
  const put = (m, c, r, W, back, lat = 0) => { const o = (c - (W - 1) / 2) * B.lineW + lat, x = ax + rx * o - fx * (back + r * B.rowD), y = ay + ry * o - fy * (back + r * B.rowD); m._slot = [x, y]; return o; };
  const nS = Math.max(1, Math.round(Wi * B.secSide)), secOf = (c) => (c < nS ? 'L' : c >= Wi - nS ? 'R' : 'C');
  if (S) for (const k of LCR) { const q = F.sec[k]; q.n = 0; q.sx = 0; q.sy = 0; q.so = 0; }
  const place = (m, c, rr) => {
    if (!S) { m._sec = null; put(m, c, rr, Wi, 0); return; }
    const k = secOf(c), q = F.sec[k];
    m._sec = k;
    // (a wavering section: held back — it does not press — and its slots jitter)
    const jit = q.waver ? ((hash(m.soldier.i, Math.floor(F.T * 2)) % 1000) / 1000 - 0.5) * 2 * B.jitter : 0;
    q.so += put(m, c, rr, Wi, q.back + jit, jit);
    q.n++; q.sx += m._slot[0]; q.sy += m._slot[1];
  };
  if (Gd) Gd.cols.forEach((col, c) => col.forEach((m, rr) => place(m, c, rr)));
  else line.forEach((m, j) => place(m, j % Wi, Math.floor(j / Wi)));
  const ab = rowsI * B.rowD + 2.2, vol = !column && F.cmd?.vol && F.cmd.vol !== 'done';
  arch.forEach((m, j) => put(m, j % Wa, Math.floor(j / Wa), Wa, vol ? -B.volleyFront : ab));
  gen.forEach((m) => put(m, 0, 0, 1, Math.max(1.6, ab - 1.4)));
  F.depth = ab + Math.ceil(arch.length / Wa) * B.rowD + 2;
  if (S) {
    const V = F.sec.V, res = S.res, Wv = clamp(res.length, 1, 6);
    for (const k of LCR) { const q = F.sec[k]; q.at = q.n ? [q.sx / q.n, q.sy / q.n] : null; q.lat = q.n ? q.so / q.n : 0; }
    // (the reserve: behind the centre; committed — at the section it went to, just behind its front rank, between its men)
    const tq = V.to ? F.sec[V.to] : null, back = tq ? 0.6 + tq.back : Math.max(B.reserveBack, F.depth + 1), lat = tq ? tq.lat + B.lineW / 2 : 0;
    let sx = 0, sy = 0;
    res.forEach((m, j) => { put(m, j % Wv, Math.floor(j / Wv), Wv, back, lat); m._sec = V.to || null; sx += m._slot[0]; sy += m._slot[1]; if (tq) tq.n++; });
    V.n = res.length; V.at = res.length ? [sx / res.length, sy / res.length] : null;
    if (!V.to) F.depth = Math.max(F.depth, back + Math.ceil(res.length / Wv) * B.rowD + 2);
  }
  F.rear = () => [ax - fx * (F.depth + 6), ay - fy * (F.depth + 6)];
  F.slotOf = (u) => [ax - fx * (F.depth + 2) + rx * ((u.i % 7) - 3), ay - fy * (F.depth + 2) + ry * ((u.i % 7) - 3)];
}
// the clash's line (F.grid, from the clash's first tick): W columns fixed then, each man keeps his column — one who falls,
// the men behind him in that column step up a rank (the rear fills the gap, nobody crosses the line); a newcomer (a
// soldier come on the ground, a reserve no longer apart) goes to the rear of the shortest column; a column emptied: the
// rear man of a column beside it with two or more steps over, else the line closes up — narrower (only ever: each man
// shifts half a file, none crosses the line)
function lineGrid(F, line, W0) {
  let G = F.grid;
  if (!G) { G = F.grid = { W: Math.max(1, Math.min(W0, line.length)), cols: [] }; for (let c = 0; c < G.W; c++) G.cols.push([]); line.forEach((m, j) => G.cols[j % G.W].push(m)); return G; }
  const now = new Set(line), have = new Set();
  for (const col of G.cols) { for (let r = col.length - 1; r >= 0; r--) if (!now.has(col[r])) col.splice(r, 1); for (const m of col) have.add(m); }
  const mid = (G.W - 1) / 2;
  for (const m of line) {
    if (have.has(m)) continue;
    let b = 0;
    for (let c = 1; c < G.W; c++) { const p = G.cols[c].length, q = G.cols[b].length; if (p < q || (p === q && Math.abs(c - mid) < Math.abs(b - mid))) b = c; }
    G.cols[b].push(m);
  }
  for (let c = 0; c < G.W; c++) {
    if (G.cols[c].length) continue;
    let b = -1;
    for (const e of [c - 1, c + 1]) if (b < 0 && e >= 0 && e < G.W && G.cols[e].length >= 2) b = e;
    if (b >= 0) G.cols[c].push(G.cols[b].pop());
  }
  if (line.length && G.cols.some((q) => !q.length)) { G.cols = G.cols.filter((q) => q.length); G.W = G.cols.length; }
  return G;
}
// the sections of a battle line: decided once the line has ≥ secMin living infantry before the clash — the reserve
// (reserve share of them, ≥ reserveMin: the highest indices, picked then) and the line — and kept through the battle's
// losses until fewer than secOff infantry stand (then one section for good); never ≥ secMin before the clash: one section
function sections(F, inf) {
  const B = WAR.battle, row = () => ({ n: 0, lost: 0, m: 100, waver: false, back: 0, at: null, lat: 0, sx: 0, sy: 0, so: 0, cryT: -1e9, ov: null });
  const S = F.sec || (F.sec = { on: false, gone: false, L: row(), C: row(), R: row(), V: { n: 0, to: null, at: null, made: false, t: -1 } });
  const off = () => { S.on = false; for (const m of inf) { m._res = false; m._sec = null; } return null; };
  if (S.gone) return off();
  if (!S.on) {
    if (inf.length < B.secMin || (F.phase !== 'deploy' && F.phase !== 'advance')) return off();
    S.on = true;
  } else if (inf.length < B.secOff) { S.gone = true; return off(); } // sync-ok: F.sec is host-only (the ground commander)
  if (!S.V.made) {
    S.V.made = true;
    const want = Math.max(B.reserveMin, Math.round(inf.length * B.reserve));
    for (let j = inf.length - 1, c = 0; j >= 0 && c < want; j--, c++) inf[j]._res = true;
  }
  const line = [], res = [];
  for (const m of inf) (m._res ? res : line).push(m);
  return { line, res };
}
// each tick of the advance and the clash: the sections' morale — the force's less secK × (its loss % − the line's) —,
// a wing that wavers (below secWaver; steady again 3 above), the reserve committed once (a wavering section · after
// commitT s of clash an enemy section below secLow: the section facing it · after commitC s: the centre)
function secTick(game, F, O) {
  const S = F.sec, B = WAR.battle;
  if (!S?.on) return;
  let lost = 0, all = 0;
  for (const k of LCR) { lost += S[k].lost; all += S[k].lost + S[k].n; }
  const lineLoss = all ? (lost / all) * 100 : 0, fight = F.phase === 'advance' || F.phase === 'clash';
  for (const k of LCR) {
    const q = S[k], sl = q.lost + q.n ? (q.lost / (q.lost + q.n)) * 100 : 0;
    q.m = q.ov != null ? q.ov : clamp(F.morale - B.secK * (sl - lineLoss), 0, 100);
    const w = fight && q.n > 0 && (q.waver ? q.m < B.secWaver + 3 : q.m < B.secWaver);
    if (w && !q.waver && k !== 'C' && game.worldTime - q.cryT > 10) { q.cryT = game.worldTime; shout(game, F, k === 'L' ? CRIES.waverL : CRIES.waverR, q.at?.[0] ?? F.x, q.at?.[1] ?? F.y); }
    q.waver = w;
    q.back = w && F.phase === 'clash' ? Math.min(4, q.back + B.press * WAR.tick) : Math.max(0, q.back - B.press * WAR.tick);
  }
  const V = S.V;
  if (V.to || !V.n || !fight) return;
  let to = LCR.filter((k) => S[k].waver && S[k].n > 0).sort((a, b) => S[a].m - S[b].m)[0] || null;
  if (!to && F.phase === 'clash' && F.t > B.commitT && O?.sec?.on) { const e = LCR.filter((k) => O.sec[k].n > 0 && O.sec[k].m < B.secLow).sort((a, b) => O.sec[a].m - O.sec[b].m)[0]; if (e) to = MIRROR[e]; }
  if (!to && F.phase === 'clash' && F.t > B.commitC) to = 'C';
  if (!to) return;
  V.to = to; V.t = F.T;
  shout(game, F, CRIES.reserve, V.at?.[0] ?? F.x, V.at?.[1] ?? F.y);
}
function battleTick(game, F) {
  const W = game.warfare, O = W.forces.get(F.foe), B = WAR.battle, bt = F.bt, sp = WAR.speed, tac = tacOn();
  if (!O) { if (F.phase !== 'won' && F.phase !== 'rout') setPhase(game, F, 'won'); }
  // the enemy's direction (it moves)
  if (O && F.phase !== 'rout') { const dx = O.anchor.x - F.anchor.x, dy = O.anchor.y - F.anchor.y, d = Math.hypot(dx, dy) || 1; if (d > 4) F.face = { x: dx / d, y: dy / d }; F.fx = F.face.x; F.fy = F.face.y; }
  const moveAnchor = (tx, ty, v) => { const dx = tx - F.anchor.x, dy = ty - F.anchor.y, d = Math.hypot(dx, dy); if (d < 0.3) return true; const s = Math.min(d, v * WAR.tick); F.anchor.x += (dx / d) * s; F.anchor.y += (dy / d) * s; return false; };
  // (toward the other line, stopping `stop` tiles short of its anchor)
  const toward = (stop, v) => { if (!O) return; const dx = O.anchor.x - F.anchor.x, dy = O.anchor.y - F.anchor.y, d = Math.hypot(dx, dy) || 1; if (d > stop) moveAnchor(O.anchor.x - (dx / d) * stop, O.anchor.y - (dy / d) * stop, v); };
  // the line keeps up with its slowest: the anchor waits while the soldiers are far behind their slots
  const lag = () => { let far = 0, c = 0; for (const m of F.live.values()) { if (m.dead || !m._slot || m.state === 'chase') continue; c++; if (Math.hypot(m._slot[0] - m.x, m._slot[1] - m.y) > 3) far++; } return c ? far / c : 0; };
  const dist = () => (O ? Math.hypot(O.anchor.x - F.anchor.x, O.anchor.y - F.anchor.y) : 99);
  switch (F.phase) {
    case 'march': {
      formation(game, F, true);
      if (lag() < 0.4 && moveAnchor(F.deploy.x, F.deploy.y, sp.march)) setPhase(game, F, 'deploy');
      orders(game, F, 'slot', { eng: 0, archerEng: 0 }); // (walking to the field: no fight on the way)
      break;
    }
    case 'deploy': {
      formation(game, F);
      // (forming: the soldiers still away from their slots walk there without fighting — the line formed, they stand
      //  ready, the archers with their range)
      orders(game, F, 'slot', F.ready ? { eng: 4 } : { eng: 0, archerEng: 0 });
      // (ready: the line formed — or near enough for 12 s (a few held up by the ground); the soldiers still walking from
      //  far — a deploy point away from where the column stood — keep walking, never into a fight: only a minute's wait
      //  for those that cannot get there at all)
      const L = lag();
      F.formT = L < 0.35 ? (F.formT || 0) + WAR.tick : 0; F.lag = L;
      const ready = L < 0.2 || F.formT > 12 || F.t > 60;
      F.ready = ready;
      if (ready && !F.hold && (!O || O.ready || O.phase === 'advance' || O.phase === 'clash') && F.t > 3) { // (hold: a skirmish's countdown)
        const C = tac ? stance(game, F, O) : null;
        setPhase(game, F, 'advance', !tac ? CRIES.charge : C.st === 'hold' ? CRIES.hold : CRIES.advance);
      }
      break;
    }
    case 'advance': {
      if (!tac) {
        formation(game, F);
        const d = dist();
        if (d > B.charge * 2 && lag() < 0.35) moveAnchor(bt.cx, bt.cy, sp.walk * 0.62);
        orders(game, F, 'slot', { eng: 4, archerEng: WAR.archer.range });
        if (d < B.charge * 2 + 1 || (O && O.phase === 'clash')) setPhase(game, F, 'clash', CRIES.charge);
        break;
      }
      const C = stance(game, F, O), d = dist();
      // (both holding: the stand-off breaks after holdMax s)
      if (O && C.st === 'hold' && O.cmd?.st === 'hold' && O.phase === 'advance') { C.both += WAR.tick; if (C.both >= B.holdMax) breakStandoff(game, F, O); }
      else C.both = 0;
      // the volley: an attacking side with as many archers stops volley tiles from the other line, its archers in front,
      // until volleyT s have gone by or the other line moved on (volleyMove) — then the charge
      if (C.st === 'attack' && O && C.vol !== 'done') {
        if (C.vol) { if (F.T - C.vol.t0 >= B.volleyT || Math.hypot(O.anchor.x - C.vol.ox, O.anchor.y - C.vol.oy) > B.volleyMove) { C.vol = 'done'; shout(game, F, CRIES.charge); } }
        else if (C.e >= 1 && d <= B.volley + 0.5) { C.vol = { t0: F.T, ox: O.anchor.x, oy: O.anchor.y }; shout(game, F, CRIES.volley); }
      }
      formation(game, F);
      const volley = !!C.vol && C.vol !== 'done';
      if (C.st === 'attack' && !volley && lag() < 0.35) toward(C.vol !== 'done' && C.e >= 1 ? B.volley : B.charge * 2, sp.walk * 0.62);
      orders(game, F, 'slot', { eng: 4, archerEng: volley ? WAR.archer.range * WAR.archer.volleyK : WAR.archer.range });
      secTick(game, F, O);
      if ((C.st === 'attack' && !volley && d < B.charge * 2 + 1) || (O && O.phase === 'clash')) setPhase(game, F, 'clash', CRIES.charge);
      break;
    }
    case 'clash': {
      if (!tac) {
        formation(game, F);
        for (const m of F.live.values()) {
          if (m.dead) continue;
          const r = m.soldier.role;
          if (r === 'archer' || r === 'general') { m.order = { k: 'slot', x: m._slot[0], y: m._slot[1], fx: F.face.x, fy: F.face.y, eng: r === 'archer' ? WAR.archer.range : 3 }; continue; }
          // infantry: the nearest foe anywhere; none left near — toward the other line
          m.order = { k: 'hunt', eng: 30, x: O ? O.anchor.x : F.anchor.x, y: O ? O.anchor.y : F.anchor.y };
        }
        break;
      }
      const C = stance(game, F, O), d = dist();
      if (C.vol !== 'done') C.vol = 'done'; // (the archers back behind the line)
      formation(game, F);
      // the press: toward the other line until the anchors are `near` apart (a holding side: once the other is at it)
      if (O && (C.st === 'attack' || d <= B.charge)) toward(B.near, d > 6 ? sp.walk * 0.8 : B.press);
      // (the lines melted into one heap anyway — the middles within blobR for blobT s: every man for himself)
      if (O) { C.near = Math.hypot(F.x - O.x, F.y - O.y) < B.blobR ? C.near + WAR.tick : 0; if (C.near >= B.blobT) C.hunt = true; }
      clashOrders(F, O, C);
      secTick(game, F, O);
      break;
    }
    case 'won': {
      formation(game, F);
      // a short pursuit (wonT s: the infantry after the runners, the archers loosing at their range), then the lines
      // stand; the battle ends after a while
      const pT = tac ? B.wonT : 6;
      for (const m of F.live.values()) { if (m.dead) continue; const r = m.soldier.role; m.order = F.t < pT && r !== 'general' && r !== 'archer' ? { k: 'hunt', eng: 18 } : { k: 'slot', x: m._slot[0], y: m._slot[1], fx: F.face.x, fy: F.face.y, eng: tac && r === 'archer' && F.t < pT ? WAR.archer.range : 5 }; }
      if (F.t > B.endT) { bt.end = 1; endBattle(game, F); }
      break;
    }
    case 'rout': {
      const bx = F.anchor.x - F.face.x * 70, by = F.anchor.y - F.face.y * 70;
      for (const m of F.live.values()) if (!m.dead && m.order?.k !== 'flee') m.order = { k: 'flee', x: bx + ((m.soldier.i % 9) - 4) * 2, y: by + (((m.soldier.i / 9) | 0) % 4) * 2, fx: F.face.x, fy: F.face.y };
      if (F.t > B.endT + 6 || !F.live.size) endBattle(game, F);
      break;
    }
  }
  // (the battle ended in this tick — both sides settled, an army's force already in its next shape: nothing more here)
  if (W.forces.get(F.id) !== F || F.kind !== 'battle' || F.done || F.phase === 'end') return;
  // morale broken: the line breaks and runs
  if (F.phase !== 'rout' && F.phase !== 'won' && F.phase !== 'march' && (F.morale < WAR.morale.rout || F.n <= 0)) {
    setPhase(game, F, 'rout', CRIES.rout);
    if (O && O.phase !== 'rout') setPhase(game, O, 'won');
    bt.winner = O?.id || null;
  }
  // too long: the weaker side gives way — what is left of its strength (powerOf × the share still standing), not the order
  // the forces tick in
  if (F.T > B.maxT && F.phase !== 'rout' && F.phase !== 'won') {
    const st = (G) => powerOf(G.n, G.lv) * (G.n / Math.max(1, G.n0));
    const L = !O || O.phase === 'rout' || O.phase === 'won' || st(F) <= st(O) ? F : O, Wn = L === F ? O : F;
    setPhase(game, L, 'rout', CRIES.rout);
    if (Wn && Wn.phase !== 'won' && Wn.phase !== 'rout') setPhase(game, Wn, 'won');
    bt.winner = Wn?.id || null;
  }
}
// the clash's orders: the infantry keep their slots and fight what comes within slotEng (spears spearEng: the throw), never
// past slotLeash from it — the line holds, the rear fills the gaps (the formation from the living); the reserve not
// committed stands; archers loose at their range; the general by the standard; hunt only when the lines melted (C.hunt)
function clashOrders(F, O, C) {
  const B = WAR.battle, V = F.sec?.on ? F.sec.V : null;
  for (const m of F.live.values()) {
    if (m.dead || !m._slot) continue;
    const r = m.soldier.role;
    if (C.hunt && r !== 'archer' && r !== 'general') { m.order = { k: 'hunt', eng: B.huntEng, x: O ? O.anchor.x : F.anchor.x, y: O ? O.anchor.y : F.anchor.y }; continue; }
    const res = V && m._res && !V.to;
    const eng = r === 'archer' ? WAR.archer.range : r === 'general' || res ? 3 : m.wprof?.type === 'spear' ? B.spearEng : B.slotEng;
    const leash = r === 'archer' ? 0 : r === 'general' || res ? 4 : B.slotLeash;
    const o = m.order && m.order.k === 'slot' ? m.order : (m.order = { k: 'slot' });
    o.x = m._slot[0]; o.y = m._slot[1]; o.fx = F.face.x; o.fy = F.face.y; o.eng = eng; o.run = false; o.leash = leash;
  }
}
// every living soldier to its slot (archers with their range; the reserve not committed only fights what is on it)
function orders(game, F, k, { eng = 4, archerEng = WAR.archer.range * 0.8 } = {}) {
  const V = F.sec?.on && F.kind === 'battle' ? F.sec.V : null;
  for (const m of F.live.values()) {
    if (m.dead || !m._slot) continue;
    const r = m.soldier.role;
    const O = m.order && m.order.k === k ? m.order : (m.order = { k });
    O.k = k; O.x = m._slot[0]; O.y = m._slot[1]; O.fx = F.face.x; O.fy = F.face.y; O.eng = r === 'archer' ? archerEng : V && m._res && !V.to ? Math.min(eng, 3) : eng; O.run = false; O.leash = r === 'archer' ? 0 : 9;
  }
}
function endBattle(game, F) {
  const W = game.warfare, O = W.forces.get(F.foe);
  const sides = [F, O].filter((G) => G && W.forces.get(G.id) === G && !G.done), st = (G) => (G.phase === 'rout' ? 'retreat' : 'won');
  // (both sides' last deaths reported first: 3a settles the battle for both at once)
  for (const G of sides) { flushRep(game, G, true); report(game, G, st(G)); }
  for (const G of sides) {
    if (W.forces.get(G.id) !== G || G.done) continue;
    if (st(G) === 'won') game.army?.onOutcome?.('won', G); // (the winners' enlisted players near the field: the bonus — game/army.js)
    // an army of 3a: its verdict to 3a, then the same soldiers in their new shape (the losers already ran; the winners march
    // on); a debug force ends (gone when nobody sees them)
    if (G.army) finishForce(game, G, st(G) === 'won' ? 'won' : 'lost');
    else { if (G.phase !== 'end') { G.phase = 'end'; publish(game, G, true); } endForce(game, G, true); }
  }
}

// ---------- a column on the march ----------
// One clock (owner: "a fonte de verdade tem que começar no mundo de verdade"): the column's anchor IS the army's place on its
// route by 3a's clock (game.realms.posOf) — it never runs ahead nor waits; the soldiers keep to their slots behind it. A
// camp's column stands at the camp. A soldier left far behind out of everyone's sight (the clock at 2–5x) steps up to it.
function marchTick(game, F) {
  const A = F.army ? game.realms?.armies?.get(F.id) : null;
  if (A) {
    game.realms.posOf(A);
    const w = game.world, tx = F.anchor.x + w.dx(A.x, F.anchor.x), ty = A.y, dx = tx - F.anchor.x, dy = ty - F.anchor.y, d = Math.hypot(dx, dy);
    const moving = (A.state === 'march' || A.state === 'retreat') && A.v > 0;
    if (moving && Number.isFinite(A._dir)) F.face = { x: Math.cos(A._dir), y: Math.sin(A._dir) };
    else if (d > 0.5) F.face = { x: dx / d, y: dy / d };
    F.fx = F.face.x; F.fy = F.face.y;
    F.anchor.x = tx; F.anchor.y = ty;
    // the road ahead (shown / debug): refreshed when little of it is left, never past the stop
    if (moving && F.pathEnd != null && F.pathEnd < F.pathStop - 0.5 && F.pathEnd - game.realms.distOf(A) < 40) F.path = routeAhead(game, A, F);
    if (A.state === 'march' || A.state === 'retreat') haltCheck(game, F, A);
  }
  formation(game, F, true);
  // (halted — a player attacks the column: it turns to fight; else the column keeps its order and its road)
  if (A?.phase === 'halt') orders(game, F, 'slot', { eng: 6, archerEng: WAR.archer.range });
  else orders(game, F, 'slot', { eng: 0, archerEng: 0 });
  for (const m of F.live.values()) {
    if (m.dead || !m._slot || Math.hypot(m._slot[0] - m.x, m._slot[1] - m.y) <= MARCH_LAG) continue;
    if (inAnyView(game, m.x, m.y, 2, 3) || inAnyView(game, m._slot[0], m._slot[1], 2, 3)) continue;
    const q = solNear(game, m._slot[0], m._slot[1], 3);
    if (q) { m.x = q[0]; m.y = q[1]; m._route = null; }
  }
}
const MARCH_LAG = 25; // tiles: a marching soldier this far behind its slot, out of sight, steps up to it
// a player fighting a live column (docs/ref/ARMY-AI-PLAN.md D.5): when ≥ WAR.cmd.halt.share of its living soldiers have a
// player for a foe (and its cooldown is over) it asks 3a to halt (report halt: 1 → the row stops on the map too: phase
// 'halt', v 0); it asks to march on (halt: 0) after `quiet` s with no player's blow, or `max` s at most
function haltCheck(game, F, A) {
  const HC = RW.cmd.halt, now = game.worldTime, hs = game.realms?.H?.halt?.get(F.id);
  if (A.phase !== 'halt') {
    if ((F.haltAsk && now - F.haltAsk < 3) || (hs && now < hs.cd)) return; // (asked a moment ago: 3a's row on its way · the cooldown)
    let alive = 0, foes = 0;
    for (const m of F.live.values()) {
      if (m.dead) continue;
      alive++;
      if ((m.pfoe && m.pfoe.until > now && m.pfoe.e && !m.pfoe.e.dead) || (m.foe && !m.foe.dead && isPlayer(game, m.foe))) foes++;
    }
    if (alive && foes >= HC.share * alive) { F.haltAsk = now; F.haltT = now; F.haltRep = 1; report(game, F); }
    return;
  }
  F.haltAsk = 0;
  const t0 = hs?.t0 ?? F.haltT ?? now;
  if (now - F.hitT >= HC.quiet || now - t0 >= HC.max) { F.haltRep = 0; report(game, F); }
}

// ---------- tests / debug ----------
function debugForce(game, id) {
  const W = game.warfare, F = id ? W.forces.get(id) : [...W.forces.values()][0];
  if (!F) return null;
  return {
    id: F.id, tag: F.tag, k: F.k, kind: F.kind, sid: F.sid, phase: F.phase, n: F.n, n0: F.n0, dead: F.dead, killed: F.killed, lv: F.lv, morale: Math.round(F.morale ?? 0), rallyB: r2(F.rallyB || 0), bonus: F.bonus || 0, genDead: !!F.genDead, cap: F.cap, foe: F.foe,
    gl: F.gl | 0, evMor: r2(F.evMor || 0), handBack: !!F.handBack,
    deploy: F.deploy ? { x: r2(F.deploy.x), y: r2(F.deploy.y) } : null, bt: F.bt ? { cx: r2(F.bt.cx), cy: r2(F.bt.cy), ux: r2(F.bt.ux), uy: r2(F.bt.uy) } : null, suspended: !!F.sg?.suspended,
    x: r2(F.x), y: r2(F.y), anchor: F.anchor ? { x: r2(F.anchor.x), y: r2(F.anchor.y) } : null, t: r2(F.t ?? 0), away: F.away?.size || 0, leaving: !!F.leaving, done: !!F.done,
    live: F.live ? [...F.live.values()].map((m) => ({ nid: m.nid, i: m.soldier.i, role: m.soldier.role, x: r2(m.x), y: r2(m.y), z: r2(m.z || 0), lv: m.lv | 0, hp: Math.round(m.hp), dead: !!m.dead, order: m.order?.k || null, foe: m.foe ? (m.foe.nid || (m.foe.pid ? 'p:' + m.foe.pid : 'player')) : null, act: m.action?.type || null, state: m.state })) : [],
    siege: F.kind === 'siege' ? siegeStatus(game, F) : null,
    // (the ground commander, M7: the stance — hold / attack, r, e, the hint, the volley — and the sections)
    stance: F.cmd ? { st: F.cmd.st, r: r2(F.cmd.r), e: r2(F.cmd.e), h: F.cmd.h, vol: F.cmd.vol === 'done' ? 'done' : F.cmd.vol ? 'on' : null, both: r2(F.cmd.both), forced: !!F.cmd.forced, hunt: !!F.cmd.hunt } : null,
    sec: F.sec ? { on: F.sec.on, ...Object.fromEntries(LCR.map((k) => { const q = F.sec[k]; return [k, { n: q.n, lost: q.lost, m: Math.round(q.m), waver: q.waver, back: r2(q.back), at: q.at ? q.at.map(r2) : null }]; })), V: { n: F.sec.V.n, to: F.sec.V.to, at: F.sec.V.at ? F.sec.V.at.map(r2) : null } } : null,
  };
}
export { siegeLoad };
