// Open ground for a field battle (docs/ref/ARMY-AI-PLAN.md C.11, docs/REINOS.md §14 "O campo de batalha"): how open a box
// of ground is, and where two lines may deploy near a point — the skirmish's field beside its start village
// (game/skirmish.js) and the kingdoms' battles near the players (game/realms.js startBattle, game/warfare.js pairBattle).
// Host only (the soldiers' ground: game/soldier.js solPass); a tile of a chunk not loaded here counts as half open.

import { solPass } from './soldier.js';

let UNL = 0; // (the share of the last box that was not loaded here)
export const lastUnloaded = () => UNL;
// how open a box of ground is (0..1): centre (cx, cy), its long axis u (halfL along it, halfW across), sampled every 2
// tiles — the soldiers' ground (no rock, cliffs, deep water, trees, buildings)
export function openness(game, cx, cy, ux, uy, halfL, halfW) {
  const w = game.world, tx = -uy, ty = ux;
  let ok = 0, n = 0, unl = 0;
  for (let a = -halfL; a <= halfL; a += 2) for (let b = -halfW; b <= halfW; b += 2) {
    const x = cx + ux * a + tx * b, y = cy + uy * a + ty * b, X = Math.floor(x), Y = Math.floor(y);
    n++;
    if (!w.inBounds(X, Y)) continue;
    const ci = w.chunkIndex ? w.chunkIndex(X, Y) : -1;
    if (ci >= 0 && w.isLoaded && !w.isLoaded(ci)) { ok += 0.5; unl++; continue; }
    if (solPass(game, X, Y)) ok++;
  }
  UNL = n ? unl / n : 0;
  return n ? ok / n : 0;
}
const hyp = (game, ax, ay, bx, by) => Math.hypot(game.world.dx ? game.world.dx(ax, bx) : ax - bx, ay - by);
const r2 = (v) => Math.round(v * 100) / 100;
export const DIRS8 = [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071], [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071]];
// the field of a skirmish's battle: open ground beside place s0 (its land kept out of the fight) D tiles out of its land,
// the lines' axis along it (a box halfL × halfW) — the best of the 8 directions
export function fieldSite(game, s0, { D = 64, halfL = 38, halfW = 12 } = {}) {
  const R = game.towns.realm;
  let best = null;
  for (const [dx, dy] of DIRS8) {
    const d = s0.r + D, cx = s0.x + dx * d, cy = s0.y + dy * d, ux = -dy, uy = dx;
    let sc = openness(game, cx, cy, ux, uy, halfL, halfW);
    const unl = UNL;
    for (const s of R.settlements) if (s !== s0 && hyp(game, s.x, s.y, cx, cy) < s.r + 50) sc -= 0.35; // (not into another place)
    if (!best || sc > best.sc) best = { cx: r2(cx), cy: r2(cy), ux: r2(ux), uy: r2(uy), sc, unl };
  }
  return best;
}
// how fit the ground is for two lines gap apart about C along u: the whole strip (the lines and their rears: gap/2 + 6 along,
// 12 across) and the lane between them where they advance and clash (gap/2 along, 4 across) — the worse of the two (a wood
// or a wall in the middle of an open field is no place for a battle either), less 0.35 with a place within its radius + 30
export function fieldScore(game, cx, cy, ux, uy, gap) {
  const full = openness(game, cx, cy, ux, uy, gap / 2 + 6, 12), unl = UNL, lane = openness(game, cx, cy, ux, uy, gap / 2, 4);
  UNL = Math.max(unl, UNL);
  let sc = Math.min(full, lane);
  for (const s of game.towns?.realm?.settlements || []) if (hyp(game, s.x, s.y, cx, cy) < (s.r || 20) + 30) { sc -= 0.35; break; }
  return sc;
}
// the field of a battle near the meeting point (mx, my) of two armies, the line between them u (from the first to the
// second): 9 candidates — the point itself, shifted ±10 and ±20 across the axis, the axis turned ±22.5° and ±45° —; the
// first that scores ≥ 0.75 wins, else the best. null when the ground there is not loaded here (more than a quarter of the
// point's strip): the caller keeps the midpoint. → { cx, cy, ux, uy, sc }
export function fieldAt(game, mx, my, ux, uy, gap) {
  const ul = Math.hypot(ux, uy) || 1;
  ux /= ul; uy /= ul;
  const tx = -uy, ty = ux, cand = [[mx, my, ux, uy]];
  for (const o of [10, -10, 20, -20]) cand.push([mx + tx * o, my + ty * o, ux, uy]);
  for (const deg of [22.5, -22.5, 45, -45]) { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); cand.push([mx, my, ux * c - uy * s, ux * s + uy * c]); }
  let best = null;
  for (let i = 0; i < cand.length; i++) {
    const [cx, cy, vx, vy] = cand[i], sc = fieldScore(game, cx, cy, vx, vy, gap);
    if (i === 0 && UNL > 0.25) return null;
    const q = { cx, cy, ux: vx, uy: vy, sc };
    if (sc >= 0.75) return q;
    if (!best || sc > best.sc) best = q;
  }
  return best;
}
// a battle about a siege (a relief at the camp, a march passing it — game/realms.js startBattle, game/warfare.js
// pairBattle): the besiegers fight at their camp (fx, fy) — their line forms off tiles before its middle along v (toward
// the other army: its rear clear of the tents), the battle's centre gap / 2 beyond, the other line gap beyond. How fit that
// is: the strip of both lines and their rears (gap / 2 + 6 along, 12 across: from just past the camp to behind the other
// line) and the lane between them (gap / 2, 4 across) — the worse — less 0.5 with the other line inside a place (its
// radius + 10), 0.35 with the centre on its walls (radius + 4) and 0.35 with the besiegers' line under them (radius + 12)
export function siegeFieldScore(game, fx, fy, vx, vy, gap, off) {
  const px = fx + vx * off, py = fy + vy * off, cx = px + vx * gap / 2, cy = py + vy * gap / 2, ox = px + vx * gap, oy = py + vy * gap;
  const full = openness(game, cx, cy, vx, vy, gap / 2 + 6, 12), unl = UNL, lane = openness(game, cx, cy, vx, vy, gap / 2, 4);
  UNL = Math.max(unl, UNL);
  let sc = Math.min(full, lane);
  for (const s of game.towns?.realm?.settlements || []) {
    const r = s.r || 20;
    if (hyp(game, s.x, s.y, ox, oy) < r + 10) sc -= 0.5;
    if (hyp(game, s.x, s.y, cx, cy) < r + 4) sc -= 0.35;
    if (hyp(game, s.x, s.y, px, py) < r + 12) sc -= 0.35;
  }
  return sc;
}
// the field of a battle about a siege: v turned about the camp — 0, ±22.5°, ±45°, ±67.5°, ±90° (a relief that came by a road
// on the far side of the place goes round it, never through it) —; the first that scores ≥ 0.75 wins, else the best. null
// when the ground there is not loaded here (the caller keeps v). → { cx, cy, vx, vy, sc } (cx, cy: the centre)
export function siegeField(game, fx, fy, vx, vy, gap, off) {
  const vl = Math.hypot(vx, vy) || 1;
  vx /= vl; vy /= vl;
  let best = null;
  for (const deg of [0, 22.5, -22.5, 45, -45, 67.5, -67.5, 90, -90]) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), ux = vx * c - vy * s, uy = vx * s + vy * c;
    const sc = siegeFieldScore(game, fx, fy, ux, uy, gap, off);
    if (deg === 0 && UNL > 0.25) return null;
    const q = { cx: fx + ux * (off + gap / 2), cy: fy + uy * (off + gap / 2), vx: ux, vy: uy, sc };
    if (sc >= 0.75) return q;
    if (!best || sc > best.sc) best = q;
  }
  return best;
}
