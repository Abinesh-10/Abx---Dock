// AbxHub. One window for everything beyond a glance: devices, clipboard history, files, phone apps, reminders, settings.
// It talks to this PC's own AbxDock server (loopback) with a key the app hands to this window only.
'use strict';
const TOKEN = window.ABX?.token || '';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const emo = (code, cls = '') => `<img class="emo ${cls}" src="/island/emoji/${code}.png" alt="" draggable="false">`;
const MIN = 60e3;

// ------------------------------------------------------------------ icons: one family, drawn here (24 px grid, 1.7 stroke)
const PATHS = {
  info: '<path d="M12 11v7M12 6.5v.2"/>',
  devices: '<rect x="2.5" y="4" width="14" height="10" rx="2"/><path d="M6.5 18h6M9.5 14v4"/><rect x="18" y="8.5" width="3.5" height="9" rx="1"/>',
  clipboard: '<rect x="5" y="4.5" width="14" height="16.5" rx="2.5"/><path d="M9 4.5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v.5M8.5 11h7M8.5 15h5"/>',
  files: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  reminders: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4.2l2.8 1.8M5 3.8 3 5.8M19 3.8l2 2"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/>',
  send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
  pin: '<path d="M12 16.5V22M8 3h8l-1 6.5 3 3.2V15H6v-2.3l3-3.2z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  open: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6A2.5 2.5 0 0 0 13 3.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/>',
  upload: '<path d="M12 15V4m0 0L8 8m4-4 4 4M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  cast: '<path d="M2.5 8V6a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M2.5 12a9 9 0 0 1 8.5 8M2.5 16a5 5 0 0 1 4.5 4M2.5 20h.01"/>',
  check: '<path d="M4.5 12.5l4.5 4.5 10.5-10.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  snooze: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4.2l2.8 1.8"/>',
  checkup: '<path d="M12 21s-7-4.4-7-10a4.2 4.2 0 0 1 7-3.1A4.2 4.2 0 0 1 19 11c0 5.6-7 10-7 10z"/><path d="M8 12h2.2l1.3-2.3 1.7 4.4 1.2-2.1H16"/>',
  auto: '<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z"/>',
  find: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>',
  call: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
};
const ic = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[n]}</svg>`;

// ------------------------------------------------------------------ talking to the PC
async function api(path, body) {
  const r = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-token': TOKEN, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  if (!r.ok) { const e = new Error(String(r.status)); e.data = j; throw e; }
  return j;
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
const S = { health: null, st: null, clip: [], files: [], todos: [], phone: null, conn: null, ai: null, cals: [], auto: null, wol: null, fail: 0 };
const view = { dd: '', rename: '', pair: { open: false, addr: '', code: '', connect: '', msg: '' }, auto: { when: 'phone-in', whenValue: '', days: 'daily', act: 'notify', actValue: '', name: '' }, addFor: 'phone', clipQ: '', clipF: 'all', clipSel: '', phoneQ: '', day: 'Today', clearArmed: 0, nearMsg: '' };

// ------------------------------------------------------------------ pages
const pg = $('#pg');
const PAGES = {
  devices: { icon: 'devices', title: 'Devices', sub: () => { const n = S.st?.phones.filter((p) => p.online).length || (S.st?.linked ? 1 : 0); return n ? `${n} device${n === 1 ? '' : 's'} connected` : 'No device connected right now'; }, load: loadDevices, render: renderDevices },
  clipboard: { icon: 'clipboard', title: 'Clipboard', sub: () => S.st?.prefs.clipHistory ? (S.clip.length ? `${S.clip.length} saved, on this PC and your phone` : 'Nothing copied yet') : 'History is off', load: loadClip, render: renderClip, actions: clipActions, fill: true },
  files: { icon: 'files', title: 'Files', sub: () => S.files.length ? `${S.files.length} waiting in your Tray` : 'Your Tray is empty', load: loadFiles, render: renderFiles, actions: filesActions },
  phone: { icon: 'phone', title: 'Phone', sub: () => 'Mirror its screen, or open its apps on this PC', load: loadPhone, render: renderPhone },
  reminders: { icon: 'reminders', title: 'Reminders', sub: () => S.todos.length ? `${S.todos.length} to do` : 'Nothing to do', load: loadTodos, render: renderTodos },
  automations: { icon: 'auto', title: 'Automations', sub: () => { const n = (S.auto?.list || []).filter((a) => a.on).length; return n ? `${n} running` : 'When something happens, do something'; }, load: loadAuto, render: renderAuto },
  checkup: { icon: 'checkup', title: 'Check-up', sub: () => { const c = S.health?.checks; if (!c) return 'Testing every link…'; const n = c.filter((x) => x.state === 'bad' || x.state === 'warn').length; return n ? `${n} thing${n > 1 ? 's' : ''} to look at` : 'Everything works'; }, load: loadHealth, render: renderHealth, actions: () => '<button class="btn sm" data-act="hrun">Run again</button>' },
  settings: { icon: 'settings', title: 'Settings', sub: () => 'The island, your phone link, the assistant and this app', load: loadSettings, render: renderSettings, last: true },
};
// sidebar
$('#nav').innerHTML = Object.entries(PAGES).map(([k, p]) => `${p.last ? '<i class="nv-sp"></i>' : ''}<button class="nv" data-page="${k}">${ic(p.icon)}<span>${p.title}</span>${k === 'settings' ? '' : `<em id="n-${k}"></em>`}</button>`).join('');

let page = 'devices';
const last = {};

function go(name, fromHash) {
  if (!PAGES[name]) name = 'devices';
  page = name;
  if (!fromHash) history.replaceState(null, '', '#' + name);
  $$('.nv').forEach((b) => b.classList.toggle('on', b.dataset.page === name));
  $('#pageTitle').textContent = PAGES[name].title;
  last[name] = null;
  pg.className = 'pg' + (PAGES[name].fill ? ' fill' : '');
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
  const typing = document.activeElement?.closest?.('.keep');
  if (typing && !force) return;                                         // never rebuild the field someone is typing in
  const html = p.render();
  const sig = html + '|' + (S.st ? Math.floor(Date.now() / MIN) : 0);
  if (!force && last[page] === sig) return;
  last[page] = sig;
  const sc = $('#pages').scrollTop, keep = $('.list')?.scrollTop;
  pg.innerHTML = html;
  $('#pages').scrollTop = sc; if (keep != null && $('.list')) $('.list').scrollTop = keep;
}

function badges() {
  const st = S.st; if (!st) return;
  const set = (k, n, alert) => { const e = $('#n-' + k); if (!e) return; e.textContent = n || ''; e.classList.toggle('has', !!n); e.classList.toggle('alert', !!alert); };
  set('devices', st.phones.filter((p) => p.online).length || (st.linked ? 1 : 0));
  set('clipboard', st.counts.clip);
  set('files', st.counts.files);
  set('phone', 0);
  set('reminders', st.counts.todos, st.ringing);
  const up = st.phones.some((p) => p.online) || st.linked;
  $('#linkState').classList.toggle('up', up);
  $('#linkState span').textContent = up ? (st.phones[0]?.online ? `${st.phones[0].name} · ${ROUTE[st.phones[0].route] || 'linked in the background'}` : 'Phone linked in the background') : 'No device connected';
}

// ------------------------------------------------------------------ Devices
// "Bring it close" is read again every time, as Bluetooth can be switched off or on at any moment. It redraws only on a
// change, and what Calibrate said is kept apart (view.nearMsg) so the next reading doesn't wipe it off the screen
function gotNear(n) { if (S.near?.status === 'no-bluetooth' && n.status !== 'no-bluetooth') view.nearMsg = ''; S.near = n; }
async function loadDevices() { api('hub/near').then((n) => { gotNear(n); paint(false); }).catch(() => {}); S.conn = await api('hub/connect'); if (!S.wol) { S.wol = {}; api('hub/wol').then((w) => { S.wol = w; paint(true); }).catch(() => { S.wol = null; }); } }

const ring = (lvl) => {
  const c = 2 * Math.PI * 19, off = c * (1 - Math.max(0, Math.min(100, lvl)) / 100);
  return `<div class="ring ${lvl <= 20 ? 'low' : lvl <= 40 ? 'mid' : ''}"><svg viewBox="0 0 44 44"><circle class="bg" cx="22" cy="22" r="19"/><circle class="fg" cx="22" cy="22" r="19" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/></svg><b>${lvl}</b></div>`;
};
const meter = (lvl, charging) => `<div class="meter">${ring(lvl)}<div class="m"><b>${charging ? 'Charging' : 'On battery'}</b><span>${lvl}% remaining</span></div></div>`;

function renderDevices() {
  const st = S.st, cn = S.conn; if (!st) return '<div class="skel"></div>';
  const pc = st.pc;
  // earbuds belong on the card of whatever they are connected to
  const buds = (via, dev) => (st.buds || []).filter((b) => b.via === via && (!dev || b.dev === dev)).slice(0, 3).map((b) => `<div class="bud">${emo('1f3a7')}<span>${esc(b.name)}</span><b>${b.level}%</b></div>`).join('');
  const pcCard = `<article class="card dev"><div class="dev-top"><div class="dev-ic">${emo('1f4bb')}</div><div class="dev-n">${view.rename === '@pc' ? `<input class="field keep" id="nick" value="${esc(pc.name)}" maxlength="30" aria-label="This PC's name" style="height:30px;width:100%">` : `<b>${esc(pc.name)}</b>`}<span>This PC · <button class="link" data-act="rename" data-dev="@pc">${view.rename === '@pc' ? 'Save' : 'Rename'}</button></span></div><span class="chip ok"><i></i>Online</span></div>
    <div class="dev-chips"><span class="chip">AbxDock ${esc(st.version)}</span>${st.game ? `<span class="chip warn"><i></i>Gaming: ${esc(st.game)}</span>` : ''}</div>
    ${pc.present ? meter(pc.level, pc.plugged) : '<div class="meter"><div class="m"><b>Plugged in</b><span>No battery</span></div></div>'}
    ${buds('pc')}
    <div class="dev-acts"><button class="btn sm" data-act="downloads">${ic('folder')}Received</button><button class="btn sm" data-act="captures">${ic('open')}Captures</button></div></article>`;

  const phoneCard = (name, sub, p, first) => {
    const dev = p?.dev || '', online = p ? p.online : true;
    const behind = !online && st.linked && st.phones.length === 1;          // linked in the background, app not on screen
    const bat = p ? p.battery || (st.phones.length === 1 ? st.battery : null) : st.battery;
    const nm = view.rename && view.rename === dev
      ? `<input class="field keep" id="nick" value="${esc(name)}" maxlength="30" aria-label="Device name" style="height:30px;width:100%">`
      : `<b>${esc(name)}</b>`;
    return `<article class="card dev"><div class="dev-top"><div class="dev-ic">${emo(p?.tablet ? '1f4f1' : '1f4f1')}</div><div class="dev-n">${nm}<span>${esc(sub)}${dev ? ` · <button class="link" data-act="rename" data-dev="${esc(dev)}">${view.rename === dev ? 'Save' : 'Rename'}</button>` : ''}</span></div>${online ? '<span class="chip ok"><i></i>Online</span>' : behind ? '<span class="chip ok" title="Linked in the background"><i></i>Linked</span>' : '<span class="chip">Away</span>'}</div>
    <div class="dev-chips">${p ? `<button class="chip pick ${p.main ? 'ok' : ''}" data-act="main" data-dev="${esc(p.main ? '' : dev)}" title="${p.main ? 'Click to let the PC choose again' : 'The PC will follow this device'}">${p.main ? '<i></i>Main' : 'Use as main'}</button>` : ''}${p?.active ? '<span class="chip">PC is using this</span>' : ''}${p?.route ? `<span class="chip">${ROUTE[p.route] || 'Linked'}</span>` : ''}${p?.outdated ? '<span class="chip warn"><i></i>Update available</span>' : ''}</div>
    ${bat ? meter(bat.level, bat.charging) : `<p class="dev-idle">Waiting for its battery level.</p>`}
    ${buds('phone', dev)}
    <div class="dev-acts"><button class="btn sm" data-act="mirror-air" data-dev="${esc(dev)}">${ic('cast')}Mirror</button><button class="btn sm" data-act="find" data-dev="${esc(dev)}">${ic('find')}Find</button><button class="btn sm" data-act="callme" data-dev="${esc(dev)}">${ic('call')}Call</button></div></article>`;
  };
  let phones = st.phones.map((p, i) => phoneCard(p.name, p.tablet ? 'Tablet' : 'Phone', p, i === 0)).join('');
  if (!phones && st.linked) phones = phoneCard('Your phone', 'Linked in the background', null, true);
  if (!phones) phones = `<article class="card dev"><div class="empty" style="padding:24px 8px">${emo('1f4f1')}<b>No phone connected</b><span>Open AbxDock on your phone, or add it with the PIN on the right.</span></div></article>`;

  const hl = (cls, t, d, btn = '') => `<div class="hl"><span class="dotc ${cls}">${ic(cls === 'ok' ? 'check' : cls === 'warn' ? 'plus' : 'x')}</span><div class="tx"><b>${t}</b><span>${d}</span></div>${btn}</div>`;
  const wl = S.wol && S.wol.mac ? (S.wol.armed ? hl('ok', 'Your phone can wake this PC', 'Wake-on-LAN is allowed here. In the phone’s Setup, press “Wake my PC”. It also has to be on in the BIOS, and the PC on Ethernet or sleeping on Wi-Fi.') : hl('warn', 'Wake-on-LAN is off', 'Allow it to wake this PC from your phone when it’s asleep or off.', '<button class="btn sm" data-act="wol-arm">Allow</button>')) : '';
  const rows = cn ? [
    cn.firewall ? hl('ok', 'Reachable on this network', 'Phones on your Wi-Fi and Tailscale can connect.') : hl('warn', 'Windows may be blocking phones', 'Allow AbxDock through the firewall so phones on other networks can reach it.', '<button class="btn sm" data-act="firewall">Fix</button>'),
    cn.tailnet.length ? hl('ok', 'Tailscale is on', `Your phone can reach this PC from any network at ${esc(cn.tailnet[0])}.`) : hl('warn', 'Tailscale isn’t on this PC', 'Install it on both devices to connect from anywhere, not only the same Wi-Fi.'),
    st.phones.some((p) => p.outdated) ? hl('warn', 'The phone app is out of date', 'On the phone: Setup, then Update.') : hl('ok', 'Everything is up to date', `AbxDock ${esc(st.version)} on this PC${st.phones[0]?.ver ? ` and ${esc(st.phones[0].ver)} on the phone` : ''}.`),
    wl,
    st.linked ? hl('ok', 'The phone’s background link is running', 'Alarms, files and the clipboard reach the phone even with the app closed.') : hl('warn', 'The phone’s background link isn’t reaching this PC', 'On the phone: Setup, Phone &amp; PC, Works in the background.'),
  ].join('') : '';

  const pr = view.pair;
  const pairCard = `<div class="sec"><h2>Connect without a cable</h2><div class="card pairc">${cn?.hotspot ? `<p><b>This PC is on your phone’s hotspot.</b> Android keeps Wireless debugging off there. Plug in with USB once, and the link stays wireless until the phone restarts.</p><button class="btn sm" data-act="pair-open">Use the Wi-Fi steps anyway</button>${pr.open ? '' : ''}` : ''}${(!cn?.hotspot || pr.open) ? (pr.open ? `
    <ol class="steps"><li>On the phone: Settings → Developer options → <b>Wireless debugging</b> → on.</li><li>Tap <b>Pair device with pairing code</b>. It shows an address and a 6-digit code.</li><li>Type them here.</li></ol>
    <div class="pair-f keep"><input class="field keep" id="pAddr" placeholder="Pairing address, like 192.168.1.5:37123" value="${esc(pr.addr)}" autocomplete="off" spellcheck="false"><input class="field keep" id="pCode" placeholder="6-digit code" value="${esc(pr.code)}" maxlength="6" inputmode="numeric" autocomplete="off"><input class="field keep" id="pConn" placeholder="Connect address, only if asked" value="${esc(pr.connect)}" autocomplete="off" spellcheck="false"></div>
    <div class="dev-acts"><button class="btn primary sm" data-act="pair-go">Pair and set up</button><button class="btn ghost sm" data-act="pair-close">Cancel</button></div>${pr.msg ? `<p class="pmsg">${esc(pr.msg)}</p>` : ''}`
    : `<p>No USB cable needed. Android’s Wireless debugging pairs this PC with your phone once; AbxDock then sets the phone up for the background.</p><button class="btn sm" data-act="pair-open">Set up wirelessly</button>`) : ''}</div></div>`;
  const nr = S.near;
  const nearCard = nr ? `<div class="sec"><h2>Bring it close</h2><div class="card pairc"><p>Touch the top of your phone to the top of the screen, beside the camera, with AbxDock open on it, to send things across. It reacts only up close, once each time you bring it. Turn it on in the phone under Setup, Phone &amp; PC; calibrate with the phone touching that spot.${nr.calibrated ? ` Calibrated: close is ${nr.threshold} dBm, kept through restarts.` : ''}${nr.status === 'no-bluetooth' ? ' <b>Bluetooth is off on this PC, so the phone can’t hear it.</b>' : ''}</p>
    ${view.nearMsg ? `<p class="pmsg">${esc(view.nearMsg)}</p>` : ''}<div class="dev-acts">${nr.status === 'no-bluetooth' ? '<button class="btn sm" data-act="near-bt">Turn on Bluetooth</button>' : `<button class="btn sm" data-act="near-cal">${nr.calibrated ? 'Calibrate again' : 'Calibrate'}</button>`}<button class="btn ghost sm" data-act="near-try">See the effect</button></div></div></div>` : '';
  // one card for adding: scan or copy, then the PIN. The phone gets the build that can send notifications and calls
  const tail = view.addFor === 'phone' ? '/app/full' : '/app';
  const short = (a) => esc(a.replace('http://', ''));
  const link = (label, url) => `<div class="lk"><div class="lk-t"><span>${label}</span><b title="${esc(url)}">${short(url)}</b></div><button class="ib" data-copy="${esc(url)}" title="Copy" aria-label="Copy the ${label.toLowerCase()} address">${ic('copy')}</button></div>`;
  const rail = cn ? `<aside class="rail"><div class="card add"><h2>Add a device</h2>
    ${cn.addrs.length ? `<div class="seg" role="group" aria-label="What you are adding"><button data-act="add-for" data-v="phone" class="${view.addFor === 'phone' ? 'on' : ''}">Phone</button><button data-act="add-for" data-v="tablet" class="${view.addFor === 'tablet' ? 'on' : ''}">Tablet</button></div>
    <div class="qr">${qrSvg(cn.addrs[0] + tail)}</div>
    <p>Scan it with the ${view.addFor}’s camera to install, then enter this PIN.</p>` : '<p>No network found. Connect this PC to Wi-Fi, then come back.</p>'}
    <div class="pin" aria-label="Pairing PIN">${cn.pin.split('').map((d) => `<span>${esc(d)}</span>`).join('')}</div>
    ${cn.addrs.length ? `<div class="links">${cn.addrs.map((a) => link('Install the app', a + tail) + link('Open in a browser', a)).join('')}</div>
    <p class="small">The browser address works in any tab, such as on a Spacedesk screen.</p>` : ''}
    <button class="link newpin" data-act="newpin">Make a new PIN</button></div></aside>` : '';

  const which = st.phones.length > 1 || st.phones.some((p) => p.main) ? '<p class="dev-note">The notch, Tray, phone apps, battery and mirroring follow your main device. While it is away they use the other one. With none chosen, a phone comes before a tablet.</p>' : '';
  return `<div class="cols"><div><div class="sec"><h2>Your devices</h2><div class="devs">${pcCard}${phones}</div>${which}</div>
    <div class="sec"><h2>Connection health</h2><div class="card health">${rows}</div></div><div class="duo">${nearCard}${pairCard}</div></div>${rail}</div>`;
}

// ------------------------------------------------------------------ Clipboard (list + detail)
async function loadClip() { S.clip = await api('hub/clip'); }
function clipActions() {
  if (!S.st?.prefs.clipHistory) return '';
  const armed = view.clearArmed > Date.now();
  return `<button class="btn ${armed ? 'armed' : 'ghost'} ${S.clip.some((c) => !c.pinned) ? '' : 'off'}" data-act="clipclear">${armed ? 'Click again to clear' : 'Clear history'}</button>`;
}
function renderClip() {
  if (!S.st) return '<div class="skel"></div>';
  if (!S.st.prefs.clipHistory) return `<div class="empty">${emo('1f4cb')}<b>Clipboard history is off</b><span>Turn it on and AbxHub keeps the last things you copy, in memory only, so you can find them again.</span><button class="btn primary" data-act="cliphist-on">Turn on</button></div>`;
  const q = view.clipQ.trim().toLowerCase(), f = view.clipF;
  const list = S.clip.filter((c) => (f === 'all' || (f === 'pinned' ? c.pinned : c.from === f)) && (!q || (c.kind !== 'image' && c.text.toLowerCase().includes(q))));
  if (!list.some((c) => c.id === view.clipSel)) view.clipSel = list[0]?.id || '';
  const cur = list.find((c) => c.id === view.clipSel);
  const rows = list.map((c) => `<article class="clip ${c.id === view.clipSel ? 'sel' : ''}" data-id="${esc(c.id)}" tabindex="0"><div class="ci">${emo(c.from === 'phone' ? '1f4f1' : '1f4bb')}</div><div class="cb">${c.kind === 'image' ? `<img class="cthumb" src="/api/clipimg/${esc(c.id)}?t=${TOKEN}" alt="">` : `<div class="ct">${esc(c.text.slice(0, 300))}</div>`}<div class="cm">${ago(c.at)} · ${c.kind === 'image' ? 'Picture' : c.text.length + ' characters'}</div></div>${c.pinned ? ic('pin', 'pinmark') : ''}</article>`).join('');
  const detail = cur ? `<section class="card detail"><div class="dh"><div class="dm"><b>${cur.from === 'phone' ? 'From your phone' : 'This PC'}</b>${ago(cur.at)} · ${cur.kind === 'image' ? esc(cur.text) : cur.text.length + ' characters'}</div><button class="ib" data-act="clip-pin" title="${cur.pinned ? 'Unpin' : 'Pin'}" aria-label="Pin">${ic('pin')}</button><button class="ib red" data-act="clip-del" title="Delete" aria-label="Delete">${ic('trash')}</button></div>
      ${cur.kind === 'image' ? `<div class="db pic"><img src="/api/clipimg/${esc(cur.id)}?t=${TOKEN}" alt=""></div>` : `<div class="db">${esc(cur.text)}</div>`}
      <div class="df"><button class="btn primary" data-act="clip-copy">${ic('copy')}Copy</button><button class="btn" data-act="clip-send">${ic('send')}Send to phone</button></div></section>`
    : `<section class="card detail"><div class="empty" style="margin:auto">${emo('1f4cb')}<b>${S.clip.length ? 'No matches' : 'Nothing copied yet'}</b><span>${S.clip.length ? 'Try a different search or filter.' : 'Copy something on this PC or your phone and it appears here.'}</span></div></section>`;
  return `<div class="bar keep"><label class="search keep">${ic('search')}<input id="clipQ" class="keep" placeholder="Search your clipboard" value="${esc(view.clipQ)}" autocomplete="off" spellcheck="false"></label>
    <div class="seg" id="clipF">${['all', 'pc', 'phone', 'pinned'].map((k) => `<button data-f="${k}" class="${f === k ? 'on' : ''}">${{ all: 'All', pc: 'This PC', phone: 'Phone', pinned: 'Pinned' }[k]}</button>`).join('')}</div></div>
    <div class="split"><div class="list">${rows || '<div class="empty" style="padding:40px 10px"><span>Nothing here</span></div>'}</div>${detail}</div>`;
}

// ------------------------------------------------------------------ Files
async function loadFiles() { S.files = await api('hub/files'); }
function filesActions() {
  return `<button class="btn" data-act="folder">${ic('folder')}Open folder</button><button class="btn ${S.files.length ? '' : 'off'}" data-act="sendall">${ic('send')}Send all</button><button class="btn ghost ${S.files.length ? '' : 'off'}" data-act="filesclear">Clear</button>`;
}
function renderFiles() {
  const th = (f) => ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'pdf', 'mp4', 'mov', 'mkv', 'docx', 'xlsx', 'pptx', 'txt', 'svg'].includes(f.ext)
    ? `<img src="/api/hub/thumb?id=${encodeURIComponent(f.id)}&t=${TOKEN}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ext',textContent:'${esc(f.ext)}'}))">`
    : `<span class="ext">${esc(f.ext || 'file')}</span>`;
  const cards = S.files.map((f) => `<article class="file" data-id="${esc(f.id)}"><div class="file-th">${th(f)}</div><div class="file-i"><b title="${esc(f.name)}">${esc(f.name)}</b><span>${bytes(f.size)} · ${ago(f.added)}</span></div>
      <div class="file-a"><button class="ib" data-a="send" title="Send to phone" aria-label="Send to phone">${ic('send')}</button><button class="ib" data-a="open" title="Open" aria-label="Open">${ic('open')}</button><button class="ib" data-a="reveal" title="Show in folder" aria-label="Show in folder">${ic('folder')}</button><button class="ib red" data-a="remove" title="Remove from the list" aria-label="Remove">${ic('x')}</button></div></article>`).join('');
  return `<div class="drop" id="drop" tabindex="0" role="button" aria-label="Add files">${ic('upload')}<span>Drop files here, or click to choose</span></div><input type="file" id="pick" multiple hidden>
    ${cards ? `<div class="files">${cards}</div>` : `<div class="empty">${emo('1f4c1')}<b>Your Tray is empty</b><span>Files you drop on the island, send from your phone, or add here wait in this list until you send, open or remove them.</span></div>`}`;
}

// ------------------------------------------------------------------ Phone
async function loadPhone() { S.phone = await api('hub/phone'); }
function renderPhone() {
  const p = S.phone, st = S.st; if (!p || !st) return '<div class="skel"></div>';
  const a = p.adb || {};
  const live = st.cast?.live;
  const air = `<article class="card tile"><h3>${emo('1f4f2')}Mirror wirelessly</h3><p>${live ? 'Your phone is showing on this PC right now.' : 'Show the phone’s screen on this PC over Wi-Fi, no cable. The phone asks you to allow it each time.'}</p><div class="acts">${live
    ? `<button class="btn primary" data-act="cast-open">${ic('open')}Open window</button><button class="btn" data-act="cast-stop">Stop</button>`
    : `<button class="btn primary ${st.phones.length || st.linked ? '' : 'off'}" data-act="mirror-air">${ic('cast')}Mirror my phone</button>`}</div></article>`;
  const state = !p.scrcpy ? ['bad', 'scrcpy isn’t installed'] : a.unauthorized ? ['warn', 'Allow this PC on the phone'] : a.usb ? ['ok', 'Connected by USB'] : a.wifi ? ['ok', 'Connected over Wi-Fi'] : a.ip ? ['warn', 'Not reachable right now'] : ['warn', 'Not set up'];
  const ctl = `<article class="card tile"><h3>${emo('1f5a5')}Control from the PC</h3><p>Mouse and keyboard on the phone, in its own window. Needs USB debugging; plug in once and it works over Wi-Fi after.</p><div><span class="chip ${state[0]}"><i></i>${esc(state[1])}</span></div><div class="acts"><button class="btn ${p.scrcpy ? '' : 'off'}" data-act="mirror">Start with control</button></div></article>`;
  const q = view.phoneQ.trim().toLowerCase();
  const list = p.apps.filter((x) => !q || x.l.toLowerCase().includes(q));
  const apps = list.map((x) => `<button class="app-t" data-p="${esc(x.p)}" title="${esc(x.l)}">${x.i ? `<img src="${x.i}" alt="">` : '<i></i>'}<span>${esc(x.l)}</span></button>`).join('');
  return `<div class="two">${air}${ctl}</div>
    <div class="sec"><div class="sec-h"><h2>Phone apps${p.apps.length ? `<span class="sec-count">${p.apps.length}</span>` : ''}</h2><label class="search keep" style="width:240px">${ic('search')}<input id="phoneQ" class="keep" placeholder="Search apps" value="${esc(view.phoneQ)}" autocomplete="off" spellcheck="false"></label></div>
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
    return `<div class="sec"><div class="sec-h"><h2>${name}<span class="sec-count">${rows.length}</span></h2></div><div class="rows">${rows.map((t) => `<div class="todo ${t.ringing ? 'ring' : ''}" data-id="${esc(t.id)}"><button class="tc" data-a="done" aria-label="Done">${ic('check')}</button><span class="tt">${esc(t.text)}</span>${t.repeat ? `<span class="chip">${t.repeat === 'daily' ? 'Every day' : 'Weekdays'}</span>` : ''}<span class="td ${t.due && t.due < now && !t.ringing ? 'over' : ''}">${esc(dueLabel(t))}</span>${t.due ? `<button class="ib" data-a="snooze" title="Snooze 10 minutes" aria-label="Snooze 10 minutes">${ic('snooze')}</button>` : ''}<button class="ib red" data-a="delete" title="Delete" aria-label="Delete">${ic('trash')}</button></div>`).join('')}</div></div>`;
  }).join('');
  const body = secs || `<div class="empty">${emo('2705')}<b>All clear</b><span>Add a reminder with a time. AbxDock gives a few quiet heads-ups as it gets close, then rings on your PC and phone.</span></div>`;
  return `<div class="wrap"><form class="compose keep" id="compose" autocomplete="off"><input type="text" class="keep" id="todoText" placeholder="Remind me to…" maxlength="200" aria-label="Reminder"><input type="time" class="keep" id="todoTime" aria-label="Time"><button class="btn primary" type="submit">Add</button></form>
    <div class="seg days" id="cdays">${['Today', 'Tomorrow', 'Daily', 'Weekdays'].map((d) => `<button type="button" data-d="${d}" class="${view.day === d ? 'on' : ''}">${d}</button>`).join('')}</div>${body}</div>`;
}

