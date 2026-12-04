import { $, $$, S, prefs, savePrefs, setToken, api, connect, disconnect, key, repeatable, on, toast, meter, mountMarks, buzz, store, native } from './core.js';
import { render, saveLayout } from './dock.js';
import './library.js';
import './pad.js';
import { getNow } from './nowplaying.js';
import './keys.js';
import { resizeSign } from './sign.js';
import './tools.js';
import './files.js';
import { startWins, stopWins } from './wins.js';
import { startScreen, stopScreen } from './screen.js';
import { startAi } from './ai.js';
import { startLocal, stopLocal } from './local.js';
import { loadRoutines } from './routines.js';
import { enterStandby, bumpIdle, setFace, setClockFont } from './standby.js';
import { GRADS, BASS_STYLES, gradOf, pickColour, placeOf } from './palette.js';
import { emitGame, previewGame, fpsState, fpsAllow } from './game.js';
import './clip.js';
import './cardui.js';
import './alarm.js';
import './reminders.js';
import './send.js';
import './near.js';
import './phonestatus.js';
import './buds.js';

mountMarks();
const ACCENTS = { signal: '#ff5b1f', amber: '#f4b400', mint: '#2fd49a', cobalt: '#4470ff', bone: '#e6e1d3' };

function applyLook() {
  const h = document.documentElement;
  h.dataset.mode = prefs.mode;
  h.dataset.accent = prefs.accent;
  $('meta[name="theme-color"]').content = getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#0d0d0c';
}
applyLook();

// ---------- pairing ----------
const slots = $$('#code span');
let pin = '', pairing = false;
function drawPin() {
  slots.forEach((s, i) => {
    if (pin[i]) s.firstChild.textContent = pin[i];            // a deleted digit keeps its text while it sinks away
    s.classList.toggle('fill', !!pin[i]);
  });
}
async function pair() {
  pairing = true;
  $('#pairErr').textContent = '';
  const r = await fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) }).catch(() => null);
  const fail = (msg) => {
    $('#pairErr').textContent = msg;
    $('#code').classList.add('bad');
    setTimeout(() => { $('#code').classList.remove('bad'); pin = ''; drawPin(); pairing = false; }, 460);
  };
  if (!r) return fail('Can’t reach the PC. Is AbxDock running on it?');
  if (r.status === 429) return fail('Too many tries. Wait a minute.');
  if (!r.ok) { buzz(40); return fail('That code doesn’t match.'); }
  const { token } = await r.json();
  $('#code').classList.add('ok');
  buzz(16);
  setTimeout(() => { pairing = false; setToken(token); boot(); }, 560);
}
function typePin(k) {
  if (pairing) return;
  if (k === 'back') pin = pin.slice(0, -1); else if (pin.length < 6) pin += k;
  $('#pairErr').textContent = '';
  drawPin();
  if (pin.length === 6) pair();
}
$('#numpad').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { buzz(8); typePin(b.dataset.n); } });
addEventListener('keydown', (e) => {
  if ($('#pair').hidden) return;
  if (/^[0-9]$/.test(e.key)) typePin(e.key); else if (e.key === 'Backspace') typePin('back');
});

function showPair() {
  window.abxSplash?.off();
  disconnect(); setToken('');
  $('#app').hidden = true; $('#offline').hidden = true; $('#pair').hidden = false;
  pin = ''; pairing = false; $('#code').classList.remove('ok', 'bad'); drawPin();
  fetch('/api/hello').then((r) => r.json()).then((j) => { if (j.host) $('#pairHost').textContent = `Open AbxDock on ${j.host}. It shows six digits.`; }).catch(() => {});
}
on('unauth', showPair);

// The dock was rearranged on another device: show the same here (not while a finger is moving a tile).
on('layout', async () => {
  if (document.querySelector('.ghost') || !$('#drawer').hidden) return;
  const lay = await api('layout').then((r) => r.json()).catch(() => null);
  if (!lay || (JSON.stringify(lay.layout) === JSON.stringify(S.layout) && lay.per_page === S.perPage)) return;
  S.layout = lay.layout; S.perPage = lay.per_page || 8;
  render();
});

