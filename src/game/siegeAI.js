// The playable siege (docs/REINOS.md §4, §5 "Para a fase 3", §14 "Fase 3b — o cerco"): a kingdom's force besieging a
// settlement near the players, on the host, through the same rules and ops as a player's siege engines.
//
//   march   → the column comes up to its camp spot, OUT of the defenders' reach (it measures the archers on the walls —
//             13 tiles + 20 % a story, as npc.js shoots — the ballistas' 34 tiles, the gate guards' chase) + a margin;
//   camp    → the engineers raise the camp: tents and banners in the kingdom's colours, fires (structures of the army:
//             o.realm = k, op war.mark);
//   build   → an Oficina de cerco in front of the camp, then the engines as real blueprints with build time (placeReason:
//             the player's own rules), the siege tower with the height of the wall stretch it is planned against
//             (towerStoriesFor), the trebuchets 34–43 tiles from their target;
//   bombard → an engineer on each trebuchet (siege.set user '~<nid>', the aim turned at the frame's speed, the shot
//             through mut/siege.js fireShot: the same reload and scatter as a player's) at a stretch of the wall:
//             persistent damage (siege.dmg) until a piece breaks → a breach;
//   assault → the ram pushed by its crew (siege.set push, the host's own stepping: siege.js hostPush) to the gate,
//             blows (ramBlow) until it breaks; the tower pushed to the wall, the ramp drops, the soldiers climb its
//             ladder, cross onto the wall walk and fight there, then go down inside; the infantry runs through any opening
//             (a flow field to the plaza over the soldiers' ground: closed gates and walls block), the archers shoot the
//             defenders on the walls, the general rallies from behind;
//   held    → the attackers hold the centre (the plaza) with no defender around for a while: game.realms.capture(sid, k);
//   retreat → heavy losses, the morale broken or too long: they run back past the camp; camp and engines are struck.
// The defenders are the place's watch (game/people.js, defense.js): the bell, the threat on the army's side
// (game.townDefense via game.warfare.threatOn), guards fighting soldiers of a kingdom at war, ballistas on soldiers and
// engines. Host only.

import { WAR, CRIES, CAMP } from './content/soldiers.js';
import { BUILDINGS } from './data.js';
import { ARTY, PUSH } from './content/siege.js';
import {
  towerStoriesFor, toWorld, slotLocal, ladderLocal, deckLocal, frontTiles, DIR, isGate, seatSpot, pivotOf, aimOf, angDiff, towerN, isEngineObj, frontAng,
} from './siege.js';
import { fireShot, ramBlow } from './mut/siege.js';
import { placeReason, baseFor, dimsOf } from './mut/structures.js';
import { solNear, solPass, stepTo, FlowField, surfAt, atWar, ownerOf, unstick } from './soldier.js';
import { setPhase, shout, repelled, finishForce } from './warfare.js';
import { allPlayers, inAnyView } from './players.js';
import { BALLISTA } from './ballista.js';
import { facingFrom } from './physics.js';
import { WAR as RW, powerOf, wallKind } from './content/war.js';
import { SIDES as SIDES_C, siegeVerdict } from './command.js';

const r2 = (v) => Math.round(v * 100) / 100;
const SIDES = SIDES_C; // (= siege.js DIR: rot r's front — game/command.js: an army row's sd is an index of it)
const sideIdx = (side) => SIDES.findIndex(([x, y]) => side && x === side[0] && y === side[1]);
const rotFacing = (dx, dy) => SIDES.findIndex(([x, y]) => x === dx && y === dy);
const ARCH_REACH = (lv) => 13 * (1 + 0.2 * (lv | 0)) + 1.5; // (npc.js: archerRange × heightK; + a margin)

// ---------- set up (warfare.js startSiege) ----------
export function siegeSetup(game, F, spec) {
  const s = game.towns.realm.settlements[spec.sid];
  const at = spec.at || [s.x + s.r + 40, s.y];
  // (have / ph / hrs0: a siege 3a hands over — what it built by numbers stands at once)
  // (sd: the side of the walls 3a chose — realms.js chooseSide; from: where the soldiers stand — a column that arrived here
  //  walks round the walls to its camp, it does not start there)
  const sd = Number.isInteger(spec.sd) && spec.sd >= 0 && spec.sd <= 3 ? spec.sd : -1;
  F.sg = { sid: spec.sid, at, sd, want: spec.eng || null, have: spec.have ? { ...spec.have } : null, ph: spec.ph || null, hrs0: spec.hrs || 0, plan: null, tries: 0, t: 0, camp: [], jobs: [], made: 0, capT: 0, shots: 0, breach: null, gateDown: false, rampDown: false, climbed: 0, onWall: 0, nrT: 0, vT: 0, ev: null };
  const p0 = Array.isArray(spec.from) && spec.from.every(Number.isFinite) ? spec.from : at;
  F.anchor = { x: p0[0], y: p0[1] };
  const dx = s.x - p0[0], dy = s.y - p0[1], d = Math.hypot(dx, dy) || 1;
  F.face = { x: dx / d, y: dy / d }; F.fx = F.face.x; F.fy = F.face.y;
  F.x = p0[0]; F.y = p0[1];
  F.phase = 'march';
  F.slotOf = (u) => slotOf(F, u);
  F.rear = () => [F.anchor.x - F.face.x * 8, F.anchor.y - F.face.y * 8];
}

