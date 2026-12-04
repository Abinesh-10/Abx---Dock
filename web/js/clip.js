// Clipboard bridge (the phone's side). What the PC copies lands on the phone's clipboard; what is copied on the phone
// is sent to the PC when the app comes to the front (Android lets only the app in front read the clipboard).
import { on, api, native, toast } from './core.js';

let last = '';                                            // the last text moved either way: never sent back
const read = () => { try { return native?.getClip?.() || ''; } catch { return ''; } };

on('clip', (m) => {
  if (!native || !m.text || m.text === last) return;
  last = m.text;
  // the app's own bridge when it has one; otherwise the page's clipboard (works while the app is in front)
  if (native.setClip) { try { native.setClip(m.text); toast('Copied from PC', 1400); } catch {} }
  else navigator.clipboard?.writeText(m.text).then(() => toast('Copied from PC', 1400)).catch(() => {});
});

function push() {
  if (!native?.getClip) return;
  const t = read();
  if (!t || t === last || t.length > 40000) return;
  last = t;
  api('diag', { tag: 'clip-send', n: t.length }).catch(() => {});
  api('clipboard', { text: t }).then(() => toast('Sent to PC', 1200)).catch(() => {});
}
// asked for by hand: sent even if it was sent before
export function sendClip() {
  if (!native?.getClip) return;
  const t = read();
  if (!t || t.length > 40000) return toast('Nothing to send: the clipboard is empty');
  last = t;
  api('clipboard', { text: t }).then(() => toast('Sent to PC', 1200)).catch(() => toast('Couldn’t reach the PC'));
}
// the clipboard as it already is when the app opens is not news
setTimeout(() => { last = read() || last; }, 1500);
// the app calls this each time it comes to the front (a WebView doesn't report that to the page by itself)
window.onAppFocus = () => push();
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(push, 350); });
addEventListener('focus', () => setTimeout(push, 350));
