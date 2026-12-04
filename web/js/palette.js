// Colours for the lyric text and the visuals. A colour is picked freely (a hue and how strong it is), taken from the
// song's cover, or left to follow the cover by itself.
export const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return `${n >> 16},${(n >> 8) & 255},${n & 255}`; };

// The picker's two bars: hue 0..359, and t 0..1 from soft to strong. Lyrics stay light enough to read; visuals go deeper.
const RANGE = { lyric: { s: [0.5, 1], l: [0.9, 0.62] }, bass: { s: [0.55, 1], l: [0.74, 0.52] } };
const mixed = ([a, b], t) => a + (b - a) * t;
export function pickColour(kind, h, t) {
  const s = mixed(RANGE[kind].s, t), l = mixed(RANGE[kind].l, t), a = s * Math.min(l, 1 - l);
  const k = (n) => { const q = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(q - 3, 9 - q, 1)))).toString(16).padStart(2, '0'); };
  return `#${k(0)}${k(8)}${k(4)}`;
}
// where a colour sits on the two bars
export function placeOf(kind, hex) {
  const [r, g, b] = rgbOf(/^#[0-9a-f]{6}$/i.test(hex) ? hex : '#8fb8ff').split(',').map((v) => v / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
  const h = !d ? 215 : (mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  const [a, z] = RANGE[kind].l;
  return { h: Math.round((h + 360) % 360), t: Math.max(0, Math.min(1, (l - a) / (z - a))) };
}

// Mild three-stop gradients for the lyrics: the colour runs along each line, left to right. Stored as "g:<name>".
export const GRADS = [
  ['Dusk', ['#ffc3d0', '#d6c8ff', '#bcdcff']],
  ['Sunrise', ['#ffd2b5', '#ffc3d0', '#d6c8ff']],
  ['Lagoon', ['#bcdcff', '#a9e4e0', '#bdeed3']],
  ['Meadow', ['#bdeed3', '#ecdcb8', '#ffd2b5']],
  ['Orchid', ['#d6c8ff', '#ffc3d0', '#ffd2b5']],
  ['Opal', ['#f1f0eb', '#bcdcff', '#d6c8ff']],
];
export const gradOf = (v) => (typeof v === 'string' && v.startsWith('g:') ? GRADS.find((g) => g[0] === v.slice(2)) : null);
// The visual styles
export const BASS_STYLES = [['silk', 'Silk'], ['pulse', 'Pulse'], ['embers', 'Embers'], ['quake', 'Quake']];