// ---------- the plan: the side, the camp, the engines and their targets (once the place is all made here) ----------
// Spread over the force's ticks (a few ms each): the basics, then each of the four axis sides of the wall line weighed
// (a clear lane for the ram to a gate, one for the tower to a stretch of its height, room for the trebuchets), then the
// best side (facing the army, the most engines) with its camp and the workshop within 16 tiles of every engine.
function plan(game, F) {
  const G = F.sg, sid = G.sid, s = game.towns.realm.settlements[sid];
  let Q = G.pp;
  if (!Q) {
    if (!game.towns.ready?.(sid) || !game.people) return null;
    const S = game.people.of(sid), per = game.townDefense?.perimeter(sid);
    if (!S || !per) return null;
    const C = { x: per.cx, y: per.cy };
    const ax0 = G.at[0] - C.x, ay0 = G.at[1] - C.y, al = Math.hypot(ax0, ay0) || 1, A = { x: ax0 / al, y: ay0 / al };
    const pieces = [...per.pieces.values()].filter((p) => game.world.objById.has(p.id));
    const reach = [];
    for (const w of S.posts.walls) reach.push([w.x, w.y, ARCH_REACH(w.lv)]);
    for (const c of S.posts.crews) { const t = S.L.structs[c.s]?.[0]; reach.push([c.x, c.y, (ARTY[t] ? ARTY[t].range[1] : BALLISTA.range) + 1]); } // (the ballistas' bolts, the catapults' stones)
    const wallLv = Math.max(1, ...S.posts.walls.map((w) => w.lv | 0));
    const sides = SIDES.map(([sx, sy]) => [sx, sy]).sort((p, q) => (q[0] * A.x + q[1] * A.y) - (p[0] * A.x + p[1] * A.y));
    G.pp = Q = { S, per, C, A, pieces, reach, laneL: Math.max(12, Math.ceil(ARCH_REACH(wallLv)) + 2), sides, k: 0, cands: [] };
    return null;
  }
  const { S, per, C, A, pieces, reach } = Q, want = { treb: 1, ram: 1, tower: 2, ...(G.want || {}) }; // (two siege towers — owner: "no cerco devem ter 2 torres de cerco")
  if (Q.k < Q.sides.length) {
    // one side a tick
    const side = Q.sides[Q.k++], [nx, ny] = side, tx = -ny, ty = nx;
    const onSide = pieces.filter((p) => p.fx === nx && p.fy === ny);
    if (onSide.length < 4 && per.walled) { why('lado ' + side, onSide.length + ' peças'); return null; }
    const proj = (p) => (p.cx - C.x) * tx + (p.cy - C.y) * ty;
    const gates = onSide.filter((p) => p.gate), walls = onSide.filter((p) => !p.gate && gates.every((g) => Math.hypot(g.cx - p.cx, g.cy - p.cy) > 4.5));
    let ram = null;
    const towers = [];
    if (want.ram && gates.length) for (const g of gates.slice().sort((a, b) => Math.abs(proj(a)) - Math.abs(proj(b)))) { ram = laneFor(game, 'battering_ram', g, side, s, Q.laneL); if (ram) { ram.gate = g; break; } }
    if (want.tower && per.walled) {
      // the towers ~8 tiles from the ram's gate (one on each side of it when they fit), ≥ 6 tiles apart from each other
      const ref = ram ? proj(ram.gate) : 0;
      const cand = walls.filter((p) => !ram || (Math.abs(proj(p) - ref) > 5 && Math.abs(proj(p) - ref) < 16)).sort((a, b) => Math.abs(Math.abs(proj(a) - ref) - (ram ? 8 : 0)) - Math.abs(Math.abs(proj(b) - ref) - (ram ? 8 : 0)));
      for (const p of cand.slice(0, 24)) {
        if (towers.length >= (want.tower | 0)) break;
        if (towers.some((q) => Math.abs(proj(q.wall) - proj(p)) < 6)) continue;
        const t = laneFor(game, 'siege_tower', p, side, s, Q.laneL);
        if (t) { t.wall = p; towers.push(t); }
      }
    }
    const tower = towers[0] || null;
    // the trebuchets' targets: near the lanes (one workshop serves them all), apart from each other
    const lanes = [ram, ...towers].filter(Boolean), mid = lanes.length ? lanes.reduce((a, q) => a + ((q.tx + q.fw / 2 - C.x) * tx + (q.ty + q.fh / 2 - C.y) * ty), 0) / lanes.length : 0;
    const trebs = [];
    for (const p of walls.slice().sort((a, b) => Math.abs(proj(a) - mid) - Math.abs(proj(b) - mid))) {
      if (trebs.length >= Math.max(0, Math.min(3, want.treb | 0))) break;
      if (Math.abs(proj(p) - mid) > 12 || trebs.some((q) => Math.abs(proj(q.target) - proj(p)) < 5) || towers.some((t) => Math.abs(proj(t.wall) - proj(p)) < 3)) continue;
      let got = null;
      for (let D = WAR.siege.trebD[0]; D <= WAR.siege.trebD[1] && !got; D += 2) {
        const q = spotFor(game, 'trebuchet', p.cx + nx * D - 1.5, p.cy + ny * D - 1.5, rotFacing(-nx, -ny), 2);
        if (q && !trebs.some((t) => Math.abs(t.tx - q.tx) < 4 && Math.abs(t.ty - q.ty) < 4) && !lanes.some((l) => Math.abs(l.tx - q.tx) < 4 && Math.abs(l.ty - q.ty) < 4)) got = q;
      }
      if (got) trebs.push({ target: p, ...got });
    }
    const face = nx * A.x + ny * A.y;
    // (the side 3a chose — sd: +4 when it has a lane; each archer post on the walls that reaches where a pushed engine's
    //  crew stands at the wall: −0.15)
    const lanes2 = [ram, ...towers].filter(Boolean), sdOk = G.sd >= 0 && sideIdx(side) === G.sd && (lanes2.length || trebs.length);
    let cover = 0;
    for (const l of lanes2) { const ex = l.end[0] + l.fw / 2, ey = l.end[1] + l.fh / 2; for (const wp of S.posts.walls) if (Math.hypot(wp.x - ex, wp.y - ey) < ARCH_REACH(wp.lv)) cover++; }
    Q.cands.push({ side, onSide, ram, towers, trebs, cover, score: face * 1.2 + (ram ? 1.1 : 0) + (tower ? 1 : 0) + (towers.length > 1 ? 0.35 : 0) + (trebs.length ? 0.9 : 0) + (sdOk ? 4 : 0) - 0.15 * cover });
    return null;
  }
  // the best side
  // (a side with no room for its camp or its workshop is not tried again: the next best — the +4 of the side 3a chose
  //  never keeps a plan failing there)
  const best = Q.cands.filter((c) => !G.bad?.has(sideIdx(c.side))).sort((a, b) => b.score - a.score)[0];
  if (!best) { G.pp = null; return null; }
  const { side, onSide, trebs } = best, [nx, ny] = side, tx = -ny, ty = nx;
  let { ram } = best;
  const towers = best.towers;
  const pad = WAR.siege.pad, cr = WAR.siege.campR;
  const outOfReach = (x, y, extra = 0) => reach.every(([rx, ry, r]) => Math.hypot(x - rx, y - ry) >= r + extra) && Math.hypot(x - C.x, y - C.y) >= s.r + 12 + extra;
  // the camp: out of everything's reach on that side, toward the army
  const dl = Math.hypot(nx + A.x * 0.5, ny + A.y * 0.5) || 1, dir = { x: (nx + A.x * 0.5) / dl, y: (ny + A.y * 0.5) / dl };
  let camp = null;
  // (the army's row at a camp raised here before — a siege of 3a on its side, sd, taken up again: the same camp)
  {
    const ax = G.at[0] - C.x, ay = G.at[1] - C.y, ad = Math.hypot(ax, ay) || 1;
    if (G.sd >= 0 && sideIdx(side) === G.sd && (ax * nx + ay * ny) / ad > 0.7 && ad >= s.r + 12 + pad + cr - 0.5 && ad < s.r + 150 && outOfReach(G.at[0], G.at[1], pad + cr)) {
      const q = solNear(game, G.at[0], G.at[1], 2);
      if (q && openArea(game, q[0], q[1], 3)) camp = { x: q[0], y: q[1] };
    }
  }
  for (let D = s.r + 12 + pad + cr; D < s.r + 150 && !camp; D += 2) {
    for (const da of [0, 0.2, -0.2, 0.42, -0.42, 0.65, -0.65]) {
      const c = Math.cos(da), sn = Math.sin(da), ux = dir.x * c - dir.y * sn, uy = dir.x * sn + dir.y * c;
      const x = C.x + ux * D, y = C.y + uy * D;
      if (!outOfReach(x, y, pad + cr)) continue;
      const q = solNear(game, x, y, 2);
      if (q && openArea(game, q[0], q[1], 3)) { camp = { x: q[0], y: q[1] }; break; }
    }
  }
  const badSide = (what) => { (G.bad || (G.bad = new Set())).add(sideIdx(side)); why('lado ' + side, what); G.pp = null; G.tries += 10; return null; };
  if (!camp) return badSide('sem acampamento');
  // the workshop: in the middle of the engines' spots (a little further out), every engine within 15.5 tiles of it
  const eng = [ram, ...towers, ...trebs].filter(Boolean);
  const wsRot = nx ? 1 : 0;
  let ws = null, wsC = null;
  if (eng.length) {
    const cx = eng.reduce((a, q) => a + q.tx + q.fw / 2, 0) / eng.length + nx * 3, cy = eng.reduce((a, q) => a + q.ty + q.fh / 2, 0) / eng.length + ny * 3;
    for (const [ox, oy] of [[0, 0], [nx * 3, ny * 3], [tx * 3, ty * 3], [-tx * 3, -ty * 3], [-nx * 3, -ny * 3], [nx * 6, ny * 6]]) {
      ws = spotFor(game, 'siege_workshop', cx + ox - 1.5, cy + oy - 1, wsRot, 3, null, eng); // (never on an engine's spot)
      if (ws) break;
    }
  }
  if (!ws) ws = spotFor(game, 'siege_workshop', camp.x - dir.x * (cr + 4) - 1.5, camp.y - dir.y * (cr + 4) - 1, wsRot, 6, null, eng);
  if (!ws) return badSide('sem oficina');
  wsC = [ws.tx + ws.fw / 2, ws.ty + ws.fh / 2];
  const nearWs = (q) => q && Math.hypot(q.tx + q.fw / 2 - wsC[0], q.ty + q.fh / 2 - wsC[1]) <= 15.5;
  const jobs = [{ type: 'siege_workshop', tx: ws.tx, ty: ws.ty, rot: wsRot, v: 0, p: 0, id: null, role: 'ws' }];
  for (const q of trebs) if (nearWs(q)) jobs.push({ type: 'trebuchet', tx: q.tx, ty: q.ty, rot: q.rot, v: 0, p: 0, id: null, role: 'treb', target: q.target.id, tgt: [q.target.cx, q.target.cy] });
  if (nearWs(ram)) jobs.push({ type: 'battering_ram', tx: ram.tx, ty: ram.ty, rot: ram.rot, v: 0, p: 0, id: null, role: 'ram', target: ram.gate.id, end: ram.end, steps: ram.steps }); else ram = null;
  for (const tower of towers) if (nearWs(tower)) jobs.push({ type: 'siege_tower', tx: tower.tx, ty: tower.ty, rot: tower.rot, v: tower.v, p: 0, id: null, role: 'tower', target: tower.wall.id, end: tower.end, steps: tower.steps });
  // the infantry waits out of the archers' reach in front of the side; the archers' line is within reach of the walls
  const wallD = Math.max(...onSide.map((p) => (p.cx - C.x) * nx + (p.cy - C.y) * ny), per.A);
  const engProj = eng.length ? eng.reduce((a, q) => a + ((q.tx + q.fw / 2 - C.x) * tx + (q.ty + q.fh / 2 - C.y) * ty), 0) / eng.length : 0;
  const along = (d) => ({ x: C.x + nx * d + tx * engProj, y: C.y + ny * d + ty * engProj });
  const assembly = along(wallD + Q.laneL + 3), archLine = along(wallD + 13);
  const L = S.L, plaza = { x: L.plaza[0], y: L.plaza[1] };
  // the flow field to the plaza over a box around the place (the soldiers' ground: walls and closed gates block)
  const half = Math.ceil(Math.max(wallD + 30, Math.hypot(assembly.x - C.x, assembly.y - C.y) + 12));
  const ff = new FlowField(game, Math.floor(C.x - half), Math.floor(C.y - half), half * 2 + 1, half * 2 + 1);
  const goals = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (solPass(game, Math.floor(plaza.x) + dx, Math.floor(plaza.y) + dy)) goals.push([plaza.x + dx, plaza.y + dy]);
  G.pp = null;
  return { S, L, per, C, A: dir, army: A, side, camp, jobs, assembly, archLine, plaza, ff, goals, wallD, s, onSide: onSide.map((p) => p.id), laneL: Q.laneL };
}
// a free spot for a building (the player's placement rules; the workshop rule checked when it is built); near: [x, y] its
// middle must stay within 15.5 tiles of
function spotFor(game, type, x, y, rot, R = 4, near = null, avoid = null) {
  const [fw, fh] = dimsOf(type, rot);
  const clash = (tx, ty) => !!avoid && avoid.some((q) => q && tx < q.tx + q.fw + 1 && tx + fw + 1 > q.tx && ty < q.ty + q.fh + 1 && ty + fh + 1 > q.ty); // (a planned piece there, + a tile around)
  for (let r = 0; r <= R; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
    const tx = Math.round(x) + dx, ty = Math.round(y) + dy;
    if (near && Math.hypot(tx + fw / 2 - near[0], ty + fh / 2 - near[1]) > 15.5) continue;
    if (clash(tx, ty)) continue;
    const pr = planReason(game, type, tx, ty, rot);
    if (pr) { if (!r) why(type + '@' + tx + ',' + ty, pr); continue; }
    if (!openArea(game, tx + fw / 2, ty + fh / 2, Math.max(fw, fh) / 2 + 1)) { if (!r) why(type + '@' + tx + ',' + ty, 'apertado'); continue; }
    return { tx, ty, rot, fw, fh };
  }
  return null;
}
function planReason(game, type, tx, ty, rot) {
  const r = placeReason(game, type, tx, ty, null, rot);
  if (!r || (typeof r === 'string' && r.startsWith('Construa perto de uma Oficina'))) return null; // (the workshop comes first)
  return r;
}
// passable ground all around (x, y) (room for the camp / an engine and the soldiers around it)
function openArea(game, x, y, R) {
  let bad = 0, n = 0;
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { n++; if (!solPass(game, Math.floor(x + dx), Math.floor(y + dy))) bad++; }
  return bad <= n * 0.12;
}
// a pushed engine's lane: its start `L` tiles out from the target piece (out of the archers' reach, outside the town
// land), front toward the wall, every step of the way clear (the same test as a push: placeReason ignoring itself, the
// terrain's steps) -> { tx, ty, rot, fw, fh, v (a tower's stories), end [tx, ty] at the wall, steps }
const WHY = [];
export const planWhy = () => WHY.slice(-60); // (tests / debug: why lanes / spots were refused)
const why = (t, r) => { WHY.push(t + ': ' + r); if (WHY.length > 200) WHY.splice(0, 100); return null; };
function laneFor(game, type, p, side, s, L) {
  const [nx, ny] = side, rot = rotFacing(-nx, -ny), [fw, fh] = dimsOf(type, rot);
  const pw = p.gate ? (nx ? 1 : 2) : 1, ph = p.gate ? (nx ? 2 : 1) : 1; // (a gate: 2 tiles along the wall)
  let x0, y0;
  if (ny === 1) { x0 = p.x; y0 = p.y + ph; } else if (ny === -1) { x0 = p.x; y0 = p.y - fh; } else if (nx === 1) { x0 = p.x + pw; y0 = p.y; } else { x0 = p.x - fw; y0 = p.y; }
  let v = 0;
  if (type === 'siege_tower') {
    // two wall pieces side by side under its front, the same height, a walkable wall walk where the ramp lands
    const fr = frontTiles({ tx: x0, ty: y0, fw, fh, rot });
    v = towerStoriesFor(game, fr);
    if (!v || fr.some(([x, y]) => towerStoriesFor(game, [x, y]) !== v)) return why(type + '@' + p.x + ',' + p.y, 'altura ' + fr.map(([x, y]) => towerStoriesFor(game, [x, y])).join('/'));
    if (fr.some(([x, y]) => !surfAt(game, v, x + 0.5, y + 0.5))) return why(type + '@' + p.x + ',' + p.y, 'sem adarve');
  }
  let k = Math.max(L, 2);
  while (k < 50 && Math.hypot(x0 + nx * k + fw / 2 - s.x, y0 + ny * k + fh / 2 - s.y) <= s.r + 1.5) k++;
  const fake = { id: '~lane' };
  for (let j = 0; j <= k; j++) {
    const tx = x0 + nx * j, ty = y0 + ny * j;
    { const r = placeReason(game, type, tx, ty, null, rot, fake, 0); if (r) return why(type + '@' + p.x + ',' + p.y, `passo ${j} ${tx},${ty}: ${r}`); }
    if (j && game.world.hasHeight && Math.abs(game.world.heightAt(tx + fw / 2, ty + fh / 2) - game.world.heightAt(tx - nx + fw / 2, ty - ny + fh / 2)) > 0.7) return why(type + '@' + p.x + ',' + p.y, `passo ${j}: íngreme`);
  }
  const sx = x0 + nx * k, sy = y0 + ny * k;
  { const r = planReason(game, type, sx, sy, rot); if (r) return why(type + '@' + p.x + ',' + p.y, 'início: ' + r); }
  return { tx: sx, ty: sy, rot, fw, fh, v, end: [x0, y0], steps: k };
}

