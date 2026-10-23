// The phone on its own: no PC needed. The app's media listener says what this phone is playing, lrclib supplies the
// lyrics, and Standby shows both with the battery. When the PC comes back the dock takes over again without a reload.
import { S, native, emit } from './core.js';

let timer = 0;
const poll = () => {
  try {
    const m = JSON.parse(native.nowPlaying());
    if (m.art) m.artData = 'data:image/jpeg;base64,' + m.art;
    m.art = m.active ? 'local' : '';
    emit('now', m);
  } catch {}
};
export function startLocal() {
  S.offline = true;
  if (timer || !native?.nowPlaying) return;
  poll(); timer = setInterval(poll, 1000);
}
export function stopLocal() {
  S.offline = false;
  if (!timer) return;
  clearInterval(timer); timer = 0;
  emit('now', { active: false });
}

// plain HTTPS from the app itself (no browser rules in the way); only lrclib is allowed
let seq = 0; const pending = new Map();
window.onHttp = (id, status, body) => { pending.get(id)?.({ status, body }); pending.delete(id); };
export function httpGet(url) {
  return new Promise((res) => {
    if (!native?.httpGet) return res({ status: 0, body: '' });
    const id = ++seq; pending.set(id, res);
    native.httpGet(id, url);
    setTimeout(() => { if (pending.delete(id)) res({ status: 0, body: '' }); }, 12000);
  });
}
