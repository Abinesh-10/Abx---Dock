// Touchpad: move, tap, two-finger tap (right click), two-finger scroll, pinch zoom, tap-and-hold drag,
// and the Windows precision-touchpad gestures: three/four fingers for Task View, desktop, app and desktop switching.
import { $, prefs, savePrefs, send, buzz, combo } from './core.js';

const el = $('#padSurface');
const glows = [$('#crossA'), $('#crossB')];
const tr = new Map();                       // touch id -> { x, y }
let moved = false, startT = 0, lastTapAt = 0, dragging = false;
let two = null;                             // two-finger session
let px = 0, py = 0, raf = 0;
let multi = null;                           // three- or four-finger session; stays until every finger is up

// ---- DPI: 800 DPI = 1 PC pixel per phone pixel; acceleration multiplies fast flicks ----
export const DPI_STEPS = [400, 800, 1200, 1600, 2400, 3200, 4800, 6400];
export function showDpi() {
  $('#dpiVal').textContent = prefs.dpi;
  $('#accelBtn').classList.toggle('on', prefs.accel);
  $('#accelBtn').setAttribute('aria-pressed', String(prefs.accel));
  $('#padSpeedLbl').textContent = `${prefs.dpi} DPI${prefs.accel ? ' · ACCEL' : ''}`;
}
function stepDpi(dir) {
  const i = DPI_STEPS.findIndex((v) => v >= prefs.dpi);
  const next = DPI_STEPS[Math.max(0, Math.min(DPI_STEPS.length - 1, (i < 0 ? DPI_STEPS.length - 1 : i) + dir))];
  if (next !== prefs.dpi) { prefs.dpi = next; savePrefs(); showDpi(); buzz(8); }
}
$('#dpiDown').addEventListener('click', () => stepDpi(-1));
$('#dpiUp').addEventListener('click', () => stepDpi(1));
$('#accelBtn').addEventListener('click', () => { prefs.accel = !prefs.accel; savePrefs(); showDpi(); buzz(8); });
showDpi();

const gainFor = (mag) => (prefs.dpi / 800) * (prefs.accel ? 1 + Math.min(mag, 40) / 14 : 1);

