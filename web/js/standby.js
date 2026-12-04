// Standby: an always-on clock in the spirit of iOS StandBy.
// Three faces (Digital / Analog / Widgets), rolling digits, burn-in pixel shift.
// Starts after a period with no touches, from Setup, or by tapping the clock. Tap to wake, swipe to change face.
import { $, $$, S, prefs, savePrefs, buzz, api, native } from './core.js';
import { getNow, seekTo } from './nowplaying.js';
import * as player from './player.js';
import { getLyrics } from './lyrics.js';
import { bassWanted } from './bassfx.js';
import { gradOf } from './palette.js';
import { openCard, canShare } from './cardui.js';
import { CLOCKS, paintClock, cycleTint } from './clocks.js';
import { voiceTick, voiceRest, voiceReset, cycleVoice, voicePrinted, voiceKeep } from './voice.js';

export const FACES = ['digital', 'voice', ...CLOCKS, 'analog', 'widgets'];
const root = $('#standby'), stage = $('#sbStage'), dots = $('#sbDots');
let active = false, raf = 0, lyrTimer = 0, shiftTimer = 0, dotsTimer = 0, lastSec = -1, widgetKey = '';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (s) => (!isFinite(s) || s < 0 ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);

function parts(d) {
  let h = d.getHours();
  let ap = '';
  if (!prefs.h24) { ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; }
  return { text: `${prefs.h24 ? String(h).padStart(2, '0') : h}:${String(d.getMinutes()).padStart(2, '0')}`, ap };
}

// ---- rolling digits: each changed digit leaves upward and the new one rises in from below ----
function roll(el, text, ap) {
  const chars = [...text];
  const sig = chars.map((c) => (c === ':' ? ':' : 'd')).join('') + (ap ? 'a' : '');
  if (el.dataset.sig !== sig) {
    el.dataset.sig = sig;
    el.innerHTML = chars.map((c) => (c === ':' ? '<span class="c">:</span>' : '<span class="d"></span>')).join('') + (ap ? '<span class="ap"></span>' : '');
  }
  const slots = el.querySelectorAll('.d');
  let k = 0;
  for (const c of chars) {
    if (c === ':') continue;
    const slot = slots[k++];
    const cur = slot.lastElementChild;
    if (cur && cur.textContent === c) continue;
    slot.dataset.n = c;                                            // lets narrow figures ("1") take a narrower slot
    if (cur) { cur.classList.add('leave'); setTimeout(() => cur.remove(), 950); }
    const s = document.createElement('span');
    s.className = 'enter';
    s.textContent = c;
    slot.appendChild(s);
    requestAnimationFrame(() => requestAnimationFrame(() => s.classList.remove('enter')));
  }
  if (ap) el.querySelector('.ap').textContent = ap;
}

