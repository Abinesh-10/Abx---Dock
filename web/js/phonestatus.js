// What this phone tells the PC about itself while the dock is open: its battery (the PC's notch shows it), and, inside the
// app, which app version is running (so the PC knows whether the phone has the newest). The app's background service does
// the same without the dock open; this is what keeps it working before that service is updated.
import { api, native } from './core.js';

const phone = native || /Android|iPhone|iPad/.test(navigator.userAgent);
if (phone) {
  if (native?.about) api('diag', { tag: 'app', about: native.about() }).catch(() => {});
  // (the app's own background service reports it from Android directly; the page does so only in a browser or before that update)
  if (!native?.background) navigator.getBattery?.().then((b) => {
    const send = () => api('phone/status', { bat: Math.round(b.level * 100), charging: b.charging }).catch(() => {});
    send();
    b.addEventListener('levelchange', send); b.addEventListener('chargingchange', send);
    setInterval(send, 120000);
  }).catch(() => {});
}
