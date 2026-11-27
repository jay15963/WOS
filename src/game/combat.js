// Combat rules: hit rolls, damage pipeline (armor, shields, blocks, damage types), heals, DoTs,
// deaths, loot & XP, breakable props, and the player's auto attack (melee swing timer / bow auto-shot).
// Multiplayer: creatures are host objects. On a guest, a hit on a creature proxy is routed to the host
// (routeHit → intent mob.hit with the locally rolled amount); crates go through prop.hit; deaths are the
// op mob.die. The attacker's own rolls stay local (feel), the host applies armor / aggro / death / loot.

import { SPECIES, ITEMS } from './data.js';
import { weaponProfile, armorReduction } from './content/weapons.js';
import { mobXp } from './stats.js';
import { enterCombat, addBuff, removeBuff, killPlayer, knock } from './player.js';
import { aggro } from './ai.js';
import { lootRows, ri } from './mut/roll.js';
import { facingFrom } from './physics.js';
import { fireArrow } from './projectiles.js';
import { applyMobEffect } from './mut/combat.js';
import { corpseFromMob } from './mut/corpses.js';
import { slaughter } from './livestock.js'; // a domesticated animal dies from one knife hit (docs/LIVESTOCK.md)
import { heightK } from './levels.js';
import { boneHitK } from './undead.js'; // skeletons: blunt blows shatter them, arrows slip through

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// any creature / raider controlled by the sim
export const isMob = (e) => !!(e && e.isEntity && (e.isMob || e.kind === 'animal'));
// can the player target & hit it (mobs + breakable props like bandit crates)
export const attackable = (e) => !!e && ((isMob(e) && !e.dead) || (e.pvp && !e.dead) || (e.isProp && !e.broken)); // (e.pvp: a remote player of a kingdom at war with mine — ui/armyHud.js, docs/REINOS.md §15)
// melee contact distance (center to center); a.reachX = weapon reach of the attacker.
// levels: melee only on the same story (−1 = out of reach across levels, docs/LEVELS.md §6)
export const reach = (a, b) => (Math.abs((a.z || 0) - (b.z || 0)) < 0.5 ? a.r + (b.r || 0.3) + (a.reachX ?? 0.62) : -1);
// player attack distance with the current weapon (bow range or melee reach); ranged: height bonus over the target
export function attackRange(p, t) {
  const pr = p.wprof;
  return pr && pr.ranged ? pr.range * heightK(p, t) + (t.r || 0.3) : reach(p, t);
}

// is `t` roughly in front of `e` (4-dir facing, generous cone)
export function facingOk(e, t, min = -0.2) {
  const dx = t.x - e.x, dy = t.y - e.y, L = Math.hypot(dx, dy) || 1;
  const f = e.facing;
  const fx = f === 'e' ? 1 : f === 'w' ? -1 : 0, fy = f === 's' ? 1 : f === 'n' ? -1 : 0;
  return (dx * fx + dy * fy) / L > min;
}
export const facingVec = (f) => (f === 'e' ? [1, 0] : f === 'w' ? [-1, 0] : f === 'n' ? [0, -1] : [0, 1]);

export function faceTowards(e, t) { e.facing = facingFrom(t.x - e.x, t.y - e.y, e.facing); e._aimA = Math.atan2(t.y - e.y, t.x - e.x); } // (_aimA: the 8-view angle while the facing is locked, art/facing.js)

// Line of sight for shots: rock and walls/doors block, trees/water don't (projectiles still collide with trunks).
// levels: z0 / z1 = heights (stories) of both ends; the line runs half a story above them and a level-0 wall only
// blocks where the line is below its top (a rampart shooter sees over the walls around it; docs/LEVELS.md §6).
// g0 / g1: the ground of each end when it is a body in a tunnel (its floor: e._tn; null = the surface there)
export function hasLOS(world, x0, y0, x1, y1, z0 = 0, z1 = 0, g0 = null, g1 = null) {
  if (world.hasHeight && !terrainLOS(world, x0, y0, x1, y1, z0, z1, g0, g1)) return false; // terrain height: ridges / cliffs between
  let tx = Math.floor(x0), ty = Math.floor(y0);
  const ex = Math.floor(x1), ey = Math.floor(y1);
  const dx = x1 - x0, dy = y1 - y0;
  const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
  const ddx = dx !== 0 ? Math.abs(1 / dx) : 1e9, ddy = dy !== 0 ? Math.abs(1 / dy) : 1e9;
  let mx = dx !== 0 ? (dx > 0 ? tx + 1 - x0 : x0 - tx) * ddx : 1e9;
  let my = dy !== 0 ? (dy > 0 ? ty + 1 - y0 : y0 - ty) * ddy : 1e9;
  const up = z0 || z1;
  for (let n = 0; n < 64; n++) {
    if (tx === ex && ty === ey) return true;
    let f; // fraction of the line where it enters this tile
    if (mx < my) { f = mx; mx += ddx; tx += sx; } else { f = my; my += ddy; ty += sy; }
    if (tx === ex && ty === ey) return true;
    if (!world.inBounds(tx, ty)) return false;
    const i = world.idx(tx, ty);
    if (world.rock.get(i)) return false;
    if (world.solid.get(i) && (!up || 0.5 + z0 + (z1 - z0) * Math.min(1, f) < 1)) return false;
  }
  return true;
}

