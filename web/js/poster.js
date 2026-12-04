// "The Print": when a song's last line has been sung, the colours flip like a sheet going through a press, every line
// drops into place the way it was sung this time, and the title is stamped underneath. Hold it to keep the picture.
import { native, api, toast, buzz } from './core.js';

let cv = null, g = null, raf = 0, born = 0, info = null, blocks = [], title = null;
const FONT = (px) => `900 ${px}px "Inter Display", "Noto Sans Tamil", sans-serif`;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const out = (x) => 1 - Math.pow(1 - clamp(x), 3);
const inOut = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(2 - 2 * x, 3) / 2; };
// a landing that goes a touch past and settles, like type pressed into paper
const stamp = (x) => { x = clamp(x); const c = 1.9; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };

const SWEEP = 0.62, EACH = 0.5;
const gapFor = (n) => Math.min(0.11, 1.7 / Math.max(1, n));           // a long song's lines still land within two seconds

export const posterShown = () => !!cv?.isConnected && !cv.hidden;
export const posterAge = () => (posterShown() ? (performance.now() - born) / 1000 : 0);
export function hidePoster() {
  cancelAnimationFrame(raf); raf = 0;
  if (cv) { cv.hidden = true; cv.width = cv.height = 0; }            // the memory goes back
  blocks = []; title = null; info = null;
}

function recolour(src, colour) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const x = c.getContext('2d');
  x.drawImage(src, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = colour;
  x.fillRect(0, 0, c.width, c.height);
  return c;
}

// The lines go into columns, read downwards, each justified to its column; the column count that prints them largest wins.
function arrange(list, x0, y0, w, h) {
  let best = null;
  for (let cols = 1; cols <= Math.min(4, list.length); cols++) {
    const gutter = w * 0.045, cw = (w - gutter * (cols - 1)) / cols;
    const ratios = list.map((c) => c.height / c.width);
    const median = [...ratios].sort((a, b) => a - b)[Math.floor(ratios.length / 2)];
    const heights = ratios.map((r) => cw * Math.min(r, median * 1.7));          // one short word doesn't swallow the page
    const space = cw * median * 0.2, total = heights.reduce((s, v) => s + v + space, 0);
    const columns = [[]];
    let used = 0, done = 0;
    list.forEach((c, i) => {
      const col = columns[columns.length - 1];
      if (col.length && columns.length < cols && (done + heights[i] / 2 > (total * columns.length) / cols || list.length - i <= cols - columns.length)) { columns.push([]); used = 0; }
      columns[columns.length - 1].push({ img: c, h: heights[i], i });
      used += heights[i]; done += heights[i] + space;
    });
    const tallest = Math.max(...columns.map((col) => col.reduce((s, b) => s + b.h + space, -space)));
    const k = Math.min(1, h / tallest), area = cw * k * tallest * k * columns.length;
    if (!best || area > best.area) best = { area, k, cw, gutter, space, columns, tallest };
  }
  const { k, cw, gutter, space, columns, tallest } = best;
  const width = columns.length * cw * k + (columns.length - 1) * gutter * k;
  const left = x0 + (w - width) / 2, top = y0 + (h - tallest * k) / 2, placed = [];
  columns.forEach((col, ci) => {
    let y = top + (tallest * k - col.reduce((s, b) => s + b.h * k + space * k, -space * k)) / 2;
    for (const b of col) {
      placed.push({ img: b.img, i: b.i, x: left + ci * (cw + gutter) * k, y, w: cw * k, h: b.h * k });
      y += (b.h + space) * k;
    }
  });
  return placed;
}

