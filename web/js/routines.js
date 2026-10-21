// Routines in the dock footer: one tap opens a saved set of apps. When the PC notices a habit (the same apps opened
// together around the same time on several days) it's offered here, to save with one tap. The AI view can write them too.
import { $, api, toast, buzz, iconUrl, store } from './core.js';

const box = $('#routines');
const dismissed = new Set((() => { try { return JSON.parse(store.get('abx.rtNo') || '[]'); } catch { return []; } })());
const at12 = (hm) => { if (!hm) return ''; const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const ics = (ids) => `<span class="ics">${ids.slice(0, 4).map((id) => `<img alt="" src="${iconUrl(id)}" onerror="this.remove()">`).join('')}</span>`;

export async function loadRoutines() {
  let d;
  try { d = await (await api('routines')).json(); } catch { return; }
  box.innerHTML = '';
  for (const r of d.routines) {
    const b = document.createElement('button');
    b.className = 'rt';
    b.innerHTML = `${ics(r.apps.map((a) => a.id))}<span></span>${r.at ? `<small>${at12(r.at)}</small>` : ''}`;
    b.querySelector('span:not(.ics)').textContent = r.name;
    b.onclick = async () => { buzz(12); toast(`Opening ${r.name}…`); await api('routines/run', { id: r.id }).catch(() => {}); };
    let hold;                                                   // hold to delete
    b.onpointerdown = () => { hold = setTimeout(async () => { buzz(30); await api('routines/delete', { id: r.id }); toast(`Removed ${r.name}`); loadRoutines(); }, 900); };
    b.onpointerup = b.onpointercancel = () => clearTimeout(hold);
    box.appendChild(b);
  }
  const s = d.suggestions.find((x) => !dismissed.has(x.apps.join('+')));
  if (s) {
    const el = document.createElement('div');
    el.className = 'rt sugg';
    el.innerHTML = `<i class="ph-fill ph-sparkle"></i>${ics(s.apps)}<span></span><button class="save">Save</button><button class="no" aria-label="Not now"><i class="ph ph-x"></i></button>`;
    el.querySelector('span:not(.ics)').textContent = `You open ${s.names.join(', ')} around ${at12(s.at)}`;
    el.querySelector('.save').onclick = async () => {
      buzz(14);
      await api('routines', { name: s.name, apps: s.apps, at: null });
      toast('Saved — tap it to open them all');
      loadRoutines();
    };
    el.querySelector('.no').onclick = () => { dismissed.add(s.apps.join('+')); store.set('abx.rtNo', JSON.stringify([...dismissed])); el.remove(); };
    box.appendChild(el);
  }
}