// terrain height (docs/TERRAIN-HEIGHT.md): the line between the eyes (≈ chest height) stays above the ground
// (tunnels, docs/TERRAIN-HEIGHT.md: a tunnel is a void ~1.3 stories tall over its floor inside the relief — a line through
// it passes, through its ceiling or walls it does not)
export function terrainLOS(world, x0, y0, x1, y1, z0 = 0, z1 = 0, g0 = null, g1 = null) {
  const a = (g0 != null ? g0 : world.heightAt(x0, y0)) + z0 + 0.75, b = (g1 != null ? g1 : world.heightAt(x1, y1)) + z1 + 0.6;
  const d = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(d / 0.4)), tun = world.tunnels?.size > 0;
  for (let k = 1; k < n; k++) {
    const t = k / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, h = a + (b - a) * t;
    if (world.heightAt(x, y) > h) {
      if (!tun) return false;
      const f = world.tunAt(Math.floor(x), Math.floor(y));
      if (!(f > -Infinity && h >= f - 0.05 && h <= f + 1.3)) return false;
    }
  }
  return true;
}

// ---------- rolls ----------
// roll player weapon damage against a target
export function rollPlayerHit(game, target, mult = 1, flat = 0, canMiss = true, critBonus = 0) {
  const p = game.player;
  const diff = Math.max(0, (target.level || 1) - p.level);
  if (canMiss && !target.isProp && Math.random() < 0.04 + diff * 0.02) return { miss: true };
  const base = p.wMin + Math.random() * (p.wMax - p.wMin);
  const crit = Math.random() < p.crit + critBonus;
  const amount = Math.max(1, Math.round((base * mult + flat) * p.dmgMul * (crit ? 1.8 : 1)));
  return { amount, crit };
}

export function applyPlayerHit(game, target, roll, opts = {}) {
  const p = game.player;
  if (roll.miss) { playerMiss(game, target); return 0; }
  return dealDamage(game, p, target, roll.amount, { crit: roll.crit, ...opts });
}

// the local player missed `target` ("Errou" + aggro); a proxy's miss is shown by the host's echo
export function playerMiss(game, target) {
  const p = game.player;
  if (target?.npc && npcBlock(game, target, p)) { npcImmune(game, target, p); return; } // (the settlements' people: no friendly fire — an enemy guard for an enlisted player: phase 3c)
  if (target?.remote && target.pid && !target.avatar) { game.events.emit('damage', { target, src: p, amount: 0, kind: 'miss' }); return; } // (another player: a miss is only seen here)
  { const why = soldierBlock(game, target, p); if (why) { soldierImmune(game, target, p, why); return; } } // (a kingdom's soldier the rule protects: game/soldier.js)
  if (target?.proxy) { routeHit(game, p, target, 0, { miss: true }); return; }
  game.events.emit('damage', { target, src: p, amount: 0, kind: 'miss' });
  if (isMob(target)) aggro(game, target, p);
}

// guest: a hit by the local player on a host creature -> intent mob.hit (rolled amount; no local damage
// event: the host's fx echo shows the number). Returns the rolled amount for local UX.
export function routeHit(game, src, dst, amount, opts = {}) {
  const p = game.player;
  if (src === p || src?.owner === p) enterCombat(p);
  const f = opts.from;
  game.net.request('mob.hit', {
    nid: dst.nid, amount: Math.round(amount), crit: opts.crit ? 1 : 0, miss: opts.miss ? 1 : 0, ability: opts.ability || undefined,
    dtype: opts.dtype || undefined, ranged: opts.ranged ? 1 : 0, from: f ? [+f.x.toFixed(2), +f.y.toFixed(2)] : undefined,
    knock: opts.knock, skin: canSkin(game) ? 1 : 0, eff: opts.eff, w: p.equip?.main || undefined,
  });
  return opts.miss ? 0 : Math.max(1, Math.round(amount));
}

// status effects of the local player's abilities on a creature: applied on the authority, routed on guests
export function mobEffect(game, e, eff) {
  if (!e || e.dead || e.isProp || (e.npc && npcBlock(game, e, game.player)) || soldierBlock(game, e, game.player) || e.remote) return; // (the settlements' people: no friendly fire; the soldiers the rule protects; players: damage only)
  if (e.proxy) { game.net.request('mob.hit', { nid: e.nid, amount: 0, noDmg: 1, eff, skin: canSkin(game) ? 1 : 0 }); return; }
  applyMobEffect(game, e, eff, game.player);
}

// frontal test for blocks: is `from` in front of `e`
function frontal(e, from) {
  if (!from) return true;
  return facingOk(e, from, 0.05);
}