// ---------- every force tick (0.5 s) ----------
const NOT_READY = 90; // s: a place still not made here this long — 3a takes its siege back to the numbers (realms.js liveCheck)
const VERDICT_EVERY = 10; // s: the siege's verdict on the ground (game/command.js siegeVerdict — the rules 3a plays by)
const GO_BOMB = 30; // s of bombardment before the assault, once the ram and the towers are ready
const RETREAT_T = 45; // s: a siege's retreat on the ground at most (its soldiers run off from the camp; then the column goes home)
const SYNC_MAX = 45; // s of assault at most that a pushed engine waits for the slowest (the ram and the towers reach the wall together)
export function siegeTick(game, F) {
  const G = F.sg, dt = WAR.tick;
  G.t += dt;
  if (!G.plan && F.phase !== 'retreat') {
    // (the ready gate: the place not all made here yet — it waits, no try counted; an army's siege that waits NOT_READY s
    //  goes back to the numbers — never a retreat of its own for that)
    if (!G.pp && !(game.towns.ready?.(G.sid) && game.people)) {
      G.nrT += dt;
      if (G.nrT > NOT_READY && F.army) F.handBack = 'ready';
      formationAt(game, F, F.anchor.x, F.anchor.y, F.face.x, F.face.y, 0);
      return;
    }
    G.plan = plan(game, F);
    if (!G.plan) { if (++G.tries > 120) { if (F.army) F.handBack = 'plan'; else setPhase(game, F, 'retreat'); } formationAt(game, F, F.anchor.x, F.anchor.y, F.face.x, F.face.y, 0); return; }
    const P = G.plan;
    F.face = { x: -P.A.x, y: -P.A.y }; F.fx = F.face.x; F.fy = F.face.y;
    G.ffV = flowSig(game, F); G.ffT = game.worldTime;
    P.ff.want(P.goals, G.ffV);
    F.ff = P.ff;
    adoptEngines(game, F);
    // (3a: the camp it raises and the side it attacks, once — its row stands at that camp, its numbers hit that side)
    if (F.army) { try { game.realms?.report?.(F.id, { kind: 'siege', camp: [r2(P.camp.x), r2(P.camp.y)], sd: sideIdx(P.side) }); } catch (e) { console.error(e); } }
  }
  const P = G.plan;
  if (P) moraleEvents(game, F);
  // keep the flow field fresh when the structures change (a gate broken, a breach), at most every 2 s
  if (P && game.worldTime - G.ffT > 2) { const sg = flowSig(game, F); if (sg !== G.ffV) { G.ffV = sg; G.ffT = game.worldTime; P.ff.want(P.goals, sg); } }
  const ents = [...F.live.values()].filter((m) => !m.dead);
  switch (F.phase) {
    case 'march': {
      if (!P) break;
      // (a siege 3a hands over past its camp: the army has been camped there for hours — it is there, not marching)
      if (G.ph && G.ph !== 'camp') { F.anchor.x = P.camp.x; F.anchor.y = P.camp.y; setPhase(game, F, 'camp'); break; }
      const dx = P.camp.x - F.anchor.x, dy = P.camp.y - F.anchor.y, d = Math.hypot(dx, dy);
      if (d > 3) {
        // round the walls to its camp, never across the place: the next point on the arc at the camp's distance, 30° on
        const [wx, wy] = arcTo(P, F.anchor, G), ex = wx - F.anchor.x, ey = wy - F.anchor.y, ed = Math.hypot(ex, ey) || 1;
        const s = Math.min(ed, WAR.speed.march * dt), lag = laggers(F);
        if (lag < 0.4) { F.anchor.x += (ex / ed) * s; F.anchor.y += (ey / ed) * s; }
        formationAt(game, F, F.anchor.x, F.anchor.y, ex / ed, ey / ed, 0, true);
      } else { setPhase(game, F, 'camp'); shout(game, F, `O exército do Reino de ${F.name} acampa diante de ${P.s.name}`); }
      break;
    }
    case 'camp': {
      campLife(game, F, ents);
      raiseCamp(game, F, ents);
      if (G.campDone) setPhase(game, F, 'build');
      break;
    }
    case 'build': {
      campLife(game, F, ents);
      buildEngines(game, F, ents);
      const eng = G.jobs.filter((j) => j.role !== 'ws' && !j.failed);
      if (eng.some((j) => j.role === 'treb' && j.done)) setPhase(game, F, 'bombard', `Os trabucos do Reino de ${F.name} começam o bombardeio de ${P.s.name}`);
      else if (eng.every((j) => j.done) && (G.jobs.find((j) => j.role === 'ws')?.done || !eng.length)) setPhase(game, F, 'assault');
      break;
    }
    case 'bombard': {
      campLife(game, F, ents);
      buildEngines(game, F, ents);
      bombard(game, F, ents);
      // GO: ready — an opening on its side, or every ram and tower still standing built — and GO_BOMB s of bombardment
      //  (at once with an opening); at breachWait it goes anyway
      const op = openingOnSide(game, F);
      const push = G.jobs.filter((j) => (j.role === 'ram' || j.role === 'tower') && !j.failed && !(j.id && j.done && !isEngineObj(game.world.objById.get(j.id))));
      const ready = !!op || (push.length > 0 && push.every((j) => j.done));
      if ((ready && (op || F.t >= GO_BOMB)) || F.t > WAR.siege.breachWait) setPhase(game, F, 'assault', op ? CRIES.breach : CRIES.charge);
      break;
    }
    case 'assault': {
      buildEngines(game, F, ents);
      bombard(game, F, ents);
      assault(game, F, ents);
      capture(game, F, ents);
      break;
    }
    case 'held': {
      // the place is theirs: to the plaza (the new garrison), then gone into the houses / the keep when nobody sees
      for (const m of ents) {
        m.job = null;
        if (F.t > WAR.siege.holdT) { if (m.order?.k !== 'flee') m.order = { k: 'flee', x: P.plaza.x + ((m.soldier.i % 7) - 3), y: P.plaza.y + (((m.soldier.i / 7) | 0) % 3), fx: 0, fy: 1 }; }
        else m.order = P.ff.dist(m.x, m.y) < 50 || m.order?.ring ? ringOrder(game, P, m) : { k: 'flow', ff: P.ff, eng: 6, x: P.plaza.x, y: P.plaza.y };
      }
      if (F.t > WAR.siege.holdT + 40 || (F.t > WAR.siege.holdT && !ents.length)) finishForce(game, F);
      break;
    }
    case 'retreat': {
      const bx = (P ? P.camp.x : F.anchor.x) + (P ? P.A.x : -F.face.x) * 40, by = (P ? P.camp.y : F.anchor.y) + (P ? P.A.y : -F.face.y) * 40;
      for (const m of ents) { m.job = null; if (m.order?.k !== 'flee') m.order = { k: 'flee', x: bx + ((m.soldier.i % 9) - 4) * 2, y: by + (((m.soldier.i / 9) | 0) % 4) * 2, fx: -(P ? P.A.x : 0), fy: -(P ? P.A.y : 0) }; }
      releaseEngines(game, F);
      if (F.t > RETREAT_T || !ents.length) finishForce(game, F);
      break;
    }
  }
  // the end of the siege: its verdict every VERDICT_EVERY s (game/command.js — the rules of 3a's siege hours, with the
  // numbers on the ground: too few left, too weak for the walls after 6 hours, too long), too long on the ground, 2 left
  if (P && (F.phase === 'march' || F.phase === 'camp' || F.phase === 'build' || F.phase === 'bombard' || F.phase === 'assault')) { // (planned: on its way to the camp too)
    G.vT += dt;
    let lift = F.T > WAR.siege.maxT || F.n <= 2;
    if (!lift && G.vT >= VERDICT_EVERY) { G.vT = 0; G.verdict = siegeVerdict(liveVerdict(game, F)); lift = G.verdict === 'lift'; }
    if (lift) {
      setPhase(game, F, 'retreat', CRIES.rout);
      shout(game, F, `${P.s.name} resistiu! O exército do Reino de ${F.name} recua`);
      repelled(game, F);
      // (3a at once — a verdict on the ground is final: the army goes home on the map now, its soldiers play the retreat)
      //  (rt: the retreat it plays here first — the map's clock waits that long at the camp)
      if (F.army && !F.settled) { F.settled = true; try { game.realms?.settle?.(F.id, { outcome: 'lifted', x: Math.round(F.x), y: Math.round(F.y), rt: RETREAT_T }); } catch (e) { console.error(e); } }
    }
  }
}
// the numbers of a siege on the ground for its verdict (game/command.js siegeVerdict): the besiegers (an army's: its row less
// the deaths not reported yet), the defence by 3a's numbers (garrison + watch — the guards felled come off it: gl), the walls
// now (a breach on any side, the gate down, a tower's ramp down), the hours (an army's siege: 3a's hours + the time here; a
// debug siege has no clock), the share left of what it set out with
function liveVerdict(game, F) {
  const G = F.sg, RR = game.realms, s = game.towns.realm.settlements[G.sid], wk = wallKind(s), SG = RW.siege;
  const def = RR?.defense?.(G.sid), lv = RR?.armies?.get('g' + G.sid)?.lv || 1;
  const ops = game.townDefense?.openings(G.sid) || [];
  const open = wk === 'none' || ops.some((o) => !o.gate), gate = !!G.gateDown || ops.some((o) => o.gate), towers = !!G.rampDown;
  const W = SG.wallK[wk] * (open && wk !== 'none' ? SG.breachK : gate ? SG.gateK : towers ? SG.towerK : 1);
  const row = F.army ? RR?.armies?.get(F.id) : null, hl = (game.env?.dayLength || 780) / 24;
  const n = row ? Math.max(0, row.n - Math.max(0, (F.dead | 0) - (F.repDead | 0))) : F.n;
  return { aPow: powerOf(n, F.lv), dPow: powerOf(def ? def.n : 0, lv), W, open, gate, towers, hrs: row ? (G.hrs0 || 0) + F.T / hl : 0, share: row ? n / Math.max(1, row.n0) : F.n / Math.max(1, F.n0), cmd: !!(row?.cmd && RW.cmd?.on !== false), mor: row ? row.mor : 70 }; // (cmd: the commander's morale counts — M5)
}
// the next point of a column's way round the walls to its camp: waypoints on the arc at the camp's distance from the place's
// middle, every 30° from the angle it set out at (G.arc: that angle and the way round — the shorter), each passed once
// the column is within 3 tiles of it; the camp itself for the last 30°. (Fixed points, not a point 30° ahead of the
// column: that one, chased, draws it in to cos 30° of the radius — under the walls' archers)
function arcTo(P, a, G) {
  const C = P.C, R = Math.hypot(P.camp.x - C.x, P.camp.y - C.y), aa = Math.atan2(a.y - C.y, a.x - C.x), ac = Math.atan2(P.camp.y - C.y, P.camp.x - C.x), st = Math.PI / 6;
  const A = G.arc || (G.arc = { a0: aa, sg: Math.sign(angDiff(ac, aa)) || 1 });
  const total = A.sg * angDiff(ac, A.a0), done = A.sg * angDiff(aa, A.a0) + 3 / Math.max(1, R);
  const next = (Math.floor(Math.max(0, done) / st) + 1) * st;
  if (total <= 0 || next >= total - 1e-3) return [P.camp.x, P.camp.y];
  const q = A.a0 + A.sg * next;
  return [C.x + Math.cos(q) * R, C.y + Math.sin(q) * R];
}
// the siege's heart (F.evMor, added to the force's morale — warfare.js morale): the gate down +15, a tower's ramp down +10, a
// new breach on its side +10, an engine lost −10 (the general's fall: the force's own −30); it fades slowly
function moraleEvents(game, F) {
  const G = F.sg, P = G.plan, [nx, ny] = P.side;
  const brs = (game.townDefense?.openings(G.sid) || []).filter((o) => !o.gate && o.fx * nx + o.fy * ny > 0.5).length;
  const E = G.ev || (G.ev = { gate: !!G.gateDown, ramp: !!G.rampDown, open: brs, lost: new Set() });
  let d = 0;
  if (G.gateDown && !E.gate) { E.gate = true; d += 15; }
  if (G.rampDown && !E.ramp) { E.ramp = true; d += 10; }
  if (brs > E.open) { d += 10 * (brs - E.open); E.open = brs; }
  for (const j of G.jobs) if (j.done && j.role !== 'ws' && j.id && !E.lost.has(j.id) && !isEngineObj(game.world.objById.get(j.id))) { E.lost.add(j.id); d -= 10; }
  F.evMor = Math.max(-40, Math.min(40, (F.evMor || 0) * 0.995 + d));
}
// what the way in depends on: the structures, the town's state (pieces destroyed), its gates open or shut
function flowSig(game, F) {
  const L = F.sg.plan?.L;
  let g = '';
  if (L) for (const k of L.gates) { const o = game.world.objById.get(`t${F.sg.sid}.${k}`); g += o ? (o.open ? 'o' : 'c') : 'x'; }
  return `${game.build.v}|${game.towns?.v || 0}|${g}`;
}
// how many are far behind their spots (the column waits for them)
function laggers(F) { let far = 0, c = 0; for (const m of F.live.values()) { if (m.dead || !m.order || m.order.k !== 'slot' || m.state === 'chase') continue; c++; if (Math.hypot(m.order.x - m.x, m.order.y - m.y) > 4) far++; } return c ? far / c : 0; }

