// Earbuds' charge in the header: whichever buds are connected, to the PC or to this phone (the PC sends both).
import { $, on } from './core.js';

const chip = $('#budsChip');
on('buds', (m) => {
  const list = m.list || [];
  chip.hidden = !list.length;
  if (!list.length) return;
  const b = list.reduce((a, c) => (c.level < a.level ? c : a));          // the one that runs out first
  chip.title = list.map((x) => `${x.name}: ${x.level}%`).join(' · ');
  chip.classList.toggle('low', b.level <= 20);
  $('b', chip).textContent = b.level + '%';
  $('.mb i', chip).style.width = Math.max(6, b.level) + '%';
});
