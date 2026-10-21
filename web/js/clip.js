// Clipboard bridge (the phone's side). What the PC copies lands on the phone's clipboard; what is copied on the phone
// is sent to the PC when the app comes to the front (Android lets only the app in front read the clipboard).
import { on, api, native, toast } from './core.js';

let last = '';                                            // the last text moved either way: never sent back
const read = () => { try { return native?.getClip?.() || ''; } catch { return ''; } };

on('clip', (m) => {
  if (!native?.setClip || !m.text || m.text === last) return;
  last = m.text;
  try { native.setClip(m.text); toast('Copied from PC', 1400); } catch {}
});

function push() {
  if (!native?.getClip) return;
  const t = read();
  if (!t || t === last || t.length > 40000) return;
  last = t;
  api('clipboard', { text: t }).then(() => toast('Sent to PC', 1200)).catch(() => {});
}
// the clipboard as it already is when the app opens is not news
setTimeout(() => { last = read() || last; }, 1500);
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(push, 350); });
addEventListener('focus', () => setTimeout(push, 350));
