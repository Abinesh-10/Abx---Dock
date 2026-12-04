// A QR code for the install link, made here so nothing is fetched and no library is carried. Only what a short web
// address needs: byte mode, error level M, sizes 1 to 5 (up to 84 characters).
(() => {
// data codewords, error codewords per block, blocks
const SIZES = [[16, 10, 1], [28, 16, 1], [44, 26, 1], [64, 18, 2], [86, 24, 2]];

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = (x << 1) ^ (x & 128 ? 0x11d : 0); }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

// Reed-Solomon: the remainder of data divided by the generator polynomial
function correction(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) gen = [...gen, 0].map((c, k) => c ^ (k ? mul(gen[k - 1], EXP[i]) : 0));
  const rem = new Array(n).fill(0);
  for (const byte of data) {
    const f = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < n; i++) rem[i] ^= mul(gen[i + 1], f);
  }
  return rem;
}

function codewords(bytes, [total, ec, blocks]) {
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 236; data.length < total; pad ^= 236 ^ 17) data.push(pad);
  const per = total / blocks, split = [], checks = [];
  for (let b = 0; b < blocks; b++) { split.push(data.slice(b * per, (b + 1) * per)); checks.push(correction(split[b], ec)); }
  const out = [];
  for (let i = 0; i < per; i++) split.forEach((s) => out.push(s[i]));
  for (let i = 0; i < ec; i++) checks.forEach((s) => out.push(s[i]));
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

// how hard a pattern is to read: long runs, solid squares, shapes like the finders, and too much of one colour
function penalty(m) {
  const n = m.length;
  let p = 0, dark = 0;
  for (const rows of [m, m[0].map((_, x) => m.map((r) => r[x]))]) {
    for (const row of rows) {
      let run = 1;
      for (let i = 1; i <= n; i++) {
        if (i < n && row[i] === row[i - 1]) run++;
        else { if (run >= 5) p += run - 2; run = 1; }
      }
      const s = row.join('');
      for (const shape of ['10111010000', '00001011101']) for (let at = s.indexOf(shape); at >= 0; at = s.indexOf(shape, at + 1)) p += 40;
    }
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    dark += m[y][x];
    if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

/** The squares of the code for `text`: rows of 0 and 1, or null when it is too long. */
function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const v = SIZES.findIndex(([total]) => bytes.length + 2 <= total);
  if (v < 0) return null;
  const n = 21 + v * 4;
  const m = Array.from({ length: n }, () => new Array(n).fill(0));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < n && y < n) { m[y][x] = on ? 1 : 0; fixed[y][x] = true; } };
  const eye = (cx, cy, r) => { for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, r === 4 ? d !== 2 && d !== 4 : d !== 1); } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  eye(3, 3, 4); eye(n - 4, 3, 4); eye(3, n - 4, 4);
  if (v > 0) eye(n - 7, n - 7, 2);
  const format = (mask) => {
    let rem = mask;                                                     // level M is 00, so only the mask is in the data
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412, bit = (i) => (f >> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, 1);
  };
  format(0);                                                            // holds the places while the data goes in
  const words = codewords(bytes, SIZES[v]);
  let k = 0;
  for (let right = n - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) {
      const y = up ? n - 1 - i : i;
      for (const x of [right, right - 1]) if (!fixed[y][x]) { m[y][x] = k < words.length * 8 ? (words[k >> 3] >> (7 - (k & 7))) & 1 : 0; k++; }
    }
  }
  let best = null, score = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    format(mask);
    const t = m.map((row, y) => row.map((c, x) => (!fixed[y][x] && MASKS[mask](x, y) ? c ^ 1 : c)));
    const s = penalty(t);
    if (s < score) { score = s; best = t; }
  }
  return best;
}

/** The code as an SVG: dark squares on nothing, so the card behind it gives the light background and quiet edge. */
function qrSvg(text) {
  const m = qrMatrix(text);
  if (!m) return '';
  let d = '';
  m.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x} ${y}h1v1h-1z`; }));
  return `<svg viewBox="0 0 ${m.length} ${m.length}" shape-rendering="crispEdges" role="img" aria-label="QR code for ${text.replace(/[&<>"]/g, '')}"><path d="${d}" fill="#0b0b0a"/></svg>`;
}

Object.assign(globalThis, { qrMatrix, qrSvg });
})();
