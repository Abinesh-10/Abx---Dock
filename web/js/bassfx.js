// Bass light for the lyrics screen: the PC reports the strength of the kick and sub bass of what it is playing (js: {t:'bass', b, k}).
// Four styles (Corners, Halo, Waves, Aurora; picked in Setup). Corners: a thin arc of light in the Signal colour sits in each rounded corner of the screen and stretches along both edges with
// the bass, fading out at its ends. Nothing near the lyrics moves. Driven by one spring, so it never jitters.
import { send, on, prefs } from './core.js';
import { rgbOf } from './palette.js';

let cv = null, g = null, raf = 0, want = false, last = 0;
let ph = 0, b = 0, pk = 0, x = 0, v = 0, W = 0, H = 0, dpr = 1, rgb = '255,255,255', rgbAt = -1e9, heard = 0;

on('bass', (m) => { b = m.b || 0; pk = Math.max(pk, Math.min(1, (m.k || 0) * 1.15)); heard = performance.now(); });
on('link', (up) => { if (up && want) send({ t: 'bass', on: true }); });

function size() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  W = cv.clientWidth; H = cv.clientHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// The bass line's colour from Setup (its own pick, or the Signal colour), read as r,g,b (checked twice a second, so changing it applies at once).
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

// One corner: from a point along the top or bottom edge, round the corner, and along the side edge, each arm `len` long.
// (cx, cy) is the corner of the screen, (sx, sy) which way is inward. Fades out towards both ends.
function corner(cx, cy, sx, sy, r, len, rgbc, a) {
  const ix = cx + sx * IN, iy = cy + sy * IN;
  const path = () => {
    g.beginPath();
    g.moveTo(ix + sx * (r + len), iy);
    g.lineTo(ix + sx * r, iy);
    g.arcTo(ix, iy, ix, iy + sy * r, r);
    g.lineTo(ix, iy + sy * (r + len));
  };
  const fade = g.createRadialGradient(ix, iy, 0, ix, iy, r + len);
  fade.addColorStop(0, `rgba(${rgbc},${a.toFixed(3)})`);
  fade.addColorStop(0.45, `rgba(${rgbc},${a.toFixed(3)})`);
  fade.addColorStop(1, `rgba(${rgbc},0)`);
  g.lineCap = 'round'; g.lineJoin = 'round';
  path(); g.strokeStyle = fade; g.globalAlpha = 0.18; g.lineWidth = 10; g.stroke();       // soft bloom
  g.globalAlpha = 1; g.lineWidth = 2.6; g.stroke();                                    // the line
  const core = g.createRadialGradient(ix, iy, 0, ix, iy, (r + len) * 0.8);
  core.addColorStop(0, `rgba(255,255,255,${(a * 0.55).toFixed(3)})`);
  core.addColorStop(1, 'rgba(255,255,255,0)');
  g.strokeStyle = core; g.lineWidth = 1; g.stroke();                                   // a fine bright centre
}
const IN = 9;

// ---- the other three styles. Thin, soft light at the screen's edge; nothing near the lyrics moves. ----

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

// the screen's outline as a rounded rectangle (arcTo only, so it works in every WebView)
function outline(x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arcTo(x + w, y, x + w, y + r, r); g.lineTo(x + w, y + h - r);
  g.arcTo(x + w, y + h, x + w - r, y + h, r); g.lineTo(x + r, y + h); g.arcTo(x, y + h, x, y + h - r, r); g.lineTo(x, y + r); g.arcTo(x, y, x + r, y, r); g.closePath();
}

// Halo: a ribbon of light round the whole screen that slowly turns through neighbouring colours (the Siri glow), swelling
// and brightening with the bass; the light also leaks a little way inwards.
function halo(xs, c, a) {
  const r = Math.max(22, Math.min(46, Math.min(W, H) * 0.09)), cols = [tone(c, -26), tone(c, -9), c, tone(c, 9), tone(c, 24)];
  const fill = (alpha) => {
    if (!g.createConicGradient) { const f = g.createLinearGradient(0, 0, W, H); cols.forEach((k, n) => f.addColorStop(n / (cols.length - 1), rgba(k, alpha))); return f; }
    const f = g.createConicGradient(ph * 0.55, W / 2, H / 2), seq = [...cols, ...cols.slice(0, -1).reverse()];
    seq.forEach((k, n) => f.addColorStop(n / (seq.length - 1), rgba(k, alpha)));
    return f;
  };
  g.lineJoin = 'round';
  g.save(); outline(IN, IN, W - 2 * IN, H - 2 * IN, r); g.clip();
  for (let k = 14; k >= 1; k--) { g.strokeStyle = fill(a * 0.011); g.lineWidth = 2 * k * (3.2 + 5.5 * xs); g.stroke(); }   // leaks inwards, fading out smoothly
  g.restore();
  outline(IN, IN, W - 2 * IN, H - 2 * IN, r);
  g.strokeStyle = fill(a * 0.16); g.lineWidth = 8 + 26 * xs; g.stroke();
  g.strokeStyle = fill(a * 0.40); g.lineWidth = 3.5 + 7 * xs; g.stroke();
  g.strokeStyle = fill(Math.min(1, a * 0.95)); g.lineWidth = 1.7 + 1.6 * xs; g.stroke();
}

