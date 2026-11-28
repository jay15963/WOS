# WOS army redesign: final implementation plan

**Base design:** seamless-first. Two of the three judges picked it, and it has the highest average score (8.1 against 7.4 for campaign-first and 6.1 for tactics-first).

**Grafts:**
- **From campaign-first, most of the brain:** the commander row fields (goal, gs, ga, gt, why) and goal memory; stateless think slots; square-law odds with support and terrain; the threat map and keep(q); block/hold/relief sized with a sally; the besieger's stand/storm/lift bands; the shared siegeVerdict; continuing after a capture; group liveness; war goals.
- **From tactics-first:**
  - the prefix-stable roster and the seed fix;
  - the droppedInView counter;
  - a siege that is suspended rather than torn down by a relief battle;
  - a synchronised assault GO and siege morale events;
  - light sections with a reserve;
  - war cries;
  - a layer-parity monitor that does not gate.

**Fixes for what the judges named:**
- campaign-first's big M3 is split across M5 and M6;
- every behaviour change is gated by the `cmd` row flag;
- evasion gets a cooldown;
- `ta`/`tb` are no longer counted inside an applier;
- support sieges, hold camps that count in the defence, and attrition are dropped;
- halt gets a cap and a cooldown;
- there is no import-cycle trick: a pure `command.js` holds the maths.

I edited no files. Line refs are to HEAD ed4e1b7 under `C:\Users\jay\Documents\WOS\src\game` unless stated otherwise.

---

## A. What the player will see

1. **One world.** An army near you keeps walking at the same pace the map shows; it does not freeze on the map while its column walks.
   - It reaches the village, stops outside the walls on the side its general chose, and lays the siege in front of you.
   - Two enemy columns that meet near you stop, form two lines on open ground and fight.
   - Walk away and the map army carries on from the same spot. Come back and you see the same soldiers: same names, same faces, the general still dead if you killed him.
   - Nobody pops in or out where you can see them. Only one thing stops a marching army near you: you fighting it. The map then shows it halted ("em combate"), and it moves on once you stop.
2. **Commanders who think.** Every campaign army has a general with a goal, and he keeps that goal until it is done, impossible or clearly beaten by a better one.
   - He counts before he commits: his men, the enemy, who can arrive within two hours, walls, and the morale of the last battle.
   - A weak army that sees a much stronger one coming turns back instead of dying ("recuou: inimigo forte demais").
   - An army that arrives at a town too strong to take waits for the other column heading there, then attacks together. If nobody is coming, it picks another target or goes home.
   - An army that took a village leaves a garrison and marches on to the next one.
   - A badly bloodied winner does not start a hopeless siege.
   - When peace is signed, armies are recalled at once.
3. **Kingdoms that defend.**
   - Each kingdom keeps a threat map of its places. Border garrisons in danger are not stripped for offensives elsewhere.
   - A column marching on a weak village finds a defending army camped across its road ("O Reino de X marcha em defesa de Y"), and the battle happens there, before any siege.
   - A siege brings a relief sized to win, and the garrison sallies to join it.
   - A besieger facing a much bigger relief lifts the siege before it arrives. Against a weaker one it stands at its camp. In between it storms the walls now if it can.
   - Allies relieve each other.
4. **Battles that look commanded.**
   - Lines deploy 34 tiles apart on open ground. The side that should defend holds while its archers volley.
   - The lines press against each other instead of dissolving into a blob.
   - A centre and two wings each hold their place, and a reserve steps in where a wing wavers.
   - Commands are shouted in Portuguese: "Segurem a linha!", "Arqueiros, disparem!", "Reservas, avante!", "A ala esquerda vacila!".
5. **Sieges that look commanded.**
   - The camp goes on the weakest side: the breach the trebuchets already made, the broken gate. The approach circles the archers' reach.
   - The ram and the towers reach the wall together.
   - A relief battle does not tear down the camp and engines; if the besieger wins, the siege resumes where it stood.
6. **Wars with a purpose.** A kingdom declares war with a goal: a capital or a key city, or retaking what it lost.
   - Peace comes sooner once the goal is held or the war is hopeless.
   - The truce is longer after a war in which places changed hands.

Nothing here changes the owner's fixed decisions: 1.1 tiles/s, PT-BR text, civilians never hurt, no sieges of player bases, no death notices.

---

## B. Architecture and data

### B.1 One owner per fact (the audit table for every milestone)

| Fact | Owner | Rule |
|---|---|---|
| March, retreat or join position | the 3a clock (`path`, `t0`, `d0`, `v`) | Never frozen by being live. The 3b anchor *is* the clock point. Only explicit commander rows (phase `wait`, `halt`) set v = 0. |
| Camp, siege or battle position | row `x`, `y` (+ `bx`, `by`) | Written by 3a at the state change. 3b writes back only the siege camp (once, after planning) and the corrected battlefield (`bf`, once). Never a soldier centroid. |
| Head count `n` | the row | 3b sends deaths as deltas (`dn`, `dl`). 3a's own changes (merge, sally, garrison stay) apply to the row, and the force reconciles to it. |
| Who the soldiers are | host-only roster `H.ros` (tag = army id) | Morphs in place. Soldiers despawn only out of view. Rebuilt from `n`, `n0` and `gd` after a load or host migration. |
| Verdict of a fight | the layer playing it when it ends | A ground verdict is final. Going back to numbers never undoes it. |
| Strategy (goal, target, mission, stance hint, siege side) | 3a commander | 3b keeps tactics only: formation, volley timing, reserve, assault GO. |

### B.2 Row fields (`mut/realms.js` homeArmy :65, cleanArmy :70-87, armyRow :88)

Every field has a default, so old saves load. Digest and save follow automatically through armyRow.

| field | type, default | milestone | meaning |
|---|---|---|---|
| `gd` | 0/1, 0 | M2 | the general is dead (persists through hand-overs and saves) |
| `bx`, `by` | num, 0 | M3 | battle centre (battle rows). Reused as the walk origin of a `hold` camp (M6). |
| `sd` | int −1..3, −1 | M4 | siege side: an index into siegeAI `SIDES` (siegeAI.js:40) |
| `cmd` | 0/1, 0 | M5 | the commander is on. plan/sendForce/dbg.attack set 1; `dbg.launch` defaults to 0. |
| `goal` | str ≤ 8, '' | M5 | `take` \| `relieve` \| `block` \| `hold` \| `wait` \| `return` \| '' |
| `gs` | int, −1 | M5 | the goal's place |
| `ga` | str ≤ 14, '' | M5 | the goal's army (the enemy to block, the friend awaited) |
| `gt` | num, 0 | M5 | worldTime the goal was set |
| `why` | str ≤ 8, '' | M5 | last decision's reason: `odds`, `reinf`, `goal`, `spent`, `peace`, `threat`, `cont`, `hopeless` |
| `mor` | int 0..100, 70 | M5 | campaign morale. It affects power only when cmd = 1. |
| `nd` | num, 0 | M5 | the power this campaign needs (muster and arrival checks) |
| `ec` | num, 0 | M6 | evade cooldown: worldTime until which no new `take` goal may be picked |
| `st` | 'a' \| 'd', 'a' | M6 | stance hint for 3b: d = defend |
| `sal` | int, 0 | M6 | garrison soldiers sallying with this relief army |

- **mission whitelist** (:78): add `'defend'`.
- **phase** (free str ≤ 16): new values `halt`, `wait`, `hold`.
- **STATES:** unchanged.
- **War rows (`R.rels`, M8):** append optional `ga`, `gb` (the war-goal sid for the lower-id and the higher-id kingdom, default −1); then `la`, `lb`, `lc` (the places each lost to the other in this war and the day of the last capture, counted by `realm.capture`; defaults 0, 0, −1).
  - `realm.rel` with `rel: 'war'` accepts `ga`/`gb`.
  - New op `realm.goal {a, b, ga, gb}`.
  - Nothing is counted inside an applier. Places taken during the war are counted by the host from replicated `capture` news when the truce is computed.

### B.3 Host-only state (not replicated, not saved)

- **`H.ros: Map id → {m, E, dead: Set<int>}`.**
  - `m` is the roster size; `E` is the engineer count, fixed at creation as `clamp(round(m·SHARE.eng), 2, 10)`.
  - When missing, it is rebuilt with `m = max(row.n0, row.n)`. The dead are then the highest indices that are neither general nor engineer, until `m − |dead| = n`, plus index 0 when `gd`.
  - Deleted with the army.
