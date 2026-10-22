// Reminders on the phone: the PC's to-do list, with times. Add one, tick it off, delete it. The PC rings; this is where
// they are written and kept.
import { $, $$, on, api, toast, buzz } from './core.js';

const ui = $('#remUi'), list = $('#remList');
let items = [], mode = 'Today';

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function label(t) {
  if (!t.due) return '';
  const d = new Date(t.due), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - today) / 864e5);
  const day = diff === 0 ? '' : diff === 1 ? 'Tomorrow ' : diff === -1 ? 'Yesterday ' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ' ';
  return (t.repeat ? '↻ ' : '') + day + clock(t.due);
}

function draw() {
  list.innerHTML = items.length ? items.map((t) => {
    const over = t.due && t.due < Date.now();
    return `<div class="rm${t.ringing ? ' ring' : ''}" data-id="${t.id}"><button class="rm-c" data-a="done" aria-label="Done"><i class="ph-bold ph-check"></i></button>
      <span class="rm-t">${esc(t.text)}</span><span class="rm-d${over ? ' over' : ''}">${label(t)}${t.snoozed ? ' · snoozed' : ''}</span>
      <button class="rm-x" data-a="delete" aria-label="Delete"><i class="ph ph-x"></i></button></div>`;
  }).join('') : '<p class="rm-empty">Nothing to do. Give one a time and the PC will ring.</p>';
}
async function load() { try { items = await (await api('todos')).json(); draw(); } catch {} }
on('todolist', (m) => { items = m.items || []; if (!ui.hidden) draw(); });

$('#remBtn').onclick = () => { ui.hidden = false; load(); };
$('#remClose').onclick = () => { ui.hidden = true; };
ui.addEventListener('pointerdown', (e) => { if (e.target === ui) ui.hidden = true; });

list.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  const id = b.closest('.rm').dataset.id;
  buzz(10);
  b.closest('.rm').classList.add('gone');
  try { await api('todo/act', { id, a: b.dataset.a }); } catch { toast('Couldn’t reach the PC'); }
  setTimeout(load, 350);
});

$('#remDay').onclick = () => { mode = { Today: 'Tomorrow', Tomorrow: 'Daily', Daily: 'Weekdays', Weekdays: 'Today' }[mode]; $('#remDay').textContent = mode; buzz(6); };
$('#remForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#remText').value.trim(), time = $('#remTime').value;
  if (!text) return;
  let due = 0;
  if (time) {
    const [h, m] = time.split(':').map(Number), d = new Date();
    d.setHours(h, m, 0, 0);
    if (mode === 'Tomorrow') d.setDate(d.getDate() + 1);
    if (d.getTime() < Date.now() - 60000) d.setDate(d.getDate() + 1);          // a time already gone today means tomorrow
    due = d.getTime();
  }
  const repeat = time ? { Daily: 'daily', Weekdays: 'weekdays' }[mode] || '' : '';
  buzz(12);
  try {
    items = await (await api('todos', { text, due, repeat })).json(); draw();
    $('#remText').value = ''; $('#remTime').value = ''; mode = 'Today'; $('#remDay').textContent = mode;
    if (due) toast(`Will ring at ${clock(due)}${repeat ? ' · ' + repeat : ''}`);
  } catch { toast('Couldn’t reach the PC'); }
});