// ---------- formations: lines at a spot (infantry in front, the archers behind, the general in the middle) ----------
// the soldiers with a job (engineers at work, crews, climbers) keep it
function formationAt(game, F, ax, ay, fx, fy, eng = 4, column = false, only = null) {
  F.anchor = { x: ax, y: ay }; F.face = { x: fx, y: fy };
  const rx = -fy, ry = fx, B = WAR.battle;
  const inf = [], arch = [], gen = [];
  for (const m of F.live.values()) {
    if (m.dead || m.job || (only && !only(m))) continue;
    const r = m.soldier.role;
    if (r === 'archer') arch.push(m); else if (r === 'general') gen.push(m); else if (r !== 'eng' || !F.sg?.plan || F.phase === 'march') inf.push(m); else inf.push(m);
  }
  const Wi = column ? 3 : Math.max(5, Math.min(14, Math.ceil(inf.length / 2))), Wa = column ? 3 : Math.max(4, Math.min(12, Math.ceil(arch.length / 2)));
  const rows = Math.ceil(inf.length / Wi);
  const put = (m, c, r, W, back, e) => {
    const x = ax + rx * (c - (W - 1) / 2) * B.lineW - fx * (back + r * B.rowD), y = ay + ry * (c - (W - 1) / 2) * B.lineW - fy * (back + r * B.rowD);
    const O = m.order && m.order.k === 'slot' ? m.order : (m.order = { k: 'slot' });
    O.x = x; O.y = y; O.fx = fx; O.fy = fy; O.eng = e; O.leash = 8; O.run = false;
  };
  inf.sort((a, b) => a.soldier.i - b.soldier.i).forEach((m, j) => put(m, j % Wi, Math.floor(j / Wi), Wi, 0, eng));
  const ab = rows * B.rowD + 2;
  arch.sort((a, b) => a.soldier.i - b.soldier.i).forEach((m, j) => put(m, j % Wa, Math.floor(j / Wa), Wa, ab, column ? 0 : Math.max(eng, 6)));
  gen.forEach((m) => put(m, 0, 0, 1, Math.max(1.5, ab - 1.2), 3));
}
// spots by a tent (offset from its centre, facing, idle action): its sides, before its door
const TENT_SPOTS = [[-1.9, 0.4, -1, 0.3, 'craft'], [1.9, 0.4, 1, 0.3, 'craft'], [-0.75, 2.5, 1, 0, 'talk'], [0.75, 2.5, -1, 0, 'talk'], [-1.9, -1.5, -1, 0, 'craft'], [1.9, -1.5, 1, 0, null]];
// a camp that looks like one: sentries at its edge facing the place, soldiers around the fires (a bite, a chat), others
// by the tents sharpening their weapons and talking, the general before the banners — each its own spot (cached;
// a free tile near it), never a line
function campLife(game, F, ents) {
  const G = F.sg, P = G.plan, c = P.camp, A = P.A, tx = -A.y, ty = A.x, cr = WAR.siege.campR;
  const S = G.life || (G.life = new Map());
  const spots = G.spots || campSpots(P), fires = spots.filter((q) => q[0] === 'campfire').map((q) => [q[1], q[2]]), tents = spots.filter((q) => q[0] === 'war_tent').map((q) => [q[1], q[2]]);
  const free = ents.filter((m) => !m.job).sort((a, b) => a.soldier.i - b.soldier.i);
  const inf = free.filter((m) => m.soldier.role === 'spear' || m.soldier.role === 'sword'), nS = Math.min(6, Math.max(2, Math.ceil(inf.length / 5)));
  let sentry = 0, fire = 0, rest = 0;
  for (const m of free) {
    let q = S.get(m.soldier.i);
    if (!q) {
      const r = m.soldier.role;
      let x, y, fx = -A.x, fy = -A.y, idle = null;
      if (r === 'general') { x = c.x - A.x * (cr + 0.2); y = c.y - A.y * (cr + 0.2); }
      else if ((r === 'spear' || r === 'sword') && sentry < nS) { const off = (sentry - (nS - 1) / 2) * 3.4; x = c.x - A.x * (cr + 3.5) + tx * off; y = c.y - A.y * (cr + 3.5) + ty * off; sentry++; }
      else if (fires.length && fire < fires.length * 5) {
        // (a ring round each fire: five each, 1.75 tiles out)
        const f = fires[fire % fires.length], k = Math.floor(fire / fires.length), a = k * (Math.PI * 0.4) + (fire % fires.length) * 0.6;
        x = f[0] + Math.cos(a) * 1.75; y = f[1] + Math.sin(a) * 1.75; fx = -Math.cos(a); fy = -Math.sin(a); idle = k % 3 === 0 ? 'eat' : k % 3 === 1 ? 'talk' : null; fire++;
      } else if (tents.length && rest < tents.length * TENT_SPOTS.length) {
        // (by the tents: at their sides sharpening, two before each door talking — a tent is 2 × 3, its door to the south)
        const tt = tents[rest % tents.length], [ox, oy, ofx, ofy, act] = TENT_SPOTS[Math.floor(rest / tents.length)];
        x = tt[0] + ox; y = tt[1] + oy; fx = ofx; fy = ofy; idle = act; rest++;
      } else {
        // (the rest: a loose arc behind the tents)
        const j = rest - tents.length * TENT_SPOTS.length, a = (j % 2 ? 1 : -1) * (0.25 + Math.floor(j / 2) * 0.32), ux = A.x * Math.cos(a) - A.y * Math.sin(a), uy = A.x * Math.sin(a) + A.y * Math.cos(a);
        x = c.x + ux * (cr + 2.6); y = c.y + uy * (cr + 2.6); fx = -ux; fy = -uy; idle = j % 3 === 0 ? 'talk' : 'craft'; rest++;
      }
      const p = solNear(game, x, y, 2) || [x, y];
      q = { k: 'slot', x: p[0], y: p[1], fx, fy, eng: 5, leash: 10, idle };
      S.set(m.soldier.i, q);
    }
    if (m.order !== q) m.order = q;
  }
}
function slotOf(F, u) {
  const P = F.sg.plan;
  if (!P) return [F.anchor.x - F.face.x * 6 + ((u.i % 7) - 3), F.anchor.y - F.face.y * 6];
  return [P.camp.x + P.A.x * 2 + ((u.i % 7) - 3) * 1.1, P.camp.y + P.A.y * 2 + (((u.i / 7) | 0) % 4) * 1.1];
}

