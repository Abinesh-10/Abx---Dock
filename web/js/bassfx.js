// Bass light for the lyrics screen: the PC reports the strength of the kick and sub bass of what it is playing (js: {t:'bass', b, k}).
// A thin arc of light in the Signal colour sits in each rounded corner of the screen and stretches along both edges with
// the bass, fading out at its ends. Nothing near the lyrics moves. Driven by one spring, so it never jitters.
import { send, on, prefs } from './core.js';
import { rgbOf } from './palette.js';

let cv = null, g = null, raf = 0, want = false, last = 0;
let b = 0, pk = 0, x = 0, v = 0, W = 0, H = 0, dpr = 1, rgb = '255,255,255', rgbAt = -1e9, heard = 0;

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

function frame(ts) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.05, (ts - (last || ts)) / 1000); last = ts;
  if (performance.now() - heard > 300) b = 0;                      // the PC sends nothing while it is silent
  pk *= Math.exp(-dt / 0.22);                                      // a hit rings out over ~0.2 s
  const target = Math.min(1, pk * 0.8 + b * 0.4);
  const k = 200, c = 2 * Math.sqrt(k);                             // critically damped: quick, never wobbles
  v += ((target - x) * k - v * c) * dt; x += v * dt; if (x < 0) { x = 0; v = 0; }

  if (!W || W !== cv.clientWidth || H !== cv.clientHeight) size();
  g.clearRect(0, 0, W, H);
  if (x < 0.01) return;
  const c3 = signal(), xs = Math.min(1, x), m = Math.min(W, H);
  const r = Math.max(18, Math.min(42, m * 0.08)), len = m * (0.04 + 0.32 * xs), a = Math.min(1, xs * 6) * (0.45 + 0.55 * xs);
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