- **`H.wake: Set id`** of event-driven thinks. **`H.thinkQ`** is the overflow past thinkCap.
- **`H.halt: Map id → {t0, cd}`.**
- **`H.stats`** gains `think`, `thinkMs` and `kthinkMs`.
- **`F.repDead`** counts deaths already reported. **`F.fieldOk`**, **`F.sec`** (sections, M7) and **`F.cmd`** (stance state, M7) are host-only force fields.

### B.4 Modules

- **New `src/game/command.js`.** Pure maths, imports only `content/war.js` and `content/soldiers.js`, unit-testable, no cycle. It holds:
  - `P(row)`, `survive(ρ)`, `odds(A, B, ctx)`, `sigma(P, Dp)`, `agr(seed, k)`;
  - `siegeVerdict(s)`, `sideScore(sideData)`, `reliefBand(r)`, `holdPoint(c, r, stopPt)`;
  - `takeScore(...)` and `threatWeight(eta)`.

  All gathering (who is near, ETAs, routes) and all emitting stay in realms.js.
- **New `src/game/fieldsite.js`.** `openness` and `fieldSite` move from skirmish.js:180-207 and become parametric (`halfL`, `halfW`). skirmish.js imports them back, so the skirmish has one copy of the code.
- **realms.js:**
  - `liveCheck` is rewritten around groups (D.2). `maintain` and `remat` are deleted (M2).
  - `simStep` gains the think pass and the contact pass.
  - New functions: `armyThink`, `kingdomDefend` (M6), `kingdomOffend` (M8), `chooseSide` (M4), `fieldAt` (M3), `liftSiege` (extracted from siegeHour's give-up branch and hostSettle), `continueFrom` (retarget from a node, M5).
- **warfare.js:**
  - `sync(game, a)` is the only 3a→3b call after the first materialize. It runs `materialize` if absent, else `reshape` if the kind differs, else `reconcile`.
  - New: `reshape`, `reconcile`, `retire`, delta `report`.
  - `newForce` takes tag and units from the roster.
- **siegeAI.js:** honours `sd`; reports the camp and side; arc approach; ready gate; GO rule; morale events; `suspend` and `resume` in place of `siegeEnd` on relief battles.

### B.5 Host tick flow

```
realmsSystem every 0.5 s → simStep, 4 s steps:
  1 marches: placeArmy for ALL field rows (live too); stopAt → arrive()        [M1]
  2 contact pass (cmd pairs at war within scout 40, closing) → evade/hold    [M6]
  3 meetings (live included; retreat excluded; hold camps count)             [M1, M6]
  4 musters: depart() checks nd                                              [M5]
  5 battle rounds for battle groups that are NOT live
  6 siege hours for sieges NOT live
  7 army thinks: slot changed this step, or in H.wake; ≤ thinkCap, rest → H.thinkQ   [M5]
  8 plan per kingdom at war whose planAt is due: defend → offend             [M6, M8]
liveCheck every 1 s: groups (D.2) → sync / dematerialize
warfare every 0.5 s: forceTick → kind tick → fillRanks → report every 2 s or on a phase change
```

**Think slot (stateless).**
- `Pd = WAR.cmd.every · HOURLEN` and `off = h01(seed, num(id), 7) · Pd`. An army thinks in a step from `t₀` to `t₁` iff `floor((t₁ + off)/Pd) ≠ floor((t₀ + off)/Pd)`.
- `H.wake` is filled by events: arrival, battle end, capture, peace, a relief or threat coming into view, halt end. It is lost on host migration; the hourly slot catches up.

---

## C. Decision rules and constants

### C.1 Constants (`content/war.js`, new `WAR.cmd`)

```js
cmd: {
  on: true,            // kill switch: false → every army behaves as cmd 0
  strategy: true,      // M8 kingdom strategy (war goals, budget, declaration check); tests may toggle
  every: 1,            // game hours between thinks of a field army
  thinkCap: 6,         // thinks per 4 s step
  morK: [0.75, 0.5],   // power × (0.75 + 0.5·mor/100) — cmd armies only
  mor: { start: 70, win: 12, lose: -20, take: 10, lift: -10, withdraw: -10, low: 25, cont: 40 },
  surviveK: 0.8,       // s(ρ) = sqrt(max(0, 1 − 0.8/ρ²)) — the square law with the 45 % break
  supH: 2, supK: 0.5,  // support: friendly field armies within 2 h count half
  holdK: 1.15,         // terrain: a hold camp, or within 60 tiles of an own walled place
  campK: 1.1,          // a siege camp past campHours
  takeK: 1.5,          // = WAR.force: what a campaign needs
  startK: 1.2,         // what an arrival needs to lay the siege
  push: 1.2,           // a battle winner resumes its take only with this
  cont: 1.5,           // a continuation target needs this (from what is left)
  avoid: 0.75,         // evade below this odds (× agr)
  engage: 1.1,         // block/intercept only with this
  disengage: 0.6,      // a cmd side withdraws from a battle below this after round 2
  defendStand: 0.5,    // a defensive goal within 60 tiles of gs stands down to this
  scout: 40, evadeCd: 6,   // tiles; hours
  waitMax: 8, stick: 1.0,  // hours; utility margin to switch goal
  stayShare: 0.35,     // capture: what stays (≥ WAR.keep share of cap)
  reliefK: 1.2, sally: 0.5, reliefEta: 3, lift: [0.9, 1.1], stormK: 1.1,
  alarm: 0.67, keepThreat: 1.0, blockOut: 10,
  pursuit: 0.15,
  offMax: 3, perCampaign: 120, declareRatio: 1.0, homeRatio: 0.7, goalPeace: 0.35, hopelessPeace: 0.25, stalePeace: 0.10,
  halt: { share: 0.25, quiet: 10, max: 40, cd: 60 },   // s
}
```

### C.2 Measures (command.js)

- **Boldness:** `agr(k) = 0.85 + 0.3·h01(seed, k, 11)`, derived and never replicated. Offence thresholds are divided by agr; avoidance thresholds are multiplied by it.
- **Power:** `P(a) = powerOf(n, lv) · (cmd ? 0.75 + 0.5·mor/100 : 1)`.
- **Support:** `Sup_S(p) = Σ P(x)` over field armies x of kingdom S, or of S's allies at war with the same enemy. x must not be in battle, retreat or home, with `crow(x, p)·1.2 / WAR.march ≤ supH·HOURLEN`.
- **Field odds:** `ρ(A, B, p) = (P(A) + supK·Sup_A(p))·T(A) / ((P(B) + supK·Sup_B(p))·T(B))`.
  - T = holdK for a `hold` camp, or for an army within 60 tiles of its own place with walls ≠ none;
  - T = campK for a siege row with hrs ≥ campHours;
  - T = 1 otherwise.
- **Survival:** `s(ρ) = ρ ≤ 1 ? 0 : sqrt(max(0, 1 − 0.8/ρ²))`. That gives ρ 1.2 → 0.67, 1.5 → 0.80, 2 → 0.89.
- **Siege odds:** `σ(a, q) = P(a) / defenseOf(q).pow`. defenseOf (realms.js:256) is unchanged; it already includes walls and the watch.
- **ETA (hours):** `remaining route length / WAR.march / HOURLEN` for marches; for others `crow·1.2 / march / HOURLEN`.
- **Place value** for kingdom k: `value(k, q) = {village 1, castle 2, city 3}[kind] + 1·[capital] + 3·[q is k's war goal] + 1.5·[q originally k's]`.

### C.3 Muster (depart, realms.js:387-395; cmd armies only) [M5]

- `nd` is set by sendForce as the `need` it computed.
- **Leave** when no contingent of the grp is still marching and `P(M) ≥ nd`.
- **At musterWait:** leave if `P(M) ≥ 0.85·nd`. Otherwise dissolve: mergeHome the muster (why `odds`). Contingents still marching find no muster and go home (the existing `arrive` join branch).
- **Contingents** are picked by road distance to the muster, not to the target (fixes :897).

### C.4 Arrival at an attack target (arrive :423-469; cmd armies only; cmd 0 keeps today's code) [M5, M6]

Let `here` be the stop point. In order:

1. An enemy field army within `WAR.meet` of here, or an enemy `hold` camp within `WAR.meetSiege`: startBattle there. [M6]
2. Our own camp in phase `wait` for the same T within 20 tiles: merge into it (n, n0, eng add), add its id to H.wake, delete self.
3. Our own siege at T: merge (existing :458-464).
4. Another kingdom's siege at T: retarget/home (existing).
5. **σ test.** If `σ(a, T) ≥ startK/agr`: lay the siege with `sd = chooseSide(...)` (M4), else at today's point.
6. **Waiting.** Else, if some army of ours with `gs = T` (or a sendForce muster for T) has ETA ≤ waitMax: state `camp`, phase `wait`, x/y = here, goal `wait`, `ga` = that army, `gt = t`, why `reinf`.
7. Else `continueFrom(a, T)`, otherwise goHome; why `odds`.

**`wait` timeout.** At think, `t − gt > waitMax·HOURLEN`, or the awaited army is gone: re-test σ (with the merges done). Siege if it passes, else continueFrom or goHome.

### C.5 Army think (`armyThink(a)`, cmd = 1, states march/camp/siege) [M5, M6]

The first rule that fires decides. A row is emitted only if goal, gs, ga, mission, target, state, phase or v changed.

1. **Spent.** `n < WAR.minArmy` or `mor < mor.low`: a siege lifts (liftSiege); others goHome; why `spent`.
2. **Validity.** An invalid goal clears, and the think falls through to 5.
   - `take`: gs is owned by a kingdom at war with us.
   - `relieve`: siegeIndex(gs) exists and its besieger is at war with us.
   - `block`: army ga exists, is not retreating, and its target is gs.
   - `wait`: see C.4.
   - `return`: always valid.
3. **Danger** [M6]. See the contact rule in C.6. At think time the same test runs against enemies whose ETA to `a` is ≤ 3 h.
4. **Feasibility of `take`, while marching.**
   - `need = takeK/agr · defenseOf(gs).pow`.
   - `expect = P(a) · Π s(ρ(a, Eᵢ))` over enemy field armies Eᵢ (not retreating) whose route passes within 30 tiles of a's remaining route, with ETA to that point ≤ a's.
   - `expect ≥ need`: continue.
   - Else, if a friend with goal take on gs has ETA ≤ waitMax: continue (C.4 merges them at the target).
   - Else: goHome, why `odds`. Retargeting happens only at a node (C.7).
5. **New goal**, only at a node (arrival, capture, battle end at a node) or when the goal is empty. Score each option and pick the maximum U. Switch only if `U_new > U_cur + stick`, or if the current goal is invalid or infeasible.
   - **relieve** own or allied besieged q, if `P(a) ≥ need_relief(q)` (C.8): `U = 2·value(q) + 1`. [M6]
   - **take** q (an enemy place, not besieged by others, road ≤ WAR.muster from the node, `P(a)·cont⁻¹ ≥ defenseOf(q).pow/agr`): `U = value(q) − road/600`.
     - Ties break by `h01(seed, k, q)`; there is no daily noise.
     - During the evade cooldown (`t < ec`), take is not allowed.
   - **return:** `U = 0 + [mor < 40]`.

### C.6 Contact: engage or evade [M6]

- **Who:** each step, pairs of field rows at war with each other, both `march` with v > 0, within `scout` = 40 tiles, where at least one is cmd = 1.
- **Closing** is stateless. Take the headings uA and uB from each route's tangent at `distAt(t)`. The pair is closing iff `dot(uA − uB, (B − A)/|B − A|) > 0.3`.
- **For each cmd side X facing Y**, with `r = ρ(X, Y, midpoint)`:
  - **Defensive.** If X's goal is relieve or block and X is within 60 tiles of gs, X holds while `r ≥ defendStand`.
  - **Evade** if `r < avoid·agr(X.k)` and `t ≥ X.ec`. Evading is goHome from where X stands, with `why 'odds'`, `ga = Y.id` and `ec = t + evadeCd·HOURLEN`. Invariant 4 lets retreats go.
  - **Otherwise** carry on. Meetings at ≤ 10 tiles are never declined.
- **No oscillation:** while `t < ec`, rule 5 cannot pick take, so the army can only go home, merge or relieve.
- cmd = 0 never evades, so WR4 is unchanged.

### C.7 Battles by numbers (battleRound :533, endBattle :553) [M5]

- **Break share** stays at 0.45 for everyone (invariant 6). Loss formula: cmd sides use P(a) with morale; cmd 0 sides are unchanged.
- **atWar check** (all armies, a bug fix). If the two are not at war, both `resume`; cmd armies are added to H.wake.
- **Withdraw** (a cmd side only). After round 2, if that side's current `ρ < disengage`, it leaves: goHome, `mor += withdraw`, no pursuit loss. The other side gets the `won` news and resumes.
- **endBattle:**
  - Morale: the winner gets `mor += win`, the loser `mor += lose` (cmd rows, clamped 0..100).
  - Pursuit, only when the winner is cmd and the loser retreats (not a withdraw): `L.n −= round(L.n · pursuit · clamp(ρ_end − 1, 0, 1))`.
  - A cmd winner goes into H.wake instead of resuming blindly. Its think applies C.5.4, and a take goal resumes only if `σ ≥ push/agr`. Otherwise:
    - march to our own siege within 600 road tiles (arrive merges); or
    - `continueFrom` if the battle was at a node; or
    - goHome.

**`continueFrom(a, node)`** replaces retarget's origin (:476-496). It runs Dijkstra from the node a stands at:
- T after a capture or arrival;
- after a battle, the last settlement passed on its route.

The node must be ours, neutral or allied, or the place just taken; otherwise there is no continuation. It is limited to `WAR.muster` and uses rule C.5.5.

### C.8 Sieges [M4, M5, M6]

- **siegeVerdict** `{aPow, dPow, W, open, gate, towers, hrs, share, mor}` gives:
  - `lift` when `share < giveUp.share`, or `hrs > 6 ∧ aPow < giveUp.ratio·dPow·W`, or `hrs > giveUp.hours`, or `mor < mor.low` (cmd only);
  - `storm` when `(open ∨ gate ∨ towers) ∧ aPow ≥ assault.need·dPow·W`;
  - `bombard` otherwise.

  These are today's rules (:655-665) moved into command.js. siegeHour calls it hourly. siegeTick calls it every 10 s with live numbers, and only for `lift`: it replaces the 62 % / morale-22 abort, keeping `n ≤ 2` and maxT. [M4]
- **Capture continuation** (hostCapture :670-701; cmd armies only):
  - `stay = min(capOf(s), max(ceil(capOf(s)·WAR.keep[kind]), round(n·stayShare)))`.
  - The rest, `left`, needs `left ≥ minArmy` and `mor ≥ mor.cont`. Then it becomes state `camp` at T's stop point, gets `mor += take` and goes into H.wake, and C.5.5 runs from node T.
  - Otherwise it goes home. cmd = 0 keeps `WAR.siege.hold` 0.5 and goHome (WR6). [M5]
- **Relief need** (plan, `kingdomDefend`) [M6]:
  - `need_relief(q) = reliefK·(P(S) + supK·Sup_S(camp)) − P_sally`, where `P_sally = powerOf(floor(g.n·sally), g.lv)`.
  - Live sieges are included: remove `!A.live` at :849.
  - When the owner has no spare, an ally at war with S.k raises it. arrive's relief branch accepts `own === a.k || allied(a.k, own)`.
- **Sally at a relief battle**, at startBattle when one side is the relief and sid ≥ 0 [M6]:
  - `sal = floor(g.n·sally)`, `g.n −= sal`, and relief `n += sal`, `bn += sal`, row `sal = sal`. These are one emit with `gar`.
  - At the end (won or lost): `back = round(sal·min(1, n_end/bn))` goes back to the garrison (capped at capOf), and relief `n −= back`.
- **Besieger response** (cmd besieger, at think and when a relief comes within reliefEta hours of the camp) [M6]. With `r = P(S)·campK / (P(R) + P_sally)`:
  - `r ≥ 1.1`: stand, `st = 'd'`;
  - `r < 0.9`: liftSiege at once (news `lift`, why `odds`);
  - between: if `siegeVerdict` would storm with `aPow ≥ stormK·dPow·W`, force phase `assault`; else stand, `st = 'd'`.

### C.9 Kingdom defence (`kingdomDefend(k)`, inside plan, every planEvery 2 h, before offence) [M6]

1. **Threat:** `Th(q) = Σ P(E)·w(eta)`. The sum runs over enemy field armies E whose `target = q` or `gs = q`, or whose remaining route passes within 40 tiles of q, with ETA ≤ 24 h.
   - Weights: `w` = 1 for ≤ 6 h, 0.6 for ≤ 12 h, 0.3 for ≤ 24 h. A siege in progress counts with w = 1.
   - Severity: `sev(q) = Th(q) / (WAR.force · defenseOf(q).pow)`.
2. **Keep:** `keep(q) = min(g.n, max(ceil(g.n·WAR.keep[kind]), ceil(keepThreat·Th(q)/wallK(q))))`. sendForce draws only from `g.n − keep(q)`. This applies to all raises: defence, relief and offence.
3. **For q by sev descending, sev ≥ alarm:**
   - **a. Relief** (C.8) if q is besieged and the relief en route is short.
   - **b. Block.** Look for a raise F from spare within WAR.muster of q (cmd 1, mission `defend`, goal `block`, gs q, ga E) such that:
     - `P(F)·holdK ≥ engage·P(E)`, and
     - `ETA_F(q) + walk ≤ ETA_E(stopAt) − 1 h`, where `walk = |holdPoint − q|/march`.

     If one exists, launch it, with news `relief` and the PT-BR text "marcha em defesa de".

     On arrival at q: state `camp`, phase `hold`, `bx, by` = q's centre, `x, y = holdPoint = q.c + unit(E.stop − q.c)·(q.r + stopOut + blockOut)`, `t0 = t`, `v = WAR.march`, `st = 'd'`. placeArmy moves a camp with v > 0 linearly from (bx, by) to (x, y). This "camp walk" is deterministic from the clock and needs no new field.
   - **c. Hold.** Else, if a raise F with `defenseOf(q).pow + P(F)·wallK ≥ P(E)/1.3` fits under capOf(q): launch `defend`, goal `hold`. On arrival it merges into the garrison up to cap, and the overflow goes home.
   - **d. Hopeless.** Else log why `hopeless` in `H.stats`.
4. **Same-kingdom merge in the field:** two cmd rows of one kingdom within 10 tiles with the same gs (or one `wait`ing for the other). The smaller merges into the larger.

### C.10 Kingdom offence and diplomacy (`kingdomOffend`, dayTick; behind `WAR.cmd.strategy`) [M8]

- **Offence budget.** Run only if no own q has an unanswered `sev ≥ 1`.
  - `offMax_k = min(offMax, 1 + floor(Σ spare / perCampaign))` active take campaigns across all wars.
  - Wars are ordered by `P_total(k)/P_total(e)`, descending.
- **Target score:**

  `S(q) = value(k, q) + 2·[q = war goal] + 1·[road(q, goal) < 0.6·road(front, goal)] − road(own, q)/500 − defenseOf(q).pow/avail`

  - Candidates have road ≤ maxRoute; the pool uses maxRoute too (sendForce :874 goes from 1100 to maxRoute, so there is one limit).
  - A place already besieged by us with `σ < startK` is allowed: this reinforces our own siege.
  - `need = takeK/agr·defenseOf(q).pow + supK·Sup_e(q)`.
- **Declaration** (:1005-1022). Before emitting a war:
  - Pick the aggressor's goal: `argmax value(by, q)/(1 + road/800)` over the victim's reachable places. No goal means no war; try the next pair.
  - Require `Q = P_total(by) / (P_total(vs) + Σ P_total(vs's allies that can reach by)) ≥ declareRatio`. Use homeRatio when R.k0 is in the pair (WR12).
  - The victim's goal is the aggressor's place nearest the victim's capital, or a lost place of its own.
  - `realm.goal` re-aims a goal once it is taken or unreachable.
- **Peace per day** (replaces the flat +0.15 at :993):

  `p = (wmax − 55)·0.03 + goalPeace·[a side holds its goal] + hopelessPeace·[P(s)/P(e) < 0.5 ∧ s lost ≥ 1 place this war] + stalePeace·[day − since ≥ 12 ∧ no capture news between them in 6 days]`

  - The truce lasts `truceDays + 2·(capture news between the pair since `since`)` days.
- **Recall on peace** (all cmd armies, M5): every cmd field army of either side whose target or gs belongs to the other goes into H.wake with why `peace`.
  - A siege lifts.
  - A march goes home, or to another war via continueFrom at its next node.

### C.11 Battle commander, 3b [M3, M7]

- **Placement (M3):**
  - **fieldAt** runs on the host, only when the chunks around the meeting point are loaded. It evaluates 9 candidates: C shifted ±10 and ±20 perpendicular to the axis, and the axis rotated ±22.5° and ±45°. Score = `openness(C, u, gap/2 + 6, 12) − 0.35·[a settlement within r + 30]`. The first candidate ≥ 0.75 wins; otherwise the best.
  - When the chunks are not loaded, the default is the midpoint.
  - Rows: `bx, by = C`; `A.x, y = C − u·gap/2`; `B.x, y = C + u·gap/2`, with gap 34. BSIDE (:505) is retired.
  - **Siege involved:** the besieger deploys at its camp, and `C = camp + u·gap/2`, with u pointing toward the other army.
  - **On materialize,** if `!F.fieldOk` and the deploy openness is < 0.6, 3b recomputes fieldAt and reports `bf: [cx, cy, ux, uy]` once. 3a rewrites both rows.
  - **Start:** a force whose anchor is within 6 tiles of its deploy point starts in `deploy`. Otherwise it walks to it with `eng: 0`, so there is no combat while forming.
- **Fixes (M3):**
  - The maxT loser is the side with lower `powerOf(n, lv)·n/n0`, not tick order (:723).
  - `rallyB *= 0.98` per tick, and it becomes 0 at the general's death.
  - The enemy general's death gives +8 morale for 20 s.
- **Stance (M7).**
  - `S = (alive + reserve)·lvK`, `r = S_own/S_foe`, and `e = (archers_own + 1)/(archers_foe + 1)`.
  - Rules, in order:
    1. `row.st === 'd' ∧ r ≥ 0.6` → hold;
    2. `r ≥ 1.2` → attack;
    3. `e ≥ 1.4` → hold;
    4. otherwise attack.
  - If both sides hold for 25 s, the higher r attacks (a tie goes to the non-defender).
  - Skirmish and debug forces have no row, so they get `attack`.
- **Volley (M7).**
  - An attacking side with `e ≥ 1` advances only until the anchors are `WAR.battle.volley` (24) apart.
  - It holds there for 15 s, or until O moves more than 3 tiles, with archers at `eng = range·volleyK`; then it charges.
  - A holding side's archers fire at their range.
- **Clash without the blob (M7).** This replaces `hunt eng 30` at :699.
  - The anchor presses toward the enemy anchor at 0.4 t/s until the anchors are 2.5 apart.
  - Infantry keep `slot` orders with `eng 5, leash 6`, and formation is recomputed every tick from the living, so the rear fills gaps.
  - Fallback: if the centroids stay < 3 apart for 30 s, `hunt eng 12`.
  - Light cross-force separation applies only between front-rank pairs closer than 0.6, and only for engaged forces. That is ≤ 2 × 16² checks.
- **Sections (M7, light).**
  - With ≥ 24 live infantry, the line's slots split into L (25 %), C (50 %) and R (25 %), and a reserve V of 20 % of the infantry (min 4) stands 10 tiles behind C. Below 24 there is one section.
  - Section morale is `force morale − 1.2·(section loss % − force loss %)`.
  - Below 45, the section wavers: it does not press, its slots jitter ±0.3, and it shouts "A ala {esquerda|direita} vacila!".
  - The reserve commits once, to the first true of:
    1. a wavering section;
    2. clash time > 25 s and an enemy section is below 40;
    3. clash time > 60 s → C.

    When it commits it shouts "Reservas, avante!".
  - The force-level rout (< 26) is unchanged.
- **Pursuit (M7):** `won` lasts 10 s (from 6), and archers get `eng = range` against routers.

### C.12 Siege commander, 3b [M4]

- **chooseSide(a, T)** runs in 3a at arrival, over the 4 axis sides i, using perimeter pieces with `normal·n_i > 0.7`:
  - `score_i = 3·gone_i + 1.5·meanDmg_i + 1·gate_i − 0.004·detour_i + 0.5·[i = arrival side]`;
  - `detour_i` is the arc length at radius `T.r + 14` from the road stop point;
  - the camp is at `T.c + n_i·(T.r + stopOut)`, and the row gets `sd = i`;
  - `facing()` (:585-597) uses `n_sd` when `sd ≥ 0`.
- **siegeAI plan** (:118) adds `+4` to side `sd` (it falls back when that side has no lanes) and `−0.15` per wall archer post covering a lane. After planning it reports `{sd, camp: [x, y]}` once.
- **Approach:** waypoints on the arc at radius `campDist`, in 30° steps from the arrival angle (:252-256).
- **GO** (replaces :286).
  - `ready = opening on the side ∨ every surviving ram and tower is done`.
  - `GO = ready ∧ (bombardT ≥ 30 s ∨ opening)`, forced at `breachWait`.
  - The ram starts when `ETA_tower ≤ ETA_ram + 2 s`. `ETA = remaining lane tiles / vEng`, where vEng is an EMA of the measured engine speed (initially 0.6 t/s).
- **Morale events** (F.morale): gate down +15, ramp down +10, new breach +10, engine lost −10, general dead −25.
- **Ready gate:** while `!towns.ready(sid)`, `G.tries` does not count. After 90 s not ready, `F.handBack = 1`, and liveCheck treats the group as out of range for 60 s. There is no self-retreat (:241).

---

## D. Hand-over contract (3a ↔ 3b)

### D.1 Who writes what

| | 3a writes, 3b reads | 3b writes, 3a applies |
|---|---|---|
| Strategy | goal, gs, ga, mission, target, state, `st`, `sd`, `bx`/`by` | never |
| March position | clock; it keeps running while live | `halt:1/0` only. 3a then emits `v = 0, phase 'halt', d0 = distAt(t), t0 = t` and, on resume, `v = march, t0 = t`. 3b never moves the clock forward or back. |
| Camp, siege or battle position | x, y | `camp: [x, y]` and `sd` once after siege planning; `bf` once after a field re-check |
| Numbers | n (merges, sally, stays) → `reconcile` | `dn` (deaths since the last report), `dl` (their roster indices), `gl` (guards killed, M4), `eng` |
| Siege progress | hrs, phase, dw, bp at hand-over | `phase` and `hrs` in each report. PHASE3A maps retreat → `lift`; `'bombard'` is removed. |
| Verdict | | `outcome` ∈ won / lost / withdrew / taken / lifted. It goes through the same functions as 3a: battles → `endBattle(W, L)`; taken → hostCapture's continuation; lifted → `liftSiege`. |
| Identity | roster via `n`, `n0`, `gd` | `gd` when the general dies; `dl` indices go into `H.ros.dead` |

### D.2 Liveness by engagement group (liveCheck, every 1 s)

**Groups:**
- (a) a single march, retreat or camp at its placed position;
- (b) a battle: both rows, at both row positions and `bx, by`;
- (c) a siege: its row, the town centre, any row in battle with it, and same-kingdom `wait` camps within 45 tiles of it.

**Distance** d is the minimum, over present players (`presentPlayers`: nobody above 5×), of the distance to any point of the group.

**Rules:**
- **In:** `!live ∧ d < WAR.live`, and for (c) also `towns.ready(target) ∨ (a player within 60 of the camp for ≥ 20 s)`. Every member gets `live: 1` in one pass, then `WF.sync` for each.
- **Out:** `live ∧ d > WAR.liveOut`, or `handBack`. Every member is dematerialized and its result applied, then `live: 0`. The clock is untouched, and `d0 = project(a.x)` (:830) is deleted.
- **While live:** `WF.sync(a)` each pass. It is a no-op when the kind and n match.
- **pending** survives only inside one pass. A pending force older than 5 s is dematerialized and its group returned to numbers.
- `goHome` no longer writes `live: 0` (:405). The next liveCheck decides.

### D.3 `WF.sync(a)`, `reshape` and `reconcile`

- **materialize** builds the force with `tag = a.id`.
  - Seed: `hash(world.seed, hash(k, 0x40000000 | num(id)))`. This fixes `+tag || 1` at warfare.js:118, which seeds every army the same.
  - Units come from `H.ros`, and `F.repDead = F.dead`.
  - Placement:
    - march/retreat: anchor at the clock point;
    - camp: x, y;
    - siege: `at = [x, y]`, the camp;
    - battle: both rows, each at its x, y, facing `bx, by`.
- **Roster roles (prefix-stable).**
  - Index 0 is the general when `m ≥ 6`; indices 1..E are `eng`.
  - The rest: `hash(seed, i) % 1000 < 1000·SHARE.archer/(1 − SHARE.eng)` → archer; else by `hash(seed, i ^ 0x55)` → sword or spear (SHARE.sword).
  - Growth appends new indices without changing old ones. In march and battle shapes, `eng` fight as infantry, as siegeAI.js:340 already does.
- **reshape(F, kind):** keep id, tag, units, live, dead, genDead, killed; set `morale = max(morale, 70)` unless genDead.
  - **→ siege:** siegeSetup at the row x, y. If `F.sg` exists and is suspended, resume the same plan, camp and engines.
  - **→ battle:** pair with the foe's force, materializing it in the same call if it is absent. Keep `F.sg` with `suspended = true`; siegeEnd is not called.
  - **→ march/camp:** `kind 'march'`.
    - Routers keep their flee orders and are retired.
    - A real lift calls `siegeEnd`, which strikes the camp (invariant 7).
  - **Cap change** (44 ↔ 56): live soldiers over the cap are retired.
- **reconcile(F, n):**
  - `n > F.n`: append units as reserves; fillRanks brings them from the rear.
  - `n < F.n`: mark gone the highest-index units that are not live and not the general, then live ones by `retire`.
- **retire(m):** walk to the nearest point out of view along the rear or route, and drop it when `!inAnyView` or after 60 s. A drop in view increments `W.stats.droppedInView`.
- **Debug forces and skirmish forces** (no army row) keep today's end-of-force drop, so BT5's `war.end` timing is unchanged.

### D.4 Reports

- `report` is sent every 2 s or on a phase change: `{dn, dl, gl, eng, phase, hrs?, halt?, camp?, sd?, bf?, gd?}`.
- **hostReport:**
  - `b.n = max(0, a.n − dn)` and `lost(k, dn)`;
  - for sieges, copy `phase` and `hrs`;
  - `gl` reduces `g<sid>.n` first, then `dw`, and calls `lost(owner, gl)`;
  - it never writes x, y except `camp` and `bf`.
- **dematerialize** returns `{dn, dl, eng, siege: {hrs, dw, bp, phase}, gd}`, all applied. A force that is `finishing` (siege held/retreat, battle rout/won) settles its outcome first.

### D.5 Halt

- **Trigger:** in a live march or retreat, ≥ `halt.share` of the living soldiers have a player foe, and `H.halt.cd` has passed. 3b reports `halt: 1`.
- **Effect:** 3a emits phase `halt` with v = 0, and the column turns to fight with `eng 6`.
- **Resume** on `halt: 0`, which 3b reports after `halt.quiet` 10 s with no player contact, or forced after `halt.max` 40 s. Then `cd = t + halt.cd` (60 s).
- **Off:** at > 5× nobody is live, so there is no halt.

---

## E. Milestones

**After every milestone:**
1. Run `node --check` on each touched file, then `npm run check`, then `git diff --stat`. npm run check does not catch syntax errors.
2. Scripted writes must use LF (`newline='\n'`).
3. Start a server with `python tools/serve.py <port>`, then run `node tools/headless/runsuite.mjs "http://localhost:<port>/tools/mp-test.html?run=<ids>" <out> <cdpPort>`.
4. Every new scenario ends with `t.checkDigest(H, G)`. In this section, "re-run X" means X must pass unchanged unless an edit is named.

**Harness additions** (tools/mp-test.js, M1 unless noted):
- `nearWar(t, P)`: smWar (:11939) with a **normal** player (pairCtx, no sim), `dbg.stop(true)`, a forced war. Returns `{s0, from, K0, kf}`.
- `dbg.launch(from, T, n, mission, opts = {})`: `opts.cmd`, `opts.goal`, `opts.mor` (M5).
- `dbg.stop(on | {plan, diplo, think})`: granular flags. `stop(true)` keeps today's meaning and also stops thinks.
- From M5: `dbg.think(id)`, `dbg.kthink(k)` (M6), `dbg.threat(k)` → `[[sid, Th, sev]]` (M6), `dbg.odds(idA, idB)` → `{ρ, PA, PB, supA, supB, TA, TB}`, `dbg.why(id)`.
- `game.warfare.stats.droppedInView`, `stats.morphs` (M2); `debug(id)` gains `stance`, `sec` (M7).

### M1: One clock, group liveness

- **Files and functions:**
  - realms.js:
    - `keepsMarching` (:771) is kept only as the escort label army.js reads;
    - `liveCheck` (:796-831): remove the freeze at :803-811 and the `d0 = project` at :830; add the group distance and pass;
    - `maintain` (:775-794): remove the freeze branch :784-787;
    - `simStep`: remove the live filters at :1085 and :1092, and skip rounds only when the battle group is live (:1114/:1117).
  - warfare.js:
    - `marchTick` (:750-775): the escorted branch (:753-762) becomes the only one; the anchor is on `posOf(a)`, and the stale `F.path` fallback at :764 is deleted;
    - `routeAhead` (:242-257): clipped at `stopAt` and refreshed when < 40 tiles remain;
    - `materialize` (:214-241): both battle sides in one call; pending only transient, with the 5 s timeout.
- **Risks:**
  - The AR escort tests now run the general path.
  - At 2–5× the soldiers lag their slots. Use the existing unstick: a soldier > 25 tiles from its slot and out of view is teleported.
  - The arrive → remat round trip remains until M2, which is acceptable.
- **Tests:**
  - **HO1 (live arrival).**
    - Setup: nearWar; `dbg.garrison(from, 400)`; `dbg.launch(from, s0, 120)`; the host stands 30 tiles off the road, 60 from s0.
    - Every 250 ms while live: `state === 'march' ⇒ v > 0`, and the anchor is within 2 tiles of `dbg.pos`.
    - It reaches `state 'siege'` within 200 s of going live, with `|row x, y − stopAt point| < 3`.
    - No soldier of kf is within `0.6·s.r` of the centre before force phase `assault`.
  - **HO2 (live meeting).** Two launches head-on on the nearWar road (60 vs 40, cmd 0), host 40 tiles from the midpoint.
    - Both rows reach `battle` with each other as foe within 60 s.
    - Both forces are `kind 'battle'` within 2 s of that.
    - No force is `pending` for longer than 1.5 s.
    - The battle resolves with news `won` within 300 s.
  - **HO3 (no teleport).** Follow a live column for 150 tiles, then teleport 400 away.
    - After `live: 0`, `|dbg.pos − last anchor advanced by v·Δt| < 4`, and n is preserved on both peers.
  - **HO4 (group).** Two cmd-0 armies 12 tiles apart on one road, at 100 and 135 tiles from the player.
    - Within 2 s of `battle`, both forces are live or neither is. News `won` within 300 s.
  - **HO5 (finishing is not cut).** A live siege in 3b's `retreat` (finishing) and a relief arriving: no battle while it finishes (3a `startBattle` refuses a finishing side; `materialize` never dematerializes a finishing foe), the siege ends by settle, the relief finds no siege.
  - HO1 and HO3 also assert on the soldiers (the anchor is `posOf` by construction): after a column's first 8 s, the median soldier-to-slot distance ≤ 3 in ≥ 90 % of the samples, and no soldier > 6 tiles off its slot for more than 30 s at a stretch (a column filing out through its town's streets stretches ~20 tiles for ~20 s, then closes up).
  - HO2 launches both armies on their own `dbg.launch` ways, between two places whose two ways are the same road (`sameWay`); the first carries engines, and a battle-force report keeps them (a battle / march force's spec carries `eng`).
- **Re-run:** SM5, SM6, BT8, BT9 (edit its `expected` text from "frozen" to "keeps marching"; the asserts stay), BT10, AR1-10, WR3, WR4 (edit: it picks two places whose two ways are the same road — `sameWay`. Since `passFor` each kingdom routes round the other's places, so its old pair went one by road and one across country, ≥ 56 tiles apart, and failed before M1 too).
- **Known limit (cmd 0):** armies sent at each other's places on different ways (passFor) do not meet; contact beyond `meet` is M6's (C.6, scout 40).

### M2: One identity: roster, morph, deltas, final verdicts, halt

- **Files and functions:**
  - warfare.js:
    - `rolesOf` → prefix-stable roster;
    - `newForce` (:113-133): tag and seed from the army;
    - new `sync`, `reshape`, `reconcile`, `retire`;
    - `report` deltas;
    - `dematerialize`/`finishForce` ordering (:259-287): remove `PHASE3A.retreat → 'bombard'`;
    - `spawnSpot` (:311-318): no in-view fallback for army forces; wait up to 4 s, then spawn behind the rear rank;
    - halt detection in `marchTick`.
  - realms.js:
    - delete `remat` and `maintain` (calls go to `WF.sync`);
    - `hostReport` (:702-712) with deltas, `gd` and `halt`;
    - `hostSettle` (:719-749) routes through `endBattle` and `liftSiege` (extracted from siegeHour's give-up);
    - `goHome` without `live: 0`;
    - `H.ros`, `H.halt`.
  - mut/realms.js: `gd`.
  - mut/warfare.js: check that `war.force` with the same id and a new kind updates the guest proxy in place.
- **Risks:**
  - Skirmish and debug forces keep their `newId` tags and drop behaviour.
  - `report({...F, phase: 'end'})` (:286) must not double-count dn.
  - Guest soldier codes: `camp = w<k>.a57.<letter><i>` must match `CODE`.
- **Tests:**
  - **HO5 (identity).** HO1's setup. Record `{nid → name, soldier.i}` of the live column 10 s before arrival.
    - 3 s after `kind 'siege'`: the same `F` object (`F.tag === a.id`); ≥ 85 % of the recorded nids alive with the same name and i; `stats.droppedInView === 0`; no `war.end` for that id in between.
  - **HO6 (deltas).** A live siege of 100 (cmd 0). A same-kingdom `dbg.launch` of 30 to the same target arrives and merges.
    - After two reports: `row.n ≥ 130 − deaths`.
    - Kill 5 attackers: row n drops by exactly 5, and `H.lost(k)` rises by 5.
  - **HO7 (verdict final).** BT6's setup on a 3a siege (kill 8 of 12 → retreat), then teleport 300 away.
    - Within 10 s the row is `retreat` or deleted; over 60 s it never shows `state 'siege'`.
  - **HO8 (battle → march morph).** HO2.
    - The winner's force is the same object with `kind 'march'` within 15 s of `won`, ≥ 80 % of its nids present, and `droppedInView === 0`.
  - **HO9 (halt).** The host hits a live column (kills 3 and keeps attacking).
    - Within 3 s the row has `v 0`, phase `halt`, on both peers.
    - With continuous attack, it resumes at ≤ 41 s, and there is no new halt for 60 s.
    - Once the host stops, it resumes ≤ 11 s after the last hit, with `d0` within 1 tile of the halt `d0`.
  - **HO10 (seed and roster).** Two armies of one kingdom, `a5` and `a6`, have different (role, name) lists.
    - Growing a roster from 40 to 60 keeps the roles of indices 0..39.
    - After save → load, a live re-materialize of a row with `gd 1` has no general.
- **Re-run:** BT5, BT6, BT9, BT10, AR1-10, SK1-7, WR9, SM5, SM6, HO1-4.

### M3: The battlefield: placement, clean start, timeout, relief at the camp

- **Files and functions:**
  - new `fieldsite.js`, and skirmish.js imports it;
  - realms.js: `startBattle` (:505-532) with `fieldAt`, `bx/by`, the siege geometry and the retirement of BSIDE; the `bf` apply in hostReport;
  - mut/realms.js: `bx`, `by`, and siegeIndex (:107-114) also indexes `state 'battle' ∧ phase.startsWith('siege/') ∧ target ≥ 0`;
  - warfare.js: `startBattle` (:191-207) deploys at the row x, y and starts in deploy (eng 0 while walking); `maxT` (:723); `rallyB` (:636); enemy general bonus; siege → battle reshape keeps `F.sg` (suspended);
  - siegeAI.js: `suspend`/`resume`; `siegeEnd` only on a real end.
- **Risks:**
  - SM6 reads whichever row logs `battle` first. Edit it to read the besieger row (`seen.battle` keyed by `a.id`); the 4-tile camp check stays.
  - WR4 positions now sit at ±17. WR4 asserts no position, so only its `expected` text changes.
- **Tests:**
  - **BF1 (open field).** HO2's setup, with a 10×10 block of `struct.add` walls on the default midpoint.
    - `openness` of the chosen strip ≥ 0.7; `|bx, by − midpoint| ≥ 8`.
  - **BF2 (clean start).** HO2.
    - Both forces' first phase is `deploy`; ≥ 95 % of the slots are on passable tiles.
    - No `onHurt` between them before either reaches `advance`.
    - Centroids are > 20 apart 2 s after both are in deploy.
  - **BF3 (timeout).** `WAR.battle.maxT = 20`. `warfare.startBattle` 30 vs 10, with the 10 inserted first, then the reverse.
    - The 10 side routs both times.
  - **BF4 (general).** 24 vs 24; kill A's general at 5 s.
    - A's morale drops ≥ 28 within one tick; `rallyB(A) === 0`; B gains +8 for 20 s.
  - **BF5 (relief at the camp).** A live siege of 150 (cmd 0) in phase bombard; a relief of 120 is launched.
    - The besieger row is within 4 tiles of the camp; the relief row is within 34 ± 3 tiles of it.
    - During the battle, every camp struct (`o.realm === k`) id still exists, and `F.sg.suspended`.
    - If the besieger wins, it is `kind 'siege'` again with the same camp ids and `plan.side`, and its phase is not `camp`.
  - **BF6 (siege index).** While the besieger of BF5 is in battle: `R.besieged(T)` is true, and a second relief arriving fights rather than garrisoning.
- **Re-run:** SM6 (edited), BT5, BT8, SK1-7, CB5, CB9, WR4, HO1-10.

### M4: Siege coherence: side, camp, approach, ready gate, verdict, GO, guard deltas

- **Files and functions:**
  - realms.js: `chooseSide`, `facing` with sd, `arrive` camp point; `siegeHour` uses `siegeVerdict`; `hostReport` applies `gl`, phase/hrs, and camp/sd; remove `A.live` at :849;
  - command.js (created now with `siegeVerdict` and `sideScore`);
  - siegeAI.js: `plan` (+4 sd, cover penalty, report); arc approach (:252-256); GO (:286) with ram/tower ETA; morale events; ready gate (:241); `siegeVerdict` every 10 s (:315);
  - warfare.js: `gl` counted in `onKilled` when the victim is a guard of the target place and the killer is in F;
  - mut/realms.js: `sd`.
- **Risks:**
  - CB7: `threatOn` must stay the plan's side, and it does.
  - BT1: the arc must stay beyond reach + 7.
  - WR5 asserts the camp "on the road": edit it to "within 30 tiles of the arrival road's end and `r + 14 ± 2` from the centre".
- **Tests:**
  - **SC1 (side in both layers).** BT10's setup. Pre-damage the north pieces (`siege.dmg` d 0.6 on three) before launching from the east.
    - `row.sd` = north.
    - Every `realm.wall` hit by numbers is on a piece whose normal dot north > 0.7.
    - Going live: `planWhy.side` is north.
    - After a hand-back and return, the camp is within 3 tiles of the first.
  - **SC2 (camp kept).** A live siege; the host leaves (live 0) and returns.
    - `F.sg.plan.side` and the camp are unchanged (≤ 3 tiles), and no `war.end` comes before the camp structs are rebuilt.
  - **SC3 (town not ready).** Test hook `game.towns._notReady = sid`.
    - No `retreat` phase for 120 s; after 90 s the row is `live: 0, state 'siege'`.
    - With the hook removed and the host near, it goes live and plans.
  - **SC4 (verdict parity).** Call `command.siegeVerdict` on a 12-case table (lift/storm/bombard boundaries).
    - It matches the expected outputs.
    - A live siege with `n/n0` forced to 0.35 lifts within 12 s, with news `lift` and the row `retreat`.
  - **SC5 (map follows).** A live assault: within 4 s of force phase `assault`, the row phase is `assault` on the guest.
  - **SC6 (guard deaths).** In a live siege, attackers kill 5 town guards (the debug kill with the soldier as killer).
    - `g<sid>.n + (dn − dw)` drops by 5 on both peers, and the owner's `H.lost` rises by 5.
  - **SC7 (GO).** BT2/BT3 setup on a stone castle, `buildK 0.05`, with a ram and a tower.
    - The assault starts only after both are done.
    - The ram's first gate blow and the tower's ramp drop are ≤ 8 s apart.
  - **SC8 (live relief).** Plan on for the defender only (H.noPlan per kingdom through `dbg.stop({plan})` plus the test hook `H.planOnly = K0`). A live siege of 80 on s0.
    - Within 2 plan ticks, an army with mission `relief` targets s0.
- **Re-run:** BT1-4, BT6, BT10, WR5 (edited), CB6-8, SG1-7, SK3, VL1-16, HO5-7, BF5.

### M5: Commander I: the per-army brain

- **Files and functions:**
  - command.js: `P`, `survive`, `odds`, `agr`, `takeScore`;
  - realms.js:
    - `armyThink` and the think pass in simStep (slot, H.wake, thinkCap, H.thinkQ, H.stats.think/thinkMs);
    - `depart` (C.3); `sendForce` sets `cmd: 1`, `nd`, goal take/gs, and picks contingents by distance to the muster;
    - `arrive` (C.4 rules 2, 3, 5, 6, 7; rule 1 comes in M6), `continueFrom`;
    - `battleRound` (atWar for everyone; cmd withdraw); `endBattle` (morale, pursuit, wake);
    - `hostCapture` continuation (C.8);
    - `plan` (:864): remove the daily noise, tie-break with `h01(seed, k, q)`;
    - peace recall in dayTick;
  - mut/realms.js: `cmd, goal, gs, ga, gt, why, mor, nd`, and the `defend` mission;
  - content/war.js: `WAR.cmd`;
  - optional mural "Exército" tab: a reason line from the PT-BR map `WHY_PT = {odds: 'recuou: inimigo forte demais', reinf: 'aguardando reforços', spent: 'exército desgastado', peace: 'paz assinada', cont: 'segue a campanha', goal: 'objetivo cumprido'}`.
- **Risks:**
  - WR2 (AI on) must still muster, then march as one.
  - WR12's frequency of wars is unaffected (diplomacy is untouched until M8).
  - Think cost during skips is bounded by thinkCap.
- **Tests** (numbers only: wrQuiet, players > 2500 tiles away, cmd 1 unless stated):
  - **CM1 (goal memory).** Plan on, diplomacy off, a forced war. Record the first campaign's gs.
    - Skip 3 × 8 h. While gs is unresolved, every cmd army of that kingdom with goal take keeps the same gs.
  - **CM2 (arrival re-check).** `dbg.launch(..., {cmd: 1})` of 60 on village V (σ ≈ 1.6). At mid-route, `dbg.garrison(V, 3×)`.
    - The army is never `siege` at V; it ends in `retreat` or march to another target, with `why 'odds'`.
  - **CM3 (continue).** 200 vs village V1 (garrison 4), with a weak V2 within 600 road tiles.
    - After capture, the V1 garrison equals the stay formula.
    - Within 2 game hours the same id is `march`, mission attack, target V2.
  - **CM4 (bloodied winner).** A (cmd, 100) has goal take castle C (σ 1.6) and meets B (cmd 0, 85) on its road.
    - After winning, A never reaches `siege` at C within 1 day.
  - **CM5 (muster cancel).** `dbg.attack` with contingents; delete the join rows (`realm.army del`).
    - After musterWait, the muster is merged home with `why 'odds'`, and there is no `march` news.
  - **CM6 (peace recall).** A cmd march mid-route and a cmd siege, then `dbg.peace`.
    - Both reach `retreat` within one think (≤ 1 game hour). A battle between the two sides ends at its next round.
  - **CM7 (save mid-campaign).** A `wait` camp plus a cmd march: save → load gives identical realmDigestRows (goal fields included).
    - After 1 more day the reloaded host continues the same goals.
  - **CM8 (gate).** `WAR.cmd.on = false`: WR4 and WR6 give their exact old numbers (the same winner, and a garrison of `round(n·0.5)`).
- **Re-run:** WR1-13, BT9, BT10, SM5, SM6, HO1-10.

### M6: Commander II: threats, contact, defence, relief

- **Files and functions:**
  - realms.js:
    - contact pass in simStep (C.6);
    - `kingdomDefend` in plan (C.9), with `keep(q)` in sendForce;
    - the `defend` arrival branch and the camp walk in placeArmy;
    - arrive rule 1; relief sizing and allies; sally at startBattle and return at endBattle;
    - besieger response in armyThink (C.8);
    - same-kingdom merge in meetings;
    - `st` set at startBattle: the defend, relief or siege side gets 'd';
  - mut/realms.js: `ec, st, sal`;
  - content/war.js.
- **Risks:**
  - More battles mean more 3a cost. Watch `H.stats` at 16 kingdoms.
  - The block point near water: holdPoint snaps to the nearest passable tile (the existing passability check) within 8 tiles, else falls back to `hold`.
- **Tests:**
  - **DF1 (evade, no oscillation).** A (cmd, 40) heads straight for B (cmd 0, 150) on one road.
    - A is in `retreat` with `why 'odds'` before the distance is < 10, and there is no `battle` news for A's kingdom within 1 day.
    - Over 12 h, A evades at most once, and never picks take while `t < ec`.
  - **DF2 (block).** E (cmd 0, 120) attacks our village Q (garrison 6); our castle within 600 road tiles has spare ≥ 250; then `dbg.kthink(K0)`.
    - Within 2 h, a `defend` row toward Q.
    - It camps phase `hold` within 5 tiles of holdPoint.
    - News `battle` comes before any `siege` news for Q; `dbg.odds` shows `TA = 1.15`.
  - **DF3 (relief and sally).** A siege S (cmd 0, 150) on our town T with garrison 60; kthink.
    - The relief's P ≥ `1.2·P(S) − powerOf(30)`.
    - At battle start, `sal === 30`, the T garrison has dropped by 30 and the relief n has risen by 30.
    - Afterwards the garrison gets `back` returned. Both peers are equal.
  - **DF4 (lift).** S (cmd, 100) with a relief (cmd 0, 260) inbound at ETA ≤ 3 h.
    - News `lift` and S in `retreat`; S is never `battle`.
  - **DF5 (stand).** S (cmd, 160) vs a relief of 80: S stays `siege` and its battle row has `st 'd'`.
  - **DF6 (keep).** Border castle B is threatened (sev ≥ 1) by E; `dbg.attack` from B's kingdom elsewhere.
    - B's garrison after the raise is ≥ `ceil(Th(B)/wallK)`.
  - **DF7 (ally).** A at war with B; C allied with A and at war with B; a siege by B on A's place; A has no spare.
    - C sends the relief, and it fights at the camp.
  - **DF8 (merge).** Two cmd armies of one kingdom with the same gs, 30 tiles apart: the first waits at the target, the second merges, and the siege starts with the summed n.
  - **CM9 (cost).** 16 kingdoms, all on, a 10-day skip.
    - `H.stats.sum/ticks < 1.2 ms`, `dayMs < 6 ms`, think `thinkMs` p95 < 0.3 ms.
    - Then 60 s at 1× near a siege: BT8's limits hold.
- **Re-run:** WR2, WR4, WR5, WR12, SM6, BT10, BF5, CM1-8.

### M7: Ground commanders: stance, volley, line, sections, cries

- **Files and functions:**
  - warfare.js: `battleTick` (:645-733), `orders`, `morale` (:627-641), sections and reserve, light front-rank separation, pursuit;
  - content/soldiers.js: `WAR.battle.volleyT 15, press 0.4, holdMax 25, secWaver 45`, and the PT-BR `CRIES` entries "Segurem a linha!", "Arqueiros, disparem!", "Reservas, avante!", "A ala esquerda vacila!", "A ala direita vacila!", "Avançar!";
  - `W.debug` gains stance and sec.
- **Risks:**
  - BT8 cost: stance runs every 2 s and separation only for engaged front ranks.
  - SK2 needs a rout within its timeout; hold vs hold breaks at 25 s.
- **Tests:**
  - **GC1 (defender holds).** A row-backed battle with `st 'd'` on B and r(B) ≈ 0.9: B's anchor moves < 3 tiles before A's clash.
  - **GC2 (volley).** A = 30 with archer share 0.5 (spec override), B = 30 with 0.1.
    - A's anchor holds 21–27 tiles from B's for ≥ 8 s, and > 10 arrows land before the first melee hit.
  - **GC3 (line holds).** 24 vs 24.
    - In the first 10 s of clash, ≥ 70 % of the infantry are within 5 tiles of `_slot`.
    - No hostile pair's centres are < 0.6 apart for > 1 s.
  - **GC4 (reserve).** 40 vs 40, and `dbg` sets A's left section morale to 35.
    - The reserve commits within 4 s toward that section's foe, and the guest receives `war.cry` "Reservas, avante!".
  - **GC5 (stand-off breaks).** Both sides with `st 'd'`: one side attacks within 26 s.
  - **GC6 (parity monitor, non-gating).** 60 vs 40, 5 seeds, by numbers (WR4 harness) and on the ground (HO2 harness).
    - It logs the winner and the loss %. It fails only if the winner differs in ≥ 3 of 5.
- **Re-run:** BT5, BT8, SK1-7, SM6, CB5, CB9, HO2, HO8, BF2-4.

### M8: Kingdom strategy: war goals, budget, declaration, peace

- **Files and functions:**
  - realms.js: `kingdomOffend` (replaces the attack loop :854-870); `sendForce` pool with maxRoute; dayTick declaration (:1005-1022) and peace (:985-1000) with C.10;
  - mut/realms.js: rel row `ga`/`gb`, the `realm.rel` args, and the new `realm.goal` op (doc, args, apply);
  - content/war.js;
  - all of it behind `WAR.cmd.strategy`.
- **Risks:**
  - WR12 frequency: homeRatio 0.7 and the stale-war breaker keep turnover. If WR12 fails, homeRatio goes to 0.5 before anything else changes.
  - Old saves without ga/gb load as −1, and the next kingdom plan picks a goal and emits `realm.goal`.
- **Tests:**
  - **KS1 (goal at declaration).** `dbg.declare(k, e)` (new, uses the real path).
    - `relInfo` has ga as a place of e reachable by `dbg.route`.
    - An infeasible pair (no reachable place) never declares.
  - **KS2 (budget).** k at war with two enemies with Σ spare ≈ 250: at most 2 active take campaigns, and the first is against the weaker enemy.
  - **KS3 (peace on goal).** After `dbg.capture(ga, k)`, at most 5 `dbg.day()` calls produce a truce whose `until = day + truceDays + 2·captures`.
    - Within 2 h, no cmd army of k targets a place of e.
  - **KS4 (declaration ratio).** A pair with `Q < 1.0` and no R.k0 never declares over 10 forced days of tension 99. The same pair with R.k0 and `Q ≥ 0.7` does.
  - **KS5 (save).** Rel rows with goals survive save → load (identical digest). A legacy save row without ga loads with ga = −1.
  - **KS6 (soak).** Thirty days, strategy on: ≥ 3 war pairs, R.k0 in one, wars ≤ cap + 1, ≥ 1 capture, CM9's cost limits.
- **Re-run:** WR1, WR2, WR8, WR9, WR12, CM1-9, DF1-8.

---

## F. Explicit non-goals (and the invariant changes made on purpose)

**Not in this plan:**
- Cavalry, flanking waypoints, full unit blocks with per-block morale, rally after rout, and replicated block state.
- Eight-sided or diagonal siege planning (lanes are built for the axis sides), ladders and mining.
- Defender sallies out of the gates onto engines, a live garrison force sized from `g<sid>.n`, defender morale and surrender, and changes to npc.js leashes or people.js. Only guard deaths are written back (M4).
- Attrition, supply, upkeep and `marchEng`.
- Fog of war and scouting: commanders have perfect information.
- Pursuit of retreating armies in 3a: invariant 4 stays.
- Battles with more than two sides, and allied joint or support sieges. Allies only relieve each other; an ally arriving at an ally's siege still retargets.
- Re-planning routes when relations change mid-march. Peace recall and the arrival re-check cover the visible cases.
- Peace terms beyond the status quo plus the truce length: no tribute, vassals or ceded untaken land.
- Persisting which faces died across a save or a host migration. Only `n`, `n0` and `gd` persist.
- Besieging player bases, and any change to the owner's fixed decisions (1.1 tiles/s, PT-BR text, civilians, death notices).

**Invariants changed deliberately:**
1. **Live marches no longer freeze.** Only explicit `halt` (capped at 40 s with a 60 s cooldown) and `wait` rows stop the clock. This follows the owner's "a fonte de verdade tem que começar no mundo de verdade".
2. **BSIDE 1.5 becomes `bx`/`by` with ±gap/2 deploy points.** The two-line invariant 5 is kept, and SM6's 4-tile camp check is kept for the besieger.
3. **PHASE3A retreat maps to lift, not bombard.** A ground verdict is final.
4. **A relief battle suspends the siege** (the camp and engines stand). A real lift still strikes the camp (invariant 7).
5. **Three rules change for cmd armies only:** capture leaves the stay formula instead of half; relief is sized at 1.2× minus the sally instead of 0.7×; contingents are picked by distance to the muster.

Everything else in diagnosis §4 is kept: WAR.meet 10, meetSiege 45, live 120/150, cap 80, the 45 % break, and the API names (dematerialize and materialize stay public; sync is added). `WAR.cmd.on = false` restores today's behaviour for every army.