// ---------- no friendly fire: the settlements' people (game/people.js) ----------
// Players never hurt a kingdom's citizens or guards (phase 3 — war — opens it for enemy kingdoms only): the hit does
// nothing and says so (a short toast, not every swing). Monsters and raiders do hurt them.
export const playerish = (game, s) => !!s && (s === game.player || !!s.avatar || !!(s.remote && s.pid) || !!(s.owner && (s.owner === game.player || s.owner.avatar)));
// a townsman a player may NOT hurt: everyone, except a GUARD of a place of a kingdom at war with the army the player is
// enlisted in (game/army.js npcWhy — docs/REINOS.md §15; civilians: never)
export const npcBlock = (game, dst, src) => (game.army?.npcWhy ? !!game.army.npcWhy(src?.owner || src, dst) : true);
// a player hits another player (docs/REINOS.md §15: members of kingdoms at war — the host checks it again): the hitter's
// roll goes to the host (intent pvp.hit), the victim's own client takes it (dodge, armour, block: player.hurt)
let pvpT = -9;
export function pvpHit(game, src, dst, amount, opts = {}) {
  const p = game.player, why = game.army?.pvpWhy ? game.army.pvpWhy(game.net.pid, dst.pid, dst.name) : 'Não';
  if (why) {
    game.events.emit('damage', { target: dst, src, amount: 0, kind: 'immune' });
    if (p.target === dst) p.autoAttack = false;
    if (game.time - pvpT > 4) { pvpT = game.time; game.events.emit('toast', { text: why, kind: 'warn' }); }
    return 0;
  }
  if (opts.dot) return 0;
  enterCombat(p);
  const f = opts.from, n = Math.max(1, Math.round(amount));
  game.net.request('pvp.hit', { pid: dst.pid, amount: n, crit: opts.crit ? 1 : 0, ranged: opts.ranged ? 1 : 0, ability: opts.ability || undefined, from: f ? [+f.x.toFixed(2), +f.y.toFixed(2)] : undefined });
  game.events.emit('damage', { target: dst, src, amount: n, crit: !!opts.crit, kind: 'hit', ability: opts.ability });
  game.juice.hit(dst.x, dst.y, opts.crit, null);
  game.audio?.play(opts.crit ? 'crit' : 'hit', { x: dst.x, y: dst.y });
  return n;
}
let immuneT = -9;
export function npcImmune(game, dst, src) {
  game.events.emit('damage', { target: dst, src, amount: 0, kind: 'immune' });
  if (src === game.player || src?.owner === game.player) {
    if (game.player.target === dst) game.player.autoAttack = false;
    if (game.time - immuneT > 4) {
      immuneT = game.time;
      const S = dst.npcS, K = S?.K;
      game.events.emit('toast', { text: S ? `${dst.npc?.first || 'Este morador'} é de ${S.name}: o povo do Reino de ${K.name} está sob a proteção do reino` : 'O povo do reino está sob a proteção do reino', kind: 'warn' });
    }
  }
  return 0;
}

// a kingdom's soldier (game/soldier.js, docs/REINOS.md §14 "Jogadores"): a player may fight it when its kingdom is at war
// with the player's, or while it attacks a place / another army (helping a side) — else the reason it is protected
export const soldierBlock = (game, dst, src) => (dst?.soldier && playerish(game, src) ? game.warfare?.mayHurt?.(src.owner || src, dst) || null : null);
let soldierT = -9;
export function soldierImmune(game, dst, src, why) {
  game.events.emit('damage', { target: dst, src, amount: 0, kind: 'immune' });
  if (src === game.player || src?.owner === game.player) {
    if (game.player.target === dst) game.player.autoAttack = false;
    if (game.time - soldierT > 4) { soldierT = game.time; game.events.emit('toast', { text: why, kind: 'warn' }); }
  }
  return 0;
}

// ---------- melee needs a clear line (owner: "os ataques corpo a corpo estão atravessando estruturas") ----------
// a blow (not an arrow, a bolt, a stone, a damage over time) from `a` (or the point it lands from) on `b` within arm's
// reach is stopped by a wall, a palisade, a closed gate / door, rock or a ridge between them — the same line test as the
// bows (hasLOS). Far sources (an engine's splash, a thrown rock) are not blows: left alone.
export function meleeWall(game, a, b) {
  if (!a || !b || a === b || typeof a.x !== 'number' || typeof b.x !== 'number') return false;
  const w = game.world, dx = w.dx ? w.dx(b.x, a.x) : b.x - a.x;
  if (Math.abs(dx) > 4 || Math.abs(b.y - a.y) > 4) return false;
  if (Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y)) return false;
  return !hasLOS(w, a.x, a.y, a.x + dx, b.y, a.z || 0, b.z || 0, a._tn, b._tn);
}
const wallBlocked = (game, src, dst) => { game.events.emit('damage', { target: dst, src, amount: 0, kind: 'wall' }); return 0; };

