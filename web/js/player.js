// Standby's player layout, in the spirit of Apple Music's full screen: the cover, the song and its controls on one side,
// the lyrics on the other, over a soft wash of the cover's colours. standby.js owns the lyric lines; this owns the rest.
import { $, S, send, buzz } from './core.js';
import { getNow, seekTo, flipPlaying } from './nowplaying.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (s) => (!isFinite(s) || s < 0 ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const clamp = (x) => Math.max(0, Math.min(1, x));
const set = (el, prop, v) => { if (el && el[prop] !== v) el[prop] = v; };

// The transport icons, drawn here as vectors in the shape iOS uses: round-cornered and sharp at any pixel density.
const svg = (box, body) => `<svg viewBox="${box}" fill="currentColor" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${body}</svg>`;
const ICON = {
  prev: svg('0 0 52 32', '<path d="M24 6v20L6.5 16zM46 6v20L28.5 16z" stroke-width="5"/>'),
  next: svg('0 0 52 32', '<path d="M6 6v20l17.5-10zM28 6v20l17.5-10z" stroke-width="5"/>'),
  play: svg('0 0 36 36', '<path d="M10 7v22l19-11z" stroke-width="5"/>'),
  pause: svg('0 0 36 36', '<g stroke="none"><rect x="7" y="4" width="8.6" height="28" rx="2.6"/><rect x="20.4" y="4" width="8.6" height="28" rx="2.6"/></g>'),
};

// The PC does the playing, so the controls need it; on the phone alone the screen shows the song and nothing to press.
export const canControl = () => !S.offline;
export const media = (cmd, v) => send(v === undefined ? { t: 'media', cmd } : { t: 'media', cmd, v });

export function shell() {
  return `<div class="pl">
    <div class="pl-side">
      <div class="pl-art"><i class="ph-fill ph-music-notes"></i><img alt=""></div>
      <div class="pl-meta"><b><i></i></b><span><i></i></span><em class="pl-note"></em></div>
      <div class="pl-prog pl-ui"><div class="pl-track" data-s="seek"><i></i></div><div class="pl-times"><span class="pl-el"></span><span class="pl-rm"></span></div></div>
      <div class="pl-ctl pl-ui">
        <button data-c="prev" aria-label="Previous">${ICON.prev}</button>
        <button data-c="toggle" class="pl-play" aria-label="Play or pause">${ICON.pause}</button>
        <button data-c="next" aria-label="Next">${ICON.next}</button>
      </div>
    </div>
    <div class="pl-words"></div>
  </div>`;
}

// ---- the colour wash: patches of the cover's colours that keep moving past one another, as in Apple Music. The patches
// are blurred once per song; each frame only places them on a tiny canvas that the screen stretches, so it costs little.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let washUrl = '', scene = null, before = null, since = 0, washRaf = 0, washLast = 0, layer = null;

const square = (n) => Object.assign(document.createElement('canvas'), { width: n, height: n });
function lightness(g, n) {
  try {
    const d = g.getImageData(0, 0, n, n).data;
    let sum = 0, weight = 0;
    for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] / 255; sum += a * (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]); weight += a; }
    return weight ? sum / weight / 255 : 0.35;
  } catch { return 0.35; }                                          // a cover the browser won't let us read
}

// one quarter of the cover as a round, soft-edged patch; a pale one is toned down so white words stay readable over it
function patch(img, qx, qy) {
  const n = 64, c = square(n), g = c.getContext('2d'), w = img.naturalWidth / 2, h = img.naturalHeight / 2;
  g.filter = 'blur(7px) saturate(2.3)';
  g.drawImage(img, qx * w, qy * h, w, h, -n * 0.15, -n * 0.15, n * 1.3, n * 1.3);
  g.filter = 'none';
  const lum = lightness(g, n);
  if (lum > 0.46) { g.globalCompositeOperation = 'source-atop'; g.fillStyle = `rgba(0,0,0,${(1 - 0.46 / lum).toFixed(2)})`; g.fillRect(0, 0, n, n); }
  g.globalCompositeOperation = 'destination-in';
  const f = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  f.addColorStop(0, '#000'); f.addColorStop(0.45, 'rgba(0,0,0,.8)'); f.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = f; g.fillRect(0, 0, n, n);
  return c;
}

