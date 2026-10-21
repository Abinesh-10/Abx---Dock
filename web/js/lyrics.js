// Fetches lyrics for whatever is playing, once per track. The host looks them up (lrclib.net, then NetEase).
import { S, prefs, on } from './core.js';

let cur = { key: '', data: null };
let retryTimer = 0, version = 0;

function load(m, key, tries = 0) {
  const q = new URLSearchParams({ title: m.title, artist: m.artist || '', album: m.album || '', dur: String(Math.round(m.dur || 0)), t: S.token });
  fetch(`/api/lyrics?${q}`)
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((d) => {
      if (cur.key !== key) return;
      // A quick line-by-line answer shows at once; the word-timed one replaces it when the PC has it (only if it differs).
      const old = cur.data;
      if (!old || d.mode !== old.mode || d.words !== old.words || d.src !== old.src || (d.lines?.length || 0) !== (old.lines?.length || 0)) {
        d._v = ++version;
        cur.data = d;
      }
      if (d?.pending && tries < 10) retryTimer = setTimeout(() => cur.key === key && load(m, key, tries + 1), 1200);
      // The lyrics servers were busy: ask again in a bit, a few times.
      else if (d?.retry && tries < 4) retryTimer = setTimeout(() => cur.key === key && load(m, key, tries + 1), 12000 * (tries + 1));
    })
    .catch(() => { if (cur.key === key && tries < 4) retryTimer = setTimeout(() => cur.key === key && load(m, key, tries + 1), 8000); });
}

on('now', (m) => {
  if (!prefs.lyrics || !m.active || !m.title) { cur = { key: '', data: null }; return; }
  const key = `${m.title}|${m.artist}`;
  if (key === cur.key) return;
  clearTimeout(retryTimer);
  cur = { key, data: null };
  load(m, key);
});

// { mode: 'synced' | 'plain' | 'instrumental' | 'none', lines: [{ t?, l }] } or null while loading / off
export const getLyrics = () => (prefs.lyrics ? cur.data : null);
