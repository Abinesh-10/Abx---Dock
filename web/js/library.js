// Library: every app on the PC, sorted into Apps / Games / System / Other. Tap to pin.
import { $, S, api, buzz } from './core.js';
import { iconEl, render, saveLayout } from './dock.js';

const drawer = $('#drawer'), list = $('#list'), search = $('#search'), filters = $('#filters');
const CATS = [['all', 'All'], ['apps', 'Apps'], ['games', 'Games'], ['system', 'System'], ['other', 'Other']];
let cat = 'all';

function counts() {
  const c = { all: 0 };
  for (const a of S.apps) { c[a.cat] = (c[a.cat] || 0) + 1; if (a.cat === 'apps' || a.cat === 'games') c.all++; }
  return c;
}

function drawFilters() {
  const c = counts();
  filters.innerHTML = '';
  for (const [k, label] of CATS) {
    if (k !== 'all' && !c[k]) continue;
    const b = document.createElement('button');
    b.className = k === cat ? 'on' : '';
    b.innerHTML = `${label} <em>${c[k] || 0}</em>`;
    b.onclick = () => { cat = k; drawFilters(); fill(); };
    filters.appendChild(b);
  }
}

function item(a) {
  const el = document.createElement('button');
  el.className = 'libitem' + (S.layout.includes(a.id) ? ' pinned' : '');
  el.innerHTML = '<span class="pin"><i class="ph-fill ph-push-pin"></i></span>';
  const nm = document.createElement('span');
  nm.className = 'nm';
  nm.textContent = a.name;
  el.append(iconEl(a), nm);
  el.onclick = () => {
    const i = S.layout.indexOf(a.id);
    if (i >= 0) S.layout.splice(i, 1); else S.layout.push(a.id);
    document.querySelectorAll(`.libitem[data-id="${a.id}"]`).forEach((x) => x.classList.toggle('pinned', i < 0));
    buzz(8);
    pinCount();
  };
  el.dataset.id = a.id;
  return el;
}

function section(title, apps) {
  if (!apps.length) return;
  const h = document.createElement('div');
  h.className = 'sect-h';
  h.innerHTML = `<span class="cap"></span><span class="mono faint">${apps.length}</span>`;
  h.firstChild.textContent = title;
  const grid = document.createElement('div');
  grid.className = 'libgrid';
  apps.forEach((a) => grid.appendChild(item(a)));
  list.append(h, grid);
}

function fill() {
  const q = search.value.trim().toLowerCase();
  list.innerHTML = '';
  if (q) {
    const hits = S.apps.filter((a) => a.name.toLowerCase().includes(q))
      .sort((a, b) => (a.cat === 'apps' ? 0 : 1) - (b.cat === 'apps' ? 0 : 1) || (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)));
    section('Results', hits);
  } else if (cat === 'all') {
    section('Most used', S.apps.filter((a) => a.uses > 0).sort((a, b) => b.uses - a.uses).slice(0, 8));
    section('Apps', S.apps.filter((a) => a.cat === 'apps'));
    section('Games', S.apps.filter((a) => a.cat === 'games'));
  } else {
    const label = CATS.find(([k]) => k === cat)[1];
    section(label, S.apps.filter((a) => a.cat === cat));
  }
  if (!list.children.length) list.innerHTML = '<p class="empty-note">Nothing matches that.</p>';
}

const pinCount = () => { $('#pinCount').textContent = `${S.layout.length} on dock`; };

export function openLibrary() {
  api('apps?fresh=1').catch(() => {});                            // the PC looks again; a change comes back as 'apps'
  drawer.hidden = false;
  search.value = '';
  cat = 'all';
  $('#libCount').textContent = `${counts().all} apps & games`;
  drawFilters(); fill(); pinCount();
}
function close() { drawer.hidden = true; render(); saveLayout(); }

document.addEventListener('open-library', openLibrary);
document.addEventListener('apps-updated', () => { if (!drawer.hidden) { drawFilters(); fill(); } });
$('#drawerClose').onclick = close;
drawer.addEventListener('pointerdown', (e) => { if (e.target === drawer) close(); });
search.addEventListener('input', fill);