// ---------- the auto-aim's queue (owner): hostiles first, neutral / passive animals last, friends never ----------
// 0 = a hostile (a monster, a raider, a hostile beast, an enemy soldier / guard the rules let me hurt, a player at war, any
// creature fighting me) · 1 = a neutral / passive animal (only when no hostile is in reach) · −1 = never by itself (own-side
// or protected soldiers, the settlements' people, tamed / farm animals, ridden horses, fish, players not at war). The same
// for the auto attack, the abilities' targets, Tab and the aim assist of the long shot — normal game and skirmish alike.
export function aimClass(game, e) {
  const p = game.player;
  if (!e || e.dead || e === p) return -1;
  if (e.pvp) return 0; // (a player at war with mine: ui/armyHud.js)
  if (e.isProp) return e.broken ? -1 : 1;
  if (!isMob(e) || e._riddenBy || e.rider || e.water || e.fmode & 2) return -1;
  const mine = e.state === 'chase' && (e.threat === p || (e.threat?.pid != null && e.threat.pid === game.net?.pid));
  if (e.npc) return npcBlock(game, e, p) ? -1 : 0; // (an enemy guard: only for an enlisted player / a skirmish's side)
  if (e.soldier) {
    if (soldierBlock(game, e, p)) return -1;
    const k = game.army?.kOf?.(p) ?? -1;
    return mine || (k >= 0 && k !== e.soldier.k && !!game.realms?.atWar?.(k, e.soldier.k)) ? 0 : -1; // (a traveller's aim never picks a soldier by itself: §14)
  }
  if (e.tame || e.faction === 'friend' || SPECIES[e.species]?.noAuto) return mine ? 0 : -1;
  const tmp = e.temper || SPECIES[e.species]?.temper;
  if (mine || tmp === 'hostile' || e.faction === 'walker' || e.faction === 'bandit') return 0;
  if (tmp === 'friendly') return -1;
  return 1;
}

// ---------- damage pipeline ----------
// opts: { crit, ability, dtype:'phys'|'bleed'|'poison'|'fire', dot, noDodge, noKnock, knock, from:{x,y}, ranged, pure }
export function dealDamage(game, src, dst, amount, opts = {}) {
  if (!dst) return 0;
  if (!opts.ranged && !opts.dot && !opts.pure && src && src !== dst && !src.building && meleeWall(game, opts.from || src, dst)) return wallBlocked(game, src, dst); // (a blow through a wall: nothing)
  if (dst.npc && playerish(game, src) && npcBlock(game, dst, src)) return npcImmune(game, dst, src); // (no friendly fire: before a guest routes the hit — an enemy guard for an enlisted player: phase 3c)
  if (dst.remote && dst.pid && !dst.avatar) return playerish(game, src) ? pvpHit(game, src, dst, amount, opts) : 0; // (another player: only by the war's rule — docs/REINOS.md §15)
  if (dst.soldier) { const why = soldierBlock(game, dst, src); if (why) return soldierImmune(game, dst, src, why); } // (a soldier: only by the rule — game/soldier.js)
  if (dst.isProp) return damageProp(game, src, dst, amount, opts);
  if (dst.dead) return 0;
  if (dst.proxy) return opts.dot ? 0 : routeHit(game, src, dst, amount, opts);
  const p = game.player;
  if (dst === p && (game.creative || p.ghost)) { if (!opts.dot) game.events.emit('damage', { target: dst, src, amount: 0, kind: 'immune' }); return 0; } // creative.js
  const dtype = opts.dtype || 'phys';
  if (dst.state === 'evade') {
    game.events.emit('damage', { target: dst, src, amount: 0, kind: 'immune' });
    return 0;
  }
  if (dst.tame && !opts.dot && src && src !== dst && slaughter(game, src, dst)) return amount; // (livestock.js: the knife kills it at once)
  if (dst === p && !opts.noDodge && !opts.dot && Math.random() < p.dodge) {
    game.events.emit('damage', { target: dst, src, amount: 0, kind: 'dodge' });
    return 0;
  }
  let blocked = false;
  if (!opts.dot && !opts.pure && src !== dst) {
    const from = opts.from || src;
    // armor
    const armor = dst === p ? p.armorV || 0 : dst.armorV || 0;
    if (armor > 0) amount *= 1 - armorReduction(armor, src?.level || 1);
    // a skeleton's bones (undead.js): the hitter's main hand — the local player's, a guest's (mob.hit w), a creature's
    if (dst.bluntK && src) amount *= boneHitK(dst, src === p ? p.equip?.main : src.avatar || src.remote ? dst.lastHitW : src.weapon, opts);
    // shields: active block (frontal) or passive block chance
    const sh = dst === p ? p.shield : dst.shield;
    if (dst.blocking && frontal(dst, from)) {
      amount *= 1 - (sh?.blockReduce ?? 0.6);
      blocked = true;
    } else if (sh && sh.blockChance && frontal(dst, from) && Math.random() < sh.blockChance) {
      amount *= 1 - sh.passiveReduce;
      blocked = true;
    }
  }
  amount = Math.max(1, Math.round(amount));
  dst.hp -= amount;
  dst.flash = opts.dot ? Math.max(dst.flash || 0, 0.45) : 1;
  game.events.emit('damage', { target: dst, src, amount, crit: !!opts.crit, kind: 'hit', ability: opts.ability, dtype, blocked, dot: !!opts.dot });
  const hx = dst.x, hy = dst.y;
  if (src !== dst && !opts.dot) {
    if (blocked) {
      game.juice.chips(hx, hy, [0.95, 0.85, 0.6], 6, 0.6);
      game.audio?.play('block', { x: hx, y: hy });
    } else {
      game.juice.hit(hx, hy, opts.crit, dst === p ? [1, 0.45, 0.35] : dtype === 'fire' ? [1, 0.55, 0.15] : null);
      const dry = SPECIES[dst.species]?.bloodless; // (the dead do not bleed: bone chips / dust of linen and sand)
      if (dtype === 'phys') { if (dry) game.juice.chips(hx, hy, dry, opts.crit ? 9 : 6, 0.5 * (dst.scale || 1)); else game.juice.blood(hx, hy, opts.crit ? 7 : 4); }
      game.audio?.play(opts.crit ? 'crit' : 'hit', { x: hx, y: hy });
    }
  } else if (opts.dot) dotPuff(game, dst, dtype);
  if (!opts.noKnock && !opts.dot && src !== dst && !blocked) {
    const from = opts.from || src;
    knock(game, dst, from.x, from.y, opts.knock ?? (opts.crit ? 0.22 : 0.1));
  }

  if (dst === p) {
    if (src !== p) enterCombat(p);
    if (src !== p && !opts.dot && removeBuff(p, 'heal')) game.events.emit('error', { text: 'Cura com ervas interrompida' });
    if (src !== p && !opts.dot) game.juice.shake(amount >= p.maxHp * 0.12 ? 0.35 + Math.min(0.4, amount / p.maxHp) : 0.15);
    if (p.work && src !== p && !opts.dot && p.work.it?.kind !== 'cook') { p.work = null; p.action = null; }
    if (p.hp <= 0) killPlayer(game);
  } else {
    if (src === p) {
      enterCombat(p);
      if (opts.crit) game.juice.shake(0.22);
    }
    dst.lastCombatT = game.worldTime;
    if (dst.hp <= 0) killMob(game, dst, src);
    else if (src && src !== dst) { dst._hitBy = src; dst._hitT = game.worldTime; aggro(game, dst, src); } // (_hitBy: walkers.js pickGoal — whoever attacks it)
  }
  return amount;
}