// ------------------------------------------------------------------ Check-up
async function loadHealth() {
  if (view.hlBusy || S.health) return;
  view.hlBusy = true;
  try { S.health = await api('hub/health'); } catch { S.health = { checks: [] }; }
  view.hlBusy = false; paint(true);
}
function vitalsHtml(V) {
  if (!V?.tiles?.length) return '';
  return `<div class="sec first" id="vitals"><h2>Phone vitals${V.name ? ' · ' + esc(V.name) : ''}<small>updated ${V.age < 90 ? 'just now' : Math.round(V.age / 60) + ' min ago'}</small></h2><div class="vgrid">${V.tiles.map((t) => `<div class="vt ${esc(t.state)}"><span class="vl">${esc(t.label)}</span><b>${esc(t.value)}</b><span class="vs">${esc(t.sub)}</span></div>`).join('')}</div></div>`;
}
// while the Check-up page is open the vitals refresh by themselves (a light request, not the whole check-up)
setInterval(async () => {
  if (document.hidden || page !== 'checkup' || !S.health) return;
  try { S.health.vitals = await api('hub/vitals'); const el = document.getElementById('vitals'); if (el) el.outerHTML = vitalsHtml(S.health.vitals); } catch { }
}, 12000);
function renderHealth() {
  const H = S.health; if (!H) return '<div class="empty"><b>Checking…</b><span>Testing the assistant, the network and your phone. This takes a few seconds.</span></div>';
  const groups = [...new Set(H.checks.map((c) => c.group))];
  const dot = (s) => { const k = s === 'ok' || s === 'bad' || s === 'warn' ? s : 'info'; return `<span class="dotc ${k}">${ic({ ok: 'check', bad: 'x', warn: 'plus', info: 'info' }[k])}</span>`; };
  const vit = vitalsHtml(H.vitals);
  return `<div class="wrap">${vit}${groups.map((g) => `<div class="sec"><h2>${esc(g)}</h2><div class="card health">${H.checks.filter((c) => c.group === g).map((c) => `<div class="hl">${dot(c.state)}<div class="tx"><b>${esc(c.title)}</b><span>${esc(c.detail)}</span></div>${c.fix ? `<button class="btn sm" data-act="hfix" data-id="${esc(c.fix)}">Fix</button>` : ''}</div>`).join('')}</div></div>`).join('')}</div>`;
}

