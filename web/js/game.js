// Game mode: while a game runs on the PC (or when switched on), the phone's Standby becomes a quiet cockpit:
// the song playing right now on the left, the PC's vitals on the right — frames per second with a live line, GPU and CPU
// as rings, memory and video memory as thin bars. Numbers arrive once a second from the PC (only while this is showing).
import { $, on, send, api, prefs, S } from './core.js';
import { getNow } from './nowplaying.js';
import { enterStandby, standbyActive } from './standby.js';

const root = $('#standby'), el = $('#sbGame');
let gameOn = false, gameName = '', force = 0, shown = false, last = null, hist = [], songKey = '';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (s) => (!isFinite(s) || s < 0 ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const C = 2 * Math.PI * 52;

const ring = (id, label) => `
  <div class="gm-ring" id="${id}">
    <svg viewBox="0 0 120 120" aria-hidden="true"><circle class="bg" cx="60" cy="60" r="52"/><circle class="fg" cx="60" cy="60" r="52" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}"/></svg>
    <b><span class="n">–</span><i>%</i></b>
    <em>${label}</em><small class="sub">&nbsp;</small>
  </div>`;
const bar = (id, label) => `<div class="gm-bar" id="${id}"><span>${label}</span><div><i></i></div><b>–</b></div>`;

el.innerHTML = `
  <div class="gm-song" id="gmSong">
    <div class="gm-art"><img alt="" hidden><i class="ph ph-music-notes-simple"></i></div>
    <div class="gm-meta"><b class="gm-t"></b><span class="gm-a"></span>
      <div class="gm-prog"><span class="el">0:00</span><div class="bar"><i></i></div><span class="rm">0:00</span></div>
    </div>
  </div>
  <div class="gm-vitals">
    <div class="gm-head"><i class="live"></i><span id="gmGame">Game</span><em id="gmHw"></em></div>
    <div class="gm-fps"><b id="gmFps">–</b><span>FPS</span><em id="gmLow"></em></div>
    <svg class="gm-spark" id="gmSpark" viewBox="0 0 300 60" preserveAspectRatio="none" aria-hidden="true"><path class="a" d=""/><path class="l" d=""/></svg>
    <p class="gm-note" id="gmNote" hidden></p>
    <div class="gm-rings">${ring('gmGpu', 'GPU')}${ring('gmCpu', 'CPU')}${ring('gmRam', 'Memory')}</div>
    <div class="gm-bars">${bar('gmVram', 'Video memory')}</div>
  </div>`;

const tone = (v, warm = 80, hot = 92) => (v >= hot ? '#ff453a' : v >= warm ? '#ff9f0a' : '');
function setRing(id, pct, sub, warmAt) {
  const r = $('#' + id);
  const v = Math.max(0, Math.min(100, pct < 0 ? 0 : pct));
  r.querySelector('.fg').style.strokeDashoffset = (C * (1 - v / 100)).toFixed(1);
  r.querySelector('.fg').style.stroke = tone(v, warmAt || 80, 94);
  r.querySelector('.n').textContent = pct < 0 ? '–' : Math.round(pct);
  r.querySelector('.sub').textContent = sub || ' ';
}

function spark() {
  const w = 300, h = 60, n = hist.length;
  if (n < 2) return;
  const lo = Math.max(0, Math.min(...hist) - 5), hi = Math.max(...hist) + 5, span = Math.max(20, hi - lo);
  const pts = hist.map((v, i) => [(i / 59) * w, h - 4 - ((v - lo) / span) * (h - 10)]);
  const x0 = w - (n - 1) / 59 * w;                       // new samples slide in from the right
  let d = '';
  pts.forEach(([x, y], i) => {
    const px = x + x0;
    if (!i) d += `M${px.toFixed(1)} ${y.toFixed(1)}`;
    else { const [qx, qy] = pts[i - 1]; const cx = (qx + x0 + px) / 2; d += ` C${cx.toFixed(1)} ${qy.toFixed(1)} ${cx.toFixed(1)} ${y.toFixed(1)} ${px.toFixed(1)} ${y.toFixed(1)}`; }
  });
  const svg = $('#gmSpark');
  svg.querySelector('.l').setAttribute('d', d);
  svg.querySelector('.a').setAttribute('d', `${d} L${w} ${h} L${x0.toFixed(1)} ${h} Z`);
}

function paint(m) {
  last = m;
  $('#gmGame').textContent = m.game || gameName || 'PC vitals';
  $('#gmHw').textContent = [m.gpuName, m.cpuName?.replace(/^(\d+\w+ Gen )?(Intel )?(Core )?/i, '').replace(/ ?\d+\w* ?Gen/i, '')].filter(Boolean).join(' · ');
  const fps = m.fpsStatus === 'ok' && m.fps > 0;
  $('#gmFps').textContent = fps ? m.fps : '--';
  $('#gmFps').classList.toggle('na', !fps);
  $('#gmLow').textContent = fps && m.low ? `1% low ${m.low}` : '';
  if (fps) { hist.push(m.fps); if (hist.length > 60) hist.shift(); spark(); }
  else if (hist.length) { hist = []; $('#gmSpark').querySelectorAll('path').forEach((p) => p.setAttribute('d', '')); }
  const note = $('#gmNote');
  note.hidden = fps || !m.game;
  note.textContent = m.fpsStatus === 'needs-access' ? 'Frame rate needs a one-time permission: Setup → Game mode → Allow.'
    : m.fpsStatus === 'no-tool' ? 'Frame rate needs PresentMon on this PC.' : m.fpsStatus === 'starting' ? 'Reading frame rate…' : '';
  setRing('gmGpu', m.gpu, m.gpuT >= 0 ? `${m.gpuT}°C${m.watts ? ` · ${m.watts} W` : ''}` : '', 85);
  setRing('gmCpu', m.cpu, '', 85);
  setRing('gmRam', m.mem, `${m.memGb} / ${m.memTotal} GB`, 88);
  const v = $('#gmVram');
  v.querySelector('i').style.transform = `scaleX(${Math.max(0, m.vram) / 100})`;
  v.querySelector('i').style.background = tone(m.vram, 85, 95);
  v.querySelector('b').textContent = m.vram >= 0 ? `${m.vramGb} / ${m.vramTotal} GB` : '–';
  v.hidden = m.vram < 0;
}
on('vitals', paint);
on('link', (up) => { if (up && shown) send({ t: 'vitals', on: true }); });

// the song, once a second (and on every vitals message)
function song() {
  if (!shown) return;
  const n = getNow(), has = n.active && (n.title || n.artist);
  $('#gmSong').classList.toggle('none', !has);
  if (!has) return;
  const key = `${n.title}|${n.artist}|${n.artUrl}`;
  if (key !== songKey) {
    songKey = key;
    $('.gm-t', el).textContent = n.title; $('.gm-a', el).textContent = n.artist || n.app || '';
    const img = $('.gm-art img', el);
    if (n.artUrl) { img.src = n.artUrl; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
  }
  $('.gm-song', el).classList.toggle('paused', !n.playing);
  $('.gm-prog .bar i', el).style.width = (n.dur ? Math.min(100, (n.cur / n.dur) * 100) : 0) + '%';
  $('.gm-prog .el', el).textContent = fmt(n.cur);
  $('.gm-prog .rm', el).textContent = n.dur ? '−' + fmt(n.dur - n.cur) : '';
}
setInterval(song, 1000);

// ---- when to show ----
export const gameWanted = () => prefs.game === 'on' || force > Date.now() || (prefs.game === 'auto' && gameOn);
function show(v) {
  v = !!v;                                                          // toggle() would flip on undefined
  if (v === shown) return;
  shown = v;
  root.classList.toggle('gaming', v);
  el.setAttribute('aria-hidden', String(!v));
  send({ t: 'vitals', on: v });
  if (v) { songKey = ''; hist = []; song(); } else last = null;
}
// Called whenever something that decides it changes, and every second.
export function emitGame(enter = true) {
  // a game starting (or Game mode switched on) takes the phone to its cockpit once; leaving it afterwards is respected
  if (enter && gameWanted() && prefs.game !== 'off' && !standbyActive()) enterStandby();
  show(gameWanted() && standbyActive());
}
on('game', (m) => { const was = gameOn; gameOn = !!m.on; gameName = m.name || ''; if (gameOn !== was) emitGame(); });
setInterval(() => { if (force && force < Date.now()) force = 0; emitGame(false); }, 1000);
document.addEventListener('abx-standby', () => emitGame(false));

export function previewGame() {
  force = Date.now() + 30000;
  enterStandby();
  emitGame(false);
}

// Setup: permission for the frame rate (Windows asks once, on the PC)
export async function fpsState() {
  try { return await (await api('fps')).json(); } catch { return null; }
}
export async function fpsAllow() {
  try { return (await (await api('fps/allow', {})).json()).ok; } catch { return false; }
}
