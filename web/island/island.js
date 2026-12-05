// AbxDock notch. The page is drawn by the GPU compositor at the display's refresh rate; every size change rides a
// spring stepped once per frame (so at 165 Hz it is stepped 165 times a second), and content cross-fades on top.
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const post = (m) => window.chrome?.webview?.postMessage(m);
const root = document.documentElement, notch = $('#notch');
const SURFACE_W = 860, EAR = 7;

// The page must never be scrolled: focusing a field or dropping a file can nudge an overflow:hidden box, which pushes the whole
// island up out of its window. Anything that scrolls by itself is put back at once, and the host can ask for a repaint after
// the screen locks, sleeps or changes (the GPU can drop the island's text and emoji then).
const NO_SCROLL = 'html, body, #notch, #notch .body, .v';
document.addEventListener('scroll', (e) => {
  const t = e.target === document ? document.scrollingElement : e.target;
  if (t && t.matches?.(NO_SCROLL) && (t.scrollTop || t.scrollLeft)) { t.scrollTop = 0; t.scrollLeft = 0; }
}, true);
window.__heal = (quiet) => {
  for (const el of document.querySelectorAll(NO_SCROLL)) { el.scrollTop = 0; el.scrollLeft = 0; }
  const n = document.getElementById('notch');
  if (n && !quiet) { n.style.display = 'none'; void n.offsetHeight; n.style.display = ''; }
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) window.__heal(); });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ------------------------------------------------------------------ state
const S = {
  now: { active: false }, nowAt: 0, lastPlaying: 0, lyrics: null, lyricIdx: -1,
  battery: { present: false, level: 100, plugged: false }, pbat: null, vol: { level: 0, muted: false }, bright: 0,
  phones: 0, phoneName: '', todos: [], rec: { on: false, started: 0 }, tray: [], sel: new Set(),
  prefs: { music: true, calendar: true, mirror: true, stats: true, size: 'm', hud: true, notify: true, fullscreen: true, todo: true, linked: 0, notifyOk: true },
  cal: { events: [], source: '', linked: 0, loaded: false }, day: 0, inbox: [], unread: 0, artAcc: '#f2f1ec',
};
const alarms = [];                       // to-dos that are ringing: { id, text, due, kind }
let budsPop = null;                       // { until }: the earbuds that just connected, shown for a few seconds
let todoPop = null;                       // { id, until }: the to-do being shown for a few seconds
let view = 'idle', open = false, tab = 'nook', hud = null, notice = null, toast = null, dragging = null, lastZone = '';

// ------------------------------------------------------------------ springs
class Spring {
  constructor(v) { this.x = v; this.v = 0; this.t = v; }
  step(dt, k, z) { const c = 2 * Math.sqrt(k) * z; this.v += (-k * (this.x - this.t) - c * this.v) * dt; this.x += this.v * dt; }
  // Within a quarter pixel and nearly still is invisible: land exactly and stop, so the loop ends as soon as motion does.
  get done() {
    if (Math.abs(this.x - this.t) < 0.25 && Math.abs(this.v) < 4) { this.x = this.t; this.v = 0; return true; }
    return false;
  }
}
const W = new Spring(180), H = new Spring(28), R = new Spring(11);
const SHAPE = {
  idle: [180, 28, 11], buds: [440, 244, 44], alarm: [452, 72, 26], todo: [260, 28, 11], music: [292, 28, 11], rec: [236, 28, 11], hud: [344, 58, 24], notice: [300, 28, 11], toast: [432, 80, 26], near: [452, 80, 28], open: [664, 216, 34],
};
const OPEN_H = { nook: 216, tray: 216, todo: 216, inbox: 216, settings: 172, apps: 216 };
let zoom = 1;

let raf = 0, last = 0, hitSent = '';
function kick() { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } }
// iOS-style springs, given as response (seconds per oscillation) and damping, like SwiftUI's .spring().
// Opening: response .34 s with a whisper of overshoot (~1%); closing: response .26 s, critically damped.
const spring = (response) => (2 * Math.PI / response) ** 2;
const OPEN_K = spring(0.34), OPEN_Z = 0.82, CLOSE_K = spring(0.26), CLOSE_Z = 1;
const body = $('.body', notch);
function frame(t) {
  raf = 0;
  const dt = last ? Math.min(1 / 30, (t - last) / 1000) : 1 / 165;
  last = t;
  const opening = H.t > H.x || W.t > W.x;
  const k = opening ? OPEN_K : CLOSE_K, z = opening ? OPEN_Z : CLOSE_Z;
  W.step(dt, k, z); H.step(dt, k, z); R.step(dt, k, 1);
  const still = [W.done, H.done, R.done].every(Boolean);     // checked first: lands exactly on target before drawing
  // The only per-frame writes: the black shape's size and corners. No page-wide style changes, no layout inside.
  notch.style.width = W.x.toFixed(2) + 'px';
  place();
  notch.style.height = Math.max(0, H.x).toFixed(2) + 'px';
  const r = Math.max(0, Math.min(R.x, H.x / 2)).toFixed(2);
  body.style.borderRadius = `0 0 ${r}px ${r}px`;
  sendHit();
  if (!still) raf = requestAnimationFrame(frame);
}
// Centred on whole device pixels (zoom scales what's set here, so the offset is divided back out).
function place() {
  const dpr = devicePixelRatio || 1;
  const left = Math.round((SURFACE_W - W.x * zoom) / 2 * dpr) / dpr;
  notch.style.left = (left / zoom).toFixed(4) + 'px';
}
// Tell the host where the notch is, so the window is click-through everywhere else.
function sendHit(force) {
  const w = (Math.max(W.x, W.t) + EAR * 2) * zoom, h = Math.max(H.x, H.t) * zoom;
  const key = `${Math.round(w)}x${Math.round(h)}`;
  if (key === hitSent && !force) return;
  hitSent = key;
  post({ t: 'hit', x: SURFACE_W / 2 - w / 2, y: 0, w, h: h + 2 });
}

// ------------------------------------------------------------------ alarms (the PC decides when; this shows and answers)
function showAlarm() {
  const a = alarms[0];
  if (!a) return;
  const el = $('.v-alarm');
  el.classList.toggle('missed', a.kind === 'missed');
  $('.al-t').textContent = a.text;
  const when = clock(a.due);
  $('.al-s').textContent = (a.kind === 'missed' ? `Missed · was due ${when}` : a.kind === 'still' ? `Snooze over · ${when}` : `Now · ${when}`) + (alarms.length > 1 ? `  +${alarms.length - 1} more` : '');
}
function answerAlarm(act, min) {
  const a = alarms.shift();
  if (!a) return;
  post({ t: 'todo-act', id: a.id, a: act, min });
  if (act === 'done') { S.todos = S.todos.filter((x) => x.id !== a.id); renderTodos(); }
  showAlarm(); refresh();
}
$('.al-done').addEventListener('click', () => answerAlarm('done'));
$('.al-snz').addEventListener('click', () => answerAlarm('snooze', 10));

// ------------------------------------------------------------------ choosing what to show
function pick() {
  const now = Date.now();
  const onCall = !!(toast && now < toast.until && toast.call);
  // An alarm outranks everything, even an open notch. Except a ringing call: that lasts under a minute and would lose
  // its Answer and Decline, while the alarm waits underneath and comes back the moment the ringing is over.
  if (alarms.length && !(onCall && !toast.since)) return 'alarm';
  if (open) return 'open';
  if (onCall) return 'toast';
  if (drop && now < drop.until) return 'near';                      // a phone was just brought close
  // moving the sound to the buds also changes the volume, so the volume bar waits for the hello to be seen first
  if (budsPop && now < budsPop.until && !(hud && now < hud.until && now > budsPop.until - 3500)) return 'buds';
  if (hud && now < hud.until) return 'hud';
  if (toast && now < toast.until) return 'toast';
  if (notice && now < notice.until) return 'notice';
  if (S.prefs.todo && todoPop && now < todoPop.until) return 'todo';
  if (S.rec.on) return 'rec';
  if (S.prefs.music && S.now.active && (S.now.playing || now - S.lastPlaying < 30000)) return 'music';
  return 'idle';
}
function refresh() {
  const v = pick();
  if (v !== view) {
    view = v;
    $$('.v').forEach((el) => el.classList.toggle('on', el.classList.contains('v-' + v)));
  }
  let [w, h, r] = SHAPE[v];
  if (v === 'notice') w = noticeWidth;
  if (v === 'todo') { todoPill(); w = todoWidth; }
  if (v === 'music') w = musicWidth;
  if (v === 'open') h = (tab === 'nook' && S.lyP && S.prefs.music && S.now.active) ? 232 : OPEN_H[tab] || 216;
  if (v === 'toast' && toastFull && !replying) h = toastH;
  if (v === 'toast' && replying) h = 132;
  if (v === 'open' && root.dataset.oh !== String(h)) { root.dataset.oh = h; root.style.setProperty('--oh', h + 'px'); }
  if (W.t !== w || H.t !== h || R.t !== r) { W.t = w; H.t = h; R.t = r; kick(); }
  if (v === 'rec') $('.rec-t').textContent = fmt((Date.now() - S.rec.started) / 1000);
}
setInterval(refresh, 200);

// ------------------------------------------------------------------ hover, click, wheel
let enterT = 0, leaveT = 0, fullT = 0, inside = false;
notch.addEventListener('pointerenter', (e) => {
  inside = true; clearTimeout(leaveT);
  if (view === 'toast') { toast.until = Infinity; clearTimeout(fullT); fullT = setTimeout(() => { if (inside && view === 'toast') expandToast(true); }, 140); return; }      // reading a banner holds it and shows all of it; it doesn't open the notch
  if (view === 'notice' && notice?.url) { notice.until = Infinity; return; }
  if (view === 'near' && drop) { drop.until = Infinity; return; }   // a phone just brought close: its buttons stay put to be clicked
  // Pushed against the top edge = a deliberate reach for it: open on the spot. Brushing past lower down needs a
  // brief 60 ms dwell, so the pointer crossing the notch on its way somewhere doesn't pop it open.
  if (e.clientY <= 4 * zoom) setOpen(true);
  else enterT = setTimeout(() => setOpen(true), 60);
});
notch.addEventListener('pointerleave', () => {
  inside = false; clearTimeout(enterT); clearTimeout(fullT); expandToast(false);
  if (replying) { watchReply(); return; }          // an open, empty reply field closes by itself once the pointer has gone
  if (toast && toast.until === Infinity && !toast.call) { toast.until = Date.now() + 1800; return; }
  if (notice && notice.until === Infinity) { notice.until = Date.now() + 2500; return; }
  if (drop && drop.until === Infinity) { drop.until = Date.now() + 2500; setTimeout(refresh, 2600); return; }
  leaveT = setTimeout(() => { if (!dragging && !scrubbing && !hudDrag && ibTarget == null && !todoTyping()) setOpen(false); }, 240);
});
notch.addEventListener('pointerdown', (e) => {
  if (e.button === 2) { e.preventDefault(); openTo('settings'); return; }
  if (view === 'toast' || view === 'near') return;               // handled by the banner or the greeting itself
  if (view === 'notice' && notice?.url) { post({ t: 'open-url', url: notice.url }); notice.until = 0; refresh(); return; }
  if (!open) { clearTimeout(enterT); setOpen(true); }
});
notch.addEventListener('contextmenu', (e) => e.preventDefault());
notch.addEventListener('wheel', (e) => {
  if (open) return;
  e.preventDefault();
  setVolume(S.vol.level - Math.sign(e.deltaY) * 0.02, true);
}, { passive: false });

