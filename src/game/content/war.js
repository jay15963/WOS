// The numbers of the kingdoms' wars (docs/REINOS.md §13 "Fase 3a — diplomacia e exércitos"): diplomacy, armies on the
// map, marches, field battles and sieges resolved by numbers far from the players, conquest. Pure data (node can import
// it); game/realms.js runs them on the host, game/mut/realms.js replicates the results.

export const WAR = {
  // ---------- diplomacy (the daily tick, host) ----------
  quietDays: 1,          // nowhere a war on the world's first day (the start of a world is calm); the start kingdom has no
                         // grace of its own any more (owner, 2026-11-06: it can be at war from the second day like any other)
  tension: {
    init: [10, 60],      // a pair's tension when the world starts: 10..60 (a hash of the pair: some neighbours are old rivals)
    base: [0.6, 2.7],    // tension added a day, by pair (border friction) — (owner, 6/11/2026: "no mundo estou vendo apenas dois reinos
                         // entrando em guerra e já se passou uma semana, nem mesmo o reino do jogador entrou em guerra … a guerra é a parte
                         // divertida do jogo": more friction, a lower bar to declare, more wars at once, the player's kingdom pulled in)
    home: 3.2,           // + a day for the pairs of the player's kingdom (where the players started / the ones they belong to; never
                         // cooled by `busy`, and its war may go one past the world's cap — game/realms.js dayTick)
    rival: 1.4,          // + a day when one side is ≥ 1.4× stronger (the strong covet the weak)
    grudge: 0.9,         // + a day per past war between them (at most 3)
    lostLand: 2.5,       // + a day when one holds a place that was the other's (revanche)
    ally: -3,            // allies cool down
    truce: -2.5,         // a truce cools down
    busy: -1,            // either side already at war elsewhere
    noise: 3,            // ± a day / 2
    keep: 0.97,          // the rest decays a little each day
  },
  declareAt: 44,         // tension above which a war may be declared
  homeDeclare: 10,       // the players' kingdom: 10 lower (34), its chance a day doubled
  declareP: 0.035,       // chance a day per point above it (at most 0.6)
  maxWarsK: 4,           // the world holds at most ⌈kingdoms / 4⌉ wars at once (16 kingdoms → 4)
  maxWarsPer: 2,         // per kingdom (a defensive alliance may drag it into a second one)
  allyBelow: 14,         // tension below which two neighbours may ally
  allyP: 0.07,           // a day (more with a common enemy)
  maxAllies: 2,
  breakAbove: 42,        // allies fall out above this tension
  breakP: 0.12,
  weary: { day: 5, perSoldier: 1 / 14, placeLost: 18, placeWon: -8 }, // war weariness (0..100) of each side
  peaceAt: 55,           // weariness above which peace may be signed
  peaceP: 0.03,          // chance a day per point above it (+0.15 after 10 days of war)
  truceDays: 5,          // no war between them for 5 days after a peace
  // ---------- armies ----------
  cap: { village: [8, 0.12], castle: [50, 1], city: [60, 0.35] }, // soldiers at most: base + pop × k (village ~14, castle ~80, city ~130)
  init: 0.8,             // share of the cap at the start of a world
  recruit: 0.12,         // share of the cap recruited a day (losses come back slowly)
  recruitWar: 1.5,       // × while the kingdom is at war
  keep: { village: 0.5, castle: 0.35, city: 0.4 }, // share of a garrison that stays home on a campaign
  march: 1.1,            // tiles / s (game time = real seconds: ~860 tiles a day; worldTime)
  marchEng: 0.85,        // with siege engines in the train
  maxRoute: 1700,        // tiles: the farthest a campaign goes by road
  overland: 2800,        // tiles: kingdoms of one land mass with no road between them march across country this far
  overlandK: 1.35,       // (a cross-country march counts as this much longer when choosing)
  rivalRange: 2800,      // tiles between capitals: kingdoms of one land mass this near have relations even without a border
  rivalBase: 0.5,        // (their border friction is this much of a neighbour's)
  muster: 1100,          // tiles: places this near the target send contingents
  contingents: 4,        // at most this many armies per campaign
  force: 1.5,            // a campaign starts only with ≥ 1.5 × the defence's strength
  reliefK: 0.7,          // a relief force goes with ≥ 0.7 × the besiegers
  planEvery: 2,          // game hours between campaign plans of a kingdom
  meet: 10,              // tiles: field armies of kingdoms at war this close fight
  meetSiege: 45,         // tiles: an army marching this near the siege camp of a kingdom at war with it joins the fight (owner: "o exército que estava passando ao invés de entrar no cerco defendendo a vila apenas passou reto")
  stopOut: 14,           // tiles outside the town land where a besieging army camps (on its road)
  live: 120,             // tiles: a player this near → 3b plays the army (game.warfare.materialize)
  liveOut: 150,          // tiles: nobody this near → back to numbers (dematerialize)
  maxSkip: 3,            // days: a longer time jump is simulated only for its last 3 days
  step: 4,               // s: the simulation step (marches, meetings)
  // power of a soldier: 1 + 0.05 × (level − 1)  (§7b: realmNpcLevel — level 18 ≈ 1.85 × level 1)
  musterWait: 12,        // game hours at most an army waits at its muster place for the other contingents
  joinRange: 420,        // tiles by road: places this near the muster send their contingents there
  minArmy: 12,           // soldiers: no campaign with fewer
  lvK: 0.05,
  // ---------- field battles (rounds every 8 s of game time) ----------
  battle: { round: 8, kill: 0.06, morale: 0.45, wipe: 3, newsMin: 16 }, // (newsMin: a smaller skirmish makes no news)
  // ---------- sieges (an hour = dayLength / 24) ----------
  siege: {
    campHours: 2,        // setting up the camp
    buildPer: 1 / 30,    // engine points an hour per soldier
    cost: { ram: 6, tower: 12, treb: 10, cat: 5 },
    want: { stone: { ram: 1, tower: 2, treb: 2 }, city: { ram: 1, tower: 2, treb: 3 }, palisade: { ram: 1, cat: 1 }, none: {} },
    treb: { hit: 0.55, dmg: 0.5 },   // a trebuchet: chance an hour to hit the wall, damage to one piece (stone 1500 hp: ~650 a stone)
    cat: { hit: 0.6, dmg: 0.5 },     // a catapult on a palisade
    ram: { stone: 0.5, wood: 1 },    // a ram's damage an hour on a stone / wooden gate (1 = broken)
    ramLoss: 2,          // soldiers lost an hour at the ram
    wallK: { city: 2.6, castle: 2.2, palisade: 1.4, none: 1 }, // the defence's strength behind its walls
    breachK: 0.6, gateK: 0.75, towerK: 0.8, // × when breached / the gate broken / towers at the wall
    shoot: 0.035,        // attackers lost an hour: defenders × this × wall
    bomb: 0.01,          // defenders lost an hour: attackers × this (engines and arrows)
    assault: { need: 1.3, att: 0.32, def: 0.24 },
    starveAfter: 48, starve: 0.03, // hours; defenders lost an hour after that
    giveUp: { share: 0.4, ratio: 0.9, hours: 96 },
    hold: 0.5,           // share of the winners that stays as the new garrison
    repairHold: 2,       // days after a siege before the walls are mended by numbers / rebuilt
  },
  news: 60,              // news kept (the mural's lists)
  // ---------- the commanders (docs/ref/ARMY-AI-PLAN.md C.1) ----------
  cmd: {
    on: true,            // the kill switch: false → today's behaviour for every army (M4: the siege side chosen at the arrival
                         // — sd −1; M5: rows with cmd 1 behave as cmd 0 — no thinks, no morale, the old capture / muster)
    // a live column a player attacks stops to fight (phase 'halt', v 0 — on the map too): when ≥ share of its living
    // soldiers have a player foe; it marches on after `quiet` s with no player hit, or after `max` s at most; then no new
    // halt for `cd` s (s of game time)
    halt: { share: 0.25, quiet: 10, max: 40, cd: 60 },
    // M5 — the per-army brain (rows with cmd 1: game/realms.js armyThink; the maths in game/command.js)
    every: 1,            // game hours between thinks of a field army (each at its own minute: a hash of its id)
    thinkCap: 6,         // thinks per simulation step (the rest wait for the next one)
    morK: [0.75, 0.5],   // power × (0.75 + 0.5 · mor / 100) — cmd armies only
    mor: { start: 70, win: 12, lose: -20, take: 10, lift: -10, withdraw: -10, low: 25, cont: 40 }, // campaign morale 0..100
    surviveK: 0.8,       // s(ρ) = sqrt(max(0, 1 − 0.8 / ρ²)): what is left of a winner at odds ρ (ρ ≤ 1: nothing)
    supH: 2, supK: 0.5,  // support: friendly field armies within 2 game hours count half
    holdK: 1.15,         // terrain: an army within 60 tiles of its own walled place, or in a hold camp (M6: a block)
    campK: 1.1,          // a siege camp past campHours
    takeK: 1.5,          // what a campaign needs: takeK / boldness × the defence
    startK: 1.2,         // what an arrival needs to lay the siege (σ = P / defence)
    push: 1.2,           // a battle's winner goes on to its target only with σ ≥ push / boldness
    cont: 1.5,           // a next target (after a capture, an arrival) needs P / cont ≥ its defence / boldness
    disengage: 0.6,      // a cmd side withdraws from a battle by numbers below these odds after round 2
    waitMax: 8, stick: 1.0, // game hours an army waits at a target for the others coming; utility margin to switch goal
    stayShare: 0.35,     // a capture: what stays (≥ WAR.keep share of the place's most)
    pursuit: 0.15,       // a cmd winner's pursuit: the loser loses pursuit × clamp(ρ − 1, 0, 1) of what is left
    // M6 — threats, contact, defence, relief (game/realms.js contactPass / kingdomDefend / besiegerThink)
    avoid: 0.75,         // a cmd march meeting an enemy column (closing, within scout) turns home below these odds (× boldness)
    engage: 1.1,         // a block is raised only with P × holdK ≥ engage × the enemy's
    defendStand: 0.5,    // a relief / block within 60 tiles of its place stands (never evades) down to these odds
    scout: 40, evadeCd: 6, // tiles a column sees another; game hours no new take after an evasion (ec)
    reliefK: 1.2,        // a relief: 1.2 × (the besiegers + half their support) − the garrison's sally
    sally: 0.5,          // share of the garrison that sallies to join its relief's battle (and comes back after)
    reliefEta: 3,        // game hours: a besieger answers a relief this near (stand / storm / lift)
    lift: [0.9, 1.1],    // its odds r = P × campK / (relief + sally): < 0.9 lift at once, ≥ 1.1 stand, between storm if it can
    stormK: 1.1,         // (the storm between: aPow ≥ stormK × the defence behind its walls, an opening or towers)
    alarm: 0.67,         // a place's threat / (WAR.force × its defence) from which the kingdom answers (relief, block, hold)
    keepThreat: 1.0,     // a threatened place keeps ⌈keepThreat × threat / wallK⌉ (at least) out of every raise
    blockOut: 10,        // tiles: a block camps this beyond where the enemy would stop (its road outside the place)
    // M8 — the kingdoms' strategy (game/realms.js kingdomOffend / declareWar / the daily peace; docs/ref/ARMY-AI-PLAN.md C.10)
    strategy: true,      // war goals, the offence budget, the declaration check, the peace of the goals (false: the old plans)
    offMax: 3,           // take campaigns a kingdom keeps going at most (across its wars) …
    perCampaign: 120,    // … 1 + one per this many soldiers to spare in its places
    declareRatio: 1.0,   // a war is declared only with the aggressor's power ≥ this × the victim's and its allies' (that reach it)
    homeRatio: 0.7,      // (the players' kingdom in the pair: this)
    goalPeace: 0.35,     // + chance a day of peace: a side holds its war goal
    hopelessPeace: 0.25, // + a side under half the other's power that lost a place in this war
    stalePeace: 0.10,    // + a war of ≥ 12 days with no place taken between them in 6
  },
};

