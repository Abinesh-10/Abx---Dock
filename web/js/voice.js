// "Voice": the words take the shape of the singing.
//   Width   each word is as wide as it is held: "youuuu" stretches across the screen, quick words squeeze together.
//   Height  as a word is sung, its letters rise and fall with the sound, slice by slice, and keep that shape.
//   Prints  every finished line is kept the way it was sung; in an instrumental break they gather into the song's page.
// When the last line has been sung, all of them are printed into one poster (js/poster.js).
// With no timed lyrics the song's title is the one word, filled over the whole song. With no music, it is the time.
// Swipe up or down to change the colours.
import { prefs, savePrefs } from './core.js';
import { getNow } from './nowplaying.js';
import { getLyrics } from './lyrics.js';
import { levelsWanted, onLevels } from './bassfx.js';
import { showPoster, hidePoster, posterShown, posterAge, keepPoster } from './poster.js';

// [ink, paper]; 'auto' takes the ink from the song's cover
const SCHEMES = [['auto', '#000000'], ['#f4f1ea', '#000000'], ['#ff5b1f', '#000000'], ['#0b0b0c', '#ff5b1f'], ['#0b0b0c', '#e9e4d8'], ['#f4f1ea', '#1c37c9']];
const FONT = (px) => `900 ${px}px "Inter Display", "Noto Sans Tamil", sans-serif`;
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const REST = 0.42;                                                     // how tall a word stands before it is sung
const SLICE = 3;                                                       // device px
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));

let box, cv, g, els, W = 0, H = 0, dpr = 1;
let scene = null, sceneKey = '', prints = new Map(), song = '';
let ink = '#f4f1ea', paper = '#000000', dim = '#2a2a2a', artInk = '', artSeen = '';

// ---- how loud the singing range is, right now (0..1) -----------------------------------------------------------------
let raw = 0, lo = 0.2, hi = 0.7, heardAt = -1e9, level = 0.5, levelAt = 0;
onLevels((s) => {
  let sum = 0;
  for (let i = 8; i <= 18; i++) sum += s[i] || 0;                      // about 300 Hz to 3 kHz, where voices sit
  raw = sum / 11 / 99;
  hi = Math.max(raw, hi - 0.0025);                                     // follows the song, so quiet ones still shape the words
  lo = Math.min(raw, lo + 0.0025);
  heardAt = performance.now();
});
function loudness() {
  const now = performance.now(), dt = Math.min(0.1, (now - levelAt) / 1000);
  levelAt = now;
  const goal = now - heardAt > 400 ? 0.55 : clamp((raw - lo) / Math.max(0.16, hi - lo));
  level += (goal - level) * (1 - Math.exp(-dt / (goal > level ? 0.045 : 0.11)));
  return level;
}
const tall = (v) => 0.48 + 0.52 * v;

// ---- colours ---------------------------------------------------------------------------------------------------------
const scheme = () => SCHEMES[(prefs.tint_voice || 0) % SCHEMES.length];
export function cycleVoice(step) {
  prefs.tint_voice = ((prefs.tint_voice || 0) + step + SCHEMES.length) % SCHEMES.length;
  savePrefs();
  sceneKey = ''; prints.clear(); hidePoster();
}
const hex = (c) => { g.fillStyle = '#888888'; g.fillStyle = c; return g.fillStyle; };
const mix = (a, b, k) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - k) + parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
function colours(artUrl) {
  const [i, p] = scheme();
  if (i === 'auto' && artUrl !== artSeen) {
    artSeen = artUrl; artInk = '';
    if (artUrl) {
      const img = new Image();
      img.onload = () => { if (artSeen === artUrl) { artInk = window.LyricFX.tint(img); sceneKey = ''; } };
      img.src = artUrl;
    }
  }
  paper = p;
  ink = hex(i === 'auto' ? artInk || '#f4f1ea' : i);
  dim = mix(ink, paper, 0.78);
  box.style.setProperty('--vi', ink);
  box.style.setProperty('--vp', paper);
}

