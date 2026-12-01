// Colours for the lyric text and the bass line: soft tones that sit quietly on black, and strong ones that stand out.
export const SOFT = [
  ['Cream', '#f1f0eb'], ['Peach', '#ffd2b5'], ['Rose', '#ffc3d0'], ['Lilac', '#d6c8ff'],
  ['Sky', '#bcdcff'], ['Mint', '#bdeed3'], ['Sand', '#ecdcb8'],
];
export const STRONG = [
  ['Red', '#ff453a'], ['Orange', '#ff9f0a'], ['Yellow', '#ffd60a'], ['Green', '#30d158'],
  ['Cyan', '#40c8e0'], ['Blue', '#0a84ff'], ['Purple', '#bf5af2'], ['Pink', '#ff375f'],
];
export const nameOf = (hex) => [...SOFT.map((c) => [...c, 'soft']), ...STRONG.map((c) => [...c, 'strong'])].find((c) => c[1] === hex);
export const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return `${n >> 16},${(n >> 8) & 255},${n & 255}`; };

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
// The four bass styles
export const BASS_STYLES = [['corners', 'Corners'], ['halo', 'Halo'], ['waves', 'Waves'], ['aurora', 'Aurora']];
