// Windows: every open window on the PC (what Alt+Tab shows), with switch / minimise / maximise / full screen / close,
// and for browsers their tabs — tap to switch, ✕ to close. Refreshes every 2 s, only while this view is on screen.
import { $, S, api, toast, buzz, iconUrl } from './core.js';

const listEl = $('#winList'), detail = $('#winDetail');
let wins = [], sel = null, tabs = [], timer = 0, tabTimer = 0, armed = null;

const icon = (w) => (w.app ? iconUrl(w.app) : `/api/winicon?h=${w.h}&t=${S.token}`);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// "Enhanced Windock clone - Windock New PR - Visual Studio Code" → the app part goes in the subtitle
const split = (w) => {
  const m = w.title.match(/^(.*?)\s[-–—]\s([^-–—]+)$/);
  return m ? [m[1], m[2]] : [w.title, w.exe];
};

export function startWins() { if (!timer) { load(); timer = setInterval(load, 2000); } }
export function stopWins() { clearInterval(timer); clearInterval(tabTimer); timer = tabTimer = 0; }

async function load() {
  try { wins = await (await api('windows')).json(); } catch { return; }
  if (sel && !wins.some((w) => w.h === sel)) sel = null;
  if (!sel && wins.length) pick((wins.find((w) => w.fg) || wins[0]).h, false);
  renderList();
  renderDetail();
}

function pick(h, user = true) {
  if (sel === h) return;
  sel = h; tabs = []; armed = null;
  clearInterval(tabTimer); tabTimer = 0;
  const w = wins.find((x) => x.h === h);
  if (w?.browser) { loadTabs(); tabTimer = setInterval(loadTabs, 3000); }
  if (user) { buzz(8); renderList(); renderDetail(); }
}

async function loadTabs() {
  const h = sel;
  try { const t = await (await api('tabs?h=' + h)).json(); if (h === sel) { tabs = t; renderTabs(); } } catch {}
}

function renderList() {
  listEl.innerHTML = wins.length ? '' : '<div class="win-none"><i class="ph ph-app-window"></i>No windows open</div>';
  for (const w of wins) {
    const [t, sub] = split(w);
    const b = document.createElement('button');
    b.className = 'win' + (w.h === sel ? ' sel' : '') + (w.min ? ' min' : '');
    b.innerHTML = `<img alt="" src="${icon(w)}"><span class="wt"><b>${esc(t)}</b><small>${esc(sub)}</small></span>${w.fg ? '<i class="led ok"></i>' : w.min ? '<i class="ph ph-arrow-line-down"></i>' : ''}`;
    $('img', b).onerror = (e) => { e.target.style.visibility = 'hidden'; };
    b.onclick = () => pick(w.h);
    listEl.appendChild(b);
  }
}

function renderDetail() {
  const w = wins.find((x) => x.h === sel);
  if (!w) { detail.innerHTML = '<div class="win-none">Pick a window</div>'; return; }
  const [t, sub] = split(w);
  if (detail.dataset.h !== w.h || detail.dataset.state !== `${w.min}${w.max}${w.fg}`) {
    detail.dataset.h = w.h; detail.dataset.state = `${w.min}${w.max}${w.fg}`;
    detail.innerHTML = `
      <header class="wd-head"><img alt="" src="${icon(w)}"><div><b>${esc(t)}</b><small>${esc(sub)}</small></div></header>
      <div class="wd-acts">
        <button class="key" data-a="focus"><i class="ph ph-arrow-square-out"></i>${w.fg ? 'In front' : 'Switch to'}</button>
        <button class="key" data-a="min"><i class="ph ph-minus"></i>Minimise</button>
        <button class="key" data-a="max"><i class="ph ${w.max ? 'ph-corners-in' : 'ph-corners-out'}"></i>${w.max ? 'Restore' : 'Maximise'}</button>
        <button class="key" data-a="full"><i class="ph ph-frame-corners"></i>Full screen</button>
        <button class="key close" data-a="close"><i class="ph ph-x"></i>Close</button>
      </div>
      ${w.browser ? '<div class="cap wd-cap">Tabs <span class="mono faint" id="tabCount"></span></div><div class="tabs-list" id="tabsList"></div>' : ''}`;
    detail.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => act(w, b.dataset.a, b)));
    if (w.browser) renderTabs();
  }
}

async function act(w, a, btn) {
  if (a === 'close' && armed !== w.h) {                  // closing takes a second tap
    armed = w.h; buzz(14);
    btn.classList.add('armed'); btn.lastChild.textContent = 'Tap to close';
    setTimeout(() => { if (armed === w.h) { armed = null; btn.classList.remove('armed'); btn.lastChild.textContent = 'Close'; } }, 2500);
    return;
  }
  armed = null; buzz(10);
  try {
    const r = await api('window', { h: w.h, a });
    if (!r.ok) toast('That window is gone');
  } catch {}
  setTimeout(load, a === 'close' ? 600 : 250);
}

function renderTabs() {
  const box = $('#tabsList');
  if (!box) return;
  $('#tabCount').textContent = tabs.length ? String(tabs.length).padStart(2, '0') : '';
  box.innerHTML = tabs.length ? '' : '<div class="win-none small">Reading tabs…</div>';
  for (const t of tabs) {
    const row = document.createElement('div');
    row.className = 'tabrow' + (t.sel ? ' on' : '');
    row.innerHTML = `<button class="tab-t"><i class="led${t.sel ? ' ok' : ''}"></i><span>${esc(t.title)}</span></button><button class="tab-x" aria-label="Close tab"><i class="ph ph-x"></i></button>`;
    $('.tab-t', row).onclick = () => tabAct(t, 'select');
    $('.tab-x', row).onclick = () => { row.classList.add('going'); tabAct(t, 'close'); };
    box.appendChild(row);
  }
}

async function tabAct(t, a) {
  buzz(a === 'close' ? 14 : 8);
  try {
    const r = await api('tab', { h: sel, i: t.i, a });
    if (!r.ok) toast('Couldn’t reach that tab');
  } catch {}
  setTimeout(loadTabs, 250);
}