// ---------- can't reach the PC ----------
// Inside the app the UI opens even when the PC doesn't answer. Then it says so, and keeps looking on every route
// (Wi-Fi, USB, Tailscale) by itself; the app reopens it on whichever route answers.
let offT = 0, booting = false;
function showOffline() {
  window.abxSplash?.off();
  const first = $('#offline').hidden;
  $('#app').hidden = true; $('#pair').hidden = true; $('#offline').hidden = false;
  // No PC: the phone still has its own Standby, with its own music. Entered once only: if every retry brought it back,
  // it would cover this screen and "Enter address" could never be pressed.
  if (native) { startLocal(); if (first) enterStandby(); }
  clearTimeout(offT);
  offT = setTimeout(() => { native?.reroute?.(); boot(); }, 5000);
}
window.onRoute = (ok) => { if (ok && !$('#offline').hidden) boot(); };
$('#offRetry').onclick = () => { buzz(8); clearTimeout(offT); native?.reroute?.(); boot(); };
$('#offFind').onclick = () => { buzz(8); native?.findPc?.(); };
if (native?.findPc) {
  $('#addrRow').hidden = false;
  $('#pcAddr').onclick = () => { buzz(8); native.findPc(); };
}

// ---------- boot ----------
const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
async function boot() {
  if (!S.token) return showPair();
  if (booting) return;
  booting = true;
  window.abxSplash?.say('Connecting to your PC…');
  try {
    const [apps, lay, caps] = await within(Promise.all([api('apps').then((r) => r.json()), api('layout').then((r) => r.json()), api('caps').then((r) => r.json())]), 5000);
    S.apps = apps; S.caps = caps; S.layout = lay.layout; S.perPage = lay.per_page || 8;
  } catch (e) {
    if (native && e?.message !== 'unauthorized') showOffline();
    else if (e?.message !== 'unauthorized') window.abxSplash?.fail('Can’t reach the PC. Is AbxDock running on it?');
    return;
  } finally { booting = false; }
  clearTimeout(offT); $('#offline').hidden = true;
  $('#pair').hidden = true; $('#app').hidden = false;
  window.abxSplash?.off();
  stopLocal();
  $('#hostName').textContent = S.caps.host || '—';
  render();
  loadRoutines();
  connect();
  bumpIdle();
}

// ---------- status bar ----------
const tick = () => {
  const d = new Date();
  const t = d.toLocaleTimeString('en-US', { hour: prefs.h24 ? '2-digit' : 'numeric', minute: '2-digit', hour12: !prefs.h24 }).split(' ');
  $('#clock').innerHTML = t[0] + (t[1] ? `<small>${t[1]}</small>` : '');
  $('#date').textContent = d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' }).replace(',', '');
};
tick(); setInterval(tick, 5000);

$$('[data-key]').forEach((b) => {
  const k = b.dataset.key;
  if (b.classList.contains('rep')) repeatable(b, () => key(k));
  else b.addEventListener('pointerdown', (e) => { e.preventDefault(); key(k); });
});

// PC screen brightness: one request at a time, so holding the button never queues up a backlog.
let brightBusy = false;
$$('[data-bright]').forEach((b) => repeatable(b, async () => {
  if (brightBusy) return;
  brightBusy = true;
  try {
    const r = await api('bright', { d: b.dataset.bright });
    if (r.ok) toast(`Brightness ${(await r.json()).level}%`, 1200);
    else toast('This screen has no brightness control');
  } catch {} finally { brightBusy = false; }
}));
// The link dropped (the phone changed networks, the PC moved): after a moment the app looks for another route, and keeps
// looking while it stays down. A route that answers reopens the dock there.
let rerouteT = 0;
on('link', (up) => {
  const led = $('#link .led');
  led.classList.toggle('ok', up); led.classList.toggle('off', !up);
  const via = native?.route?.() === 'tailscale' ? ' · Tailscale' : '';
  $('#linkTxt').textContent = up ? (S.caps.host || 'Linked') + via : 'Reconnecting';
  clearTimeout(rerouteT);
  if (!up && native?.reroute) rerouteT = setTimeout(function again() { native.reroute(); rerouteT = setTimeout(again, 8000); }, 2500);
});
on('stats', (m) => {
  meter($('#mCpu .segs'), m.cpu); $('#mCpu .v').textContent = m.cpu + '%';
  meter($('#mRam .segs'), m.mem); $('#mRam .v').textContent = m.mem + '%';
});