const DOT_COL = { bleed: [0.75, 0.08, 0.1], poison: [0.45, 0.9, 0.25], fire: [1, 0.55, 0.15] };
function dotPuff(game, e, dtype) {
  const c = DOT_COL[dtype];
  if (!c) return;
  if (dtype === 'bleed') game.juice.blood(e.x, e.y, 3);
  else game.juice.chips(e.x, e.y - 0.1, c, 4, 0.5 * (e.scale || 1));
}

export function healEntity(game, e, amount) {
  if (e.dead) return 0;
  const before = e.hp;
  e.hp = Math.min(e.maxHp, e.hp + amount);
  const got = Math.round(e.hp - before);
  if (got > 0) {
    game.events.emit('damage', { target: e, src: e, amount: got, kind: 'heal' });
    game.juice.heal(e);
  }
  return got;
}

// ---------- damage over time ----------
// id: 'bleed' | 'poison' | 'burn'. dmg per tick (already scaled). Refreshes an existing dot of the same id.
export function addDot(game, target, id, { dur = 6, tick = 1, dmg = 1, src = null } = {}) {
  if (!target || target.dead) return;
  if (target.npc && (!src || (playerish(game, src) && npcBlock(game, target, src)))) return; // (the settlements' people: no friendly fire)
  if (target.remote && !target.avatar) return; // (another player: direct damage only)
  if (target.soldier && (!src || soldierBlock(game, target, src))) return; // (a soldier the rule protects)
  if (target.proxy) { mobEffect(game, target, { dot: { id, dur, tick, dmg } }); return; }
  const dtype = id === 'burn' ? 'fire' : id;
  const p = game.player;
  if (target === p) {
    addBuff(p, id, dur, {
      tick, tickT: tick,
      onTick: (g, pl) => { if (pl.hp > 0) dealDamage(g, src || pl, pl, dmg, { dot: true, dtype, noKnock: true, noDodge: true }); },
    });
    return;
  }
  const D = target.dots || (target.dots = []);
  const ex = D.find((d) => d.id === id);
  if (ex) { ex.t = Math.max(ex.t, dur); ex.dmg = Math.max(ex.dmg, dmg); ex.src = src; return; }
  D.push({ id, t: dur, tick, tickT: tick, dmg, src, dtype });
}

export const hasDot = (e, id) => !!e?.dots?.some((d) => d.id === id);

