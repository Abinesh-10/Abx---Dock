// Lyric share card (a classic script shared by the phone and the island: window.LyricCard).
// One to four lines of a song set large, on a background made from the song's own cover:
//   aura   the cover melted into a glowing mesh of its colours, with film grain (the default)
//   solid  one flat colour picked from the cover, the words in a pale or deep tone of the same hue
//   dark   near-black with a faint glow of the cover's colour
//   light  warm paper with the same faint glow, dark words
// Three sizes: story (9:16), post (4:5), square. Drawn on a canvas; nothing leaves the device.
(() => {
  const SIZES = { story: [1080, 1920], post: [1080, 1350], square: [1080, 1080] };
  const FONT = '"Inter Display", Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
  const MONO = '"Geist Mono", ui-monospace, Consolas, monospace';

  const load = (src) => new Promise((res) => {
    if (!src) return res(null);
    const i = new Image();
    i.onload = () => res(i); i.onerror = () => res(null);
    i.src = src;
  });
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const hsl = (c, a = 1) => `hsla(${c.h.toFixed(0)} ${(c.s * 100).toFixed(0)}% ${(c.l * 100).toFixed(0)}% / ${a})`;
  const mix = (c, o) => ({ h: o.h ?? c.h, s: o.s ?? c.s, l: o.l ?? c.l });

  function toHsl(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    if (!d) return { h: 0, s: 0, l };
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: clamp(s), l };
  }

  // The cover's colours: up to five distinct hues, most present first (a grey cover gives one grey).
  const palettes = new WeakMap();
  function palette(img) {
    if (!img) return [{ h: 225, s: 0.08, l: 0.5 }];
    if (palettes.has(img)) return palettes.get(img);
    let out = [];
    try {
      const N = 40, c = document.createElement('canvas'); c.width = c.height = N;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, N, N);
      const d = g.getImageData(0, 0, N, N).data, bins = Array.from({ length: 36 }, () => ({ w: 0, h: 0, s: 0, l: 0 }));
      let lsum = 0;
      for (let i = 0; i < d.length; i += 4) {
        const p = toHsl(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255);
        lsum += p.l;
        if (p.l < 0.08 || p.l > 0.96 || p.s < 0.12) continue;
        const w = p.s * (1 - Math.abs(p.l - 0.5) * 1.3);
        if (w <= 0) continue;
        const k = bins[Math.floor(p.h / 10) % 36];
        k.w += w; k.h += p.h * w; k.s += p.s * w; k.l += p.l * w;
      }
      const ranked = bins.filter((b) => b.w > 0.6).map((b) => ({ h: b.h / b.w, s: b.s / b.w, l: b.l / b.w, w: b.w })).sort((a, b) => b.w - a.w);
      for (const c2 of ranked) {
        if (out.length >= 5) break;
        if (out.every((o) => Math.min(Math.abs(o.h - c2.h), 360 - Math.abs(o.h - c2.h)) >= 26)) out.push(c2);
      }
      if (!out.length) out = [{ h: 220, s: 0.06, l: clamp(lsum / (N * N), 0.2, 0.7) }];
    } catch { out = [{ h: 225, s: 0.08, l: 0.5 }]; }
    palettes.set(img, out);
    return out;
  }

  // Film grain: a small tile of noise, laid over the whole card very softly.
  let grainTile = null;
  function grain() {
    if (grainTile) return grainTile;
    const c = document.createElement('canvas'); c.width = c.height = 220;
    const g = c.getContext('2d'), im = g.createImageData(220, 220);
    for (let i = 0; i < im.data.length; i += 4) { const v = Math.random() * 255; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
    g.putImageData(im, 0, 0);
    return (grainTile = c);
  }

  function round(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }

  // Greedy wrap, then balanced: the narrowest width that still gives the same number of rows, so no lonely last word.
  function wrapAt(g, words, maxW) {
    const rows = []; let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (line && g.measureText(t).width > maxW) { rows.push(line); line = w; } else line = t;
    }
    if (line) rows.push(line);
    return rows;
  }
  function wrap(g, text, maxW) {
    const words = text.split(/\s+/).filter(Boolean);
    const rows = wrapAt(g, words, maxW);
    if (rows.length < 2) return rows;
    let lo = maxW * 0.45, hi = maxW;
    for (let k = 0; k < 14; k++) { const mid = (lo + hi) / 2; if (wrapAt(g, words, mid).length > rows.length) lo = mid; else hi = mid; }
    return wrapAt(g, words, hi + 1);
  }
  const widest = (g, text) => Math.max(0, ...text.split(/\s+/).map((w) => g.measureText(w).width));

  function ellipsis(g, text, w) {
    if (g.measureText(text).width <= w) return text;
    let t = text;
    while (t.length > 1 && g.measureText(t + '…').width > w) t = t.slice(0, -1);
    return t.trimEnd() + '…';
  }
  const mmss = (t) => (isFinite(t) && t >= 0 ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '');
  const setSpacing = (g, px) => { try { g.letterSpacing = `${px}px`; } catch {} };

  // ---- backgrounds ------------------------------------------------------------------------------------------------
  function scheme(look, pal, tint) {
    const c = pal[Math.min(tint || 0, pal.length - 1)];
    const grey = c.s < 0.12;
    if (look === 'solid') {
      const bg = grey ? { h: c.h, s: 0.04, l: 0.16 } : mix(c, { s: clamp(c.s * 1.05, 0.42, 0.78), l: clamp(c.l, 0.3, 0.46) });
      const lightText = bg.l < 0.5;
      return { bg, ink: lightText ? mix(bg, { s: clamp(bg.s * 0.5, 0, 0.4), l: 0.96 }) : mix(bg, { l: 0.1 }), dim: 0.62 };
    }
    if (look === 'light') return { bg: { h: c.h, s: grey ? 0.1 : 0.32, l: 0.95 }, ink: { h: c.h, s: grey ? 0.05 : 0.35, l: 0.1 }, dim: 0.58 };
    return { bg: { h: c.h, s: grey ? 0.05 : clamp(c.s * 0.7, 0.15, 0.6), l: look === 'dark' ? 0.055 : 0.11 }, ink: { h: c.h, s: 0.15, l: 0.98 }, dim: 0.6 };
  }

  function background(g, W, H, look, pal, art, sc, tint) {
    g.fillStyle = hsl(sc.bg); g.fillRect(0, 0, W, H);
    const c0 = pal[Math.min(tint || 0, pal.length - 1)];
    if (look === 'aura') {
      if (art) {                                     // the cover itself, melted
        g.save(); g.globalAlpha = 0.62; g.filter = 'blur(90px) saturate(1.5)';
        const k = Math.max(W / art.width, H / art.height) * 1.35;
        g.drawImage(art, (W - art.width * k) / 2, (H - art.height * k) / 2 - H * 0.12, art.width * k, art.height * k);
        g.restore();
      }
      // a mesh of the cover's colours: soft blooms in three corners
      const spots = [[0.12, 0.14, 1.0], [0.95, 0.5, 0.85], [0.25, 0.98, 0.95]];
      g.save(); g.globalCompositeOperation = 'screen';
      spots.forEach(([x, y, r], k) => {
        const c = pal[(k + (tint || 0)) % pal.length], col = mix(c, { s: clamp(c.s * 1.2, 0.35, 0.9), l: 0.5 });
        const rg = g.createRadialGradient(x * W, y * H, 0, x * W, y * H, r * W);
        rg.addColorStop(0, hsl(col, c.s < 0.12 ? 0.18 : 0.55)); rg.addColorStop(1, hsl(col, 0));
        g.fillStyle = rg; g.fillRect(0, 0, W, H);
      });
      g.restore();
      const shade = g.createLinearGradient(0, 0, 0, H);           // depth, and room for white words
      shade.addColorStop(0, 'rgba(0,0,0,.18)'); shade.addColorStop(0.45, 'rgba(0,0,0,.34)'); shade.addColorStop(1, 'rgba(0,0,0,.62)');
      g.fillStyle = shade; g.fillRect(0, 0, W, H);
    } else if (look === 'dark' || look === 'light') {
      const col = mix(c0, { s: clamp(c0.s, 0, 0.8), l: look === 'dark' ? 0.45 : 0.75 });
      const rg = g.createRadialGradient(W * 0.1, H * 0.05, 0, W * 0.1, H * 0.05, W * 1.1);
      rg.addColorStop(0, hsl(col, look === 'dark' ? 0.32 : 0.45)); rg.addColorStop(1, hsl(col, 0));
      g.fillStyle = rg; g.fillRect(0, 0, W, H);
    } else {                                          // solid: a gentle light from the top, so it isn't flat
      const lg = g.createLinearGradient(0, 0, W * 0.4, H);
      lg.addColorStop(0, 'rgba(255,255,255,.10)'); lg.addColorStop(1, 'rgba(0,0,0,.14)');
      g.fillStyle = lg; g.fillRect(0, 0, W, H);
    }
    // vignette
    const v = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.45, W / 2, H / 2, Math.max(W, H) * 0.78);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, look === 'light' ? 'rgba(0,0,0,.08)' : 'rgba(0,0,0,.35)');
    g.fillStyle = v; g.fillRect(0, 0, W, H);
    // grain
    g.save(); g.globalAlpha = look === 'light' ? 0.05 : 0.075; g.globalCompositeOperation = 'overlay';
    g.fillStyle = g.createPattern(grain(), 'repeat'); g.fillRect(0, 0, W, H);
    g.restore();
  }

  /**
   * lines: [{ t, l }] real lines; sel: index, or { from, to } (at most four lines); meta: { title, artist, artUrl };
   * opts: look name, or { look, size, tint }. Returns a PNG Blob.
   */
  async function render(lines, sel, meta, opts = {}) {
    if (typeof opts === 'string') opts = { look: opts };
    const look = { cover: 'aura' }[opts.look] || opts.look || 'aura';
    const [W, H] = SIZES[opts.size] || SIZES.post;
    const from = typeof sel === 'number' ? sel : sel.from, to = typeof sel === 'number' ? sel : Math.min(sel.to, sel.from + 3);
    const chosen = lines.slice(from, to + 1).map((x) => (x.l || '').trim()).filter(Boolean);
    try { await Promise.all([document.fonts.load(`700 90px ${FONT}`), document.fonts.load(`600 40px ${FONT}`), document.fonts.load(`500 28px ${MONO}`)]); } catch {}
    const art = await load(meta.artUrl);
    const pal = palette(art), sc = scheme(look, pal, opts.tint);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.textBaseline = 'alphabetic';
    background(g, W, H, look, pal, art, sc, opts.tint);

    const story = H / W > 1.6, square = H === W;
    const PAD = story ? 110 : 96, ink = (a = 1) => hsl(sc.ink, a);

    // ---- header: the cover and the song
    const A = story ? 150 : square ? 124 : 150, top = story ? 200 : PAD;
    if (art) {
      g.save(); g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 60; g.shadowOffsetY = 22;
      round(g, PAD, top, A, A, A * 0.2); g.fillStyle = '#000'; g.fill(); g.restore();
      g.save(); round(g, PAD, top, A, A, A * 0.2); g.clip();
      const k = Math.max(A / art.width, A / art.height);
      g.drawImage(art, PAD + (A - art.width * k) / 2, top + (A - art.height * k) / 2, art.width * k, art.height * k);
      g.restore();
      g.save(); round(g, PAD + 0.5, top + 0.5, A - 1, A - 1, A * 0.2); g.strokeStyle = 'rgba(255,255,255,.14)'; g.lineWidth = 1.5; g.stroke(); g.restore();
    }
    const tx = art ? PAD + A + 34 : PAD, tw = W - PAD - tx;
    setSpacing(g, -0.6);
    g.font = `700 ${square ? 40 : 46}px ${FONT}`; g.fillStyle = ink(1);
    g.fillText(ellipsis(g, meta.title || '', tw), tx, top + A / 2 - 6);
    g.font = `500 ${square ? 32 : 36}px ${FONT}`; g.fillStyle = ink(sc.dim);
    g.fillText(ellipsis(g, meta.artist || '', tw), tx, top + A / 2 + 42);
    setSpacing(g, 0);

    // ---- the words: as large as they fit, balanced rows, set in the middle of the free space
    const maxW = W - PAD * 2, areaTop = top + A + (story ? 120 : 80), areaBot = H - (story ? 260 : 170), room = areaBot - areaTop;
    // one line gets set bigger than several; it then shrinks only as far as it must to fit
    const one = chosen.length === 1 && chosen[0].length < 60;
    let size = story ? (one ? 128 : 108) : square ? (one ? 100 : 84) : (one ? 112 : 96), blocks = [], total = 0;
    for (;;) {
      g.font = `700 ${size}px ${FONT}`; setSpacing(g, -size * 0.025);
      blocks = chosen.map((t) => wrap(g, t, maxW));
      const lh = size * 1.1, gap = size * 0.42;
      total = blocks.reduce((a, rows) => a + rows.length * lh, 0) + gap * (blocks.length - 1);
      const tooWide = chosen.some((t) => widest(g, t) > maxW);
      if ((total <= room && !tooWide) || size <= 40) break;
      size -= 4;
    }
    const lh = size * 1.1, gap = size * 0.42;
    let y = areaTop + Math.max(0, (room - total) / 2) + size * 0.86;
    g.fillStyle = ink(1);
    if (look === 'aura') { g.shadowColor = 'rgba(0,0,0,.28)'; g.shadowBlur = 30; g.shadowOffsetY = 4; }
    blocks.forEach((rows, k) => {
      for (const row of rows) { g.fillText(row, PAD, y); y += lh; }
      if (k < blocks.length - 1) y += gap;
    });
    g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetY = 0;
    setSpacing(g, 0);

    // ---- footer: the mark, and where in the song this is
    const fy = H - (story ? 150 : PAD) + 6;
    const sq = (x, c) => { g.fillStyle = c; round(g, x, fy - 17, 13, 13, 3.5); g.fill(); };
    const accent = pal[0].s < 0.12 ? { h: 18, s: 0.95, l: 0.58 } : mix(pal[0], { s: clamp(pal[0].s * 1.2, 0.55, 1), l: look === 'light' ? 0.45 : 0.62 });
    sq(PAD, ink(0.55)); sq(PAD + 19, hsl(accent)); sq(PAD + 38, ink(0.55));
    g.font = `600 25px ${MONO}`; g.fillStyle = ink(0.55); setSpacing(g, 5);
    g.fillText('ABXDOCK', PAD + 70, fy - 4);
    const at = mmss(lines[from]?.t);
    if (at) { const w = g.measureText(at).width; g.fillText(at, W - PAD - w, fy - 4); }
    setSpacing(g, 0);

    return new Promise((res) => cv.toBlob((b) => res(b), 'image/png'));
  }

  // The swatches the editor offers for a cover (the colours "solid" and "aura" can lean on).
  async function swatches(artUrl) {
    const art = await load(artUrl);
    return palette(art).map((c) => hsl(mix(c, { s: clamp(c.s, 0.35, 0.8), l: clamp(c.l, 0.38, 0.55) })));
  }

  const toDataUrl = (blob) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
  window.LyricCard = { render, swatches, toDataUrl, SIZES };
})();
