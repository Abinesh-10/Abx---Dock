// Screen: the PC's display, live. H.264 from the PC's GPU encoder, decoded here by the phone's video hardware
// (WebCodecs), drawn to a canvas. Touch drives the PC's mouse where the finger is:
// tap = click, drag = drag, long-press = right-click, two fingers = scroll. The stream only runs while this view is open.
import { $, S, send, vk, buzz, api, toast, native, store } from './core.js';

const cv = $('#scr'), hint = $('#scrHint');
const g = cv.getContext('2d', { alpha: false, desynchronized: true });
let ws = null, dec = null, waitKey = true, ts = 0, size = null, retry = 0, timer = 0, live = false, linger = 0;
const early = [];                       // frames that arrive while the decoder is still being set up
let codecOk = store.get('abx.codec');
let shown = 0, dropped = 0, statT = 0, noPic = 0;
// What this phone sees is written to the PC (diag.log), so a stream that won't play can be diagnosed without a cable.
const diag = (tag, data) => { try { api('diag', { tag, ...data }).catch(() => {}); } catch {} };
// How the phone reaches the PC decides how much video it can take: cable, Wi-Fi, or far away (Tailscale).
const quality = () => (native?.route?.() === 'tailscale' ? 'remote' : native?.route?.() === 'usb' ? 'usb' : 'wifi');

export function startScreen() {
  live = true;
  clearTimeout(linger);
  if (!('VideoDecoder' in window)) {
    say('This phone’s browser can’t play the live screen (it needs a secure connection). Open it in the AbxDock app.');
    diag('novd', { secure: window.isSecureContext, proto: location.protocol, host: location.host });
    return;
  }
  if (ws && ws.readyState <= 1) return;         // still streaming from a moment ago: the picture is already live
  open();
}
// Out of sight (screen off, another app in front) the stream stops at once: decoding video nobody sees drains a battery.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && ws) { clearTimeout(timer); clearTimeout(linger); clearInterval(statT); const was = live; live = false; close(); live = was; }
  else if (!document.hidden && live) startScreen();
});
// Leaving the view keeps the stream for a little while, so coming straight back is instant.
export function stopScreen() {
  live = false; clearTimeout(timer); clearTimeout(linger); clearInterval(statT);
  setFull(false);
  linger = setTimeout(close, 20000);
}
function close() {
  if (live) return;
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  if (dec && dec.state !== 'closed') dec.close();
  dec = null; early.length = 0;
}

function say(t) { hint.textContent = t; hint.hidden = !t; }