// Opening starts moving on this very frame: the shape is set off first, and nothing heavy runs before it — the
// calendar and player are kept up to date as their data changes, not rebuilt on open.
function setOpen(on, toTab) {
  if (open === on) return;
  if (on && view === 'todo' && !toTab) setTab('todo');          // opened from the reminder pill: straight to the list
  open = on;
  if (on) toast = null;
  refresh();
  document.body.classList.toggle('is-open', on);
  post({ t: 'open', on });
  if (on) {
    if (weekKey !== new Date().toDateString()) { buildWeek(); renderEvents(); }   // only after midnight
    startProgress();
  } else {
    stopProgress(); stopMirror(); closeIbReply();
    if (S.sel.size) { S.sel.clear(); renderTray(); }
    if (tab === 'settings' || tab === 'inbox') setTab('nook');
  }
}
function openTo(t) { clearTimeout(enterT); clearTimeout(leaveT); setTab(t); setOpen(true, t); refresh(); }

$$('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(tab === b.dataset.tab && b.classList.contains('ico') ? 'nook' : b.dataset.tab)));
function setTab(t) {
  tab = t;
  $$('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  $$('.pane').forEach((p) => p.classList.toggle('on', p.classList.contains('p-' + t)));
  if (t !== 'nook') stopMirror();
  if (t === 'inbox') { S.unread = 0; renderInbox(); }
  if (t === 'apps') post({ t: 'phone-apps' });
  refresh();
}

// ------------------------------------------------------------------ music
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// The song's clock runs here between the PC's reports. A report that disagrees a little is eased in over about a second
// rather than jumped to, so the lyrics never lurch; a real seek (more than 1.2 s) is followed at once.
S.corr = 0;
const posNow = () => {
  const n = S.now, dt = (performance.now() - S.nowAt) / 1000;
  const p = (n.pos || 0) + (n.playing ? dt : 0) + S.corr * Math.exp(-dt / 0.8);
  return n.dur ? Math.min(p, n.dur) : p;
};

function onNow(m) {
  const prev = S.now;
  const same = prev.active && m.active && prev.title === m.title && prev.artist === m.artist && prev.playing === m.playing;
  const pred = same ? posNow() : null;
  S.now = { ...prev, ...m, art: m.art ?? prev.art, badge: m.badge ?? prev.badge };
  S.nowAt = performance.now();
  const err = pred == null ? 0 : pred - (m.pos || 0);
  S.corr = pred != null && Math.abs(err) < 1.2 ? err : 0;
  if (m.playing) S.lastPlaying = Date.now();
  if (m.art != null) setArt(m.art);
  if (m.badge != null) { const b = $('.badge'); b.classList.toggle('has', !!m.badge); if (m.badge) $('img', b).src = m.badge; }
  document.body.classList.toggle('paused', !m.playing);
  $('.ctl .big i').className = 'ph-fill ' + (m.playing ? 'ph-pause' : 'ph-play');
  const changed = prev.title !== m.title || prev.artist !== m.artist;
  updateMusic(changed);
  if (changed) S.lyricIdx = -1;
  if (open) tickOpen(true);
  refresh();
}

function setArt(url) {
  // No artwork: hide the <img> entirely (an empty src would draw a broken-image outline).
  for (const img of [$('.c-art img'), $('.art > img'), $('.wash img')]) {
    if (url) { img.src = url; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
  }
  $('.art').classList.toggle('has', !!url);
  $('.wash').classList.toggle('has', !!url);
  if (!url) { S.artAcc = '#f2f1ec'; paint(); root.style.removeProperty('--ly'); return; }
  const img = new Image();
  img.onload = () => { S.artAcc = vivid(img); paint(); const c = LyricFX.tint(img); if (c) root.style.setProperty('--ly', c); else root.style.removeProperty('--ly'); };
  img.src = url;
}

// The accent follows the album art.
function paint() { root.style.setProperty('--acc', S.artAcc); }

// The most vivid colour in the artwork, lifted to glow on black (how iOS tints the equaliser).
function vivid(img) {
  const c = document.createElement('canvas'); c.width = c.height = 24;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, 24, 24);
  const d = g.getImageData(0, 0, 24, 24).data;
  let best = -1, pick = [242, 241, 236];
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
    const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), sat = mx ? (mx - mn) / mx : 0;
    const score = sat * 0.7 + mx * 0.3;
    if (sat > 0.25 && mx > 0.3 && score > best) { best = score; pick = [d[i], d[i + 1], d[i + 2]]; }
  }
  if (best < 0) return '#f2f1ec';
  const k = 255 / Math.max(...pick) * 0.96;
  return `rgb(${pick.map((v) => Math.min(255, Math.round(v * k))).join(',')})`;
}

// The closed pill carries the song's name; it is sized to the words (whole pixels, within reason).
let musicWidth = 292;
const meas = document.createElement('canvas').getContext('2d');
function sizeMusic() {
  meas.font = '600 12px Geist, "Inter Display", system-ui, sans-serif';
  const w = meas.measureText(S.now.title || '').width;
  musicWidth = Math.round(Math.max(196, Math.min(380, w + 20 + 14 + 20 + 21 + 22)) / 4) * 4;
  $('.v-music').style.setProperty('--mw', musicWidth + 'px');
}
function updateMusic(texts) {
  const n = S.now;
  $('.player').classList.toggle('empty', !n.active);
  if (!texts) return;
  $('.ttl span').textContent = n.title || '';
  $('.art-name').textContent = n.artist || '';
  $('.m-t').textContent = n.title || '';
  sizeMusic();
  marquee();
}
// Long titles glide; short ones sit still. Re-measured whenever the title's real width changes (e.g. while the notch springs open).
function marquee() {
  const ttl = $('.ttl'), span = $('span', ttl);
  ttl.classList.remove('scroll');
  const over = span.offsetWidth - ttl.clientWidth;
  if (ttl.clientWidth > 60 && over > 4) {
    ttl.style.setProperty('--mx', `-${over + 40}px`);
    ttl.style.setProperty('--mq', `${Math.max(7, (over + 40) / 22)}s`);
    ttl.classList.add('scroll');
  }
}
new ResizeObserver(() => marquee()).observe($('.ttl'));

// Visualiser: the PC reports how loud it is playing ~30 times a second; each bar follows that with its own rhythm,
// eased here (quick up, softer down). Only the bars on screen are touched, and only when they move, so the island
// redraws ~30 times a second while music plays instead of at the screen's full rate.
const pillBars = $$('.v-music .eq i'), openBars = $$('.v-open .eq i');
const phase = openBars.map((_, i) => [1.7 + i * 0.83, i * 1.9]);
const barNow = new Map();
let env = 0.2;
function onLevel(v) {
  document.body.classList.add('live');
  env = Math.max(v, env * 0.985, 0.08);                       // slow automatic gain: quiet songs still move
  const set = view === 'music' ? pillBars : view === 'open' && tab === 'nook' ? openBars : null;
  if (!set) return;
  const n = Math.min(1, v / env), t = performance.now() / 1000;
  set.forEach((b, i) => {
    const wob = 0.55 + 0.45 * Math.sin(t * phase[i][0] * 3 + phase[i][1]);
    const goal = v <= 0 ? 0.2 : 0.2 + 0.8 * Math.min(1, n * wob * 1.15);
    const was = barNow.get(b) ?? 0.2;
    const next = v <= 0 ? 0.2 : was + (goal - was) * (goal > was ? 0.75 : 0.4);
    if (Math.abs(next - was) < 0.008 && v > 0) return;
    barNow.set(b, next);
    b.style.transform = `scaleY(${next.toFixed(3)})`;
  });
}

// While open, five times a second: the progress bar, the times and the lyric line. The bar glides between those
// updates on the compositor (a linear transform transition), so it moves smoothly at 165 Hz with no per-frame script.
const fill = $('.fill'), elT = $('.el'), rmT = $('.rm');
let progT = 0;
let lyRaf = 0;
function startProgress() { if (!progT) { tickOpen(true); progT = setInterval(tickOpen, 200); lyRaf = requestAnimationFrame(lyLoop); } }
function stopProgress() { clearInterval(progT); progT = 0; cancelAnimationFrame(lyRaf); lyRaf = 0; }
function tickOpen(snap) {
  const n = S.now;
  if (!n.active) return;
  const p = scrubbing ? scrubPos : posNow();
  const f = n.dur ? Math.min(1, p / n.dur) : 0;
  const ahead = scrubbing || snap || !n.playing ? f : Math.min(1, (p + 0.2) / (n.dur || 1));
  fill.style.transition = scrubbing || snap ? 'none' : 'transform .2s linear';
  fill.style.transform = `translateX(${((ahead - 1) * 100).toFixed(3)}%)`;
  const e = fmt(p), r = n.dur ? '-' + fmt(n.dur - p) : '';
  if (elT.textContent !== e) elT.textContent = e;
  if (rmT.textContent !== r) rmT.textContent = r;
}

