// Dock: a pad matrix of apps. Finger-following page swipes, long-press to rearrange, drop on the bottom edge to unpin.
import { $, $$, S, prefs, byId, api, iconUrl, toast, buzz, on } from './core.js';

const pages = $('#pages'), track = $('#track'), pageNo = $('#pageNo'), unpin = $('#unpin');
let page = 0;

export const saveLayout = () => api('layout', { layout: S.layout, per_page: S.perPage }, 'PUT').catch(() => {});

const initials = (name) => {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] || '?') + (words[1]?.[0] || '')).toUpperCase();
};

// Icon with a designed monogram fallback (used by the dock and the library).
export function iconEl(a) {
  const ic = document.createElement('div');
  ic.className = 'ic';
  const img = new Image();
  img.alt = ''; img.draggable = false; img.decoding = 'async'; img.loading = 'lazy';
  const mono = document.createElement('div');
  mono.className = 'mono-tile';
  mono.textContent = initials(a.name);
  img.onload = () => img.classList.add('ok');
  img.src = iconUrl(a.id);
  ic.append(img, mono);
  return ic;
}

const GRID = { land: { 4: [4, 1], 6: [3, 2], 8: [4, 2], 12: [6, 2] }, port: { 4: [2, 2], 6: [2, 3], 8: [2, 4], 12: [3, 4] } };

function geometry() {
  const [cols, rows] = GRID[innerWidth > innerHeight ? 'land' : 'port'][S.perPage] || [4, 2];
  const w = pages.clientWidth / cols, h = pages.clientHeight / rows;
  // a tablet's bigger tiles get bigger icons
  const tablet = Math.min(screen.width, screen.height) >= 600;
  document.body.classList.toggle('tablet', tablet);
  const ic = Math.max(40, Math.min(tablet ? 150 : 112, w * 0.5, (h - (prefs.labels ? 44 : 18)) * 0.78));
  track.style.setProperty('--cols', cols);
  track.style.setProperty('--rows', rows);
  track.style.setProperty('--ic', ic + 'px');
  track.classList.toggle('nolabels', !prefs.labels);
}

// Something was installed or removed on the PC: the new list, at once.
on('apps', async () => {
  try { S.apps = await (await api('apps')).json(); } catch { return; }
  render();
  document.dispatchEvent(new CustomEvent('apps-updated'));
});

// The green light: this app has a window open on the PC right now.
S.running = new Set();
on('running', (m) => {
  S.running = new Set(m.ids || []);
  $$('#track .cell[data-id]').forEach((c) => c.classList.toggle('run', S.running.has(c.dataset.id)));
});

function cell(a, n) {
  const el = document.createElement('div');
  el.className = 'cell' + (S.running.has(a.id) ? ' run' : '');
  el.dataset.id = a.id;
  el.innerHTML = `<span class="idx">${String(n).padStart(2, '0')}</span><i class="led"></i>`;
  const nm = document.createElement('span');
  nm.className = 'nm';
  nm.textContent = a.name;
  el.append(iconEl(a), nm);
  return el;
}

// Every page is as full as it can be, with no empty cells: its rows hold exactly what the page has, and a row that isn't
// full shares its width between its tiles (the page has 60 columns, which divide evenly for 1 to 6 tiles).
function fit(pg) {
  const cells = [...pg.children], n = cells.length, cols = +track.style.getPropertyValue('--cols') || 4;
  if (!n) return;
  const rows = Math.ceil(n / cols);
  pg.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  cells.forEach((c, i) => {
    const row = Math.floor(i / cols), inRow = row === rows - 1 ? n - row * cols : cols;
    c.style.gridColumn = `span ${60 / inRow}`;
    c.classList.toggle('rs', i % cols === 0);
  });
}

export function render() {
  geometry();
  track.innerHTML = '';
  const per = S.perPage, list = S.layout;
  const total = Math.max(1, Math.ceil(list.length / per));
  page = Math.min(page, total - 1);
  for (let p = 0; p < total; p++) {
    const pg = document.createElement('div');
    pg.className = 'page';
    for (let i = 0; i < per; i++) {
      const a = byId(list[p * per + i]);
      if (a) pg.appendChild(cell(a, p * per + i + 1));
    }
    if (!pg.children.length && !list.length) {                 // an empty dock: one plain invitation
      const e = document.createElement('div');
      e.className = 'cell empty';
      e.innerHTML = '<i class="ph ph-plus"></i>';
      pg.appendChild(e);
    }
    fit(pg);
    track.appendChild(pg);
  }
  go(page, false);
}

