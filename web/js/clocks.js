// Three full-screen clocks in the manner of Apple's StandBy, each drawn as one SVG so it scales to any screen.
//   Bold    huge digits, edge to edge, in one colour
//   Float   bubbly numerals that overlap, glow where they cross, and drift gently
//   World   a map of dots lit by the real daylight, your place marked, a few cities' times under it
// Swipe up or down on Bold and Float to change their colour.
import { prefs, savePrefs } from './core.js';

export const CLOCKS = ['bold', 'float', 'world'];
const NS = 'http://www.w3.org/2000/svg';
const tall = matchMedia('(max-aspect-ratio: 1/1)');

function make(tag, attrs = {}, parent) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent?.appendChild(el);
  return el;
}
const set = (el, attrs) => { for (const [k, v] of Object.entries(attrs)) if (el.getAttribute(k) !== String(v)) el.setAttribute(k, v); };
const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const day = (d) => `${d.toLocaleDateString('en-GB', { weekday: 'long' })}  ${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'long' })}`;

// colours for Bold; pairs (alternating digits) for Float
const SOLID = ['#ff9f0a', '#ff453a', '#30d158', '#64d2ff', '#bf8bff', '#ffd60a', '#f2f2f7'];
const PAIRS = [['#f4553f', '#fb857c'], ['#2f9bf0', '#ff9f43'], ['#8f5bff', '#ff6fb5'], ['#12b886', '#8ce99a'], ['#ff8a00', '#ffd43b'], ['#d6d9e0', '#9aa0ad']];
const tintOf = (face, list) => list[(prefs[`tint_${face}`] || 0) % list.length];
export function cycleTint(face, step) {
  const list = face === 'bold' ? SOLID : face === 'float' ? PAIRS : null;
  if (!list) return false;
  prefs[`tint_${face}`] = ((prefs[`tint_${face}`] || 0) + step + list.length) % list.length;
  savePrefs();
  return true;
}

// Digits sit in fixed slots, so nothing shifts as the numbers change. Upright screens put hours over minutes.
function slots(text, wide, colon, line) {
  const [h, m] = text.split(':');
  const out = [];
  if (tall.matches) {
    [h, m].forEach((group, row) => [...group].forEach((c, i) => out.push({ c, x: (i - (group.length - 1) / 2) * wide, y: row * line })));
    return { out, width: 2 * wide, height: 2 * line, colon: null };
  }
  const total = (h.length + m.length) * wide + colon;
  let x = -total / 2;
  for (const c of h) { out.push({ c, x: x + wide / 2, y: 0 }); x += wide; }
  const at = x + colon / 2;
  x += colon;
  for (const c of m) { out.push({ c, x: x + wide / 2, y: 0 }); x += wide; }
  return { out, width: total, height: line, colon: at };
}

// ---- Bold ----------------------------------------------------------------------------------------------------------
function bold(svg, d, text, ap) {
  const s = slots(text, 268, 132, 400), color = tintOf('bold', SOLID);
  const width = tall.matches ? 640 : 1220, height = tall.matches ? 1040 : 560;
  set(svg, { viewBox: `${-width / 2} 0 ${width} ${height}` });
  while (svg.querySelectorAll('.cb-d').length < s.out.length) make('text', { class: 'cb-d', 'text-anchor': 'middle' }, svg);
  const els = svg.querySelectorAll('.cb-d');
  els.forEach((el, i) => {
    const slot = s.out[i];
    el.style.display = slot ? '' : 'none';
    if (!slot) return;
    set(el, { x: slot.x, y: 390 + slot.y, fill: color });
    put(el, slot.c);
  });
  let dots = svg.querySelector('.cb-c');
  if (!dots) { dots = make('g', { class: 'cb-c' }, svg); make('circle', { r: 36, cy: 174 }, dots); make('circle', { r: 36, cy: 330 }, dots); }
  dots.style.display = s.colon === null ? 'none' : '';
  if (s.colon !== null) set(dots, { transform: `translate(${s.colon} 0)`, fill: color });
  const foot = svg.querySelector('.cb-day') || make('text', { class: 'cb-day', 'text-anchor': 'middle', x: 0 }, svg);
  set(foot, { y: 390 + s.height - 400 + 120, fill: color });
  put(foot, day(d) + (ap ? `  ·  ${ap}` : ''));
}