$('#fsBtn').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else { await document.documentElement.requestFullscreen(); screen.orientation?.lock?.('landscape').catch(() => {}); }
  } catch { toast('Fullscreen isn’t available in this browser'); }
};
document.addEventListener('fullscreenchange', () => {
  $('#fsBtn i').className = 'ph ' + (document.fullscreenElement ? 'ph-corners-in' : 'ph-corners-out');
});

// ---------- navigation ----------
let current = 'dock', before = 'dock';
function show(name) {
  if (name !== current) { before = current; current = name; }
  $$('.view').forEach((v) => {
    const me = v.id === 'v-' + name;
    if (me && v.hidden) { v.classList.remove('enter'); void v.offsetWidth; v.classList.add('enter'); }
    v.hidden = !me;
  });
  const tab = name === 'ai' ? 'tools' : name;                        // the assistant is part of Tools
  $$('#rail [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === tab));
  document.dispatchEvent(new CustomEvent('abx-view', { detail: name }));
  if (name === 'dock') { render(); loadRoutines(); }
  if (name === 'wins') startWins(); else stopWins();
  if (name === 'screen') startScreen(); else stopScreen();
  if (name === 'ai') startAi();
  if (name === 'sign') requestAnimationFrame(resizeSign);
}
$('#rail').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) show(b.dataset.view); });
document.addEventListener('abx-open', (e) => show(e.detail));
$('#aiBack').onclick = () => show('tools');

// ---------- setup ----------
const sheet = $('#settings');
const mark = (seg, val) => $$('button', seg).forEach((b) => b.classList.toggle('on', b.dataset.v === String(val)));
const SWITCHES = ['natural', 'haptics', 'labels', 'lyrics', 'lyCaps', 'minLyr', 'lySweepAll'];
function sync() {
  mark($('#segMode'), prefs.mode); mark($('#segPer'), S.perPage); mark($('#segSb'), prefs.sbIdle); mark($('#segFace'), prefs.sbFace); mark($('#segClock'), prefs.clockFont);
  mark($('#segGame'), prefs.game); mark($('#segLyMotion'), prefs.lyMotion || 'sweep'); mark($('#segLyLayout'), prefs.lyLayout || 'player');
  $('#minLyr').closest('.row').hidden = prefs.lyLayout !== 'words';
  for (const k of SWITCHES) $('#' + k).classList.toggle('on', !!prefs[k]);
  for (const k of ['lockAway', 'clipSync']) $('#' + k).classList.toggle('on', !!S.pcPrefs?.[k === 'clipSync' ? 'clipboard' : k]);
  $$('#accents button').forEach((b) => b.classList.toggle('on', b.dataset.a === prefs.accent));
  $('#colSub').textContent = `Lyrics ${colourName(prefs.lyColor, 'Cover')} · Visuals ${BASS_STYLES.find((b) => b[0] === prefs.bassStyle)?.[1] || 'Silk'}`;
}
const colourName = (v, auto) => (v === 'auto' || v === 'signal' ? auto : v === '#ffffff' ? 'White' : gradOf(v)?.[0] || 'Custom');
Object.entries(ACCENTS).forEach(([a, c]) => {
  const b = document.createElement('button');
  b.dataset.a = a; b.style.background = c; b.setAttribute('aria-label', a);
  b.onclick = () => { prefs.accent = a; savePrefs(); applyLook(); sync(); };
  $('#accents').appendChild(b);
});
const seg = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { fn(b.dataset.v); sync(); } });
seg('#segMode', (v) => { prefs.mode = v; savePrefs(); applyLook(); });
seg('#segPer', (v) => { S.perPage = +v; render(); saveLayout(); });
seg('#segSb', (v) => { prefs.sbIdle = +v; savePrefs(); bumpIdle(); });
seg('#segFace', (v) => setFace(v));
seg('#segClock', (v) => setClockFont(v));
seg('#segGame', (v) => { prefs.game = v; savePrefs(); emitGame(); });
seg('#segLyMotion', (v) => { prefs.lyMotion = v; savePrefs(); });
seg('#segLyLayout', (v) => { prefs.lyLayout = v; savePrefs(); sync(); });
for (const k of SWITCHES) {
  $('#' + k).onclick = () => { prefs[k] = !prefs[k]; savePrefs(); sync(); if (k === 'labels') render(); };
}