function open() {
  say('Connecting to the PC screen…');
  waitKey = true;
  noPic = 0; shown = 0; dropped = 0;
  const q = quality();
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/screen?t=${S.token}&q=${q}`);
  diag('open', { q, secure: window.isSecureContext, proto: location.protocol, route: native?.route?.() || '' });
  clearInterval(statT);
  statT = setInterval(() => {
    if (!live) return;
    if (shown) { diag('stat', { fps: Math.round(shown / 2), dropped, q: dec?.decodeQueueSize || 0 }); noPic = 0; }
    else if (++noPic >= 2) { say('Waiting for the picture… (tap the PC screen view again if it stays blank)'); diag('nopic', { ws: ws?.readyState, dec: dec?.state || 'none' }); }
    shown = 0; dropped = 0;
  }, 2000);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data);
      if (m.t === 'screen') { size = m; cv.width = m.w; cv.height = m.h; setup(); place(); diag('hdr', { w: m.w, h: m.h, fps: m.fps, mbps: m.mbps, level: m.level }); }
      return;
    }
    const b = new Uint8Array(e.data);
    const key = b[0] === 1;
    if (!dec || dec.state !== 'configured') { if (key) early.length = 0; if (key || early.length) early.push(b); return; }
    if (waitKey && !key) return;
    if (dec.decodeQueueSize > 3 && !key) { dropped++; return; }             // the phone is behind: drop until it catches up
    waitKey = false;
    feed(b, key);
  };
  ws.onopen = () => { retry = 0; };
  ws.onclose = (e) => { diag('close', { code: e.code, live }); if (live) timer = setTimeout(open, Math.min(4000, 500 * ++retry)); say('Reconnecting…'); };
  ws.onerror = () => diag('wserr', {});
}

function feed(b, key) {
  try { dec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: (ts += 16667), data: b.subarray(1) })); } catch { waitKey = true; }
}

async function setup() {
  if (dec && dec.state !== 'closed') dec.close();
  dec = new VideoDecoder({
    output: (frame) => { g.drawImage(frame, 0, 0, cv.width, cv.height); frame.close(); shown++; if (!hint.hidden) say(''); },
    error: (e) => { diag('decerr', { msg: String(e?.message || e) }); waitKey = true; setTimeout(setup, 300); },
  });
  // High profile; the stream carries its own SPS/PPS (Annex B), so no description is needed.
  // The codec that worked last time is configured straight away, with no probing.
  const cfg = (codec) => ({ codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware', codedWidth: size.w, codedHeight: size.h });
  const go = (codec) => {
    dec.configure(cfg(codec)); waitKey = true;
    const q = early.splice(0);                        // the current picture the PC sent on joining
    for (const f of q) { const k = f[0] === 1; if (waitKey && !k) continue; waitKey = false; feed(f, k); }
  };
  if (codecOk) { try { go(codecOk); return; } catch { codecOk = null; } }
  for (const codec of ['avc1.640033', 'avc1.64002A', 'avc1.640028', 'avc1.4D4028', 'avc1.42E01F']) {
    try {
      if ((await VideoDecoder.isConfigSupported(cfg(codec))).supported) {
        codecOk = codec; store.set('abx.codec', codec); diag('codec', { codec });
        go(codec); return;
      }
    } catch {}
  }
  say('This phone can’t decode the PC’s video.');
  diag('nocodec', {});
}

// ---------------------------------------------------------------- touch → PC mouse
// Where on the PC screen a finger is (the canvas is letterboxed with object-fit: contain).
function pos(e) {
  const r = cv.getBoundingClientRect();
  if (!size) return null;
  const k = Math.min(r.width / size.w, r.height / size.h);
  const w = size.w * k, h = size.h * k, x0 = r.left + (r.width - w) / 2, y0 = r.top + (r.height - h) / 2;
  const x = (e.clientX - x0) / w, y = (e.clientY - y0) / h;
  return x < 0 || y < 0 || x > 1 || y > 1 ? null : { x, y };
}
const tx = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

const fingers = new Map();
let t = null, press = 0, raf = 0, pending = null;
cv.addEventListener('pointerdown', (e) => {
  cv.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (fingers.size === 2) {                                   // two fingers: scrolling, not clicking
    clearTimeout(press);
    if (t?.dragging) tx({ a: 'up', ...t.p });
    t = { scroll: true, y: avgY(), x: avgX() };
    return;
  }
  const p = pos(e);
  if (!p) return;
  t = { p, x: e.clientX, y: e.clientY, dragging: false, done: false };
  tx({ a: 'move', ...p });
  press = setTimeout(() => { if (t && !t.dragging) { t.done = true; buzz(18); tx({ a: 'right', ...t.p }); } }, 520);
});
cv.addEventListener('pointermove', (e) => {
  if (!fingers.has(e.pointerId)) return;
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!t) return;
  if (t.scroll) {
    const dy = avgY() - t.y, dx = avgX() - t.x;
    if (Math.abs(dy) >= 6) { tx({ a: 'wheel', d: Math.round(dy * 4) }); t.y = avgY(); }
    if (Math.abs(dx) >= 6) { tx({ a: 'hwheel', d: Math.round(-dx * 4) }); t.x = avgX(); }
    return;
  }
  if (t.done) return;
  if (!t.dragging && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 9) {
    clearTimeout(press);
    t.dragging = true;
    tx({ a: 'down', ...t.p });
  }
  if (t.dragging) {
    pending = pos(e) || pending;
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (pending) tx({ a: 'move', ...pending }); });
  }
});
const end = (e) => {
  fingers.delete(e.pointerId);
  clearTimeout(press);
  if (!t) return;
  if (t.scroll) { if (fingers.size === 0) t = null; return; }
  if (t.dragging) tx({ a: 'up', ...(pos(e) || pending || t.p) });
  else if (!t.done && e.type === 'pointerup') { buzz(8); tx({ a: 'click', ...t.p }); }
  t = null;
};
cv.addEventListener('pointerup', end);
cv.addEventListener('pointercancel', end);
cv.addEventListener('contextmenu', (e) => e.preventDefault());
const avgY = () => [...fingers.values()].reduce((s, f) => s + f.y, 0) / fingers.size;
const avgX = () => [...fingers.values()].reduce((s, f) => s + f.x, 0) / fingers.size;

// ---------------------------------------------------------------- typing
const kbd = $('#scrKbd'), field = $('#scrType');
kbd.onclick = () => { field.value = ''; field.focus(); };
field.addEventListener('input', () => {
  const v = field.value;
  if (v) { send({ t: 'text', s: v }); field.value = ''; }
});
field.addEventListener('keydown', (e) => {
  const map = { Backspace: 8, Enter: 13, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
  if (map[e.key]) { e.preventDefault(); vk(map[e.key]); }
});

// ---------------------------------------------------------------- where the buttons sit
// Never on top of the PC's picture if it can be helped: its bottom-right corner is the Windows tray, which gets tapped a
// lot. Black bars beside the picture take them as a column, bars under it as a row; with no bars at all they fold into a
// small tab halfway down the edge.
const wrap = $('#scrWrap'), bar = $('#scrBar');
function place() {
  if (!size) return;
  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (!w || !h) return;
  const k = Math.min(w / size.w, h / size.h), side = (w - size.w * k) / 2, under = (h - size.h * k) / 2;
  const pos = side >= 52 ? 'side' : under >= 56 ? 'under' : 'tuck';
  if (bar.dataset.pos !== pos) { bar.dataset.pos = pos; bar.classList.remove('open'); }
  bar.style.setProperty('--gap', `${Math.floor(side)}px`);
}
new ResizeObserver(place).observe(wrap);
let fold = 0;
$('#scrMore').onclick = () => {
  buzz(8);
  const open = bar.classList.toggle('open');
  clearTimeout(fold);
  if (open) fold = setTimeout(() => bar.classList.remove('open'), 5000);
};

// ---------------------------------------------------------------- full screen
// Just the PC's picture, edge to edge: no rail, no header. A small button (or the phone's back) brings them back.
const app = $('#app');
function setFull(on) {
  app.classList.toggle('scr-full', on);
  $('#scrFull i').className = 'ph ' + (on ? 'ph-corners-in' : 'ph-corners-out');
  if (!native && on) document.documentElement.requestFullscreen?.().catch(() => {});
  if (!native && !on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
$('#scrFull').onclick = () => { buzz(8); setFull(!app.classList.contains('scr-full')); };
addEventListener('keydown', (e) => { if (e.key === 'Escape' && app.classList.contains('scr-full')) setFull(false); });

// This device as another monitor of the PC, through Spacedesk's own viewer (shown when it is installed).
if (window.AbxNative?.hasSpacedesk?.()) { $('#scrSpace').hidden = false; $('#scrSpace').onclick = () => { buzz(10); window.AbxNative.openSpacedesk(); }; }

// The other way round: this phone's screen in a window on the PC (scrcpy, full mouse and keyboard control there).
$('#scrPhone').onclick = async () => {
  buzz(10);
  toast('Opening your phone on the PC…');
  try { toast((await (await api('phone/mirror', {})).json()).msg, 3200); } catch { toast('Couldn’t reach the PC'); }
};
