// Karaoke engine shared by the phone's Standby and the PC's Island (a classic script: window.LyricFX).
// The way Apple Music does it: ONE soft edge of light travels along the whole line, at the singer's pace inside each word
// and gliding through the spaces between them, so the line lights as one continuous sweep rather than word by word.
// The line is read as a single strip (row breaks removed); the edge's place on it is eased a touch so it never jerks.
// Each word span gets, every frame:
//   --x  where the edge is, in px from the word's left (the CSS draws a soft gradient around it; --f is the same as 0..1);
//   --a  how far the word has risen (0..1): it floats up smoothly as the light reaches it and stays up for the rest of
//        the line; the whole line settles back together when it ends (a CSS transition, see the styles);
//   --g  the glow of a held word ("Tooo Meeee"), easing in while it's held and fading after.
// Nothing changes in steps, so there is no stop-and-start between words.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };

  // Builds the line's words and when each is sung. nextT = when the next line starts (for lines without word timing).
  function build(line, nextT) {
    const t0 = line.t || 0;
    if (line.w && line.w.length) {
      const words = line.w.map((w) => ({ s: w.s, t: w.t, d: Math.max(0.05, w.d), sp: !!w.sp }));
      words.flat = !!line.guess;                                    // a phrase cut out of a line that had no word timing
      return words;
    }
    // Line-level timing only: spread the line over the time it is probably sung, by letters, at this song's own pace (see
    // pace), so the light stops where the singing does and doesn't creep on through the music after it.
    const parts = String(line.l || '').split(/\s+/).filter(Boolean);
    const total = letters(line.l);
    const end = line.until != null && (nextT == null || line.until < nextT) ? line.until : nextT;      // an empty timed row: singing stops there
    const gap = (end != null ? end - t0 : 6) - 0.12;
    const span = clamp(Math.min(gap * 0.96, total * (line.pace || 0.2)), 0.8, 12);
    let at = 0;
    const out = parts.map((p, i) => {
      const d = (p.length / total) * span, w = { s: p, t: t0 + at, d: Math.max(0.05, d), sp: i < parts.length - 1 };
      at += ((p.length + 1) / total) * span;
      return w;
    });
    out.flat = true;                                                // these times are a guess (see step)
    return out;
  }

  const letters = (l) => Math.max(1, String(l || '').split(/\s+/).filter(Boolean).reduce((n, p) => n + p.length + 1, -1));

  // How fast this song is sung, in seconds per letter. Line starts are all a line-timed song gives: where one line runs
  // straight into the next, the time between them is the singing; where music follows, it is longer. So the quicker
  // third of the lines tells the pace. (Measured on 161 songs with real word times: against one fixed pace, half as many
  // lines before an instrumental run more than a second long.)
  function pace(real) {
    const r = [];
    for (let i = 0; i + 1 < real.length; i++) { const x = (real[i + 1].t - real[i].t) / letters(real[i].l); if (x > 0.04 && x < 1.5) r.push(x); }
    if (r.length < 6) return 0.2;
    r.sort((a, b) => a - b);
    return clamp(r[Math.floor(r.length * 0.35)] * 1.1, 0.09, 0.22);
  }

  const ARABIC = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
  // What sits in brackets is a second voice (an echo, an ad-lib): it is shown small under the line and lit by its own
  // light, since it often overlaps the singer. Returns the line's main words and the bracketed ones.
  function voices(words) {
    const main = [], second = [];
    let depth = 0;
    for (const w of words) {
      const opens = (w.s.match(/[(（]/g) || []).length, closes = (w.s.match(/[)）]/g) || []).length;
      (depth > 0 || opens > 0 ? second : main).push(w);
      depth = Math.max(0, depth + opens - closes);
    }
    main.flat = second.flat = words.flat;
    return [main, second];
  }

  // Each word is its own box, and boxes are laid out left to right whatever is in them: a run of Arabic words would read
  // backwards. So a run is held together as one right-to-left stretch.
  function html(words) {
    return words.map((w, i) => {
      const held = clamp((w.d - 0.45) / 1.0), at = words.length > 1 ? i / (words.length - 1) : 0;
      const ar = ARABIC.test(w.s), first = ar && !(i > 0 && ARABIC.test(words[i - 1].s)), last = ar && !(i + 1 < words.length && ARABIC.test(words[i + 1].s));
      const span = `<span class="w${ar ? ' rtl' : ''}" data-i="${i}" style="--h:${held.toFixed(2)};--p:${at.toFixed(3)}">${esc(w.s)}</span>`;
      return `${first ? '<bdi dir="rtl">' : ''}${span}${last ? '</bdi>' : ''}${w.sp ? ' ' : ''}`;
    }).join('');
  }

  // The line as one strip: each word's start along it and its width, measured once (layout is stable while it's shown).
  function strip(spans) {
    if (spans._u && spans._u.n === spans.length) return spans._u;
    const fs = parseFloat(getComputedStyle(spans[0]).fontSize) || 20;
    let u = 0;
    const out = spans.map((s) => { const w = s.offsetWidth || fs * 0.5; const r = { u, w }; u += w + fs * 0.26; return r; });
    out.n = spans.length; out.soft = fs * 0.45; out.end = u;
    spans._u = out;
    return out;
  }

  // Where the edge should be at clock p: through a word at the singer's pace; across the space to the next word in
  // the last moment before it is sung (a long pause holds at the end of the word, it doesn't creep).
  function target(L, words, p) {
    if (!words.length || p < words[0].t) return L[0].u - L.soft * 2;
    let k = 0;
    while (k + 1 < words.length && words[k + 1].t <= p) k++;
    const w = words[k], end = w.t + w.d, a = L[k];
    if (p <= end) return a.u + a.w * clamp((p - w.t) / w.d);
    if (k + 1 >= words.length) return a.u + a.w + L.soft * 2.2;
    const nx = words[k + 1], lead = Math.min(0.28, nx.t - end);
    return a.u + a.w + (L[k + 1].u - (a.u + a.w)) * smooth((p - (nx.t - lead)) / lead);
  }

  function put(s, k, v, eps) { if (s[k] === v || (s[k] != null && Math.abs(s[k] - v) < eps)) return; s[k] = v; s.style.setProperty(k === '_x' ? '--x' : k === '_a' ? '--a' : k === '_g' ? '--g' : '--f', k === '_x' ? v.toFixed(1) : v.toFixed(3)); }

  // p = the song's clock for this line. Touches only what actually moved.
  function step(spans, words, p, wave) {
    if (!spans.length) return;
    if (window.LyricFX.motion === 'line' || (words.flat && !window.LyricFX.guess)) {
      // Whole lines only (chosen, or all we honestly know: no source timed this line's words): the sung line is simply lit, all of it at once. No word is lit, lifted or glowed on its own;
      // the line itself fades and settles in through its own transition (see the styles).
      for (const s of spans) {
        put(s, '_x', 1e4, 1); put(s, '_a', 0, 0.002); put(s, '_g', 0, 0.004);
        if (s._hot) { s._hot = false; s.classList.remove('hot'); }
      }
      return;
    }
    const L = strip(spans), now = performance.now();
    const goal = target(L, words, p);
    const dt = Math.min(0.1, (now - (spans._t || now)) / 1000); spans._t = now;
    // eased follow: rounds off the corners where the singer speeds up or slows down; a seek jumps straight there
    if (spans._U == null || Math.abs(goal - spans._U) > L.soft * 12) spans._U = goal;
    else spans._U += (goal - spans._U) * (1 - Math.exp(-dt / 0.035));
    const U = spans._U, soft = L.soft;
    for (let k = 0; k < spans.length; k++) {
      const s = spans[k], a = L[k], w = words[k];
      const x = U - a.u;                                            // the edge, in this word's own px
      put(s, '_x', clamp(x, -soft * 2, a.w + soft * 2), 0.4);
      let lift;
      if (wave) {
        // a long, soft wave that travels with the light: each word floats up as the edge nears it, peaks as it passes, and
        // eases most of the way back down behind it. Every part is a smoothstep, so there is no corner anywhere.
        const t = (U - (a.u + a.w / 2)) / wave;
        lift = smooth(clamp(t + 1)) * (1 - 0.6 * smooth(clamp(t / 1.4)));
      } else {
        // rises as the light reaches it (over about half a word, never quicker than a breath), then stays up
        const rise = clamp((x + soft) / Math.max(a.w * 0.6 + soft * 2, soft * 3));
        const q = rise - 1;                                         // a springy arrival: it overshoots a little, then settles
        lift = rise >= 1 ? 1 : 1 + 2.1 * q * q * q + 1.1 * q * q;
      }
      put(s, '_a', lift, 0.002);
      // glow only for words the singer really holds ("Youuuu"): it swells in while the note is held, and melts away after
      let g = 0;
      if (w.d >= 0.8) {
        const peak = 0.55 + 0.45 * clamp((w.d - 0.8) / 1.4);
        g = peak * smooth((p - w.t - 0.2) / Math.min(1.1, w.d * 0.6)) * (1 - smooth((p - (w.t + w.d)) / 0.7));
      }
      put(s, '_g', g, 0.004);
      const hot = g > 0.01;
      if (s._hot !== hot) { s._hot = hot; s.classList.toggle('hot', hot); }
    }
  }

  // Everything sung (1) or not yet (0): the lines either side of the current one, and after a seek.
  function settle(spans, v) {
    spans._U = null;
    for (const s of spans) {
      s._x = v ? 1e4 : -1e4; s._a = 0; s._g = 0;
      s.style.setProperty('--x', String(s._x));
      s.style.setProperty('--a', '0'); s.style.setProperty('--g', '0');
      if (s._hot) { s._hot = false; s.classList.remove('hot'); }
    }
  }

  // Which line is current: the last one that has started (a small lead so it lights as it begins).
  function index(lines, p) {
    let lo = 0, hi = lines.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if ((lines[m].t ?? 0) <= p) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }

  // The song's lines with the quiet stretches made explicit, the way Apple Music does it: wherever nobody is singing for a
  // few seconds (an intro, an instrumental break, the other singer's verse when the source only has one voice), a
  // "gap" entry sits in the list and is shown as three dots that fill in as the silence runs out.
  function prepare(src) {
    const endOf = (l) => (l.e != null ? l.e : l.t + clamp(String(l.l || '').length * 0.11 + 0.6, 1.4, 6));
    const real = src.filter((x) => x.l);
    const rate = pace(real);
    for (let k = 0; k < src.length; k++) {
      if (!src[k].l) continue;
      src[k].pace = rate;
      if (src[k + 1] && !src[k + 1].l) src[k].until = src[k + 1].t;
    }
    const out = [];
    const addGap = (t, e) => { if (e - t >= 3.2 && !(out.length && out[out.length - 1].gap)) out.push({ gap: true, t, e }); };
    if (real.length && real[0].t >= 5) addGap(0.5, real[0].t - 0.35);
    for (let k = 0; k < real.length; k++) {
      out.push(real[k]);
      const nx = real[k + 1];
      // With a real end time (word-timed lines) a few seconds of silence is a gap; with line times only, the end is a guess, so only a long wait is.
      if (nx && (real[k].e != null || nx.t - real[k].t >= 10)) addGap(endOf(real[k]) + 0.3, nx.t - 0.35);
    }
    return out;
  }

  // Three dots: they light one after another across the silence, breathe gently, then swell and melt away just before
  // singing resumes. Driven by the clock, so they never wander.
  function dots(p, g, pos) {
    const d = p._d || (p._d = [...p.querySelectorAll('i')]);
    const f = clamp((pos - g.t) / Math.max(0.5, g.e - g.t)), left = g.e - pos;
    let pop = 1, fade = 1;
    if (left < 0.55) { const q = smooth(1 - left / 0.55); pop = 1 + 0.4 * q; fade = 1 - q; }
    for (let k = 0; k < d.length; k++) {
      const v = smooth(f * 3 - k);
      d[k].style.opacity = (0.2 + 0.8 * v).toFixed(3);
      d[k].style.transform = `scale(${(0.78 + 0.22 * v).toFixed(3)})`;
    }
    p.style.setProperty('--gs', pop.toFixed(3));
    p.style.setProperty('--go', fade.toFixed(3));
  }

  // The lyric colour from a song's artwork: its dominant hue (colourful pixels vote, greys barely do), softened to a pastel
  // that stays easy to read on black. A grey or near-black cover returns '' so the lyrics keep their normal white.
  function tint(img) {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 24;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, 24, 24);
      const d = g.getImageData(0, 0, 24, 24).data, bins = Array.from({ length: 24 }, () => ({ w: 0, h: 0, s: 0 }));
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255, mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), v = mx - mn;
        if (mx < 0.2 || v < 0.12) continue;
        let h = mx === r ? ((gg - b) / v) % 6 : mx === gg ? (b - r) / v + 2 : (r - gg) / v + 4;
        h = (h * 60 + 360) % 360;
        const w = (v / mx) * (1 - Math.abs(mx - 0.6)), k = bins[Math.floor(h / 15) % 24];
        k.w += w; k.h += h * w; k.s += (v / mx) * w;
      }
      let best = null;
      for (const k of bins) if (!best || k.w > best.w) best = k;
      if (!best || best.w < 1.2) return '';
      return `hsl(${Math.round(best.h / best.w)} ${Math.round(Math.max(38, Math.min(72, (best.s / best.w) * 100)))}% 85%)`;
    } catch { return ''; }                                          // a cover the browser won't let us read: plain white
  }

  // Mild colours that sit well on black, for people who'd rather pick one than follow the cover.
  const TINTS = { cream: '#f1f0eb', warm: '#ffd2b5', cool: '#bcdcff' };

  window.LyricFX = { guess: true, motion: 'sweep',   // 'line' (the phone): whole lines only; 'sweep' (the PC island): the light follows the singer through the line
    build, voices, html, step, settle, index, esc, prepare, dots, tint, TINTS };
})();