// ---------- Setup sections: one open at a time, the last one remembered ----------
const groups = $$('#setRows .grp');
const openGroup = (name) => groups.forEach((g) => g.classList.toggle('open', g.dataset.g === name));
openGroup(store.get('abx.grp') ?? 'standby');
$('#setRows').addEventListener('click', (e) => {
  const h = e.target.closest('.gh');
  if (!h) return;
  const g = h.parentElement, was = g.classList.contains('open');
  openGroup(was ? '' : g.dataset.g); store.set('abx.grp', was ? '' : g.dataset.g); buzz(6);
  if (!was) setTimeout(() => g.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 120);
});

// ---------- settings that live on the PC (it is the PC that locks and syncs the clipboard) ----------
async function loadPcPrefs() { try { S.pcPrefs = await (await api('pcprefs')).json(); sync(); } catch {} }
const pcPref = (k, v) => { S.pcPrefs = { ...S.pcPrefs, [k]: v }; sync(); api('pcprefs', { [k]: v }).catch(() => {}); };
$('#lockAway').onclick = () => pcPref('lockAway', !S.pcPrefs?.lockAway);
$('#clipSync').onclick = () => pcPref('clipboard', !S.pcPrefs?.clipboard);
async function syncFps() {
  const st = await fpsState();
  if (!st) return;
  const ok = st.status === 'ok';
  $('#fpsBtn').textContent = ok ? 'On' : st.tool ? 'Allow' : 'No tool';
  $('#fpsBtn').classList.toggle('on', ok);
  $('#fpsSub').textContent = ok ? 'Reading the game’s frame rate'
    : !st.tool ? 'Needs PresentMon (NVIDIA FrameView or Intel PresentMon) on this PC'
    : st.status === 'needs-access' ? 'Allow once on the PC, then sign out and back in'
    : 'Reads frames from the game; Windows asks once';
}
$('#fpsBtn').onclick = async () => {
  $('#fpsBtn').textContent = '…'; toast('Approve the Windows prompt on the PC', 4000);
  const ok = await fpsAllow();
  toast(ok ? 'Allowed. Sign out of Windows and back in once to finish' : 'Windows didn’t allow it', 4500); syncFps();
};

// ---------- colours: the lyric text and the visuals ----------
const colors = $('#colors');
let colTab = 'lyric';
const keyOf = () => (colTab === 'lyric' ? 'lyColor' : 'bassColor');
const MODES = { lyric: [['cover', 'Cover'], ['white', 'White'], ['pick', 'Pick'], ['grad', 'Gradient']], bass: [['cover', 'Cover'], ['pick', 'Pick']] };
const modeOf = (v) => (v === 'auto' || v === 'signal' ? 'cover' : colTab === 'lyric' && v === '#ffffff' ? 'white' : gradOf(v) ? 'grad' : 'pick');
function setColour(v) { prefs[keyOf()] = v; savePrefs(); sync(); }

