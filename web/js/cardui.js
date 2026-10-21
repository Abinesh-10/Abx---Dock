// Share a lyric: hold a line on the Standby lyrics (or tap "Share a lyric" in Now playing) to turn it into a picture.
// Pick the line (and the lines around it), pick a look, then share it, save it to the phone, or send it to the PC.
import { $, api, native, toast, buzz, store } from './core.js';
import { getLyrics } from './lyrics.js';
import { getNow } from './nowplaying.js';

const ui = $('#cardUi');
let lines = [], idx = 0, look = store.get('abx.cardlook') || 'cover', meta = {}, blob = null, url = '', busy = 0;

export const canShare = () => { const ly = getLyrics(); return !!(ly && ly.mode === 'synced' && ly.lines?.some((x) => x.l)); };

export function openCard() {
  const ly = getLyrics(), n = getNow();
  if (!canShare()) { toast('This song has no synced lyrics to share'); return false; }
  lines = ly.lines.filter((x) => x.l);
  const pos = n.cur - (ly.off || 0) + 0.2;
  idx = Math.max(0, lines.findLastIndex((x) => x.t <= pos));
  meta = { title: n.title, artist: n.artist, artUrl: n.artUrl };
  buzz(14);
  ui.hidden = false;
  drawList(); draw();
  return true;
}
const close = () => { ui.hidden = true; if (url) URL.revokeObjectURL(url); url = ''; blob = null; };
$('#cuClose').onclick = close;
ui.addEventListener('pointerdown', (e) => { if (e.target === ui) close(); });

function drawList() {
  const from = Math.max(0, idx - 4), to = Math.min(lines.length, idx + 6);
  $('#cuLines').innerHTML = lines.slice(from, to).map((x, k) => `<button data-i="${from + k}" class="${from + k === idx ? 'on' : ''}">${x.l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</button>`).join('');
  $('#cuLook').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === look));
  const on = $('#cuLines .on'); on?.scrollIntoView({ block: 'center' });
}

async function draw() {
  const mine = ++busy;
  $('.cu-prev', ui).classList.add('wait');
  const b = await window.LyricCard.render(lines, idx, meta, look);
  if (mine !== busy || ui.hidden) return;
  blob = b;
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(b);
  $('.cu-prev img', ui).src = url;
  $('.cu-prev', ui).classList.remove('wait');
}

$('#cuLines').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  idx = +b.dataset.i; buzz(8); drawList(); draw();
});
$('#cuLook').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  look = b.dataset.v; store.set('abx.cardlook', look); buzz(8); drawList(); draw();
});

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