// ---- analog dial ----
function buildDial() {
  const P = (r, deg) => { const a = (deg * Math.PI) / 180; return [200 + r * Math.sin(a), 200 - r * Math.cos(a)].map((v) => v.toFixed(1)); };
  let s = '';
  for (let i = 0; i < 60; i++) {
    const hour = i % 5 === 0;
    const [x1, y1] = P(hour ? 166 : 176, i * 6), [x2, y2] = P(186, i * 6);
    s += `<line class="tk${hour ? ' h' : ''}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  }
  for (const [n, deg] of [[12, 0], [3, 90], [6, 180], [9, 270]]) { const [x, y] = P(140, deg); s += `<text class="num" x="${x}" y="${y}">${n}</text>`; }
  s += '<line class="hh" id="sbH" x1="200" y1="216" x2="200" y2="112"/>'
     + '<line class="mh" id="sbM" x1="200" y1="222" x2="200" y2="58"/>'
     + '<line class="sh" id="sbS" x1="200" y1="236" x2="200" y2="44"/>'
     + '<circle class="hub" cx="200" cy="200" r="7.5"/><circle class="hub2" cx="200" cy="200" r="2.6"/>';
  $('#sbDial').innerHTML = s;
}
buildDial();
const rot = (id, deg) => $(id).setAttribute('transform', `rotate(${deg.toFixed(2)} 200 200)`);

// ---- shared bits ----
function npLine(n) {
  if (!n.active || !(n.title || n.artist)) return '';
  const art = n.artUrl ? `<img src="${n.artUrl}" alt="">` : '';
  return `<span class="eq${n.playing ? '' : ' paused'}"><i></i><i></i><i></i></span>${art}<span class="t"><b>${esc(n.title)}</b><span>${esc([n.artist, n.app].filter(Boolean).join(' · '))}</span></span>`;
}
function setHTML(el, html) { if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; } }

function calendar(d) {
  const y = d.getFullYear(), m = d.getMonth(), today = d.getDate();
  const first = (new Date(y, m, 1).getDay() + 6) % 7;          // Monday first
  const days = new Date(y, m + 1, 0).getDate();
  let cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w) => `<span class="wd">${w}</span>`).join('');
  cells += '<span></span>'.repeat(first);
  for (let i = 1; i <= days; i++) cells += `<span class="${i === today ? 'today' : i < today ? 'past' : ''}">${i}</span>`;
  return `<div class="sb-mon">${d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</div><div class="sb-days">${cells}</div>`;
}

// "Up next": the PC's calendars (Google / Outlook links, or Windows' own), refreshed every five minutes while idle.
let cal = null, calAt = 0;
function loadCal() {
  if (Date.now() - calAt < 300000) return;
  calAt = Date.now();
  api('cal').then((r) => r.json()).then((j) => { cal = j; widgetKey = ''; }).catch(() => {});
}
const hm = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function agenda(d) {
  if (!cal || (!cal.source && !cal.linked)) return '';            // no calendar connected: the month alone
  const now = d.getTime(), end = new Date(d); end.setHours(24, 0, 0, 0);
  const tomorrow = end.getTime() + 864e5;
  const next = cal.events.filter((e) => e.end > now && e.start < tomorrow).slice(0, 2);
  const rows = next.map((e) => {
    const live = e.start <= now, day = e.start >= end.getTime() ? 'Tomorrow · ' : '';
    const when = e.allDay ? `${day}All day` : live ? 'Now' : day + hm(e.start);
    return `<div class="sb-ev${live ? ' live' : ''}"><i></i><div><b>${esc(e.title)}</b><span>${when}${e.where ? ' · ' + esc(e.where) : ''}</span></div></div>`;
  }).join('');
  return `<div class="sb-next"><span class="sb-cap">Up next</span>${rows || '<div class="sb-ev none">Nothing else today</div>'}</div>`;
}
let lyrIdx = -2;
// A new thought every 45 seconds, in an order that's different each day (so the same one isn't there every evening).
const QUOTES = [
  ['The unexamined life is not worth living.', 'Socrates'],
  ['We suffer more often in imagination than in reality.', 'Seneca'],
  ['Waste no more time arguing about what a good man should be. Be one.', 'Marcus Aurelius'],
  ['It is not that we have a short time to live, but that we waste a lot of it.', 'Seneca'],
  ['He who has a why to live can bear almost any how.', 'Friedrich Nietzsche'],
  ['We are what we repeatedly do. Excellence, then, is not an act, but a habit.', 'Will Durant'],
  ['Imagination is more important than knowledge.', 'Albert Einstein'],
  ['Nothing in life is to be feared, it is only to be understood.', 'Marie Curie'],
  ['The mind is not a vessel to be filled, but a fire to be kindled.', 'Plutarch'],
  ['Courage is not the absence of fear, but the triumph over it.', 'Nelson Mandela'],
  ['The only way to do great work is to love what you do.', 'Steve Jobs'],
  ['Fall seven times, stand up eight.', 'Japanese proverb'],
  ['A journey of a thousand miles begins with a single step.', 'Lao Tzu'],
  ['The cave you fear to enter holds the treasure you seek.', 'Joseph Campbell'],
  ['Not all those who wander are lost.', 'J. R. R. Tolkien'],
  ['The best time to plant a tree was twenty years ago. The second best time is now.', 'Proverb'],
  ['A smooth sea never made a skilled sailor.', 'Proverb'],
  ['If you want to go fast, go alone. If you want to go far, go together.', 'African proverb'],
  ['Make it work, make it right, make it fast.', 'Kent Beck'],
  ['Premature optimization is the root of all evil.', 'Donald Knuth'],
  ['We are made of star-stuff.', 'Carl Sagan'],
  ['Stay hungry. Stay foolish.', 'Stewart Brand'],
];
const quoteIdx = (d) => {
  const day = Math.floor(d.getTime() / 864e5), slot = Math.floor(d.getTime() / 45000);
  return (slot + day * 7) % QUOTES.length;
};

// The lyrics take a soft tone: from the song's cover (read once per cover), or the preset picked in Setup.
const tints = new Map();
function lyricTint(box, artUrl) {
  const set = (c) => (c ? box.style.setProperty('--ly', c) : box.style.removeProperty('--ly'));
  const t = prefs.lyColor || 'auto', gr = gradOf(t);
  ['--ly2', '--ly3'].forEach((k) => box.style.removeProperty(k));
  if (gr) { set(gr[1][0]); box.style.setProperty('--ly2', gr[1][1]); box.style.setProperty('--ly3', gr[1][2]); return; }
  if (t !== 'auto') return set(t);
  if (!artUrl) return set('');
  if (tints.has(artUrl)) return set(tints.get(artUrl));
  set('');
  const img = new Image();
  img.onload = () => { const c = LyricFX.tint(img); tints.set(artUrl, c); if (box.isConnected) set(c); };
  img.src = artUrl;
}

function widget(d, n) {
  const box = $('#sbWidget');
  const hasNp = n.active && (n.title || n.artist);
  const ly = hasNp ? getLyrics() : null;
  const showLyr = !!(ly && ly.mode === 'synced' && ly.lines?.length);
  const usePlayer = hasNp && prefs.lyLayout !== 'words';
  root.classList.toggle('player', !!usePlayer);
  root.classList.toggle('has-song', !!hasNp);
  $('#sbLayout').classList.toggle('on', !!usePlayer);
  root.classList.toggle('minl', !!(!usePlayer && showLyr && n.playing && prefs.minLyr));   // minimal: the words are the whole screen
  $('#sbShare').hidden = !showLyr;
  $('#sbSync').hidden = !showLyr || !player.canControl();
  if (!showLyr) closeSync();
  bassWanted(prefs.bass && n.playing && (showLyr || (usePlayer && ly)));     // listens to the PC's music only while it is on screen
  player.wash(usePlayer ? n.artUrl : '');
  if (!hasNp) loadCal();
  if (usePlayer) return playerWidget(box, n, lyricState(n, ly));
  box.closest('.sb-widgets').classList.remove('player', 'solo');
  const key = hasNp ? `np|${n.title}|${n.artist}|${n.artUrl}|${n.playing}|${showLyr ? ly.mode + ly._v + prefs.lyColor : ''}` : `quote|${quoteIdx(d)}`;
  if (key !== widgetKey) {
    widgetKey = key;
    lyrIdx = -2;
    box._ps = null;
    const face = box.closest('.sb-widgets');
    face.classList.toggle('lyrics', showLyr);
    face.classList.toggle('song', !!hasNp && !showLyr);
    face.classList.toggle('cal', !hasNp);
    box.classList.toggle('sb-lyr', showLyr);
    const eq = `<span class="eq${n.playing ? '' : ' paused'}"><i></i><i></i><i></i></span>`;
    const title = esc(songName(n));
    const prog = n.dur ? '<div class="lyr-prog"><span class="el"></span><div class="bar"><i></i></div><span class="rm"></span></div>' : '';
    if (showLyr) lyricTint(box, n.artUrl);
    if (showLyr) {
      // Lyrics only: no card, no artwork — the three lines, then a quiet song credit.
      box.innerHTML = `${lyricLines(box, ly)}
        <div class="lyr-song">${eq}<b>${title}</b>${n.artist ? `<span>${esc(n.artist)}</span>` : ''}</div>${prog}`;
    } else if (hasNp) {
      // No lyrics: just the song, as text under the clock. No card, no colour wash, no artwork.
      box.innerHTML = `<div class="np-t">${eq}<b>${title}</b></div>${n.artist ? `<div class="np-a">${esc(n.artist)}</div>` : ''}${prog}`;
    } else {
      const q = QUOTES[quoteIdx(d)];
      box.innerHTML = `<figure class="sb-quote"><span class="q-mark" aria-hidden="true">“</span><blockquote>${esc(q[0])}</blockquote><figcaption><i></i>${esc(q[1])}</figcaption></figure>`;
    }
  }
  if (hasNp) {
    const b = box.querySelector('.bar i'); if (b) b.style.width = (n.dur ? Math.min(100, (n.cur / n.dur) * 100) : 0) + '%';
    const el = box.querySelector('.lyr-prog .el');
    if (el) { el.textContent = fmt(n.cur); box.querySelector('.lyr-prog .rm').textContent = '−' + fmt(n.dur - n.cur); }
  }
}

// "Song (feat. Someone)" reads as just the song.
const songName = (n) => n.title.replace(/\s*[([](from|feat\.?|ft\.?|with)\b[^)\]]*[)\]]/gi, '') || n.title;

function lyricLines(box, ly) {
  const L = ly._p || (ly._p = LyricFX.prepare(ly.lines));
  box._fx = L.map((x, k) => (x.gap ? null : LyricFX.voices(LyricFX.build(x, L[k + 1]?.t))));
  const row = ([main, second], k) => `<p data-k="${k}"${main.length ? '' : ' class="only-second"'}>${LyricFX.html(main)}${second.length ? `<span class="second">${LyricFX.html(second)}</span>` : ''}</p>`;
  const tamil = L.some((x) => /[\u0B80-\u0BFF]/.test(x.l || ''));      // taller letters: more room between the rows
  return `<div class="lyr${tamil ? ' ta' : ''}"><div class="lyr-in">${L.map((x, k) => (x.gap ? '<p class="gap"><i></i><i></i><i></i></p>' : row(box._fx[k], k))).join('')}</div></div>`;
}

// The player layout is built once per song; the lyrics are filled in (or replaced by word-timed ones) on their own,
// so the cover and controls never blink when they arrive.
// What the lyric side of the player has to show for this song.
let waitFrom = 0, waitSong = '';
function lyricState(n, ly) {
  if (!prefs.lyrics) return { kind: 'none' };
  if (ly?.mode === 'synced' && ly.lines?.length) return { kind: 'synced', ly };
  if (ly?.mode === 'plain' && ly.lines?.some((x) => x.l)) return { kind: 'plain', ly };
  if (ly?.mode === 'instrumental') return { kind: 'instrumental', ly };
  if (ly) return { kind: 'none', ly };
  // still being looked for: the layout holds its place, so it doesn't jump when the words arrive
  if (waitSong !== `${n.title}|${n.artist}`) { waitSong = `${n.title}|${n.artist}`; waitFrom = Date.now(); }
  return { kind: Date.now() - waitFrom < 15000 ? 'wait' : 'none' };
}

function playerWidget(box, n, { kind, ly }) {
  const face = box.closest('.sb-widgets');
  face.classList.remove('lyrics', 'song', 'cal');
  face.classList.add('player');
  const song = `pl|${n.title}|${n.artist}|${n.album}`;
  const there = box.querySelector('.pl');
  if (song !== widgetKey || !there) {
    widgetKey = song;
    if (!there) box.innerHTML = player.shell();                    // a new song keeps the screen: only what changed moves
    box._lyKey = null;
    player.meta(box, n, songName(n));
    if (there) player.replay(box.querySelector('.pl-meta'));
  }
  const key = `${kind}|${ly?._v || ''}|${prefs.lyColor}`;
  if (key !== box._lyKey) {
    box._lyKey = key;
    lyrIdx = -2;
    box._ps = null;
    const solo = kind === 'none' || kind === 'instrumental';        // no words: the song takes the whole screen
    face.classList.toggle('solo', solo);
    box.classList.toggle('sb-lyr', kind === 'synced');
    box.querySelector('.pl-words').innerHTML = kind === 'synced' ? lyricLines(box, ly)
      : kind === 'plain' ? `<div class="plain pl-ui"><small>These lyrics aren’t timed</small>${ly.lines.map((x) => (x.l ? `<p>${LyricFX.esc(x.l)}</p>` : '<br>')).join('')}</div>`
        : kind === 'wait' ? '<div class="pl-wait"><i></i><i></i><i></i></div>' : '';
    box.querySelector('.pl-note').textContent = kind === 'instrumental' ? 'Instrumental' : kind === 'none' ? 'No lyrics for this song' : '';
    if (kind === 'synced') lyricTint(box, n.artUrl);
    player.replay(box.querySelector('.pl-words'));
    player.refit(box);
  }
  player.paint(box);
}

// Runs every frame on the Widgets face, Apple Music style: the sung line sits centred and fills word by word at the
// singer's own pace (a held word fills slowly and glows longer); the lines either side stay readable but soft; on a
// line change every line glides to its new place, the ones below following a beat later.
// Width of the lift wave: about three words of the line, in px.
const wave = (sp) => sp._w || (sp._w = Math.max(40, (parseFloat(getComputedStyle(sp[0]).fontSize) || 30) * 3.4));
function lyricTick() {
  const box = $('#sbWidget');
  if (!box.classList.contains('sb-lyr')) return;
  const mo = prefs.lyMotion === 'line' ? 'line' : 'sweep';                 // line by line lights whole sentences, never single words
  if (window.LyricFX.motion !== mo) window.LyricFX.motion = mo;
  window.LyricFX.guess = prefs.lySweepAll !== false;
  const caps = prefs.lyCaps !== false ? '1' : '';
  if (box.dataset.caps !== caps) { box.dataset.caps = caps; (box._ps || []).forEach((p) => p._sp?.forEach((sp) => { sp._u = null; })); }   // widths are measured again
  const ly = getLyrics(), n = getNow();
  if (!ly?.lines?.length || ly.mode !== 'synced') return;
  const lines = ly._p || (ly._p = LyricFX.prepare(ly.lines));
  const pos = n.cur - (ly.off || 0) + 0.1;                         // the listener's nudge for this song, and a hair of lead
  const i = LyricFX.index(lines, pos + 0.12);                        // a line lights just as it begins
  const ps = box._ps || (box._ps = [...box.querySelectorAll('.lyr-in p')]);
  const fx = box._fx || [];
  const spansOf = (k) => ps[k]._sp || (ps[k]._sp = [[...ps[k].querySelectorAll('.w')].filter((s) => !s.closest('.second')), [...ps[k].querySelectorAll('.second .w')]]);
  const settle = (k, v) => spansOf(k).forEach((sp) => LyricFX.settle(sp, v));
  const step = (k) => spansOf(k).forEach((sp, v) => { if (sp.length) LyricFX.step(sp, fx[k][v], pos, wave(sp)); });
  const lineChanged = i !== lyrIdx;
  if (lineChanged) {
    // Lines already sung are full, the ones to come are empty (this also repairs everything after a seek).
    ps.forEach((p, k) => {
      if (!fx[k] || k === i) return;
      const want = k < i ? 1 : 0;
      if (p._st !== want) { p._st = want; settle(k, want); }
    });
    if (i >= 0 && fx[i]) { ps[i]._st = 'cur'; settle(i, 0); }
  }
  if (i >= 0 && fx[i] && ps[i]) step(i);
  else if (i >= 0 && lines[i].gap && ps[i]) LyricFX.dots(ps[i], lines[i], pos);
  // two singers at once: the line before is still being sung, so it stays lit and keeps filling
  const over = !!(i > 0 && fx[i - 1] && lines[i - 1].w && lines[i - 1].e > pos + 0.15);     // a real yes or no: toggle() flips on undefined
  if (over) { ps[i - 1]._st = 'cur'; step(i - 1); }
  if (!lineChanged) { if (i > 0 && ps[i - 1]) ps[i - 1].classList.toggle('on', !!over); return; }
  const first = lyrIdx === -2;
  lyrIdx = i;
  const c = Math.max(0, i), wrap = box.querySelector('.lyr'), target = ps[c];
  if (first) { wrap.classList.add('snap'); requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.remove('snap'))); }
  // words only: the sung line is centred; player: it sits near the top, with what's coming below it
  const player_ = root.classList.contains('player');
  const off = player_ ? target.offsetTop - wrap.clientHeight * (portrait.matches ? 0.16 : 0.24) : target.offsetTop + target.offsetHeight / 2 - wrap.clientHeight / 2;
  // One container scrolls (so lines can never cross); the lines below get a short staggered lag
  // that is smaller than the gap between lines, which gives the cascade without any overlap.
  const lagging = first ? [] : ps.filter((p, k) => k - c >= 1 && k - c <= 4);
  ps.forEach((p, k) => {
    const d = k - c;
    p.classList.toggle('on', k === i || (over && k === i - 1));
    p.dataset.d = Math.max(-3, Math.min(player_ ? 6 : 3, d));
  });
  // They start where they are, fall a little behind, then catch up (added on top of any lag still running).
  lagging.forEach((p) => p.animate([{ translate: '0 0', easing: 'cubic-bezier(.4, 0, .5, 1)' }, { translate: '0 .2em', offset: 0.3, easing: 'cubic-bezier(.3, .5, .3, 1)' }, { translate: '0 0' }],
    { duration: 900, delay: (ps.indexOf(p) - c) * 55, composite: 'add' }));
  box.querySelector('.lyr-in').style.transform = `translate3d(0, ${(-off).toFixed(1)}px, 0)`;
}

// ---- frame loop ----
// Drawing every frame costs battery, so it happens only while something is actually moving: the analog second hand, or
// lyrics while a song plays. Otherwise the screen is looked at a few times a second, or once as each second turns over.
let tickT = 0;
function schedule() {
  const face = prefs.sbFace, lively = face === 'widgets' || face === 'voice';
  const n = lively ? getNow() : null;
  if (!root.classList.contains('gaming') && (face === 'analog' || (lively && n.active && n.playing))) raf = requestAnimationFrame(frame);
  else tickT = setTimeout(frame, lively ? 200 : 1004 - (Date.now() % 1000));
}
// something was changed by hand: draw it now, not at the next tick
function redraw() { lastSec = -1; if (active) frame(); }
function frame() {
  cancelAnimationFrame(raf); clearTimeout(tickT);
  schedule();
  if (root.classList.contains('gaming')) return voiceRest();       // the game readout covers the clock: nothing to draw under it
  const d = new Date();
  const face = prefs.sbFace;
  if (face === 'analog') {
    const s = d.getSeconds() + d.getMilliseconds() / 1000, m = d.getMinutes() + s / 60, h = (d.getHours() % 12) + m / 60;
    rot('#sbS', s * 6); rot('#sbM', m * 6); rot('#sbH', h * 30);
  }
  if (face === 'voice') voiceTick(parts(d).text);
  if (face === 'widgets') { lyricTick(); if (root.classList.contains('player')) player.paint($('#sbWidget')); }
  const sec = d.getSeconds();
  if (sec === lastSec) return;
  lastSec = sec;
  if (face !== 'widgets') { bassWanted(false); root.classList.remove('player', 'has-song'); player.wash(''); }

  const hr = d.getHours();
  const { text, ap } = parts(d);
  const n = getNow();
  const longDate = `${d.toLocaleDateString('en-GB', { weekday: 'long' })} · ${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'long' })}`;

  if (face === 'digital') {
    $('#sbDateD').textContent = longDate;
    roll($('#sbTimeD'), text, ap);
    $('#sbSecD').style.width = ((sec + 1) / 60) * 100 + '%';
    setHTML($('#sbNpD'), npLine(n));
  } else if (face === 'analog') {
    $('#sbWd').textContent = d.toLocaleDateString('en-GB', { weekday: 'long' });
    $('#sbDay').textContent = d.getDate();
    $('#sbMo').textContent = d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    $('#sbMiniTime').textContent = text + (ap ? ' ' + ap : '');
    setHTML($('#sbNpA'), npLine(n));
  } else if (face === 'voice') {
    // drawn every frame, above
  } else if (CLOCKS.includes(face)) {
    paintClock(face, d, text, ap);
  } else {
    roll($('#sbTimeW'), text, ap);
    $('#sbDateW').textContent = longDate;
    $('#sbMiniClock').textContent = text;
    widget(d, n);
    paintPower();
  }
}

// Burn-in protection: drift the whole stage a few pixels every minute.
// (Switched off: the screen drifting a few pixels read as the picture moving by itself. The stage stays put.)
function shift() { stage.style.transform = ''; }

function showFace(name, announce = true) {
  if (name === 'solar') name = 'voice';                            // the sky screen gave its place to Voice
  if (!FACES.includes(name)) name = 'digital';
  prefs.sbFace = name; savePrefs();
  $$('.sb-face').forEach((f) => f.classList.toggle('on', f.dataset.face === name));
  [...dots.children].forEach((d, i) => d.classList.toggle('on', FACES[i] === name));
  lastSec = -1; widgetKey = '';
  if (name === 'voice') voiceReset(); else voiceRest();
  if (active) queueMicrotask(redraw);
  if (announce) { dots.classList.add('show'); clearTimeout(dotsTimer); dotsTimer = setTimeout(() => dots.classList.remove('show'), 2200); }
}
export const setFace = (name) => showFace(name, false);
export const setClockFont = (v) => { prefs.clockFont = v; savePrefs(); root.dataset.clock = v; };

// ---- the charge, small and quiet: level, and a bolt while charging ----
const status = $('#sbStatus');
let power = { level: -1, charging: false }, powerT = 0;
function readPower() {
  try { if (native?.battery) { power = JSON.parse(native.battery()); return paintPower(); } } catch {}
  navigator.getBattery?.().then((b) => { power = { level: Math.round(b.level * 100), charging: b.charging }; paintPower(); }).catch(() => {});
}
function paintPower() {
  if (!status) return;
  const p = power;
  status.hidden = p.level < 0 && !S.offline && !root.classList.contains('player');
  status.querySelector('.sb-batt').hidden = p.level < 0;
  status.classList.toggle('charging', !!p.charging);
  status.classList.toggle('low', !p.charging && p.level >= 0 && p.level <= 20);
  $('.sb-batt i', status).style.width = Math.max(8, p.level) + '%';
  $('b', status).textContent = p.level >= 0 ? p.level + '%' : '';
  status.querySelector('.sb-off').hidden = !S.offline;
}

export const standbyActive = () => active;
export function enterStandby() {
  if (active) return;
  active = true;
  document.dispatchEvent(new Event('abx-standby'));
  clearTimeout(idleTimer);
  readPower(); clearInterval(powerT); powerT = setInterval(readPower, 20000);
  root.classList.remove('out');
  root.dataset.clock = prefs.clockFont;
  root.hidden = false;
  showFace(prefs.sbFace);
  stage.style.transform = '';
  frame();
  shiftTimer = setInterval(shift, 60000);
  // Backup for phones that throttle animation frames (battery saver): keep lyrics in time regardless.
  lyrTimer = setInterval(() => { if (prefs.sbFace === 'widgets') lyricTick(); else if (prefs.sbFace === 'voice') voiceTick(parts(new Date()).text); }, 250);
}
export function exitStandby() {
  if (!active) return;
  active = false;
  document.dispatchEvent(new Event('abx-standby'));
  clearInterval(powerT);
  bassWanted(false);
  voiceRest();
  cancelAnimationFrame(raf);
  clearTimeout(tickT);
  clearInterval(shiftTimer);
  clearInterval(lyrTimer);
  root.classList.add('out');
  setTimeout(() => { if (!active) { root.hidden = true; root.classList.remove('out'); } }, 450);
  bumpIdle();
}

// Tap wakes; a horizontal swipe changes face.
let gx = null, gy = 0, downLine = null;
const portrait = matchMedia('(max-aspect-ratio: 1/1)');
// Holding a lyric line makes a share card of it (the tap that wakes the screen is not triggered by that touch).
let holdT = 0;
root.addEventListener('pointerdown', (e) => {
  if (e.target.closest?.('.pl-ui')) return;                       // the player's buttons and bars handle themselves
  gx = e.clientX; gy = e.clientY; e.preventDefault();
  downLine = e.target.closest?.('.pl .lyr p[data-k]') || null;
  clearTimeout(holdT);
  if (e.target.closest?.('.lyr') && canShare()) holdT = setTimeout(() => { gx = null; openCard(); }, 450);
  else if (prefs.sbFace === 'voice' && voicePrinted()) holdT = setTimeout(() => { gx = null; voiceKeep(); }, 550);
});
root.addEventListener('pointermove', (e) => { if (gx !== null && Math.hypot(e.clientX - gx, e.clientY - gy) > 14) clearTimeout(holdT); });
root.addEventListener('pointerup', (e) => {
  clearTimeout(holdT);
  if (gx === null) return;
  const dx = e.clientX - gx, dy = e.clientY - gy;
  gx = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
    const i = FACES.indexOf(prefs.sbFace);
    showFace(FACES[(i + (dx < 0 ? 1 : -1) + FACES.length) % FACES.length]);
    buzz(8);
  } else if (Math.abs(dy) > 60 && prefs.sbFace === 'voice') {
    cycleVoice(dy < 0 ? 1 : -1);
    redraw();
    buzz(8);
  } else if (Math.abs(dy) > 60 && cycleTint(prefs.sbFace, dy < 0 ? 1 : -1)) {      // up or down: the next colour
    redraw();
    buzz(8);
  } else if (downLine && player.canControl() && Math.hypot(dx, dy) < 14) {
    // tapping a line of the player's lyrics plays from there
    const ly = getLyrics(), line = ly?._p?.[+downLine.dataset.k];
    if (line) { const to = +Math.max(0, line.t + (ly.off || 0) - 0.05).toFixed(2); player.media('seek', to); seekTo(to); buzz(8); }
  } else exitStandby();
});
root.addEventListener('pointercancel', () => { gx = null; clearTimeout(holdT); });
root.addEventListener('contextmenu', (e) => e.preventDefault());
// One tap between the two lyric screens: the player (cover and controls) and the words on their own.
$('#sbLayout').addEventListener('pointerdown', (e) => e.stopPropagation());
$('#sbLayout').addEventListener('pointerup', (e) => {
  e.stopPropagation();
  prefs.lyLayout = prefs.lyLayout === 'words' ? 'player' : 'words';
  savePrefs(); buzz(10);
  widgetKey = ''; lyrIdx = -2; redraw();                            // rebuilt at once
  requestAnimationFrame(() => requestAnimationFrame(() => player.replay($('#sbWidget'))));
});
// Some copies of a song start a beat early or late. Two buttons move this song's lyrics a quarter second at a time;
// the PC remembers it for next time.
const syncPill = $('#sbSyncPill');
let syncT = 0;
function closeSync() { syncPill.hidden = true; $('#sbSync').classList.remove('on'); }
function showSync() {
  const off = getLyrics()?.off || 0;
  $('b', syncPill).textContent = off ? `${off > 0 ? '+' : '−'}${Math.abs(off).toFixed(2)}s` : 'In time';
  clearTimeout(syncT); syncT = setTimeout(closeSync, 6000);
}
for (const el of [$('#sbSync'), syncPill]) el.addEventListener('pointerdown', (e) => e.stopPropagation());
$('#sbSync').addEventListener('pointerup', (e) => {
  e.stopPropagation(); buzz(8);
  if (!syncPill.hidden) return closeSync();
  syncPill.hidden = false; $('#sbSync').classList.add('on'); showSync();
});
syncPill.addEventListener('pointerup', (e) => {
  e.stopPropagation();
  const by = +e.target.closest('button')?.dataset.by, ly = getLyrics();
  if (!ly || !Number.isFinite(by)) return;
  ly.off = by ? Math.max(-10, Math.min(10, Math.round(((ly.off || 0) + by) * 4) / 4)) : 0;
  player.media('lyoff', ly.off);
  lyrIdx = -2; buzz(8); showSync();
});

// the share button (bottom right of the lyrics): its own tap, it must not wake the screen
$('#sbShare').addEventListener('pointerdown', (e) => e.stopPropagation());
$('#sbShare').addEventListener('pointerup', (e) => { e.stopPropagation(); openCard(); });
addEventListener('keydown', (e) => { if (active) { e.preventDefault(); exitStandby(); } });

// ---- idle timer ----
let idleTimer = 0;
export function bumpIdle() {
  clearTimeout(idleTimer);
  if (active || !prefs.sbIdle || ($('#app').hidden && !S.offline)) return;
  idleTimer = setTimeout(enterStandby, prefs.sbIdle * 60000);
}
['pointerdown', 'touchstart', 'keydown', 'wheel'].forEach((ev) => addEventListener(ev, bumpIdle, { passive: true, capture: true }));
