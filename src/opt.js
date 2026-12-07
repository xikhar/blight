// Optimised-asset switch, download progress and the shared texture / GLB fetch helpers.
//   public/opt/manifest.json (written by scripts/optimize/build.mjs) maps an original path to its optimised copy:
//   KTX2 textures + meshopt geometry for the GLBs, KTX2 / WebP for the loose textures, LOD files.
//   ?opt=0 (or a missing manifest / missing file) uses the originals, so they stay a working fallback.
import * as THREE from 'three';
import { urlParams } from './build.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';

const params = urlParams();
const base = import.meta.env.BASE_URL;
const abs = (p) => new URL(p, new URL(base, window.location.href)).href;

export const opt = { enabled: params.get('opt') !== '0', manifest: null };
export const optReady = (async () => {
  if (!opt.enabled) return null;
  try {
    const res = await fetch(abs('opt/manifest.json'), { cache: 'no-cache' });
    if (res.ok && (res.headers.get('content-type') || '').includes('json')) opt.manifest = await res.json();
  } catch {
    /* no optimised set: originals */
  }
  if (opt.manifest) progress.expected = (opt.manifest.totalMB || 0) * 1048576;
  return opt.manifest;
})();
/** Original path -> the path to load (call after `await optReady`). */
export const assetPath = (p) => opt.manifest?.files?.[p] ?? p;
export const isOptimised = (p) => !!opt.manifest?.files?.[p];

// ---- download progress (bytes of every fetch that goes through fetchBytes / loadTexture)
export const progress = {
  loaded: 0,
  total: 0, // sum of the Content-Lengths seen so far
  expected: 0, // from the manifest, so the bar does not jump as requests start
  stage: 'Loading',
  listeners: new Set(),
  get fraction() {
    const t = Math.max(this.total, this.expected);
    return t > 0 ? Math.min(this.loaded / t, 1) : 0;
  },
  emit() {
    for (const f of this.listeners) f(this);
  },
};

/** fetch -> ArrayBuffer with progress. Returns null on a missing file (Vite answers those with index.html + 200). */
export async function fetchBytes(url, { magic = null } = {}) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) return null;
  if (magic && (res.headers.get('content-type') || '').includes('text/html')) return null;
  const len = +res.headers.get('content-length') || 0;
  progress.total += len;
  let buf;
  if (res.body && len) {
    const out = new Uint8Array(len);
    const reader = res.body.getReader();
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > out.length) {
        // (a compressed transfer can be longer than its Content-Length: fall back to growing)
        const grown = new Uint8Array(Math.max(out.length * 2, at + value.length));
        grown.set(out.subarray(0, at));
        grown.set(value, at);
        at += value.length;
        const rest = [grown.subarray(0, at)];
        for (;;) {
          const r = await reader.read();
          if (r.done) break;
          rest.push(r.value);
          at += r.value.length;
        }
        const all = new Uint8Array(at);
        let o = 0;
        for (const c of rest) { all.set(c, o); o += c.length; }
        buf = all.buffer;
        break;
      }
      out.set(value, at);
      at += value.length;
      progress.loaded += value.length;
      progress.emit();
    }
    buf ||= at === out.length ? out.buffer : out.slice(0, at).buffer;
  } else {
    buf = await res.arrayBuffer();
    progress.loaded += len;
    progress.emit();
  }
  if (magic && (buf.byteLength < 12 || new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== magic)) return null;
  return buf;
}

// ---- one KTX2 loader (one transcoder worker pool) for every GLB and loose texture
let ktx2 = null;
export function sharedKTX2Loader(renderer) {
  if (!ktx2) {
    ktx2 = new KTX2Loader().setTranscoderPath(`${base}libs/basis/`).setWorkerLimit(Math.min(6, Math.max(2, (navigator.hardwareConcurrency || 4) - 2)));
    if (renderer) ktx2.detectSupport(renderer);
  }
  return ktx2;
}

/**
 * Loose texture by its ORIGINAL path ('tex/moss.png'): the optimised copy when the manifest has one (KTX2 is
 * pre-flipped and carries its mips), else the PNG through TextureLoader. sRGB unless `linear`.
 */
export async function loadTexture(path, { linear = false } = {}) {
  await optReady;
  const p = assetPath(path);
  let t = null;
  if (p.endsWith('.ktx2') && ktx2) {
    try {
      t = await ktx2.loadAsync(abs(p));
    } catch (e) {
      console.warn(`[opt] ${p} failed (${e.message}); using ${path}`);
    }
  }
  if (!t) t = await new THREE.TextureLoader().loadAsync(abs(p.endsWith('.ktx2') ? path : p));
  t.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  return t;
}

/** <img> by original path (for the textures that are processed in a canvas at load). */
export async function loadImageEl(path) {
  await optReady;
  const tryLoad = (src) =>
    new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error(`image ${src}`));
      img.src = src;
    });
  const p = assetPath(path);
  if (p !== path && !p.endsWith('.ktx2')) {
    try {
      return await tryLoad(abs(p));
    } catch {
      /* original below */
    }
  }
  return tryLoad(abs(path));
}
export { abs as absUrl };
