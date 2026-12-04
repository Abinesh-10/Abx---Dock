// Music visuals for the lyrics screen. The PC reports what it is playing about 60 times a second: the strength of the
// kick and sub bass, and 24 loudness levels from low to high (js: {t:'bass', b, k, s}).
// Four styles, picked in Setup, all coloured from the song's cover (or the one colour picked there):
//   Silk    ribbons of light along the bottom, shaped by the spectrum
//   Pulse   the cover beats and throws rings of light
//   Embers  sparks rise off the floor on each hit
//   Quake   deep bass shakes the whole screen: shockwaves, debris, a speaker floor, colour splitting off the cover.
//           Only on fast songs led by their bass (the PC judges that); otherwise it is just the floor, standing still
import { send, on, prefs, buzz } from './core.js';
import { rgbOf } from './palette.js';

let cv = null, g = null, raf = 0, want = false, last = 0;
let ph = 0, b = 0, pk = 0, x = 0, v = 0, W = 0, H = 0, dpr = 1, rgb = '255,255,255', rgbAt = -1e9, heard = 0;

const N = 24, level = new Float32Array(N), goal = new Float32Array(N);
let hit = 0, hitAt = 0;                                            // a new kick: its strength, until a style takes it
let heavy = true, heavyAmt = 0;                                    // the PC's word on whether this music is fast and bass-led
// Others that need the sound levels without the visuals (the Voice screen) share the one subscription.
let levels = false, levelsTo = null;
export function onLevels(fn) { levelsTo = fn; }
export function levelsWanted(v2) {
  v2 = !!v2;
  if (v2 === levels) return;
  levels = v2;
  send({ t: 'bass', on: want || levels });
}
on('bass', (m) => {
  if (levels && m.s) levelsTo?.(m.s);
  b = m.b || 0; pk = Math.max(pk, Math.min(1, (m.k || 0) * 1.15)); heard = performance.now();
  heavy = m.h === undefined ? true : !!m.h;
  if (m.s) for (let i = 0; i < N; i++) goal[i] = (m.s[i] || 0) / 99;
  if (m.k > 0.3 && heard - hitAt > 170) { hit = Math.min(1, m.k); hitAt = heard; }
});
// With the app out of sight (screen off, another app in front) the PC stops sending: 60 messages a second for nothing.
document.addEventListener('visibilitychange', () => { if (want || levels) send({ t: 'bass', on: !document.hidden }); });
on('link', (up) => { if (up && (want || levels)) send({ t: 'bass', on: true }); });

function size() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  W = cv.clientWidth; H = cv.clientHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// The colour picked in Setup, or else the Signal colour (used when there is no cover), read as r,g,b (checked twice a second, so changing it applies at once).
function signal() {
  if (prefs.bassColor && prefs.bassColor !== 'signal') return rgbOf(prefs.bassColor);
  const now = performance.now();
  if (now - rgbAt < 500) return rgb;
  rgbAt = now;
  const probe = signal.p || (signal.p = Object.assign(document.createElement('i'), { hidden: true }));
  if (!probe.isConnected) cv.parentNode.appendChild(probe);
  probe.style.color = 'var(--accent, #fff)';
  const m = getComputedStyle(probe).color.match(/[\d.]+/g);
  if (m && m.length >= 3) rgb = `${m[0]},${m[1]},${m[2]}`;
  return rgb;
}

