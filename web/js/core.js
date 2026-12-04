// Shared state, API client, WebSocket link, small helpers.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const bus = new EventTarget();
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
export const on = (type, fn) => bus.addEventListener(type, (e) => fn(e.detail));

const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

// Inside the AbxDock Android app: native token storage (one pairing for every route), real haptics, PC switching.
export const native = window.AbxNative || null;
// A browser tab can stay open for days. When the PC says its screens have changed, load the new ones.
// (The app keeps its own copy and updates it itself.)
let webv = '';
on('hello', (m) => {
  if (native || !m.webv) return;
  if (webv && webv !== m.webv) location.reload();
  webv = m.webv;
});

// Where small things are kept. Inside the app it's the app's own storage: the page's address differs between Wi-Fi,
// USB and Tailscale, and browser storage belongs to one address, so settings would vanish on a route change.
// (Values the browser kept before are carried over the first time they're read.)
export const store = {
  get(k) {
    return safe(() => {
      if (!native?.getItem) return localStorage.getItem(k);
      const v = native.getItem(k);
      if (v != null) return v;
      const old = safe(() => localStorage.getItem(k), null);
      if (old != null) native.setItem(k, old);
      return old;
    }, null);
  },
  set(k, v) { safe(() => (native?.setItem ? native.setItem(k, String(v)) : localStorage.setItem(k, v))); },
  del(k) { safe(() => (native?.removeItem ? native.removeItem(k) : localStorage.removeItem(k))); },
};

const PREF_KEY = 'abx.prefs';
export const prefs = {
  mode: 'graphite', accent: 'signal', labels: true, dpi: 1600, accel: true, natural: true, haptics: true,
  sbIdle: 2, sbFace: 'digital', lyrics: true, minLyr: true, bass: false, lyColor: 'auto', lyCaps: true, lyMotion: 'sweep', lyLayout: 'player', lySweepAll: true, bassColor: 'signal', bassStyle: 'silk', quake: 2, quakeBuzz: false, game: 'auto', clockFont: 'classic',
  ...safe(() => JSON.parse(store.get(PREF_KEY) || '{}'), {}),
};
for (const k of ['theme', 'padSpeed', 'dimMin', 'restMin', 'h24']) delete prefs[k];   // retired settings (12-hour clock is fixed)
delete prefs.lyGuess;
// earlier picks: the night look is gone; the old lyric-tint names become colours
{ const old = { cream: '#f1f0eb', warm: '#ffd2b5', cool: '#bcdcff' }[prefs.lyTint]; if (old) prefs.lyColor = old; delete prefs.lyTint; delete prefs.sbNight; }
export const savePrefs = () => store.set(PREF_KEY, JSON.stringify(prefs));
if (!['silk', 'pulse', 'embers', 'quake'].includes(prefs.bassStyle)) { prefs.bassStyle = 'silk'; savePrefs(); }   // the older styles are gone
delete prefs.silk;
if (!prefs.v2) { prefs.clockFont = 'classic'; prefs.v2 = true; savePrefs(); }   // one-time move to the new default clock

export const S = {
  token: native ? native.getToken() : safe(() => localStorage.getItem('abx.token') || '', ''),
  apps: [], layout: [], perPage: 6, caps: {},
};
export const setToken = (t) => {
  S.token = t;
  if (native) native.setToken(t || '');
  else safe(() => (t ? localStorage.setItem('abx.token', t) : localStorage.removeItem('abx.token')));
};
export const byId = (id) => S.apps.find((a) => a.id === id);
export const iconUrl = (id) => `/api/icon/${id}?v=4&t=${S.token}`;

export async function api(path, body, method) {
  const r = await fetch('/api/' + path, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', 'x-token': S.token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 401) { emit('unauth'); throw new Error('unauthorized'); }
  return r;
}

let toastTimer;
export function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
export const buzz = (ms = 10) => {
  if (!prefs.haptics) return;
  if (native) native.vibrate(ms);
  else if (navigator.vibrate) navigator.vibrate(ms);
};

// ---- live link ----
let ws, retry = 0, timer, opened = false;
export function connect() {
  clearTimeout(timer);
  if (!S.token) return;
  opened = false;
  // Exactly one live link: an older socket would deliver everything twice (a file sent to the phone saved twice).
  if (ws) { ws.onclose = ws.onmessage = null; try { ws.close(); } catch {} }
  const me = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?t=${S.token}`);
  me.onopen = () => { opened = true; retry = 0; emit('link', true); };
  me.onclose = () => {
    if (ws !== me) return;
    emit('link', false);
    if (!opened) api('caps').catch(() => {});            // surfaces a 401 if the token was revoked
    timer = setTimeout(connect, Math.min(4000, 400 * ++retry));
  };
  me.onmessage = (e) => { if (ws !== me) return; try { const m = JSON.parse(e.data); emit(m.t, m); } catch {} };
}
export function disconnect() { clearTimeout(timer); if (ws) { ws.onclose = null; ws.close(); } }
export const send = (o) => (ws && ws.readyState === 1 ? (ws.send(JSON.stringify(o)), true) : false);

export const key = (k) => { if (!send({ t: 'key', k })) api('key', { key: k }).catch(() => {}); };
export const vk = (k, s = 2) => send({ t: 'vk', k, s });
export const combo = (k) => send({ t: 'combo', k });

// segmented meter: fills `n` of `count` bars, accent when hot
export function meter(el, pct, count = 12) {
  if (el.children.length !== count) el.innerHTML = '<i></i>'.repeat(count);
  const lit = Math.round((pct / 100) * count);
  [...el.children].forEach((b, i) => b.classList.toggle('on', i < lit));
  el.classList.toggle('hot', pct >= 85);
}

export function mountMarks() {
  const tpl = document.getElementById('tpl-mark');
  document.querySelectorAll('[data-mark]').forEach((el) => { if (!el.firstChild) el.appendChild(tpl.content.cloneNode(true)); });
}

// press-and-hold repeat for buttons
export function repeatable(el, fn) {
  let t1, t2;
  const stop = () => { clearTimeout(t1); clearInterval(t2); };
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); fn(); buzz(6); t1 = setTimeout(() => { t2 = setInterval(fn, 90); }, 380); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => el.addEventListener(ev, stop));
}