// the sample at the top, and the line under the switch: all that changes while a bar is being dragged
function preview() {
  const cur = prefs[keyOf()], mode = modeOf(cur), gr = gradOf(cur), prev = $('#colPrev');
  const plain = mode === 'pick' || mode === 'white' ? cur : null;
  prev.dataset.k = colTab;
  prev.classList.toggle('grad', !!gr);
  prev.classList.toggle('auto', mode === 'cover' && colTab === 'lyric');
  if (gr) gr[1].forEach((v, i) => prev.style.setProperty('--g' + (i + 1), v));
  prev.style.setProperty('--pc', plain || (gr ? gr[1][0] : colTab === 'bass' ? 'var(--accent)' : '#fff'));
  $('#colStyle').style.setProperty('--sc', plain || 'var(--accent)');
  $('#colName').textContent = { cover: 'Follows each song’s cover', white: 'Plain white', pick: 'Your colour', grad: gr ? `${gr[0]} gradient` : '' }[mode];
  $('#colTone').style.setProperty('--h', $('#colHue').value);
}
function drawColors() {
  const lyr = colTab === 'lyric', cur = prefs[keyOf()], mode = modeOf(cur);
  mark($('#colCat'), colTab);
  $('#bassSwRow').hidden = lyr;
  $('#bassSw').classList.toggle('on', !!prefs.bass);
  $('#colors').classList.toggle('bass-off', !lyr && !prefs.bass);
  $('#colStyle').hidden = lyr;
  $('#colStyle').innerHTML = BASS_STYLES.map(([id, label]) => `<button data-s="${id}" class="${prefs.bassStyle === id ? 'on' : ''}" aria-label="${label}">${styleIcon(id)}<span>${label}</span></button>`).join('');
  $('#quakeOpts').hidden = lyr || prefs.bassStyle !== 'quake';
  mark($('#quakeLevel'), prefs.quake || 2);
  $('#quakeBuzz').classList.toggle('on', !!prefs.quakeBuzz);
  $('#colMode').innerHTML = MODES[colTab].map(([id, label]) => `<button data-m="${id}" class="${mode === id ? 'on' : ''}">${label}</button>`).join('');
  $('#colPick').hidden = mode !== 'pick';
  $('#colGrad').hidden = mode !== 'grad';
  $('#colGrad').innerHTML = GRADS.map(([name, [a, b, c]]) => `<button data-c="g:${name}" class="grad${cur === 'g:' + name ? ' on' : ''}" aria-label="${name}" style="background:linear-gradient(120deg,${a},${b},${c})"></button>`).join('');
  if (mode === 'pick') {
    const at = placeOf(colTab, cur);
    $('#colHue').value = at.h; $('#colTone').value = Math.round(at.t * 100);
    fromCover();
  }
  $('#colPrev').innerHTML = lyr ? '<p><span class="lit">Let her go</span> <span class="dim">and you let it</span></p>' : styleIcon(prefs.bassStyle, true);
  preview();
}
// the colours of the song playing now, ready to tap
async function fromCover() {
  const box = $('#colFrom'), url = getNow().artUrl;
  box.hidden = true;
  if (!url || !window.LyricCard) return;
  const found = (await window.LyricCard.swatches(url)).map((c) => +c.match(/[\d.]+/)[0]).slice(0, 5);
  const t = $('#colTone').value / 100, own = colTab;
  box.innerHTML = `<span>From this song</span>${found.map((h) => `<button data-h="${h}" style="background:${pickColour(own, h, t)}" aria-label="Colour from the cover"></button>`).join('')}`;
  box.hidden = !found.length;
}
const fromBars = () => { setColour(pickColour(colTab, +$('#colHue').value, $('#colTone').value / 100)); preview(); };
$('#colHue').oninput = fromBars;
$('#colTone').oninput = fromBars;
// A tiny drawing of each style: where its light sits on the screen.
function styleIcon(id, big) {
  const w = big ? 220 : 64, h = big ? 110 : 40, sw = big ? 3.2 : 2.4, r = big ? 14 : 8, i = big ? 12 : 4;
  const wave = (y0, amp, op) => `<path d="M${i} ${y0} C${w * .2} ${y0 - amp} ${w * .3} ${y0 - amp} ${w * .5} ${y0} S${w * .8} ${y0 + amp} ${w - i} ${y0}" opacity="${op}"/>`;
  const dot = (x2, y2, r2, op = 1) => `<circle cx="${w * x2}" cy="${h * y2}" r="${sw * r2}" fill="currentColor" stroke="none" opacity="${op}"/>`;
  const body = {
    silk: wave(h * .7, h * .2, 1) + wave(h * .7, -h * .16, .55) + wave(h * .7, h * .08, .3),
    pulse: `<rect x="${w * .36}" y="${h * .28}" width="${w * .28}" height="${h * .44}" rx="${r * .6}" fill="currentColor" stroke="none"/><rect x="${w * .27}" y="${h * .16}" width="${w * .46}" height="${h * .68}" rx="${r * 1.6}" opacity=".55"/><rect x="${w * .17}" y="${i}" width="${w * .66}" height="${h - 2 * i}" rx="${r * 2.6}" opacity=".22"/>`,
    embers: dot(.18, .82, 1.3) + dot(.31, .58, .8, .7) + dot(.44, .86, 1.7) + dot(.52, .4, .7, .45) + dot(.63, .7, 1.1, .85) + dot(.72, .26, .6, .3) + dot(.82, .84, 1.4) + dot(.38, .2, .55, .3),
    quake: `<path d="M${i} ${h * .5}H${w * .27}L${w * .34} ${h * .26}L${w * .43} ${h * .82}L${w * .52} ${h * .12}L${w * .6} ${h * .72}L${w * .68} ${h * .5}H${w - i}"/><path d="M${w * .16} ${h * .18}Q${w * .08} ${h * .5} ${w * .16} ${h * .82}M${w * .84} ${h * .18}Q${w * .92} ${h * .5} ${w * .84} ${h * .82}" opacity=".45"/>`,
  }[id] || '';
  return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round">${body}</g></svg>`;
}
$('#quakeLevel').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { prefs.quake = +b.dataset.v; savePrefs(); drawColors(); buzz(10); } });
$('#quakeBuzz').onclick = () => { prefs.quakeBuzz = !prefs.quakeBuzz; savePrefs(); drawColors(); buzz(40); };
$('#bassSw').onclick = () => { prefs.bass = !prefs.bass; savePrefs(); sync(); drawColors(); buzz(8); };
$$('#colCat button').forEach((b) => { b.onclick = () => { colTab = b.dataset.v; drawColors(); buzz(6); }; });
colors.addEventListener('click', (e) => {
  const st = e.target.closest('button[data-s]'), md = e.target.closest('button[data-m]'), c = e.target.closest('button[data-c]'), from = e.target.closest('button[data-h]');
  if (e.target.closest('#quakeOpts')) return;                       // it handles its own buttons
  if (st) { prefs.bassStyle = st.dataset.s; savePrefs(); sync(); drawColors(); buzz(8); return; }
  else if (c) setColour(c.dataset.c);
  else if (from) { $('#colHue').value = from.dataset.h; setColour(pickColour(colTab, +from.dataset.h, $('#colTone').value / 100)); }
  else if (md) {
    const m = md.dataset.m;
    if (m === 'cover') setColour(colTab === 'lyric' ? 'auto' : 'signal');
    else if (m === 'white') setColour('#ffffff');
    else if (m === 'grad') setColour(gradOf(prefs[keyOf()]) ? prefs[keyOf()] : `g:${GRADS[0][0]}`);
    else if (modeOf(prefs[keyOf()]) !== 'pick') setColour(pickColour(colTab, 215, 0.45));
  } else return;
  drawColors(); buzz(8);
});
$('#colBtn').onclick = () => { drawColors(); colors.hidden = false; };
$('#colClose').onclick = () => { colors.hidden = true; };
colors.addEventListener('pointerdown', (e) => { if (e.target === colors) colors.hidden = true; });

