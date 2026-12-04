// Share a lyric: hold a line on the Standby lyrics, tap the share button there, or "Share a lyric" in Now playing.
// Choose up to four lines in a row, a look (made from the song's cover), a colour from the cover and a size,
// then share it, save it to the phone, or send it to the PC (saved and copied, ready to paste).
import { $, $$, api, native, toast, buzz, store } from './core.js';
import { getLyrics } from './lyrics.js';
import { getNow } from './nowplaying.js';

const ui = $('#cardUi'), prev = $('#cuPrev');
const MAX = 4;
let lines = [], from = 0, to = 0, meta = {}, blob = null, url = '', busy = 0, timer = 0;
// a new key: phones remember the old default, and the player look should be what opens now
let look = store.get('abx.cardlook2') || 'player', size = store.get('abx.cardsize') || 'story', tint = 0;

export const canShare = () => { const ly = getLyrics(); return !!(ly && ly.mode === 'synced' && ly.lines?.some((x) => x.l)); };
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

// With no argument: the song playing now, at the line being sung. Or a given song: { lines, title, artist, artUrl, at }.
export function openCard(song) {
  if (song) {
    lines = song.lines.filter((x) => x.l);
    from = to = Math.max(0, Math.min(lines.length - 1, song.at || 0));
    meta = { title: song.title, artist: song.artist, artUrl: song.artUrl };
  } else {
    const ly = getLyrics(), n = getNow();
    if (!canShare()) { toast('This song has no synced lyrics to share'); return false; }
    lines = ly.lines.filter((x) => x.l);
    const pos = n.cur - (ly.off || 0) + 0.2;
    from = to = Math.max(0, lines.findLastIndex((x) => x.t <= pos));
    meta = { title: n.title, artist: n.artist, artUrl: n.artUrl };
  }
  tint = 0;
  buzz(14);
  ui.hidden = false;
  prev.querySelectorAll('img').forEach((i) => { i.classList.remove('show'); i.removeAttribute('src'); });
  swatches(); drawList(); drawControls(); draw(true);
  return true;
}
const close = () => { ui.hidden = true; if (url) URL.revokeObjectURL(url); url = ''; blob = null; };
$('#cuClose').onclick = close;
ui.addEventListener('pointerdown', (e) => { if (e.target === ui) close(); });

// ---- lines: tap one to choose it; tap the line just above or below to add it; tap an end to drop it
function drawList() {
  const a = Math.max(0, from - 4), b = Math.min(lines.length, to + 6);
  $('#cuLines').innerHTML = lines.slice(a, b).map((x, k) => {
    const i = a + k, on = i >= from && i <= to;
    return `<button data-i="${i}" class="${on ? 'on' : ''}${on && i === from ? ' first' : ''}${on && i === to ? ' last' : ''}">${esc(x.l)}</button>`;
  }).join('');
  const n = to - from + 1;
  $('#cuHint').textContent = n >= MAX ? `${n} lines · tap an end to drop one` : n > 1 ? `${n} lines · tap the next to add, an end to drop` : 'Tap a line · tap the next one to add it';
  $('#cuLines .on')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
$('#cuLines').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  const i = +b.dataset.i, n = to - from + 1;
  if (i === from - 1 && n < MAX) from = i;
  else if (i === to + 1 && n < MAX) to = i;
  else if (n > 1 && i === from) from++;
  else if (n > 1 && i === to) to--;
  else from = to = i;
  buzz(8); drawList(); draw();
});

// ---- look, colour, size
function drawControls() {
  $$('#cuLook button').forEach((b) => b.classList.toggle('on', b.dataset.v === look));
  $$('#cuSize button').forEach((b) => b.classList.toggle('on', b.dataset.v === size));
  $$('#cuTint button').forEach((b, k) => b.classList.toggle('on', k === tint));
  $('#cuTintRow').classList.toggle('off', look === 'dark' || look === 'light' || look === 'player');
  prev.style.aspectRatio = window.LyricCard.SIZES[size].join(' / ');
}
async function swatches() {
  const list = await window.LyricCard.swatches(meta.artUrl);
  $('#cuTint').innerHTML = list.map((c, k) => `<button style="--c:${c}" aria-label="Colour ${k + 1}"></button>`).join('');
  $$('#cuLook button i').forEach((i) => i.style.setProperty('--c', list[0]));
  drawControls();
}
$('#cuLook').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; look = b.dataset.v; store.set('abx.cardlook2', look); buzz(8); drawControls(); draw(); });
$('#cuSize').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; size = b.dataset.v; store.set('abx.cardsize', size); buzz(8); drawControls(); draw(); });
$('#cuTint').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; tint = [...b.parentNode.children].indexOf(b); buzz(8); drawControls(); draw(); });

// ---- preview: the new picture fades in over the old one
function draw(now) {
  clearTimeout(timer);
  timer = setTimeout(render, now ? 0 : 70);
}
async function render() {
  const mine = ++busy;
  prev.classList.add('wait');
  const b = await window.LyricCard.render(lines, { from, to }, meta, { look, size, tint });
  if (mine !== busy || ui.hidden) return;
  blob = b;
  const old = url;
  url = URL.createObjectURL(b);
  const [a, c] = prev.querySelectorAll('img'), front = a.classList.contains('show') ? a : c, back = front === a ? c : a;
  back.onload = () => {
    back.classList.add('show'); front.classList.remove('show');
    prev.classList.remove('wait');
    if (old) setTimeout(() => URL.revokeObjectURL(old), 600);
  };
  back.src = url;
}

// ---- out
const name = () => `${(meta.title || 'lyric').replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'lyric'}-card.png`;
const b64 = async () => (await window.LyricCard.toDataUrl(blob)).split(',')[1];

$('#cuShare').onclick = async () => {
  if (!blob) return;
  buzz(10);
  try {
    if (native?.shareImage) { native.shareImage(await b64(), name()); return; }
    const file = new File([blob], name(), { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: meta.title }); return; }
  } catch { return; }
  save();                                    // nothing to share with here: keep it instead
};
async function save() {
  if (!blob) return;
  if (native?.saveImage) { toast(native.saveImage(await b64(), name()) ? 'Saved to Pictures › AbxDock' : 'Couldn’t save it'); return; }
  const a = Object.assign(document.createElement('a'), { href: url, download: name() });
  a.click(); toast('Saved');
}
$('#cuSave').onclick = () => { buzz(10); save(); };
$('#cuPc').onclick = async () => {
  if (!blob) return;
  buzz(10);
  try { const r = await api('card', { png: await window.LyricCard.toDataUrl(blob) }); toast(r.ok ? 'On your PC: saved and copied, ready to paste' : 'The PC couldn’t take it'); }
  catch { toast('Couldn’t reach the PC'); }
};

// Now playing: a button, shown only when the song has synced lyrics.
const np = $('#npShare');
if (np) {
  np.onclick = () => openCard();
  setInterval(() => { np.hidden = !canShare(); }, 1500);
}
