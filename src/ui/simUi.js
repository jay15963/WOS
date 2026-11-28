// The simulation's screens (docs/SIMULACAO.md): the bar on top (the speed — the host's buttons, the date, who you are) and the
// WORLD MAP view: the whole screen is the planet's map (ui/minimap.js, the kingdoms, roads, places, armies, sieges, battles),
// zoomed with the wheel, dragged to pan. Zooming in past the gameplay view's farthest field of view goes to the gameplay view
// there (a spectator flies to it; someone in a body goes back to it); zooming out past the gameplay's farthest zoom comes back
// here (game/game.js stepZoom → game/sim.js zoomReq). Above 5x only the map (the host's buttons: 10x, 50x, 100x there, and
// only with nobody in a body). Under the map nothing of the world is drawn (game.sim.noRender: main.js).

import { SPEEDS, PLAY_MAX } from '../game/sim.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CSS = `
#simmap { position: fixed; inset: 0; width: 100vw; height: 100vh; display: none; background: #1d120a; touch-action: none; cursor: grab; }
#simmap.drag { cursor: grabbing; }
body.sim-map #simmap { display: block; }
body.sim-map #hud > *:not(.errs):not(.feed):not(.banner) { visibility: hidden !important; }
body.sim-map #joystick { visibility: hidden !important; }
body.sim-ghost #hud #pf, body.sim-ghost #hud #quick, body.sim-ghost #hud #status, body.sim-ghost #hud .hotbar, body.sim-ghost #hud .tf,
body.sim-ghost #hud .ab-atk, body.sim-ghost #hud .ab-s, body.sim-ghost #hud .castbar { visibility: hidden !important; }
#simbar { position: fixed; top: 8px; left: 50%; transform: translateX(-50%); z-index: 30; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: center;
  max-width: calc(100vw - 24px); padding: 6px 10px; border-radius: 10px; background: rgba(36, 22, 13, 0.88); color: #f6ead0; border: 2px solid #24160d;
  box-shadow: 0 3px 0 rgba(0,0,0,.35); font: 700 13px/1.15 "Barlow Condensed", "Segoe UI", system-ui, sans-serif; pointer-events: auto; user-select: none; }
#simbar .sb-t { letter-spacing: 1px; color: #f0c24a; font-weight: 800; }
#simbar .sb-d { color: #e9dcc0; font-weight: 600; white-space: nowrap; }
#simbar .sb-sp { display: flex; gap: 3px; }
#simbar .sb-sp button { min-width: 38px; padding: 4px 6px; border-radius: 6px; border: 1.5px solid #6a4a2c; background: #3a2616; color: #f6ead0; font: inherit; cursor: pointer; }
#simbar .sb-sp button.on { background: #f0c24a; color: #24160d; border-color: #f0c24a; }
#simbar .sb-sp button:disabled { opacity: .38; cursor: not-allowed; }
#simbar .sb-sp button.fast { border-style: dashed; }
#simbar .sb-who { color: #bfe3c0; white-space: nowrap; }
#simbar .sb-x { padding: 4px 8px; border-radius: 6px; border: 1.5px solid #ec5a4c; background: #5a1e16; color: #ffe7df; font: inherit; cursor: pointer; }
#simhint { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 30; padding: 5px 10px; border-radius: 8px; background: rgba(36,22,13,.78);
  color: #f6ead0; font: 600 13px/1.2 "Barlow Condensed", "Segoe UI", system-ui, sans-serif; pointer-events: none; text-align: center; max-width: calc(100vw - 24px); }
#simbar .sb-map { padding: 4px 9px; border-radius: 6px; border: 1.5px solid #6fae72; background: #1f3a22; color: #dff3dc; font: inherit; cursor: pointer; }
#simzoom { position: fixed; right: max(10px, env(safe-area-inset-right)); bottom: calc(64px + env(safe-area-inset-bottom)); z-index: 30; display: none; flex-direction: column; gap: 8px; }
body.sim-map #simzoom { display: flex; }
#simzoom button { width: 46px; height: 46px; border-radius: 12px; border: 2px solid #24160d; background: rgba(58, 38, 22, 0.92); color: #f6ead0;
  font: 800 26px/1 "Barlow Condensed", "Segoe UI", system-ui, sans-serif; box-shadow: 0 3px 0 rgba(0,0,0,.35); cursor: pointer; touch-action: manipulation; user-select: none; }