// ---------- the camp ----------
function campSpots(P) {
  const out = [], { camp, A } = P, cr = WAR.siege.campR, tx = -A.y, ty = A.x;
  const rot = (th) => [A.x * Math.cos(th) - A.y * Math.sin(th), A.x * Math.sin(th) + A.y * Math.cos(th)];
  // tents in a crescent behind the middle (away from the walls), banners in front facing the place, fires between
  for (let k = 0; k < CAMP.tents; k++) { const [ux, uy] = rot(-1.15 + (k / Math.max(1, CAMP.tents - 1)) * 2.3); out.push(['war_tent', camp.x + ux * cr * 0.8, camp.y + uy * cr * 0.8]); }
  for (let k = 0; k < CAMP.banners; k++) out.push(['war_banner', camp.x - A.x * (cr - 1) + tx * (k - (CAMP.banners - 1) / 2) * 3.4, camp.y - A.y * (cr - 1) + ty * (k - (CAMP.banners - 1) / 2) * 3.4]);
  for (let k = 0; k < CAMP.fires; k++) out.push(['campfire', camp.x + tx * (k ? 2.6 : -2.6) - A.x * 1.4, camp.y + ty * (k ? 2.6 : -2.6) - A.y * 1.4]);
  return out;
}
// the engineers raise the camp: one walks to each spot, hammers a moment, and the piece stands
function raiseCamp(game, F, ents) {
  const G = F.sg, P = G.plan;
  if (!G.spots) {
    // (a siege taken up again: the camp of this kingdom still standing there is theirs)
    for (const o of game.build.structures) if (o.realm === F.k && !o.removed && /^(war_tent|war_banner|campfire)$/.test(o.type) && Math.hypot(o.x - P.camp.x, o.y - P.camp.y) < WAR.siege.campR + 6 && !G.camp.includes(o.id)) G.camp.push(o.id);
    G.spots = campSpots(P);
    if (G.camp.length >= 4) G.made = G.spots.length;
  }
  const spots = G.spots;
  const engs = ents.filter((m) => m.soldier.role === 'eng');
  if (G.made >= spots.length) { G.campDone = true; for (const m of engs) if (m.job?.camp) m.job = null; return; }
  if (G.ph && G.ph !== 'camp') {
    // (a siege 3a hands over in the middle: its camp has stood for hours)
    for (; G.made < spots.length; G.made++) { const [ty, x, y] = spots[G.made], [fw, fh] = dimsOf(ty, 0), q = spotFor(game, ty, x - fw / 2, y - fh / 2, 0, 3); if (q) addStructures(game, F, [[ty, q.tx, q.ty, q.rot, 1]], G.camp); }
    return;
  }
  const [type, x, y] = spots[G.made];
  const m = engs[G.made % Math.max(1, engs.length)] || null;
  if (m && !(m.job?.camp && m.job.at === G.made)) m.job = campJob(x, y, G.made);
  G.campT = (G.campT || 0) + WAR.tick;
  const there = !m || Math.hypot(m.x - x, m.y - y) < 2.8;
  if (!(there && G.campT >= 0.6) && G.campT < 7) return;
  G.campT = 0; G.made++;
  const [fw, fh] = dimsOf(type, 0), q = spotFor(game, type, x - fw / 2, y - fh / 2, 0, 3);
  if (q) addStructures(game, F, [[type, q.tx, q.ty, q.rot, 1]], G.camp);
}
const campJob = (x, y, at) => {
  const f = (game, F, m, dt) => {
    const d = Math.hypot(x - m.x, y - m.y);
    if (d > 1.6) { const s = stepTo(game, m, x, y, WAR.speed.run, dt, 1.4); if (s === 'stuck') unstick(game, m, x, y); return true; }
    m.moving = false; m.facing = facingFrom(x - m.x, y - m.y, m.facing);
    if (!m.action) m.action = { type: 'build', t: 0, dur: 0.8 };
    return true;
  };
  f.camp = true; f.at = at;
  return f;
};
// host: structures of the army (complete or blueprints) — op struct.add + war.mark (o.realm = k)
function addStructures(game, F, rows, keep) {
  const list = [], ids = [];
  for (const [type, tx, ty, rot, done, v] of rows) {
    const id = game.net.newId('s');
    list.push([id, type, tx, ty, v | 0, done ? 1 : 0, Math.round(game.worldTime), rot | 0, 1, 0, '', '']);
    ids.push(id);
  }
  if (!list.length) return [];
  const bz = baseFor(game, rows[0][0], rows.map((r) => [r[1], r[2], r[3]]));
  game.net.emit('struct.add', bz != null ? { list, bz: Math.round(bz * 100) } : { list });
  game.net.emit('war.mark', { ids, k: F.k });
  if (keep) keep.push(...ids);
  return ids;
}

// ---------- building the engines (engineers hammering at real blueprints) ----------
function adoptEngines(game, F) {
  const G = F.sg, P = G.plan;
  G.jobs = P.jobs.map((j) => ({ ...j }));
  // (engines of this kingdom already standing there — a siege taken up again: 3a hands the army back)
  for (const j of G.jobs) {
    for (const o of game.build.structures) {
      if (o.type !== j.type || o.realm !== F.k || o.removed || Math.hypot(o.tx - j.tx, o.ty - j.ty) > 30) continue;
      if (G.jobs.some((q) => q.id === o.id)) continue;
      j.id = o.id; j.done = !o.blueprint; j.p = o.blueprint ? o.progress || 0 : 1; j.tx = o.tx; j.ty = o.ty;
      break;
    }
  }
}
function buildEngines(game, F, ents) {
  const G = F.sg, P = G.plan, engs = ents.filter((m) => m.soldier.role === 'eng');
  const ws = G.jobs.find((j) => j.role === 'ws');
  const open = G.jobs.filter((j) => !j.done && !j.failed && (j.role === 'ws' || ws?.done));
  // the engineers not operating / pushing: the jobs in order, two on the first, one on each other
  const free = engs.filter((m) => !m.job || m.job.build);
  for (const m of free) if (m.job?.build && (m.job.build.done || m.job.build.failed)) m.job = null;
  let k = 0;
  for (const j of open) {
    const n = k === 0 ? 2 : 1;
    for (let c = 0; c < n; c++) { const m = free.find((q) => !q.job); if (m) m.job = buildJob(j); }
    k++;
  }
  // progress: per engineer hammering at it
  for (const j of open) {
    const work = ents.filter((m) => m.job?.build === j && m._atJob).length;
    if (!work) continue;
    if (!j.id) {
      // the blueprint goes down (the player's rule: the workshop finished nearby for an engine)
      const why = placeReason(game, j.type, j.tx, j.ty, null, j.rot);
      if (why) {
        // (something took the spot meanwhile: another one nearby — still within reach of the workshop)
        const ws2 = G.jobs.find((q) => q.role === 'ws'), wsO = ws2?.id ? game.world.objById.get(ws2.id) : null;
        const q = j.role === 'ws' || j.role === 'treb' ? spotFor(game, j.type, j.tx, j.ty, j.rot, 3, wsO ? [wsO.tx + wsO.fw / 2, wsO.ty + wsO.fh / 2] : null, G.jobs.filter((x) => x !== j && !x.failed).map((x) => ({ tx: x.tx, ty: x.ty, fw: dimsOf(x.type, x.rot)[0], fh: dimsOf(x.type, x.rot)[1] }))) : null;
        if (q && !placeReason(game, j.type, q.tx, q.ty, null, q.rot)) { j.tx = q.tx; j.ty = q.ty; continue; }
        j.fails = (j.fails || 0) + 1; if (j.fails > 10) { j.failed = true; if (j.role === 'ws') setPhase(game, F, 'retreat'); }
        continue;
      }
      const key = j.role === 'ws' ? 'ws' : j.role, H = G.have;
      const ready = !!H && (key === 'ws' ? Object.values(H).some((v) => v > 0) || (G.ph && G.ph !== 'camp') : H[key] > 0); // (3a built it already)
      j.id = addStructures(game, F, [[j.type, j.tx, j.ty, j.rot, ready ? 1 : 0, j.v]], null)[0];
      if (ready) { j.done = true; j.p = 1; if (key !== 'ws') H[key]--; }
      continue;
    }
    const o = game.world.objById.get(j.id);
    if (!o || o.removed) { j.failed = true; continue; }
    if (!o.blueprint) { j.done = true; continue; }
    const T = (BUILDINGS[j.type].time || 10) * WAR.siege.buildK;
    j.p = Math.min(1, j.p + (WAR.tick * Math.min(2, work)) / T * (work > 1 ? 0.75 : 1));
    if (j.p >= 1) { game.net.emit('struct.complete', { id: j.id, by: 'npc', xp: 0, toast: '' }); j.done = true; if (j.role !== 'ws') shout(game, F, `${BUILDINGS[j.type].name} do Reino de ${F.name} pronto`, o.tx, o.ty); }
    else if (Math.floor(j.p * 8) !== Math.floor((j.p - (WAR.tick * work) / T) * 8)) game.net.emit('struct.progress', { id: j.id, p: +j.p.toFixed(3), by: 'npc' });
  }
}
function buildJob(j) {
  const f = (game, F, m, dt) => {
    if (j.done || j.failed) { m.job = null; m._atJob = false; return false; }
    const [fw, fh] = dimsOf(j.type, j.rot), cx = j.tx + fw / 2, cy = j.ty + fh / 2;
    // beside its footprint, the side toward the camp
    const P = F.sg.plan, sx = cx + P.A.x * (fh / 2 + 0.9) + ((m.soldier.i % 3) - 1) * 0.9, sy = cy + P.A.y * (fh / 2 + 0.9);
    const d = Math.hypot(sx - m.x, sy - m.y);
    if (d > 0.9) { m._atJob = false; const s = stepTo(game, m, sx, sy, WAR.speed.run, dt, 0.5); if (s === 'stuck') unstick(game, m, sx, sy); return true; }
    m._atJob = true; m.moving = false;
    m.facing = facingFrom(cx - m.x, cy - m.y, m.facing);
    if (!m.action) { m.action = { type: 'build', t: 0, dur: 0.85 }; game.later(0.3, () => { if (!m.dead && m.action?.type === 'build') game.audio?.play('build_hit', { x: m.x, y: m.y, volume: 0.4 }); }); }
    return true;
  };
  f.build = j;
  return f;
}