// ------------------------------------------------------------------ Automations
async function loadAuto() { S.auto = await api('hub/automations'); }
const POWER = [{ id: 'balanced', label: 'Balanced' }, { id: 'power_saver', label: 'Power saver' }, { id: 'high_performance', label: 'High performance' }];
const DAYS = [{ id: 'daily', label: 'Every day' }, { id: 'weekdays', label: 'Weekdays' }];
function dd(key, list, cur, ph = 'Choose…') {
  const item = list.find((o) => o.id === cur), open = view.dd === key;
  return `<div class="dd keep ${open ? 'open' : ''}"><button type="button" class="field dd-b keep" data-dd="${key}" aria-haspopup="listbox" aria-expanded="${open}"><span class="${item ? '' : 'ph'}">${esc(item ? (item.label ?? item.name) : ph)}</span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg></button>
    ${open ? `<div class="dd-m" role="listbox">${list.map((o) => `<button type="button" role="option" class="dd-i ${o.id === cur ? 'sel' : ''}" data-ddk="${key}" data-ddv="${esc(o.id)}">${esc(o.label ?? o.name)}${o.id === cur ? ic('check') : ''}</button>`).join('')}</div>` : ''}</div>`;
}
const opt = (list, cur) => list.map((o) => `<option value="${esc(o.id)}" ${o.id === cur ? 'selected' : ''}>${esc(o.label ?? o.name)}</option>`).join('');
function valueField(kind, role, v, A) {
  const key = role === 'when' ? 'whenValue' : 'actValue';
  const t = (role === 'when' ? A.triggers : A.actions).find((x) => x.id === kind)?.value;
  if (t === 'percent') return `<input class="field keep" data-av="${key}" type="number" min="0" max="100" placeholder="%" value="${esc(v)}" style="width:86px">`;
  if (t === 'time') return `<input class="field keep" data-av="${key}" type="time" value="${esc(v)}" style="width:120px">${dd('days', DAYS, view.auto.days)}`;
  if (t === 'text') return `<input class="field keep grow" data-av="${key}" type="text" placeholder="${kind === 'call' ? 'What should it say?' : 'Message'}" value="${esc(v)}" maxlength="160">`;
  if (t === 'power') return dd(key, POWER, v || 'balanced');
  if (t === 'routine') return A.routines.length ? dd(key, A.routines, v, 'Choose a routine') : '<span class="hint">No routines yet</span>';
  if (t === 'app') return dd(key, A.apps, v, 'Choose an app');
  return '';
}
function renderAuto() {
  const A = S.auto; if (!A) return '<div class="skel"></div>';
  const v = view.auto;
  const tl = (id) => A.triggers.find((x) => x.id === id)?.label || id, al = (id) => A.actions.find((x) => x.id === id)?.label || id;
  const detail = (a) => {
    let w = tl(a.when).toLowerCase(); if (a.when === 'time') w = `it’s ${a.whenValue}${a.days === 'weekdays' ? ' on weekdays' : ''}`; else if (/low$/.test(a.when)) w += ` ${a.whenValue}%`;
    let d = al(a.act).toLowerCase(); const x = a.actValue;
    if (a.act === 'routine') d += ` “${A.routines.find((r) => r.id === x)?.name || '?'}”`; else if (a.act === 'app') d += ` ${A.apps.find((r) => r.id === x)?.name || ''}`; else if (a.act === 'volume') d += ` ${x}`; else if (a.act === 'power') d += ` ${x.replace('_', ' ')}`; else if (x) d += ` “${x}”`;
    return `When ${w}, ${d}`;
  };
  const rows = A.list.map((a) => `<div class="row static arule" data-id="${esc(a.id)}"><div class="rt"><b>${esc(a.name)}</b><small>${esc(detail(a))}${a.last ? ` · last ${ago(a.last)}` : ''}</small></div><button class="btn ghost sm" data-act="auto-test" data-id="${esc(a.id)}">Try</button><button class="ib red" data-act="auto-del" data-id="${esc(a.id)}" title="Delete" aria-label="Delete">${ic('trash')}</button><button class="sw" role="switch" aria-checked="${a.on}" aria-label="On"></button></div>`).join('');
  const empty = `<div class="empty">${emo('26a1')}<b>Nothing automated yet</b><span>Pick what should trigger it and what to do, like “when my phone starts charging, switch to dark mode”.</span></div>`;
  return `<div class="wrap"><div class="card group vis"><h2>New automation</h2>
    <div class="pad-row keep"><div class="arow"><span class="al">When</span>${dd('when', A.triggers, v.when)}${valueField(v.when, 'when', v.whenValue, A)}</div>
    <div class="arow"><span class="al">Then</span>${dd('act', A.actions, v.act)}${valueField(v.act, 'act', v.actValue, A)}</div>
    ${(A.templates || []).length ? `<div class="tpls"><span class="al">Start from</span>${A.templates.map((t, i) => `<button type="button" class="chip tpl" data-act="tpl" data-i="${i}">${esc(t.name)}</button>`).join('')}</div>` : ''}
    <div class="line"><input class="field keep" data-av="name" placeholder="Name it (optional)" value="${esc(v.name)}" maxlength="40"><button class="btn primary" data-act="auto-add">Add</button></div></div></div>
    ${A.list.length ? `<div class="card group" style="margin-top:18px"><h2>Your automations</h2>${rows}</div>` : empty}</div>`;
}