#simzoom button:active { transform: translateY(2px); box-shadow: 0 1px 0 rgba(0,0,0,.35); }
#simhint { bottom: calc(14px + env(safe-area-inset-bottom)); }
body.sim-on .wos-notes { padding-top: max(calc(var(--simbar-b, 0px) + 10px), calc(10px + env(safe-area-inset-top, 0px))); } /* (the notices under the bar when it is on top: ui/notify.js) */
body:not(.sim-map) #simhint { bottom: calc(150px + env(safe-area-inset-bottom)); }
@media (max-height: 500px) and (min-width: 701px) { /* (a phone lying down: the bar on one line) */
  #simbar { top: max(4px, env(safe-area-inset-top)); flex-wrap: nowrap; gap: 6px; padding: 3px 6px; font-size: 12px; max-width: calc(100vw - 12px); }
  #simbar .sb-t { display: none; }
  #simbar .sb-sp button { min-width: 30px; padding: 4px 4px; touch-action: manipulation; }
  #simbar .sb-x, #simbar .sb-map { padding: 4px 7px; touch-action: manipulation; }
  #simzoom { bottom: calc(40px + env(safe-area-inset-bottom)); }
  #simzoom button { width: 42px; height: 42px; }
  body:not(.sim-map) #simbar .sb-date { display: none; } /* (the minimap shows the date and the hour) */
}
@media (max-width: 700px) {
  #simbar { top: max(4px, env(safe-area-inset-top)); gap: 4px 6px; padding: 4px 6px; font-size: 12px; max-width: calc(100vw - 12px); }
  #simbar .sb-t, body:not(.sim-map) #simbar .sb-date { display: none; }
  #simbar .sb-sp { order: 5; width: 100%; justify-content: center; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; }
  #simbar .sb-sp button { min-width: 0; flex: 1 1 0; padding: 6px 2px; touch-action: manipulation; }
  #simbar .sb-x, #simbar .sb-map { padding: 5px 8px; touch-action: manipulation; }
  #simhint { font-size: 12px; padding: 4px 8px; max-width: calc(100vw - 80px); }
}
`;

export function installSimUI(game) {
  const S = game.sim;
  if (!S) return { sync: 'cosmetic', update() {} };
  const st = document.createElement('style');
  st.textContent = CSS;
  document.head.appendChild(st);
  document.body.classList.add('sim-on');
  // the map canvas (under the HUD: its notices stay on top)
  const cv = document.createElement('canvas');
  cv.id = 'simmap';
  const hud = document.getElementById('hud');
  document.body.insertBefore(cv, hud || null);
  const bar = document.createElement('div');
  bar.id = 'simbar';
  document.body.appendChild(bar);
  const hint = document.createElement('div');
  hint.id = 'simhint';
  document.body.appendChild(hint);
  const zb = document.createElement('div');
  zb.id = 'simzoom';
  zb.innerHTML = '<button data-z="in" aria-label="Aproximar">+</button><button data-z="out" aria-label="Afastar">&minus;</button>';
  document.body.appendChild(zb);
  const touchy = () => !!game.input?.isTouch || matchMedia('(pointer: coarse)').matches;

  const mini = () => game.ui?.minimap || null;
  const playSpan = () => (game.R?.cssW || innerWidth) / game.zoomMin(); // (the tiles across the gameplay view at its farthest zoom)
  let drawT = 0, barKey = '', hintKey = '', notesB = '', placeT = 0, placeKey = '';

  // ---------- the map view ----------
  const center = (x, y, span) => {
    const m = mini();
    if (!m) return;
    const H = game.world.H, half = (span * ((cv.clientHeight || innerHeight) / (cv.clientWidth || innerWidth))) / 2; // (never past the poles)
    m.view = { cx: game.world.wrap ? game.world.wrapPos(x) : x, cy: half * 2 >= H ? H / 2 : Math.max(half, Math.min(H - half, y)), span };
  };
  const at = (e) => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const rect = () => { const m = mini(), W = cv.clientWidth || innerWidth, H = cv.clientHeight || innerHeight, r = m?.mapRect(true) || { cx: game.player.x, cy: game.player.y, span: 512 }; return { W, H, r, sw: r.span, sh: r.span * (H / W) }; };
  const toWorld = (px, py) => { const { W, H, r, sw, sh } = rect(); return [r.cx - sw / 2 + (px / W) * sw, r.cy - sh / 2 + (py / H) * sh]; };
  function enterMap(span = playSpan() * 1.3) {
    center(game.cam.x, game.cam.y, span);
    S.noRender = true;
    document.body.classList.add('sim-map');
    drawT = 0;
  }
  // into the gameplay view at (x, y): a spectator flies there; someone in a body goes back to it
  function toPlay(x, y) {
    if (S.speed > PLAY_MAX) { game.events.emit('error', { text: `A ${S.speed}x só no mapa: diminua para ${PLAY_MAX}x ou menos` }); return false; }
    const p = game.player;
    if (p.ghost && Number.isFinite(x)) { p.x = game.world.wrap ? game.world.wrapPos(x) : x; p.y = Math.max(1, Math.min(game.world.H - 2, y)); game.cam.x = p.x; game.cam.y = p.y; }
    const c = game.cam, zm = game.zoomMin(); c.zoomK = zm / game.defaultZoom(); c.zoom = zm; // (the farthest gameplay zoom: the map zoomed in carries on)
    S.setView('play');
    return true;
  }
  function leaveMap() { S.noRender = false; document.body.classList.remove('sim-map'); }
  game.events.on('sim', (d) => {
    if (d.type === 'view') {
      if (d.view === 'map') { enterMap(); if (d.forced) game.events.emit('toast', { text: `Velocidade acima de ${PLAY_MAX}x: visão do mapa`, kind: 'info' }); }
      else leaveMap();
    }
    if (d.type === 'speed') game.events.emit('toast', { text: `Simulação a ${d.speed}x`, kind: 'info' });
    // (the bar follows its own key: the speed, the view, who is in a body — the host's state every 3 s rebuilds nothing)
  });
  // zoom the map by k around the screen point (px, py) (k < 1: closer); closer than the gameplay's field of view → the
  // gameplay view there (the wheel, a pinch, the + button)
  function zoomAt(k, px, py) {
    const m = mini();
    if (!m || !(k > 0)) return;
    const [wx, wy] = toWorld(px, py), r = m.mapRect(true);
    const span = Math.max(playSpan() * 0.9, Math.min(game.world.W, r.span * k));
    if (k < 1 && span < playSpan() * 1.12) {
      const f = 1 - playSpan() / r.span, cx = r.cx + (wx - r.cx) * f, cy = r.cy + (wy - r.cy) * f;
      if (toPlay(cx, cy)) return;
      center(r.cx, r.cy, playSpan() * 1.12); drawT = 0; return;
    }
    const f = 1 - span / r.span;
    center(r.cx + (wx - r.cx) * f, r.cy + (wy - r.cy) * f, span);
    drawT = 0;
  }
  // wheel (a mouse: steps; a trackpad: many small deltas — by magnitude, as engine/input.js)
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    let d = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    if (e.ctrlKey) d *= 2.5; // (a trackpad pinch arrives as ctrl+wheel)
    zoomAt(Math.exp(Math.max(-0.3, Math.min(0.3, d * 0.0016))), ...at(e));
  }, { passive: false });
  // the + / − buttons: around the middle of the screen
  zb.querySelectorAll('[data-z]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    zoomAt(b.dataset.z === 'in' ? 1 / 1.5 : 1.5, (cv.clientWidth || innerWidth) / 2, (cv.clientHeight || innerHeight) / 2);
  }));
  // pointers: one drags (pan), two pinch (zoom around their middle, which also pans); a double tap / double click goes to
  // the gameplay view there
  const pts = new Map();
  let pinch = null, lastTap = null;
  const two = () => { const [p, q] = [...pts.values()]; return { d: Math.hypot(p.x - q.x, p.y - q.y), x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }; };
  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const [x, y] = at(e);
    pts.set(e.pointerId, { x, y, sx: x, sy: y, t: performance.now(), multi: false });
    if (pts.size > 1) for (const q of pts.values()) q.multi = true;
    pinch = pts.size === 2 ? two() : null;
    cv.classList.add('drag');
    try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  cv.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const [x, y] = at(e), ox = p.x, oy = p.y;
    p.x = x; p.y = y;
    if (pts.size >= 2) {
      const g = two();
      if (pinch && pinch.d > 0 && g.d > 0) {
        // pan by the middle's move, then zoom around it
        const { W, r } = rect(), kk = r.span / W;
        center(r.cx - (g.x - pinch.x) * kk, r.cy - (g.y - pinch.y) * kk, r.span);
        const k = pinch.d / g.d;
        pinch = g;
        if (Math.abs(k - 1) > 0.001) zoomAt(k, g.x, g.y);
      } else pinch = g;
      drawT = 0;
      return;
    }
    const { W, r } = rect(), k = r.span / W;
    center(r.cx - (x - ox) * k, r.cy - (y - oy) * k, r.span);
    drawT = 0;
  });
  const end = (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    pts.delete(e.pointerId);
    pinch = pts.size === 2 ? two() : null;
    if (!pts.size) cv.classList.remove('drag');
    if (e.type !== 'pointerup' || p.multi || S.view !== 'map') return;
    // a tap (barely moved, short): two in a row close together → the gameplay view there
    const now = performance.now();
    if (Math.hypot(p.x - p.sx, p.y - p.sy) > 12 || now - p.t > 400) { lastTap = null; return; }
    if (lastTap && now - lastTap.t < 380 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 36) { lastTap = null; toPlay(...toWorld(p.x, p.y)); return; }
    lastTap = { x: p.x, y: p.y, t: now };
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', (e) => e.preventDefault()); // (the double tap / click above: never the browser's own)

  function drawMap() {
    const m = mini();
    if (!m) return;
    const dpr = Math.min(2, devicePixelRatio || 1), W = cv.clientWidth || innerWidth, H = cv.clientHeight || innerHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!game.ui.warLayer) game.ui.warLayer = true; // (the wars on the map: armies, sieges, battles — ui/warMap.js)
    m.draw(ctx, W, H, 0, true);
  }

  // ---------- the bar ----------
  // where it goes: on the map, at the top in the middle; in the gameplay view, between the HUD's corners (the portrait on the
  // left, the minimap on the right) when it fits there, else under them (a narrow phone). The notices (ui/notify.js) then
  // start under the bar when it is at the top.
  function placeBar() {
    let key = 'top';
    if (S.view !== 'map') {
      const hud = document.getElementById('hud'), rc = (c) => { const e = hud?.querySelector(':scope > .' + c); const b = e?.getBoundingClientRect(); return b && b.width > 0 ? b : null; };
      const L = rc('tl'), R = rc('tr'), W = innerWidth, lft = L ? L.right + 6 : 6, rgt = R ? R.left - 6 : W - 6;
      const need = Math.min(bar.scrollWidth, 460);
      if (rgt - lft >= Math.min(need, 300)) key = `gap|${Math.round(lft)}|${Math.round(rgt)}`;
      else key = `below|${Math.round(Math.max(L?.bottom || 0, R?.bottom || 0) + 6)}`;
    }
    if (key !== placeKey) {
      placeKey = key;
      const [k, a, b] = key.split('|');
      const st = bar.style;
      if (k === 'gap') { st.left = `${(+a + +b) / 2}px`; st.maxWidth = `${+b - +a}px`; st.top = ''; st.flexWrap = 'wrap'; }
      else if (k === 'below') { st.left = ''; st.maxWidth = ''; st.top = `${a}px`; st.flexWrap = ''; }
      else { st.left = ''; st.maxWidth = ''; st.top = ''; st.flexWrap = ''; }
    }
    const br = bar.getBoundingClientRect(), nb = br.top < 100 ? Math.round(br.bottom) + 'px' : '0px';
    if (nb !== notesB) { notesB = nb; document.documentElement.style.setProperty('--simbar-b', nb); }
  }
  // the bar's buttons are rebuilt only when what they show changes (the speed, the view, who is in a body) — never with the
  // clock: at 50x / 100x the hour moves every frame, and a button replaced under the finger between press and release
  // loses its click; the date is only its text
  let dateEl = null, dateTxt = '';
  bar.addEventListener('click', (e) => {
    const b = e.target.closest?.('button');
    if (!b || b.disabled || !bar.contains(b)) return;
    if (b.dataset.sp) S.setSpeed(+b.dataset.sp);
    else if (b.dataset.a === 'leave') S.leave();
    else if (b.dataset.a === 'map') S.setView('map');
  });
  function renderBar() {
    const host = game.net.role !== 'guest', p = game.player, map = S.view === 'map', any = S.who.size;
    const list = map ? SPEEDS : SPEEDS.filter((s) => s <= PLAY_MAX);
    const key = [S.speed, S.view, any, p.ghost ? 1 : 0, S.body?.name || '', S.body?.level || p.level, host ? 1 : 0].join('|');
    if (key !== barKey) {
      barKey = key;
      const why = (s) => (!host ? 'Só o anfitrião muda a velocidade' : s > PLAY_MAX && any ? `${any} jogador(es) num corpo: no máximo ${PLAY_MAX}x` : '');
      const btns = list.map((s) => `<button data-sp="${s}" class="${s === S.speed ? 'on' : ''}${s > PLAY_MAX ? ' fast' : ''}" ${why(s) ? `disabled title="${esc(why(s))}"` : ''}>${s}x</button>`).join('');
      const who = p.ghost ? `<span class="sb-who">Espectador</span>` : `<span class="sb-who">Você é ${esc(S.body?.full || S.body?.name || '')} · ${esc(S.body?.role || '')} nv ${S.body?.level || p.level}</span><button class="sb-x" data-a="leave">Sair do corpo</button>`;
      const others = any ? `<span class="sb-d">${any} num corpo</span>` : '';
      const toMap = map ? '' : `<button class="sb-map" data-a="map">Mapa</button>`;
      bar.innerHTML = `<span class="sb-t">SIMULAÇÃO</span><span class="sb-d sb-date"></span>${toMap}<span class="sb-sp">${btns}</span>${who}${others}`;
      dateEl = bar.querySelector('.sb-date');
      dateTxt = '';
    }
    const d = game.env.clockString?.() || '';
    if (d !== dateTxt && dateEl) { dateTxt = d; dateEl.textContent = d; }
  }
  function renderHint() {
    const p = game.player, map = S.view === 'map', tch = touchy();
    const t = map
      ? (S.speed > PLAY_MAX ? (tch ? `A ${S.speed}x só no mapa · pince ou + / − para aproximar · arraste para mover` : `A ${S.speed}x só no mapa · role / arraste para olhar`)
        : tch ? 'Pince ou + para aproximar até a visão do jogo · arraste para mover · toque duas vezes: ir para lá'
          : 'Role ou + para aproximar até a visão do jogo · arraste para mover · duplo clique: ir para lá')
      : p.ghost ? (tch ? 'Espectador · o joystick voa · toque numa pessoa para possuí-la · pince para longe ou Mapa: o mapa'
        : 'Espectador · WASD voa · clique numa pessoa (morador, guarda, soldado, saqueador) para possuí-la · role para longe ou Mapa: o mapa') : '';
    if (t === hintKey) return;
    hintKey = t;
    hint.textContent = t;
    hint.style.display = t ? '' : 'none';
  }

  // the first view: the world map over the start, the kingdoms around it
  enterMap(4200);
  return {
    sync: 'cosmetic',
    update(g, dt) {
      document.body.classList.toggle('sim-ghost', !!g.player.ghost);
      renderBar();
      renderHint();
      placeT -= dt;
      if (placeT <= 0) { placeT = 0.25; placeBar(); }
      if (S.view === 'map') {
        drawT -= dt;
        if (drawT <= 0) { drawT = S.speed > 10 ? 0.1 : 0.08; drawMap(); }
      }
    },
  };
}
