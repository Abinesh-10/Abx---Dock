// Karaoke engine shared by the phone's Standby and the PC's Island (a classic script: window.LyricFX).
// A line is a row of word spans. Each span gets two numbers every frame, straight from the song's clock:
//   --f  how much of the word has been sung (0..1): a soft edge sweeps through it at the singer's pace, so a word the
//        singer holds ("Tooo Meeee") fills slowly and one spoken fast fills quickly, with no steps in between;
//   --a  how "alive" the word is (rises as it starts, falls after it ends): drives the lift and glow, bigger the longer
//        the word is held.
// Nothing here uses CSS transitions, so there is no stop-and-start between words.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };

  // Builds the line's words and when each is sung. nextT = when the next line starts (for lines without word timing).
  function build(line, nextT) {
    const t0 = line.t || 0;
    if (line.w && line.w.length) {
      const words = line.w.map((w) => ({ s: w.s, t: w.t, d: Math.max(0.05, w.d), sp: !!w.sp }));
      return words;
    }
    // Line-level timing only: spread the line over the time it is probably sung, by letters. No pauses invented inside it.
    const parts = String(line.l || '').split(/\s+/).filter(Boolean);
    const total = Math.max(1, parts.reduce((n, p) => n + p.length + 1, -1));
    const gap = (nextT != null ? nextT - t0 : 6) - 0.12;
    const span = clamp(Math.min(gap * 0.94, total * 0.2), 0.8, 12);
    let at = 0;
    return parts.map((p, i) => {
      const d = (p.length / total) * span, w = { s: p, t: t0 + at, d: Math.max(0.05, d), sp: i < parts.length - 1 };
      at += ((p.length + 1) / total) * span;
      return w;
    });
  }

  function html(words) {
    return words.map((w, i) => {
      const held = clamp((w.d - 0.45) / 1.0);
      return `<span class="w" data-i="${i}" style="--h:${held.toFixed(2)}">${esc(w.s)}</span>${w.sp ? ' ' : ''}`;
    }).join('');
  }

  // p = the song's clock for this line. Touches only words whose numbers actually moved.
  function step(spans, words, p) {
    for (let k = 0; k < spans.length; k++) {
      const w = words[k], s = spans[k];
      let f, a = 0;
      if (p <= w.t - 0.3) {
        // A word still far in the future: untouched unless a seek left it lit.
        if (s._f === 0 && s._a === 0) continue;
        f = 0;
      } else if (p >= w.t + w.d + 0.5) {
        if (s._f === 1 && s._a === 0) continue;
        f = 1;
      } else {
        f = clamp((p - w.t) / w.d);
        a = smooth((p - w.t + 0.06) / 0.16) * (1 - smooth((p - (w.t + w.d)) / 0.36));
      }
      if (s._f !== f && (Math.abs(f - (s._f ?? -1)) > 0.0015 || f === 0 || f === 1)) { s._f = f; s.style.setProperty('--f', f.toFixed(4)); }
      if (s._a !== a && (Math.abs(a - (s._a ?? -1)) > 0.004 || a === 0)) {
        s._a = a; s.style.setProperty('--a', a.toFixed(3));
        const hot = a > 0.01;
        if (s._hot !== hot) { s._hot = hot; s.classList.toggle('hot', hot); }
      }
    }
  }

  // Everything sung (1) or not yet (0): used for the lines either side of the current one, and after a seek.
  function settle(spans, v) {
    for (const s of spans) {
      s._f = v; s._a = 0;
      s.style.setProperty('--f', String(v)); s.style.setProperty('--a', '0');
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

  window.LyricFX = { build, html, step, settle, index, esc, prepare, dots };
})();