// colour helpers: the style's colour as r,g,b; neighbours on the colour wheel for the multi-colour styles
const parse = (c) => c.split(',').map(Number);
function tone(c, dh, dl = 0) {
  const [r, g2, b2] = parse(c).map((v) => v / 255);
  const mx = Math.max(r, g2, b2), mn = Math.min(r, g2, b2), d = mx - mn;
  let h = 0, l = (mx + mn) / 2, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d) h = mx === r ? ((g2 - b2) / d) % 6 : mx === g2 ? (b2 - r) / d + 2 : (r - g2) / d + 4;
  h = (h * 60 + dh + 360) % 360;
  if (s > 0.12) { s = Math.min(0.9, Math.max(0.55, s)); l = Math.min(0.72, Math.max(0.52, l)); }   // lively but never garish
  l = Math.min(0.9, Math.max(0.2, l + dl));
  const k = (n) => { const a = s * Math.min(l, 1 - l), p = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(p - 3, 9 - p, 1)))); };
  return `${k(0)},${k(8)},${k(4)}`;
}
const rgba = (c, a) => `rgba(${c},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

// ---- the styles --------------------------------------------------------------------------------------------------

// Three colours off the cover, brightened: read from the colour wash already drawn behind (nothing is loaded again).
// A colour picked in Setup wins over the cover.
let hues = null, huesAt = -1e9;
function colours() {
  const now = performance.now();
  if (hues && now - huesAt < 900) return hues;
  huesAt = now;
  const own = prefs.bassColor && prefs.bassColor !== 'signal';
  const wash = document.getElementById('sbWash');
  if (!own && wash?.classList.contains('on') && wash._still) {
    try {
      const c = wash._still.getContext('2d'), n = wash._still.width;
      hues = [[0.24, 0.3], [0.72, 0.66], [0.5, 0.86]].map(([u, v]) => {
        const d = c.getImageData(Math.floor(u * n), Math.floor(v * n), 1, 1).data;
        return tone(`${d[0]},${d[1]},${d[2]}`, 0, 0.14);
      });
      return hues;
    } catch {}
  }
  const base = signal();
  return (hues = [tone(base, -28, 0.06), tone(base, 0, 0.06), tone(base, 30, 0.1)]);
}

// the spectrum at u (0..1) with the low end in the middle and the highs out at both sides, smoothly interpolated
function at(u) {
  const f = Math.min(1, Math.abs(u - 0.5) * 2) * (N - 1), i = Math.floor(f), t = f - i, s = t * t * (3 - 2 * t);
  return level[i] * (1 - s) + level[Math.min(N - 1, i + 1)] * s;
}

// Silk: translucent ribbons crossing along the bottom, each its own colour and pace; where they overlap the light adds
// up. They swell where the music has energy and settle to a single bright thread in the quiet.
const RIBBONS = [  // colour, wavelengths across, speed, phase, height, opacity
  [0, 1.6, 1.15, 0.0, 1.0, 0.42], [1, 2.3, -0.9, 2.2, 0.82, 0.38], [2, 3.1, 1.6, 4.1, 0.62, 0.34], [1, 4.4, -2.1, 1.1, 0.4, 0.3],
];
function silk(xs, hue) {
  const base = H - H * 0.045, reach = H * (H > W ? 0.1 : 0.13), step = Math.max(4, W / 180);
  g.globalCompositeOperation = 'lighter';
  for (const [c, waves_, speed, off, tall, alpha] of RIBBONS) {
    const col = hue[c], top = [], bot = [];
    for (let px = 0; px <= W + step; px += step) {
      const u = px / W, edge = Math.pow(Math.sin(Math.PI * Math.min(1, u)), 1.4);              // pinched to nothing at both ends
      const amp = reach * tall * edge * (0.08 + 0.92 * at(u)) * (0.55 + 0.45 * xs);
      const y = Math.min(H * 0.04, Math.sin(u * waves_ * 6.283 + ph * speed + off) * amp);   // rises high, dips only to the edge
      const body = amp * (0.16 + 0.34 * Math.abs(Math.sin(u * 3.1 + ph * speed * 0.6 + off)));
      top.push([px, base + y - body]); bot.push([px, base + y * 0.55 + body * 0.35]);
    }
    const trace = (pts, first) => {
      if (first) g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    };
    g.beginPath(); trace(top, true);
    for (let i = bot.length - 1; i >= 0; i--) g.lineTo(bot[i][0], bot[i][1]);
    g.closePath();
    const f = g.createLinearGradient(0, 0, W, 0);
    f.addColorStop(0, rgba(col, 0)); f.addColorStop(0.22, rgba(col, alpha)); f.addColorStop(0.5, rgba(col, alpha * 1.15)); f.addColorStop(0.78, rgba(col, alpha)); f.addColorStop(1, rgba(col, 0));
    g.fillStyle = f; g.fill();
    g.beginPath(); trace(top, true);
    g.strokeStyle = f; g.lineWidth = 1.6; g.stroke();
  }
  const thread = g.createLinearGradient(0, 0, W, 0);
  thread.addColorStop(0, 'rgba(255,255,255,0)'); thread.addColorStop(0.5, rgba('255,255,255', 0.28 + 0.4 * xs)); thread.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = thread; g.fillRect(0, base - 0.75, W, 1.5);
  const floor = g.createLinearGradient(0, H, 0, H - H * 0.24);                              // the ribbons' glow on the floor
  floor.addColorStop(0, rgba(hue[1], 0.1 + 0.2 * xs)); floor.addColorStop(1, rgba(hue[1], 0));
  g.fillStyle = floor; g.fillRect(0, H - H * 0.24, W, H * 0.24);
  g.globalCompositeOperation = 'source-over';
}

// Where the cover sits on screen (looked up now and then; the player may not be showing).
let coverBox = null, coverAt = -1e9;
function cover() {
  const now = performance.now();
  if (now - coverAt < 700) return coverBox;
  coverAt = now;
  const art = document.querySelector('#sbWidget .pl-art'), r = art?.getBoundingClientRect(), o = cv.getBoundingClientRect();
  return (coverBox = r && r.width > 20 ? { x: r.left - o.left, y: r.top - o.top, s: r.width } : null);
}
const rounded = (x, y, w, h, r) => { g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };

// Pulse: the light starts at the cover. A glow breathes behind it with the bass, and every kick sends a ring out that
// grows rounder and fainter as it travels. Drawn only outside the cover, so the picture itself is never veiled.
let rings = [];
function pulse(xs, hue, dt) {
  const c = cover() || { x: W / 2 - Math.min(W, H) * 0.1, y: H / 2 - Math.min(W, H) * 0.1, s: Math.min(W, H) * 0.2 };
  const cx = c.x + c.s / 2, cy = c.y + c.s / 2;
  if (hit) { rings.push({ age: 0, power: 0.45 + 0.55 * hit, colour: hue[rings.length % 3] }); if (rings.length > 7) rings.shift(); }
  g.save();
  if (coverBox) { g.beginPath(); g.rect(0, 0, W, H); rounded(c.x - 1, c.y - 1, c.s + 2, c.s + 2, c.s * 0.045); g.clip('evenodd'); }
  g.globalCompositeOperation = 'lighter';
  const R = c.s * (0.9 + 0.5 * xs);
  const glow = g.createRadialGradient(cx, cy, c.s * 0.42, cx, cy, R);
  glow.addColorStop(0, rgba(hue[0], 0.16 + 0.42 * xs)); glow.addColorStop(0.5, rgba(hue[1], 0.08 + 0.2 * xs)); glow.addColorStop(1, rgba(hue[2], 0));
  g.fillStyle = glow; g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  rings = rings.filter((q) => (q.age += dt) < 1.5);
  for (const q of rings) {
    const t = q.age / 1.5, out = 1 - Math.pow(1 - t, 3), grow = c.s * 0.5 * out, fade = Math.pow(1 - t, 2) * q.power;
    const s = c.s + grow * 2, r = c.s * 0.05 + (s / 2 - c.s * 0.05) * Math.min(1, out * 1.15);
    for (const [wide, al] of [[14 * (1 - t) + 2, 0.1], [5 * (1 - t) + 1, 0.24], [1.5, 0.56]]) {
      g.beginPath(); rounded(cx - s / 2, cy - s / 2, s, s, r);
      g.strokeStyle = rgba(q.colour, al * fade); g.lineWidth = wide; g.stroke();
    }
  }
  g.restore();
}

// Embers: sparks lift off the floor, more and faster the harder the beat, drifting and cooling as they rise. Each is a
// small ready-made glow stamped onto the canvas, which stays cheap with a couple of hundred in the air.
let sparks = [], stamps = null, stampKey = '', owed = 0;
function stamp(colour) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x2 = c.getContext('2d'), f = x2.createRadialGradient(32, 32, 0, 32, 32, 32);
  f.addColorStop(0, 'rgba(255,255,255,.95)'); f.addColorStop(0.12, rgba(colour, 0.95)); f.addColorStop(0.4, rgba(colour, 0.26)); f.addColorStop(1, rgba(colour, 0));
  x2.fillStyle = f; x2.fillRect(0, 0, 64, 64);
  return c;
}
function spark(burst) {
  const u = Math.random(), e = at(u);
  if (sparks.length > 120) sparks.shift();
  sparks.push({ x: u * W, y: H + 8, vx: (Math.random() - 0.5) * W * 0.025, vy: -H * (0.06 + Math.random() * 0.09 + e * 0.08 + burst * 0.16 * Math.random()),
    size: (4 + Math.random() * 11) * (0.7 + e * 0.6 + burst * 0.4), life: 0, ends: 1.6 + Math.random() * 2.4, sway: Math.random() * 6.28, c: Math.floor(Math.random() * 3) });
}
function embers(xs, hue, dt) {
  if (stampKey !== hue.join()) { stampKey = hue.join(); stamps = hue.map(stamp); }
  owed += dt * (3 + 24 * xs * xs);
  while (owed >= 1) { owed--; spark(0); }
  if (hit) for (let i = 0; i < 5 + 11 * hit; i++) spark(hit);
  g.globalCompositeOperation = 'lighter';
  const floor = g.createRadialGradient(W / 2, H * 1.18, 0, W / 2, H * 1.18, W * 0.62);
  floor.addColorStop(0, rgba(hue[0], 0.14 + 0.38 * xs)); floor.addColorStop(1, rgba(hue[0], 0));
  g.fillStyle = floor; g.fillRect(0, 0, W, H);
  sparks = sparks.filter((p) => (p.life += dt) < p.ends && p.y > -30);
  for (const p of sparks) {
    const t = p.life / p.ends;
    p.vy *= Math.exp(-dt * 0.35);                                                           // they slow as they rise
    p.x += (p.vx + Math.sin(p.life * 2.2 + p.sway) * W * 0.012) * dt; p.y += p.vy * dt;
    const s = p.size * (1 - t * 0.55);
    const high = Math.max(0, Math.min(1, (p.y / H - 0.3) / 0.55));                         // gone before they reach the middle of the words
    g.globalAlpha = Math.min(1, p.life * 6) * (1 - t) * (0.2 + 0.8 * high);
    g.drawImage(stamps[p.c], p.x - s, p.y - s, s * 2, s * 2);
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
}

// ---- Quake: the screen itself takes the hit. -----------------------------------------------------------------
// A "deep hit" is a clear, sudden rise in the lowest notes (or a strong kick from the PC). Hits don't pile up: each one
// sets the jolt to its own strength and it is gone in about a quarter of a second, so the screen rests between beats.
//   move, zoom: share of the screen's short side / of its size   tilt: degrees   floor: height of the speaker floor
//   waves, flash: opacity   split: colour fringe on the cover   debris: pieces per hit   rumble: trembling on long notes
const LEVELS = [
  { move: 0.0035, zoom: 0.005, tilt: 0,    floor: 0.35, waves: 0,    flash: 0,    split: 0,     debris: 0,  rumble: 0,    jitter: 0 },   // Gentle: one soft dip
  { move: 0.007,  zoom: 0.010, tilt: 0.15, floor: 0.55, waves: 0.4,  flash: 0,    split: 0,     debris: 5,  rumble: 0,    jitter: 0.6 }, // Hard
  { move: 0.015,  zoom: 0.022, tilt: 0.5,  floor: 0.9,  waves: 0.85, flash: 0.14, split: 0.006, debris: 14, rumble: 0.35, jitter: 1 },   // Insane
];
let trauma = 0, punch = 0, sub = 0, usual = 0, deepAt = 0, flash = 0, flashAt = 0, buzzedAt = 0, waves = [], rubble = [], ripples = [], shaking = false;
const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)');

function deepHit(dt, kick) {
  sub = Math.max(goal[0], goal[1], goal[2]);
  const rise = sub - usual;
  usual += (sub - usual) * (1 - Math.exp(-dt / 0.22));
  const now = performance.now();
  if (now - deepAt < 280) return 0;
  const byRise = rise > 0.22 && sub > 0.58 ? Math.min(1, (sub - 0.45) * 1.2 + rise) : 0;
  const power = Math.max(byRise, kick > 0.6 ? kick : 0);
  if (power) deepAt = now;
  return Math.min(1, power);
}

// smooth jitter: two sines that never line up
const jitter = (t, seed) => Math.sin(t * 40 + seed) * 0.62 + Math.sin(t * 23 + seed * 2.7) * 0.38;

function shake(amount, L) {
  const stage = document.getElementById('sbStage'), wash = document.getElementById('sbWash'), art = document.querySelector('#sbWidget .pl-art'), meta = document.querySelector('#sbWidget .pl-meta');
  if (!stage) return;
  if (!amount) {
    if (!shaking) return;
    shaking = false;
    for (const el of [stage, wash]) if (el) el.style.translate = el.style.rotate = el.style.scale = '';
    for (const el of [art, meta]) if (el) el.style.filter = '';
    return;
  }
  shaking = true;
  const t = performance.now() / 1000, reach = Math.min(W, H) * L.move * amount;
  const x = jitter(t, 1) * reach * L.jitter, y = L.jitter ? jitter(t * 1.13, 4) * reach : reach;   // Gentle only dips, it never rattles
  stage.style.translate = `${x.toFixed(2)}px ${y.toFixed(2)}px`;
  stage.style.rotate = `${(jitter(t * 0.8, 9) * L.tilt * amount).toFixed(3)}deg`;
  stage.style.scale = (1 + punch * L.zoom).toFixed(4);
  if (wash) {                                                      // the colour behind lags the other way, so the screen has depth
    wash.style.translate = `${(-x * 0.6).toFixed(2)}px ${(-y * 0.6).toFixed(2)}px`;
    wash.style.scale = (1.04 + punch * L.zoom * 2).toFixed(4);
  }
  const split = amount > 0.1 ? amount * Math.min(W, H) * L.split : 0;
  const rgbSplit = split > 0.6 ? `drop-shadow(${split.toFixed(1)}px 0 0 rgba(255,30,90,.75)) drop-shadow(${(-split).toFixed(1)}px 0 0 rgba(0,225,255,.75))` : '';
  if (art) art.style.filter = rgbSplit;
  if (meta) meta.style.filter = rgbSplit;
}

function quake(xs, hue, dt) {
  const L = LEVELS[(prefs.quake || 2) - 1] || LEVELS[1];
  heavyAmt += ((heavy ? 1 : 0) - heavyAmt) * (1 - Math.exp(-dt / 0.35));
  const found = deepHit(dt, hit), power = heavy ? found : 0;
  const c = cover(), cx = c ? c.x + c.s / 2 : W / 2, cy = c ? c.y + c.s / 2 : H * 0.62, unit = Math.min(W, H);
  const now = performance.now();
  if (power) {
    trauma = Math.max(trauma, 0.45 + 0.55 * power);
    punch = Math.max(punch, power);
    ripples.push({ age: 0, power });
    if (L.waves && power > 0.65) waves.push({ age: 0, power, c: waves.length % 3 });
    if (L.flash && now - flashAt > 500 && power > 0.7) { flash = power; flashAt = now; }     // at most two a second, and faint
    for (let i = 0; i < Math.round(L.debris * power); i++) {
      const u = Math.random();
      rubble.push({ x: u * W, y: H + 6, vx: (u - 0.5) * W * (0.18 + Math.random() * 0.35), vy: -H * (0.5 + Math.random() * 0.85) * (0.5 + power * 0.6),
        size: 1 + Math.random() * 2.6 + power * 1.6, life: 0, ends: 0.7 + Math.random() * 0.8, c: Math.floor(Math.random() * 3) });
    }
    if (prefs.quakeBuzz && power > 0.45 && now - buzzedAt > 170) { buzzedAt = now; buzz(Math.round(10 + 22 * power * L.floor)); }
  }
  // only Insane keeps trembling through a long low note
  const rumble = heavy ? Math.max(0, sub - 0.72) * L.rumble : 0;
  trauma = Math.max(rumble, trauma - dt * 4);
  punch *= Math.exp(-dt / 0.12);
  flash *= Math.exp(-dt / 0.14);
  shake(calm?.matches ? 0 : Math.max(0.0001, trauma * trauma), L);

  g.globalCompositeOperation = 'lighter';
  // the walls light up on the hit
  if (flash > 0.02) {
    const v = g.createRadialGradient(W / 2, H / 2, unit * 0.42, W / 2, H / 2, Math.hypot(W, H) * 0.56);
    v.addColorStop(0, rgba(hue[0], 0)); v.addColorStop(1, rgba(hue[0], flash * L.flash));
    g.fillStyle = v; g.fillRect(0, 0, W, H);
  }
  // shockwaves from the cover, the colours coming apart as they travel
  waves = waves.filter((w) => (w.age += dt) < 0.75);
  for (const w of waves) {
    const t = w.age / 0.75, out = 1 - Math.pow(1 - t, 3), fade = Math.pow(1 - t, 2) * w.power * L.waves;
    const r = unit * 0.2 + Math.hypot(W, H) * 0.62 * out, apart = 2 + 14 * t * L.waves;
    for (const [dx, colour, alpha, wide] of [[-apart, '255,40,100', 0.3, 5], [apart, '0,220,255', 0.3, 5], [0, hue[w.c], 0.55, 14], [0, '255,255,255', 0.4, 2]]) {
      g.beginPath(); g.arc(cx + dx, cy, r, 0, Math.PI * 2);
      g.strokeStyle = rgba(colour, alpha * fade); g.lineWidth = wide * (1 - t * 0.6); g.stroke();
    }
  }
  // the floor is a speaker: it bulges with the low end and each hit runs out along it from the middle
  ripples = ripples.filter((q) => (q.age += dt) < 0.9);
  const base = H - H * 0.035, step = Math.max(5, W / 150);
  const height = (u) => {
    const d = Math.abs(u - 0.5) * 2;
    let y = at(u) * H * 0.1 * (1 - d * 0.5) + sub * H * 0.06 * Math.exp(-d * d * 7);
    for (const q of ripples) { const where = q.age / 0.9 * 1.15; y += q.power * H * 0.09 * L.floor * (1 - q.age / 0.9) * Math.exp(-Math.pow((d - where) * 11, 2)); }
    return y * (0.45 + 0.55 * heavyAmt);
  };
  for (const [scale, colour, alpha] of [[1.35, hue[2], 0.16], [1, hue[0], 0.34], [0.6, hue[1], 0.42]]) {
    g.beginPath(); g.moveTo(0, H);
    for (let px = 0; px <= W + step; px += step) g.lineTo(px, base - height(Math.min(1, px / W)) * scale);
    g.lineTo(W, H); g.closePath();
    const f = g.createLinearGradient(0, base - H * 0.16, 0, H);
    f.addColorStop(0, rgba(colour, alpha + 0.12 * punch * L.floor)); f.addColorStop(1, rgba(colour, 0.04));
    g.fillStyle = f; g.fill();
  }
  g.beginPath();
  for (let px = 0; px <= W + step; px += step) { const y = base - height(Math.min(1, px / W)) * 1.35; if (px) g.lineTo(px, y); else g.moveTo(px, y); }
  g.strokeStyle = rgba('255,255,255', 0.2 + 0.4 * punch * L.floor); g.lineWidth = 1.4 + punch * L.floor; g.stroke();
  // debris thrown off the floor, streaked by its own speed
  if (rubble.length > 190) rubble.splice(0, rubble.length - 190);
  rubble = rubble.filter((p) => (p.life += dt) < p.ends && p.y < H + 30);
  g.lineCap = 'round';
  for (const p of rubble) {
    p.vy += H * 1.5 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    const fade = 1 - p.life / p.ends;
    g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
    g.strokeStyle = rgba(hue[p.c], 0.85 * fade); g.lineWidth = p.size; g.stroke();
  }
  // streaks rushing outwards on the biggest drops
  if (L.rumble && punch > 0.6) {
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + ((i * 7) % 5) * 0.09, from = unit * (0.72 + ((i * 13) % 7) * 0.05), len = unit * 0.18 * punch;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * from, cy + Math.sin(a) * from); g.lineTo(cx + Math.cos(a) * (from + len), cy + Math.sin(a) * (from + len));
      g.strokeStyle = rgba('255,255,255', 0.2 * (punch - 0.6)); g.lineWidth = 1.5; g.stroke();
    }
  }
  g.globalCompositeOperation = 'source-over';
}
function stopQuake() { shake(0); trauma = punch = flash = usual = sub = 0; waves = []; rubble = []; ripples = []; }

// each style, and how much the cover itself moves with the beat under it
const STYLES = { silk: [silk, 0.45], pulse: [pulse, 1], embers: [embers, 0.45], quake: [quake, 0.7] };
// The cover itself moves with the beat, by a few per cent. Set on the cover alone (a variable on the whole screen would
// make the browser restyle every lyric word each frame), and as `scale`, which doesn't fight the cover's own transforms.
function beat(v2) {
  const art = document.querySelector('#sbWidget .pl-art');
  if (!art || (art._beat != null && Math.abs(v2 - art._beat) < 0.004 && v2)) return;
  art._beat = v2;
  art.style.scale = v2 ? (1 + v2 * 0.036).toFixed(4) : '';
}

function frame(ts) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.05, (ts - (last || ts)) / 1000); last = ts;
  if (performance.now() - heard > 300) b = 0;                      // the PC sends nothing while it is silent
  pk *= Math.exp(-dt / 0.22);                                      // a hit rings out over ~0.2 s
  const target = Math.min(1, pk * 0.8 + b * 0.4);
  const k = 200, c = 2 * Math.sqrt(k);                             // critically damped: quick, never wobbles
  v += ((target - x) * k - v * c) * dt; x += v * dt; if (x < 0) { x = 0; v = 0; }

  ph += dt * (0.45 + 2.2 * x);                                    // the styles' motion speeds up with the bass
  if (!W || W !== cv.clientWidth || H !== cv.clientHeight) size();
  g.clearRect(0, 0, W, H);
  // each level leaps up to meet the music and falls back more gently
  const quiet = performance.now() - heard > 300;
  for (let i = 0; i < N; i++) {
    const to = quiet ? 0 : goal[i];
    level[i] += (to - level[i]) * (1 - Math.exp(-dt / (to > level[i] ? 0.035 : 0.17)));
  }
  const [draw, move] = STYLES[prefs.bassStyle] || STYLES.silk;
  const xs = Math.min(1, x);
  if (draw !== quake && shaking) stopQuake();                       // another style was just picked
  beat(xs * (draw === quake && !heavy ? 0.3 : move));
  draw(xs, colours(), dt);
  hit = 0;
}

export function bassWanted(v2) {
  v2 = !!v2;
  if (v2 === want) return;
  want = v2;
  cv = cv || document.getElementById('sbBass');
  if (!cv) return;
  send({ t: 'bass', on: want || levels });
  if (v2) { g = g || cv.getContext('2d'); W = 0; last = 0; cancelAnimationFrame(raf); raf = requestAnimationFrame(frame); }
  else { cancelAnimationFrame(raf); raf = 0; b = pk = x = v = hit = 0; level.fill(0); goal.fill(0); rings = []; sparks = []; beat(0); stopQuake(); if (g) g.clearRect(0, 0, W, H); }
}
