// AbxHub. One window for everything beyond a glance: devices, clipboard history, files, phone apps, reminders, settings.
// It talks to this PC's own AbxDock server (loopback) with a key the app hands to this window only.
'use strict';
const TOKEN = window.ABX?.token || '';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const emo = (code, cls = '') => `<img class="emo ${cls}" src="/island/emoji/${code}.png" alt="" draggable="false">`;
const MIN = 60e3;

// ------------------------------------------------------------------ talking to the PC
async function api(path, body) {
  const r = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-token': TOKEN, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(String(r.status));
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
let toastT = 0;
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
const ago = (ms) => {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
const bytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB` : `${(n / 1073741824).toFixed(1)} GB`;
const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const ROUTE = { wifi: 'Wi-Fi', tailscale: 'Tailscale', usb: 'USB cable' };

// ------------------------------------------------------------------ state
const S = { st: null, clip: [], files: [], todos: [], phone: null, conn: null, fail: 0 };
const view = { clipQ: '', clipF: 'all', phoneQ: '', day: 'Today', clearArmed: 0 };

// ------------------------------------------------------------------ pages
const pg = $('#pg');
const PAGES = {
  devices: { title: 'Devices', sub: () => { const n = S.st?.phones.length || (S.st?.linked ? 1 : 0); return n ? `${n} connected` : 'Nothing connected right now'; }, load: loadDevices, render: renderDevices },
  clipboard: { title: 'Clipboard', sub: () => S.st?.prefs.clipHistory ? `The last ${S.clip.length || 'few'} things you copied, on this PC and your phone` : 'History is off', load: loadClip, render: renderClip, actions: clipActions },
  files: { title: 'Files', sub: () => 'Everything waiting in your Tray, ready to send', load: loadFiles, render: renderFiles, actions: filesActions },
  phone: { title: 'Phone', sub: () => 'Open your phone’s apps on this PC, or mirror its screen', load: loadPhone, render: renderPhone },
  reminders: { title: 'Reminders', sub: () => { const n = S.todos.length; return n ? `${n} to do` : 'Nothing to do'; }, load: loadTodos, render: renderTodos },
  settings: { title: 'Settings', sub: () => 'The island, your phone link and this app', load: async () => {}, render: renderSettings },
};
let page = 'devices';
const last = {};

function go(name, fromHash) {
  if (!PAGES[name]) name = 'devices';
  page = name;
  if (!fromHash) history.replaceState(null, '', '#' + name);
  $$('.nv').forEach((b) => b.classList.toggle('on', b.dataset.page === name));
  $('#pageTitle').textContent = PAGES[name].title;
  last[name] = null; pg.classList.remove('noanim');
  pg.innerHTML = '<div class="skel"></div>';
  pg.style.animation = 'none'; void pg.offsetWidth; pg.style.animation = '';
  $('#pages').scrollTop = 0;
  refresh(true);
}

async function refresh(force) {
  const p = PAGES[page];
  try {
    const [st] = await Promise.all([api('hub/state'), p.load()]);
    S.st = st; S.fail = 0; $('#banner').hidden = true;
  } catch { if (++S.fail >= 2) $('#banner').hidden = false; if (!S.st) return; }
  paint(force);
}

function paint(force) {
  const p = PAGES[page];
  $('#pageSub').textContent = p.sub();
  $('#pageActions').innerHTML = p.actions ? p.actions() : '';
  badges();
  const html = p.render();
  const sig = html + '|' + (S.st ? Math.floor(Date.now() / MIN) : 0);
  if (!force && last[page] === sig) return;
  // keep what the person is typing or pointing at: rebuild only the markup, never the search box they are in
  const typing = document.activeElement?.closest?.('.keep');
  if (typing && !force) return;
  last[page] = sig;
  pg.innerHTML = html;
}

function badges() {
  const st = S.st; if (!st) return;
  const set = (id, n, alert) => { const e = $(id); e.textContent = n || ''; e.classList.toggle('has', !!n); e.classList.toggle('alert', !!alert); };
  set('#nDevices', st.phones.length || (st.linked ? 1 : 0));
  set('#nClipboard', st.counts.clip);
  set('#nFiles', st.counts.files);
  set('#nPhone', 0);
  set('#nReminders', st.counts.todos, st.ringing);
  const up = st.phones.length > 0 || st.linked;
  $('#linkState').classList.toggle('up', up);
  $('#linkState span').textContent = up ? (st.phones[0] ? `${st.phones[0].name} · ${ROUTE[st.phones[0].route] || 'linked'}` : 'Phone linked in the background') : 'No device connected';
}

// ------------------------------------------------------------------ Devices
async function loadDevices() { S.conn = await api('hub/connect'); }

const ring = (lvl, charging) => {
  const c = 2 * Math.PI * 23, off = c * (1 - Math.max(0, Math.min(100, lvl)) / 100);
  return `<div class="ring ${lvl <= 20 ? 'low' : lvl <= 40 ? 'mid' : ''}"><svg viewBox="0 0 58 58"><circle class="bg" cx="29" cy="29" r="23"/><circle class="fg" cx="29" cy="29" r="23" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/></svg><b>${lvl}${charging ? '<span style="font-size:9px;margin-left:1px">⚡</span>' : ''}</b></div>`;
};

function renderDevices() {
  const st = S.st, cn = S.conn; if (!st) return '<div class="skel"></div>';
  const pc = st.pc;
  const pcBat = pc.present ? `<div class="dev-row">${ring(pc.level, pc.plugged)}<div class="meta"><b>${pc.plugged ? 'Charging' : 'On battery'}</b><span>${pc.level}% remaining</span></div></div>` : `<div class="dev-row"><div class="meta"><b>Plugged in</b><span>No battery</span></div></div>`;
  const pcCard = `<article class="card dev"><div class="dev-top"><div class="dev-ic">${emo('1f4bb')}</div><div class="dev-n"><b>${esc(pc.name)}</b><span>This PC</span></div><span class="chip ok"><i></i>Online</span></div>${pcBat}<div class="dev-chips"><span class="chip">AbxDock ${esc(st.version)}</span>${st.game ? `<span class="chip warn"><i></i>Gaming: ${esc(st.game)}</span>` : ''}</div></article>`;

  const phones = st.phones.map((p, i) => {
    const bat = i === 0 && st.battery ? `<div class="dev-row">${ring(st.battery.level, st.battery.charging)}<div class="meta"><b>${st.battery.charging ? 'Charging' : 'On battery'}</b><span>${st.battery.level}% remaining</span></div></div>` : '';
    const buds = i === 0 ? (st.buds || []).slice(0, 3).map((b) => `<div class="bud">${emo('1f3a7', '')}<span>${esc(b.name)}</span><b>${b.level}%</b></div>`).join('') : '';
    return `<article class="card dev"><div class="dev-top"><div class="dev-ic">${emo('1f4f1')}</div><div class="dev-n"><b>${esc(p.name)}</b><span>${p.ver ? 'AbxDock ' + esc(p.ver) : 'Browser'}</span></div><span class="chip ok"><i></i>Online</span></div>
      <div class="dev-chips"><span class="chip">${ROUTE[p.route] || 'Linked'}</span>${p.outdated ? `<span class="chip warn"><i></i>Update available</span>` : ''}${st.linked ? `<span class="chip ok"><i></i>Background link on</span>` : `<span class="chip">Background link off</span>`}</div>${bat}${buds}</article>`;
  });
  let phoneBlock = phones.join('');
  if (!phones.length && st.linked) {
    phoneBlock = `<article class="card dev"><div class="dev-top"><div class="dev-ic">${emo('1f4f1')}</div><div class="dev-n"><b>Your phone</b><span>Linked in the background</span></div><span class="chip ok"><i></i>Online</span></div><div class="dev-chips"><span class="chip ok"><i></i>Background link on</span></div>${st.battery ? `<div class="dev-row">${ring(st.battery.level, st.battery.charging)}<div class="meta"><b>${st.battery.charging ? 'Charging' : 'On battery'}</b><span>${st.battery.level}% remaining</span></div></div>` : ''}</article>`;
  }
  if (!phoneBlock) phoneBlock = `<article class="card dev"><div class="empty" style="padding:26px 8px">${emo('1f4f1')}<b>No phone connected</b><span>Open AbxDock on your phone, or add it with the PIN below.</span></div></article>`;

  const pin = cn ? cn.pin.split('').map((d) => `<span>${esc(d)}</span>`).join('') : '';
  const addrs = cn ? cn.addrs.map((a) => `<button data-copy="${esc(a + '/app')}" title="Copy the install link"><span>${esc(a)}/app</span><small>Copy</small></button>`).join('') : '';
  const add = cn ? `<article class="card add"><div class="pin" aria-label="Pairing PIN">${pin}</div><div><h3>Add a device</h3><p>Install AbxDock from one of these addresses, open it, and enter this PIN.</p><div class="addr">${addrs || '<p>No network found.</p>'}</div><div class="acts"><button class="btn" data-act="newpin">New PIN</button></div></div></article>` : '';

  const hl = (cls, t, d, btn = '') => `<div class="hl"><span class="dotc ${cls}">${cls === 'ok' ? '✓' : cls === 'warn' ? '!' : '×'}</span><div class="tx"><b>${t}</b><span>${d}</span></div>${btn}</div>`;
  const rows = cn ? [
    cn.firewall ? hl('ok', 'Reachable on this network', 'Phones on your Wi-Fi and Tailscale can connect.') : hl('warn', 'Windows may be blocking phones', 'Allow AbxDock through the firewall so phones on other networks can reach it.', '<button class="btn" data-act="firewall">Fix</button>'),
    cn.tailnet.length ? hl('ok', 'Tailscale is on', `Your phone can reach this PC from any network at ${esc(cn.tailnet[0])}.`) : hl('warn', 'Tailscale isn’t on this PC', 'Install it on both devices to connect from anywhere, not just the same Wi-Fi.'),
    st.phones.some((p) => p.outdated) ? hl('warn', 'The phone app is out of date', 'Open Setup in AbxDock on the phone and tap Update.') : hl('ok', 'Everything is up to date', `AbxDock ${esc(st.version)} on this PC${st.phones[0]?.ver ? ` and ${esc(st.phones[0].ver)} on the phone` : ''}.`),
    st.linked ? hl('ok', 'The phone’s background link is running', 'Alarms, files and your clipboard reach the phone even when the app is closed.') : hl('warn', 'The phone’s background link isn’t reaching this PC', 'On the phone: Setup → Phone &amp; PC → Works in the background.'),
  ].join('') : '';
  return `<div class="sec"><div class="sec-h"><h2>Your devices</h2></div><div class="dev-grid">${pcCard}${phoneBlock}</div></div>
    <div class="sec"><div class="sec-h"><h2>Add a device</h2></div>${add}</div>
    <div class="sec"><div class="sec-h"><h2>Connection health</h2></div><div class="card health">${rows}</div></div>`;
}

// ------------------------------------------------------------------ Clipboard
async function loadClip() { S.clip = await api('hub/clip'); }
function clipActions() {
  if (!S.st?.prefs.clipHistory) return '';
  const armed = view.clearArmed > Date.now();
  return `<button class="btn ${armed ? 'armed' : 'danger'} ${S.clip.some((c) => !c.pinned) ? '' : 'off'}" data-act="clipclear">${armed ? 'Click again to clear' : 'Clear history'}</button>`;
}
function renderClip() {
  if (!S.st) return '<div class="skel"></div>';
  if (!S.st.prefs.clipHistory) return `<div class="empty">${emo('1f4cb')}<b>Clipboard history is off</b><span>Turn it on and AbxHub keeps the last things you copy, in memory only, so you can find them again.</span><button class="btn primary" data-act="cliphist-on">Turn on</button></div>`;
  const q = view.clipQ.trim().toLowerCase(), f = view.clipF;
  const list = S.clip.filter((c) => (f === 'all' || (f === 'pinned' ? c.pinned : c.from === f)) && (!q || c.text.toLowerCase().includes(q)));
  const items = list.map((c) => `<article class="clip ${c.pinned ? 'pinned' : ''}" data-id="${esc(c.id)}" tabindex="0">
      <div class="clip-src">${emo(c.from === 'phone' ? '1f4f1' : '1f4bb')}</div>
      <div class="clip-body"><p class="clip-text">${esc(c.text.slice(0, 700))}</p><div class="clip-meta">${c.from === 'phone' ? 'From your phone' : 'This PC'} · ${ago(c.at)} · ${c.text.length} characters${c.pinned ? ' · Pinned' : ''}</div></div>
      <div class="clip-acts"><button class="ib" data-a="send" title="Send to phone" aria-label="Send to phone">${emo('1f4f2')}</button><button class="ib" data-a="pin" title="${c.pinned ? 'Unpin' : 'Pin'}" aria-label="Pin">${emo('1f4cc')}</button><button class="ib" data-a="delete" title="Delete" aria-label="Delete">${emo('1f5d1')}</button></div></article>`).join('');
  const body = items || `<div class="empty">${emo('1f4cb')}<b>${S.clip.length ? 'No matches' : 'Nothing copied yet'}</b><span>${S.clip.length ? 'Try a different search.' : 'Copy something on this PC or your phone and it shows up here. Click an item to copy it again.'}</span></div>`;
  return `<div class="tools keep"><label class="search keep">${emo('1f50d')}<input id="clipQ" class="keep" placeholder="Search your clipboard" value="${esc(view.clipQ)}" autocomplete="off" spellcheck="false"></label>
    <div class="seg" id="clipF">${['all', 'pc', 'phone', 'pinned'].map((k) => `<button data-f="${k}" class="${f === k ? 'on' : ''}">${{ all: 'All', pc: 'This PC', phone: 'Phone', pinned: 'Pinned' }[k]}</button>`).join('')}</div></div><div class="clips">${body}</div>`;
}

// ------------------------------------------------------------------ Files
async function loadFiles() { S.files = await api('hub/files'); }
function filesActions() {
  return `<button class="btn" data-act="folder">${emo('1f4c2')}Open folder</button><button class="btn ${S.files.length ? '' : 'off'}" data-act="sendall">${emo('1f4f2')}Send all to phone</button><button class="btn danger ${S.files.length ? '' : 'off'}" data-act="filesclear">Clear</button>`;
}
function renderFiles() {
  const th = (f) => ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'pdf', 'mp4', 'mov', 'mkv', 'docx', 'xlsx', 'pptx', 'txt', 'svg'].includes(f.ext)
    ? `<img src="/api/hub/thumb?id=${encodeURIComponent(f.id)}&t=${TOKEN}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ext',textContent:'${esc(f.ext)}'}))">`
    : `<span class="ext">${esc(f.ext || 'file')}</span>`;
  const cards = S.files.map((f) => `<article class="file" data-id="${esc(f.id)}"><div class="file-th">${th(f)}</div><div class="file-i"><b title="${esc(f.name)}">${esc(f.name)}</b><span>${bytes(f.size)} · ${ago(f.added)}</span></div>
      <div class="file-a"><button class="ib" data-a="send" title="Send to phone" aria-label="Send to phone">${emo('1f4f2')}</button><button class="ib" data-a="open" title="Open" aria-label="Open">${emo('1f4c4')}</button><button class="ib" data-a="reveal" title="Show in folder" aria-label="Show in folder">${emo('1f4c2')}</button><button class="ib" data-a="remove" title="Remove from the list" aria-label="Remove">${emo('1f5d1')}</button></div></article>`).join('');
  return `<div class="drop" id="drop" tabindex="0" role="button" aria-label="Add files">${emo('1f4e5')}<span>Drop files here, or click to choose</span></div><input type="file" id="pick" multiple hidden>
    ${cards ? `<div class="files">${cards}</div>` : `<div class="empty">${emo('1f4c1')}<b>Your Tray is empty</b><span>Files you drop on the island, send from the phone, or add here wait in this list until you send, open or remove them.</span></div>`}`;
}

// ------------------------------------------------------------------ Phone
async function loadPhone() { S.phone = await api('hub/phone'); }
function renderPhone() {
  const p = S.phone; if (!p) return '<div class="skel"></div>';
  const a = p.adb || {};
  const state = !p.scrcpy ? ['bad', 'scrcpy isn’t installed on this PC'] : a.unauthorized ? ['warn', 'Allow this PC on the phone'] : a.usb ? ['ok', 'Connected by USB'] : a.wifi ? ['ok', 'Connected over Wi-Fi'] : a.ip ? ['warn', 'Phone not reachable right now'] : ['warn', 'Not set up yet'];
  const hint = a.unauthorized ? 'A prompt on the phone asks to allow USB debugging. Tick “Always allow” and tap Allow.'
    : a.usb || a.wifi ? 'Ready. Mirroring and phone apps open in their own windows on this PC.'
    : 'Turn on USB debugging in the phone’s Developer options, plug it in once and allow this PC. After that it works over Wi-Fi, no cable.';
  const q = view.phoneQ.trim().toLowerCase();
  const list = p.apps.filter((x) => !q || x.l.toLowerCase().includes(q));
  const apps = list.map((x) => `<button class="app-t" data-p="${esc(x.p)}" title="${esc(x.l)}">${x.i ? `<img src="${x.i}" alt="">` : '<i></i>'}<span>${esc(x.l)}</span></button>`).join('');
  return `<div class="two"><article class="card tile"><div class="tile-h">${emo('1f5a5')}<div><b>Mirror the screen</b><span>See and control the phone from this PC</span></div></div><p>Shows the whole phone in a window. Your keyboard and mouse work on it.</p><div><button class="btn primary ${p.scrcpy ? '' : 'off'}" data-act="mirror">Show phone screen</button></div></article>
    <article class="card tile"><div class="tile-h">${emo('1f50c')}<div><b>Connection</b><span class="chip ${state[0]}" style="margin-top:4px"><i></i>${esc(state[1])}</span></div></div><p>${esc(hint)}</p></article></div>
    <div class="sec"><div class="sec-h"><h2>Phone apps</h2><label class="search keep">${emo('1f50d')}<input id="phoneQ" class="keep" placeholder="Search apps" value="${esc(view.phoneQ)}" autocomplete="off" spellcheck="false"></label></div>
    ${apps ? `<div class="apps">${apps}</div>` : `<div class="card"><div class="empty">${emo('1f4f2')}<b>${p.apps.length ? 'No matches' : 'No apps yet'}</b><span>${p.apps.length ? 'Try a different search.' : 'Open AbxDock on your phone once and its apps appear here. Tap one to open it in a window on this PC.'}</span></div></div>`}</div>`;
}

// ------------------------------------------------------------------ Reminders
async function loadTodos() { S.todos = await api('todos'); }
const dueLabel = (t) => {
  if (!t.due) return '';
  const d = new Date(t.due), now = Date.now(), day0 = new Date().setHours(0, 0, 0, 0);
  const off = Math.round((new Date(t.due).setHours(0, 0, 0, 0) - day0) / 864e5);
  const mins = Math.round((t.due - now) / MIN);
  if (t.ringing) return 'Ringing now';
  if (mins < 0) return mins > -60 ? `${-mins} min ago` : `${clock(t.due)} · ${off === 0 ? 'today' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  if (mins < 60) return `in ${mins} min`;
  return `${off === 0 ? '' : off === 1 ? 'Tomorrow ' : d.toLocaleDateString('en-US', { weekday: 'short' }) + ' '}${clock(t.due)}`;
};
function renderTodos() {
  const now = Date.now(), end = new Date().setHours(23, 59, 59, 999);
  const groups = [['Ringing', (t) => t.ringing], ['Overdue', (t) => t.due && t.due < now && !t.ringing], ['Today', (t) => t.due && t.due >= now && t.due <= end], ['Later', (t) => t.due > end], ['No time', (t) => !t.due]];
  const seen = new Set();
  const secs = groups.map(([name, fn]) => {
    const rows = S.todos.filter((t) => !seen.has(t.id) && fn(t)); rows.forEach((t) => seen.add(t.id));
    if (!rows.length) return '';
    return `<div class="sec"><div class="sec-h"><h2>${name}<span class="sec-count">${rows.length}</span></h2></div><div class="rows">${rows.map((t) => `<div class="todo ${t.ringing ? 'ring' : ''}" data-id="${esc(t.id)}"><button class="tc" data-a="done" aria-label="Done"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-6.5"/></svg></button><span class="tt">${esc(t.text)}</span>${t.repeat ? `<span class="chip">${t.repeat === 'daily' ? 'Every day' : 'Weekdays'}</span>` : ''}<span class="td ${t.due && t.due < now && !t.ringing ? 'over' : ''}">${esc(dueLabel(t))}</span>${t.due ? `<button class="ib" data-a="snooze" title="Snooze 10 minutes" aria-label="Snooze 10 minutes">${emo('23f0')}</button>` : ''}<button class="ib" data-a="delete" title="Delete" aria-label="Delete">${emo('1f5d1')}</button></div>`).join('')}</div></div>`;
  }).join('');
  const body = secs || `<div class="empty">${emo('2705')}<b>All clear</b><span>Add a reminder with a time and AbxDock tells you as it gets close: a few quiet heads-ups, then the alarm on your PC and phone.</span></div>`;
  return `<form class="compose keep" id="compose" autocomplete="off"><input type="text" class="keep" id="todoText" placeholder="Remind me to…" maxlength="200" aria-label="Reminder"><input type="time" class="keep" id="todoTime" aria-label="Time"><button class="btn primary" type="submit">Add</button></form>
    <div class="cdays seg" id="cdays">${['Today', 'Tomorrow', 'Daily', 'Weekdays'].map((d) => `<button type="button" data-d="${d}" class="${view.day === d ? 'on' : ''}">${d}</button>`).join('')}</div>${body}`;
}

// ------------------------------------------------------------------ Settings
const sw = (k, title, desc, icon) => `<div class="row" data-k="${k}">${icon ? emo(icon) : ''}<div class="rt"><b>${title}</b>${desc ? `<small>${desc}</small>` : ''}</div><button class="sw" role="switch" aria-checked="${!!S.st.prefs[k]}" aria-label="${title}"></button></div>`;
function renderSettings() {
  const st = S.st; if (!st) return '<div class="skel"></div>';
  const P = st.prefs;
  return `<div class="sec"><div class="sec-h"><h2>Dynamic Island</h2></div><div class="card group">
      ${sw('island', 'Show the island', 'The small bar at the top of your screen', '2728')}
      ${sw('music', 'Music', 'Now playing, lyrics and controls', '1f3b5')}
      ${sw('calendar', 'Calendar', P.calendars ? `${P.calendars} linked` : 'Link one from the island’s settings', '1f5d3')}
      ${sw('mirror', 'Camera mirror', 'A quick look at yourself', '1fa9e')}
      ${sw('stats', 'CPU and memory', 'Live numbers in the open island', '1f4ca')}
      ${sw('hud', 'Volume pop-up', 'Replaces the Windows one', '1f50a')}
      ${sw('notify', 'Notifications', 'Windows banners in the island', '1f514')}
      ${sw('fullscreen', 'Hide in fullscreen', 'Games and video stay clear', '1f3ae')}
      ${sw('todo', 'Reminders on the island', 'Heads-ups and the alarm', '23f0')}
      <div class="row static">${emo('2194')}<div class="rt"><b>Size</b></div><div class="seg" id="size">${['s', 'm', 'l'].map((k) => `<button data-v="${k}" class="${P.size === k ? 'on' : ''}">${{ s: 'Small', m: 'Medium', l: 'Large' }[k]}</button>`).join('')}</div></div></div></div>
    <div class="sec"><div class="sec-h"><h2>Phone link</h2></div><div class="card group">
      ${sw('clipboard', 'Clipboard sync', 'Copy on one device, paste on the other', '1f4cb')}
      ${sw('clipHistory', 'Clipboard history', 'Keeps the last things you copied, in memory only', '1f4dd')}
      ${sw('lockAway', 'Lock when I leave', 'Locks the PC about two minutes after your phone goes out of reach', '1f510')}</div></div>
    <div class="sec"><div class="sec-h"><h2>This app</h2></div><div class="card group">
      ${sw('autostart', 'Start with Windows', 'AbxDock opens quietly in the tray at sign-in', '1f680')}
      <div class="row" data-act="downloads">${emo('1f4c2')}<div class="rt"><b>Received files folder</b><small>Downloads\\AbxDock</small></div><button class="btn">Open</button></div>
      <div class="row" data-act="captures">${emo('1f4f8')}<div class="rt"><b>Captures folder</b><small>Screenshots, recordings and lyric cards</small></div><button class="btn">Open</button></div></div></div>
    <div class="about"><span><b>AbxDock</b> ${esc(st.version)}</span><span><b>This PC</b> ${esc(st.host)}</span></div>`;
}

// ------------------------------------------------------------------ doing things
const bridge = (m) => { try { window.chrome?.webview?.postMessage(m); } catch {} };

document.addEventListener('click', async (e) => {
  const t = e.target;
  const nav = t.closest('.nv'); if (nav) return go(nav.dataset.page);
  const copy = t.closest('[data-copy]'); if (copy) { try { await navigator.clipboard.writeText(copy.dataset.copy); toast('Copied'); } catch { toast('Couldn’t copy'); } return; }

  const act = t.closest('[data-act]')?.dataset.act;
  if (act) return action(act, t.closest('[data-act]'));

  const clip = t.closest('.clip');
  if (clip) {
    const id = clip.dataset.id, b = t.closest('.ib')?.dataset.a;
    try {
      if (!b) { await api('hub/clip', { a: 'copy', id }); toast('Copied to the clipboard'); }
      else if (b === 'send') { await api('hub/clip', { a: 'send', id }); toast('Sent to your phone'); }
      else { S.clip = await api('hub/clip', { a: b, id }); paint(true); }
    } catch { toast('Couldn’t do that'); }
    return;
  }
  const fl = t.closest('.file'), fb = t.closest('.file .ib')?.dataset.a;
  if (fl && fb) {
    try { const r = await api('hub/files', { a: fb, id: fl.dataset.id }); if (r?.msg) toast(r.msg); if (fb === 'remove') { fl.style.opacity = '0'; await loadFiles(); paint(true); } } catch { toast('Couldn’t do that'); }
    return;
  }
  const cf = t.closest('#clipF button'); if (cf) { view.clipF = cf.dataset.f; return paint(true); }
  const app = t.closest('.app-t');
  if (app) {
    app.classList.add('busy'); toast('Opening…', 6000);
    try { const r = await api('hub/phone', { a: 'open', p: app.dataset.p }); toast(r?.msg || 'Opened'); } catch { toast('Couldn’t open it'); }
    app.classList.remove('busy'); return;
  }
  const day = t.closest('#cdays button'); if (day) { view.day = day.dataset.d; $$('#cdays button').forEach((b) => b.classList.toggle('on', b === day)); return; }
  const td = t.closest('.todo'), tb = t.closest('.todo [data-a]')?.dataset.a;
  if (td && tb) {
    const id = td.dataset.id;
    if (tb === 'done') { $('.tc', td).classList.add('done'); td.classList.add('gone'); await new Promise((r) => setTimeout(r, 260)); }
    try { await api('todo/act', { id, a: tb, min: 10 }); } catch { toast('Couldn’t do that'); }
    await loadTodos(); paint(true); if (tb === 'snooze') toast('Snoozed for 10 minutes'); return;
  }
  const sz = t.closest('#size button'); if (sz) return setPref('size', sz.dataset.v);
  const row = t.closest('.row[data-k]'); if (row) return setPref(row.dataset.k, row.querySelector('.sw').getAttribute('aria-checked') !== 'true');
});

async function setPref(k, v) {
  if (k !== 'size') { const el = $(`.row[data-k="${k}"] .sw`); if (el) el.setAttribute('aria-checked', String(v)); }
  else $$('#size button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  try { S.st.prefs = await api('hub/prefs', { k, v }); last.settings = null; paint(true); }
  catch { toast('Couldn’t change that'); refresh(true); }
}

async function action(a, el) {
  try {
    if (a === 'newpin') { await api('hub/newpin', {}); S.conn = await api('hub/connect'); toast('New PIN created'); paint(true); }
    else if (a === 'firewall') { toast('Approve the Windows prompt…', 5000); const r = await api('hub/firewall', {}); toast(r.ok ? 'Done. Phones can connect now' : 'Not changed'); S.conn = await api('hub/connect'); paint(true); }
    else if (a === 'clipclear') {
      if (view.clearArmed > Date.now()) { view.clearArmed = 0; S.clip = await api('hub/clip', { a: 'clear' }); toast('History cleared'); }
      else { view.clearArmed = Date.now() + 3500; setTimeout(() => paint(true), 3600); }
      paint(true);
    }
    else if (a === 'cliphist-on') { S.st.prefs = await api('hub/prefs', { k: 'clipHistory', v: true }); paint(true); }
    else if (a === 'folder' || a === 'downloads') bridge('downloads');
    else if (a === 'captures') bridge('captures');
    else if (a === 'sendall') { const r = await api('hub/files', { a: 'sendall' }); toast(r.msg); }
    else if (a === 'filesclear') { await api('hub/files', { a: 'clear' }); await loadFiles(); paint(true); toast('Tray cleared'); }
    else if (a === 'mirror') { toast('Opening your phone…', 6000); const r = await api('hub/phone', { a: 'mirror' }); toast(r.msg || 'Opened'); }
  } catch { toast('Couldn’t do that. Is AbxDock still running?'); }
}

// typing: search boxes and the reminder form
document.addEventListener('input', (e) => {
  if (e.target.id === 'clipQ') { view.clipQ = e.target.value; refilter(renderClip, '.clips', '#clipQ'); }
  if (e.target.id === 'phoneQ') { view.phoneQ = e.target.value; refilter(renderPhone, '.apps, .card:has(.empty)', '#phoneQ'); }
});
// re-render the list under a search box without losing focus or caret
function refilter(render, _sel, inputSel) {
  const el = $(inputSel), pos = el?.selectionStart;
  last[page] = null; pg.classList.add('noanim'); pg.innerHTML = render();
  const n = $(inputSel); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch {} }
}
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'compose') return;
  e.preventDefault();
  const text = $('#todoText').value.trim(); if (!text) return $('#todoText').focus();
  const time = $('#todoTime').value;
  let due = 0, repeat = '';
  if (time) {
    const [h, m] = time.split(':').map(Number), d = new Date();
    if (view.day === 'Tomorrow') d.setDate(d.getDate() + 1);
    d.setHours(h, m, 0, 0);
    if ((view.day === 'Daily' || view.day === 'Weekdays') && d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
    due = d.getTime(); repeat = { Daily: 'daily', Weekdays: 'weekdays' }[view.day] || '';
  } else if (view.day === 'Daily' || view.day === 'Weekdays') { toast('Pick a time for a repeating reminder'); return $('#todoTime').focus(); }
  try { await api('todos', { text, due, repeat }); } catch { return toast('Couldn’t add it'); }
  await loadTodos(); last.reminders = null; paint(true); $('#todoText')?.focus();
  toast(due ? 'Added. It will warn you as the time gets close' : 'Added');
});