function paint(t) {
  const W = cv.width, H = cv.height, { ink, paper } = info;
  g.clearRect(0, 0, W, H);
  // the press: a solid sheet of the ink colour rises over the screen
  const up = inOut(t / SWEEP);
  g.fillStyle = ink;
  g.beginPath();
  const edge = H * (1 - up), lean = H * 0.16 * Math.sin(Math.PI * up);
  g.moveTo(0, edge + lean); g.lineTo(W, edge - lean); g.lineTo(W, H); g.lineTo(0, H);
  g.closePath(); g.fill();
  if (t < SWEEP * 0.8) return;

  const gap = gapFor(blocks.length);
  for (const b of blocks) {
    const at = SWEEP * 0.8 + b.i * gap, f = (t - at) / EACH;
    if (f <= 0) continue;
    const s = stamp(f), side = b.i % 2 ? 1 : -1;
    const w = b.w * (1 + (1 - s) * 0.45), h = b.h * (1 + (1 - s) * 1.1);
    g.globalAlpha = out(f * 2.2);
    g.drawImage(b.img, b.x - (w - b.w) / 2 + side * (1 - out(f)) * W * 0.16, b.y - (h - b.h) / 2, w, h);
    g.globalAlpha = 1;
  }

  const t1 = SWEEP * 0.8 + blocks.length * gap + EACH * 0.7;
  const f = (t - t1) / 0.65;
  if (f > 0) {
    // the title, stretched across the foot, rises out of its own baseline
    const k = stamp(f);
    g.drawImage(title.img, title.x, title.base - title.h * k, title.w, Math.max(1, title.h * k));
    g.fillStyle = paper;
    g.globalAlpha = out((t - t1 - 0.2) / 0.5);
    g.fillRect(title.x, title.rule, title.w * inOut((t - t1) / 0.8), Math.max(2, H * 0.004));
    g.font = `700 ${title.small}px "Inter Display", "Noto Sans Tamil", sans-serif`;
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    g.fillText(info.artist || '', title.x, title.foot, title.w * 0.62);
    g.textAlign = 'right';
    g.fillText(info.date, title.x + title.w, title.foot);
    g.globalAlpha = 1;
  }
}
const settled = () => SWEEP * 0.8 + blocks.length * gapFor(blocks.length) + EACH * 0.7 + 1.1;

function tick() {
  const t = (performance.now() - born) / 1000;
  paint(Math.min(t, settled()));
  raf = t < settled() ? requestAnimationFrame(tick) : 0;             // once it has landed, nothing more is drawn
}

/** face: the Voice section. lines: canvases of the sung lines, in order. */
export function showPoster(face, lines, { name, artist, ink, paper }) {
  if (!cv) {
    cv = document.createElement('canvas');
    cv.className = 'vo-poster';
    g = null;
  }
  if (cv.parentNode !== face) face.appendChild(cv);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.hidden = false;
  const W = (cv.width = Math.round(face.clientWidth * dpr)), H = (cv.height = Math.round(face.clientHeight * dpr));
  g = cv.getContext('2d');
  info = { ink, paper, artist, name, date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) };
  const m = Math.round(Math.min(W, H) * 0.065), portrait = H > W;
  const titleH = H * (portrait ? 0.12 : 0.19), footer = H * 0.062;
  blocks = arrange(lines.map((c) => recolour(c, paper)), m, m, W - m * 2, H - m * 2.2 - titleH - footer - H * 0.055);     // air above the title

  const heading = (name || '').replace(/\s*[([].*$/, '').trim().toUpperCase() || 'UNTITLED';
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = FONT(200);
  const mt = probe.measureText(heading), asc = Math.ceil(mt.actualBoundingBoxAscent), desc = Math.ceil(mt.actualBoundingBoxDescent);
  const img = document.createElement('canvas');
  img.width = Math.max(1, Math.ceil(mt.actualBoundingBoxLeft + mt.actualBoundingBoxRight));
  img.height = Math.max(1, asc + desc + 2);
  const x = img.getContext('2d');
  x.font = FONT(200); x.fillStyle = paper;
  x.fillText(heading, mt.actualBoundingBoxLeft, asc + 1);
  const wide = W - m * 2, h = Math.min(titleH, (wide * img.height) / img.width * 2.6);
  const w = Math.min(wide, (h * img.width) / img.height * 2.4);
  const rule = H - m - footer;
  title = { img, x: m, w: wide, h, base: rule - H * 0.018, rule, foot: H - m + H * 0.004, small: Math.round(H * (portrait ? 0.018 : 0.032)) };
  if (w < wide) title.img = pad(img, wide / w);                        // a very short title keeps its letter shapes
  born = performance.now();
  cancelAnimationFrame(raf);
  tick();
}
function pad(img, times) {
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * times); c.height = img.height;
  c.getContext('2d').drawImage(img, 0, 0);
  return c;
}

/** Saves the finished picture: to the phone's Pictures, or failing that to the PC. */
export async function keepPoster() {
  if (!posterShown()) return;
  paint(settled());
  const file = `${(info.name || 'song').replace(/[^\p{L}\p{N} ]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'song'}-print.png`;
  const url = cv.toDataURL('image/png');
  buzz(14);
  if (native?.saveImage) return toast(native.saveImage(url.split(',')[1], file) ? 'Saved to Pictures › AbxDock' : 'Couldn’t save it');
  try { const r = await api('card', { png: url }); toast(r.ok ? 'Saved on your PC and copied' : 'The PC couldn’t take it'); }
  catch { Object.assign(document.createElement('a'), { href: url, download: file }).click(); toast('Saved'); }
}
