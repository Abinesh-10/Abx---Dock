// Tools: a live system column (with 2-minute sparklines) and three groups of PC actions.
import { $, api, combo, toast, buzz, on } from './core.js';

function act(parent, { icon, name, hint, fill, cls = '', run }) {
  const b = document.createElement('button');
  b.className = 'act ' + cls;
  const i = `<i class="${fill ? 'ph-fill' : 'ph'} ph-${icon}"></i>`;
  // Only the capture tiles carry a one-line description; everything else is icon + name.
  b.innerHTML = parent.id === 'grpCapture' ? `<span class="badge">${i}</span><span class="t"><b></b><small></small></span>` : `${i}<span class="t"><b></b></span>`;
  b.querySelector('b').textContent = name;
  if (hint) b.querySelector('small').textContent = hint;
  b.onclick = () => { buzz(10); run(b); };
  parent.appendChild(b);
  return b;
}

act($('#grpCapture'), { icon: 'camera', name: 'Screenshot', hint: 'Saved on PC', run: () => shot() });
const recordBtn = act($('#grpCapture'), { icon: 'record', name: 'Record screen', hint: 'Silent MP4', fill: true, cls: 'rec', run: () => toggleRec() });
// the assistant lives here, beside the other things you ask the PC to do
act($('#grpCapture'), { icon: 'sparkle', name: 'Assistant', hint: 'AI on your PC', run: () => document.dispatchEvent(new CustomEvent('abx-open', { detail: 'ai' })) });

const W = $('#grpWin');
[
  ['desktop', 'Show desktop', [91, 68]], ['stack', 'Task view', [91, 9]],
  ['arrows-left-right', 'Switch window', [18, 9]], ['scissors', 'Snip', [91, 16, 83]],
  ['activity', 'Task Manager', [17, 16, 27]], ['terminal-window', 'Run', [91, 82]],
  ['gear', 'Settings', [91, 73]], ['windows-logo', 'Start', [91]],
].forEach(([icon, name, keys]) => act(W, { icon, name, run: () => combo(keys) }));

const P = $('#grpPower');
act(P, { icon: 'lock-simple', name: 'Lock PC', run: () => sys('lock') });
const sleepBtn = act(P, { icon: 'moon', name: 'Sleep', run: () => sleep() });

// ---- live readouts ----
const hist = { cpu: [], ram: [] };
function spark(svg, data) {
  const n = 60, pts = data.slice(-n);
  if (pts.length < 2) return;
  const x = (i) => ((i + n - pts.length) / (n - 1)) * 120;
  const y = (v) => 31 - (v / 100) * 29;
  const line = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  svg.innerHTML = `<path class="a" d="${line}L${x(pts.length - 1).toFixed(1)} 32L${x(0).toFixed(1)} 32Z"/><path class="l" d="${line}"/>`;
}
const fmtUp = (s) => { const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60; return d ? `${d}d ${h}h` : `${h}h ${String(m).padStart(2, '0')}m`; };
on('stats', (m) => {
  hist.cpu.push(m.cpu); hist.ram.push(m.mem);
  if (hist.cpu.length > 60) { hist.cpu.shift(); hist.ram.shift(); }
  $('#rCpu').textContent = m.cpu + '%';
  $('#rRam').textContent = m.mem + '%';
  $('#rRamGb').textContent = `${m.memGb} of ${m.memTotal} GB in use`;
  $('#rUp').textContent = fmtUp(m.up);
  $('#rCpu').closest('.gauge').classList.toggle('hot', m.cpu >= 85);
  $('#rRam').closest('.gauge').classList.toggle('hot', m.mem >= 85);
  spark($('#sparkCpu'), hist.cpu); spark($('#sparkRam'), hist.ram);
});
on('hello', (m) => { $('#rHost').textContent = m.host; setRec(!!m.rec); });

// ---- capture ----
function setRec(live) {
  recordBtn.classList.toggle('live', live);
  recordBtn.querySelector('b').textContent = live ? 'Stop recording' : 'Record screen';
  recordBtn.querySelector('small').textContent = live ? 'Recording…' : 'Silent MP4';
}
async function toggleRec() {
  const starting = !recordBtn.classList.contains('live');
  try {
    const r = await api('rec', { on: starting });
    const j = await r.json();
    if (!r.ok) return toast(j.error || 'Could not record');
    setRec(!!j.recording);
    toast(j.recording ? 'Recording the main screen' : 'Recording saved to Pictures\\AbxDock');
  } catch { toast('PC not reachable'); }
}

let savedFile = '';
async function shot() {
  toast('Capturing', 4000);
  try {
    const r = await api('shot', {});
    if (!r.ok) throw new Error();
    savedFile = decodeURIComponent(r.headers.get('x-saved') || '');
    $('#shotImg').src = URL.createObjectURL(await r.blob());
    $('#shotPath').textContent = savedFile.split(/[\\/]/).pop();
    $('#shotModal').hidden = false;
    $('#toast').classList.remove('show');
  } catch { toast('Screenshot failed'); }
}
$('#shotClose').onclick = () => { $('#shotModal').hidden = true; };
$('#shotModal').addEventListener('pointerdown', (e) => { if (e.target.id === 'shotModal') e.target.hidden = true; });
$('#shotCopy').onclick = async () => {
  const r = await api('clip', { file: savedFile.split(/[\\/]/).pop() }).catch(() => null);
  toast(r && r.ok ? 'On your PC clipboard' : 'Copy failed');
};

// ---- power ----
async function sys(a) {
  await api('sys', { a }).catch(() => {});
  toast(a === 'lock' ? 'PC locked' : 'PC going to sleep');
}
let armTimer = 0;
function sleep() {
  const label = sleepBtn.querySelector('b');
  if (sleepBtn.classList.contains('armed')) {
    clearTimeout(armTimer);
    sleepBtn.classList.remove('armed'); label.textContent = 'Sleep';
    return sys('sleep');
  }
  sleepBtn.classList.add('armed');
  label.textContent = 'Tap again to sleep';
  armTimer = setTimeout(() => { sleepBtn.classList.remove('armed'); label.textContent = 'Sleep'; }, 2500);
}