// ------------------------------------------------------------------ Settings
async function loadSettings() { [S.ai, S.cals] = await Promise.all([api('hub/ai'), api('hub/calendars').then((r) => r.list)]); }
const sw = (k, title, desc) => `<div class="row" data-k="${k}"><div class="rt"><b>${title}</b>${desc ? `<small>${desc}</small>` : ''}</div><button class="sw" role="switch" aria-checked="${!!S.st.prefs[k]}" aria-label="${title}"></button></div>`;
function renderSettings() {
  const st = S.st, ai = S.ai; if (!st || !ai) return '<div class="skel"></div>';
  const P = st.prefs;
  const aiBody = !ai.ready || ai.setup
    ? `<div class="row static"><div class="rt"><b>${ai.setup ? esc(ai.step || 'Working') + (ai.pct ? ' · ' + ai.pct + '%' : '') : 'Not set up yet'}</b><small>${ai.error ? esc(ai.error) : ai.setup ? 'This can take a few minutes. You can keep using AbxDock.' : 'One click installs it and downloads a small model. Free, private, no account and no key.'}</small></div>${ai.setup ? '' : '<button class="btn primary sm" data-act="ai-setup">Set up</button>'}</div>`
    : `<div class="row static"><div class="rt"><b>Ready</b><small>${ai.running ? 'Running now' : 'Stopped, starts when you ask'}</small></div>${ai.running ? '<button class="btn sm" data-act="ai-stop">Stop now</button>' : ''}</div>
       <div class="row" data-ai="stop"><div class="rt"><b>Stop it when idle</b><small>Frees memory for games and heavy apps</small></div><button class="sw" role="switch" aria-checked="${ai.stop}" aria-label="Stop when idle"></button></div>
       ${ai.stop ? `<div class="row static"><div class="rt"><b>Idle for</b></div><div class="seg" id="aiIdle">${[2, 5, 10, 30].map((m) => `<button data-m="${m}" class="${ai.idle === m ? 'on' : ''}">${m} min</button>`).join('')}</div></div>` : ''}`;
  const cals = S.cals.map((c) => `<div class="cal"><span>${esc(c.host)}</span><button class="btn ghost sm" data-act="cal-del" data-i="${c.i}">Remove</button></div>`).join('');
  return `<div class="grid2"><div class="stack">
    <section class="card group"><h2>Dynamic Island</h2>
      ${sw('island', 'Show the island', 'The small bar at the top of your screen')}${sw('music', 'Music', 'Now playing, lyrics and controls')}${sw('calendar', 'Calendar', 'Events in the open island')}${sw('notify', 'Notifications', 'Windows banners in the island')}${sw('todo', 'Reminders', 'Heads-ups and the alarm')}
      ${sw('mirror', 'Camera mirror', 'A quick look at yourself')}${sw('stats', 'CPU and memory', 'Live numbers in the open island')}${sw('hud', 'Volume pop-up', 'Replaces the Windows one')}${sw('fullscreen', 'Hide in fullscreen', 'Games and video stay clear')}</section>
    <section class="card group"><h2>Calendars</h2>${cals}<div class="pad-row keep"><div class="line"><input class="field keep" id="calUrl" placeholder="Paste a Google or Outlook iCal link" autocomplete="off" spellcheck="false"><button class="btn" data-act="cal-add">Add</button></div><small>Google Calendar: settings, your calendar, “Secret address in iCal format”. Outlook: publish calendar, ICS link.</small></div></section>
  </div><div class="stack">
    <section class="card group"><h2>Phone link</h2>${sw('clipboard', 'Clipboard sync', 'Copy on one device, paste on the other')}${sw('clipHistory', 'Clipboard history', 'Keeps the last things you copied')}${S.st.prefs.clipHistory ? sw('clipKeep', 'Keep it after a restart', 'Text only, stored encrypted for your Windows account. Pictures are never saved') : ''}${sw('callOnAlarm', 'Call me for a missed reminder', 'If a reminder rings and nobody answers for a minute, the assistant calls your phone')}${sw('lockAway', 'Lock when I leave', 'Locks the PC about two minutes after your phone goes out of reach')}</section>
    <section class="card group"><h2>Assistant</h2>${aiBody}</section>
    <section class="card group"><h2>This app</h2>${sw('autostart', 'Start with Windows', 'AbxDock opens quietly in the tray at sign-in')}
      <div class="row" data-act="downloads"><div class="rt"><b>Received files</b><small>Downloads\\AbxDock</small></div><button class="btn sm">Open</button></div>
      <div class="row" data-act="captures"><div class="rt"><b>Captures</b><small>Screenshots, recordings and lyric cards</small></div><button class="btn sm">Open</button></div></section>
  </div></div><div class="about"><span><b>AbxDock</b> ${esc(st.version)}</span><span><b>This PC</b> ${esc(st.host)}</span></div>`;
}