function go(p, animate = true) {
  const total = Math.max(1, track.children.length);
  page = Math.max(0, Math.min(p, total - 1));
  track.classList.toggle('live', !animate);
  track.style.transform = `translateX(${-page * pages.clientWidth}px)`;
  pageNo.textContent = `${String(page + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
  if (!animate) requestAnimationFrame(() => track.classList.remove('live'));
}

// ---------- gestures ----------
let g = null;
const overUnpin = (y) => y > pages.getBoundingClientRect().bottom - 56;

pages.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  pages.setPointerCapture(e.pointerId);
  const c = e.target.closest('.cell');
  g = { x: e.clientX, y: e.clientY, cell: c, mode: null, dx: 0, vx: 0, lx: e.clientX, lt: performance.now(), edgeAt: 0 };
  if (c && !c.classList.contains('empty')) {
    c.classList.add('press');
    g.timer = setTimeout(startDrag, 360);
  }
});

function startDrag() {
  if (!g || g.mode) return;
  g.mode = 'drag';
  buzz(16);
  g.cell.classList.remove('press');
  g.cell.classList.add('hold');
  const gh = g.cell.querySelector('.ic').cloneNode(true);
  gh.classList.add('ghost');
  gh.style.setProperty('--ic', getComputedStyle(track).getPropertyValue('--ic'));
  document.body.appendChild(gh);
  g.ghost = gh;
  unpin.classList.add('show');
  moveGhost(g.x, g.y);
}
const moveGhost = (x, y) => { g.ghost.style.left = x + 'px'; g.ghost.style.top = y + 'px'; };

pages.addEventListener('pointermove', (e) => {
  if (!g) return;
  const dx = e.clientX - g.x, dy = e.clientY - g.y, now = performance.now();
  if (!g.mode && Math.hypot(dx, dy) > 10) {
    clearTimeout(g.timer);
    g.cell && g.cell.classList.remove('press');
    g.mode = Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'vert';
    if (g.mode === 'swipe') track.classList.add('live');
  }
  if (g.mode === 'swipe') {
    const total = track.children.length;
    const off = (page === 0 && dx > 0) || (page === total - 1 && dx < 0) ? dx * 0.3 : dx;   // resist at the ends
    track.style.transform = `translateX(${-page * pages.clientWidth + off}px)`;
    g.vx = (e.clientX - g.lx) / Math.max(1, now - g.lt); g.lx = e.clientX; g.lt = now; g.dx = dx;
  } else if (g.mode === 'drag') {
    moveGhost(e.clientX, e.clientY);
    unpin.classList.toggle('armed', overUnpin(e.clientY));
    const r = pages.getBoundingClientRect();
    const edge = e.clientX < r.left + 40 ? -1 : e.clientX > r.right - 40 ? 1 : 0;
    if (edge && now - g.edgeAt > 800) { g.edgeAt = now; movePage(g.cell.dataset.id, page + edge); return; }
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.cell');
    if (over && over !== g.cell && over.parentElement === g.cell.parentElement && !over.classList.contains('empty')) {
      const kids = [...over.parentElement.children];
      over.parentElement.insertBefore(g.cell, kids.indexOf(g.cell) < kids.indexOf(over) ? over.nextSibling : over);
      S.layout = [...track.querySelectorAll('.cell:not(.empty)')].map((c) => c.dataset.id);
      fit(g.cell.parentElement);
      buzz(5);
    }
  }
});

function movePage(id, p) {
  const total = Math.ceil(S.layout.length / S.perPage);
  if (p < 0 || p > total) return;                  // p === total opens a fresh page
  S.layout.splice(S.layout.indexOf(id), 1);
  S.layout.splice(Math.min(p * S.perPage, S.layout.length), 0, id);
  page = p;
  render();
  const c = track.querySelector(`.cell[data-id="${id}"]`);
  if (c) { c.classList.add('hold'); g.cell = c; }
  buzz(10);
}

function finish(e, cancelled) {
  if (!g) return;
  clearTimeout(g.timer);
  g.cell && g.cell.classList.remove('press', 'hold');
  if (g.mode === 'drag') {
    if (!cancelled && overUnpin(e.clientY)) {
      const a = byId(g.cell.dataset.id);
      S.layout = S.layout.filter((id) => id !== g.cell.dataset.id);
      toast(`Removed ${a ? a.name : 'app'} from the dock`);
    }
    g.ghost.remove();
    unpin.classList.remove('show', 'armed');
    saveLayout(); render();
  } else if (g.mode === 'swipe') {
    const W = pages.clientWidth;
    const flick = Math.abs(g.vx) > 0.4;
    const dir = flick ? Math.sign(g.vx) : Math.abs(g.dx) > W * 0.18 ? Math.sign(g.dx) : 0;   // +1 = finger moved right
    go(cancelled ? page : page - dir);
  } else if (g.mode === 'vert') {
    if (!cancelled && e.clientY - g.y < -60) document.dispatchEvent(new CustomEvent('open-library'));
  } else if (!cancelled && g.cell) {
    g.cell.classList.contains('empty') ? document.dispatchEvent(new CustomEvent('open-library')) : launch(g.cell);
  }
  g = null;
}
pages.addEventListener('pointerup', (e) => finish(e, false));
pages.addEventListener('pointercancel', (e) => finish(e, true));

function launch(el) {
  const a = byId(el.dataset.id);
  if (!a) return;
  buzz(10);
  el.classList.remove('fire'); void el.offsetWidth; el.classList.add('fire');
  setTimeout(() => el.classList.remove('fire'), 900);
  api('launch', { id: a.id }).then((r) => { if (!r.ok) toast(`Couldn't open ${a.name}`); }).catch(() => toast('PC not reachable'));
}

$('#drawerBtn').onclick = () => document.dispatchEvent(new CustomEvent('open-library'));
addEventListener('resize', () => { if (!$('#v-dock').hidden) render(); });
