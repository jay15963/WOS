// The kingdoms' soldiers and their wars near the players (docs/REINOS.md §14 "Fase 3b — campo de batalha e cerco"): the
// numbers. Pure data (no game imports): game/soldier.js makes the soldiers, game/warfare.js the forces and the field
// battles, game/siegeAI.js the playable siege.

// ---------- how many are real creatures (performance: the owner complained about frame drops) ----------
// total: live soldier creatures in the world at once · side: per force · low: × on a weak device (quality low) · the
// rest of a force are numbers (reserves) that step in as the live ones fall
export const WAR = {
  cap: { total: 80, side: 44, siege: 56, low: 0.6 },
  spawnPerTick: 6,     // new soldier creatures per host tick (0.5 s)
  tick: 0.5,           // s: the host's force tick (phases, reserves, the reports)
  nearR: 30,           // tiles: a soldier farther than this from every player thinks every farK-th frame
  farK: 3,
  dropR: 150,          // tiles: a force with no player this close is dematerialized (numbers again)
  // movement (tiles/s)
  speed: { march: 1.55, walk: 1.7, run: 3.4, charge: 3.9, retreat: 3.0 },
  // melee / archers
  sight: 14,           // tiles: a soldier sees a foe this far (archers: their range)
  archer: { range: 19, min: 3, volleyK: 0.92, wallBonus: 1.25, lobK: 0.55 }, // (lobK: the long shot from this share of the plain range — soldier.js)
  spearMin: 4.5, // tiles: a spearman throws its spear (npcLob.js Lançar Lança, up to 8) only at a foe at least this far — closer it closes in for the blows
  leash: 26,           // tiles from its anchor a soldier chases a foe in a battle line
  pfoeT: 22,           // s: a player who hurt a soldier is its foe this long (refreshed by every hit)
  closeR: 2.4,         // tiles: a player this close (in reach of its blow) is fought first, even in the middle of another fight — more so the one who just hit it (soldier.js closePlayer)
  // the general's rally and the morale (0..100): losses (% of the side's men) and the general falling lower it; the
  // general shouts and raises it now and then; below rout the side breaks and runs
  // (rallyDecay: × a tick — a rally's heart fades between the shouts; foeGen for foeGenT s: the enemy's general fell)
  morale: { start: 100, perLoss: 1.1, outnumbered: 18, general: 30, rally: 14, rallyEvery: 9, rout: 26, routSiege: 22, rallyDecay: 0.98, foeGen: 8, foeGenT: 20 },
  // a field battle: how far apart the lines deploy, when the archers loose, when the infantry charges (campOff: a battle
  // about a siege — the besiegers' line forms this far before their camp's middle, its rear clear of the tents)
  battle: { gap: 34, volley: 24, charge: 11, lineW: 1.15, rowD: 1.25, endT: 14, maxT: 600, campOff: 14,
    // the ground commander (docs/ref/ARMY-AI-PLAN.md C.11, M7 — every army, debug and skirmish force; off with
    // content/war.js WAR.cmd.on): the stance every stanceEvery s (hold: the line stands, its archers loose at their range —
    // a side whose row hint is 'd' and r ≥ holdR, or one with many more archers, e ≥ archK; attack: r ≥ attackR or else);
    // both holding holdMax s: the stronger attacks · the volley: an attacking side with e ≥ 1 stops volley tiles from the
    // other's line, its archers step volleyFront ahead and loose for volleyT s (or until the other moves volleyMove), then
    // the charge · the clash: the line presses at press t/s until the anchors are near apart — the infantry keep their
    // slots (slotEng, slotLeash; spears spearEng for the throw), the formation from the living (the rear fills the gaps);
    // the two middles within blobR for blobT s: hunt (huntEng) · sections (≥ secMin infantry): the left, the centre and the
    // right (secSide of the columns each wing), a reserve (reserve share, ≥ reserveMin) reserveBack behind; a section's
    // morale = the force's − secK × (its loss % − the line's): below secWaver it wavers (does not press, slots jitter ± jitter),
    // the reserve commits once (a wavering section; after commitT s of clash an enemy section below secLow; after commitC s
    // the centre); the sections, once made (before the clash), last until fewer than secOff infantry stand · a stance holds
    // stanceDwell s before it changes again (leaving the attack ends the volley) · the pursuit: wonT s, the archers at their range
    stanceEvery: 2, stanceDwell: 8, holdR: 0.6, attackR: 1.2, archK: 1.4, holdMax: 25,
    volleyT: 15, volleyMove: 3, volleyFront: 7.5,
    press: 0.4, near: 2.5, slotEng: 5, slotLeash: 6, spearEng: 8, blobR: 3, blobT: 30, huntEng: 12,
    secMin: 24, secOff: 12, secSide: 0.25, reserve: 0.2, reserveMin: 4, reserveBack: 10, secK: 1.2, secWaver: 45, jitter: 0.3, secLow: 40, commitT: 25, commitC: 60,
    wonT: 10 },
  // the siege (game/siegeAI.js): the camp out of the defenders' reach (+ pad), build time (× the building's time), the
  // trebuchet's distance to its target, how long it may last, the losses that make it give up, the capture
  siege: {
    pad: 7,            // tiles past the farthest defender's reach (archers on the walls, ballistas) the camp stands
    campR: 6,          // tiles: the camp's radius (tents, banners, fires around its middle)
    buildK: 0.8,       // × BUILDINGS[type].time of the engines (the engineers hammer at it)
    trebD: [34, 43],   // tiles from the trebuchet's axis to its target (in its range 14–46, outside the archers')
    maxT: 1200,        // s: a siege longer than this is given up (retreat)
    lossRetreat: 0.62, // share of the force lost → retreat
    captureR: 7,       // tiles around the centre (the plaza / the keep) the attackers must hold
    captureT: 18,      // s with attackers there and no defender around → the place is taken
    defR: 13,          // tiles: a defender this close to the centre still holds it
    breachWait: 70,    // s of bombardment before the assault goes in anyway (ram / towers)
    holdT: 40,         // s the victors stay after the capture before the force reports and goes
  },
  // the reputation a player earns helping the side that defends (docs/REINOS.md §14 "Jogadores"): with the kingdom the
  // soldiers attack (+) and with the soldiers' own (−); at most every `every` s a toast; `cap` per force
  rep: { kill: 2, general: 10, engineer: 3, hits: 6, hit: 1, repelled: 10, cap: 60, every: 4 },
};

