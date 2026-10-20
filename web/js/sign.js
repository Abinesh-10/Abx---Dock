// Signature pad: smooth strokes, transparent HD PNG export, save / copy / paste on the PC.
import { $, api, toast, buzz } from './core.js';

const wrap = $('#signWrap'), cv = $('#sign'), ctx = cv.getContext('2d');
const INKS = [['#141414', 'Black'], ['#1d3b8f', 'Blue'], ['#a8222b', 'Red']];
const WIDTHS = [2.2, 3.6, 5.6];
let ink = INKS[0][0], width = WIDTHS[1];
let strokes = [], cur = null;

function picker(host, items, make, pick) {
  items.forEach((it, i) => {
    const b = document.createElement('button');
    make(b, it);
    b.classList.toggle('on', i === (items === WIDTHS ? 1 : 0));
    b.onclick = () => { pick(it); [...host.children].forEach((x) => x.classList.toggle('on', x === b)); };
    host.appendChild(b);
  });
}
picker($('#inks'), INKS, (b, [c, n]) => { b.style.background = c; b.setAttribute('aria-label', n + ' ink'); }, ([c]) => { ink = c; });
picker($('#widths'), WIDTHS, (b, w) => { b.innerHTML = `<i style="height:${w * 0.8}px"></i>`; b.setAttribute('aria-label', `Stroke ${w}`); }, (w) => { width = w; });

function paint(c, list, scale = 1, ox = 0, oy = 0) {
  c.lineCap = c.lineJoin = 'round';
  for (const s of list) {
    c.strokeStyle = c.fillStyle = s.color;
    const p = s.pts;
    if (p.length === 1) { c.beginPath(); c.arc((p[0].x - ox) * scale, (p[0].y - oy) * scale, s.w * scale / 2, 0, 7); c.fill(); continue; }
    for (let i = 1; i < p.length; i++) {                 // per-segment width gives gentle pressure variation
      const a = p[i - 1], b = p[i], m = i < p.length - 1 ? { x: (b.x + p[i + 1].x) / 2, y: (b.y + p[i + 1].y) / 2 } : b;
      const s0 = i === 1 ? a : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      c.lineWidth = s.w * (0.55 + 0.9 * b.p) * scale;
      c.beginPath();
      c.moveTo((s0.x - ox) * scale, (s0.y - oy) * scale);
      c.quadraticCurveTo((b.x - ox) * scale, (b.y - oy) * scale, (m.x - ox) * scale, (m.y - oy) * scale);
      c.stroke();
    }
  }
}

function redraw() {
  const d = devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.setTransform(d, 0, 0, d, 0, 0);
  paint(ctx, cur ? [...strokes, cur] : strokes);
  wrap.classList.toggle('used', strokes.length > 0 || !!cur);
}
export function resizeSign() {
  const d = devicePixelRatio || 1, r = wrap.getBoundingClientRect();
  if (!r.width) return;
  cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d);
  redraw();
}
addEventListener('resize', resizeSign);

const pt = (e) => {
  const r = cv.getBoundingClientRect();
  const p = e.pointerType === 'pen' && e.pressure ? e.pressure : 0.5;
  return { x: e.clientX - r.left, y: e.clientY - r.top, p };
};
cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); cur = { color: ink, w: width, pts: [pt(e)] }; redraw(); });
cv.addEventListener('pointermove', (e) => {
  if (!cur) return;
  for (const ev of (e.getCoalescedEvents ? e.getCoalescedEvents() : [e])) cur.pts.push(pt(ev));
  redraw();
});
const up = () => { if (cur) { strokes.push(cur); cur = null; redraw(); } };
cv.addEventListener('pointerup', up);
cv.addEventListener('pointercancel', up);

$('#signUndo').onclick = () => { strokes.pop(); redraw(); buzz(8); };
$('#signClear').onclick = () => { strokes = []; redraw(); buzz(8); };

function exportPng() {
  if (!strokes.length) { toast('Draw a signature first'); return null; }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const s of strokes) for (const p of s.pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const pad = 12 + width * 2, S = 3;                    // 3x for a crisp result
  const w = Math.ceil((x1 - x0 + pad * 2) * S), h = Math.ceil((y1 - y0 + pad * 2) * S);
  const o = document.createElement('canvas'); o.width = w; o.height = h;
  paint(o.getContext('2d'), strokes, S, x0 - pad, y0 - pad);
  return o.toDataURL('image/png');
}

async function act(action, ok) {
  const png = exportPng();
  if (!png) return;
  try {
    const r = await api('sign', { png, action });
    if (!r.ok) throw new Error((await r.json()).error || 'failed');
    toast(ok);
  } catch (e) { toast('Failed: ' + e.message); }
}
$('#signSave').onclick = () => act('save', 'Saved to Pictures\\AbxDock on your PC');
$('#signCopy').onclick = () => act('copy', 'On your PC clipboard');
$('#signPaste').onclick = () => act('paste', 'Pasted into the active window');
