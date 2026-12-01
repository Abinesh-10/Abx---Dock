// Sending files from the phone to the PC, from inside the app: the button opens Android's file picker and the app uploads
// what is chosen (resumable, so a dropped connection carries on), reporting through window.onSend({state, ...}).
import { $, native, toast, buzz } from './core.js';

const bar = $('#sendBar');
for (const btn of document.querySelectorAll('.send-btn')) {
  btn.hidden = !native?.sendToPc;
  btn.onclick = () => { buzz(8); native.sendToPc(); };
}

const size = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? Math.round(n / 1e6) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
let hideT = 0;
window.onSend = (m) => {
  clearTimeout(hideT);
  if (m.state === 'busy') { toast('Still sending the last files'); return; }
  if (m.state === 'start') { bar.hidden = false; bar.classList.remove('done'); return; }
  if (m.state === 'prog') {
    bar.hidden = false; bar.classList.remove('done');
    const f = m.total > 0 ? Math.min(1, m.done / m.total) : 0;
    bar.querySelector('.sb-name').textContent = (m.count > 1 ? `${m.i} of ${m.count} · ` : '') + m.name;
    bar.querySelector('.sb-pct').textContent = m.total > 0 ? `${Math.round(f * 100)}% · ${size(m.total)}` : '';
    bar.querySelector('.sb-line b').style.transform = `scaleX(${f})`;
    return;
  }
  if (m.state === 'done') {
    bar.classList.add('done');
    bar.querySelector('.sb-name').textContent = m.ok === m.count ? (m.count > 1 ? `Sent ${m.count} files to your PC` : 'Sent to your PC') : m.ok ? `Sent ${m.ok} of ${m.count}. The rest didn't reach your PC` : 'Couldn\u2019t reach your PC';
    bar.querySelector('.sb-pct').textContent = '';
    bar.querySelector('.sb-line b').style.transform = m.ok ? 'scaleX(1)' : 'scaleX(0)';
    buzz(m.ok ? 14 : 30);
    hideT = setTimeout(() => { bar.hidden = true; }, 3200);
  }
};
