// Files sent from the PC (the notch's Tray → "Send to phone"). In the app they land in Downloads on their own, like
// AirDrop, with Open right on the card; the card fades after a few seconds, and the phone keeps a notification for
// each file until it's cleared. In a phone browser each one gets a card with Save.
import { $, S, on, buzz, native } from './core.js';

const stack = document.createElement('div');
stack.id = 'incoming';
document.body.appendChild(stack);

const STAY = 12000;                            // long enough to read and tap Open; the phone's notification keeps it after
const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const cards = new Map();                       // file name -> card, so the app can say when each one is saved

const close = (card) => { if (card.isConnected && !card.classList.contains('out')) { card.classList.add('out'); setTimeout(() => card.remove(), 300); } };
// Fades on its own, but not while a finger is on it.
function expire(card, ms) {
  clearTimeout(card._t);
  card._t = setTimeout(() => close(card), ms);
  card.onpointerdown = () => clearTimeout(card._t);
  card.onpointerup = () => expire(card, 4000);
}

// The app calls this when a download finishes (id: what native.openFile opens; 0 if it can't be opened).
window.onSaved = (name, ok, id) => {
  const card = cards.get(name);
  if (!card) return;
  cards.delete(name);
  card.classList.toggle('bad', !ok);
  card.classList.add('saved');
  $('span', card).textContent = ok ? 'Saved to Downloads' : 'Couldn’t save — try again';
  $('i', card).className = 'ph ' + (ok ? 'ph-check-circle' : 'ph-warning-circle');
  if (ok && id && native?.openFile) {
    const b = document.createElement('button');
    b.className = 'key acc in-open';
    b.innerHTML = '<i class="ph ph-arrow-square-out"></i>Open';
    b.onclick = () => { buzz(8); native.openFile(id); close(card); };
    $('.in-x', card).before(b);
  }
  expire(card, ok ? STAY : 6000);
};

on('file', (m) => {
  buzz(18);
  const url = `${location.origin}/api/file/${encodeURIComponent(m.id)}?t=${encodeURIComponent(S.token)}`;
  const card = document.createElement('div');
  card.className = 'in-card';
  const auto = !!native?.download;
  card.innerHTML = `<i class="ph ph-file-arrow-down"></i><div class="in-txt"><b></b><span>${size(m.size)} · ${auto ? 'receiving…' : 'from your PC'}</span></div>
    ${auto ? '' : '<button class="key acc in-save">Save</button>'}<button class="key sq in-x" aria-label="Dismiss"><i class="ph ph-x"></i></button>`;
  $('b', card).textContent = m.name;
  $('.in-x', card).onclick = () => close(card);
  stack.appendChild(card);
  if (auto) {
    cards.set(m.name, card); native.download(url, m.name);
    // an older app build doesn't report back; don't leave the card spinning
    setTimeout(() => { if (cards.get(m.name) === card) { cards.delete(m.name); $('span', card).textContent = 'In your Downloads'; expire(card, 4000); } }, 20000);
    return;
  }
  $('.in-save', card).onclick = () => {
    const a = document.createElement('a'); a.href = url; a.download = m.name; document.body.appendChild(a); a.click(); a.remove();
    $('.in-save', card).textContent = 'Saving…';
    expire(card, 1500);
  };
  expire(card, 30000);                         // a browser card waits longer: it needs a tap on Save
});