// where each patch travels: home x, y; how far it wanders; its size; the seconds for a trip across, down and round
const PATHS = [
  [0.28, 0.30, 0.34, 0.26, 1.15, 29, 37, 41], [0.76, 0.26, 0.30, 0.30, 0.95, 23, 31, -33],
  [0.30, 0.76, 0.36, 0.24, 1.00, 35, 26, -47], [0.72, 0.74, 0.30, 0.32, 1.20, 27, 43, 38],
];
function paintScene(g, n, sc, t) {
  const turn = (t / 95) * 6.283;
  g.save(); g.translate(n / 2, n / 2); g.rotate(turn); g.drawImage(sc.base, -n * 0.8, -n * 0.8, n * 1.6, n * 1.6); g.restore();
  PATHS.forEach(([x, y, ax, ay, size, tx, ty, tr], i) => {
    const px = n * (x + ax * Math.sin((t / tx) * 6.283 + i * 1.7)), py = n * (y + ay * Math.cos((t / ty) * 6.283 + i * 2.9));
    const s = n * size * (1 + 0.16 * Math.sin((t / (tx + ty)) * 12.566 + i));
    g.save(); g.translate(px, py); g.rotate((t / tr) * 6.283); g.drawImage(sc.patches[i], -s / 2, -s / 2, s, s); g.restore();
  });
}

function washFrame(ts) {
  const cv = $('#sbWash'), stand = $('#standby');
  if (!scene || !cv.classList.contains('on') || stand.hidden) { washRaf = 0; return; }
  washRaf = requestAnimationFrame(washFrame);
  if (ts - washLast < 31 || stand.classList.contains('gaming')) return;     // the colours drift over half a minute: 30 a second is plenty
  washLast = ts;
  const g = cv.getContext('2d'), n = cv.width, t = calm.matches ? 0 : ts / 1000;
  const mix = before ? Math.min(1, (performance.now() - since) / 1800) : 1;
  paintScene(g, n, mix < 1 ? before : scene, t);
  if (mix < 1) {                                                     // one song's colours melt into the next's
    layer = layer || square(n);
    paintScene(layer.getContext('2d'), n, scene, t);
    g.globalAlpha = mix * mix * (3 - 2 * mix); g.drawImage(layer, 0, 0); g.globalAlpha = 1;
  } else before = null;
}
const flow = () => { if (!washRaf) washRaf = requestAnimationFrame(washFrame); };
document.addEventListener('abx-standby', flow);

export function wash(url) {
  const cv = $('#sbWash');
  if (!cv || url === washUrl) return;
  washUrl = url;
  if (!url) return cv.classList.remove('on');
  const img = new Image();
  img.onload = () => {
    if (washUrl !== url) return;
    const n = cv.width, base = square(n), g = base.getContext('2d');
    g.filter = 'blur(12px) saturate(2)';
    g.drawImage(img, -n * 0.2, -n * 0.2, n * 1.4, n * 1.4);
    g.filter = 'none';
    g.fillStyle = 'rgba(0,0,0,.34)'; g.fillRect(0, 0, n, n);        // darker underneath, so the moving patches show
    const next = { base, patches: [patch(img, 0, 0), patch(img, 1, 0), patch(img, 0, 1), patch(img, 1, 1)] };
    before = cv.classList.contains('on') ? scene : null;
    since = performance.now();
    scene = next;
    // a pale cover is dimmed more than a dark one, so white words read the same on every song
    const still = square(n), sg = still.getContext('2d');
    paintScene(sg, n, next, 0);
    cv._still = still;                                              // the visuals take their colours from this
    cv.style.setProperty('--wash', Math.max(0.35, Math.min(0.92, 0.24 / Math.max(0.05, lightness(sg, n)))).toFixed(2));
    if (!before) cv.getContext('2d').drawImage(still, 0, 0);
    cv.classList.add('on');
    flow();
  };
  img.src = url;
}

// ---- the progress bar being dragged ----
let drag = null;

// Called every frame while the player shows; touches the page only when something changed.
export function paint(box) {
  const n = getNow(), pl = box.querySelector('.pl');
  if (!pl) return;
  drift(pl, n);
  const play = pl.querySelector('.pl-play');
  if (play._on !== n.playing) { play._on = n.playing; play.innerHTML = n.playing ? ICON.pause : ICON.play; }
  cover(pl, n.artUrl);
  pl.classList.toggle('paused', !n.playing);
  const ui = canControl();
  if (pl._ui !== ui) { pl._ui = ui; pl.classList.toggle('nopc', !ui); }
  const prog = pl.querySelector('.pl-prog');
  set(prog, 'hidden', !n.dur);
  const at = drag?.kind === 'seek' ? drag.v * n.dur : n.cur;
  if (n.dur) {
    prog.querySelector('i').style.transform = `scaleX(${clamp(at / n.dur).toFixed(4)})`;
    set(prog.querySelector('.pl-el'), 'textContent', fmt(at));
    set(prog.querySelector('.pl-rm'), 'textContent', '−' + fmt(n.dur - at));
  }
}