// ---- the lyric line, every frame while the notch is open ----
const lyric = $('.lyric'), lyCur = $('.ly-cur'), lyNext = $('.ly-next');
let cur = null, scrollX = 0, lastFrame = 0;
function retire(line) {
  if (!line) return;
  line.el.classList.remove('in'); line.el.classList.add('out');
  setTimeout(() => line.el.remove(), 440);
}
// Only the phrase being sung is shown, and only a few words of it: a long line is cut into phrases of at most six words
// (as even as it can), each with its own timing, so the notch never holds a wall of text.
const PHRASE = 6;
function chunkLines(P) {
  const out = [];
  P.forEach((ln, i) => {
    if (ln.gap || !ln.l) { out.push(ln); return; }
    const words = LyricFX.build(ln, P[i + 1]?.t);
    if (words.length <= PHRASE) { out.push(ln); return; }
    const size = Math.ceil(words.length / Math.ceil(words.length / PHRASE));
    for (let k = 0; k < words.length; k += size) {
      const w = words.slice(k, k + size).map((x, j, a) => ({ ...x, sp: j < a.length - 1 }));
      const last = w[w.length - 1];
      out.push({ t: w[0].t, e: last.t + last.d, l: w.map((x) => x.s).join(' '), w, guess: !ln.w });
    }
  });
  return out;
}
let nextShown = null;
function setNext() {}
function showLine(i, still) {
  retire(cur); cur = null;
  const ln = i >= 0 ? S.lyP?.[i] : null;
  lyric.classList.toggle('on', !!ln);
  setNext(ln ? i : -2);
  if (!ln) return;
  const el = document.createElement('div');
  el.className = 'ly-line ' + (still ? 'still' : 'in');
  if (ln.gap) {
    el.innerHTML = '<div class="ly-dots"><i></i><i></i><i></i></div>';
    lyCur.appendChild(el);
    cur = { el, gap: ln, dots: el.firstChild };
    return;
  }
  const words = LyricFX.build(ln, S.lyP[i + 1]?.t);   // (phrases already carry word timing)
  el.innerHTML = `<div class="ly-in">${LyricFX.html(words)}</div>`;
  lyCur.appendChild(el);
  const inner = el.firstChild, spans = [...inner.querySelectorAll('.w')];
  LyricFX.settle(spans, 0);
  const width = inner.offsetWidth, room = lyric.clientWidth;
  // a line a little too long is set slightly smaller so it sits whole; only a much longer one has to follow the singer
  const fit = room > 0 && width > room ? Math.max(0.82, (room - 6) / width) : 1;
  cur = { el, inner, spans, words, left: spans.map((s) => s.offsetLeft), wid: spans.map((s) => s.offsetWidth), width, fit };
  inner.style.transform = fit < 1 ? `scale(${fit.toFixed(4)})` : '';
  scrollX = 0;
}
function lyricFrame(now) {
  const L = S.lyP;
  if (!L || S.now.active === false) { if (S.lyricIdx !== -2) { S.lyricIdx = -2; showLine(-1); } return; }
  const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000); lastFrame = now;
  const p = posNow() - (S.lyOff || 0) + 0.06;
  const i = LyricFX.index(L, p + 0.12);
  if (i !== S.lyricIdx) { const first = S.lyricIdx === -1 || S.lyricIdx === -2; S.lyricIdx = i; showLine(i, first); }
  if (!cur) return;
  if (cur.gap) { LyricFX.dots(cur.dots, cur.gap, p); return; }
  LyricFX.step(cur.spans, cur.words, p);
  // A line longer than the space follows the sweep: the word being sung is kept in view, eased so it never jerks.
  const room = lyric.clientWidth;
  const sc = cur.fit, shown = cur.width * sc;
  if (shown > room + 2) {
    let k = 0;
    while (k + 1 < cur.words.length && cur.words[k + 1].t <= p) k++;
    const w = cur.words[k], f = Math.max(0, Math.min(1, (p - w.t) / w.d));
    const focus = (cur.left[k] + f * cur.wid[k]) * sc;
    const target = Math.max(0, Math.min(shown - room, focus - room * 0.42));
    scrollX += (target - scrollX) * (1 - Math.exp(-dt / 0.22));
    cur.inner.style.transform = `translate3d(${(-scrollX).toFixed(2)}px,0,0) scale(${sc.toFixed(4)})`;
  }
}
function lyLoop(now) { lyRaf = requestAnimationFrame(lyLoop); lyricFrame(now); }

$$('.ly-nudge button[data-d]').forEach((b) => b.addEventListener('click', () => {
  const v = Math.round(((S.lyOff || 0) + parseFloat(b.dataset.d)) * 10) / 10;
  S.lyOff = v; showOff(); post({ t: 'lyric-offset', v });
}));
// Share the line being sung as a picture: it is saved in Pictures\AbxDock on the PC and copied, ready to paste anywhere.
$('.ly-share').addEventListener('click', async () => {
  const real = (S.lyrics || []).filter((x) => x.l);
  if (!real.length) return;
  const i = Math.max(0, LyricFX.index(real, posNow() - (S.lyOff || 0) + 0.2));
  const blob = await window.LyricCard.render(real, i, { title: S.now.title, artist: S.now.artist, artUrl: $('.art > img')?.src || '' }, { look: 'player', size: 'post' });
  post({ t: 'card', png: await window.LyricCard.toDataUrl(blob) });
});
function showOff() { const o = S.lyOff || 0; $('.ly-off').textContent = o ? `${o > 0 ? '+' : ''}${o.toFixed(1)}s` : 'sync'; }

$$('.ctl button').forEach((b) => b.addEventListener('click', () => {
  const a = b.dataset.a;
  if (a === 'toggle') { S.now.pos = posNow(); S.nowAt = performance.now(); onNow({ ...S.now, playing: !S.now.playing, art: null, badge: null }); }
  post({ t: 'media', a });
}));

// Scrub: drag along the bar, the song jumps when you let go.
let scrubbing = false, scrubPos = 0;
const track = $('.track');
const posAt = (e) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (S.now.dur || 0); };
track.addEventListener('pointerdown', (e) => { if (!S.now.dur) return; scrubbing = true; track.setPointerCapture(e.pointerId); track.classList.add('drag'); scrubPos = posAt(e); tickOpen(true); });
track.addEventListener('pointermove', (e) => { if (scrubbing) { scrubPos = posAt(e); tickOpen(true); } });
track.addEventListener('pointerup', () => {
  if (!scrubbing) return;
  scrubbing = false; track.classList.remove('drag');
  S.now.pos = scrubPos; S.nowAt = performance.now(); S.corr = 0;
  post({ t: 'media', a: 'seek', v: scrubPos });
  tickOpen(true);
});

// ------------------------------------------------------------------ calendar
const dayStart = (off) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + off); return d; };
const sameDay = (ms, off) => { const a = dayStart(off).getTime(); return ms >= a && ms < a + 864e5; };
const onDay = (e, off) => { const a = dayStart(off).getTime(), b = a + 864e5; return e.start < b && e.end > a; };

let weekKey = '';
function buildWeek() {
  const d = new Date();
  weekKey = d.toDateString();
  const sel = dayStart(S.day);
  $('.cal-m').textContent = sel.toLocaleDateString('en-US', { month: 'short' });
  $('.cal-y').textContent = sel.getFullYear();
  const wk = $('.week');
  wk.innerHTML = '';
  for (let k = -3; k <= 3; k++) {
    const x = new Date(d); x.setDate(d.getDate() + k);
    const s = document.createElement('button');
    s.className = (k === 0 ? 'today' : '') + (k === S.day ? ' sel' : '') + (S.cal.events.some((e) => onDay(e, k)) ? ' dot' : '');
    s.dataset.k = k;
    s.innerHTML = `${x.toLocaleDateString('en-US', { weekday: 'narrow' })}<b>${String(x.getDate()).padStart(2, '0')}</b>`;
    wk.appendChild(s);
  }
}
$('.week').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  S.day = +b.dataset.k; buildWeek(); renderEvents();
});

const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function renderEvents() {
  const box = $('.evs');
  const list = S.cal.events.filter((e) => onDay(e, S.day));
  const now = Date.now();
  const todos = todosOn(S.day);
  if (!list.length && todos.length) { box.innerHTML = todos.map(todoEv).join(''); return; }
  if (!list.length) {
    const none = S.day === 0 ? 'Nothing for today' : S.day === 1 ? 'Nothing tomorrow' : 'Nothing that day';
    box.innerHTML = S.cal.loaded && !S.cal.linked && !S.cal.source
      ? `<button class="ev-link" id="calLink"><i class="ph ph-link-simple"></i>Link a calendar</button>`
      : `<div class="ev-none"><i class="ph ph-calendar-blank"></i>${none}</div>`;
    $('#calLink')?.addEventListener('click', () => setTab('settings'));
    return;
  }
  box.innerHTML = list.map((e, i) => {
    const live = now >= e.start && now < e.end, past = now >= e.end;
    const when = e.allDay ? 'All day' : live ? 'Now' : clock(e.start);
    return `<div class="ev${live ? ' live' : ''}${past ? ' past' : ''}${e.url ? ' join' : ''}" data-i="${i}">
      <i></i><div><b>${esc(e.title)}</b><span>${when}${e.where ? ' · ' + esc(e.where) : ''}</span></div>${e.url ? '<em class="ph ph-video-camera"></em>' : ''}</div>`;
  }).join('') + todos.map(todoEv).join('');
  $$('.ev:not(.todo)', box).forEach((el) => el.addEventListener('click', () => { const e = list[+el.dataset.i]; if (e.url) post({ t: 'open-url', url: e.url }); }));
}
// one delegated handler for the to-do rows in the Nook: the ring ticks it off, the row opens the list
$('.evs').addEventListener('click', (e) => {
  const row = e.target.closest('.ev.todo');
  if (!row) return;
  if (e.target.matches('i')) { row.classList.add('done'); setTimeout(() => finishTodo(row.dataset.id), 700); }
  else setTab('todo');
});

// ------------------------------------------------------------------ camera mirror
let stream = null;
$('#mirror').addEventListener('click', async () => {
  if (stream) return stopMirror();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: 360, height: 360, facingMode: 'user' }, audio: false });
    const v = $('#mirror video');
    v.srcObject = stream; await v.play();
    $('#mirror').classList.add('on');
  } catch { stream = null; }
});
function stopMirror() {
  if (!stream) return;
  stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $('#mirror').classList.remove('on');
  $('#mirror video').srcObject = null;
}

