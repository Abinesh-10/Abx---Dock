// Fetches lyrics for whatever is playing, once per track. The host looks them up (lrclib.net, then NetEase).
import { S, prefs, on } from './core.js';
import { httpGet } from './local.js';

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

// "[01:23.45] words" -> { t: seconds, l: words }
function parseLrc(text) {
  const out = [];
  for (const row of String(text).split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const words = row.replace(/\[[^\]]*\]/g, '').trim();
    if (!stamps.length || !words) continue;
    for (const s of stamps) out.push({ t: +s[1] * 60 + +s[2], l: words });
  }
  return out.sort((a, b) => a.t - b.t);
}
const clean = (t) => String(t || '').replace(/\s*[([](official|lyric|audio|video|remaster|from|feat|ft)[^)\]]*[)\]]/gi, '').replace(/\s*-\s*(remaster|single|from).*$/i, '').trim();

// No PC to ask: look the lyrics up on lrclib directly (line-by-line timing).
async function loadLocal(m, key) {
  const base = { track_name: clean(m.title), artist_name: (m.artist || '').split(/,|&| feat\.? /i)[0].trim() };
  let hit = null;
  try {
    const r = await httpGet('https://lrclib.net/api/get?' + new URLSearchParams({ ...base, album_name: m.album || '', duration: String(Math.round(m.dur || 0)) }));
    if (r.status === 200) hit = JSON.parse(r.body);
    if (!hit?.syncedLyrics) {
      const q = await httpGet('https://lrclib.net/api/search?' + new URLSearchParams(base));
      if (q.status === 200) hit = (JSON.parse(q.body) || []).find((x) => x.syncedLyrics) || hit;
    }
  } catch {}
  if (cur.key !== key) return;
  const d = hit?.syncedLyrics ? { mode: 'synced', lines: parseLrc(hit.syncedLyrics), src: 'lrclib' } : hit?.instrumental ? { mode: 'instrumental', lines: [] } : { mode: 'none', lines: [] };
  d._v = ++version; cur.data = d;
}

on('now', (m) => {
  if (!prefs.lyrics || !m.active || !m.title) { cur = { key: '', data: null }; return; }
  const key = `${m.title}|${m.artist}`;
  if (key === cur.key) return;
  clearTimeout(retryTimer);
  cur = { key, data: null };
  if (S.offline) loadLocal(m, key); else load(m, key);
});

// { mode: 'synced' | 'plain' | 'instrumental' | 'none', lines: [{ t?, l }] } or null while loading / off
export const getLyrics = () => (prefs.lyrics ? cur.data : null);