// Volume and brightness live behind one button, so the header stays calm.
const ctlPop = $('#ctlPop');
$('#ctlBtn').onclick = (e) => { e.stopPropagation(); ctlPop.hidden = !ctlPop.hidden; };
document.addEventListener('pointerdown', (e) => { if (!ctlPop.hidden && !e.target.closest('#ctlPop, #ctlBtn')) ctlPop.hidden = true; });
// Inside the app: which route the dock is on, and which app and UI versions are running.
function syncAbout() {
  const a = (() => { try { return JSON.parse(native?.about?.() || 'null'); } catch { return null; } })();
  $('#aboutRow').hidden = !a;
  if (!a) return;
  const route = { usb: 'USB cable', wifi: 'Wi-Fi', tailscale: 'Tailscale' }[a.route] || '—';
  $('#aboutTxt').textContent = `${route} · app ${a.app} · ui ${String(a.ui).slice(0, 6)}`;
  // the PC carries the newest app: offer it when this phone has an older one
  fetch('/api/hello').then((r) => r.json()).then((h) => {
    const n = (v) => String(v || '0').split('.').map(Number);
    const [x, y] = [n(h.appv), n(a.app)];
    const newer = x.some((v, i) => v !== y[i] && (v > (y[i] || 0)) && x.slice(0, i).every((w, j) => w === y[j]));
    $('#updRow').hidden = !(native?.installFull && newer);
    $('#updSub').textContent = `${a.app} → ${h.appv}. Tap Update; Android may ask once`;
  }).catch(() => {});
}
$('#updBtn').onclick = () => { $('#updBtn').textContent = '…'; native?.installFull?.(); };
$('#setBtn').onclick = () => { sync(); syncNotif(); syncAbout(); loadPcPrefs(); syncFps(); sheet.hidden = false; };
const closeSheet = () => { sheet.hidden = true; };
$('#setClose').onclick = closeSheet;
sheet.addEventListener('pointerdown', (e) => { if (e.target === sheet) closeSheet(); });
// In the Android app this goes back to the PC finder; in a browser it unpairs and shows the PIN screen.
$('#forget').onclick = () => { closeSheet(); if (native) { setToken(''); native.forget(); } else showPair(); };
if (native) { $('#fsBtn').hidden = true; $('#forget').textContent = 'Switch PC'; }

