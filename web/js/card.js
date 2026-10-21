// Lyric share card (a classic script shared by the phone and the island: window.LyricCard).
// A 1080x1350 picture of one line of a song: the cover as a soft colour wash, the cover and title up top, the chosen
// line large with the lines either side of it faint, and a quiet AbxDock mark. Drawn on a canvas, nothing leaves the device.
(() => {
  const W = 1080, H = 1350, PAD = 96;
  const FONT = '"Inter Display", Inter, system-ui, -apple-system, "Segoe UI", sans-serif';

  const load = (src) => new Promise((res) => {
    if (!src) return res(null);
    const i = new Image();
    i.onload = () => res(i); i.onerror = () => res(null);
    i.src = src;
  });

  // The cover's dominant hue and how colourful it is (grey covers give s = 0).
  function hueOf(img) {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 24;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, 24, 24);
      const d = g.getImageData(0, 0, 24, 24).data, bins = Array.from({ length: 24 }, () => ({ w: 0, h: 0, s: 0 }));
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255, mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), v = mx - mn;
        if (mx < 0.2 || v < 0.1) continue;
        let h = mx === r ? ((gg - b) / v) % 6 : mx === gg ? (b - r) / v + 2 : (r - gg) / v + 4;
        h = (h * 60 + 360) % 360;
        const w = (v / mx) * (1 - Math.abs(mx - 0.6)), k = bins[Math.floor(h / 15) % 24];
        k.w += w; k.h += h * w; k.s += (v / mx) * w;
      }
      const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
      return best.w < 1 ? { h: 220, s: 0 } : { h: best.h / best.w, s: Math.min(0.8, best.s / best.w) };
    } catch { return { h: 220, s: 0 }; }
  }

  function round(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }

  // Wrap text to a width; returns the lines.
  function wrap(g, text, maxW) {
    const words = text.split(/\s+/), out = [];
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (g.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t;
    }
    if (line) out.push(line);
    return out;
  }

  /**
   * lines: [{ l: "text" }, ...] (real lines only), i: the chosen one, meta: { title, artist, artUrl }, look: 'cover' | 'dark' | 'light'
   * Returns a PNG Blob.
   */
  async function render(lines, i, meta, look = 'cover') {
    try { await Promise.all([document.fonts.load(`700 80px ${FONT}`), document.fonts.load(`600 40px ${FONT}`)]); } catch {}
    const art = await load(meta.artUrl);
    const { h, s } = art ? hueOf(art) : { h: 220, s: 0 };
    const light = look === 'light';
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');

    // ---- background
    const bg = g.createLinearGradient(0, 0, W * 0.6, H);
    if (look === 'dark' || !art) { bg.addColorStop(0, '#1c1c1e'); bg.addColorStop(1, '#050505'); }
    else if (light) { bg.addColorStop(0, `hsl(${h} ${Math.round(30 + s * 40)}% 94%)`); bg.addColorStop(1, `hsl(${h} ${Math.round(25 + s * 40)}% 82%)`); }
    else { bg.addColorStop(0, `hsl(${h} ${Math.round(25 + s * 55)}% 30%)`); bg.addColorStop(0.55, `hsl(${h} ${Math.round(20 + s * 45)}% 13%)`); bg.addColorStop(1, '#060606'); }
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    if (art && look === 'cover') {                    // the cover itself, blurred into the colour
      g.save(); g.globalAlpha = 0.5; g.filter = 'blur(70px) saturate(1.4)';
      const k = Math.max(W / art.width, H / art.height) * 1.25;
      g.drawImage(art, (W - art.width * k) / 2, (H - art.height * k) / 2 - 120, art.width * k, art.height * k);
      g.restore();
      const shade = g.createLinearGradient(0, 0, 0, H);
      shade.addColorStop(0, 'rgba(0,0,0,.05)'); shade.addColorStop(0.5, 'rgba(0,0,0,.28)'); shade.addColorStop(1, 'rgba(0,0,0,.72)');
      g.fillStyle = shade; g.fillRect(0, 0, W, H);
    }
    const ink = light ? '#111' : '#fff';
    const alpha = (a) => (light ? `rgba(17,17,17,${a})` : `rgba(255,255,255,${a})`);

    // ---- cover and title
    const S0 = 176;
    if (art) {
      g.save(); g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 50; g.shadowOffsetY = 18;
      round(g, PAD, PAD, S0, S0, 34); g.fillStyle = '#000'; g.fill(); g.restore();
      g.save(); round(g, PAD, PAD, S0, S0, 34); g.clip();
      const k = Math.max(S0 / art.width, S0 / art.height);
      g.drawImage(art, PAD + (S0 - art.width * k) / 2, PAD + (S0 - art.height * k) / 2, art.width * k, art.height * k);
      g.restore();
    }
    const tx = art ? PAD + S0 + 40 : PAD, tw = W - PAD - tx;
    g.textBaseline = 'alphabetic'; g.fillStyle = ink;
    g.font = `700 50px ${FONT}`;
    let title = meta.title || '';
    while (g.measureText(title).width > tw && title.length > 3) title = title.slice(0, -2);
    if (title !== (meta.title || '')) title = title.trimEnd() + '…';
    g.fillText(title, tx, PAD + 84);
    g.font = `500 38px ${FONT}`; g.fillStyle = alpha(0.62);
    let artist = meta.artist || '';
    while (g.measureText(artist).width > tw && artist.length > 3) artist = artist.slice(0, -2);
    if (artist !== (meta.artist || '')) artist = artist.trimEnd() + '…';
    g.fillText(artist, tx, PAD + 140);

    // ---- the lines: the chosen one large, one or two either side faint, all set as a block centred in the middle
    const pick = [];
    for (let d = -2; d <= 2; d++) { const L = lines[i + d]; if (L && L.l) pick.push({ d, text: L.l.trim() }); }
    const top = PAD + S0 + 80, bottom = H - 190, room = bottom - top;
    let big = 84, blocks;
    for (;;) {                                         // shrink until the whole block fits
      blocks = pick.map((p) => {
        const size = p.d === 0 ? big : Math.round(big * 0.66);
        g.font = `700 ${size}px ${FONT}`;
        return { ...p, size, rows: wrap(g, p.text, W - PAD * 2), gap: p.d === 0 ? 0.28 : 0.22 };
      });
      const total = blocks.reduce((a, b) => a + b.rows.length * b.size * 1.14 + b.size * b.gap, 0);
      if (total <= room || big <= 44) break;
      big -= 4;
    }
    const total = blocks.reduce((a, b) => a + b.rows.length * b.size * 1.14 + b.size * b.gap, 0);
    let y = top + Math.max(0, (room - total) / 2);
    for (const b of blocks) {
      g.font = `700 ${b.size}px ${FONT}`;
      g.fillStyle = b.d === 0 ? ink : alpha(0.3);
      for (const row of b.rows) { y += b.size * 1.14; g.fillText(row, PAD, y - b.size * 0.14); }
      y += b.size * b.gap;
    }

    // ---- the mark
    g.font = `600 26px ${FONT}`; g.fillStyle = alpha(0.5);
    try { g.letterSpacing = '6px'; } catch {}
    g.fillText('ABXDOCK', PAD + 60, H - PAD + 10);
    try { g.letterSpacing = '0px'; } catch {}
    const sq = (x, c) => { g.fillStyle = c; round(g, x, H - PAD - 18, 12, 12, 3); g.fill(); };
    sq(PAD, alpha(0.5)); sq(PAD + 18, `hsl(${s ? h : 18} 90% 58%)`); sq(PAD + 36, alpha(0.5));

    return new Promise((res) => cv.toBlob((b) => res(b), 'image/png'));
  }

  const toDataUrl = (blob) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
  window.LyricCard = { render, toDataUrl, W, H };
})();