// ---------- the bombardment: an engineer on each trebuchet ----------
function bombard(game, F, ents) {
  const G = F.sg;
  for (const j of G.jobs) {
    if (j.role !== 'treb' || !j.done) continue;
    const o = game.world.objById.get(j.id);
    if (!isEngineObj(o)) { j.lost = true; continue; }
    let crew = j.crew && F.live.get(j.crew);
    if (!crew || crew.dead) {
      crew = ents.find((m) => m.soldier.role === 'eng' && (!m.job || m.job.build)) || null;
      if (!crew) continue;
      j.crew = crew.soldier.i;
      crew.job = operateJob(j);
    }
  }
}
// the next piece to throw at: the target, then the pieces beside it (a breach two pieces wide), then the rest of the side
function nextTarget(game, F, j) {
  const o = game.world.objById.get(j.target);
  if (o && !o.removed) return [o.tx + 0.5, o.ty + 0.5];
  const P = F.sg.plan, [tx, ty] = j.tgt;
  let best = null, bd = 1e9;
  for (const id of P.onSide) {
    const q = game.world.objById.get(id);
    if (!q || q.removed || isGate(game, q)) continue;
    const d = Math.hypot(q.tx + 0.5 - tx, q.ty + 0.5 - ty);
    if (d < bd) { bd = d; best = q; }
  }
  if (!best) return null;
  j.target = best.id; j.tgt = [best.tx + 0.5, best.ty + 0.5];
  return j.tgt;
}
function operateJob(j) {
  const f = (game, F, m, dt) => {
    const o = game.world.objById.get(j.id);
    if (!isEngineObj(o) || F.phase === 'retreat') { if (o?.user === '~' + m.nid) game.net.emit('siege.set', { id: o.id, user: 0 }); m.job = null; return false; }
    const me = '~' + m.nid, [px, py] = pivotOf(o), S = ARTY[o.type];
    const tgt = nextTarget(game, F, j);
    const want = tgt ? Math.atan2(tgt[1] - py, tgt[0] - px) : aimOf(o), dist = tgt ? Math.hypot(tgt[0] - px, tgt[1] - py) : S.range[1];
    const seat = seatSpot(game, o, aimOf(o)) || [px, py];
    if (o.user !== me) {
      const d = Math.hypot(seat[0] - m.x, seat[1] - m.y);
      if (d > 0.6) { const s = stepTo(game, m, seat[0], seat[1], WAR.speed.run, dt, 0.4); if (s === 'stuck') unstick(game, m, seat[0], seat[1]); return true; }
      if (o.user && o.user[0] !== '~') { m.moving = false; return true; } // (a player on it: it waits)
      game.net.emit('siege.set', { id: o.id, user: me });
      return true;
    }
    // at the winch, facing where it points; the frame turns at its speed (siege.set aim), then the shot (fireShot)
    m.x += (seat[0] - m.x) * Math.min(1, dt * 6); m.y += (seat[1] - m.y) * Math.min(1, dt * 6);
    m.moving = false;
    const cur = aimOf(o), diff = angDiff(want, cur);
    m.facing = facingFrom(Math.cos(cur), Math.sin(cur), m.facing);
    if (!tgt) return true;
    j.aimT = (j.aimT || 0) - dt;
    if ((Math.abs(diff) > 0.01 || Math.abs((o.dist || 0) - dist) > 0.3) && j.aimT <= 0) {
      j.aimT = 0.25;
      const na = cur + Math.max(-S.turn * 0.25, Math.min(S.turn * 0.25, diff));
      game.net.emit('siege.set', { id: o.id, aim: +na.toFixed(4), dist: +Math.max(S.range[0], Math.min(S.range[1], dist)).toFixed(2) });
      return true;
    }
    if (Math.abs(diff) <= 0.012 && !(o._reload > 0)) {
      const r = fireShot(game, o, cur, dist, me);
      if (r === undefined) { F.sg.shots++; m.action = { type: 'build', t: 0, dur: 0.6 }; }
    }
    return true;
  };
  f.op = j;
  return f;
}

