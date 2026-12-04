// Now playing: whatever Windows' media session reports (Spotify, browsers, media players).
import { $, $$, S, on } from './core.js';

let st = { active: false }, recvAt = 0, corr = 0;
const fmt = (s) => (!isFinite(s) || s < 0 ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
// The clock runs on this device between reports. A new report that disagrees a little (players report coarsely) is eased in
// over about a second instead of jumping, so lyrics never lurch; a real seek (more than 1.2 s off) is followed at once.
const position = () => {
  const dt = (performance.now() - recvAt) / 1000;
  return Math.min(st.dur || Infinity, (st.pos || 0) + (st.playing ? dt : 0) + corr * Math.exp(-dt / 0.8));
};
const artSrc = () => st.artData || (st.art ? `/api/art?k=${st.art}&t=${S.token}` : '');
export const getNow = () => ({ ...st, cur: position(), artUrl: artSrc() });

function setArt(img) {
  if (!st.art) { img.classList.remove('ok'); img.removeAttribute('src'); img.dataset.k = ''; return; }
  const k = st.art + (st.artData ? st.artData.length : '');
  if (img.dataset.k === k) return;
  img.dataset.k = k;
  img.classList.remove('ok');
  img.onload = () => img.classList.add('ok');
  img.src = artSrc();
}

function playIcons(playing) {
  const cls = playing == null ? 'ph-fill ph-play-pause' : playing ? 'ph-fill ph-pause' : 'ph-fill ph-play';
  $$('[data-key="playpause"] i').forEach((i) => { i.className = cls; });
}

function draw() {
  const has = st.active && (st.title || st.artist);
  $('#np').hidden = !has;
  if (!has) { playIcons(null); $('#npPanel').hidden = true; return; }
  $('#npTitle').textContent = st.title || 'Untitled';
  $('#npSub').textContent = st.artist || st.app || '';
  $('#npTitleBig').textContent = st.title || 'Untitled';
  $('#npArtist').textContent = st.artist || '';
  $('#npAlbum').textContent = st.album || '';
  $('#npApp').textContent = st.app || '';
  $('#npState').textContent = st.playing ? 'Playing' : st.status === 'Paused' ? 'Paused' : st.status || '';
  $('#np').classList.toggle('paused', !st.playing);
  $('.nowp').classList.toggle('paused', !st.playing);
  setArt($('#npArt')); setArt($('#npArtBig'));
  playIcons(st.playing);
  progress();
}

function progress() {
  if (!st.active) return;
  const c = position(), d = st.dur;
  const pct = d ? Math.min(100, (c / d) * 100) : 0;
  $('#npProg').style.width = pct + '%';
  $('#npProgBig').style.width = pct + '%';
  $('#npCur').textContent = fmt(c);
  $('#npDur').textContent = d ? fmt(d) : '--:--';
}
setInterval(() => { if (!document.hidden) progress(); }, 500);

on('now', (m) => {
  const same = st.active && m.active && st.title === m.title && st.artist === m.artist && st.playing === m.playing;
  const pred = same ? position() : null;
  st = m; recvAt = performance.now();
  const err = pred == null ? 0 : pred - (m.pos || 0);
  corr = pred != null && Math.abs(err) < 1.2 ? err : 0;
  draw();
});

// Flip the play state immediately on press; the next poll confirms it.
export function flipPlaying() {
  if (!st.active) return;
  st.pos = position(); recvAt = performance.now(); corr = 0;
  st.playing = !st.playing;
  draw();
}
// Likewise for a jump to another point of the song: the screen moves at once, without waiting for the player's report.
export function seekTo(seconds) {
  if (!st.active) return;
  st.pos = seconds; recvAt = performance.now(); corr = 0;
  progress();
}
$$('[data-key="playpause"]').forEach((b) => b.addEventListener('pointerdown', flipPlaying));

$('#np').addEventListener('click', () => { $('#npPanel').hidden = false; });
$('#npClose').addEventListener('click', () => { $('#npPanel').hidden = true; });
$('#npPanel').addEventListener('pointerdown', (e) => { if (e.target.id === 'npPanel') e.target.hidden = true; });