function updateDots(game, dt) {
  for (const e of game.entities) {
    const D = e.dots;
    if (!D || !D.length || e.proxy) continue; // proxies: the host ticks their dots
    if (e.dead) { D.length = 0; continue; }
    for (let i = D.length - 1; i >= 0; i--) {
      const d = D[i];
      d.t -= dt; d.tickT -= dt;
      if (d.tickT <= 0) {
        d.tickT += d.tick;
        dealDamage(game, d.src || e, e, d.dmg, { dot: true, dtype: d.dtype, noKnock: true, ability: d.id });
        if (e.dead) { D.length = 0; break; }
      }
      if (d.t <= 0) D.splice(i, 1);
    }
  }
}

// ---------- breakable props (bandit crates) ----------
// o: camp crate { isProp:true, hp, maxHp, name, r } — shared state: intent prop.hit → op prop.set (mut/camps.js)
function damageProp(game, src, o, amount, opts) {
  if (o.broken) return 0;
  if (src === game.player || src?.owner === game.player) enterCombat(game.player, 1);
  if (o.dummy) { // training dummy (agent K, mut/kit.js): never breaks; everyone sees the hit
    game.net.request('dummy.hit', { id: o.id, amount: Math.round(amount), crit: opts.crit ? 1 : 0, dtype: opts.dtype || undefined, ranged: opts.ranged ? 1 : 0 });
    return Math.round(amount);
  }
  game.net.request('prop.hit', { id: o.id, amount: Math.round(amount) });
  return amount >= 18 ? 2 : 1;
}

// ---------- deaths & loot ----------
// can the player skin animals (needs a knife): economy helper first, then inventory / equipment scan
export function canSkin(game, p = game.player) {
  if (typeof game.hasTool === 'function') {
    try { return !!game.hasTool(p, 'skin'); } catch { /* fall through */ }
  }
  if (p.equip && Object.values(p.equip).some((id) => typeof id === 'string' && id.startsWith('knife_'))) return true;
  return !!p.inv?.slots?.some((s) => s && s.id.startsWith('knife_'));
}

export const lootable = (id) => !!ITEMS[id];

// authority: kill loot rows of a creature table; skin = the killer has a knife. -> { rows, skipped }
export function dropTable(game, m, rows, skin) {
  const net = game.net, out = [];
  let skipped = false;
  for (const [item, a, b, chance, flag] of rows) {
    if (!lootable(item) || net.roll() > chance) continue;
    if (flag === 'skin' && !skin) { skipped = true; continue; }
    lootRows(net, out, m.x, m.y, item, ri(net, a, b));
  }
  return { rows: out, skipped };
}

// the player that dealt the killing blow (local player, its arrow, or a remote avatar on the host)
function killerPlayer(game, killer) {
  const p = game.player;
  if (killer === p || (killer && killer.owner === p)) return { pid: game.net.pid, level: p.level, skin: canSkin(game) };
  if (killer && killer.avatar) return { pid: killer.pid, level: killer.level || 1, skin: !!killer.lastHitSkin };
  return null;
}

// authority only: a creature dies -> op mob.die + its body (corpse.add); xp / toasts go to the killer.
// Animals drop nothing (butchered from the body); a raider's loot rows stay inside its body.
export function killMob(game, m, killer) {
  m.hp = 0; m.dead = true; m.deadT = 0; m.action = null; m.moving = false; m.state = 'dead';
  m.cast = null; m.blocking = false; m.dots && (m.dots.length = 0);
  m.diedAt = game.worldTime;
  const sp = SPECIES[m.species] || SPECIES.wolf;
  const kp = killerPlayer(game, killer);
  const die = { nid: m.nid };
  let rows = null;
  if (kp) {
    die.by = kp.pid;
    die.xp = mobXp({ xp: m.xpMul ?? sp.xp }, m.level, kp.level) || undefined;
    game.army?.onKill?.(kp.pid, m); // (an enlisted player felled an enemy soldier / guard: service — game/army.js)
    game.skirmish?.onKill?.(kp.pid, m); // (a skirmish's tally: game/skirmish.js)
    if (m.onDeath) {
      const r = m.onDeath(game, m, killer); // (killer: game/warfare.js credits the player who felled a soldier)
      rows = r?.rows;
      if (r?.toast) die.toast = r.toast;
      if (r?.give) die.give = r.give; // (a fish caught by a shot goes straight to the shooter: livestock.js)
    }
  } else if (m.npc && killer?.soldier) game.warfare?.onKilled?.(m, killer); // (a town's guard felled by a soldier: the siege's gl — game/warfare.js)
  m.respawnAt = game.worldTime + (m.elite ? 300 : 100) + Math.random() * 80;
  game.net.emit('mob.die', die);
  if (!m.noCorpse) corpseFromMob(game, m, rows); // I · corpses (replaces the kill loot drop)
  else if (rows?.length) game.net.emit('loot.add', { list: rows }); // walkers shatter: no body, the drop lies on the ground
}