// Phone notifications in the PC's Dynamic Island: Android asks the user to allow Notification access once.
// The app a phone downloads can't read notifications (Play Protect blocks web-installed apps that can), so the first
// time, "Set up" has the app install its full build from the PC as an update of itself.
const needsModule = () => native?.hasNotifModule && !native.hasNotifModule();
function syncNotif() {
  if (!native?.notifAllowed) return;
  const on = !needsModule() && native.notifAllowed();
  $('#notifRow').hidden = false;
  $('#notifBtn').textContent = needsModule() ? 'Set up' : on ? 'On' : 'Allow';
  $('#notifBtn').classList.toggle('on', on);
  $('#notifSub').textContent = needsModule() ? 'One-time: AbxDock adds this from your PC, then asks to update'
    : on ? 'Reply or dismiss them from the Dynamic Island' : 'Show this phone’s notifications in the PC’s Dynamic Island';
}
// Earbuds connected to the phone: Android asks once for "Nearby devices".
function syncBuds() {
  if (!native?.budsAllowed) return;
  const on = native.budsAllowed();
  $('#budsRow').hidden = false;
  $('#budsBtn').textContent = on ? 'On' : 'Allow';
  $('#budsBtn').classList.toggle('on', on);
  $('#budsSub').textContent = on ? 'Their charge shows on the PC and here, within a minute' : 'Show their charge on the PC and here';
}
$('#budsBtn').onclick = () => { if (!native.budsAllowed()) native.askBuds(); };
// Screenshots (and copied pictures) reach the PC's clipboard: Android asks once for access to photos.
function syncShots() {
  if (!native?.photosAllowed) return;
  const on = native.photosAllowed();
  $('#shotRow').hidden = false;
  $('#shotBtn').textContent = on ? 'On' : 'Allow';
  $('#shotBtn').classList.toggle('on', on);
}
$('#shotBtn').onclick = () => { if (!native.photosAllowed()) native.askPhotos(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncShots(); });
setInterval(() => { if (!$('#settings').hidden) syncShots(); }, 1500);
syncShots();
// Wake-on-LAN: the PC's address is learned while it's awake; then a tap sends the wake-up packet.
if (native?.wakePc) {
  const wakeShow = () => { $('#wakeRow').hidden = !native.wolKnown?.(); };
  wakeShow(); setInterval(() => { if (!$('#settings').hidden) wakeShow(); }, 3000);
  $('#wakeBtn').onclick = () => {
    buzz(14);
    const ok = native.wakePc();
    $('#wakeSub').textContent = ok ? 'Wake-up signal sent. Give it a few seconds. If nothing happens, allow Wake-on-LAN in AbxHub and the BIOS' : 'Couldn’t send it. Connect to the PC once while it is on';
    toast(ok ? 'Waking your PC…' : 'Couldn’t send the wake-up signal');
  };
}
// Mirror this phone's screen to the PC (Android asks to allow it each time).
if (native?.startCast) {
  $('#castRow').hidden = false;
  $('#castBtn').onclick = () => { native.startCast(); };
  const castState = () => { const on = native.casting?.(); $('#castBtn').textContent = on ? 'Stop' : 'Start'; $('#castBtn').classList.toggle('on', !!on); };
  setInterval(() => { if (!$('#settings').hidden) castState(); }, 1500); castState();
}
// Living in the background: Android needs the battery limit lifted and "display over other apps" (a copy from any app is
// noticed with a 1-pixel window); the PC grants the log permission by itself when the phone is plugged in.
function bgNext() {
  let s = {};
  try { s = JSON.parse(native.background()); } catch {}
  return s;
}
function syncBg() {
  if (!native?.background) return;
  const s = bgNext();
  $('#bgRow').hidden = false;
  const missing = !s.notif ? 'notif' : !s.battery ? 'battery' : !s.overlay ? 'overlay' : '';
  $('#bgBtn').textContent = missing ? 'Allow' : 'On';
  $('#bgBtn').classList.toggle('on', !missing);
  $('#bgSub').textContent = missing === 'notif' ? 'Step 1: allow notifications, so alarms can reach you'
    : missing === 'battery' ? 'Step 2: let AbxDock run without battery limits'
    : missing === 'overlay' ? 'Step 3: allow “display over other apps” (this is how a copy is noticed)'
    : s.logs ? 'On: alarms, battery, earbuds and a copy in any app reach the PC'
    : 'On. Plug the phone in once and the PC finishes the rest (copying in any app)';
  $('#bgBtn').dataset.next = missing;
}
$('#bgBtn').onclick = () => { const n = $('#bgBtn').dataset.next; if (n) native.allowBackground(n); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncBg(); });
setInterval(() => { if (!$('#settings').hidden) syncBg(); }, 1500);
syncBg();
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncBuds(); });
setInterval(() => { if (!$('#settings').hidden) syncBuds(); }, 1500);
syncBuds();
$('#notifBtn').onclick = () => (needsModule() ? native.installFull() : native?.openNotifAccess?.());
let resumeSetup = false;          // back from "Install unknown apps" with it allowed: carry on by itself
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !resumeSetup || !native?.canInstall) return;
  resumeSetup = false;
  if (native.canInstall() && needsModule()) native.installFull();
});
window.onInstall = (state) => {
  if (state === 'permission') resumeSetup = true;
  const say = {
    permission: 'Allow “Install unknown apps” for AbxDock, come back, then tap Set up again',
    downloading: 'Getting it from your PC…',
    confirm: 'Tap Update — AbxDock closes, then open it again',
    cancelled: 'Update cancelled', failed: 'Couldn’t update — is the PC still connected?',
  }[state];
  if (say) $('#notifSub').textContent = say;
  if (state === 'downloading') $('#notifBtn').textContent = '…';
  if (state === 'failed' || state === 'cancelled') $('#notifBtn').textContent = 'Set up';
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNotif(); });
syncNotif();
// The signature pad lives in Setup: it's needed now and then, not every day.
$('#signOpen').onclick = () => { closeSheet(); show('sign'); };
$('#signDone').onclick = () => show(before === 'sign' ? 'dock' : before);
$('#sbNow').onclick = () => { closeSheet(); enterStandby(); };
$('#timeBtn').addEventListener('click', enterStandby);

// The phone's Back button (the app asks first): leave full screen or close the top panel; false = nothing to close.
window.onBack = () => {
  if ($('#app').classList.contains('scr-full')) { $('#scrFull').click(); return true; }
  const open = $$('.overlay').filter((o) => !o.hidden).pop();
  if (!open) return false;
  open.id === 'drawer' ? $('#drawerClose').click() : (open.hidden = true);
  return true;
};
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = $$('.overlay').filter((o) => !o.hidden).pop();
  if (open) { e.preventDefault(); open.id === 'drawer' ? $('#drawerClose').click() : (open.hidden = true); }
});

boot();
