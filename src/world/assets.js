// World asset loader: for every id in the layout, public/assets/<id>.glb when it exists, otherwise a grey
// stand-in of the manifest size. Every id becomes one InstancedMesh per GLB mesh (or one for the stand-in),
// so repeats cost no extra draw calls and the scene upgrades by itself as GLBs land (reload the page).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createGLTFLoader } from '../loader.js';
import { optReady, assetPath, fetchBytes } from '../opt.js';
import { MANIFEST, PLACEMENTS } from './layout.js';
import ATMOS from './settings.js';

// Shared by every world asset material:
//   - a ground-contact gradient (bases darker, as if damp and occluded)
//   - a dithered see-through hole between the camera and the knight when the camera is forced close behind an occluder
//   - the LOOK pass (soulslike_design.md 5.3 / 5.4), all in world space so no UVs are needed and repeats of one GLB
//     never look alike: macro hue/value variation (cool blue-grey <-> warm buff), a triplanar detail map (albedo
//     x2 and a bump from the same read, faded out by ~24 m), damp streaks down the walls (darker and smoother),
//     moss on up-facing stone and along the lowest metre, ochre lichen, soot above every fire, rust on iron.
export const seeThrough = { uSeeTarget: { value: new THREE.Vector3() }, uSeeAmt: { value: 0 } };
export const MAX_SOOT_FIRES = 14;
export const worldLook = {
  tWDetail: { value: null }, // grey tiling stone (ground.js stone map), read triplanar at 1.1 m per repeat
  tWMoss: { value: null }, // tex/moss.png
  uWFires: { value: Array.from({ length: MAX_SOOT_FIRES }, () => new THREE.Vector4(0, -999, 0, 0)) }, // xyz + soot radius
};
const LOOK_GLSL = `
  uniform vec3 uSeeTarget; uniform float uSeeAmt;
  uniform sampler2D tWDetail; uniform sampler2D tWMoss; uniform vec4 uWFires[${MAX_SOOT_FIRES}];
  float wDet; float wWet; float wFade;
  float wHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float wNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x), mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x), f.y); }
  vec3 wTri(sampler2D t, vec3 p, vec3 w){ return texture2D(t, p.zy).rgb * w.x + texture2D(t, p.xz).rgb * w.y + texture2D(t, p.xy).rgb * w.z; }
`;
const lookBlock = (kind, baseMul) => {
  const stone = kind === 'stone' || kind === 'rock' || kind === 'masonry';
  return `#include <map_fragment>
  #ifdef USE_FOG
  {
    vec3 wP = vFogWorld;
    vec3 wN = inverseTransformDirection(normalize(vNormal), viewMatrix);
    vec3 tw = pow(abs(wN), vec3(4.0)); tw /= (tw.x + tw.y + tw.z);
    wFade = 1.0 - smoothstep(12.0, 24.0, vFogDepth);
    wDet = 0.5; wWet = 0.0;
    float m1 = wNoise(wP.xz * 0.13 + wP.y * 0.11 + 3.1);
    float m2 = wNoise(wP.xz * 0.47 + wP.y * 0.33 + 7.3);
    float macro = m1 * 0.65 + m2 * 0.35;
    float wall = 1.0 - abs(wN.y);
    float up = smoothstep(0.35, 0.8, wN.y);
    ${
      stone
        ? `
    // cool blue-grey <-> warm buff, in patches of 3-8 m, plus value mottling
    diffuseColor.rgb *= mix(vec3(0.78, 0.86, 0.98), vec3(1.16, 1.04, 0.84), smoothstep(0.28, 0.72, macro)) * (0.84 + 0.32 * m2);
    if (wFade > 0.01) {
      wDet = dot(wTri(tWDetail, wP * 0.9, tw), vec3(0.333));
      diffuseColor.rgb *= mix(1.0, clamp(wDet * 2.3, 0.45, 1.6), 0.6 * wFade);
    }
    // rain streaks down the faces
    float st = wNoise(vec2(dot(wP.xz, vec2(0.71, 0.71)) * 1.9, wP.y * 0.08 + 1.7));
    float streak = smoothstep(0.52, 0.86, st) * wall * (0.45 + 0.55 * m1);
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.5, 0.56, 0.56), streak * 0.75);
    wWet = streak * 0.55;
    // moss: on what faces the sky, and creeping up from the ground; it sits in the dark joints first
    float foot = (1.0 - smoothstep(0.05, 1.5, wP.y)) * step(-0.6, wP.y);
    float mn = wNoise(wP.xz * 0.8 + wP.y * 0.6 + 11.0);
    float moss = up * smoothstep(0.42, 0.7, m2 * 0.6 + mn * 0.6) * 0.85 + foot * wall * smoothstep(0.3, 0.62, mn * 0.7 + m1 * 0.5) * 0.9;
    moss *= (1.0 - smoothstep(0.36, 0.62, wDet)) * 0.75 + 0.35;
    vec3 mossCol = wTri(tWMoss, wP * 0.6, tw) * vec3(0.4, 0.5, 0.34);
    diffuseColor.rgb = mix(diffuseColor.rgb, mossCol, clamp(moss, 0.0, 1.0) * 0.8);
    // ochre lichen blotches on the faces
    float li = smoothstep(0.7, 0.8, wNoise(wP.xz * 2.1 + wP.y * 1.7 + 5.0)) * wall * smoothstep(0.45, 0.7, m1);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.27, 0.1) * (0.6 + wDet), li * 0.4);`
        : kind === 'wood'
          ? `
    // weathered oak: warmer, more saturated than the bake, greying in patches, green and damp at the foot
    float wl = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));
    diffuseColor.rgb = mix(vec3(wl), diffuseColor.rgb, 1.2) * mix(vec3(0.88, 0.9, 0.92), vec3(1.1, 1.0, 0.86), smoothstep(0.25, 0.75, macro));
    float foot = (1.0 - smoothstep(0.0, 0.7, wP.y)) * step(-0.4, wP.y) * smoothstep(0.35, 0.65, m2);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.5, 0.62, 0.4), foot * 0.6);
    wWet = foot * 0.3;`
          : kind === 'iron'
            ? `
    // rust blooming over the forged iron, verdigris-dark in the recesses
    float rn = wNoise(wP.xz * 3.3 + wP.y * 2.9) * 0.6 + wNoise(wP.xz * 9.0 + wP.y * 8.0) * 0.25 + m2 * 0.35;
    float rust = smoothstep(0.5, 0.78, rn);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.26, 0.11, 0.05) * (0.7 + 0.6 * m2), rust * 0.42);
    wWet = -rust * 0.5;`
            : ''
    }
    // soot rising above every fire
    float soot = 0.0;
    for (int i = 0; i < ${MAX_SOOT_FIRES}; i++) {
      vec4 f = uWFires[i];
      if (f.w <= 0.0) continue;
      float dy = wP.y - f.y;
      float dh = length(wP.xz - f.xz);
      soot = max(soot, (1.0 - smoothstep(f.w * 0.25, f.w * (1.0 + max(dy, 0.0) * 0.14), dh)) * smoothstep(-1.4, 0.4, dy) * (1.0 - smoothstep(4.0, 10.0, dy)));
    }
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.2, 0.185, 0.175), soot * 0.82 * (0.55 + 0.45 * m2));
    float gc = smoothstep(-0.4, 2.8, wP.y);
    diffuseColor.rgb *= mix(${baseMul}, 1.0, gc * gc * (3.0 - 2.0 * gc));
    if (uSeeAmt > 0.001) {
      vec3 ab = uSeeTarget - cameraPosition;
      float st2 = clamp(dot(vFogWorld - cameraPosition, ab) / dot(ab, ab), 0.0, 1.0);
      float sd = length(vFogWorld - (cameraPosition + ab * st2));
      float cut = uSeeAmt * (1.0 - smoothstep(0.8, 1.9, sd)) * step(st2, 0.96);
      float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      if (cut > ign) discard;
    }
  }
  #endif`;
};
export function patchWorldMaterial(m, kind) {
  if (m.userData.worldPatched) return m;
  m.userData.worldPatched = true;
  const stone = kind === 'stone' || kind === 'rock' || kind === 'masonry'; // 'masonry' = built stone that is not a GLB (causeway flanks): lighter contact gradient
  const dark = kind === 'stone' || kind === 'rock' ? 1 : 0.55;
  const baseMul = (1 - (ATMOS.look?.baseDarken ?? 0.42) * dark).toFixed(3);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uSeeTarget = seeThrough.uSeeTarget;
    sh.uniforms.uSeeAmt = seeThrough.uSeeAmt;
    Object.assign(sh.uniforms, worldLook);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${LOOK_GLSL}`)
      .replace('#include <map_fragment>', lookBlock(kind, baseMul))
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n#ifdef USE_FOG\nroughnessFactor = clamp(wWet >= 0.0 ? mix(roughnessFactor, 0.32, wWet) : mix(roughnessFactor, 1.0, -wWet), 0.05, 1.0);\n#endif')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        ${
          stone
            ? `#ifdef USE_FOG
        if (wFade > 0.01) {
          // bump from the detail read (three's perturbNormalArb with the height in metres)
          vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
          float hx = dFdx(wDet) * 0.05 * wFade, hy = dFdy(wDet) * 0.05 * wFade;
          vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
          float det = dot(dpx, r1);
          vec3 pn = abs(det) * normal - sign(det) * (hx * r1 + hy * r2);
          if (dot(pn, pn) > 1e-12) normal = normalize(pn);
        }
        #endif`
            : ''
        }`,
      );
  };
  m.customProgramCacheKey = () => `worldlook-${kind}-${dark}`;
  return m;
}

const base = import.meta.env.BASE_URL;

/** Box with its base on y = 0 and UVs in metres / texScale, so a tiling texture keeps its real-world size. */
export function boxGeo(w, h, d, texScale = 4, y0 = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) uv.setXY(f * 4 + i, (uv.getX(f * 4 + i) * dims[f][0]) / texScale, (uv.getY(f * 4 + i) * dims[f][1]) / texScale);
  g.translate(0, y0 + h / 2, 0);
  return g;
}

export function cylGeo(r, h, texScale = 4, seg = 20, y0 = 0, rTop = r) {
  const g = new THREE.CylinderGeometry(rTop, r, h, seg, 1, false);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * 2 * Math.PI * r) / texScale, (uv.getY(i) * h) / texScale);
  g.translate(0, y0 + h / 2, 0);
  return g;
}

function placeholderGeometry(id) {
  const m = MANIFEST[id];
  const [w, d, h] = m.size;
  if (id === 'tower') {
    // shaft + overhanging crenellated head
    const parts = [cylGeo(w / 2 - 0.4, h - 3.4), cylGeo(w / 2, 2.2, 4, 20, h - 3.4)];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const b = boxGeo(1.5, 1.2, 0.7, 4, h - 1.2);
      b.rotateY(a);
      b.translate(Math.sin(a) * (w / 2 - 0.35), 0, Math.cos(a) * (w / 2 - 0.35));
      parts.push(b);
    }
    return mergeGeometries(parts);
  }
  if (id === 'gate_arch') {
    const open = 4.6;
    const side = (w - open) / 2;
    const parts = [boxGeo(side, h - 1.2, d).translate(-(open + side) / 2, 0, 0), boxGeo(side, h - 1.2, d).translate((open + side) / 2, 0, 0), boxGeo(open, h - 1.2 - m.lintel, d, 4, m.lintel)];
    for (let i = 0; i < 5; i++) parts.push(boxGeo(1.2, 1.2, 0.8, 4, h - 1.2).translate(-w / 2 + 0.6 + i * 2.2, 0, d / 2 - 0.4));
    return mergeGeometries(parts);
  }
  if (id === 'curtain_wall') {
    const parts = [boxGeo(w, h - 1.2, d)];
    for (let i = 0; i < 6; i++) parts.push(boxGeo(1.2, 1.2, 0.7, 4, h - 1.2).translate(-w / 2 + 0.6 + i * 2.16, 0, d / 2 - 0.35));
    return mergeGeometries(parts);
  }
  if (id === 'portcullis') {
    const parts = [];
    for (let i = 0; i < 8; i++) parts.push(boxGeo(0.14, h, 0.14).translate(-w / 2 + 0.3 + i * ((w - 0.6) / 7), 0, 0));
    for (let i = 0; i < 7; i++) parts.push(boxGeo(w, 0.14, 0.16, 4, 0.35 + i * ((h - 0.6) / 6)));
    return mergeGeometries(parts);
  }
  if (id === 'barrel' || id === 'campfire') return cylGeo(w / 2, h, 2, 12);
  if (id === 'hall_pier') return mergeGeometries([boxGeo(1.9, 0.6, 1.9), cylGeo(0.75, h - 1.4, 3, 8, 0.6), boxGeo(1.7, 0.8, 1.7, 3, h - 0.8)]);
  if (id === 'hall_brazier') return mergeGeometries([cylGeo(0.08, 1.1, 1, 6), cylGeo(0.3, 0.5, 1, 12, 1.1, 0.62)]);
  if (id === 'hall_throne') return mergeGeometries([boxGeo(w, 0.4, d), boxGeo(1.5, 0.8, 1.3, 2, 0.4), boxGeo(1.5, h - 0.4, 0.4, 2, 0.4).translate(0, 0, -0.6)]);
  if (id === 'hall_truss') return mergeGeometries([boxGeo(w, 0.4, 0.4), boxGeo(w * 0.6, 0.35, 0.35, 2, 0).rotateZ(0.5).translate(-w * 0.22, 1.3, 0), boxGeo(w * 0.6, 0.35, 0.35, 2, 0).rotateZ(-0.5).translate(w * 0.22, 1.3, 0)]);
  if (id === 'palisade') {
    const parts = [];
    for (let i = 0; i < 8; i++) parts.push(cylGeo(0.2, h * (0.85 + 0.15 * Math.sin(i * 2.1)), 2, 6, 0, 0.03).translate(-w / 2 + 0.25 + i * 0.5, 0, Math.sin(i * 1.3) * 0.1));
    return mergeGeometries(parts);
  }
  if (id === 'rock_outcrop' || id === 'rubble_pile') {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const n = 0.8 + 0.35 * Math.sin(x * 5.1 + y * 3.3) * Math.cos(z * 4.7 + x * 2.1);
      p.setXYZ(i, (x * n * w) / 2, Math.max(y * n, -0.2) * h * 0.83 + h * 0.17, (z * n * d) / 2);
    }
    g.computeVertexNormals();
    return g;
  }
  return boxGeo(w, h, d, 2);
}

const KIND_COLOR = { stone: 0x8a8d88, rock: 0x6f736c, wood: 0x5b4a3a, iron: 0x3a3632, char: 0x1c1a18 };
const rgb = (t) => (Array.isArray(t) ? t : [t, t, t]);
const h01 = (a, b, c) => {
  const v = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return v - Math.floor(v);
};

/** Placement -> matrix: T(pos) * R * S * T(-pivot). `scale` is a number or [sx, sy, sz]; `pivot` is a local point (asset metres) that lands on `pos`. */
export function placementMatrix(p, out) {
  const e = p.rot ? new THREE.Euler(p.rot[0], p.rot[1], p.rot[2], 'YXZ') : new THREE.Euler(0, p.rotY || 0, 0);
  const s = p.scale ?? 1;
  const sv = Array.isArray(s) ? new THREE.Vector3(...s) : new THREE.Vector3(s, s, s);
  out.compose(new THREE.Vector3(...p.pos), new THREE.Quaternion().setFromEuler(e), sv);
  if (p.pivot) out.multiply(new THREE.Matrix4().makeTranslation(-p.pivot[0], -p.pivot[1], -p.pivot[2]));
  return out;
}

async function fetchGlb(url) {
  try {
    return await fetchBytes(url, { magic: 'glTF' }); // null for a missing file (Vite answers those with index.html)
  } catch {
    return null;
  }
}

export async function loadWorldAssets({ renderer, group, stoneMap, anisotropy = 8 }) {
  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
  const C = new THREE.Color();
  const loader = createGLTFLoader(renderer);
  const byId = new Map();
  for (const p of PLACEMENTS) {
    if (!byId.has(p.id)) byId.set(p.id, []);
    byId.get(p.id).push(p);
  }
  const status = {};
  const sources = {}; // id -> [{ geometry, material, local }] for re-use (the far castle)
  Object.defineProperty(status, 'sources', { value: sources, enumerable: false });
  const farSources = {}; // id -> [{ geometry, local }] simplified geometry for the far castle (the GLB's extras.lod = 2 node)
  Object.defineProperty(status, 'farSources', { value: farSources, enumerable: false });
  await optReady;
  const placeholderMats = {};
  const matFor = (kind) => {
    if (!placeholderMats[kind]) {
      const stone = kind === 'stone' || kind === 'rock';
      placeholderMats[kind] = new THREE.MeshStandardMaterial({ color: stone ? (kind === 'rock' ? 0x9a9d94 : 0xc2c4be) : KIND_COLOR[kind], map: stone ? stoneMap : null, roughness: 0.92, metalness: kind === 'iron' ? 0.5 : 0 });
    }
    return placeholderMats[kind];
  };
  const M = new THREE.Matrix4();
  const L = new THREE.Matrix4();

  await Promise.all(
    [...byId.entries()].map(async ([id, list]) => {
      const info = MANIFEST[id];
      if (!info) {
        console.warn(`[world] layout uses unknown asset id "${id}"`);
        return;
      }
      // the optimised copy (KTX2 + meshopt) when the manifest lists one, else / on failure the original
      let gltf = null;
      for (const rel of [...new Set([assetPath(`assets/${id}.glb`), `assets/${id}.glb`])]) {
        const url = new URL(rel, new URL(base, window.location.href)).href;
        const buf = await fetchGlb(url);
        if (!buf) continue;
        try {
          gltf = await loader.parseAsync(buf, THREE.LoaderUtils.extractUrlBase(url));
          break;
        } catch (e) {
          console.warn(`[world] ${rel} failed to parse: ${e.message}`);
        }
      }
      // one InstancedMesh per asset mesh AND per region of the map, so frustum culling (camera and shadow camera)
      // drops the camp when the knight looks at the gate, the far wall runs when he looks back, and so on
      const cells = new Map();
      for (const p of list) {
        // z bands: 0 camp, 1 causeway, 2 gatehouse, 3 the hall ('hall' placements, so world.setExteriorVisible can drop bands 0-1)
        const key = `${p.hall || p.pos[2] > 47.2 ? 3 : p.pos[2] < 2 ? 0 : p.pos[2] < 38 ? 1 : 2}${p.pos[0] < -24 ? 0 : p.pos[0] > 24 ? 2 : 1}${p.noShadow ? 'n' : ''}`; // 'n': litter and ravine rocks never cast
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(p);
      }
      const add = (geometry, material, local, lodGeometry = null) => {
        for (const [key, sub] of cells) {
          const im = new THREE.InstancedMesh(geometry, material, sub.length);
          im.name = `asset:${id}:${key}`;
          sub.forEach((p, i) => {
            placementMatrix(p, M);
            if (local) M.multiply(local);
            im.setMatrixAt(i, p.hidden ? ZERO : M);
            // remembered so single instances can be hidden / shown later (breakable piers, their rubble)
            (p._inst ||= []).push({ mesh: im, index: i, matrix: M.clone() });
            // per-instance tint: every repeat a little warmer / cooler / darker than its neighbour, times the
            // placement's own tintRGB (charred timber, sooty rubble)
            const v = 0.86 + 0.26 * h01(p.pos[0], p.pos[2], 1.7);
            const w = (h01(p.pos[2], p.pos[0], 4.1) - 0.5) * 0.14;
            const t = p.tintRGB ?? [1, 1, 1];
            C.setRGB(v * (1 + w) * t[0], v * t[1], v * (1 - w) * t[2]);
            im.setColorAt(i, C);
          });
          im.instanceMatrix.needsUpdate = true;
          if (im.instanceColor) im.instanceColor.needsUpdate = true;
          im.userData.zBand = +key[0];
          im.userData.assetId = id;
          {
            // per cell: the camera's distance to its nearest instance (updateAssetLods below), used for
            //   - the distance LOD: the same InstancedMesh draws the ~30 % geometry once that distance is large
            //     enough; every pass then uses the same mesh, so depth / AO / shadows stay consistent
            //   - the AO pre-pass, which skips cells whose nearest surface is too far for a 0.35 m AO radius to show
            if (!geometry.boundingSphere) geometry.computeBoundingSphere();
            const pts = new Float32Array(sub.length * 3);
            let maxS = 0;
            sub.forEach((p, i) => {
              pts.set(p.pos, i * 3);
              const sc = p.scale ?? 1;
              maxS = Math.max(maxS, Array.isArray(sc) ? Math.max(...sc) : sc);
            });
            const r = geometry.boundingSphere.radius * maxS * Math.max(local ? local.getMaxScaleOnAxis() : 1, 1e-6);
            im.userData.lod = { hi: geometry, lo: lodGeometry, pts, level: 0, radius: r, near: 0, dist: Math.min(Math.max(5 * r, 24), 60) };
            lodMeshes.push(im);
          }
          // only the middle band (|x| < 24, where the knight walks) can throw a shadow into the play space
          im.castShadow = key[1] === '1' && key.length === 2;
          im.receiveShadow = true;
          im.computeBoundingSphere();
          group.add(im);
        }
      };
      if (gltf) {
        gltf.scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const sz = box.getSize(new THREE.Vector3());
        status[id] = { source: 'glb', size: [+sz.x.toFixed(2), +sz.z.toFixed(2), +sz.y.toFixed(2)], tris: 0 };
        // LOD nodes written by scripts/optimize/build.mjs: extras.lod = 1 (distance LOD), 2 (far castle); same node
        // matrix as the full mesh (one shared quantisation volume)
        const lodOf = (o) => o.userData?.lod ?? o.parent?.userData?.lod ?? 0;
        const lodNodes = { 1: [], 2: [] };
        const full = [];
        gltf.scene.traverse((o) => {
          if (!o.isMesh) return;
          if (lodOf(o)) lodNodes[lodOf(o)]?.push(o);
          else full.push(o);
        });
        const lodFor = (o, level) => {
          const list = lodNodes[level];
          const of = (n) => n.userData?.of ?? n.parent?.userData?.of;
          const hit = list.find((n) => THREE.PropertyBinding.sanitizeNodeName(String(of(n) ?? '')) === o.name) || (full.length === 1 && list.length === 1 ? list[0] : null);
          if (!hit) return null;
          const a = hit.matrixWorld.elements, b = o.matrixWorld.elements;
          for (let i = 0; i < 16; i++) if (Math.abs(a[i] - b[i]) > 1e-5 * (1 + Math.abs(b[i]))) return null; // not the same space: do not use
          return hit.geometry;
        };
        gltf.scene.traverse((o) => {
          if (!o.isMesh || lodOf(o)) return;
          for (const m of [].concat(o.material)) {
            for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) if (m[k]) m[k].anisotropy = anisotropy;
            if (!m.userData.tinted) {
              // scene-side albedo trim (layout MANIFEST tint x the look's per-kind tint), the GLB is left alone
              const kt = rgb(ATMOS.look?.tint?.[info.kind] ?? 1);
              const it = rgb(info.tint ?? 1);
              m.color.setRGB(m.color.r * kt[0] * it[0], m.color.g * kt[1] * it[1], m.color.b * kt[2] * it[2]);
              m.userData.tinted = true;
            }
            patchWorldMaterial(m, info.kind);
          }
          status[id].tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
          L.copy(o.matrixWorld);
          (sources[id] ||= []).push({ geometry: o.geometry, material: [].concat(o.material)[0], local: L.clone() });
          const lod1 = lodFor(o, 1);
          const far = lodFor(o, 2) || lod1;
          if (far) (farSources[id] ||= []).push({ geometry: far, local: L.clone() });
          add(o.geometry, o.material, L, lod1);
        });
      } else {
        status[id] = { source: 'placeholder', size: info.size };
        add(placeholderGeometry(id), matFor(info.kind), null);
      }
    }),
  );
  return status;
}

/** InstancedMeshes that carry a distance LOD (filled by loadWorldAssets). */
export const lodMeshes = [];
export const lodStats = { lo: 0, total: 0, enabled: true, frame: 0, aoRange: 45 };
/** Per frame: full or simplified geometry per asset cell, from the camera's distance to its nearest instance. */
export function updateAssetLods(cam) {
  let lo = 0;
  for (let k = 0; k < lodMeshes.length; k++) {
    const im = lodMeshes[k];
    const L = im.userData.lod;
    if (im.visible) {
      const pts = L.pts;
      let best = Infinity;
      for (let i = 0; i < pts.length; i += 3) {
        const dx = pts[i] - cam.x, dy = pts[i + 1] - cam.y, dz = pts[i + 2] - cam.z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) best = d;
      }
      const d = Math.sqrt(best);
      L.near = d - L.radius; // nearest surface (lower bound)
      const want = !lodStats.enabled || !L.lo ? 0 : L.level === 0 ? (d > L.dist + 1.5 ? 1 : 0) : d < L.dist - 1.5 ? 0 : 1;
      if (want !== L.level) {
        L.level = want;
        im.geometry = want ? L.lo : L.hi;
      }
    }
    lo += L.level;
  }
  lodStats.lo = lo;
  lodStats.total = lodMeshes.length;
  lodStats.frame++;
}

/** Show / hide one placement's instances (all its GLB meshes). */
export function setPlacementVisible(p, visible) {
  const Z = new THREE.Matrix4().makeScale(0, 0, 0);
  for (const { mesh, index, matrix } of p._inst || []) {
    mesh.setMatrixAt(index, visible ? matrix : Z);
    mesh.instanceMatrix.needsUpdate = true;
  }
  p.hidden = !visible;
}
