// GLB loading with Draco / KTX2 / Meshopt decoders and automatic placeholder fallback.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { optReady, assetPath, fetchBytes, sharedKTX2Loader } from './opt.js';

const base = import.meta.env.BASE_URL;

let draco = null;
export function createGLTFLoader(renderer) {
  // one Draco loader and one KTX2 transcoder pool for every GLB (character, variants, world, LODs)
  draco ||= new DRACOLoader().setDecoderPath(`${base}libs/draco/`);
  return new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(sharedKTX2Loader(renderer)).setMeshoptDecoder(MeshoptDecoder);
}

/** Fetch a GLB and verify the magic bytes (Vite answers missing files with index.html + 200). */
async function fetchGlb(url) {
  const buf = await fetchBytes(url, { magic: 'glTF' });
  if (!buf) throw new Error('not a GLB (missing file?)');
  return buf;
}

/**
 * Shader-safety net for any asset: a tangent that is zero-length, non-finite or parallel to the normal makes
 * normalize() return NaN in the normal-mapping code, and one NaN pixel is all the bloom chain needs to black out a
 * frame. Such tangents are rebuilt perpendicular to the normal. Returns the number of vertices repaired
 * (0 for the shipped knight.glb - the export pipeline already guarantees clean frames; see 30_validate.py).
 */
export function repairTangents(root) {
  let fixed = 0;
  root.traverse((o) => {
    const g = o.isMesh && o.geometry;
    const t = g && g.attributes.tangent;
    const n = g && g.attributes.normal;
    if (!t || !n) return;
    let dirty = false;
    for (let i = 0; i < t.count; i++) {
      const tx = t.getX(i), ty = t.getY(i), tz = t.getZ(i), tw = t.getW(i);
      let nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i);
      const tl = Math.hypot(tx, ty, tz);
      const nl = Math.hypot(nx, ny, nz);
      if (!(nl > 1e-6)) continue; // no usable normal either: nothing to build a frame from
      const dot = (tx * nx + ty * ny + tz * nz) / (tl * nl);
      if (tl > 1e-3 && Number.isFinite(tl) && Math.abs(dot) < 0.98 && Math.abs(Math.abs(tw) - 1) < 1e-3) continue;
      nx /= nl; ny /= nl; nz /= nl;
      // keep whatever direction survives projecting onto the tangent plane, else any axis not along the normal
      let x = tx - dot * tl * nx, y = ty - dot * tl * ny, z = tz - dot * tl * nz;
      let l = Math.hypot(x, y, z);
      if (!(l > 1e-3) || !Number.isFinite(l)) {
        const ex = Math.abs(ny) < 0.9 ? 0 : 1, ey = Math.abs(ny) < 0.9 ? 1 : 0;
        x = ny * 0 - nz * ey; y = nz * ex - nx * 0; z = nx * ey - ny * ex;
        l = Math.hypot(x, y, z);
      }
      t.setXYZW(i, x / l, y / l, z / l, tw < 0 ? -1 : 1);
      dirty = true;
      fixed++;
    }
    if (dirty) t.needsUpdate = true;
  });
  return fixed;
}

/**
 * Tries config.asset, falls back to config.placeholder.
 * Returns { gltf, assetConfig, usingPlaceholder, url, reason }.
 */
export async function loadCharacter(renderer, config) {
  const loader = createGLTFLoader(renderer);
  await optReady;
  // the optimised copy first (KTX2 + meshopt, see scripts/optimize/build.mjs), then the original, then the placeholder
  const optUrl = assetPath(config.asset.url);
  const attempts = [
    ...(optUrl !== config.asset.url ? [{ cfg: { ...config.asset, url: optUrl }, placeholder: false }] : []),
    { cfg: config.asset, placeholder: false },
    { cfg: config.placeholder, placeholder: true },
  ];
  let reason = null;
  for (const { cfg, placeholder } of attempts) {
    const url = new URL(cfg.url, new URL(base, window.location.href)).href;
    try {
      const buf = await fetchGlb(url);
      const gltf = await loader.parseAsync(buf, THREE.LoaderUtils.extractUrlBase(url));
      // optional sidecar with authored root motion / clip speeds
      let animData = null;
      if (cfg.animDataUrl) {
        try {
          const res = await fetch(new URL(cfg.animDataUrl, new URL(base, window.location.href)).href, { cache: 'no-cache' });
          if (res.ok && (res.headers.get('content-type') || '').includes('json')) animData = await res.json();
        } catch (e) {
          console.info(`[loader] no animation sidecar (${cfg.animDataUrl}): ${e.message}`);
        }
      }
      // optimised files: the cloth meshes carry their authored index order (see scripts/optimize/build.mjs)
      gltf.scene.traverse((o) => {
        const idx = o.isMesh && o.geometry.userData?.originalIndex;
        if (Array.isArray(idx) && o.geometry.index && idx.length === o.geometry.index.count) {
          o.geometry.setIndex(idx);
          delete o.geometry.userData.originalIndex;
        }
      });
      const tangentRepairs = cfg.repairTangents === false ? 0 : repairTangents(gltf.scene);
      if (tangentRepairs) console.info(`[loader] repaired ${tangentRepairs} degenerate tangent frame(s) in ${cfg.url}`);
      return { gltf, animData, assetConfig: cfg, usingPlaceholder: placeholder, url: cfg.url, reason, tangentRepairs };
    } catch (e) {
      reason = `${cfg.url}: ${e.message}`;
      if (placeholder) throw new Error(`No character could be loaded (${reason})`);
      console.info(`[loader] ${reason} -> falling back to placeholder`);
    }
  }
  throw new Error('unreachable');
}