// ---- files in by drag and drop, or the picker
const stop = (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); };
window.addEventListener('dragover', stop); window.addEventListener('drop', stop);
document.addEventListener('dragover', (e) => { if (page === 'files') $('#drop')?.classList.add('over'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#drop')?.classList.remove('over'); });
document.addEventListener('drop', (e) => { $('#drop')?.classList.remove('over'); if (page === 'files' && e.dataTransfer?.files?.length) upload([...e.dataTransfer.files]); });
document.addEventListener('click', (e) => { if (e.target.closest('#drop')) $('#pick')?.click(); });
document.addEventListener('change', (e) => { if (e.target.id === 'pick') { upload([...e.target.files]); e.target.value = ''; } });
async function upload(files) {
  let ok = 0;
  for (const f of files) {
    toast(`Adding ${f.name}…`, 20000);
    try {
      const r = await fetch('/api/hub/upload?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'x-token': TOKEN, 'content-type': 'application/octet-stream' }, body: f });
      if (r.ok) ok++;
    } catch {}
  }
  toast(ok === files.length ? (ok === 1 ? 'Added to your Tray' : `Added ${ok} files to your Tray`) : `Added ${ok} of ${files.length}`);
  await loadFiles(); paint(true);
}

// ---- keyboard: / to search, Ctrl+1..6 to switch
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (e.key === '/' && !typing) { const i = $('#clipQ') || $('#phoneQ'); if (i) { e.preventDefault(); i.focus(); } }
  if (e.key === 'Escape' && typing) { const i = document.activeElement; if (i.id === 'clipQ' || i.id === 'phoneQ') { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } i.blur(); }
  if ((e.ctrlKey || e.metaKey) && /^[1-6]$/.test(e.key)) { e.preventDefault(); go(['devices', 'clipboard', 'files', 'phone', 'reminders', 'settings'][+e.key - 1]); }
});
$('#pg').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList?.contains('clip')) e.target.click(); });
window.chrome?.webview?.addEventListener('message', (e) => { const m = String(e.data || ''); if (m.startsWith('go:')) go(m.slice(3)); });

// ------------------------------------------------------------------ run
setInterval(() => { if (!document.hidden) refresh(false); }, 2200);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(false); });
go((location.hash || '#devices').slice(1), true);