// ------------------------------------------------------------------ doing things
const bridge = (m) => { try { window.chrome?.webview?.postMessage(m); } catch {} };

document.addEventListener('click', async (e) => {
  const t = e.target;
  const nav = t.closest('.nv'); if (nav) return go(nav.dataset.page);
  const copy = t.closest('[data-copy]'); if (copy) { try { await navigator.clipboard.writeText(copy.dataset.copy); toast('Copied'); } catch { toast('Couldn’t copy'); } return; }

  const act = t.closest('[data-act]');
  if (act) return action(act.dataset.act, act);

  const clip = t.closest('.clip'); if (clip) { view.clipSel = clip.dataset.id; return paint(true); }
  const cf = t.closest('#clipF button'); if (cf) { view.clipF = cf.dataset.f; return paint(true); }

  const fl = t.closest('.file'), fb = t.closest('.file .ib')?.dataset.a;
  if (fl && fb) {
    try { const r = await api('hub/files', { a: fb, id: fl.dataset.id }); if (r?.msg) toast(r.msg); if (fb === 'remove') { fl.style.opacity = '0'; await loadFiles(); paint(true); } } catch { toast('Couldn’t do that'); }
    return;
  }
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
  const ddi = t.closest('.dd-i');
  if (ddi) {
    const k = ddi.dataset.ddk, v = ddi.dataset.ddv; view.dd = ''; view.auto[k] = v;
    if (k === 'when') view.auto.whenValue = ''; if (k === 'act') view.auto.actValue = '';
    return paint(true);
  }
  const ddb = t.closest('.dd-b');
  if (ddb) { view.dd = view.dd === ddb.dataset.dd ? '' : ddb.dataset.dd; return paint(true); }
  if (view.dd && !t.closest('.dd')) { view.dd = ''; paint(true); }
  const ar = t.closest('.arule .sw'); if (ar) { const id = ar.closest('.arule').dataset.id; S.auto = await api('hub/automations', { a: 'toggle', id, on: ar.getAttribute('aria-checked') !== 'true' }); return paint(true); }
  const ai = t.closest('#aiIdle button'); if (ai) { S.ai = await api('hub/ai', { idle: +ai.dataset.m }); return paint(true); }
  const aiRow = t.closest('.row[data-ai]'); if (aiRow) { S.ai = await api('hub/ai', { stop: !S.ai.stop }); return paint(true); }
  const row = t.closest('.row[data-k]'); if (row) return setPref(row.dataset.k, row.querySelector('.sw').getAttribute('aria-checked') !== 'true');
});