// ---- layout ----------------------------------------------------------------------------------------------------------
function setup() {
  box = document.querySelector('.sb-face[data-face="voice"]');
  box.innerHTML = '<header><span class="vo-song"></span><time class="vo-time"></time></header><canvas class="vo-print"></canvas><canvas class="vo-main"></canvas><p class="vo-next"></p>';
  els = { song: box.querySelector('.vo-song'), time: box.querySelector('.vo-time'), print: box.querySelector('.vo-print'), next: box.querySelector('.vo-next') };
  cv = box.querySelector('.vo-main');
  g = cv.getContext('2d');
  document.fonts?.addEventListener?.('loadingdone', () => { sceneKey = ''; });
}
function size() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (w === W && h === H) return false;
  W = cv.width = w; H = cv.height = h;
  return true;
}

// Splits the words into n rows whose widths are as even as they can be, keeping their order.
function split(words, n) {
  const total = words.reduce((s, w) => s + w.u, 0), rows = [[]];
  let done = 0;
  words.forEach((w, i) => {
    const left = words.length - i, row = rows[rows.length - 1];
    if (row.length && rows.length < n && (done + w.u / 2 > (total * rows.length) / n || left <= n - rows.length)) rows.push([]);
    rows[rows.length - 1].push(w);
    done += w.u;
  });
  return rows;
}

// Places words (each {s, t, d}) on the canvas: chooses the number of rows that distorts the letters least.
function place(words) {
  const probe = 100;
  g.font = FONT(probe);
  const cap = g.measureText('H').actualBoundingBoxAscent || probe * 0.73;
  let letters = 0, secs = 0;
  const list = words.map((w) => {
    const s = prefs.lyCaps !== false ? w.s.toUpperCase() : w.s, m = g.measureText(s);
    const left = m.actualBoundingBoxLeft || 0, right = m.actualBoundingBoxRight || m.width;
    const n = Math.max(1, [...s].length);
    letters += n; secs += w.d;
    return { ...w, s, n, left, nat: Math.max(1, left + right), asc: m.actualBoundingBoxAscent || cap, desc: Math.max(0, m.actualBoundingBoxDescent || 0), rtl: RTL.test(s) };
  });
  const pace = secs / Math.max(1, letters);
  for (const w of list) w.u = w.nat * clamp(Math.pow(w.d / w.n / Math.max(0.01, pace), 0.8), 0.6, 2.5);
  const asc = Math.max(cap, ...list.map((w) => w.asc)), desc = Math.max(0, ...list.map((w) => w.desc));
  const gap = probe * 0.24;

  let best = null;
  for (let n = 1; n <= Math.min(H > W ? 7 : list.length > 12 ? 4 : 3, list.length); n++) {
    const rows = split(list, n);
    const lineH = H / rows.length;
    // the tallest the letters may stand in a row, leaving room for tails and a little air
    // and no taller than lets its widest row be squeezed to a little over half
    const widest = Math.min(...rows.map((r) => W / (r.reduce((s, w) => s + w.u, 0) * 0.55 + gap * (r.length - 1))));
    const A = Math.min(lineH * 0.9 / (1 + desc / asc), H * 0.62, widest * asc);
    const k = A / asc;
    const squash = rows.map((r) => Math.max(0.05, W - gap * k * (r.length - 1)) / (r.reduce((s, w) => s + w.u, 0) * k));
    const filled = (rows.length * (A + desc * k)) / H;                  // an emptier screen counts against it
    const cost = squash.reduce((s, q) => s + Math.abs(Math.log(q / 0.9)), 0) / rows.length + (1 - Math.min(1, filled)) * 1.2;
    if (!best || cost < best.cost) best = { cost, rows, A, k, squash };
  }
  const { rows, A, k } = best;
  const D = desc * k, rowGap = A * 0.16;
  const blockH = rows.length * (A + D) + (rows.length - 1) * rowGap;
  let y = (H - blockH) / 2;
  const out = [];
  rows.forEach((row, r) => {
    const space = gap * k, room = W - space * (row.length - 1);
    const total = row.reduce((s, w) => s + w.u * k, 0), q = room / total;
    let widths = row.map((w) => Math.floor(w.u * k * clamp(q, 0.4 / (w.u / w.nat), 2.8 / (w.u / w.nat))));
    const over = widths.reduce((s, w) => s + w, 0) / room;
    if (over > 1) widths = widths.map((w) => Math.floor(w / over));          // a crowded row never leaves the screen
    const used = widths.reduce((s, w) => s + w, 0) + space * (row.length - 1);
    let x = Math.round((W - used) / 2);
    const base = Math.round(y + A);
    // a run of right-to-left words reads from the right
    const order = row.map((_, i) => i);
    for (let i = 0; i < row.length;) {
      let j = i;
      while (j < row.length && row[j].rtl === row[i].rtl) j++;
      if (row[i].rtl) order.splice(i, j - i, ...order.slice(i, j).reverse());
      i = j;
    }
    for (const i of order) {
      const w = row[i], width = Math.max(2, widths[i]);
      out.push({ ...w, x, w: width, base, A: Math.ceil(A), D: Math.ceil(D), px: probe * k, sx: width / (w.nat * k) });
      x += Math.round(width + space);
    }
    y += A + D + rowGap;
  });
  return out.sort((a, b) => a.t - b.t);
}