export function meta(box, n, title) {
  const m = box.querySelector('.pl-meta');
  if (!m) return;
  m.querySelector('b i').textContent = title;
  m.querySelector('span i').textContent = [n.artist, n.album].filter(Boolean).join(' — ');
  refit(box);
  cover(box, n.artUrl);
}

// Plays an entrance again on something already on screen.
export function replay(el, name = 'swap') {
  if (!el) return;
  el.classList.remove(name);
  void el.offsetWidth;
  el.classList.add(name);
}

// A name too long for its row glides along it and back, as in Apple Music, instead of being cut to "…".
export function refit(box) {
  requestAnimationFrame(() => {
    for (const row of box.querySelectorAll('.pl-meta b, .pl-meta span')) {
      row.classList.remove('mq');
      const over = row.firstElementChild.scrollWidth - row.clientWidth;
      if (over < 4) continue;
      row.style.setProperty('--d', `${-over - 2}px`);
      row.style.setProperty('--t', `${Math.max(8, over / 24 + 6).toFixed(1)}s`);
      row.classList.add('mq');
    }
  });
}
addEventListener('resize', () => { const box = $('#sbWidget'); if (box?.querySelector('.pl')) refit(box); });

// Untimed words move along with the song, gently; a finger on them takes over for a while.
let handled = 0;
function drift(pl, n) {
  const el = pl.querySelector('.plain');
  if (!el || !n.dur || !n.playing || performance.now() - handled < 12000) return;
  const to = clamp((n.cur / n.dur - 0.1) / 0.8) * (el.scrollHeight - el.clientHeight);
  if (Math.abs(to - el.scrollTop) > 1) el.scrollTop += (to - el.scrollTop) * 0.04;
}

// The cover can change under a song (a sharper copy arrives a moment later): the new picture is loaded first and then
// swapped in, so nothing blinks.
function cover(box, url) {
  const art = box.querySelector('.pl-art');
  if (!art || art._url === url) return;
  art._url = url;
  if (!url) { art.classList.remove('ok'); return art.querySelectorAll('img').forEach((i) => i.remove()); }
  const next = new Image();
  next.alt = '';
  next.onload = () => {
    if (art._url !== url) return;
    const before = [...art.querySelectorAll('img')];
    next.className = before.some((i) => i.src) ? 'in' : '';
    art.appendChild(next);
    art.classList.add('ok');
    wash(url);
    setTimeout(() => before.forEach((i) => i.remove()), 750);
  };
  next.src = url;
}

// ---- touch: the buttons and the two bars. standby.js leaves touches on .pl-ui alone, so none of them wake the screen. ----
const root = $('#standby');
const fraction = (track, x) => { const r = track.getBoundingClientRect(); return clamp((x - r.left) / r.width); };
function dragTo(x, done) {
  if (!drag) return;
  drag.v = fraction(drag.track, x);
  drag.track.firstElementChild.style.transform = `scaleX(${drag.v.toFixed(4)})`;
  if (done) {
    const n = getNow();
    if (n.dur) { const to = +(drag.v * n.dur).toFixed(2); media('seek', to); seekTo(to); }
  }
}
root.addEventListener('pointerdown', (e) => {
  if (!e.target.closest?.('.pl-ui')) return;
  if (e.target.closest('.plain')) { handled = performance.now(); return; }          // left alone, so it scrolls
  e.preventDefault();
  const btn = e.target.closest('button[data-c]');
  if (btn) {
    buzz(8);
    media(btn.dataset.c);
    if (btn.dataset.c === 'toggle') flipPlaying();
    return;
  }
  // the whole row is the touch target, not just the thin bar
  const track = e.target.closest('.pl-prog')?.querySelector('.pl-track');
  if (!track) return;
  drag = { kind: track.dataset.s, track, id: e.pointerId, v: 0 };
  track.parentElement.classList.add('dragging');
  root.setPointerCapture?.(e.pointerId);
  dragTo(e.clientX);
});
root.addEventListener('pointermove', (e) => { if (drag?.id === e.pointerId) dragTo(e.clientX); });
const drop = (e, apply) => {
  if (drag?.id !== e.pointerId) return;
  if (apply) dragTo(e.clientX, true);
  drag.track.parentElement.classList.remove('dragging');
  drag = null;
};
root.addEventListener('pointerup', (e) => drop(e, true));
root.addEventListener('pointercancel', (e) => drop(e, false));
