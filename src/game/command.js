// The commanders' maths (docs/ref/ARMY-AI-PLAN.md B.4 / C.8 / C.12): pure functions, no game state — node can import it,
// the tests call it straight. All the gathering (who is near, the walls' state, the numbers) and every op stay in
// game/realms.js (3a) and game/siegeAI.js (3b); both layers decide a siege with the SAME rules here.
//
//   SIDES                 the four axis sides of a wall line (= siegeAI.js / siege.js DIR): index → outward normal [nx, ny]
//   siegeVerdict(s)       'lift' | 'storm' | 'bombard' — a siege's state now (3a every siege hour, 3b every 10 s live)
//   stormOk(s) / liftOk(s) the two halves of it (3a decides the assault before the hour's fighting, the lift after it)
//   sideScore(d)          how good a side of the walls is to besiege (3a chooseSide at the arrival)
//   M5 — the per-army brain (3a armyThink / arrive / battles; docs/ref/ARMY-AI-PLAN.md C.2):
//   isCmd(row)            the commander is on for this row (row.cmd 1 and WAR.cmd.on)
//   morF(mor) · P(row)    campaign morale's factor · an army's power (n, level; × morale for cmd rows)
//   survive(ρ)            what is left of a winner at odds ρ (the square law with the 45 % break; ρ ≤ 1: 0)
//   odds(c)               field odds ρ from both sides' power, support and terrain
//   sigma(P, Dp)          siege odds: power / the defence behind its walls
//   agr(seed, k)          a kingdom's boldness 0.85..1.15 (offence thresholds ÷, avoidance ×) — derived, never stored
//   placeValue(o)         what a place is worth to a kingdom · takeScore(value, road) a target's utility
//   M6 (below): threatWeight · reliefBand · holdPoint · closing

import { WAR } from './content/war.js';

export const SIDES = [[0, 1], [-1, 0], [0, -1], [1, 0]];

// s = { aPow (the besiegers' power), dPow (the defence's: garrison + watch, without the walls), W (the walls' factor now:
// wallK × the breach / gate / towers factor), open (a breach, or no walls), gate (the gate broken), towers (towers at the
// wall), hrs (siege hours; 0 = no clock: a debug siege), share (n / n0), mor, cmd (M5: the commander's morale counts) }
export function liftOk(s) {
  const G = WAR.siege.giveUp, hrs = +s.hrs || 0;
  if (Number.isFinite(s.share) && s.share < G.share) return 'share';
  if (hrs > 6 && s.aPow < G.ratio * s.dPow * s.W) return 'ratio';
  if (hrs > G.hours) return 'hours';
  if (s.cmd && Number.isFinite(s.mor) && s.mor < (WAR.cmd?.mor?.low ?? 25)) return 'morale';
  return '';
}
export const stormOk = (s) => !!(s.open || s.gate || s.towers) && s.aPow >= WAR.siege.assault.need * s.dPow * s.W;
export function siegeVerdict(s) {
  if (liftOk(s)) return 'lift';
  if (stormOk(s)) return 'storm';
  return 'bombard';
}

// d = { gone (pieces of the side destroyed), dmg (the mean damage 0..1 of its three most cracked pieces: the stretch a
// breach is being made in), gate (1: a gate on the side — the ram's way in), detour (tiles round the walls from where the
// road arrives, at radius r + 14), arrival (the side the road comes in on) }
export const sideScore = (d) => 3 * Math.min(3, d.gone | 0) + 1.5 * (+d.dmg || 0) + (d.gate ? 1 : 0) - 0.004 * (+d.detour || 0) + (d.arrival ? 0.5 : 0);

// ---------- M5: the per-army brain ----------
const C = () => WAR.cmd || {};
export const h01 = (...v) => { let h = 2166136261; for (const x of v) { h ^= x | 0; h = Math.imul(h, 16777619); h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15; } return (h >>> 0) / 4294967296; };
export const isCmd = (a) => !!a && a.cmd === 1 && C().on !== false;
export const morF = (mor) => { const K = C().morK || [0.75, 0.5]; return K[0] + K[1] * Math.max(0, Math.min(100, Number.isFinite(mor) ? mor : 70)) / 100; };
const powerOf = (n, lv) => n * (1 + WAR.lvK * Math.max(0, (lv || 1) - 1));
export const P = (a) => (a ? powerOf(a.n, a.lv) * (isCmd(a) ? morF(a.mor) : 1) : 0);
export const survive = (rho) => (rho <= 1 ? 0 : Math.sqrt(Math.max(0, 1 - (C().surviveK ?? 0.8) / (rho * rho))));
// c = { PA, PB, supA, supB (the friends' power near), TA, TB (terrain: 1, holdK, campK) }
export function odds(c) {
  const k = C().supK ?? 0.5;
  const a = ((+c.PA || 0) + k * (+c.supA || 0)) * (c.TA || 1), b = ((+c.PB || 0) + k * (+c.supB || 0)) * (c.TB || 1);
  return b > 0 ? a / b : a > 0 ? Infinity : 1;
}
export const sigma = (p, dp) => (dp > 0 ? p / dp : Infinity);
export const agr = (seed, k) => 0.85 + 0.3 * h01(seed | 0, k | 0, 11);
// o = { kind 'village' | 'castle' | 'city', capital (it is k's capital), own (it was k's at the world's start) }
export const placeValue = (o) => ({ village: 1, castle: 2, city: 3 }[o.kind] || 1) + (o.capital ? 1 : 0) + (o.goal ? 3 : 0) + (o.own ? 1.5 : 0);
export const takeScore = (value, road) => value - road / 600;

// ---------- M6: threats, contact, defence, relief (docs/ref/ARMY-AI-PLAN.md C.6, C.8, C.9) ----------
//   threatWeight(eta)     how much an enemy army eta game hours away weighs on a place (≤ 6 h: 1, ≤ 12 h: 0.6, ≤ 24 h: 0.3)
//   reliefBand(r)         a besieger's answer to a relief at odds r = P × campK / (relief + sally): 'stand' | 'storm' | 'lift'
//   holdPoint(c, r, stop) where a block camps: from the place's centre c through the enemy's stop point, r + stopOut + blockOut out
//   closing(uA, uB, d)    two columns closing in (their headings uA, uB; d from A to B, any length)
export const threatWeight = (eta) => (!(eta >= 0) ? 0 : eta <= 6 ? 1 : eta <= 12 ? 0.6 : eta <= 24 ? 0.3 : 0);
export function reliefBand(r) {
  const L = C().lift || [0.9, 1.1];
  return r >= L[1] ? 'stand' : r < L[0] ? 'lift' : 'storm';
}
// c = [x, y] the place's centre, r its radius, stop = [x, y] the enemy's stop point (unwrapped near c)
export function holdPoint(c, r, stop) {
  let ux = stop[0] - c[0], uy = stop[1] - c[1];
  const l = Math.hypot(ux, uy);
  if (l < 0.5) { ux = 1; uy = 0; } else { ux /= l; uy /= l; }
  const d = (r || 20) + WAR.stopOut + (C().blockOut ?? 10);
  return [c[0] + ux * d, c[1] + uy * d];
}
export function closing(uA, uB, d) {
  const l = Math.hypot(d[0], d[1]) || 1;
  return ((uA[0] - uB[0]) * d[0] + (uA[1] - uB[1]) * d[1]) / l > 0.3;
}