// ---------- the roles ----------
// pt: [male, female] name of the role · share: of a force (the rest is infantry) · hp / dmg: × the soldier's base
// (content/combat.js SPECIES.soldier at its level) · weapon: by armour tier (0 leather · 1 copper · 2 iron)
export const ROLES = {
  spear:  { pt: ['Lanceiro', 'Lanceira'], hp: 1.45, dmg: 1.2, weapon: ['spear_copper', 'spear_iron', 'spear_steel'], shield: true },
  sword:  { pt: ['Espadachim', 'Espadachim'], hp: 1.4, dmg: 1.3, weapon: ['sword_copper', 'sword_iron', 'sword_steel'], shield: true },
  archer: { pt: ['Arqueiro', 'Arqueira'], hp: 1.05, dmg: 1.1, weapon: ['bow_wood', 'bow_composite', 'bow_composite'], shield: false },
  eng:    { pt: ['Engenheiro', 'Engenheira'], hp: 1.2, dmg: 0.9, weapon: ['axe_copper', 'axe_iron', 'axe_steel'], shield: false },
  general:{ pt: ['General', 'General'], hp: 4.2, dmg: 1.8, weapon: ['sword_iron', 'sword_steel', 'sword_steel'], shield: false },
};
export const SHARE = { archer: 0.3, eng: 0.1, sword: 0.35 }; // (of the non-archers, swords; the rest spears)
// armour tier by level (§7b: realmNpcLevel): body / head / tier of the weapons
export const ARMOUR = [
  { lv: 0, body: 'armor_leather', head: null, t: 0 }, // (no helmet at first: the faces and the tabards read; copper helmets are the village watch's)
  { lv: 9, body: 'armor_copper', head: 'helmet_iron', t: 1 },
  { lv: 18, body: 'armor_iron', head: 'helmet_iron', t: 2 },
];
export const armourOf = (lv) => { let a = ARMOUR[0]; for (const q of ARMOUR) if (lv >= q.lv) a = q; return a; };

// ---------- the soldier's look (overrides of randomLook; null = the kingdom's colours) ----------
export const KIT = {
  spear:  { top: ['jerkin'], topC: ['8e8e8a', '73767b', '5e5f63'], over: 'tabard', bottom: ['trousers', 'slim'], botC: ['3e3e40', '262526', '5e3e28'], shoes: ['tall_boots', 'boots'], build: ['athletic', 'broad', 'average'] },
  sword:  { top: ['jerkin'], topC: ['8e8e8a', '73767b', '5e5f63'], over: 'tabard', bottom: ['trousers', 'slim'], botC: ['3e3e40', '262526', '5e3e28'], shoes: ['tall_boots', 'boots'], build: ['athletic', 'broad'] },
  archer: { top: ['jerkin'], topC: null, over: 'vest', overC: ['5e3e28', '3c2a1e'], bottom: ['trousers', 'slim'], botC: ['3e6238', '6e4c32', '3e3e40'], shoes: ['tall_boots', 'boots'], build: ['slim', 'average', 'athletic'], hat: 'hood_leather' },
  eng:    { top: ['shirt', 'henley'], topC: null, over: 'apron', overC: ['3c2a1e', '5e3e28'], bottom: ['trousers', 'baggy'], botC: ['3e3e40', '6e4c32'], shoes: ['boots'], build: ['broad', 'heavy', 'athletic'] },
  general:{ top: ['jerkin'], topC: null, pattern: 'embroidered', over: 'tabard', bottom: ['slim'], botC: ['262526'], shoes: ['tall_boots'], build: ['athletic', 'broad'] },
};

// ---------- what they shout (cosmetic toasts near the players) ----------
export const CRIES = {
  rally: ['Firmes! Pelo Reino de {reino}!', 'Segurem a linha!', 'Avante, homens de {reino}!', 'Ninguém recua!', 'Por {reino} e pela glória!'],
  charge: ['Ataquem!', 'À carga!', 'Por {reino}!'],
  rout: ['Recuar! Recuar!', 'Fujam! A linha caiu!', 'Salve-se quem puder!'],
  breach: ['Uma brecha na muralha! Avante!', 'A muralha cedeu! Para dentro!'],
  gate: ['O portão caiu! Para dentro!', 'O portão cedeu!'],
  tower: ['A rampa desceu! Para a muralha!', 'Subam! Tomem o adarve!'],
  // the ground commander (game/warfare.js, M7): the line holds, the volley, the advance, the reserve, a wing that wavers
  hold: ['Segurem a linha!'],
  volley: ['Arqueiros, disparem!'],
  advance: ['Avançar!'],
  reserve: ['Reservas, avante!'],
  waverL: ['A ala esquerda vacila!'],
  waverR: ['A ala direita vacila!'],
};

// ---------- the war camp pieces (content/buildings.js war_tent / war_banner; never built by players) ----------
export const CAMP = { tents: 4, banners: 3, fires: 2 };