// One word drawn once at full height, in the sung colour and in the unsung one; the screen takes slices from these.
function stamp(w, colour) {
  const c = document.createElement('canvas');
  c.width = w.w; c.height = w.A + w.D + 2;
  const x = c.getContext('2d');
  x.font = FONT(w.px);
  x.fillStyle = colour;
  x.setTransform(w.sx, 0, 0, 1, 0, 0);
  x.fillText(w.s, w.left * (w.px / 100), w.A);
  return c;
}
function build(words, extra) {
  const placed = place(words);
  for (const w of placed) {
    w.on = stamp(w, ink); w.off = stamp(w, dim);
    w.h = new Float32Array(Math.ceil(w.w / SLICE));
    w.head = 0; w.drawn = '';
  }
  g.clearRect(0, 0, W, H);
  return { words: placed, ...extra };
}

// how far through its slices a word is
function advance(w, p, v) {
  const n = w.h.length, f = clamp((p - w.t) / Math.max(0.05, w.d)), to = Math.round(f * n);
  if (to < w.head) { w.h.fill(0, to); w.head = to; w.drawn = ''; return false; }         // a jump back
  if (to > w.head) {
    const from = w.head ? w.h[w.head - 1] : tall(v);
    for (let c = w.head; c < to; c++) w.h[c] = from + (tall(v) - from) * ((c - w.head + 1) / (to - w.head));
    w.head = to;
  }
  return f > 0 && f < 1;
}
function draw(w, live, v) {
  const key = live ? '' : `${w.head}`;
  if (!live && w.drawn === key) return;
  w.drawn = key;
  const full = w.A + w.D + 2;
  g.clearRect(w.x, w.base - w.A - 2, w.w, full + 4);
  const ramp = Math.max(4, Math.round((w.A * 0.34) / SLICE));
  for (let c = 0; c < w.h.length; c++) {
    // slices are read from the right in a right-to-left word
    const col = w.rtl ? w.h.length - 1 - c : c;
    const sx = col * SLICE, sw = Math.min(SLICE, w.w - sx);
    if (sw <= 0) continue;
    const sung = c < w.head;
    let k = sung ? w.h[c] : REST;
    if (!sung && live && c - w.head < ramp) { const t = 1 - (c - w.head) / ramp; k = REST + (tall(v) - REST) * t * t; }
    g.drawImage(sung ? w.on : w.off, sx, 0, sw, full, w.x + sx, w.base - w.A * k, sw, full * k);
  }
}

