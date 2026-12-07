// Procedural VFX textures (canvas, built once at start-up; no asset files).
//   puffAtlas   2 x 2: [smoke puff A, smoke puff B, soft glow, flame lick]      white RGB, coverage in alpha
//   sparkAtlas  2 x 2: [streak, ring, star flare, ember dot]
//   noise       tiling value-noise fbm in R (G = a second octave set), repeat wrap
//   crack       radial crack mask in R (lines), G = soft radial falloff
import * as THREE from 'three';

const hash = (x, y, s) => {
  const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return v - Math.floor(v);
};
function vnoise(x, y, s, period) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const w = (a) => ((a % period) + period) % period;
  const a = hash(w(xi), w(yi), s), b = hash(w(xi + 1), w(yi), s), c = hash(w(xi), w(yi + 1), s), d = hash(w(xi + 1), w(yi + 1), s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, s, period, oct = 4) {
  let a = 0.5, f = 1, sum = 0, n = 0;
  for (let i = 0; i < oct; i++) { sum += a * vnoise(x * f, y * f, s + i * 7, period * f); n += a; a *= 0.5; f *= 2; }
  return sum / n;
}
const canvas = (w, h = w) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const sstep = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

export function makeNoise(size = 128) {
  const c = canvas(size), g = c.getContext('2d'), im = g.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    im.data[i] = 255 * fbm((x / size) * 6, (y / size) * 6, 1, 6, 4);
    im.data[i + 1] = 255 * fbm((x / size) * 12, (y / size) * 12, 9, 12, 3);
    im.data[i + 2] = 255 * vnoise((x / size) * 32, (y / size) * 32, 5, 32);
    im.data[i + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

export function makePuffAtlas(cell = 128) {
  const c = canvas(cell * 2), g = c.getContext('2d'), im = g.createImageData(cell * 2, cell * 2);
  for (let f = 0; f < 4; f++) {
    const ox = (f % 2) * cell, oy = Math.floor(f / 2) * cell;
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      const u = (x + 0.5) / cell * 2 - 1, v = (y + 0.5) / cell * 2 - 1, r = Math.hypot(u, v);
      let a = 0;
      if (f < 2) { // wispy puff: fbm eroding a soft disc
        const n = fbm(u * 2.2 + 5 + f * 13, v * 2.2 + 3, 20 + f * 11, 64, 5);
        a = sstep(1.0, 0.15, r + (n - 0.5) * 0.9) * (0.55 + 0.45 * n);
      } else if (f === 2) a = Math.pow(Math.max(1 - r, 0), 2.2); // soft glow
      else { // flame lick: a tongue, wide at the bottom (v = +1 is the bottom row of the cell), eroded by noise
        const h = 1 - (v + 1) / 2; // 0 bottom .. 1 top
        const w = 0.5 * (1 - h) ** 1.15 + 0.03;
        const n = fbm(u * 3.0 + 2, v * 3.0 + 8, 40, 64, 4);
        const lean = (n - 0.5) * 0.9 * h + Math.sin(h * 5.0) * 0.12 * h;
        a = sstep(w, w * 0.15, Math.abs(u + lean)) * sstep(0, 0.1, h) * sstep(1, 0.4, h + (n - 0.5) * 0.7) * (1 - 0.55 * h);
      }
      const i = ((oy + y) * cell * 2 + ox + x) * 4;
      im.data[i] = im.data[i + 1] = im.data[i + 2] = 255;
      im.data[i + 3] = 255 * Math.min(Math.max(a, 0), 1) * sstep(1.0, 0.88, Math.max(Math.abs(u), Math.abs(v)));
    }
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.premultiplyAlpha = false;
  return t;
}

export function makeSparkAtlas(cell = 64) {
  const c = canvas(cell * 2), g = c.getContext('2d'), im = g.createImageData(cell * 2, cell * 2);
  for (let f = 0; f < 4; f++) {
    const ox = (f % 2) * cell, oy = Math.floor(f / 2) * cell;
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      const u = (x + 0.5) / cell * 2 - 1, v = (y + 0.5) / cell * 2 - 1, r = Math.hypot(u, v);
      let a = 0;
      if (f === 0) a = Math.pow(Math.max(1 - Math.abs(u), 0), 3) * sstep(1, 0.2, Math.abs(v)) * (0.55 + 0.45 * sstep(-1, 0.6, -v)); // streak: bright head, thin tail
      else if (f === 1) a = Math.exp(-(((r - 0.78) / 0.07) ** 2)) + 0.25 * Math.exp(-(((r - 0.74) / 0.2) ** 2)); // ring
      else if (f === 2) { // star flare: core + 4 thin rays + 4 faint diagonals
        const ray = (p, q, w) => Math.exp(-Math.abs(p) / w) * Math.pow(Math.max(1 - Math.abs(q), 0), 2.5);
        const d1 = (u + v) * 0.7071, d2 = (u - v) * 0.7071;
        a = Math.pow(Math.max(1 - r, 0), 3) * 1.2 + ray(u, v, 0.035) + ray(v, u, 0.035) + 0.35 * (ray(d1, d2 * 1.5, 0.03) + ray(d2, d1 * 1.5, 0.03));
      } else a = Math.pow(Math.max(1 - r, 0), 1.6) * 1.3; // ember dot
      const i = ((oy + y) * cell * 2 + ox + x) * 4;
      im.data[i] = im.data[i + 1] = im.data[i + 2] = 255;
      im.data[i + 3] = 255 * Math.min(Math.max(a, 0), 1) * sstep(1.0, 0.9, Math.max(Math.abs(u), Math.abs(v)));
    }
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/** Radial cracks: R = crack lines, G = fine secondary cracks, B = soft radial falloff. */
export function makeCrack(size = 256) {
  const c = canvas(size), g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = 'lighter';
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const branch = (x, y, ang, len, w, col, depth) => {
    g.strokeStyle = col; g.lineCap = 'round';
    let px = x, py = y;
    const steps = Math.max(3, Math.round(len / 9));
    for (let i = 0; i < steps; i++) {
      ang += (rnd() - 0.5) * 0.75;
      const nx = px + Math.cos(ang) * (len / steps), ny = py + Math.sin(ang) * (len / steps);
      g.lineWidth = Math.max(w * (1 - i / steps), 0.6);
      g.beginPath(); g.moveTo(px, py); g.lineTo(nx, ny); g.stroke();
      px = nx; py = ny;
      if (depth > 0 && rnd() < 0.3) branch(px, py, ang + (rnd() < 0.5 ? 1 : -1) * (0.5 + rnd() * 0.6), len * (0.35 + rnd() * 0.3) * (1 - i / steps), w * 0.6, depth > 1 ? col : '#003000', depth - 1);
    }
  };
  const n = 11;
  for (let i = 0; i < n; i++) branch(size / 2, size / 2, (i / n) * Math.PI * 2 + rnd() * 0.4, size * (0.3 + rnd() * 0.17), 4.2, '#ff0000', 2);
  // concentric shards near the centre
  for (let i = 0; i < 16; i++) { const a = rnd() * 6.283, r = size * (0.07 + rnd() * 0.2); branch(size / 2 + Math.cos(a) * r, size / 2 + Math.sin(a) * r, a + 1.57 + (rnd() - 0.5), size * 0.09, 1.8, '#005000', 0); }
  const im = g.getImageData(0, 0, size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size * 2 - 1, v = (y + 0.5) / size * 2 - 1;
    im.data[(y * size + x) * 4 + 2] = 255 * Math.pow(Math.max(1 - Math.hypot(u, v), 0), 1.4);
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  return t;
}