// ---------- the assault ----------
function openingOnSide(game, F) {
  const P = F.sg.plan, [nx, ny] = P.side;
  return (game.townDefense?.openings(F.sg.sid) || []).find((o) => o.fx * nx + o.fy * ny > 0.5) || null;
}
function assault(game, F, ents) {
  const G = F.sg, P = G.plan, used = new Set(), now = game.worldTime;
  // (the ram and the towers reach the wall together: each pushed engine's speed measured — an EMA of its steps, 0.6 tiles / s
  //  at first — its time to the wall; one whose time is 2 s shorter than the slowest's waits, for SYNC_MAX s at most)
  let etaMax = 0;
  const etaOf = (j, o) => (Math.abs(o.tx - j.end[0]) + Math.abs(o.ty - j.end[1])) / Math.max(0.1, j.vE ?? 0.6);
  for (const j of G.jobs) {
    if ((j.role !== 'ram' && j.role !== 'tower') || !j.done || j.over || j.back || j.docked || !j.end) continue;
    const o = game.world.objById.get(j.id);
    if (!isEngineObj(o)) continue;
    const key = o.tx + ',' + o.ty;
    if (j.posK !== key) { if (j.posK != null && j.movT != null && now - j.movT < 5 && now - j.movT > 0.05) j.vE = 0.7 * (j.vE ?? 0.6) + 0.3 * Math.min(3, 1 / (now - j.movT)); j.posK = key; j.movT = now; }
    j.eta = etaOf(j, o);
    etaMax = Math.max(etaMax, j.eta);
  }
  // the ram and the tower: their crews push (the host steps them: siege.js hostPush), the ram strikes, the tower docks
  for (const j of G.jobs) {
    if ((j.role !== 'ram' && j.role !== 'tower') || !j.done || j.over) continue;
    const o = game.world.objById.get(j.id);
    if (!isEngineObj(o)) { j.over = true; continue; }
    if (j.role === 'ram' && !j.back && (!game.world.objById.get(j.target) || game.world.objById.get(j.target).removed)) {
      // the gate is down: the crew hauls the ram back out of the gateway (it would block it), then lets go and runs in
      if (!G.gateDown) { G.gateDown = true; shout(game, F, CRIES.gate, o.tx, o.ty); }
      j.back = [o.tx + P.side[0] * 4, o.ty + P.side[1] * 4]; j.backT = 0;
    }
    if (j.back) {
      j.backT += WAR.tick;
      if ((o.tx === j.back[0] && o.ty === j.back[1]) || j.backT > 20) { game.net.emit('siege.set', { id: o.id, push: [] }); o._drive?.clear(); j.over = true; for (const i of j.crewI || []) { const m = F.live.get(i); if (m?.job?.push === j) { m.job = null; m._atSlot = false; } } continue; }
    }
    if (j.role === 'tower' && o.ramp) {
      if (!j.docked) { j.docked = true; if (!G.rampDown) { G.rampDown = true; shout(game, F, CRIES.tower, o.tx, o.ty); } game.net.emit('siege.set', { id: o.id, push: [] }); o._drive?.clear(); } // (each tower: its crew lets go)
      climbers(game, F, j, o, ents, used);
      continue;
    }
    // (the players pushing it — enlisted in this army, phase 3c — keep their slots; the soldiers take the others)
    const pl = (o.push || []).map((q) => (q && q[0] !== '~' ? q : 0)), nPl = pl.filter(Boolean).length;
    const want = Math.max(0, (j.role === 'ram' ? 4 : 3) - nPl), crew = (j.crewI || []).map((i) => F.live.get(i)).filter((m) => m && !m.dead).slice(0, want);
    const cand = ents.filter((m) => !crew.includes(m) && !used.has(m) && !m.job?.op && !m.job?.push && !m.job?.climb && !m._climbed && m.z < 0.5 && m.soldier.role !== 'general' && m.soldier.role !== 'archer')
      .sort((a, b) => (a.soldier.role === 'eng' ? 0 : 1) - (b.soldier.role === 'eng' ? 0 : 1) || Math.hypot(a.x - o.x, a.y - o.y) - Math.hypot(b.x - o.x, b.y - o.y));
    while (crew.length < want && cand.length) crew.push(cand.shift());
    j.crewI = crew.map((m) => m.soldier.i);
    const free = [0, 1, 2, 3].filter((k) => !pl[k]);
    crew.forEach((m, k) => { used.add(m); const slot = free[k] ?? k; if (m.job?.push !== j || m.job.slot !== slot) m.job = pushJob(j, slot); });
    const ids = pl.slice(0, 4);
    while (ids.length < 4) ids.push(0);
    crew.forEach((m, k) => { const slot = free[k] ?? k; if (m._atSlot) ids[slot] = '~' + m.nid; });
    const cur = (o.push || []).join('|'), nxt = ids.join('|');
    if (cur !== nxt && (ids.some(Boolean) || o.push)) game.net.emit('siege.set', { id: o.id, push: ids });
    const D = o._drive || (o._drive = new Map());
    for (const q of [...D.keys()]) if (q[0] === '~') D.delete(q); // (the players' own pushes stay: siege.drive)
    const hold = !j.back && !j.docked && j.eta != null && j.eta + 2 < etaMax && F.t < SYNC_MAX; // (it waits for the slowest)
    j.hold = hold;
    for (const q of ids) if (q && q[0] === '~') D.set(q, hold ? -1 : j.back ? (o.rot + 2) & 3 : o.rot & 3); // (everyone pushes toward its front — backing out: the other way)
    // the ram at the gate: blows
    if (j.role === 'ram' && !j.back) {
      const touch = frontTiles(o).some(([x, y]) => { const q = game.build.grid.main.get(game.world.idx(x, y)); return q && isGate(game, q); });
      if (touch && ids.filter(Boolean).length) { for (const q of [...D.keys()]) if (q[0] === '~') D.delete(q); ramBlow(game, o); }
    }
  }
  // everyone else: the archers to their line, the infantry through the openings (the flow field) or waiting at the
  // assembly point, the general rallying behind
  const [nx, ny] = P.side;
  const waiting = [], inWay = [];
  for (const m of ents) {
    if (used.has(m) || m.job) continue;
    const r = m.soldier.role;
    if (r === 'archer') { const sp = spread(P.archLine, P.side, m.soldier.i, 1.3); m.order = { k: 'slot', x: sp[0], y: sp[1], fx: -nx, fy: -ny, eng: WAR.archer.range * 1.2, rangeK: WAR.archer.wallBonus, leash: 6 }; continue; }
    if (r === 'general') { m.order = { k: 'slot', x: P.assembly.x + nx * 4, y: P.assembly.y + ny * 4, fx: -nx, fy: -ny, eng: 3 }; continue; }
    if ((m.order?.k === 'flow' || m.order?.ring) && P.ff.dist(m.x, m.y) < 50) { m.order = ringOrder(game, P, m); continue; } // (at the plaza: around it, not in a heap)
    if (m.order?.k === 'flow' && P.ff.dist(m.x, m.y) < 65535) continue; // (already on its way in)
    if (P.ff.dist(m.x, m.y) < 65535 && P.ff.d) { inWay.push(m); continue; }
    waiting.push(m);
  }
  // (outside the walls with a way in: by the nearest opening — the few nearest it go in, the others wait in a wedge of
  // ranks before it and move up as the front ones get in)
  const ops = game.townDefense?.openings(G.sid) || [], per = P.per, w = game.world, by = new Map();
  for (const m of inWay) {
    if (!ops.length || per.inside(m.x, m.y, w)) { m.order = { k: 'flow', ff: P.ff, eng: 8, x: P.plaza.x, y: P.plaza.y }; continue; }
    let best = null, bd = 1e9;
    for (const o of ops) { const d = Math.hypot(o.x - m.x, o.y - m.y); if (d < bd) { bd = d; best = o; } }
    if (!by.has(best)) by.set(best, []);
    by.get(best).push([bd, m]);
  }
  for (const [o, L] of by) {
    L.sort((a, b) => a[0] - b[0]);
    const go = 2 + Math.min(3, o.w | 0), spots = pressSpots(P, o, per, w);
    L.forEach(([, m], j) => {
      if (j < go) { m.order = { k: 'flow', ff: P.ff, eng: 8, x: P.plaza.x, y: P.plaza.y }; return; }
      const s = spots[j - go + 2]; // (the mouth itself left free for the ones going in)
      if (!s) { m.order = { k: 'flow', ff: P.ff, eng: 8, x: P.plaza.x, y: P.plaza.y }; return; }
      const [, x, y] = s;
      if (m.order?.wedge && Math.hypot(m.order.x - x, m.order.y - y) < 0.4) return;
      const fl = Math.hypot(o.x - x, o.y - y) || 1;
      m.order = { k: 'slot', x, y, fx: (o.x - x) / fl, fy: (o.y - y) / fl, eng: 5, leash: 6, wedge: true };
    });
  }
  // (the ones with no way in: in line at the assembly point, out of the archers' reach)
  waiting.sort((a, b) => a.soldier.i - b.soldier.i).forEach((m, j) => { const sp = spread(P.assembly, P.side, j, 1.15, 12); m.order = { k: 'slot', x: sp[0], y: sp[1], fx: -nx, fy: -ny, eng: 5, leash: 8 }; });
}
// the free tiles outside before an opening where the ones waiting stand: a wedge — rank after rank, each a little wider
// (ahead + 0.6 × aside) — on tiles with a way in that is not a long way round (a pen or a fenced field by the wall is no
// place to stand, and does not make a queue of the wedge)
function pressSpots(P, o, per, w) {
  const out = [], cx = Math.floor(o.x), cy = Math.floor(o.y), D0 = P.ff.dist(o.x + o.fx * 0.6, o.y + o.fy * 0.6);
  for (let dy = -9; dy <= 9; dy++) for (let dx = -9; dx <= 9; dx++) {
    const x = cx + dx + 0.5, y = cy + dy + 0.5, ax = (x - o.x) * o.fx + (y - o.y) * o.fy, side = Math.abs((x - o.x) * o.fy - (y - o.y) * o.fx);
    if (ax < 1.2 || per.inside(x, y, w)) continue; // (outside, before it)
    const d = P.ff.dist(x, y);
    if (!(d < 65535) || (D0 < 65535 && (d - D0) / 10 > Math.hypot(ax, side) * 1.6 + 2)) continue; // (no way in, or a long way round)
    out.push([ax + side * 0.6, x, y]);
  }
  out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return out;
}
// a soldier that reached the plaza holds a spot of a ring around it (facing out), not the middle in a heap
function ringOrder(game, P, m) {
  if (m.order?.ring) return m.order;
  // (rings round the plaza, 1.3 tiles apart, ~1.15 tiles between two in a ring: soldier i takes the i-th place)
  let r = Math.max(2.5, (P.L.plaza[2] || 4) * 0.85), j = m.soldier.i, k = 0, cap = Math.floor((2 * Math.PI * r) / 1.15);
  while (j >= cap && k < 8) { j -= cap; k++; r += 1.3; cap = Math.floor((2 * Math.PI * r) / 1.15); }
  const a = (j / cap) * Math.PI * 2 + k * 0.4, rr = r;
  const q = solNear(game, P.plaza.x + Math.cos(a) * rr, P.plaza.y + Math.sin(a) * rr, 2) || [P.plaza.x, P.plaza.y];
  return { k: 'slot', x: q[0], y: q[1], fx: Math.cos(a), fy: Math.sin(a), eng: 9, leash: 14, ring: true };
}
// spot j of a line at p along the wall of the side
function spread(p, side, j, w = 1.2, W = 14) {
  const [nx, ny] = side, tx = -ny, ty = nx, c = (j % W) - (W - 1) / 2, r = Math.floor(j / W);
  return [p.x + tx * c * w + nx * r * 1.3, p.y + ty * c * w + ny * r * 1.3];
}
function pushJob(j, k) {
  const f = (game, F, m, dt) => {
    const o = game.world.objById.get(j.id);
    if (!isEngineObj(o) || j.over) { m.job = null; m._atSlot = false; return false; }
    const [sx, sy] = toWorld(o, ...slotLocal(o, k));
    const d = Math.hypot(sx - m.x, sy - m.y);
    if (d > 0.5 && !m._atSlot) { const s = stepTo(game, m, sx, sy, WAR.speed.run, dt, 0.35); if (s === 'stuck') unstick(game, m, sx, sy); return true; }
    m._atSlot = true;
    // following the engine as it slides (like a player's pusher: siege.js push)
    m.x += (sx - m.x) * Math.min(1, dt * 8); m.y += (sy - m.y) * Math.min(1, dt * 8);
    m.moving = o._slT > 0.02;
    if (m.moving) m.moveT = (m.moveT || 0) + dt * 1.5;
    m.facing = facingFrom(Math.cos(frontAng(o)), Math.sin(frontAng(o)), m.facing);
    if (Math.hypot(sx - m.x, sy - m.y) > 2.5) m._atSlot = false;
    return true;
  };
  f.push = j; f.slot = k;
  return f;
}
// up the tower: to its ladder, up (0.55 s a story, like a player), onto the deck, across the ramp onto the wall walk;
// on the wall: fight the defenders there, then down an inner stair and on to the plaza
function climbers(game, F, j, o, ents, used) {
  const G = F.sg, want = 10;
  const crew = (j.climbI || []).map((i) => F.live.get(i)).filter((m) => m && !m.dead && !m._climbed);
  for (const m of ents) {
    if (crew.length >= want) break;
    if (crew.includes(m) || used.has(m) || m.job || m._climbed || m.soldier.role === 'general' || m.soldier.role === 'archer' || m.soldier.role === 'eng') continue;
    if (m.order?.k === 'flow' && G.plan.ff.dist(m.x, m.y) < 400) continue; // (already inside / at a breach)
    crew.push(m);
  }
  j.climbI = crew.map((m) => m.soldier.i);
  for (const m of crew) { used.add(m); if (!m.job?.climb) m.job = climbJob(j); }
}
function climbJob(j) {
  const f = (game, F, m, dt) => {
    const o = game.world.objById.get(j.id), P = F.sg.plan;
    const T = m._climb || (m._climb = { st: 'ladder', t: 0 });
    if ((!isEngineObj(o) || !o.ramp) && T.st !== 'wall' && T.st !== 'down') { if (m.z > 0.3 && T.st !== 'wall') { m.z = 0; m.lv = 0; } m.job = null; m._climb = null; return false; }
    const n = o ? towerN(o) : 1;
    if (T.st === 'ladder') {
      const [lx, ly] = toWorld(o, ...ladderLocal(o), false);
      const d = Math.hypot(lx - m.x, ly - m.y);
      if (d > 0.5) { const s = stepTo(game, m, lx, ly, WAR.speed.run, dt, 0.35); if (s === 'stuck') unstick(game, m, lx, ly); return true; }
      // one at a time on the ladder
      if (o._ladderBy && o._ladderBy !== m && !o._ladderBy.dead && o._ladderBy._climb?.st === 'up') { m.moving = false; return true; }
      o._ladderBy = m; T.st = 'up'; T.t = 0; m.x = lx; m.y = ly;
      return true;
    }
    if (T.st === 'up') {
      T.t += dt; m.moving = true; m.moveT = (m.moveT || 0) + dt * 2;
      m.facing = facingFrom(Math.cos(frontAng(o)), Math.sin(frontAng(o)), m.facing);
      m.z = Math.min(n, (T.t / (PUSH.siege_tower.climb * n)) * n); m.lv = 0;
      if (T.t >= PUSH.siege_tower.climb * n) {
        const [dx, dy] = toWorld(o, ...deckLocal(o), false);
        m.x = dx; m.y = dy; m.lv = n; m.z = n; T.st = 'cross'; o._ladderBy = null;
        F.sg.climbed++;
      }
      return true;
    }
    if (T.st === 'cross') {
      // across the ramp onto the wall walk (forward from the deck)
      const a = frontAng(o), gx = toWorld(o, 0, (o.fh || 2) / 2 + 1.4, false);
      const s = stepTo(game, m, gx[0], gx[1], WAR.speed.walk, dt, 0.35);
      m.facing = facingFrom(Math.cos(a), Math.sin(a), m.facing);
      if (s === 'here' || s === 'stuck') { T.st = 'wall'; T.t = 0; F.sg.onWall++; }
      return true;
    }
    if (T.st === 'wall') {
      // on the wall walk: the defenders up here first (the brain fights them: order 'wall'), then to a stair head and down
      T.t += dt;
      const lv = m.lv | 0;
      const foes = (F.foes || []).filter((e) => !e.dead && Math.abs((e.z || 0) - lv) < 0.6 && Math.hypot(e.x - m.x, e.y - m.y) < 14);
      f.eng = 14;
      if (foes.length && T.t < 60) { const e = foes.sort((a, b) => Math.hypot(a.x - m.x, a.y - m.y) - Math.hypot(b.x - m.x, b.y - m.y))[0]; m.order = { k: 'wall', eng: 14, x: e.x, y: e.y }; m.foe = e; m.state = 'chase'; return false; }
      f.eng = 0;
      // a stair head of this story near (the archers' spots: hooks.archers), else here
      if (!T.down) {
        let best = null, bd = 16;
        for (const [x, y, l] of P.L.hooks.archers || []) { if ((l | 0) !== lv) continue; const d = Math.hypot(x - m.x, y - m.y); if (d < bd && surfAt(game, lv, x, y)) { bd = d; best = [x, y]; } }
        T.down = best || [m.x, m.y];
      }
      const s = stepTo(game, m, T.down[0], T.down[1], WAR.speed.walk, dt, 0.5);
      if (s === 'here' || s === 'stuck' || T.t > 40) { T.st = 'down'; T.t = 0; }
      return true;
    }
    if (T.st === 'down') {
      f.eng = 0;
      // down the inner stair (a moment), at its foot inside the walls
      T.t += dt; m.moving = true;
      const [nx, ny] = P.side;
      if (!T.foot) T.foot = solNear(game, m.x - nx * 2.2, m.y - ny * 2.2, 3) || solNear(game, m.x - nx * 4, m.y - ny * 4, 4) || [m.x, m.y];
      const k = Math.min(1, T.t / 1.3);
      m.z = Math.max(0, (m.lv | 0) * (1 - k));
      if (k >= 1) { m.x = T.foot[0]; m.y = T.foot[1]; m.z = 0; m.lv = 0; m.job = null; m._climb = null; m._climbed = true; m.order = { k: 'flow', ff: P.ff, eng: 8, x: P.plaza.x, y: P.plaza.y }; }
      return true;
    }
    return false;
  };
  f.climb = j;
  return f;
}

