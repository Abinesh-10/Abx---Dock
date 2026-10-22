// To-do alarms on the phone dock: when a reminder goes off on the PC, this screen takes over (even over Standby), rings and
// buzzes until it is answered here, on the PC's island, or from the phone's notification. Answering anywhere clears it everywhere.
import { $, on, api, native, toast } from './core.js';

const ui = $('#alarmUi'), active = new Map();
let audio = null, ringT = 0, ringUntil = 0;

function chime() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const t0 = audio.currentTime + 0.02;
    [[659.25, 0], [783.99, 0.2], [1046.5, 0.4], [783.99, 0.95], [1046.5, 1.15]].forEach(([f, at]) => {
      const o = audio.createOscillator(), o2 = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f; o2.frequency.value = f * 2;
      const g2 = audio.createGain(); g2.gain.value = 0.28; o2.connect(g2); g2.connect(g); o.connect(g);
      g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(0.32, t0 + at + 0.008); g.gain.exponentialRampToValueAtTime(0.0005, t0 + at + 0.75);
      g.connect(audio.destination);
      o.start(t0 + at); o2.start(t0 + at); o.stop(t0 + at + 0.8); o2.stop(t0 + at + 0.8);
    });
  } catch {}
  if (native?.vibrate) { native.vibrate(180); setTimeout(() => native.vibrate(180), 300); setTimeout(() => native.vibrate(180), 600); }
}
function startRing() {
  if (ringT) return;
  ringUntil = Date.now() + 90000;
  chime();
  ringT = setInterval(() => { if (!active.size || Date.now() > ringUntil) return stopRing(); chime(); }, 7000);
}
function stopRing() { clearInterval(ringT); ringT = 0; }

const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function show() {
  const a = [...active.values()][0];
  ui.hidden = !a;
  if (!a) return;
  ui.classList.toggle('missed', a.kind === 'missed');
  $('.al-time', ui).textContent = a.kind === 'missed' ? `Missed · ${clock(a.due)}` : a.kind === 'still' ? `Snooze over · ${clock(a.due)}` : clock(a.due);
  $('.al-text', ui).innerHTML = esc(a.text);
  $('.al-more', ui).textContent = active.size > 1 ? `+${active.size - 1} more` : '';
}

on('alarm', (m) => { active.set(m.id, m); show(); startRing(); });
on('alarm-off', (m) => { active.delete(m.id); show(); if (!active.size) stopRing(); });

function answer(a, min) {
  const cur = [...active.values()][0];
  if (!cur) return;
  active.delete(cur.id); show(); if (!active.size) stopRing();
  api('todo/act', { id: cur.id, a, min }).catch(() => toast('Couldn’t reach the PC'));
}
ui.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-a]');
  if (b) answer(b.dataset.a, +b.dataset.m || 0);
});

// ---- heads-ups: the PC says "5 min to go" as the time closes in; the last one before the alarm has one mild tone ----
const soon = $('#soonUi');
let soonT = 0;
function mild() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const t = audio.currentTime + 0.02, o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.14, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0005, t + 1.0);
    o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + 1.1);
  } catch {}
  native?.vibrate?.(60);
}
on('soon', (m) => {
  const left = Math.max(1, Math.round((m.due - Date.now()) / 60000));
  $('b', soon).textContent = left >= 60 ? `IN ${Math.floor(left / 60)}H ${left % 60 ? left % 60 + 'M' : ''}`.trim() : `IN ${left} MIN`;
  $('span', soon).textContent = m.text;
  soon.hidden = false; void soon.offsetWidth; soon.classList.add('in');
  clearTimeout(soonT);
  soonT = setTimeout(() => { soon.classList.remove('in'); setTimeout(() => { soon.hidden = true; }, 520); }, m.kind === 'near' ? 9000 : 6500);
  if (m.kind === 'near') mild();
});