async function setPref(k, v) {
  if (k !== 'size') { const el = $(`.row[data-k="${k}"] .sw`); if (el) el.setAttribute('aria-checked', String(v)); }
  else $$('#size button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  try { S.st.prefs = await api('hub/prefs', { k, v }); paint(true); }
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
    else if (a === 'clip-copy') { await api('hub/clip', { a: 'copy', id: view.clipSel }); toast('Copied to the clipboard'); }
    else if (a === 'clip-send') { await api('hub/clip', { a: 'send', id: view.clipSel }); toast('Sent to your phone'); }
    else if (a === 'clip-pin') { S.clip = await api('hub/clip', { a: 'pin', id: view.clipSel }); paint(true); }
    else if (a === 'clip-del') { S.clip = await api('hub/clip', { a: 'delete', id: view.clipSel }); view.clipSel = ''; paint(true); }
    else if (a === 'folder' || a === 'downloads') bridge('downloads');
    else if (a === 'captures') bridge('captures');
    else if (a === 'sendall') { const r = await api('hub/files', { a: 'sendall' }); toast(r.msg); }
    else if (a === 'filesclear') { await api('hub/files', { a: 'clear' }); await loadFiles(); paint(true); toast('Tray cleared'); }
    else if (a === 'mirror') { toast('Opening your phone…', 6000); const r = await api('hub/phone', { a: 'mirror' }); toast(r.msg || 'Opened'); }
    else if (a === 'mirror-air') { await api('hub/cast', { a: 'start', dev: el.dataset.dev || '' }); toast('Tap the notification on that device to allow it', 5000); }
    else if (a === 'hrun') { S.health = null; view.hlBusy = false; paint(true); loadHealth(); }
    else if (a === 'hfix') { toast('Working on it…', 8000); const r = await api('hub/healthfix', { id: el.dataset.id }); toast(r.msg || 'Done', 5000); S.health = null; view.hlBusy = false; paint(true); setTimeout(loadHealth, el.dataset.id === 'ai-setup' || el.dataset.id === 'ai-small' ? 500 : 0); }
    else if (a === 'tpl') { const t = S.auto.templates[+el.dataset.i]; view.auto = { when: t.when, whenValue: t.whenValue, days: t.days, act: t.act, actValue: t.actValue, name: t.name }; paint(true); }
    else if (a === 'find') { await api('hub/find', { a: 'ring', dev: el.dataset.dev }); toast('Ringing your phone. Open AbxDock or tap Stop on it to silence', 4000); }
    else if (a === 'callme') { await api('hub/callme', { dev: el.dataset.dev }); toast('Calling your phone…'); }
    else if (a === 'near-cal') { view.nearMsg = 'Hold the top edge of the phone against the top of the screen, beside the camera, for eight seconds…'; paint(true); const r = await api('hub/near', { a: 'calibrate' }).catch((e) => { view.nearMsg = ''; paint(true); throw e; }); gotNear(r); view.nearMsg = r.msg; paint(true); }
    else if (a === 'near-try') { await api('hub/near', { a: 'try' }); }
    else if (a === 'near-bt') { const r = await api('hub/near', { a: 'bt-on' }); gotNear(r); view.nearMsg = r.msg; paint(true); }
    else if (a === 'add-for') { view.addFor = el.dataset.v; paint(true); }
    else if (a === 'main') { await api('hub/main', { dev: el.dataset.dev }); toast(el.dataset.dev ? 'The PC now follows this device' : 'The PC chooses by itself again'); await refresh(true); }
    else if (a === 'rename') {
      const dev = el.dataset.dev;
      if (view.rename === dev) { const v = $('#nick')?.value.trim() ?? ''; await api('hub/nick', { dev, name: v }); view.rename = ''; await refresh(true); }
      else { view.rename = dev; paint(true); $('#nick')?.focus(); $('#nick')?.select(); }
    }
    else if (a === 'wol-arm') { toast('Allow the Windows prompt if it appears…', 6000); const r = await api('hub/wol', {}); S.wol = { ...S.wol, armed: r.armed }; toast(r.msg, 5000); paint(true); }
    else if (a === 'pair-open') { view.pair.open = true; paint(true); }
    else if (a === 'pair-close') { view.pair.open = false; view.pair.msg = ''; paint(true); }
    else if (a === 'pair-go') {
      const p = view.pair; p.addr = $('#pAddr').value.trim(); p.code = $('#pCode').value.trim(); p.connect = $('#pConn').value.trim();
      p.msg = 'Working on it…'; paint(true);
      const r = await api('hub/adbpair', { pair: p.addr, code: p.code, connect: p.connect }); p.msg = r.msg; if (/connected over Wi-Fi/.test(r.msg)) { p.open = false; toast(r.msg, 5000); } paint(true);
    }
    else if (a === 'auto-add') {
      const v = view.auto; if (!v.actValue && /^(notify|call|volume|routine|app)$/.test(v.act) && !(v.act === 'volume' && v.actValue === '0')) return toast('Fill in what it should do');
      if (/^(time|phone-low|pc-low)$/.test(v.when) && !v.whenValue) return toast('Fill in the time or level');
      S.auto = await api('hub/automations', { a: 'save', name: v.name, when: v.when, whenValue: v.whenValue, days: v.days, act: v.act, actValue: v.actValue });
      view.auto = { when: 'phone-in', whenValue: '', days: 'daily', act: 'notify', actValue: '', name: '' }; toast('Automation is on'); paint(true);
    }
    else if (a === 'auto-test') { const r = await api('hub/automations', { a: 'test', id: el.dataset.id }); toast(r?.msg || 'Done'); }
    else if (a === 'auto-del') { S.auto = await api('hub/automations', { a: 'delete', id: el.dataset.id }); paint(true); }
    else if (a === 'cast-open') await api('hub/cast', { a: 'open' });
    else if (a === 'cast-stop') { await api('hub/cast', { a: 'stop' }); toast('Stopping…'); }
    else if (a === 'ai-stop') { S.ai = await api('hub/ai', { stopNow: true }); toast('Ollama stopped'); paint(true); }
    else if (a === 'ai-setup') { S.ai = await api('hub/ai', { setup: true }); paint(true); const w = setInterval(async () => { S.ai = await api('hub/ai'); paint(true); if (!S.ai.setup) { clearInterval(w); toast(S.ai.error || 'Assistant is ready'); } }, 1500); }
    else if (a === 'cal-add') { const v = $('#calUrl').value.trim(); if (!v) return toast('Paste the calendar link first'); try { const r = await api('hub/calendars', { a: 'add', url: v }); S.cals = r.list; toast(r.msg); $('#calUrl').value = ''; paint(true); } catch (e) { toast(e.data?.msg || 'Couldn’t add it'); } }
    else if (a === 'cal-del') { const r = await api('hub/calendars', { a: 'remove', i: +el.dataset.i }); S.cals = r.list; toast(r.msg); paint(true); }
  } catch { toast('Couldn’t do that. Is AbxDock still running?'); }
}