// Waves: three silky layers rise from the bottom edge and swell with the bass, each a neighbouring colour, drifting at their own pace.
function waves(xs, c, a) {
  const layers = [[tone(c, -30), 0.0, 1.0, 0.55, 0.9], [c, 1.9, 0.78, 0.8, 1.15], [tone(c, 32), 3.7, 0.58, 1.05, 1.4]];
  const reach = H * (0.025 + 0.085 * xs);
  for (const [col, off, amp, len, spd] of layers) {
    const A = reach * 0.34 * amp * (0.6 + 0.4 * xs), base = reach * 0.62 * amp + H * 0.004, wl = W * len;
    const y = (px) => H - base - A * (Math.sin((px / wl) * 6.283 + ph * spd + off) + 0.4 * Math.sin((px / wl) * 12.566 - ph * spd * 1.3 + off * 2));
    g.beginPath(); g.moveTo(0, H);
    for (let px = 0; px <= W + 6; px += 6) g.lineTo(px, y(px));
    g.lineTo(W, H); g.closePath();
    const f = g.createLinearGradient(0, H - base - A * 1.5, 0, H);
    f.addColorStop(0, rgba(col, 0)); f.addColorStop(0.5, rgba(col, a * 0.10 * amp)); f.addColorStop(1, rgba(col, a * 0.36 * amp));
    g.fillStyle = f; g.fill();
    g.beginPath(); for (let px = 0; px <= W + 6; px += 6) (px ? g.lineTo(px, y(px)) : g.moveTo(px, y(px)));
    g.strokeStyle = rgba(col, a * 0.5 * amp); g.lineWidth = 1.3; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke();
  }
}

// Aurora: soft pools of light drift along the screen's edges in neighbouring shades of the colour and swell with the bass,
// like light spilling in from outside the glass. No lines at all.
const POOLS = [  // x, y (fractions of the screen), size, hue shift, drift speed, phase
  [0.12, 1.02, 1.00, -30, 0.55, 0.0], [0.50, 1.06, 1.15, 0, 0.42, 2.1], [0.88, 1.02, 1.00, 30, 0.6, 4.2],
  [0.10, -0.02, 0.62, 18, 0.5, 1.3], [0.90, -0.02, 0.62, -18, 0.46, 3.4],
  [-0.02, 0.5, 0.5, 10, 0.38, 5.1], [1.02, 0.5, 0.5, -10, 0.34, 0.7],
];
function aurora(xs, c, a) {
  const m = Math.min(W, H), cols = new Map();
  g.globalCompositeOperation = 'lighter';
  for (const [fx, fy, sz, dh, sp, off] of POOLS) {
    const col = cols.get(dh) || cols.set(dh, tone(c, dh, 0.06)).get(dh);
    const x0 = W * fx + Math.sin(ph * sp + off) * W * 0.07, y0 = H * fy + Math.cos(ph * sp * 0.8 + off) * H * 0.035;
    const R = m * (0.32 + 0.34 * xs) * sz, al = Math.min(1, a * (0.34 + 0.55 * xs) * Math.min(1, sz + 0.25));
    const f = g.createRadialGradient(x0, y0, 0, x0, y0, R);
    f.addColorStop(0, rgba(col, al)); f.addColorStop(0.3, rgba(col, al * 0.6)); f.addColorStop(0.65, rgba(col, al * 0.2)); f.addColorStop(1, rgba(col, 0));
    g.fillStyle = f; g.fillRect(x0 - R, y0 - R, 2 * R, 2 * R);
  }
  g.globalCompositeOperation = 'source-over';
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
  if (x < 0.01) return;
  const c3 = signal(), xs = Math.min(1, x), m = Math.min(W, H);
  const r = Math.max(18, Math.min(42, m * 0.08)), len = m * (0.04 + 0.32 * xs), a = Math.min(1, xs * 6) * (0.45 + 0.55 * xs);
  const style = prefs.bassStyle;
  if (style === 'halo') return halo(xs, c3, a);
  if (style === 'waves') return waves(xs, c3, a);
  if (style === 'aurora') return aurora(xs, c3, a);
  corner(0, 0, 1, 1, r, len, c3, a);
  corner(W, 0, -1, 1, r, len, c3, a);
  corner(0, H, 1, -1, r, len, c3, a);
  corner(W, H, -1, -1, r, len, c3, a);
}

export function bassWanted(v2) {
  v2 = !!v2;
  if (v2 === want) return;
  want = v2;
  cv = cv || document.getElementById('sbBass');
  if (!cv) return;
  send({ t: 'bass', on: v2 });
  if (v2) { g = g || cv.getContext('2d'); W = 0; last = 0; cancelAnimationFrame(raf); raf = requestAnimationFrame(frame); }
  else { cancelAnimationFrame(raf); raf = 0; b = pk = x = v = 0; if (g) g.clearRect(0, 0, W, H); }
}