// ---------- player auto attack ----------
let noAmmoT = 0, losT = 0, retargetT = 0, mountT = -9;
export function hasAmmo(p, prof = p.wprof) { return !prof?.ammo || p.inv.count(prof.ammo) > 0; }
export function useAmmo(game, prof, n = 1) {
  const p = game.player;
  if (!prof?.ammo) return n;
  const have = Math.min(n, p.inv.count(prof.ammo));
  if (have > 0) { p.inv.remove(prof.ammo, have); game.events.emit('inventory', {}); }
  return have;
}
export function noAmmo(game) {
  if (game.time - noAmmoT > 1.2) { noAmmoT = game.time; game.events.emit('error', { text: 'Sem flechas' }); }
}

// shoot one player arrow at t (roll at release; a miss flies wide). opts.side: straight fan arrow
// (Multi-Shot side arrows) — no homing, hits whatever it meets with a fresh roll.
export function playerShot(game, t, mult = 1, flat = 0, opts = {}) {
  const p = game.player;
  const side = !!opts.side;
  const roll = side ? { amount: 0 } : rollPlayerHit(game, t, mult, flat, true, opts.critBonus || 0);
  const ang = opts.angle || 0;
  let tx = t.x, ty = t.y;
  if (t.moving && !t.isProp) { // lead a moving target a little
    const f = facingVec(t.facing), lead = Math.min(0.6, dist(p, t) / 18) * (SPECIES[t.species]?.speed || 4) * 0.6;
    tx += f[0] * lead; ty += f[1] * lead;
  }
  if (roll.miss) {
    const dx = tx - p.x, dy = ty - p.y, L = Math.hypot(dx, dy) || 1;
    const s = Math.random() < 0.5 ? 1 : -1;
    tx += (-dy / L) * s * (0.7 + Math.random() * 0.5); ty += (dx / L) * s * (0.7 + Math.random() * 0.5);
  }
  return fireArrow(game, {
    src: p, faction: 'player', x: p.x, y: p.y, tx, ty, angle: ang, target: roll.miss || side ? null : t,
    range: (p.wprof?.range || 9) * heightK(p, t) + 3, ability: opts.ability, kind: 'arrow', z1: side ? p.z || 0 : t.z || 0,
    onHit: (g, e, pr) => {
      if (!side && roll.miss && e === t) { playerMiss(g, e); return; }
      const r = !side && e === t ? roll : rollPlayerHit(g, e, mult, flat, false);
      applyPlayerHit(g, e, r, { ability: opts.ability, ranged: true, from: { x: pr.ox, y: pr.oy }, knock: 0.08 });
    },
    onMiss: side ? null : () => { if (!roll.miss && attackable(t)) playerMiss(game, t); },
  });
}

// ---------- smart targeting (owner: "the attack must go for the nearest enemy") ----------
// can the local player hit t from where it stands now (range, and a line of fire for a bow)?
export function canHitNow(game, p, t) {
  if (!attackable(t)) return false;
  if (dist(p, t) > attackRange(p, t)) return false;
  return hasLOS(game.world, p.x, p.y, t.x, t.y, p.z || 0, t.z || 0, p._tn, t._tn); // (a bow's line of fire; a blade's reach — no wall between)
}
// a creature worth leaving a training dummy for (owner: the dummy is the last choice of everything): anything but a
// calm passive animal (green) — those don't pull the player away from training
export function beatsDummy(game, e) {
  if (!e || e.dummy || !isMob(e)) return false;
  const tmp = e.temper || SPECIES[e.species]?.temper;
  return tmp !== 'passive' || (e.state === 'chase' && (e.threat === game.player || e.threat?.pid === game.net?.pid));
}
// the best enemy to attack within maxD: who is after me first, then hostiles, then the nearest; one I can hit right
// now (range + line of fire) beats one I can't; passive animals only when nothing else is around
export function bestFoe(game, maxD, prefer = null) {
  const p = game.player;
  let best = null, bs = 1e9;
  for (const e of game.entities) {
    if (!attackable(e) || !(isMob(e) || e.pvp)) continue;
    const c = aimClass(game, e);
    if (c < 0 && e !== prefer) continue; // (friends never; the marked one stays: fish, a farm animal the player chose)
    const d = dist(p, e);
    if (d > maxD) continue;
    let s = d + (c === 1 ? 1000 : 0); // (strict queue: any hostile in reach before any neutral / passive animal)
    if (e.state === 'chase' && (e.threat === p || e.threat?.pid === game.net?.pid)) s -= 6;
    else if (c === 0) s -= 1.5;
    if (!canHitNow(game, p, e)) s += 5;
    if (e === prefer) s -= 1;
    if (s < bs) { bs = s; best = e; }
  }
  return best;
}

// clear the local player's target shortly after it died / broke (any peer: 'kill' comes from mob.die / prop.set)
function onKill(game, target) {
  const p = game.player;
  if (p.target !== target) return;
  p.autoAttack = false;
  game.later(target.isProp ? 0.6 : 1.2, () => { if (p.target === target) { p.target = null; game.events.emit('target', { target: null }); } });
}

