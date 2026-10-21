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