// ---------- the capture ----------
function capture(game, F, ents) {
  const G = F.sg, P = G.plan, cR = WAR.siege.captureR, dR = WAR.siege.defR;
  const at = ents.filter((m) => m.z < 0.5 && Math.hypot(m.x - P.plaza.x, m.y - P.plaza.y) < cR).length;
  let def = 0;
  const rec = game.people?.live?.get(G.sid);
  if (rec) for (const m of rec.ents.values()) if (!m.dead && m.npc.guard && Math.hypot(m.x - P.plaza.x, m.y - P.plaza.y) < dR) def++;
  for (const e of F.foes || []) if (!e.npc && !e.dead && !(e.z > 0.5) && Math.hypot(e.x - P.plaza.x, e.y - P.plaza.y) < dR) def++; // (+ the defenders' soldiers / players: a skirmish's garrison)
  G.capAt = at; G.capDef = def;
  if (at >= 2 && !def) G.capT += WAR.tick; else G.capT = Math.max(0, G.capT - WAR.tick * (def ? 2 : 1));
  if (G.capT >= WAR.siege.captureT) {
    const from = ownerOf(game, G.sid);
    G.captured = true;
    game.realms?.capture?.(G.sid, F.k, F.army ? { army: F.id, n: F.n } : null); // (3a: the new garrison from the winners — phase 3c)
    game.events.emit('wartaken', { sid: G.sid, from, to: F.k });
    game.army?.onOutcome?.('taken', F); // (the winners' enlisted players there: the bonus — game/army.js)
    setPhase(game, F, 'held');
    shout(game, F, `${P.s.name} foi tomada pelo Reino de ${F.name}!`, P.plaza.x, P.plaza.y);
    releaseEngines(game, F);
  }
}

// ---------- the end ----------
function releaseEngines(game, F) {
  for (const j of F.sg?.jobs || []) {
    const o = j.id ? game.world.objById.get(j.id) : null;
    if (!o || o.removed) continue;
    if (o.user && o.user[0] === '~') game.net.emit('siege.set', { id: o.id, user: 0 });
    if (o.push && o.push.some((q) => q && q[0] === '~')) game.net.emit('siege.set', { id: o.id, push: [] });
    o._drive?.clear();
  }
}
// a battle about the siege (a relief at the camp, an army passing it — game/warfare.js morph): the siege is suspended, not
// ended — its camp and engines stand (the crews let go of them), its plan kept; won, the besiegers take it up again
// where it stood (siegeResume); lost, a real end strikes the camp (siegeEnd)
export function siegeSuspend(game, F) {
  const G = F.sg;
  if (!G || G.suspended) return;
  releaseEngines(game, F);
  G.suspended = true; G.phase0 = F.phase;
  for (const j of G.jobs || []) { j.crew = null; j.crewI = []; if (j.climbI) j.climbI = []; }
  G.life = null;
}
const RESUME = { march: 'march', camp: 'camp', build: 'build', bombard: 'bombard', assault: 'bombard' }; // (an assault starts again from the bombardment: the engines' crews pick them up)
export function siegeResume(game, F) {
  const G = F.sg;
  if (!G || !G.suspended) return;
  G.suspended = false;
  const P = G.plan, s = game.towns.realm.settlements[G.sid];
  const at = P ? [P.camp.x, P.camp.y] : G.at;
  F.anchor = { x: at[0], y: at[1] };
  const dx = (P ? P.C.x : s.x) - at[0], dy = (P ? P.C.y : s.y) - at[1], d = Math.hypot(dx, dy) || 1;
  F.face = P ? { x: -P.A.x, y: -P.A.y } : { x: dx / d, y: dy / d }; F.fx = F.face.x; F.fy = F.face.y;
  F.slotOf = (u) => slotOf(F, u);
  F.rear = () => [F.anchor.x - F.face.x * 8, F.anchor.y - F.face.y * 8];
  if (P) { F.ff = P.ff; G.ffT = -1e9; }
  F.phase = P ? RESUME[G.phase0] || 'bombard' : 'march'; F.t = 0;
}
// the camp is struck and the engines left behind are dismantled (a force that ends near the players)
export function siegeEnd(game, F) {
  const G = F.sg;
  if (!G) return;
  releaseEngines(game, F);
  for (const id of [...(G.camp || []), ...G.jobs.map((j) => j.id).filter(Boolean)]) if (game.world.objById.has(id)) game.net.emit('struct.remove', { id, quiet: 1, fx: 'decon' });
}
// the siege towers standing (built, not burnt) and where their ramps come down: the wall piece each one goes for (its
// stories = the wall's) — the defense keeps a few melee defenders up on the walk there to meet the soldiers coming across
// (owner: "os soldados corpo a corpo devem ficar um pouco na muralha também caso tenha torre de cerco"; defense.js, the
// skirmish's garrison): [{ id, x, y, fx, fy (outward), lv, docked (its ramp is down) }]
export function siegeTowers(game, F) {
  const G = F.sg, out = [];
  if (!G?.plan) return out;
  const per = game.townDefense?.perimeter?.(G.sid);
  if (!per) return out;
  for (const j of G.jobs || []) {
    if (j.role !== 'tower' || !j.done || !j.id || !j.target) continue;
    const o = game.world.objById.get(j.id);
    if (!isEngineObj(o) || o.blueprint) continue;
    let p = null;
    for (const q of per.pieces.values()) if (q.id === j.target) { p = q; break; }
    if (p) out.push({ id: j.id, x: p.cx, y: p.cy, fx: p.fx, fy: p.fy, lv: towerN(o), docked: !!o.ramp });
  }
  return out;
}
// the side the army attacks (game.townDefense: the main front — the defense takes the walls of that side): once planned, the
// side of the wall its engines go for (not where the army came from: the plan may take the side beside it — owner: "os
// arqueiros ficam em uma parte da muralha enquanto a invasão está acontecendo do outro lado") and where it hits (hit: the
// middle of the pieces its ram, towers and trebuchets go for and of the breaches on that side); before, where it comes from
export function siegeThreat(game, F) {
  const G = F.sg, P = G?.plan;
  if (P) {
    const [nx, ny] = P.side, sector = ((Math.round(Math.atan2(ny, nx) / (Math.PI / 4)) % 8) + 8) % 8;
    let sx = 0, sy = 0, c = 0;
    for (const j of G.jobs) {
      if (!j.target || j.failed || j.role === 'ws') continue;
      const p = P.per.pieces.get(+String(j.target).split('.')[1]);
      if (p) { sx += p.cx; sy += p.cy; c++; }
    }
    for (const o of game.townDefense?.openings(G.sid) || []) if (o.fx * nx + o.fy * ny > 0.5) { sx += o.x; sy += o.y; c++; }
    const hit = c ? { x: r2(sx / c), y: r2(sy / c) } : { x: r2(P.C.x + nx * P.wallD), y: r2(P.C.y + ny * P.wallD) };
    return { fx: nx, fy: ny, sector, n: F.n, army: F.id, hit };
  }
  const ax = G ? G.at[0] - game.towns.realm.settlements[G.sid].x : 0, ay = G ? G.at[1] - game.towns.realm.settlements[G.sid].y : 1;
  const a = Math.atan2(ay, ax), sector = ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8, sa = sector * (Math.PI / 4);
  return { fx: Math.cos(sa), fy: Math.sin(sa), sector, n: F.n, army: F.id };
}
// what the force has (3a's numbers): engines standing and finished
export function siegeReport(game, F) {
  const out = { treb: 0, cat: 0, ram: 0, tower: 0 };
  for (const j of F.sg?.jobs || []) { const o = j.id ? game.world.objById.get(j.id) : null; if (!o || o.removed || o.blueprint) continue; if (j.role === 'treb') out.treb++; else if (j.role === 'ram') out.ram++; else if (j.role === 'tower') out.tower++; }
  return out;
}
// tests / debug
export function siegeStatus(game, F) {
  const G = F.sg, P = G?.plan;
  if (!G) return null;
  return {
    planned: !!P, camp: P ? [r2(P.camp.x), r2(P.camp.y)] : null, side: P ? P.side : null, centre: P ? [r2(P.C.x), r2(P.C.y)] : null, assembly: P ? [r2(P.assembly.x), r2(P.assembly.y)] : null,
    plaza: P ? [r2(P.plaza.x), r2(P.plaza.y)] : null, campIds: (G.camp || []).slice(), shots: G.shots, gateDown: G.gateDown, rampDown: G.rampDown, climbed: G.climbed, onWall: G.onWall,
    capT: r2(G.capT), capAt: G.capAt || 0, capDef: G.capDef || 0, captured: !!G.captured, flowReady: !!P?.ff?.d,
    sd: G.sd, sideI: P ? sideIdx(P.side) : -1, verdict: G.verdict || null, nrT: r2(G.nrT || 0), evMor: r2(F.evMor || 0), handBack: !!F.handBack,
    jobs: (G.jobs || []).map((j) => ({ type: j.type, role: j.role, id: j.id, tx: j.tx, ty: j.ty, rot: j.rot, v: j.v, p: r2(j.p || 0), done: !!j.done, failed: !!j.failed, target: j.target || null, end: j.end || null, crew: j.crew ?? null, crewI: j.crewI || [], climbI: j.climbI || [], eta: j.eta != null ? r2(j.eta) : null, vE: j.vE != null ? r2(j.vE) : null, hold: !!j.hold, docked: !!j.docked })),
  };
}
export function siegeLoad() { /* (a saved siege is re-planned from its place and adopts the engines still standing: adoptEngines) */ }
void allPlayers; void inAnyView; void r2; void atWar; void DIR;