export function combatSystem() {
  let wired = false;
  return {
    sync: 'owner', // local auto-attack; creature dots tick on the authority only (proxies are skipped)
    update(game, dt) {
      if (!wired) { wired = true; game.events.on('kill', (d) => onKill(game, d.target)); }
      const p = game.player;
      updateDots(game, dt);
      p.swingT = Math.max(0, p.swingT - dt);
      if (p.dead) return;
      const t = p.target;
      if (t && !attackable(t) && p.autoAttack) p.autoAttack = false;
      if (!p.autoAttack || !attackable(t) || p.charge || p.spin || p.cast || p.leap || p.stunT > 0) return;
      const prof = p.wprof || weaponProfile(p.equip?.main || null);
      if (p.mount && prof.type !== 'spear') { p.autoAttack = false; if (game.time - mountT > 1.5) { mountT = game.time; game.events.emit('error', { text: 'Montado: só a lança' }); } return; } // (docs/HORSE.md)
      // the target can't be hit from here (out of range / behind a wall) but another enemy can: switch to it
      // ...and a training dummy gives way to any creature in reach (the last choice of everything)
      retargetT -= dt;
      if (retargetT <= 0 && (t.dummy || !canHitNow(game, p, t))) {
        retargetT = 0.35;
        const o = bestFoe(game, prof.ranged ? attackRange(p, t) + 1 : 3.5, t.dummy ? null : t);
        if (o && o !== t && canHitNow(game, p, o) && (!t.dummy || beatsDummy(game, o))) { game.ctl?.setTarget?.(o); p.target = o; p.autoAttack = true; return; }
      }
      const d = dist(p, t);
      if (prof.ranged) {
        if (d > attackRange(p, t)) return;
        if (!hasLOS(game.world, p.x, p.y, t.x, t.y, p.z || 0, t.z || 0, p._tn, t._tn)) {
          if (game.time - losT > 2.5) { losT = game.time; game.events.emit('error', { text: 'Sem linha de tiro: saia de trás da parede / rocha' }); }
          return;
        }
        enterCombat(p, 2);
        if (!game.ctl?.manual) faceTowards(p, t);
        if (p.swingT > 0) return;
        if (!hasAmmo(p, prof)) { noAmmo(game); p.autoAttack = false; return; }
        if (p.work) p.work = null;
        p.weapon = p.equip?.main ?? p.weapon;
        p.action = { type: 'shoot', t: 0, dur: 0.6 };
        p.swingT = p.swing;
        game.events.emit('rangeflash'); // (fx/rangeflash.js: a soft glimpse of how far the bow reaches)
        // shooting while walking: the player stops for the draw (no kiting), then walks on
        faceTowards(p, t); p._faceLockT = p._atkRootT = 0.45;
        game.later(0.36, () => {
          if (p.dead || !attackable(t) || p.target !== t) return;
          if (!useAmmo(game, prof, 1)) { noAmmo(game); return; }
          faceTowards(p, t);
          playerShot(game, t, 1, 0);
          game.audio?.play('bow', { x: p.x, y: p.y });
        });
        return;
      }
      if (d > reach(p, t)) return;
      enterCombat(p, 2);
      if (!game.ctl?.manual) faceTowards(p, t);
      if (p.swingT > 0) return;
      // attacking while walking is allowed, but the player stops for the swing (no kiting), then walks on
      const swingDur = Math.min(0.42, 0.18 + prof.swing * 0.12);
      faceTowards(p, t); p._faceLockT = p._atkRootT = swingDur;
      if (p.work) { p.work = null; }
      p.weapon = p.equip?.main ?? null;
      p.action = { type: prof.act, t: 0, dur: swingDur };
      p.swingT = p.swing;
      game.audio?.play('swing', { x: p.x, y: p.y, volume: prof.type === 'unarmed' ? 0.5 : 1 });
      game.later(0.14, () => {
        if (p.dead || !attackable(t) || dist(p, t) > reach(p, t) + 0.5) return;
        const r = rollPlayerHit(game, t);
        applyPlayerHit(game, t, r);
        if (!r.miss && prof.stun && isMob(t) && !t.dead && Math.random() < prof.stun) stun(game, t, 1.0, p);
      });
    },
  };
}

// stun a mob (interrupts casts); elites resist half. Proxies: routed to the host.
export function stun(game, m, dur, src = game.player) {
  if (!m || m.dead || m.isProp) return;
  if (m.npc && playerish(game, src) && npcBlock(game, m, src)) return; // (the settlements' people: no friendly fire)
  if (m.remote && !m.avatar) return; // (another player)
  if (soldierBlock(game, m, src)) return; // (a soldier the rule protects)
  if (m.proxy) { mobEffect(game, m, { stun: dur }); return; }
  const d = m.elite ? dur * 0.5 : dur;
  m.stunT = Math.max(m.stunT || 0, d);
  if (m.cast) { m.cast = null; game.events.emit('damage', { target: m, src, amount: 0, kind: 'interrupt' }); }
  m.blocking = false;
  game.juice.stun(m);
  game.events.emit('damage', { target: m, src, amount: 0, kind: 'stun' });
}