// ---- Float ---------------------------------------------------------------------------------------------------------
function float(svg, d, text) {
  const s = slots(text, 262, 120, 430), pair = tintOf('float', PAIRS);
  const width = tall.matches ? 660 : 1240, height = tall.matches ? 960 : 600;
  set(svg, { viewBox: `${-width / 2} 0 ${width} ${height}` });
  while (svg.querySelectorAll('.cf-slot').length < s.out.length) {
    const g = make('g', { class: 'cf-slot' }, svg), bob = make('g', { class: 'cf-bob' }, g);
    make('text', { class: 'cf-d', 'text-anchor': 'middle', y: 0 }, bob);
  }
  const lean = [-4, 3, -2, 4];
  svg.querySelectorAll('.cf-slot').forEach((g, i) => {
    const slot = s.out[i];
    g.style.display = slot ? '' : 'none';
    if (!slot) return;
    // the digits crowd each other a little, which is what makes them overlap
    set(g, { transform: `translate(${slot.x * (tall.matches ? 0.86 : 0.88)} ${(tall.matches ? 390 : 468) + slot.y}) rotate(${lean[i % 4]})` });
    const el = g.querySelector('.cf-d');
    set(el, { fill: pair[i % 2], stroke: pair[i % 2] });
    if (el.textContent !== slot.c) {
      const first = el.textContent === '';
      el.textContent = slot.c;
      if (!first) el.animate([{ transform: 'scale(.55)', opacity: 0 }, { transform: 'scale(1.08)', opacity: 1, offset: 0.65 }, { transform: 'scale(1)', opacity: 1 }], { duration: 700, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  });
  let dots = svg.querySelector('.cf-c');
  if (!dots) { dots = make('g', { class: 'cf-c' }, svg); make('circle', { r: 50, cy: 214 }, dots); make('circle', { r: 50, cy: 398 }, dots); }
  svg.appendChild(dots);                                             // above the digits it overlaps
  dots.style.display = s.colon === null ? 'none' : '';
  if (s.colon !== null) set(dots, { transform: `translate(${s.colon} 0)` });
}

// ---- World ---------------------------------------------------------------------------------------------------------
// the continents as rough outlines (longitude, latitude): enough for a map made of dots
const LAND = [
  '-168,66 -156,71 -125,70 -95,69 -82,73 -62,60 -55,52 -66,45 -70,42 -76,35 -81,31 -80,25 -84,30 -90,29 -97,26 -97,21 -92,18 -87,21 -84,15 -79,9 -85,10 -92,15 -105,20 -114,31 -117,33 -124,40 -124,48 -135,58 -150,60 -165,55 -160,60',
  '-73,78 -45,60 -20,70 -18,80 -35,83 -60,82',
  '-79,9 -72,12 -60,11 -50,0 -35,-6 -39,-15 -48,-25 -58,-35 -62,-40 -66,-45 -69,-52 -72,-54 -75,-50 -72,-35 -70,-18 -76,-14 -81,-5 -78,1',
  '-17,15 -17,21 -10,30 -6,36 10,37 20,32 32,31 35,24 43,11 51,12 48,4 40,-3 40,-15 35,-24 27,-34 18,-35 12,-17 9,-1 9,5 -8,4',
  '44,-16 50,-15 47,-25 44,-23',
  '-10,36 -9,43 -1,43 -5,48 2,51 8,54 8,57 5,59 5,62 14,68 25,71 40,67 60,70 60,45 48,43 40,43 28,41 24,35 20,40 14,45 18,40 16,38 10,44 3,43 -2,37',
  '-5,50 1,51 0,53 -2,56 -5,58 -6,55 -3,54 -5,52',
  '60,70 75,73 105,78 140,73 170,70 180,68 180,65 163,60 156,51 150,59 140,54 135,44 129,35 126,38 122,40 121,31 110,20 108,16 106,9 100,13 104,1 98,8 97,16 91,22 86,20 80,15 77,8 73,18 68,24 57,25 48,30 50,26 56,26 59,22 52,17 43,12 39,21 35,28 35,36 28,37 28,41 40,43 48,43 60,45',
  '130,31 136,35 141,36 142,43 145,44 140,41 137,37 131,34', '95,5 106,-6 104,-5 98,2', '106,-6 116,-9 120,-9 108,-7', '109,1 117,7 119,0 114,-4', '132,-2 150,-6 147,-9 138,-8',
  '120,18 124,13 126,7 122,10', '113,-22 122,-17 130,-12 137,-12 136,-15 142,-11 146,-19 153,-26 150,-37 140,-38 131,-31 115,-34', '172,-35 178,-38 174,-41 170,-46 167,-45', '80,9 82,7 80,6',
].map((p) => p.split(' ').map((q) => q.split(',').map(Number)));
const inside = (lon, lat, poly) => {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};
const STEP = 3.2;
let dotsList = null;
const dots = () => dotsList || (dotsList = (() => {
  const out = [];
  for (let lat = 76; lat >= -55; lat -= STEP) for (let lon = -176; lon <= 180; lon += STEP) if (LAND.some((p) => inside(lon, lat, p))) out.push([lon, lat]);
  return out;
})());
// how high the sun stands at a place right now (the cosine of its angle from straight overhead)
function sunAt(d, lon, lat) {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0), n = (d.getTime() - start) / 86400000;
  const dec = (-23.44 * Math.PI / 180) * Math.cos((2 * Math.PI / 365) * (n + 10));
  const hours = d.getUTCHours() + d.getUTCMinutes() / 60, angle = ((hours - 12) * 15 + lon) * Math.PI / 180, la = lat * Math.PI / 180;
  return Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(angle);
}
const PLACES = { 'Asia/Calcutta': [80.3, 13.1, 'India'], 'Asia/Kolkata': [80.3, 13.1, 'India'], 'Europe/London': [-0.1, 51.5, 'London'], 'America/New_York': [-74, 40.7, 'New York'],
  'America/Los_Angeles': [-118, 34, 'Los Angeles'], 'Asia/Dubai': [55.3, 25.2, 'Dubai'], 'Asia/Singapore': [103.8, 1.4, 'Singapore'], 'Asia/Tokyo': [139.7, 35.7, 'Tokyo'], 'Europe/Paris': [2.3, 48.9, 'Paris'], 'Australia/Sydney': [151.2, -33.9, 'Sydney'] };
const CITIES = [['New York', 'America/New_York'], ['Dubai', 'Asia/Dubai'], ['Singapore', 'Asia/Singapore'], ['Tokyo', 'Asia/Tokyo']];
function here() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  return PLACES[zone] || [-new Date().getTimezoneOffset() / 4, 20, (zone.split('/').pop() || 'Here').replace(/_/g, ' ')];
}
function world(svg, d, text, ap) {
  const [lon, lat, name] = here();
  const up = tall.matches, w = 1200, h = up ? 1900 : 600;
  set(svg, { viewBox: `0 0 ${w} ${h}` });
  const X = (v) => 30 + ((v + 180) / 360) * 1140, Y = (v) => (up ? 620 : 40) + ((78 - v) / 136) * 440;
  const key = `${up}`;
  if (svg.dataset.key !== key) {
    svg.dataset.key = key; svg.textContent = '';
    const map = make('g', { class: 'cw-map' }, svg);
    for (const [a, b] of dots()) make('circle', { cx: X(a).toFixed(1), cy: Y(b).toFixed(1), r: 3.7 }, map);
    make('circle', { class: 'cw-ping', cx: X(lon), cy: Y(lat), r: 12 }, svg);
    make('circle', { class: 'cw-here', cx: X(lon), cy: Y(lat), r: 7.5 }, svg);
    // upright: above the map. Sideways: in the empty Pacific, bottom left, where it covers no land
    make('text', { class: 'cw-time', x: 20, y: up ? 360 : 392 }, svg);
    make('text', { class: 'cw-name', x: 26, y: up ? 430 : 436 }, svg);
    CITIES.forEach((c, i) => {
      const x = up ? 300 + (i % 2) * 600 : 150 + i * 300, y = up ? 1260 + Math.floor(i / 2) * 170 : 524;
      put(make('text', { class: 'cw-city', x, y, 'text-anchor': 'middle' }, svg), c[0]);
      make('text', { class: 'cw-clock', x, y: y + 40, 'text-anchor': 'middle', 'data-zone': c[1] }, svg);
    });
  }
  const minute = Math.floor(d.getTime() / 60000);
  if (svg.dataset.minute !== String(minute)) {
    svg.dataset.minute = minute;
    const circles = svg.querySelector('.cw-map').children;
    dots().forEach(([a, b], i) => {
      const light = Math.max(0, Math.min(1, (sunAt(d, a, b) + 0.12) / 0.36));          // a soft edge between day and night
      circles[i].setAttribute('fill-opacity', (0.17 + 0.78 * light).toFixed(2));
    });
    svg.querySelectorAll('.cw-clock').forEach((el) => put(el, d.toLocaleTimeString('en-GB', { timeZone: el.dataset.zone, hour: '2-digit', minute: '2-digit', hour12: !!ap })));
  }
  put(svg.querySelector('.cw-time'), text);
  put(svg.querySelector('.cw-name'), `${name}${ap ? '  ·  ' + ap : ''}  ·  ${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`);
}

const DRAW = { bold, float, world };
export function paintClock(face, d, text, ap) {
  const svg = document.querySelector(`.sb-face[data-face="${face}"] svg`);
  if (svg) DRAW[face](svg, d, text, ap);
}