export const capOf = (s) => { const c = WAR.cap[s.kind] || WAR.cap.village; return Math.round(c[0] + (s.pop || 0) * c[1]); };
export const powerOf = (n, lv) => n * (1 + WAR.lvK * Math.max(0, (lv || 1) - 1));
// the town watch (people.js buildPeople: village 6 + 2 with walls, castle 72 % of the people, city 15 %)
export const watchOf = (s) => Math.max(2, s.kind === 'village' ? 6 + (s.walls ? 2 : 0) : Math.round((s.pop || 0) * (s.kind === 'castle' ? 0.72 : 0.15)));
export const wallKind = (s) => (s.kind === 'city' ? 'city' : s.walls === 'stone' ? 'castle' : s.walls === 'palisade' ? 'palisade' : 'none');

export const REL_PT = { war: 'Em guerra', ally: 'Aliado', neutral: 'Em paz', truce: 'Trégua', self: 'Este reino' };
export const STATE_PT = { home: 'Em casa', march: 'Marchando', camp: 'Acampado', siege: 'Cercando', battle: 'Em batalha', retreat: 'Recuando' };
export const ENG_PT = { treb: ['trabuco', 'trabucos'], cat: ['catapulta', 'catapultas'], ram: ['aríete', 'aríetes'], tower: ['torre de cerco', 'torres de cerco'] };
