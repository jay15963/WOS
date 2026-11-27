// The commanders' maths (docs/ref/ARMY-AI-PLAN.md B.4 / C.8 / C.12): pure functions, no game state — node can import it,
// the tests call it straight. All the gathering (who is near, the walls' state, the numbers) and every op stay in
// game/realms.js (3a) and game/siegeAI.js (3b); both layers decide a siege with the SAME rules here.
//
//   SIDES                 the four axis sides of a wall line (= siegeAI.js / siege.js DIR): index → outward normal [nx, ny]
//   siegeVerdict(s)       'lift' | 'storm' | 'bombard' — a siege's state now (3a every siege hour, 3b every 10 s live)
//   stormOk(s) / liftOk(s) the two halves of it (3a decides the assault before the hour's fighting, the lift after it)
//   sideScore(d)          how good a side of the walls is to besiege (3a chooseSide at the arrival)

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
