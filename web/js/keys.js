// Remote keyboard: phone IME -> PC text, sticky modifiers, shortcut tiles, an edit block and a navigation cluster.
import { $, $$, send, vk, combo, buzz, repeatable } from './core.js';

const kbd = $('#kbd');
const mods = new Set();

function clearMods() { mods.clear(); $$('#mods .mod').forEach((b) => b.classList.remove('on')); }
$$('#mods .mod').forEach((b) => b.addEventListener('click', () => {
  const m = +b.dataset.mod;
  mods.has(m) ? mods.delete(m) : mods.add(m);
  b.classList.toggle('on', mods.has(m));
  buzz(8);
}));

const press = (codes) => { combo([...mods, ...codes]); if (mods.size) clearMods(); };
const charVk = (c) => { const u = c.toUpperCase(); return /^[A-Z0-9]$/.test(u) ? u.charCodeAt(0) : null; };

// Text from the soft keyboard is applied as a diff, so autocorrect and predictions behave. Used by the Keys view's
// field (where a lit modifier turns a typed letter into a shortcut) and by the trackpad's text box.
function forward(input, { tap, shortcut }) {
  let prev = '';
  const reset = () => { input.value = ''; prev = ''; };
  input.addEventListener('input', () => {
    const now = input.value;
    let p = 0;
    while (p < prev.length && p < now.length && prev[p] === now[p]) p++;
    for (let i = 0; i < prev.length - p; i++) vk(8);
    const added = now.slice(p);
    if (added && !shortcut?.(added)) send({ t: 'text', s: added });
    prev = now;
    if (now.length > 120) reset();
  });
  input.addEventListener('beforeinput', (e) => { if (e.inputType === 'deleteContentBackward' && !input.value) vk(8); });
  input.addEventListener('keydown', (e) => {
    const map = { Enter: 13, Tab: 9, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
    if (!map[e.key]) return;
    e.preventDefault();
    tap(map[e.key]);
    if (e.key === 'Enter') reset();
  });
  return reset;
}

forward(kbd, {
  tap: (code) => press([code]),
  shortcut: (added) => {
    if (!mods.size || added.length !== 1 || !charVk(added)) return false;
    press([charVk(added)]);
    return true;
  },
});

// ---- the trackpad's text box: type and point without leaving the Pad view ----
const bar = $('#padType'), field = $('#padText'), toggle = $('#typeBtn');
const clearField = forward(field, { tap: (code) => vk(code) });
function textBox(open) {
  if (bar.hidden === !open) return;
  bar.hidden = !open;
  toggle.classList.toggle('on', open);
  toggle.setAttribute('aria-pressed', String(open));
  document.body.classList.toggle('pad-typing', open);
  clearField();
  if (open) field.focus(); else field.blur();
}
// pressing a button must not take the focus away from the field, or the phone's keyboard would drop
for (const b of [$('#padEnter'), $('#padClose'), toggle, $('#btnL'), $('#btnM'), $('#btnR')]) b.addEventListener('mousedown', (e) => e.preventDefault());
toggle.addEventListener('click', () => { buzz(8); textBox(bar.hidden); });
$('#padClose').addEventListener('click', () => { buzz(8); textBox(false); });
$('#padEnter').addEventListener('click', () => { buzz(8); vk(13); clearField(); field.focus(); });
document.addEventListener('abx-view', (e) => { if (e.detail !== 'pad') textBox(false); });
document.addEventListener('abx-standby', () => textBox(false));
// the app reports the keyboard's height (its full-screen window isn't resized for it)
window.onKeyboard = (h) => {
  document.body.style.setProperty('--kb', h + 'px');
  document.body.classList.toggle('kb-up', h > 0);
};

function key(parent, html, codes, { cls = '', repeat = false, label } = {}) {
  const b = document.createElement('button');
  b.className = 'kk ' + cls;
  b.innerHTML = html;
  if (label) b.setAttribute('aria-label', label);
  if (repeat) repeatable(b, () => press(codes));
  else b.addEventListener('click', () => { press(codes); buzz(8); });
  parent.appendChild(b);
  return b;
}
const ph = (n) => `<i class="ph ph-${n}"></i>`;

// Shortcut tiles: icon and name.
const SHORTCUTS = [
  ['copy', 'Copy', [17, 67]], ['clipboard-text', 'Paste', [17, 86]], ['scissors', 'Cut', [17, 88]], ['selection-all', 'Select all', [17, 65]],
  ['arrow-counter-clockwise', 'Undo', [17, 90]], ['arrow-clockwise', 'Redo', [17, 89]], ['magnifying-glass', 'Find', [17, 70]], ['floppy-disk', 'Save', [17, 83]],
  ['plus-square', 'New tab', [17, 84]], ['x-square', 'Close tab', [17, 87]], ['arrows-clockwise', 'Refresh', [116]], ['arrows-left-right', 'Switch app', [18, 9]],
];
const sc = $('#shortcutKeys');
for (const [icon, name, codes] of SHORTCUTS) key(sc, `${ph(icon)}<b>${name}</b>`, codes, { cls: 'sc' });

// Edit block: Esc Tab / Del Backspace / Enter
const ed = $('#editKeys');
key(ed, 'Esc', [27]);
key(ed, 'Tab', [9]);
key(ed, 'Del', [46], { repeat: true });
key(ed, ph('backspace'), [8], { repeat: true, label: 'Backspace' });
key(ed, `${ph('arrow-elbow-down-left')}Enter`, [13], { cls: 'enter' });

// Navigation: PgUp ↑ PgDn / ← ↓ → / Home End
const nav = $('#navKeys');
key(nav, 'PgUp', [33], { cls: 'nav2', repeat: true });
key(nav, ph('arrow-up'), [38], { cls: 'nav2', repeat: true, label: 'Up' });
key(nav, 'PgDn', [34], { cls: 'nav2', repeat: true });
key(nav, ph('arrow-left'), [37], { cls: 'nav2', repeat: true, label: 'Left' });
key(nav, ph('arrow-down'), [40], { cls: 'nav2', repeat: true, label: 'Down' });
key(nav, ph('arrow-right'), [39], { cls: 'nav2', repeat: true, label: 'Right' });
key(nav, 'Home', [36], { cls: 'nav3' });
key(nav, 'End', [35], { cls: 'nav3' });

$('#spaceKey').addEventListener('click', () => { press([32]); buzz(8); });
