// Lyric share card (a classic script shared by the phone and the island: window.LyricCard).
// One to four lines of a song set large, on a background made from the song's own cover:
//   player the Standby lyrics screen as a picture: the cover's colours washed behind, cover and song on top, the chosen
//          lines large and bright, the lines around them faded (the default)
//   aura   the cover melted into a glowing mesh of its colours, with film grain
//   solid  one flat colour picked from the cover, the words in a pale or deep tone of the same hue
//   dark   near-black with a faint glow of the cover's colour
//   light  warm paper with the same faint glow, dark words
// Three sizes: story (9:16), post (4:5), square. Drawn on a canvas; nothing leaves the device.
(() => {
  const SIZES = { story: [1080, 1920], post: [1080, 1350], square: [1080, 1080] };
  // Geist for everything on the card: drawn for screens, it holds its shape at display sizes with tight tracking
  // (Inter's display cut needs an optical-size setting a canvas can't pass, so large Inter came out heavy and loose).
  const FONT = '"Geist", "Inter Display", "Noto Sans Tamil", system-ui, -apple-system, "Segoe UI", sans-serif';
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
  // Typographer's punctuation: curly quotes and apostrophes, a real ellipsis.
  const typeset = (t) => t.replace(/\.\.\./g, '…').replace(/(^|[\s(\[])'/g, '$1‘').replace(/'/g, '’').replace(/(^|[\s(\[])"/g, '$1“').replace(/"/g, '”');

  // "Imagine Dragons & JID - Enemy (Official Video)" by "League of Legends" is the song "Enemy" by Imagine Dragons & JID.
  function songOf(meta) {
    let title = (meta.title || '').replace(/\s*[([](official|lyrics?|audio|video|music video|visuali[sz]er|hd|4k)[^)\]]*[)\]]/gi, '').trim();
    let artist = (meta.artist || '').trim();
    const parts = title.split(/\s[-–—]\s/);
    if (parts.length === 2 && parts[0] && parts[1]) {
      const left = parts[0].trim(), right = parts[1].trim();
      const known = artist && (left.toLowerCase().includes(artist.toLowerCase()) || artist.toLowerCase().includes(left.toLowerCase()));
      if (known || !artist || /[&,]|\b(feat|ft|x)\b/i.test(left) || left.length <= 30) { title = right; artist = left; }
    }
    return { title: typeset(title), artist };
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

  // ---- the look of the lyrics screen ------------------------------------------------------------------------------
  const SCREEN = '"Inter Display", "Noto Sans Tamil", "Segoe UI", system-ui, sans-serif';
  const TAMIL = /[\u0B80-\u0BFF]/, ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

  function wash(g, W, H, art, pal) {
    g.fillStyle = hsl(mix(pal[0], { s: clamp(pal[0].s, 0, 0.45), l: 0.16 })); g.fillRect(0, 0, W, H);
    if (art) {
      g.save(); g.filter = 'blur(110px) saturate(1.7)';
      const big = Math.max(W / art.width, H / art.height) * 1.5;
      g.drawImage(art, (W - art.width * big) / 2, (H - art.height * big) / 2, art.width * big, art.height * big);
      g.globalAlpha = 0.55;                                                  // turned about, so the colours drift apart
      g.translate(W * 0.65, H * 0.7); g.rotate(2.4);
      const k = Math.max(W / art.width, H / art.height) * 0.9;
      g.drawImage(art, -art.width * k / 2, -art.height * k / 2, art.width * k, art.height * k);
      g.restore();
    }
    const shade = g.createLinearGradient(0, 0, 0, H);
    shade.addColorStop(0, 'rgba(0,0,0,.34)'); shade.addColorStop(0.5, 'rgba(0,0,0,.38)'); shade.addColorStop(1, 'rgba(0,0,0,.56)');
    g.fillStyle = shade; g.fillRect(0, 0, W, H);
    g.save(); g.globalAlpha = 0.05; g.globalCompositeOperation = 'overlay'; g.fillStyle = g.createPattern(grain(), 'repeat'); g.fillRect(0, 0, W, H); g.restore();
  }

  // One lyric line as rows at this size. Tamil gets room above and below and no tightening (it would break the letters).
  // In a mixed line a run of Arabic words stays on one row where it fits, so the phrase isn't split and re-ordered; the
  // line reads right to left only when it is Arabic through and through.
  function block(g, text, size, maxW) {
    const ta = TAMIL.test(text), ar = ARABIC.test(text), s = ta ? size * 0.9 : size;
    g.font = `${ta ? 700 : 750} ${s}px ${SCREEN}`; setSpacing(g, ta || ar ? 0 : -s * 0.022);
    const rtl = ar && !ta && !/[A-Za-z]/.test(text);
    let rows;
    if (ar && !rtl) {
      const units = [];
      for (const w of text.split(/\s+/).filter(Boolean)) {
        const last = units[units.length - 1];
        if (last && ARABIC.test(w) && ARABIC.test(last) && !TAMIL.test(w + last) && g.measureText(`${last} ${w}`).width <= maxW) units[units.length - 1] = `${last} ${w}`; else units.push(w);
      }
      rows = wrapAt(g, units, maxW);
    } else rows = wrap(g, text, maxW);
    return { rows, size: s, lead: s * (ta ? 1.4 : 1.18), ta, ar, rtl, wide: widest(g, text) > maxW };
  }
  const tall = (b) => b.rows.length * b.lead;

  function put(g, b, x, y, alpha, blur) {                                     // y: the top of the block
    g.save();
    g.font = `${b.ta ? 700 : 750} ${b.size}px ${SCREEN}`; setSpacing(g, b.ta || b.ar ? 0 : -b.size * 0.022);
    g.fillStyle = `rgba(255,255,255,${alpha})`;
    if (blur) g.filter = `blur(${blur}px)`;
    g.direction = b.rtl ? 'rtl' : 'ltr'; g.textAlign = 'left';
    b.rows.forEach((row, i) => g.fillText(row, x, y + i * b.lead + b.lead * 0.5 + b.size * 0.34));
    g.restore();
  }

  /** The AbxDock mark, 28 px wide, standing on the given baseline: the A and the docking piece in one colour, the D in another. */
  const MARK = ['M156 780 L424 244 H494 V780 Z', 'M530 244 H600 C617.1 244 633.8 245.6 650 248.7 V366 C650 412.4 687.6 450 734 450 H860.8 C865.5 469.9 868 490.7 868 512 C868 660 748 780 600 780 H530 Z', 'M742 226 H820 C849.8 226 874 250.2 874 280 V358 C874 387.8 849.8 412 820 412 H742 C712.2 412 688 387.8 688 358 V280 C688 250.2 712.2 226 742 226 Z'];
  function mark(g, x, base, ink, hot) {
    const k = 28 / 718;
    g.save(); g.translate(x - 156 * k, base - 780 * k); g.scale(k, k);
    MARK.forEach((d, i) => { g.fillStyle = i === 1 ? hot : ink; g.fill(new Path2D(d)); });
    g.restore();
  }

  function player(g, W, H, lines, from, to, meta, art, pal) {
    wash(g, W, H, art, pal);
    const story = H / W > 1.6, square = H === W;
    const PAD = story ? 96 : square ? 76 : 88, song = songOf(meta);

    // the song, as on the screen held upright: cover, name, singer
    const A = story ? 232 : square ? 150 : 188, top = story ? 150 : PAD;
    if (art) {
      g.save(); g.shadowColor = 'rgba(0,0,0,.4)'; g.shadowBlur = 48; g.shadowOffsetY = 18; round(g, PAD, top, A, A, A * 0.075); g.fillStyle = '#000'; g.fill(); g.restore();
      g.save(); round(g, PAD, top, A, A, A * 0.075); g.clip(); g.imageSmoothingQuality = 'high';
      const k = Math.max(A / art.width, A / art.height);
      g.drawImage(art, PAD + (A - art.width * k) / 2, top + (A - art.height * k) / 2, art.width * k, art.height * k);
      g.restore();
    }
    const tx = art ? PAD + A + 36 : PAD, tw = W - PAD - tx, ts = story ? 50 : square ? 36 : 44, mid = top + A / 2;
    g.font = `700 ${ts}px ${SCREEN}`; setSpacing(g, TAMIL.test(song.title) ? 0 : -ts * 0.015); g.fillStyle = '#fff';
    g.fillText(ellipsis(g, song.title, tw), tx, mid - 8);
    g.font = `500 ${ts * 0.8}px ${SCREEN}`; setSpacing(g, 0); g.fillStyle = 'rgba(255,255,255,.62)';
    g.fillText(ellipsis(g, song.artist, tw), tx, mid + ts * 0.8 + 8);

    // the words: the chosen lines are the picture, as large as fits; the lines around them are smaller, faded and set well
    // apart, so each reads as its own line and nothing crowds
    const maxW = W - PAD * 2, areaTop = top + A + (story ? 90 : 52), areaBot = H - (story ? 220 : square ? 118 : 146), room = areaBot - areaTop;
    let size = story ? 108 : square ? 78 : 94, mine, total;
    const gap = () => size * 0.5;
    for (;;) {
      mine = lines.slice(from, to + 1).map((x) => block(g, typeset(x.l.trim()), size, maxW));
      total = mine.reduce((a, b) => a + tall(b), 0) + gap() * (mine.length - 1);
      if ((total <= room && !mine.some((b) => b.wide)) || size <= 40) break;
      size -= 3;
    }
    const small = Math.max(34, size * 0.6), apart = size * 0.72;
    const start = areaTop + Math.max(0, room - total) * 0.42;
    let y = start;
    for (const b of mine) { put(g, b, PAD, y, 1, 0); y += tall(b) + gap(); }
    y += apart - gap();
    for (let i = to + 1, n = 0; i < lines.length && n < (story ? 3 : 2); i++) {
      if (!lines[i]?.l) continue;
      const b = block(g, typeset(lines[i].l.trim()), small, maxW);
      if (y + tall(b) > areaBot) break;
      put(g, b, PAD, y, [0.34, 0.22, 0.13][n], 1.2 + n * 1.8); y += tall(b) + apart * 0.7; n++;
    }
    y = start - apart;
    for (let i = from - 1, n = 0; i >= 0 && n < 2; i--) {
      if (!lines[i]?.l) continue;
      const b = block(g, typeset(lines[i].l.trim()), small, maxW);
      y -= tall(b);
      if (y < areaTop - 8) break;
      put(g, b, PAD, y, [0.28, 0.15][n], 1.8 + n * 2); y -= apart * 0.7; n++;
    }

    // the mark
    const markY = H - (story ? 128 : square ? 62 : 74);
    mark(g, PAD, markY - 2, 'rgba(255,255,255,.45)', 'rgba(255,255,255,.9)');
    g.font = `500 21px ${MONO}`; g.fillStyle = 'rgba(255,255,255,.45)'; setSpacing(g, 5); g.fillText('ABXDOCK', PAD + 42, markY - 2); setSpacing(g, 0);
  }

  /**
   * lines: [{ t, l }] real lines; sel: index, or { from, to } (at most four lines); meta: { title, artist, artUrl };
   * opts: look name, or { look, size, tint }. Returns a PNG Blob.
   */
  async function render(lines, sel, meta, opts = {}) {
    if (typeof opts === 'string') opts = { look: opts };
    const look = { cover: 'aura' }[opts.look] || opts.look || 'player';
    const [W, H] = SIZES[opts.size] || SIZES.post;
    const from = typeof sel === 'number' ? sel : sel.from, to = typeof sel === 'number' ? sel : Math.min(sel.to, sel.from + 3);
    const chosen = lines.slice(from, to + 1).map((x) => (x.l || '').trim()).filter(Boolean);
    const sample = chosen.join(' ') + ' ' + (meta.title || '');
    try { await Promise.all([document.fonts.load(`750 90px "Inter Display"`), document.fonts.load(`700 90px "Noto Sans Tamil"`, TAMIL.test(sample) ? sample : 'அ'), document.fonts.load(`640 90px ${FONT}`), document.fonts.load(`500 40px ${FONT}`), document.fonts.load(`500 24px ${MONO}`)]); } catch {}
    const art = await load(meta.artUrl);
    const pal = palette(art);
    if (look === 'player') {
      const sheet = document.createElement('canvas'); sheet.width = W; sheet.height = H;
      player(sheet.getContext('2d'), W, H, lines, from, to, meta, art, pal);
      return new Promise((res) => sheet.toBlob((b) => res(b), 'image/png'));
    }
    const sc = scheme(look, pal, opts.tint);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.textBaseline = 'alphabetic';
    background(g, W, H, look, pal, art, sc, opts.tint);

    const story = H / W > 1.6, square = H === W;
    const PAD = story ? 104 : 96, ink = (a = 1) => hsl(sc.ink, a);
    const song = songOf(meta);

    // ---- top: the mark, small and quiet
    const markY = story ? 168 : 112;
    const accent = pal[0].s < 0.12 ? { h: 18, s: 0.95, l: 0.58 } : mix(pal[0], { s: clamp(pal[0].s * 1.2, 0.55, 1), l: look === 'light' ? 0.45 : 0.64 });
    mark(g, PAD, markY - 3, ink(0.5), hsl(accent));
    g.font = `500 22px ${MONO}`; g.fillStyle = ink(0.5); setSpacing(g, 6);
    g.fillText('ABXDOCK', PAD + 44, markY - 3);
    setSpacing(g, 0);

    // ---- bottom: the cover and the song, the way a music app credits a lyric
    const A = story ? 124 : square ? 96 : 108, artY = H - (story ? 176 : PAD) - A;
    if (art) {
      g.save(); g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 40; g.shadowOffsetY = 14;
      round(g, PAD, artY, A, A, A * 0.18); g.fillStyle = '#000'; g.fill(); g.restore();
      g.save(); round(g, PAD, artY, A, A, A * 0.18); g.clip();
      const k = Math.max(A / art.width, A / art.height);
      g.drawImage(art, PAD + (A - art.width * k) / 2, artY + (A - art.height * k) / 2, art.width * k, art.height * k);
      g.restore();
      g.save(); round(g, PAD + 0.5, artY + 0.5, A - 1, A - 1, A * 0.18); g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 1.5; g.stroke(); g.restore();
    }
    const tx = art ? PAD + A + 30 : PAD, tw = W - PAD - tx;
    const ts = square ? 34 : 38, as = square ? 28 : 31, mid = artY + A / 2;
    g.font = `600 ${ts}px ${FONT}`; setSpacing(g, -ts * 0.015); g.fillStyle = ink(1);
    g.fillText(ellipsis(g, song.title, tw), tx, mid - 6);
    g.font = `450 ${as}px ${FONT}`; setSpacing(g, -as * 0.005); g.fillStyle = ink(sc.dim);
    g.fillText(ellipsis(g, song.artist, tw), tx, mid + as + 6);
    setSpacing(g, 0);

    // ---- the words: one size for every chosen line, as large as fits, balanced rows, tight leading,
    // a little air between lyric lines so each reads as its own phrase; centred in the space, a touch high
    const maxW = W - PAD * 2, areaTop = markY + (story ? 110 : 80), areaBot = artY - (story ? 110 : 76), room = areaBot - areaTop;
    const one = chosen.length === 1 && chosen[0].length < 70;
    let size = story ? (one ? 138 : 112) : square ? (one ? 104 : 86) : (one ? 120 : 98), blocks = [], total = 0;
    const LEAD = 1.06, GAP = 0.3;
    const text = chosen.map(typeset);
    for (;;) {
      g.font = `640 ${size}px ${FONT}`; setSpacing(g, -size * 0.034);
      blocks = text.map((t) => wrap(g, t, maxW));
      total = blocks.reduce((a, rows) => a + rows.length * size * LEAD, 0) + size * GAP * (blocks.length - 1);
      const tooWide = text.some((t) => widest(g, t) > maxW);
      if ((total <= room && !tooWide) || size <= 40) break;
      size -= 3;
    }
    let y = areaTop + Math.max(0, (room - total) * 0.44) + size * 0.8;
    g.fillStyle = ink(1);
    if (look === 'aura') { g.shadowColor = 'rgba(0,0,0,.22)'; g.shadowBlur = 36; g.shadowOffsetY = 6; }
    blocks.forEach((rows, k) => {
      for (const row of rows) { g.fillText(row, PAD - size * 0.04, y); y += size * LEAD; }   // optical margin: big letters sit a hair left
      if (k < blocks.length - 1) y += size * GAP;
    });
    g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetY = 0;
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
