// Earbuds' charge in the header: whichever buds are connected, to the PC or to this phone (the PC sends both).
import { $, on } from './core.js';

const chip = $('#budsChip'), pop = $('#budsPop');

// A pair that wasn't there a moment ago says hello, full screen, for a few seconds.
let known = null, anim = null, away = 0, gone = 0;
function hello(b) {
  const lvl = Math.max(0, Math.min(100, b.level | 0)), art = $('.bp-art', pop);
  clearTimeout(away); clearTimeout(gone); anim?.stop();
  $('.bp-name', pop).textContent = b.name;
  $('.bp-sub', pop).textContent = b.via === 'pc' ? 'Connected to the PC' : 'Connected to this phone';
  pop.style.setProperty('--lvl', lvl);
  pop.classList.toggle('low', lvl <= 20);
  pop.hidden = false; pop.classList.remove('go', 'out'); void pop.offsetWidth; pop.classList.add('go');
  anim = window.BudsFx?.play($('canvas', pop), window.BudsFx.kind(b.name));
  art.classList.toggle('flat', !anim);
  const pct = $('.bp-batt em', pop), t0 = performance.now() + 450;
  (function count(now) {
    const k = Math.max(0, Math.min(1, (now - t0) / 1100));
    pct.textContent = Math.round(lvl * (1 - Math.pow(1 - k, 3))) + '%';
    if (k < 1 && !pop.hidden) requestAnimationFrame(count);
  })(performance.now());
  away = setTimeout(bye, 5400);
}
function bye() {
  clearTimeout(away);
  pop.classList.add('out');
  gone = setTimeout(() => { pop.hidden = true; anim?.stop(); anim = null; }, 420);
}
pop.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); bye(); });

let now = [];
const greeted = {};
chip.addEventListener('click', (e) => { e.stopPropagation(); if (now.length) hello(now.reduce((a, c) => (c.level < a.level ? c : a))); });

on('buds', (m) => {
  const list = (now = m.list || []);
  const fresh = known && list.find((x) => !known.has(`${x.name}|${x.via}`));          // what was already connected when we joined isn't news
  known = new Set(list.map((x) => `${x.name}|${x.via}`));
  const who = (m.hello && list.find((x) => x.name === m.hello && x.via === 'pc')) || fresh;          // the PC's sound just moved to them
  if (who && !document.hidden && Date.now() - (greeted[who.name] || 0) > 9000) { greeted[who.name] = Date.now(); hello(who); }
  chip.hidden = !list.length;
  if (!list.length) return;
  const b = list.reduce((a, c) => (c.level < a.level ? c : a));          // the one that runs out first
  chip.title = list.map((x) => `${x.name} on ${x.via === 'pc' ? 'the PC' : 'this phone'}: ${x.level}%`).join(' · ');
  $('.on-pc', chip).hidden = b.via !== 'pc';
  chip.classList.toggle('low', b.level <= 20);
  $('b', chip).textContent = b.level + '%';
  $('.mb i', chip).style.width = Math.max(6, b.level) + '%';
});