// typing: search boxes
document.addEventListener('change', (e) => {
  const k = e.target.dataset?.av; if (!k) return;
  view.auto[k] = e.target.value;
  if (k === 'when' || k === 'act') { view.auto[k === 'when' ? 'whenValue' : 'actValue'] = ''; last[page] = null; paint(true); }
});
document.addEventListener('input', (e) => {
  const k = e.target.dataset?.av; if (k && !/^(when|act)$/.test(k)) view.auto[k] = e.target.value;
  if (e.target.id === 'nick' || /^p(Addr|Code|Conn)$/.test(e.target.id || '')) return;
  if (e.target.id === 'clipQ') { view.clipQ = e.target.value; refilter('#clipQ'); }
  if (e.target.id === 'phoneQ') { view.phoneQ = e.target.value; refilter('#phoneQ'); }
});
function refilter(sel) {
  const el = $(sel), pos = el?.selectionStart;
  last[page] = null; pg.classList.add('noanim');
  const sc = $('#pages').scrollTop;
  pg.innerHTML = PAGES[page].render();
  $('#pages').scrollTop = sc;
  const n = $(sel); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch {} }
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
  await loadTodos(); paint(true); $('#todoText')?.focus();
  toast(due ? 'Added. It will warn you as the time gets close' : 'Added');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && view.dd) { view.dd = ''; paint(true); }
  if (e.key === 'Enter' && e.target.id === 'calUrl') { e.preventDefault(); action('cal-add'); }
  if (e.key === 'Enter' && e.target.id === 'nick') { e.preventDefault(); action('rename', { dataset: { dev: view.rename } }); }
});