// ---- prints: finished lines, kept the way they were sung --------------------------------------------------------------
function keep(sc) {
  if (!sc || sc.index == null || !sc.words.some((w) => w.head > w.h.length * 0.6)) return;
  const x0 = Math.min(...sc.words.map((w) => w.x)), x1 = Math.max(...sc.words.map((w) => w.x + w.w));
  const y0 = Math.min(...sc.words.map((w) => w.base - w.A)), y1 = Math.max(...sc.words.map((w) => w.base + w.D));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round((x1 - x0) / 3)); c.height = Math.max(1, Math.round((y1 - y0) / 3));
  c.getContext('2d').drawImage(cv, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
  prints.set(sc.index, c);
  if (prints.size > 48) prints.delete(Math.min(...prints.keys()));
}
function showPrint(index) {
  let c = null;
  for (let i = index - 1; i >= 0 && i >= index - 3 && !c; i--) c = prints.get(i);
  const p = els.print, w = Math.round(p.clientWidth * dpr), h = Math.round(p.clientHeight * dpr);
  p.width = w; p.height = h;
  if (!c) return;
  const k = Math.min((w * 0.5) / c.width, h / c.height);
  p.getContext('2d').drawImage(c, (w - c.width * k) / 2, h - c.height * k, c.width * k, c.height * k);
  p.animate([{ opacity: 0, transform: 'translateY(40%) scale(1.5)' }, { opacity: 0.4, transform: 'none' }], { duration: 650, easing: 'cubic-bezier(.2,.8,.2,1)' });
}
// the song so far, as one page
function page() {
  g.clearRect(0, 0, W, H);
  const list = [...prints.keys()].sort((a, b) => a - b).map((k) => prints.get(k)).slice(H > W ? -14 : -18);
  const cols = H > W ? (list.length > 7 ? 2 : 1) : list.length > 12 ? 3 : list.length > 3 ? 2 : 1;
  const rows = Math.ceil(list.length / cols), cw = W / cols, ch = Math.min(H / rows, H * 0.4);
  const top = (H - ch * rows) / 2;
  list.forEach((c, i) => {
    const k = Math.min((cw * 0.92) / c.width, (ch * 0.8) / c.height);
    const x = Math.floor(i / rows) * cw + (cw - c.width * k) / 2, y = top + (i % rows) * ch + (ch - c.height * k) / 2;
    g.drawImage(c, x, y, c.width * k, c.height * k);
  });
}
const arrive = () => cv.animate([{ opacity: 0, transform: 'translateY(9%)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });

// ---- what to show ----------------------------------------------------------------------------------------------------
function timedLines(ly) {
  const F = window.LyricFX;
  const L = ly._p || (ly._p = F.prepare(ly.lines));
  return ly._voice || (ly._voice = L.map((x, i) => {
    if (x.gap) return { gap: true, t: x.t, e: x.e };
    const [main, second] = F.voices(F.build(x, L[i + 1]?.t));
    const words = (main.length ? main : second).map((w) => ({ s: w.s, t: w.t, d: w.d }));
    return { t: x.t, words, under: main.length ? second.map((w) => w.s).join(' ') : '', guess: !!main.flat || !!second.flat };
  }));
}

function lyricsScene(n, ly, v) {
  const lines = timedLines(ly);
  const pos = n.cur - (ly.off || 0) + 0.1;
  let i = window.LyricFX.index(lines, pos + 0.12);
  const lead = i < 0;
  if (lead) i = 0;
  const line = lines[i];
  const end = line.gap ? line.e : line.words.length ? line.words[line.words.length - 1].t + line.words[line.words.length - 1].d : line.t;
  const next = lines.slice(i + (lead ? 0 : 1)).find((x) => !x.gap);
  const resting = line.gap || (!next && pos > end + 2.5);
  const showPage = resting && prints.size >= 2 && (line.gap ? line.e - line.t >= 5 : true);

  // the song has been sung: print it
  if (!next && !line.gap && pos > end + 0.9) {
    if (!posterShown()) {
      keep(scene);
      if (prints.size >= 3) showPoster(box, [...prints.keys()].sort((a, b) => a - b).map((k) => prints.get(k)), { name: n.title, artist: n.artist, ink, paper });
    }
    if (posterShown()) { sceneKey = 'printed'; scene = { words: [] }; return; }
  } else if (posterShown()) { hidePoster(); sceneKey = ''; }            // played again, or wound back

  if (resting) {
    const key = `rest|${i}|${showPage}|${ly._v}`;
    if (key !== sceneKey) {
      keep(scene); sceneKey = key;
      els.print.width = els.print.width;
      if (showPage) { scene = { page: true, words: [] }; page(); }
      else {
        // nothing sung yet: what is coming stands waiting, low
        scene = next ? build(next.words, {}) : build([{ s: n.title || '', t: 1e9, d: 1 }], {});
        scene.words.forEach((w) => draw(w, false, 0));
      }
      arrive();
    }
    els.next.textContent = line.gap && next ? next.words.map((w) => w.s).join(' ') : '';
    return;
  }

  const key = `line|${i}|${ly._v}`;
  if (key !== sceneKey) {
    keep(scene); sceneKey = key;
    for (const k of [...prints.keys()]) if (k >= i) prints.delete(k);
    scene = line.words.length ? build(line.words, { index: i }) : { words: [] };
    showPrint(i);
    // a second voice in this line is shown under it; otherwise the line that comes next
    els.next.textContent = line.under || (next ? next.words.map((w) => w.s).join(' ') : '');
    arrive();
  }
  // a line nobody timed word by word lights all at once, if that is what Setup asks for
  const flat = line.guess && prefs.lySweepAll === false;
  for (const w of scene.words) draw(w, advance(w, flat ? (pos >= line.t ? 1e9 : 0) : pos, v), v);
}

// no timed words: the title is the line, and the whole song is how long it is held
function titleScene(n, v) {
  const title = (n.title || '').replace(/\s*[([].*$/, '').trim() || n.title;
  const key = `title|${title}`;
  if (key !== sceneKey) {
    sceneKey = key;
    const parts = title.split(/\s+/), each = (n.dur || 200) / Math.max(1, parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    scene = build(parts.map((p) => { const w = { s: p, t: at, d: p.length * each }; at += w.d; return w; }), {});
    els.print.width = els.print.width;
    els.next.textContent = n.artist || '';
    arrive();
  }
  // this fills over minutes, so each new slice leans on the one before it (no jagged edge), and nothing leaps ahead
  for (const w of scene.words) {
    const from = w.head;
    advance(w, n.cur, v);
    for (let c = Math.max(1, from); c < w.head; c++) w.h[c] = w.h[c - 1] * 0.7 + w.h[c] * 0.3;
    draw(w, false, v);
  }
}

// no music: the time, standing still
function timeScene(text) {
  const key = `time|${text}`;
  if (key === sceneKey) return;
  sceneKey = key;
  scene = build([{ s: text, t: 0, d: 1 }], {});
  for (const w of scene.words) { w.h.fill(1); w.head = w.h.length; draw(w, false, 0); }
  els.print.width = els.print.width;
  els.next.textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

/** Called every frame while the Voice face shows. `clock` is the time as text. */
export function voiceTick(clock) {
  if (!box) setup();
  if (!box.classList.contains('on')) return;
  const n = getNow(), has = !!(n.active && (n.title || n.artist));
  levelsWanted(has && n.playing);
  if (size()) { sceneKey = ''; hidePoster(); }                      // the kept prints are pictures: they survive a rotation
  if (!W) return;
  const id = has ? `${n.title}|${n.artist}` : '';
  if (id !== song) {
    // the next song may start while the last one is still printing: let that finish being seen
    if (posterShown() && posterAge() < 8) return;
    song = id; prints.clear(); sceneKey = ''; scene = null; hidePoster();
  }
  colours(has ? n.artUrl : '');
  const v = loudness();
  const ly = has ? getLyrics() : null;
  const label = has ? [n.title, n.artist].filter(Boolean).join('  ·  ') : '';
  if (els.song.textContent !== label) els.song.textContent = label;
  const small = has ? clock : '';
  if (els.time.textContent !== small) els.time.textContent = small;
  if (!has) return timeScene(clock);
  if (ly?.mode === 'synced' && ly.lines?.length) return lyricsScene(n, ly, v);
  titleScene(n, v);
}

/** Leaving the face, or standby: stop asking the PC for sound levels. */
export function voiceRest() { levelsWanted(false); }
export function voiceReset() { sceneKey = ''; scene = null; W = 0; hidePoster(); }
/** True while the poster is up: a hold then keeps it instead of doing anything else. */
export const voicePrinted = () => posterShown();
export const voiceKeep = () => keepPoster();