// ------------------------------------------------------------------ HUD (volume / brightness)
const SPEAKER = (l, m) => (m || l < 0.005 ? 'ph-speaker-x' : l < 0.34 ? 'ph-speaker-low' : l < 0.67 ? 'ph-speaker-none' : 'ph-speaker-high');
let hudShown = { kind: '', level: -1, muted: false, icon: '' };
function showHud(kind, level, muted = false) {
  const el = $('.v-hud'), ic = $('.hud-ic'), num = $('.hud-v em');
  const prev = hudShown, same = prev.kind === kind;
  hud = { kind, level, muted, until: Date.now() + 1800 };
  // the icon: swaps with a pop when its picture changes, and nudges up/down with the level
  const icon = (kind === 'vol' ? SPEAKER(level, muted) : level < 0.5 ? 'ph-sun-dim' : 'ph-sun');
  ic.className = 'ph-fill hud-ic ' + icon;
  if (!same || icon !== prev.icon) { void ic.offsetWidth; ic.classList.add('pop'); }
  else if (level !== prev.level) { void ic.offsetWidth; ic.classList.add(level > prev.level ? 'pop' : 'dn'); }
  $('.hud-name').textContent = kind === 'vol' ? (muted ? 'Muted' : 'Volume') : 'Brightness';
  hudMuted = !!muted;
  if (muted) num.textContent = '—';
  // A different kind of level, or a drag: the fill is put straight there. Otherwise it glides from where it is.
  hudTo(muted ? 0 : level, !same || hudDrag);
  el.classList.toggle('muted', !!muted);
  el.classList.toggle('bright', kind === 'bright');
  el.classList.toggle('drag', hudDrag);
  if (level >= 0.995 && prev.level < 0.995 && !muted) { el.classList.remove('max'); void el.offsetWidth; el.classList.add('max'); }
  hudShown = { kind, level, muted, icon };
  refresh();
}
// The fill and the number follow one spring, so key presses in a row (holding Volume Up) flow into one continuous
// movement instead of restarting an animation each time. The fill slides (its rounded end never squashes) and the
// number counts along with it.
const hudFill = $('.hud-bar b'), hudNum = $('.hud-v em');
let hx = 0, hvel = 0, hgoal = 0, hraf = 0, hlast = 0, hudMuted = false;
function hudTo(goal, snap) {
  hgoal = goal;
  if (snap) { hx = goal; hvel = 0; }
  if (!hraf) { hlast = 0; hraf = requestAnimationFrame(hudStep); }
}
function hudStep(ts) {
  const dt = Math.min(0.034, (ts - (hlast || ts)) / 1000); hlast = ts;
  const k = 380, c = 2 * Math.sqrt(k) * 0.9;                       // a touch under critical: settles softly, never wobbles
  hvel += ((hgoal - hx) * k - hvel * c) * dt; hx += hvel * dt;
  const done = Math.abs(hgoal - hx) < 0.0006 && Math.abs(hvel) < 0.003;
  if (done) { hx = hgoal; hvel = 0; }
  const x = Math.max(0, Math.min(1, hx));
  hudFill.style.transform = `translate3d(${((x - 1) * 100).toFixed(3)}%,0,0)`;
  if (!hudMuted) { const t = String(Math.round(x * 100)); if (hudNum.textContent !== t) hudNum.textContent = t; }
  hraf = done ? 0 : requestAnimationFrame(hudStep);
}
function setVolume(l, show) {
  l = Math.max(0, Math.min(1, l));
  S.vol.level = l; S.vol.muted = false;
  post({ t: 'vol', v: l });
  if (show) showHud('vol', l);
}
const hudBar = $('.hud-bar');
let hudDrag = false;
const hudAt = (e) => { const r = hudBar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
const hudSet = (e) => {
  const l = hudAt(e);
  if (hud?.kind === 'bright') { S.bright = l * 100; post({ t: 'bright', v: l }); showHud('bright', l); }
  else setVolume(l, true);
};
hudBar.addEventListener('pointerdown', (e) => { hudDrag = true; hudBar.setPointerCapture(e.pointerId); hudSet(e); e.stopPropagation(); });
hudBar.addEventListener('pointermove', (e) => { if (hudDrag) { hudSet(e); hud.until = Date.now() + 1700; } });
hudBar.addEventListener('pointerup', () => { hudDrag = false; });

// ------------------------------------------------------------------ notices
const NOTICE = {
  phone: ['ph-device-mobile', '#30d158'], 'phone-off': ['ph-device-mobile', 'rgba(235,235,245,.55)'], shot: ['ph-camera', '#f5f5f7'],
  sign: ['ph-signature', '#f5f5f7'], sent: ['ph-paper-plane-tilt', '#0a84ff'], usb: ['ph-usb', '#f5f5f7'], launch: ['ph-rocket-launch', '#f5f5f7'],
  lock: ['ph-lock-simple', '#ff9f0a'], 'lock-off': ['ph-lock-simple-open', '#30d158'], clip: ['ph-clipboard-text', '#0a84ff'], card: ['ph-image', '#bf5af2'],
  meet: ['ph-calendar-dots', '#0a84ff'], cal: ['ph-calendar-check', '#30d158'], 'cal-bad': ['ph-calendar-x', '#ff9f0a'],
};
let noticeWidth = 300;
function showNotice(kind, text, right = '', ms = 2600, url = '') {
  const [icon, color] = NOTICE[kind] || ['ph-info', '#f5f5f7'];
  const el = $('.v-notice');
  el.style.setProperty('--n', color);
  $('.n-ic').className = 'ph-fill n-ic ' + icon;
  $('.n-t').textContent = text;
  $('.n-right').innerHTML = esc(right) + (url ? '<span class="n-join">Join</span>' : '');
  // Size the pill to its words.
  noticeWidth = Math.round(Math.max(250, Math.min(460, $('.n-left').scrollWidth + $('.n-right').scrollWidth + 64)) / 4) * 4;   // whole pixels at 125 %
  el.style.setProperty('--nw', noticeWidth + 'px');
  notice = { until: Date.now() + ms, url };
  refresh();
}
function showCharging() {
  const b = S.battery;
  const el = $('.v-notice');
  el.style.setProperty('--n', '#30d158');
  $('.n-ic').className = 'ph-fill n-ic ph-lightning';
  $('.n-t').textContent = 'Charging';
  $('.n-right').innerHTML = `${b.level}%<span class="mini-batt"><b style="width:${b.level}%"></b></span>`;
  noticeWidth = 300;
  el.style.setProperty('--nw', '300px');
  notice = { until: Date.now() + 3000, url: '' };
  refresh();
}

// ------------------------------------------------------------------ notifications
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };
// Phone notifications (src: 'phone') carry string ids and, when the app supports it, a reply.
const byId = (id) => S.inbox.find((x) => String(x.id) === String(id));
const appLabel = (n) => `${esc(n.app || 'Notification')}${n.src === 'phone' ? '<i class="ph-fill ph-device-mobile"></i>' : ''}`;
function onToast(m) {
  const sameCall = !!(m.call && toast?.call && toast.id === m.id);
  if (!sameCall) { clearTimeout(fullT); expandToast(false); }
  if (!m.call) {                                              // a call isn't news to keep in the list
    S.inbox = [m, ...S.inbox.filter((x) => x.id !== m.id)].slice(0, 30);
    if (!open || tab !== 'inbox') S.unread++;
    renderInbox();
  }
  if (m.call) {                                               // a ringing call takes the stage, even over the open notch
    if (!sameCall) { if (replying) endReply(); if (open) setOpen(false); }
  } else if (toast?.call && Date.now() < toast.until) return;  // nothing replaces a call while it is ringing or being talked on
  else if (open || replying || m.quiet) return;               // looking at the notch, typing, or a game is fullscreen: the bell lights up instead
  const ic = $('.t-ic img');
  if (m.icon) { ic.src = m.icon; ic.hidden = false; } else { ic.removeAttribute('src'); ic.hidden = true; }
  $('.t-app').innerHTML = appLabel(m);
  $('.t-when').textContent = 'now';
  $('.t-title').textContent = m.title;
  $('.t-body').textContent = m.body || '';
  const call = !!m.call;
  $('.t-ic i').className = call ? 'ph-fill ph-phone' : 'ph-fill ph-bell-simple';
  $('.v-toast').classList.toggle('call', call);
  $('.t-rep').hidden = !m.reply || call;
  $('.t-decl').hidden = !(call && m.canDecline); $('.t-ans').hidden = !(call && m.canAnswer);
  const hush = $('.t-sil'), same = toast?.id === m.id && hush.classList.contains('on');       // the phone posts a ringing call again and again
  hush.hidden = !(call && m.src === 'phone'); hush.classList.toggle('on', same); $('.v-toast').classList.toggle('hushed', same);
  $('.v-toast').classList.toggle('one', !m.body);
  const talking = call && m.state === 'talking';
  $('.v-toast').classList.toggle('talking', talking);
  $('.v-toast').classList.toggle('go', !call);
  if (talking) { $('.t-decl').hidden = !m.canDecline; $('.t-ans').hidden = true; hush.hidden = true; }
  // a call card lives as long as the call does (the phone says when it is over); the limits only cover a lost link. A
  // phone that says "still on" every half minute (beat) loses its card 100 s after it goes quiet, an older one after hours
  const since = talking ? (sameCall && toast.since) || Date.now() : 0;
  toast = { id: m.id, call, rid: m.rid || '', since, until: call ? Date.now() + (talking ? (m.beat ? 100e3 : 4 * 3600e3) : 90e3) : inside ? Infinity : Date.now() + (m.reply ? 7000 : 5200) };
  ringing(call && !talking && !hush.classList.contains('on'));
  if (talking) callClock();
  refresh();
}

// ---- a phone brought close ----
let drop = null;
document.querySelector('.v-near').addEventListener('click', (e) => {
  e.stopPropagation();
  const what = e.target.closest('[data-near]')?.dataset.near;
  if (what) post({ t: 'near-send', what });
  drop = null; refresh();
});