// ---- files in by drag and drop, or the picker
const stop = (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); };
window.addEventListener('dragover', stop); window.addEventListener('drop', stop);
document.addEventListener('dragover', () => { if (page === 'files') $('#drop')?.classList.add('over'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#drop')?.classList.remove('over'); });
document.addEventListener('drop', (e) => { $('#drop')?.classList.remove('over'); if (page === 'files' && e.dataTransfer?.files?.length) upload([...e.dataTransfer.files]); });
document.addEventListener('click', (e) => { if (e.target.closest('#drop')) $('#pick')?.click(); });
document.addEventListener('change', (e) => { if (e.target.id === 'pick') { upload([...e.target.files]); e.target.value = ''; } });
async function upload(files) {
  let ok = 0;
  for (const f of files) {
    toast(`Adding ${f.name}…`, 20000);
    try { const r = await fetch('/api/hub/upload?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'x-token': TOKEN, 'content-type': 'application/octet-stream' }, body: f }); if (r.ok) ok++; } catch {}
  }
  toast(ok === files.length ? (ok === 1 ? 'Added to your Tray' : `Added ${ok} files to your Tray`) : `Added ${ok} of ${files.length}`);
  await loadFiles(); paint(true);
}

// ---- keyboard: / to search, Ctrl+1..6 to switch, arrows in the clipboard list
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (e.key === '/' && !typing) { const i = $('#clipQ') || $('#phoneQ'); if (i) { e.preventDefault(); i.focus(); } }
  if (e.key === 'Escape' && typing) { const i = document.activeElement; if (i.id === 'clipQ' || i.id === 'phoneQ') { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } i.blur(); }
  if ((e.ctrlKey || e.metaKey) && /^[1-8]$/.test(e.key)) { e.preventDefault(); go(Object.keys(PAGES)[+e.key - 1]); }
  if (page === 'clipboard' && !typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    const ids = $$('.clip').map((c) => c.dataset.id), i = ids.indexOf(view.clipSel);
    const n = ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (n) { e.preventDefault(); view.clipSel = n; paint(true); $(`.clip[data-id="${n}"]`)?.scrollIntoView({ block: 'nearest' }); }
  }
});
window.chrome?.webview?.addEventListener('message', (e) => { const m = String(e.data || ''); if (m.startsWith('go:')) go(m.slice(3)); });

// ------------------------------------------------------------------ run
setInterval(() => { if (!document.hidden) refresh(false); }, 2200);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(false); });
go((location.hash || '#devices').slice(1), true);