const dist = () => { const [a, b] = [...tr.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

function flush() {
  raf = 0;
  const sx = Math.trunc(px), sy = Math.trunc(py);
  if (sx || sy) { send({ t: 'mv', dx: sx, dy: sy }); px -= sx; py -= sy; }
}

function glow() {
  const r = el.getBoundingClientRect();
  glows.forEach((g, i) => {
    const t = [...tr.values()][i];
    g.classList.toggle('on', !!t);
    if (t) { g.style.left = t.x - r.left + 'px'; g.style.top = t.y - r.top + 'px'; }
  });
}

// ---- three and four fingers, as on a Windows laptop ----
// up: Task View · down: show desktop · 3 sideways: Alt+Tab switcher (keeps stepping while you slide, lets go on lift)
// 4 sideways: previous / next virtual desktop · 3-tap: search · 4-tap: notifications
const VK = { win: 91, alt: 18, shift: 16, ctrl: 17, tab: 9 };
const STEP = 70;                            // px of sideways travel per window in the switcher
const vkDown = (k) => send({ t: 'vk', k, s: 0 }), vkUp = (k) => send({ t: 'vk', k, s: 1 }), vkTap = (k) => send({ t: 'vk', k, s: 2 });
function centroidShift() {
  let dx = 0, dy = 0;
  for (const p of tr.values()) { dx += p.x - p.sx; dy += p.y - p.sy; }
  return { dx: dx / tr.size, dy: dy / tr.size };
}
function startMulti(now) {
  if (multi) { multi.n = Math.max(multi.n, tr.size); return; }
  two = null;
  if (dragging) { send({ t: 'btn', b: 'l', a: 'u' }); dragging = false; }
  for (const p of tr.values()) { p.sx = p.x; p.sy = p.y; }      // measure the swipe from here, not from the first finger
  multi = { n: tr.size, t: now, mode: null, steps: 0 };
}
function moveMulti() {
  const { dx, dy } = centroidShift();
  if (!multi.mode) {
    if (Math.hypot(dx, dy) < 34) return;
    if (Math.abs(dy) > Math.abs(dx)) {
      combo(dy < 0 ? [VK.win, VK.tab] : [VK.win, 68]);           // Win+Tab | Win+D
      multi.mode = 'done'; buzz(14);
    } else if (multi.n >= 4) {
      combo([VK.ctrl, VK.win, dx > 0 ? 39 : 37]);                // Ctrl+Win+→ | ←
      multi.mode = 'done'; buzz(14);
    } else {
      vkDown(VK.alt);
      if (dx < 0) { vkDown(VK.shift); vkTap(VK.tab); vkUp(VK.shift); } else vkTap(VK.tab);
      multi.mode = 'switch'; multi.base = dx; buzz(12);
    }
    return;
  }
  if (multi.mode === 'switch') {
    const want = Math.trunc((dx - multi.base) / STEP);
    while (multi.steps < want) { vkTap(VK.tab); multi.steps++; buzz(6); }
    while (multi.steps > want) { vkDown(VK.shift); vkTap(VK.tab); vkUp(VK.shift); multi.steps--; buzz(6); }
  }
}
function endMulti(now) {
  if (!multi) return;
  if (multi.mode === 'switch') vkUp(VK.alt);
  else if (!multi.mode && now - multi.t < 320) { combo(multi.n >= 4 ? [VK.win, 78] : [VK.win, 83]); buzz(12); }   // Win+N | Win+S
  multi.mode = 'done';
}
// Never leave Alt held on the PC if the gesture is interrupted.
function abortMulti() { if (multi?.mode === 'switch') vkUp(VK.alt); multi = null; }
addEventListener('visibilitychange', () => { if (document.hidden) abortMulti(); });

el.addEventListener('touchstart', (e) => {
  e.preventDefault();
  el.classList.add('used');
  for (const t of e.changedTouches) tr.set(t.identifier, { x: t.clientX, y: t.clientY, sx: t.clientX, sy: t.clientY });
  const now = Date.now();
  if (tr.size >= 3 || multi) { if (tr.size >= 3) startMulti(now); glow(); return; }
  if (tr.size === 1) {
    moved = false; startT = now;
    if (now - lastTapAt < 300) { dragging = true; send({ t: 'btn', b: 'l', a: 'd' }); buzz(14); }
  } else if (tr.size === 2) {
    two = { d0: dist(), moved: false, mode: null, t: now, acc: 0, accZ: 0 };
  }
  glow();
}, { passive: false });

el.addEventListener('touchmove', (e) => {
  e.preventDefault();
  if (multi) {
    for (const t of e.changedTouches) { const p = tr.get(t.identifier); if (p) { p.x = t.clientX; p.y = t.clientY; } }
    if (multi.mode !== 'done' && tr.size >= 3) moveMulti();
    glow(); return;
  }
  if (tr.size === 1) {
    const t = e.changedTouches[0], p = tr.get(t.identifier);
    if (!p) return;
    const dx = t.clientX - p.x, dy = t.clientY - p.y;
    p.x = t.clientX; p.y = t.clientY;
    if (Math.hypot(t.clientX - p.sx, t.clientY - p.sy) > 6) moved = true;
    const gain = gainFor(Math.hypot(dx, dy));
    px += dx * gain; py += dy * gain;
    if (!raf) raf = requestAnimationFrame(flush);
  } else if (tr.size === 2 && two) {
    const before = [...tr.values()].map((v) => ({ ...v }));
    for (const t of e.changedTouches) { const p = tr.get(t.identifier); if (p) { p.x = t.clientX; p.y = t.clientY; } }
    const after = [...tr.values()];
    const avgDy = (after[0].y - before[0].y + after[1].y - before[1].y) / 2;
    const dd = dist() - two.d0;
    const fromStart = Math.hypot(after[0].x - after[0].sx, after[0].y - after[0].sy);
    if (!two.mode && (Math.abs(dd) > 14 || fromStart > 10)) { two.mode = Math.abs(dd) > fromStart * 0.8 && Math.abs(dd) > 14 ? 'zoom' : 'scroll'; two.moved = true; }
    if (two.mode === 'scroll') {
      two.acc += (prefs.natural ? 1 : -1) * avgDy * 7;
      const s = Math.trunc(two.acc);
      if (s) { send({ t: 'wheel', d: s }); two.acc -= s; }
    } else if (two.mode === 'zoom') {
      const nd = dist(), step = nd - (two.last ?? two.d0);
      two.last = nd;
      two.accZ += step * 6;
      const z = Math.trunc(two.accZ);
      if (Math.abs(z) >= 12) { send({ t: 'zoom', d: z }); two.accZ -= z; }
    }
  }
  glow();
}, { passive: false });

function end(e) {
  e.preventDefault();
  const now = Date.now();
  if (multi) {
    if (multi.mode !== 'done') endMulti(now);
    for (const t of e.changedTouches) tr.delete(t.identifier);
    if (tr.size === 0) multi = null;
    moved = true; two = null;
    glow(); return;
  }
  if (tr.size === 1 && !moved && !dragging && now - startT < 250) {
    send({ t: 'btn', b: 'l', a: 'c' }); lastTapAt = now; buzz(8);
  }
  if (dragging && tr.size === 1) { send({ t: 'btn', b: 'l', a: 'u' }); dragging = false; lastTapAt = 0; }
  if (tr.size === 2 && two && !two.moved && now - two.t < 300) { send({ t: 'btn', b: 'r', a: 'c' }); buzz(10); }
  for (const t of e.changedTouches) tr.delete(t.identifier);
  if (tr.size < 2) two = null;
  if (tr.size === 1) { moved = true; }          // finger left over after a two-finger gesture: don't tap
  glow();
}
el.addEventListener('touchend', end, { passive: false });
el.addEventListener('touchcancel', (e) => { abortMulti(); tr.clear(); two = null; if (dragging) { send({ t: 'btn', b: 'l', a: 'u' }); dragging = false; } glow(); }, { passive: false });

// explicit buttons (hold to drag/select)
for (const [id, b] of [['#btnL', 'l'], ['#btnM', 'm'], ['#btnR', 'r']]) {
  const btn = $(id);
  btn.addEventListener('pointerdown', (e) => { btn.setPointerCapture(e.pointerId); send({ t: 'btn', b, a: 'd' }); buzz(10); });
  const up = () => send({ t: 'btn', b, a: 'u' });
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', up);
}