// ---- how long this call has run ----
let clockT = 0;
function callClock() {
  clearInterval(clockT);
  const say = () => {
    if (!toast?.since) return clearInterval(clockT);
    const s = Math.floor((Date.now() - toast.since) / 1000);
    $('.t-body').textContent = `On call · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  say(); clockT = setInterval(say, 500);
}

// ---- a soft ring for incoming calls: quiet bell notes, drawn here so there is no sound file. It plays through Windows like
// any other sound, so the laptop's volume and mute are the only controls ----
let audio = null, ringT = 0;
function chime() {
  if (!toast?.call || toast.since || Date.now() > toast.until) return ringing(false);
  audio = audio || new AudioContext();
  audio.resume();
  const t0 = audio.currentTime + 0.02;
  [[659.25, 0], [987.77, 0.22], [830.61, 0.44]].forEach(([hz, at]) => {
    for (const [mult, loud] of [[1, 0.07], [2.76, 0.012]]) {              // the note and a faint bell partial
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = hz * mult;
      g.gain.setValueAtTime(0, t0 + at);
      g.gain.linearRampToValueAtTime(loud, t0 + at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.1 / mult);
      o.connect(g).connect(audio.destination);
      o.start(t0 + at); o.stop(t0 + at + 1.2);
    }
  });
}
function ringing(on) {
  if (on) { if (!ringT) { chime(); ringT = setInterval(chime, 2600); } return; }
  clearInterval(ringT); ringT = 0;
}
$('.t-x').addEventListener('click', (e) => { e.stopPropagation(); if (toast) dismiss(toast.id); endReply(); toast = null; refresh(); });
const answer = (a) => (e) => {
  e.stopPropagation();
  if (!toast) return;
  post({ t: 'phone-call', id: toast.id, a });
  ringing(false);
  // answering: the card stays, and turns into the call (with its clock) when the phone says it was picked up
  if (a === 'answer') { $('.t-ans').hidden = true; $('.t-sil').hidden = true; $('.t-body').textContent = 'Answering…'; return; }
  toast = null; refresh();
  showNotice('phone-off', 'Call declined', '', 2400);
};
$('.t-ans').addEventListener('click', answer('answer'));
// Silence: the phone stops ringing, the call stays so it can still be answered or declined.
$('.t-sil').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!toast) return;
  post({ t: 'phone-call', id: toast.id, a: 'silence' });
  ringing(false);
  e.currentTarget.classList.add('on'); $('.v-toast').classList.add('hushed'); $('.t-body').textContent = 'Silenced';
});
$('.t-decl').addEventListener('click', answer('decline'));
$('.t-rep').addEventListener('click', (e) => { e.stopPropagation(); if (toast) startReply(toast.id); });
$('.v-toast').addEventListener('click', (e) => {
  if (e.target.closest('.t-x, .t-rep, .t-form, .t-ans, .t-decl, .t-sil') || toast?.call || !toast) return;
  if (replying) return;
  post({ t: 'notif-open', id: String(toast.id) });             // go to where it came from
  toast = null; refresh();
});
function dismiss(id) {
  post({ t: 'toast-dismiss', id });
  S.inbox = S.inbox.filter((x) => x.id !== id);
  renderInbox();
}

// ---- hovering a banner: show every word of it ----
let toastFull = false, toastH = 80;
function expandToast(on) {
  if (on === toastFull) return;
  const el = $('.v-toast');
  if (on) {
    const t = $('.t-title'), b = $('.t-body');
    if (t.scrollWidth <= t.clientWidth + 1 && b.scrollWidth <= b.clientWidth + 1) return;      // already fits
  }
  toastFull = on;
  el.classList.toggle('full', on);
  if (on) { toastH = Math.min(300, Math.max(80, Math.ceil(($('.t-txt').offsetHeight + 34) / 4) * 4)); el.style.setProperty('--th', toastH + 'px'); }
  refresh();
}

// ---- swiping a notification away: drag it sideways, or two-finger swipe on a trackpad ----
function swipeable(host, rowSel, onDone) {
  let row = null, x0 = 0, dx = 0, pid = -1, drag = false, wsum = 0, wT = 0, lastSwipe = 0;
  const put = (r, d, ms) => {
    r.style.transition = ms ? `transform ${ms}ms var(--spring), opacity ${ms}ms ease` : 'none';
    r.style.transform = d ? `translateX(${d}px)` : '';
    r.style.opacity = d ? String(Math.max(0.3, 1 - Math.abs(d) / 300)) : '';
  };
  const clear = (r) => { r.style.transition = ''; r.style.transform = ''; r.style.opacity = ''; };
  const fling = (r, dir) => {
    lastSwipe = Date.now();
    r.style.transition = 'transform .24s cubic-bezier(.3,.6,.4,1), opacity .24s ease';
    r.style.transform = `translateX(${dir * 460}px)`; r.style.opacity = '0';
    setTimeout(() => { onDone(r); setTimeout(() => clear(r), 420); }, 200);
  };
  const rowOf = (e) => (e.target.closest ? e.target.closest(rowSel) : null);
  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, input, form')) return;
    row = rowOf(e); if (!row) return;
    x0 = e.clientX; dx = 0; pid = e.pointerId; drag = false;
  });
  host.addEventListener('pointermove', (e) => {
    if (!row || e.pointerId !== pid) return;
    const d = e.clientX - x0;
    if (!drag && Math.abs(d) > 6) { drag = true; try { row.setPointerCapture(pid); } catch {} }
    if (!drag) return;
    dx = d; put(row, dx * (Math.abs(dx) > 160 ? 0.55 : 1), 0);
  });
  const end = () => {
    if (!row) return;
    const r = row; row = null;
    if (!drag) return;
    lastSwipe = Date.now();
    if (Math.abs(dx) > 90) fling(r, Math.sign(dx)); else { put(r, 0, 320); setTimeout(() => clear(r), 340); }
  };
  host.addEventListener('pointerup', end); host.addEventListener('pointercancel', end);
  host.addEventListener('click', (e) => { if (Date.now() - lastSwipe < 120) { e.stopPropagation(); e.preventDefault(); } }, true);
  host.addEventListener('wheel', (e) => {
    const r = rowOf(e);
    if (!r || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    wsum += e.deltaX; clearTimeout(wT);
    put(r, -wsum * 0.6, 0);
    if (Math.abs(wsum) > 140) { const d = -Math.sign(wsum); wsum = 0; fling(r, d); return; }
    wT = setTimeout(() => { wsum = 0; put(r, 0, 320); setTimeout(() => clear(r), 340); }, 140);
  }, { passive: false });
}
// A row that leaves: it slides off, then folds its height away so the rows below glide up into the gap instead of jumping.
function foldRow(r, done) {
  r.style.pointerEvents = 'none';
  r.style.height = r.offsetHeight + 'px'; r.style.overflow = 'hidden';
  void r.offsetHeight;
  r.style.transition = 'height .34s var(--spring), padding .34s var(--spring), margin-bottom .34s var(--spring), opacity .2s ease';
  r.style.height = '0'; r.style.paddingTop = r.style.paddingBottom = '0'; r.style.marginBottom = '-6px'; r.style.opacity = '0';
  setTimeout(done, 340);
}
function leaveRow(r, dir) {
  const n = byId(r.dataset.id);
  r.style.transition = 'transform .26s cubic-bezier(.3,.6,.4,1), opacity .26s ease';
  r.style.transform = `translateX(${dir * 120}px)`; r.style.opacity = '0';
  setTimeout(() => foldRow(r, () => { if (n) dismiss(n.id); }), 180);
}
swipeable($('.ib-list'), '.ib', (r) => foldRow(r, () => { const n = byId(r.dataset.id); if (n) dismiss(n.id); }));
swipeable($('.v-toast'), '.v-toast', () => { if (toast?.call) { toast = null; refresh(); return; } if (toast) { dismiss(toast.id); endReply(); toast = null; refresh(); } });

// ---- replying: the notch takes the keyboard only while the field is open, then gives it straight back ----
let replying = null, replyT = 0;
// Left alone with nothing typed (the pointer away, or the field clicked out of), the reply closes and the banner goes.
function watchReply() {
  clearTimeout(replyT);
  replyT = setTimeout(() => {
    if (!replying || inside || $('.t-in').value.trim()) return;
    endReply(); toast = null; refresh();
  }, 2200);
}
$('.t-in').addEventListener('blur', () => setTimeout(() => { if (replying && !inside) watchReply(); }, 250));
function startReply(id) {
  expandToast(false);
  replying = id;
  toast.until = Infinity;
  $('.v-toast').classList.add('replying');
  refresh();
  post({ t: 'kbd', on: true });
  setTimeout(() => $('.t-in').focus({ preventScroll: true }), 60);
}
function endReply() {
  if (!replying) return;
  replying = null;
  $('.v-toast').classList.remove('replying');
  $('.t-in').value = '';
  $('.t-form').classList.remove('armed', 'docked');
  post({ t: 'kbd', on: false });
  if (toast) toast.until = inside ? Infinity : Date.now() + 1500;
  refresh();
}
function sendReply(id, input) {
  const text = input.value.trim();
  if (!text) return false;
  const to = byId(id)?.rid || id;                              // a WhatsApp Web banner is answered through the phone
  post({ t: 'phone-reply', id: String(to), text });
  input.value = '';
  return true;
}
// the send button arms once there is something to send
for (const el of [$('.t-in'), $('.ib-in')]) el.addEventListener('input', () => el.form.classList.toggle('armed', !!el.value.trim()));
// sent: the piece docks and the tick lands, and only then does the field go
function dockIn(form, then) {
  form.classList.remove('armed');
  form.classList.add('docked');
  setTimeout(() => { form.classList.remove('docked'); then(); }, 480);
}
$('.t-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.currentTarget, id = replying;
  if (!id || form.classList.contains('docked') || !sendReply(id, $('.t-in'))) return;
  clearTimeout(replyT);                                        // the now-empty field must not close itself first
  const n = byId(id);
  dockIn(form, () => { if (replying !== id) return; endReply(); toast = null; showNotice('sent', n ? `Replied to ${n.title}` : 'Reply sent'); });
});
$('.t-in').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); endReply(); } });

function renderInbox() {
  $('#bell').classList.toggle('dot', S.unread > 0);
  const list = $('.ib-list');
  $('.p-inbox').classList.toggle('has', S.inbox.length > 0);
  list.innerHTML = S.inbox.map((n) => `<div class="ib" data-id="${esc(String(n.id))}">
    <span class="ib-ic">${n.icon ? `<img src="${n.icon}" alt="">` : '<i class="ph-fill ph-bell-simple"></i>'}</span>
    <div class="ib-txt"><div class="ib-top"><b>${appLabel(n)}</b><span>${ago(n.at)}</span></div><div class="ib-t">${esc(n.title)}</div>${n.body ? `<div class="ib-b">${esc(n.body)}</div>` : ''}</div>
    ${n.reply ? '<button class="ib-rep">Reply</button>' : ''}<button class="ib-x" aria-label="Dismiss"><i class="ph ph-x"></i></button></div>`).join('');
}
let ibTarget = null;
$('.ib-list').addEventListener('click', (e) => {
  const row = e.target.closest('.ib');
  if (!row) return;
  if (e.target.closest('.ib-x')) { leaveRow(row, 1); return; }
  if (e.target.closest('.ib-rep')) {
    const n = byId(row.dataset.id);
    if (!n) return;
    ibTarget = n.id;
    $('.ib-to').textContent = n.title;
    $('.ib-form').hidden = false;
    post({ t: 'kbd', on: true });
    setTimeout(() => $('.ib-in').focus({ preventScroll: true }), 60);
    return;
  }
  post({ t: 'notif-open', id: String(row.dataset.id) });       // go to where it came from
  setOpen(false);
});
function closeIbReply() { if (ibTarget == null) return; ibTarget = null; $('.ib-form').hidden = true; $('.ib-form').classList.remove('armed', 'docked'); $('.ib-in').value = ''; post({ t: 'kbd', on: false }); }
$('.ib-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.currentTarget, to = ibTarget;
  if (to == null || form.classList.contains('docked') || !sendReply(to, $('.ib-in'))) return;
  dockIn(form, () => { if (ibTarget === to) closeIbReply(); });
});
$('.ib-in').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeIbReply(); } });
// Clear all: the rows leave one after another from the top, then the empty state fades in.
$('#ibClear').addEventListener('click', () => {
  const rows = [...$('.ib-list').querySelectorAll('.ib')];
  for (const n of S.inbox) post({ t: 'toast-dismiss', id: n.id });
  S.inbox = [];
  if (!rows.length) { renderInbox(); return; }
  rows.forEach((r, i) => {
    const d = Math.min(i, 7) * 55;
    r.style.pointerEvents = 'none';
    r.style.transition = `transform .38s cubic-bezier(.3,.6,.4,1) ${d}ms, opacity .3s ease ${d}ms`;
    r.style.transform = 'translateX(56px) scale(.97)'; r.style.opacity = '0';
  });
  setTimeout(renderInbox, Math.min(rows.length - 1, 7) * 55 + 400);
});

// ------------------------------------------------------------------ system stats
function onStats(m) {
  $('#sCpu').textContent = m.cpu + '%';
  $('#sMem').textContent = m.mem + '%';
  $('#sCpu').closest('.stat').classList.toggle('hot', m.cpu >= 85);
  $('#sMem').closest('.stat').classList.toggle('hot', m.mem >= 90);
}

// ------------------------------------------------------------------ battery chip
function renderBattery() {
  const b = S.battery, el = $('#batt');
  el.classList.toggle('none', !b.present);
  el.classList.toggle('charging', !!b.plugged);
  el.classList.toggle('low', !b.plugged && b.level <= 20);
  $('.batt-v', el).textContent = b.level + '%';
  $('.batt-ic b', el).style.width = Math.max(6, b.level) + '%';
}

// Earbuds: the lowest of the connected ones on the chip; a buds that connects says hello with its charge.
let budsKnown = null, budsNow = [];
const greeted = {};
function onBuds(list, quiet, hello) {
  const el = $('#buds');
  budsNow = list;
  el.classList.toggle('none', !list.length);
  if (list.length) {
    const b = list.reduce((a, c) => (c.level < a.level ? c : a));
    el.title = list.map((x) => `${x.name} ${x.level}%${x.via === 'phone' ? ' (phone)' : ''}`).join(' · ') + ' · click to play the animation';
    el.classList.toggle('low', b.level <= 20);
    $('.batt-v', el).textContent = b.level + '%';
    $('.batt-ic b', el).style.width = Math.max(6, b.level) + '%';
  }
  const names = new Set(list.map((x) => `${x.name}|${x.via}`));
  if (budsKnown && !quiet) {
    const fresh = list.find((x) => !budsKnown.has(`${x.name}|${x.via}`) && (x.via === 'pc' || !list.some((o) => o.name === x.name && o.via === 'pc')));
    // `hello`: the PC's sound has just moved to them. Connecting does both, so one pair isn't greeted twice in a row
    const who = (hello && list.find((x) => x.name === hello && x.via === 'pc')) || fresh;
    if (who && Date.now() - (greeted[who.name] || 0) > 9000) { greeted[who.name] = Date.now(); showBudsNotice(who); }
  }
  budsKnown = names;
}
$('#buds').addEventListener('click', (e) => {                      // see it again, any time
  e.stopPropagation();
  if (!budsNow.length) return;
  setOpen(false);
  showBudsNotice(budsNow.reduce((a, c) => (c.level < a.level ? c : a)));
});
let budsAnim = null, budsStop = 0;
function showBudsNotice(b) {
  const el = $('.v-buds'), lvl = Math.max(0, Math.min(100, b.level | 0));
  el.classList.remove('go');
  $('.bd-name', el).textContent = b.name;
  $('.bd-sub', el).textContent = b.via === 'phone' ? 'Connected to your phone' : 'Connected to this PC';
  budsAnim?.stop(); clearTimeout(budsStop);
  budsAnim = window.BudsFx.play($('.bd-3d', el), window.BudsFx.kind(b.name));
  $('.bd-art', el).classList.toggle('flat', !budsAnim);
  budsStop = setTimeout(() => { budsAnim?.stop(); budsAnim = null; }, 6600);        // nothing is drawn once it has gone
  el.style.setProperty('--lvl', lvl);
  el.classList.toggle('low', lvl <= 20);
  const pct = $('.bd-pct', el);
  pct.textContent = '0%';
  budsPop = { until: Date.now() + 5200 };
  post({ t: 'buds-shown', name: b.name });
  refresh();
  void el.offsetWidth;                                          // restart the animations from the start
  el.classList.add('go');
  const t0 = performance.now() + 300;                           // the number counts up as the ring draws
  (function count(now) {
    const k = Math.max(0, Math.min(1, (now - t0) / 1000)), e = 1 - Math.pow(1 - k, 3);
    pct.textContent = Math.round(lvl * e) + '%';
    if (k < 1 && budsPop) requestAnimationFrame(count);
  })(performance.now());
}

// The phone's battery, beside the PC's: shown while the phone is linked and reporting (red when low, green when charging).
let pbatWarned = 0;
function renderPhoneBattery() {
  const b = S.pbat, el = $('#pbat');
  el.classList.toggle('none', !b || !S.phones);
  if (!b) return;
  el.classList.toggle('charging', !!b.charging);
  el.classList.toggle('low', !b.charging && b.level <= 20);
  $('.batt-v', el).textContent = b.level + '%';
  $('.batt-ic b', el).style.width = Math.max(6, b.level) + '%';
  // one gentle nudge at 20 % and again at 10 %, not while charging
  const step = b.charging ? 0 : b.level <= 10 ? 10 : b.level <= 20 ? 20 : 0;
  if (step && pbatWarned !== step && S.phones) { pbatWarned = step; showNotice('phone', `${S.phoneName || 'Phone'} battery ${b.level}%`, '', 3200); }
  if (!step) pbatWarned = 0;
}

// ------------------------------------------------------------------ settings
function onPrefs(p) {
  S.prefs = { ...S.prefs, ...p };
  const P = S.prefs;
  $$('.stile').forEach((b) => { const on = !!P[b.dataset.k]; b.classList.toggle('on', on); });
  $('.p-nook').classList.toggle('no-music', !P.music);
  $('.p-nook').classList.toggle('no-cal', !P.calendar);
  $('.p-nook').classList.toggle('no-mirror', !P.mirror);
  $('#stats').hidden = !P.stats;
  $('#notifState').textContent = P.notify && !P.notifyOk ? 'Alerts need allowing in Windows settings (click here)' : '';
  pillKey = '';
  place();
  sendHit(true);
  paint();
  if (!P.mirror) stopMirror();
  refresh();
}
$$('.stile').forEach((b) => b.addEventListener('click', () => post({ t: 'pref', k: b.dataset.k, v: !S.prefs[b.dataset.k] })));
$('#notifState').addEventListener('click', () => { if (S.prefs.notify && !S.prefs.notifyOk) post({ t: 'notif-settings' }); });
$('#hubBtn').addEventListener('click', () => post({ t: 'hub' }));

// ------------------------------------------------------------------ phone apps
// The phone says which apps it has; a tap opens one in its own window on the PC (over Wi-Fi once the phone has been plugged in).
const apGrid = $('.ap-grid'), apFind = $('.ap-find');
// Only the apps used most are shown (eight, one row); the rest are behind "Show all apps". A search always looks in all of them.
const AP_FREQ = 8;
let apAll = false;
const apUses = () => { try { return JSON.parse(localStorage.getItem('abx.apps.use') || '{}'); } catch { return {}; } };
const apBump = (p) => { try { const u = apUses(); u[p] = (u[p] || 0) + 1; localStorage.setItem('abx.apps.use', JSON.stringify(u)); } catch { } };
function renderApps() {
  const q = apFind.value.trim().toLowerCase(), all = S.apps || [];
  const u = apUses(), few = !q && !apAll && all.length > AP_FREQ;
  let list = q ? all.filter((a) => a.l.toLowerCase().includes(q)) : all;
  if (few) list = [...all].sort((a, b) => (u[b.p] || 0) - (u[a.p] || 0)).slice(0, AP_FREQ);
  const btn = $('.ap-all');
  btn.hidden = !!q || all.length <= AP_FREQ;
  btn.textContent = apAll ? 'Show fewer' : 'Show all apps';
  apGrid.classList.toggle('few', few);
  $('.p-apps').classList.toggle('none', all.length === 0);
  apGrid.innerHTML = '';
  for (const a of list) {
    const b = document.createElement('button');
    b.className = 'ap'; b.dataset.p = a.p; b.title = a.l;
    b.innerHTML = (a.i ? `<img src="${a.i}" alt="">` : '<i></i>') + `<span>${esc(a.l)}</span>`;
    apGrid.appendChild(b);
  }
}
apFind.addEventListener('input', renderApps);
$('.ap-all').addEventListener('click', () => { apAll = !apAll; renderApps(); });
// typing needs the notch to take the keyboard for a moment (it gives it back on blur)
apFind.addEventListener('pointerdown', () => post({ t: 'kbd', on: true }));
apFind.addEventListener('blur', () => post({ t: 'kbd', on: false }));
apFind.addEventListener('keydown', (e) => { if (e.key === 'Escape') { apFind.value = ''; renderApps(); apFind.blur(); } });
$('.ap-mirror').addEventListener('click', () => post({ t: 'phone-mirror' }));
apGrid.addEventListener('click', (e) => {
  const b = e.target.closest('.ap');
  if (!b) return;
  b.classList.add('busy'); setTimeout(() => b.classList.remove('busy'), 4500);
  apBump(b.dataset.p);
  post({ t: 'phone-app', p: b.dataset.p });
});

// ------------------------------------------------------------------ tray
function renderTray() {
  const items = S.tray;
  $('#shelf').classList.toggle('has', items.length > 0);
  const tiles = $('.tiles');
  tiles.innerHTML = '';
  for (const it of items) {
    const t = document.createElement('div');
    t.className = 'tile' + (S.sel.has(it.id) ? ' sel' : '') + (S.fresh?.has(it.id) ? ' new' : '');
    t.dataset.id = it.id;
    t.title = it.name;
    t.innerHTML = `<div class="th">${it.thumb ? `<img src="${it.thumb}" alt="">` : '<i class="ph ph-file" style="font-size:30px;color:rgba(235,235,245,.6)"></i>'}</div><span></span><button class="x" aria-label="Remove"><i class="ph ph-x"></i></button>`;
    $('span', t).textContent = it.name;
    tiles.appendChild(t);
  }
  sendLabel();
}
// click = select, double-click = open, ✕ = remove, drag = take it out into another app
let press = null;
$('.tiles').addEventListener('pointerdown', (e) => {
  const t = e.target.closest('.tile');
  if (!t || e.target.closest('.x')) return;
  press = { id: t.dataset.id, x: e.clientX, y: e.clientY, moved: false };
});
$('.tiles').addEventListener('pointermove', (e) => {
  if (!press || press.moved) return;
  if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) { press.moved = true; post({ t: 'tray-drag', id: press.id }); }
});
$('.tiles').addEventListener('pointerup', (e) => {
  const t = e.target.closest('.tile');
  if (e.target.closest('.x') && t) { post({ t: 'tray-remove', id: t.dataset.id }); press = null; return; }
  if (press && !press.moved && t) { S.sel.has(t.dataset.id) ? S.sel.delete(t.dataset.id) : S.sel.add(t.dataset.id); renderTray(); }
  press = null;
});
$('.tiles').addEventListener('dblclick', (e) => { const t = e.target.closest('.tile'); if (t) post({ t: 'tray-open', id: t.dataset.id }); });
$('#send').addEventListener('click', () => {
  if (S.phones === 0) return;
  const ids = S.sel.size ? [...S.sel] : S.tray.map((i) => i.id);
  if (!ids.length) return;
  post({ t: 'send', ids });
  S.sel.clear(); renderTray();
});

// ------------------------------------------------------------------ send to phone
// One transfer at a time: the phone glyph fills with the real bytes the phone has pulled, then shows a check.
const XFER = { files: null, got: new Map(), total: 0, waitT: 0, doneT: 0 };
const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(n < 104857600 ? 1 : 0)} MB`);
function sendLabel() {
  const send = $('#send');
  send.classList.toggle('off', S.phones === 0);
  if (XFER.files) return;                                   // a transfer owns the words until it's done
  $('.send-name').textContent = S.phones === 0 ? 'No Phone' : S.phoneName || 'Your Phone';
  $('.send-sub').textContent = S.phones === 0 ? 'Open AbxDock On Your Phone'
    : send.classList.contains('hot') ? 'Release To Send'
    : S.sel.size ? `Tap To Send ${S.sel.size} Selected` : S.tray.length ? 'Drop Here · Tap To Send All' : 'Drop Files To Send';
}
const got = () => [...XFER.got.values()].reduce((a, b) => a + b, 0);
function onSending(files) {
  if (!files.length) return;
  clearTimeout(XFER.waitT); clearTimeout(XFER.doneT);
  XFER.files = files; XFER.got = new Map(files.map((f) => [f.id, 0])); XFER.total = files.reduce((a, f) => a + f.size, 0) || 1;
  const send = $('#send');
  send.classList.remove('done'); send.classList.add('busy'); send.style.setProperty('--p', 0);
  $('.send-name').textContent = files.length === 1 ? files[0].name : `${files.length} files`;
  $('.send-sub').textContent = `To ${S.phoneName || 'Your Phone'}…`;
  // The app saves straight away; a phone browser waits for a tap on Save.
  XFER.waitT = setTimeout(() => { if (XFER.files && got() === 0) $('.send-sub').textContent = 'Tap Save On Your Phone'; }, 4000);
}
function onSendProgress(m) {
  if (!XFER.files || !XFER.got.has(m.id)) return;
  XFER.got.set(m.id, Math.min(m.sent, m.size));
  const g = got(), p = Math.min(1, g / XFER.total);
  $('#send').style.setProperty('--p', p.toFixed(3));
  $('.send-sub').textContent = `${mb(g)} of ${mb(XFER.total)}`;
  if (g >= XFER.total) sendDone();
}
function sendDone() {
  const send = $('#send'), n = XFER.files.length, first = XFER.files[0].name;
  clearTimeout(XFER.waitT);
  send.classList.remove('busy'); send.classList.add('done');
  $('.send-sub').textContent = `Delivered To ${S.phoneName || 'Your Phone'}`;
  if (!open) showNotice('sent', n === 1 ? `Sent ${first}` : `Sent ${n} files`, S.phoneName);
  XFER.doneT = setTimeout(() => { XFER.files = null; send.classList.remove('done'); send.style.setProperty('--p', 0); sendLabel(); }, 2600);
}

// ------------------------------------------------------------------ the drop animation
// iOS-style: the file lifts off where it was let go, arcs into the little phone and shrinks into its screen; the phone
// swallows it with a springy squish and a ring of light. Web Animations on the compositor, nothing per frame in script.
const SPRING = 'linear(0, .009, .035 2.1%, .141 4.4%, .723 12.9%, .938 16.7%, 1.017 19.4%, 1.067, 1.077 24.6%, 1.054 28.6%, 1.006 35.4%, .994 39.6%, .989 45.4%, 1, 1.002 72.5%, 1)';
function flyToPhone(ids, from) {
  const dev = $('#send .dev');
  if (!dev || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = dev.getBoundingClientRect(), tx = r.left + r.width / 2, ty = r.top + r.height / 2 + 4;
  const sx = from?.x ?? tx - 60, sy = from?.y ?? ty - 40;
  const item = S.tray.find((i) => ids.includes(i.id));
  const f = document.createElement('div');
  f.className = 'flyer';
  f.innerHTML = item?.thumb ? `<img src="${item.thumb}" alt="">` : '<i class="ph-fill ph-file"></i>';
  document.body.appendChild(f);
  // up and over, then down into the phone: a curve made of three legs, eased as one throw
  const mx = (sx + tx) / 2, my = Math.min(sy, ty) - 46;
  const a = f.animate([
    { transform: `translate(${sx}px, ${sy}px) scale(1.12) rotate(-4deg)`, opacity: 1, offset: 0 },
    { transform: `translate(${mx}px, ${my}px) scale(.9) rotate(3deg)`, opacity: 1, offset: .45 },
    { transform: `translate(${tx}px, ${ty - 6}px) scale(.42) rotate(0)`, opacity: .95, offset: .85 },
    { transform: `translate(${tx}px, ${ty}px) scale(.18)`, opacity: 0, offset: 1 },
  ], { duration: 560, easing: 'cubic-bezier(.45, 0, .25, 1)' });
  a.onfinish = a.oncancel = () => f.remove();
  setTimeout(() => {
    dev.animate([{ transform: 'scale(1.12)' }, { transform: 'scale(.9, 1.06)' }, { transform: 'scale(1.06)' }],
      { duration: 520, easing: SPRING, composite: 'replace' });
    $('#send .burst').animate([{ transform: 'scale(.6)', opacity: .9 }, { transform: 'scale(2.6)', opacity: 0 }], { duration: 700, easing: 'cubic-bezier(.2, .7, .3, 1)' });
  }, 470);
}

// ------------------------------------------------------------------ to-do
// Written here, kept by the PC (config), the next one shown on the closed island. Enter adds; the circle ticks it off;
// double-click edits; ✕ deletes.
const tdIn = $('.td-in'), tdList = $('.td-list'), tdTime = $('.td-time'), tdDay = $('.td-day');
let todoWidth = 260, pillKey = '';
const MIN = 60e3, HOUR = 36e5;
// timed first (soonest first), then the rest in the order they were written
const sortTodos = () => S.todos.sort((a, b) => (a.due || Infinity) - (b.due || Infinity) || a.at - b.at);
// The PC decides when a to-do speaks up (Reminders.cs: heads-ups as the time closes in, then the alarm) and sends 'soon';
// the island shows it for a few seconds and gets out of the way.
function popped() { return todoPop ? S.todos.find((t) => t.id === todoPop.id) || null : null; }
function soonTodo(m) {
  if (!S.prefs.todo || open) return;
  if (!S.todos.some((t) => t.id === m.id)) S.todos.push({ id: m.id, text: m.text, due: m.due, at: Date.now(), done: false, repeat: '' });
  todoPop = { id: m.id, until: Date.now() + (m.kind === 'near' ? 11000 : 8000), stage: m.kind };
  pillKey = ''; todoPill(); refresh();
}
setInterval(() => { if (todoPop && Date.now() >= todoPop.until) { todoPop = null; refresh(); } }, 1000);
function dueLabel(due) {
  const d = new Date(due), off = Math.round((dayStart(0) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  const day = off === 0 ? '' : off === -1 ? 'Tmrw ' : off === 1 ? 'Yest ' : d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ';
  return day + clock(due);
}
function untilLabel(due) {
  const m = Math.round((due - Date.now()) / MIN);
  return m > 0 ? (m >= 60 ? `in ${Math.floor(m / 60)}h ${m % 60}m` : `in ${m} min`) : m === 0 ? 'now' : `${-m} min ago`;
}
const dueClass = (due) => !due ? '' : Date.now() >= due ? 'over' : due - Date.now() <= 15 * MIN ? 'soon' : '';
// for the Nook: timed ones due that day; untimed ones on today
const todosOn = (off) => {
  const a = dayStart(off).getTime(), b = a + 864e5;
  return S.todos.filter((t) => (t.due ? t.due >= a && t.due < b : off === 0)).slice(0, 6);
};
const todoEv = (t) => `<div class="ev todo ${dueClass(t.due)}" data-id="${t.id}"><i title="Done"></i><div><b>${esc(t.text)}</b><span>${t.due ? clock(t.due) : 'To-do'}</span></div></div>`;
function finishTodo(id) { S.todos = S.todos.filter((x) => x.id !== id); if (todoPop?.id === id) { todoPop = null; refresh(); } renderTodos(); saveTodos(); }
// Today / Tomorrow for the time being added
tdTime.addEventListener('input', () => tdTime.classList.toggle('set', !!tdTime.value));
tdDay.addEventListener('click', () => { tdDay.textContent = { Today: 'Tomorrow', Tomorrow: 'Daily', Daily: 'Weekdays', Weekdays: 'Today' }[tdDay.textContent] || 'Today'; });
const todoTyping = () => document.activeElement?.closest?.('.p-todo') != null;
const saveTodos = () => post({ t: 'todos', items: S.todos });
function renderTodos(fresh) {
  const keep = new Set([...tdList.children].map((n) => n.dataset.id));
  tdList.innerHTML = '';
  sortTodos();
  for (const t of S.todos) {
    const row = document.createElement('div');
    row.className = 'td' + (fresh === t.id || (!keep.has(t.id) && fresh === '*') ? ' new' : '');
    row.dataset.id = t.id;
    row.innerHTML = '<button class="td-c" aria-label="Done"><svg viewBox="0 0 19 19"><path d="M5.5 9.8l2.6 2.6 5.4-5.6"/></svg></button><span class="td-t"></span><span class="td-due"></span><button class="td-x" aria-label="Delete"><i class="ph ph-x"></i></button>';
    $('.td-t', row).textContent = t.text;
    if (t.due) { $('.td-due', row).textContent = (t.repeat ? '↻ ' : '') + dueLabel(t.due); $('.td-due', row).className = 'td-due ' + dueClass(t.due); }
    row.title = t.text;
    tdList.appendChild(row);
  }
  $('.p-todo').classList.toggle('has', S.todos.length > 0);
  const n = S.todos.length;
  $('#todoN').textContent = n || '';
  $('#todoN').classList.toggle('has', n > 0);
  pillKey = '';
  todoPill();
  renderEvents();
}
// The closed pill: sized to the words (measured off-screen, so it can shrink as well as grow), on whole pixels.
const meter = document.createElement('canvas').getContext('2d');
const textW = (t, font) => { meter.font = font; return meter.measureText(t).width; };
function todoPill() {
  const next = popped();
  const more = next ? untilLabel(next.due) : '';
  const key = next ? next.id + '|' + more : '';
  if (key === pillKey) return;
  pillKey = key;
  $('.td-next').textContent = next ? next.text : '';
  $('.td-more').textContent = more;
  $('.v-todo').classList.toggle('due', !!next && Date.now() >= next.due);
  if (!next) return;
  const w = next ? textW(next.text, '600 12.5px Geist') + (more ? textW(more, '700 11px Geist') + 9 : 0) + 50 : 260;
  todoWidth = Math.round(Math.max(220, Math.min(420, w)) / 4) * 4;
  $('.v-todo').style.setProperty('--tw', todoWidth + 'px');
}
setInterval(() => { if (todoPop && view === 'todo') { pillKey = ''; todoPill(); } }, 5000);
// due labels age: re-colour the list and the Nook once a minute
setInterval(() => { if (S.todos.some((t) => t.due)) { $$('.td', tdList).forEach((r) => { const t = S.todos.find((x) => x.id === r.dataset.id); if (t?.due) $('.td-due', r).className = 'td-due ' + dueClass(t.due); }); renderEvents(); } }, MIN);
function addTodo(text) {
  text = text.trim().slice(0, 200);
  if (!text) return;
  let due = 0, repeat = '';
  if (tdTime.value) {
    const [h, m] = tdTime.value.split(':').map(Number);
    const d = dayStart(tdDay.textContent === 'Tomorrow' ? 1 : 0);
    repeat = { Daily: 'daily', Weekdays: 'weekdays' }[tdDay.textContent] || '';
    d.setHours(h, m, 0, 0);
    due = d.getTime();
    if (due < Date.now() - MIN) due += 864e5;          // a time that's already gone today means tomorrow
  }
  tdTime.value = ''; tdTime.classList.remove('set'); tdDay.textContent = 'Today';
  const t = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, done: false, at: Date.now(), due, repeat };
  S.todos.push(t);
  renderTodos(t.id);
  saveTodos();
}
function completeTodo(row) {
  if (row.classList.contains('done')) return;
  row.classList.add('done');
  setTimeout(() => {
    row.classList.add('gone');
    setTimeout(() => finishTodo(row.dataset.id), 380);
  }, 850);
}
$('.td-add').addEventListener('submit', (e) => { e.preventDefault(); addTodo(tdIn.value); tdIn.value = ''; });
// typing needs the notch to take the keyboard for a moment (it gives it back on blur)
$('.p-todo').addEventListener('pointerdown', (e) => { if (e.target.closest('.td-add, .td-e')) post({ t: 'kbd', on: true }); });
tdTime.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.td-add').requestSubmit(); } });
for (const el of [tdIn, tdTime]) el.addEventListener('blur', () => setTimeout(() => { if (!todoTyping()) post({ t: 'kbd', on: false }); }, 0));
tdIn.addEventListener('keydown', (e) => { if (e.key === 'Escape') { tdIn.value = ''; tdIn.blur(); } });
tdList.addEventListener('click', (e) => {
  const row = e.target.closest('.td');
  if (!row) return;
  if (e.target.closest('.td-c')) completeTodo(row);
  else if (e.target.closest('.td-x')) { row.classList.add('gone'); setTimeout(() => finishTodo(row.dataset.id), 380); }
});
tdList.addEventListener('dblclick', (e) => {
  const row = e.target.closest('.td'), t = row && S.todos.find((x) => x.id === row.dataset.id);
  if (!t || row.querySelector('.td-e')) return;
  const ed = document.createElement('input');
  ed.className = 'td-e'; ed.value = t.text; ed.maxLength = 200;
  $('.td-t', row).replaceWith(ed);
  post({ t: 'kbd', on: true });
  setTimeout(() => { ed.focus({ preventScroll: true }); ed.select(); }, 60);
  const done = (save) => {
    if (save && ed.value.trim()) { t.text = ed.value.trim().slice(0, 200); saveTodos(); }
    renderTodos();
    setTimeout(() => { if (!todoTyping()) post({ t: 'kbd', on: false }); }, 0);
  };
  ed.addEventListener('keydown', (k) => { if (k.key === 'Enter') done(true); if (k.key === 'Escape') done(false); });
  ed.addEventListener('blur', () => done(true), { once: true });
});

// Files dragged in from Explorer: open on the Tray and light up the zone under the pointer.
let dragAt = null;
function onDrag(m) {
  if (m.x != null) dragAt = { x: m.x, y: m.y };
  if (m.state === 'enter') { dragging = true; clearTimeout(leaveT); setTab('tray'); setOpen(true); }
  if (m.state === 'leave') {
    dragging = false; zone('');
    leaveT = setTimeout(() => { if (!inside) setOpen(false); }, 500);
    return;
  }
  const el = document.elementFromPoint(m.x, m.y);
  zone(el?.closest('#send') ? 'send' : el?.closest('#shelf') ? 'shelf' : '');
}
function zone(z) {
  lastZone = z;
  $('#send').classList.toggle('hot', z === 'send');
  $('#shelf').classList.toggle('hot', z === 'shelf');
  sendLabel();
}
function onDropped(m) {
  dragging = false;
  if (lastZone === 'send' && m.ids?.length) { flyToPhone(m.ids, dragAt); post({ t: 'send', ids: m.ids }); }
  else if (lastZone === 'shelf' && m.ids?.length) { S.fresh = new Set(m.ids); renderTray(); setTimeout(() => { S.fresh = null; }, 1500); }
  zone('');
  leaveT = setTimeout(() => { if (!inside) setOpen(false); }, 1400);
}

// ------------------------------------------------------------------ messages from the PC
window.chrome?.webview?.addEventListener('message', (e) => {
  const m = e.data;
  switch (m.t) {
    case 'now': onNow(m); break;
    case 'lyrics': S.lyrics = m.lines && m.lines.length ? m.lines : null; S.lyP = S.lyrics ? chunkLines(LyricFX.prepare(S.lyrics)) : null; S.lyricIdx = -1; nextShown = null; S.lyOff = m.off || 0; showOff(); retire(cur); cur = null; if (!S.lyrics) $('.lyric').classList.remove('on'); break;
    case 'soon': soonTodo(m); break;
    case 'alarm': if (!alarms.some((x) => x.id === m.id)) alarms.push({ id: m.id, text: m.text, due: m.due, kind: m.kind }); showAlarm(); refresh(); break;
    case 'alarm-off': { const i = alarms.findIndex((x) => x.id === m.id); if (i >= 0) alarms.splice(i, 1); showAlarm(); refresh(); break; }
    case 'lyrics-off': S.lyOff = m.off || 0; showOff(); break;
    case 'lvl': onLevel(m.v); break;
    case 'vol':
      S.vol = { level: m.level, muted: m.muted };
      if (m.hud && !hudDrag) showHud('vol', m.level, m.muted);
      break;
    case 'bright':
      S.bright = m.level;
      if (m.hud && !hudDrag && m.level >= 0) showHud('bright', m.level / 100);
      break;
    case 'battery':
      S.battery = { present: m.present, level: m.level, plugged: m.plugged };
      renderBattery();
      if (m.plugChanged && m.plugged && m.present) showCharging();
      break;
    case 'phone': S.phones = m.count; S.phoneName = m.name || ''; renderTray(); renderPhoneBattery(); break;
    case 'buds': onBuds(m.list || [], m.quiet, m.hello); break;
    case 'near':
      drop = { until: Date.now() + 9000 };
      $('.nr-txt b').textContent = m.name || 'Your phone';
      $('.nr-txt small').textContent = m.level >= 0 ? `Brought close · ${m.level}%` : 'Brought close';
      refresh(); setTimeout(refresh, 9100);
      break;
    case 'pbat': S.pbat = m.level < 0 ? null : { level: m.level, charging: m.charging }; renderPhoneBattery(); break;
    case 'sending': onSending(m.files || []); break;
    case 'todos': S.todos = (m.items || []).filter((t) => !t.done); renderTodos(); break;
    case 'send-progress': onSendProgress(m); break;
    case 'rec': S.rec = { on: m.on, started: m.started }; refresh(); break;
    case 'notice': showNotice(m.kind, m.text, m.right || '', m.ms || 2600, m.url || ''); break;
    case 'toast': onToast(m); break;
    case 'toast-gone':                                          // read or cleared on the phone / in Windows
      S.inbox = S.inbox.filter((x) => x.id !== m.id); renderInbox();
      if (toast?.id === m.id && replying !== m.id) { if (toast.call) ringing(false); toast = null; refresh(); }
      break;
    case 'stats': onStats(m); break;
    case 'prefs': onPrefs(m); break;
    case 'cal': S.cal = { events: m.events || [], source: m.source || '', linked: m.linked || 0, loaded: true }; onPrefs({}); buildWeek(); renderEvents(); break;
    case 'papps': S.apps = m.items || []; $('.ap-head b').textContent = m.from ? `${m.from} apps` : 'Phone apps'; renderApps(); break;
    case 'papps-changed': if (tab === 'apps' && open) post({ t: 'phone-apps' }); break;
    case 'tray': S.tray = m.items || []; for (const id of [...S.sel]) if (!S.tray.some((i) => i.id === id)) S.sel.delete(id); renderTray(); break;
    case 'drag': onDrag(m); break;
    case 'dropped': onDropped(m); break;
    case 'demo': if (m.tab) setTab(m.tab); setOpen(!!m.open); break;      // developer preview tour only
  }
});

// Fonts first, so the first frame is already right.
document.fonts.load('600 13px "Inter Display"').finally(() => {
  buildWeek(); renderEvents(); renderBattery(); renderTray(); renderInbox(); refresh(); kick();
  post({ t: 'ready' });
});
