// Ground: one height-field terrain (camp plateau, causeway, dry moat, castle side) with a splat-blended PBR
// material (generated cobble + mud/grass albedo; normal + roughness derived here from the albedo), the stone
// flanks of the causeway, and instanced wind-blown grass tufts.
import * as THREE from 'three';
import { loadImageEl } from '../opt.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BRIDGE, GATE, WALKABLE, HALL } from './layout.js';
import { boxGeo, patchWorldMaterial } from './assets.js';
import ATMOS from './settings.js';
import wind from './wind.js';

const smooth = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};
const hash2 = (x, z) => {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const vnoise = (x, z) => {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};
const fbm = (x, z) => vnoise(x, z) * 0.5 + vnoise(x * 2.1 + 5.2, z * 2.1 + 1.3) * 0.3 + vnoise(x * 4.3 + 9.1, z * 4.3 + 7.7) * 0.2;

// flat zones: the walkable rectangles plus the footprint of the castle walls
const FLAT = [...WALKABLE.map(([x0, x1, z0, z1]) => [x0 - 2.5, x1 + 2.5, z0 - 2, z1 + 2]), [-95, 95, GATE.z - 4.5, GATE.z + 51]];
const distOutsideFlat = (x, z) => {
  let best = Infinity;
  for (const [x0, x1, z0, z1] of FLAT) {
    const dx = Math.max(x0 - x, 0, x - x1);
    const dz = Math.max(z0 - z, 0, z - z1);
    best = Math.min(best, Math.hypot(dx, dz));
  }
  return best;
};

/** Terrain height (m). Exactly 0 wherever the knight can walk. */
export function heightAt(x, z) {
  const ax = Math.abs(x);
  // the moat: a channel along X between the camp and the castle, not under the causeway itself. It closes a
  // little before the gatehouse so the tower feet stand on ground, and on the +X side a rock shelf (the trebuchet
  // bank) fills it between the causeway and x ~ 18.
  const shelf = x > 0 ? 1 - smooth(17.5, 24, x + (vnoise(z * 0.21, 3.7) - 0.5) * 5) : 0;
  // the ravine is closed at both ends (it climbs back to the plateau ~100 m out, inside the fog), so there is
  // never an open trench running to the horizon
  const ends = 1 - smooth(62, 112, ax + (vnoise(z * 0.05 + 1.7, ax * 0.03) - 0.5) * 30);
  const channel = smooth(BRIDGE.z0 - 0.5, BRIDGE.z0 + 6.5, z) * (1 - smooth(BRIDGE.z1 - 9, BRIDGE.z1 - 2.6, z)) * (1 - shelf) * ends;
  const offCauseway = smooth(BRIDGE.halfWidth + 0.5, BRIDGE.halfWidth + 1.5, ax);
  const n = fbm(x * 0.09, z * 0.09);
  // broken, ledged ravine floor
  const ledges = (vnoise(x * 0.23 + 4.1, z * 0.23) - 0.5) * 3.4 + (vnoise(x * 0.61, z * 0.61 + 2.2) - 0.5) * 1.2;
  let h = -(BRIDGE.deckDrop + 3.5 * (n - 0.5) + ledges * channel) * channel * offCauseway;
  // rolling ground away from the play space
  const d = distOutsideFlat(x, z);
  const roll = smooth(0, 14, d);
  h += roll * (1 - channel) * ((n - 0.45) * 3.2 + smooth(40, 260, d) * 16 * (0.6 + n));
  return h;
}

const inHall = (x, z, pad = 0) => x > HALL.floor.x0 - pad && x < HALL.floor.x1 + pad && z > HALL.floor.z0 - pad && z < HALL.floor.z1 + pad;
/** Splat weights: [cobble, grass, rock]. */
function splatAt(x, z, h, slope) {
  const ax = Math.abs(x);
  const n = fbm(x * 0.35 + 3.1, z * 0.35 + 8.4);
  let cobble = 0;
  // causeway + the road running back into the camp and on into the ward
  // the paving has no edge: it thins out over a couple of metres (the shader breaks the fringe into single stones)
  const n2 = fbm(x * 0.9 + 1.3, z * 0.9 + 5.7);
  const onBridge = z >= BRIDGE.z0 && z <= BRIDGE.z1 + 8;
  const road = 1 - smooth(BRIDGE.halfWidth - (onBridge ? 0.6 : 1.6), BRIDGE.halfWidth + (onBridge ? 1.6 : 3.2), ax + (n - 0.5) * (onBridge ? 1.2 : 4.5) + (n2 - 0.5) * 1.6);
  if (z > -30 && z < 50) cobble = road * (z < BRIDGE.z0 ? smooth(-30, -8, z) * 0.75 + 0.25 * n : 1);
  if (inHall(x, z, 1.2)) cobble = 1; // the hall is flagged wall to wall (the terrain shader lays the flagstones there)
  const rock = Math.min(1, smooth(0.5, 1.4, slope) + smooth(-2, -7, h) * 0.5);
  const grass = (1 - cobble) * (1 - rock) * smooth(0.35, 0.75, fbm(x * 0.12 + 20, z * 0.12 + 4) + smooth(2, 9, ax - BRIDGE.halfWidth) * 0.25);
  return [cobble, grass, rock];
}

// ---------------------------------------------------------------- textures
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`texture ${url} failed to load`));
    img.src = url;
  });
}

/** Albedo image -> { map (sRGB), nr (normal xyz + roughness in alpha, linear) }; both mirror-repeat so they tile without seams. */
export async function pbrFromAlbedo(url, { size = 1024, normalStrength = 2.2, roughBase = 0.9, roughRange = 0.35, anisotropy = 8 } = {}) {
  const img = await loadImageEl(url); // optimised WebP at the canvas size when there is one
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, size, size);
  const px = g.getImageData(0, 0, size, size).data;
  const H = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) H[i] = (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.55 + px[i * 4 + 2] * 0.15) / 255;
  // mirror addressing = what the sampler does at the tile edge
  const at = (x, y) => H[(y < 0 ? -y - 1 : y >= size ? 2 * size - y - 1 : y) * size + (x < 0 ? -x - 1 : x >= size ? 2 * size - x - 1 : x)];
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 2 + at(x + 1, y - 1) - at(x - 1, y - 1) + at(x + 1, y + 1) - at(x - 1, y + 1);
      const dy = (at(x, y + 1) - at(x, y - 1)) * 2 + at(x - 1, y + 1) - at(x - 1, y - 1) + at(x + 1, y + 1) - at(x + 1, y - 1);
      let nx = -dx * normalStrength, ny = dy * normalStrength, nz = 1; // uv frame (v up): OpenGL-convention normal map
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const o = ((size - 1 - y) * size + x) * 4; // rows bottom-up = the canvas texture's flipped orientation
      out[o] = (nx * 0.5 + 0.5) * 255;
      out[o + 1] = (ny * 0.5 + 0.5) * 255;
      out[o + 2] = (nz * 0.5 + 0.5) * 255;
      // darker (joints, wet mud) = rougher crevices are hidden anyway; brighter worn stone tops are a little smoother
      out[o + 3] = Math.min(Math.max(roughBase - (H[y * size + x] - 0.45) * roughRange, 0.3), 1) * 255;
    }
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const nr = new THREE.DataTexture(out, size, size, THREE.RGBAFormat);
  for (const t of [map, nr]) {
    t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
  }
  return { map, nr };
}

// ---------------------------------------------------------------- terrain material
function createTerrainMaterial(cobble, dirt, hall) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { tCobble: { value: cobble.map }, tCobbleN: { value: cobble.nr }, tDirt: { value: dirt.map }, tDirtN: { value: dirt.nr }, tHall: { value: hall.map }, tHallN: { value: hall.nr }, uHall: { value: new THREE.Vector4(HALL.floor.x0, HALL.floor.x1, HALL.floor.z0, HALL.floor.z1) }, uHallC: { value: new THREE.Vector3(HALL.centre[0], HALL.bossRest[2], HALL.centre[2]) } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 splat; varying vec3 vSplat; varying vec3 vWp;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSplat = splat; vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D tCobble; uniform sampler2D tCobbleN; uniform sampler2D tDirt; uniform sampler2D tDirtN;
        uniform sampler2D tHall; uniform sampler2D tHallN; uniform vec4 uHall; uniform vec3 uHallC;
        varying vec3 vSplat; varying vec3 vWp;
        vec4 gNR; float gWet;
        float gH(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float gN(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(gH(i), gH(i + vec2(1.0, 0.0)), f.x), mix(gH(i + vec2(0.0, 1.0)), gH(i + vec2(1.0, 1.0)), f.x), f.y); }`,
      )
      .replace(
        '#include <map_fragment>',
        `{
          vec2 uvC = vWp.xz / 3.4;
          vec2 uvD = vWp.xz / 4.6;
          // second, rotated and rescaled read of the cobbles: blended in by low-frequency noise it hides the mirrored tiling
          const mat2 ROT = mat2(0.7986, -0.6018, 0.6018, 0.7986);
          vec2 uvC2 = ROT * vWp.xz / 2.7 + vec2(0.37, 0.61);
          vec3 lf = texture2D(tDirt, vWp.zx / 61.0).rgb;
          vec3 mf = texture2D(tDirt, vWp.xz / 23.0 + 0.37).rgb;
          float pick = smoothstep(0.42, 0.58, texture2D(tDirt, vWp.xz / 13.0 + 0.11).r * 1.4 + (lf.b - 0.3));
          vec3 cA = mix(texture2D(tCobble, uvC).rgb, texture2D(tCobble, uvC2).rgb, pick);
          vec4 cN1 = texture2D(tCobbleN, uvC);
          vec4 cN2 = texture2D(tCobbleN, uvC2);
          cN2.xy = (transpose(ROT) * (cN2.xy * 2.0 - 1.0)) * 0.5 + 0.5;
          vec4 cN = mix(cN1, cN2, pick);
          vec3 dA = texture2D(tDirt, uvD).rgb;
          vec4 dN = texture2D(tDirtN, uvD);
          // macro variation: a very low-frequency read of the dirt map
          float macro = clamp((lf.g + mf.g) * 1.6 - 0.1, 0.5, 1.3);
          // cobbles win where the splat says so; mud creeps into the joints first and lies in patches on the road
          float cl = dot(cA, vec3(0.333));
          float mud = smoothstep(0.55, 0.8, mf.r * 1.5 + lf.r * 0.8) * 0.55;
          float w = smoothstep(0.3, 0.68, vSplat.x - mud + (cl - 0.42) * 1.1 + (macro - 0.9) * 0.5);
          // colour script: the setts are a mix of cool blue-grey and warm buff stone (patches of a few metres), the
          // mud is a wet umber, the turf a deep moss green; moss and weeds green the joints away from the wheel line
          float n1 = gN(vWp.xz * 0.21 + 4.0), n2 = gN(vWp.xz * 0.77 + 9.0);
          cA *= mix(vec3(0.82, 0.9, 1.04), vec3(1.2, 1.04, 0.82), smoothstep(0.3, 0.7, n1 * 0.65 + n2 * 0.35));
          float joint = 1.0 - smoothstep(0.2, 0.36, cl);
          float offRoad = smoothstep(1.2, 3.4, abs(vWp.x));
          cA = mix(cA, vec3(0.17, 0.22, 0.1), joint * smoothstep(0.4, 0.75, n2 + offRoad * 0.35 - 0.1) * 0.5);
          dA *= mix(vec3(1.18, 0.96, 0.74), vec3(0.95, 0.97, 0.9), n1);
          vec3 grassTint = mix(vec3(1.0), vec3(0.6, 0.9, 0.42), vSplat.y);
          vec3 rockTint = mix(vec3(1.0), vec3(0.72, 0.76, 0.78), vSplat.z);
          dA = mix(dA, vec3(dot(dA, vec3(0.333))) * vec3(0.93, 0.97, 0.96), vSplat.z * 0.7) * grassTint * rockTint;
          vec3 alb = mix(dA * 0.64, cA * 0.6, w) * macro;
          // trampled straw and chaff on the mud (camp and shelf), ash around the fires' side of the road
          float flat0 = step(-0.05, vWp.y) * (1.0 - step(0.05, vWp.y));
          vec2 sp = mat2(0.8, -0.6, 0.6, 0.8) * vWp.xz;
          float straw = smoothstep(0.62, 0.78, gN(vec2(sp.x * 34.0, sp.y * 4.0)) * 0.6 + gN(vec2(sp.x * 5.0 + 3.0, sp.y * 41.0)) * 0.6) * smoothstep(0.5, 0.7, gN(vWp.xz * 0.33 + 2.0)) * (1.0 - w) * flat0 * (1.0 - vSplat.z);
          alb = mix(alb, vec3(0.3, 0.25, 0.12) * (0.7 + 0.5 * n2), straw * 0.0); // straw flecks: switched off, the procedural pattern read as a grid on the turf
          // standing water in the low patches of the flat ground: dark, smooth, mirror for the sky
          gWet = smoothstep(0.56, 0.68, mf.b * 1.25 + lf.g * 0.75 - (cl - 0.4) * 0.35 * w) * flat0 * (1.0 - vSplat.z);
          float damp = smoothstep(0.42, 0.6, mf.b * 1.25 + lf.g * 0.75) * flat0;
          alb *= mix(1.0, 0.72, damp);
          alb *= mix(1.0, 0.42, gWet);
          gNR = mix(dN, cN, w);
          gNR.a = mix(gNR.a, gNR.a * 0.55, damp);
          gNR.xy = mix(gNR.xy, vec2(0.5), gWet * 0.92);
          gNR.a = mix(gNR.a * 0.86, 0.06, gWet);
          // ---- the great hall: flagstones wall to wall, ash in drifts (deep along the walls), scorched round the
          // middle, damp patches and a few puddles that mirror the sky and the braziers
          float hd = min(min(vWp.x - uHall.x, uHall.y - vWp.x), min(vWp.z - uHall.z, uHall.w - vWp.z));
          float hm = smoothstep(-0.9, -0.3, hd);
          if (hm > 0.001) {
            vec2 uvH = vWp.xz / 2.9;
            vec2 uvH2 = ROT * vWp.zx / 3.3 + vec2(0.31, 0.57);
            // two reads (the second turned) picked per patch of a few metres: no repeat shows across 40 m
            float pickH = smoothstep(0.46, 0.54, gN(vWp.xz * 0.12 + 21.0));
            vec3 hA = mix(texture2D(tHall, uvH).rgb, texture2D(tHall, uvH2).rgb, pickH);
            vec4 hN = texture2D(tHallN, uvH);
            vec4 hN2 = texture2D(tHallN, uvH2);
            hN2.xy = (transpose(ROT) * (hN2.yx * 2.0 - 1.0)) * 0.5 + 0.5;
            hN = mix(hN, hN2, pickH);
            float hl = dot(hA, vec3(0.333));
            hA = mix(vec3(hl), hA, 0.42); // the generated slabs are too gaudy side by side: pull them toward stone
            hA *= mix(vec3(0.9, 0.96, 1.06), vec3(1.1, 1.02, 0.9), n1) * 0.5;
            float edge = 1.0 - smoothstep(0.0, 4.5, hd);
            float an = gN(vWp.xz * 0.19 + 13.0) * 0.6 + gN(vWp.xz * 0.6 + 2.0) * 0.3 + gN(vWp.xz * 2.3) * 0.1;
            float ashm = smoothstep(0.55, 0.74, an + edge * 0.32 - (hl - 0.4) * 0.3);
            float scorch = (1.0 - smoothstep(3.0, 11.0, length(vWp.xz - uHallC.xz))) * smoothstep(0.3, 0.7, gN(vWp.xz * 0.45 + 30.0));
            hA *= mix(1.0, 0.45, scorch * 0.8);
            hA = mix(hA, vec3(0.13, 0.128, 0.125) * (0.8 + 0.4 * gN(vWp.xz * 3.0)), ashm * 0.75);
            float hw = gN(vWp.xz * 0.16 + 40.0) * 0.7 + gN(vWp.xz * 0.5 + 7.0) * 0.3;
            // lighting pass: wet stone. Wider damp patches with a real sheen (the braziers, the furnace and the sky
            // streak across them), the worn slab tops a little polished everywhere, ash stays matte
            float hDamp = smoothstep(0.47, 0.6, hw) * (1.0 - ashm * 0.7);
            float hPud = smoothstep(0.66, 0.72, hw - (hl - 0.4) * 0.12) * (1.0 - ashm);
            hA *= mix(1.0, 0.6, hDamp) * mix(1.0, 0.8, hPud); // (fix round: a puddle in full sun read as a black hole in the floor)
            hN.a = mix(mix(hN.a * 0.86 - 0.1 * smoothstep(0.35, 0.6, hl), 1.0, ashm), 0.27, hDamp * 0.85);
            hN.xy = mix(hN.xy, vec2(0.5), hDamp * 0.45);
            hN.xy = mix(hN.xy, vec2(0.5), max(hPud * 0.95, ashm * 0.6));
            hN.a = mix(hN.a, 0.14, hPud);
            alb = mix(alb, hA, hm);
            gNR = mix(gNR, hN, hm);
            gWet = mix(gWet, hPud, hm);
          }
          diffuseColor.rgb *= alb;
        }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gNR.a, 0.05, 1.0);')
      .replace(
        '#include <normal_fragment_maps>',
        `{
          vec2 tn = gNR.xy * 2.0 - 1.0;
          normal = normalize(normal + mat3(viewMatrix) * vec3(tn.x, 0.0, tn.y) * 0.9);
        }`,
      );
  };
  return mat;
}

function buildTerrain(material) {
  const axis = (dense0, dense1, step) => {
    const out = [];
    for (const v of [-900, -600, -400, -280, -200]) if (v < dense0 - 20) out.push(v);
    for (let v = dense0; v <= dense1 + 1e-6; v += step) out.push(v);
    for (const v of [200, 280, 400, 600, 900]) if (v > dense1 + 20) out.push(v);
    return out;
  };
  const xs = axis(-130, 130, 1);
  const zs = axis(-70, 110, 1);
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3);
  const splat = new Float32Array(nx * nz * 3);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = xs[i], z = zs[j];
      const h = heightAt(x, z);
      const o = (j * nx + i) * 3;
      pos[o] = x; pos[o + 1] = h; pos[o + 2] = z;
      const slope = Math.max(Math.abs(heightAt(x + 0.7, z) - heightAt(x - 0.7, z)), Math.abs(heightAt(x, z + 0.7) - heightAt(x, z - 0.7))) / 1.4;
      const s = splatAt(x, z, h, slope);
      splat[o] = s[0]; splat[o + 1] = s[1]; splat[o + 2] = s[2];
    }
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let k = 0;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('splat', new THREE.BufferAttribute(splat, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, material);
  mesh.name = 'Terrain';
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------- causeway flanks
function buildCauseway(stoneMat) {
  const len = BRIDGE.z1 - BRIDGE.z0 + 4;
  const zc = (BRIDGE.z0 + BRIDGE.z1) / 2;
  const drop = BRIDGE.deckDrop + 5;
  const parts = [];
  for (const s of [-1, 1]) {
    parts.push(boxGeo(1.3, drop, len, 4, -drop - 0.03).translate(s * (BRIDGE.halfWidth + 0.85), 0, zc));
    // battered buttresses
    for (let i = 0; i < 4; i++) {
      const z = BRIDGE.z0 + 5 + i * 9.5;
      parts.push(boxGeo(2.2, drop - 3, 2.6, 4, -drop - 0.03).translate(s * (BRIDGE.halfWidth + 2.2), 0, z));
      parts.push(boxGeo(1.6, 2, 2.2, 4, -3.03).translate(s * (BRIDGE.halfWidth + 1.9), 0, z));
    }
  }
  const mesh = new THREE.Mesh(mergeGeometries(parts), stoneMat);
  mesh.name = 'Causeway';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------- grass
function buildGrass(isBlocked) {
  const gc = ATMOS.grass;
  // one tuft = 6 tapered blades fanned around the root
  const blades = [];
  for (let b = 0; b < 10; b++) {
    const a = (b / 10) * Math.PI * 2 + b * 0.7;
    const hgt = (0.16 + 0.2 * ((b * 37) % 7) / 7) * (gc.height ?? 1);
    const lean = 0.06 + 0.1 * ((b * 13) % 5) / 5;
    const w = 0.0105;
    const g = new THREE.BufferGeometry();
    const v = [-w, 0, 0, w, 0, 0, -w * 0.7, hgt * 0.5, lean * 0.4, w * 0.7, hgt * 0.5, lean * 0.4, 0, hgt, lean];
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 0.5, 1, 0.5, 0.5, 1], 2));
    g.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    g.rotateY(a);
    g.translate(Math.sin(a * 1.3) * 0.09, 0, Math.cos(a * 1.7) * 0.09);
    blades.push(g);
  }
  const geo = mergeGeometries(blades);
  // normals stay up so the tufts light like the ground they stand on
  geo.attributes.normal.array.fill(0);
  for (let i = 0; i < geo.attributes.normal.count; i++) geo.attributes.normal.setY(i, 1);

  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = wind.uniforms.uTime;
    sh.uniforms.uWind = wind.uniforms.uWind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uWind; varying float vTip;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec3 root = instanceMatrix[3].xyz;
          float tip = uv.y * uv.y;
          vTip = uv.y;
          float ph = root.x * 0.35 + root.z * 0.27;
          float sway = sin(uTime * 2.3 + ph) * 0.5 + sin(uTime * 5.1 + ph * 2.7) * 0.2 + 0.6;
          // the tuft's own rotation/scale is in instanceMatrix: bend in world space, so undo its 3x3
          vec3 bend = vec3(uWind.x, 0.0, uWind.z) * 0.055 * sway * tip;
          transformed += transpose(mat3(instanceMatrix)) * bend / max(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), 1e-4);
        }`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vTip;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(0.35, 1.0, vTip);')
      // both faces of a blade light like the ground under it
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0));');
  };

  const M = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();
  const c0 = new THREE.Color(gc.color), c1 = new THREE.Color(gc.dry);
  const mesh = new THREE.InstancedMesh(geo, mat, gc.count);
  let n = 0;
  let seed = 1;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const tryAdd = (x, z, sMul = 1) => {
    const h = heightAt(x, z);
    if (h < -1.5 || n >= gc.count) return;
    if (isBlocked(x, z)) return;
    if (inHall(x, z, 0.5) && (inHall(x, z, -1.6) || rnd() < 0.8)) return; // the hall floor is bare: a few weeds along the walls only
    const s = (0.65 + rnd() * 0.75) * sMul;
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    M.compose(new THREE.Vector3(x, h - 0.02, z), q, new THREE.Vector3(s, s * (0.8 + rnd() * 0.6), s));
    mesh.setMatrixAt(n, M);
    col.copy(c0).lerp(c1, rnd() * 0.8).multiplyScalar(0.75 + rnd() * 0.5);
    mesh.setColorAt(n, col);
    n++;
  };
  // tufts hugging the parapets and scattered between the cobbles
  for (let i = 0; i < 520; i++) {
    const side = rnd() < 0.5 ? -1 : 1;
    const edge = rnd() < 0.8;
    tryAdd(side * (edge ? BRIDGE.halfWidth - 0.15 - rnd() * rnd() * 0.9 : rnd() * (BRIDGE.halfWidth - 0.4)), BRIDGE.z0 - 4 + rnd() * (BRIDGE.z1 - BRIDGE.z0 + 6), edge ? 1 : 0.6);
  }
  // clumps on the banks, in the camp and the ward: denser where the splat is grassy
  let guard = 0;
  while (n < gc.count && guard++ < gc.count * 14) {
    const x = -46 + rnd() * 92;
    const z = -44 + rnd() * 112;
    const s = splatAt(x, z, 0, 0);
    if (s[0] > 0.62) continue;
    if (rnd() > 0.18 + s[1] * 0.82) continue;
    // clump: a few tufts around the point
    const k = 1 + Math.floor(rnd() * 4);
    for (let j = 0; j < k; j++) tryAdd(x + (rnd() - 0.5) * 0.7, z + (rnd() - 0.5) * 0.7, 1 + s[1] * 0.5);
  }
  // One InstancedMesh per 24 m cell instead of one for the whole map, so the camera frustum drops the cells it does
  // not see (it was 900k triangles every frame, wherever the camera looked). Within a cell the tufts keep their
  // random order, so setDensity(f) thins every cell evenly (quality tiers).
  const CELL = 24;
  const cells = new Map();
  const P = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    mesh.getMatrixAt(i, M);
    P.setFromMatrixPosition(M);
    const key = `${Math.floor(P.x / CELL)},${Math.floor(P.z / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
  }
  const group = new THREE.Group();
  group.name = 'Grass';
  for (const [key, list] of cells) {
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((src, i) => {
      mesh.getMatrixAt(src, M);
      im.setMatrixAt(i, M);
      mesh.getColorAt(src, col);
      im.setColorAt(i, col);
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.name = `Grass:${key}`;
    im.receiveShadow = true;
    im.userData.noAO = true;
    im.userData.full = list.length;
    im.computeBoundingSphere();
    im.boundingSphere.radius += 0.6; // blade height + wind bend
    group.add(im);
  }
  mesh.dispose();
  group.userData.total = n;
  group.userData.density = 1;
  group.userData.setDensity = (f) => {
    group.userData.density = f;
    for (const im of group.children) im.count = Math.max(1, Math.round(im.userData.full * f));
  };
  return group;
}

export async function createGround({ scene, renderer, isBlocked }) {
  const aniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
  const [cobble, dirt, stone, hall] = await Promise.all([
    pbrFromAlbedo('tex/cobble.png', { normalStrength: 2.6, roughBase: 0.86, roughRange: 0.5, anisotropy: aniso }),
    pbrFromAlbedo('tex/dirt.png', { normalStrength: 1.8, roughBase: 0.93, roughRange: 0.3, anisotropy: aniso }),
    pbrFromAlbedo('tex/stone.png', { normalStrength: 2.4, roughBase: 0.9, roughRange: 0.3, anisotropy: aniso }),
    pbrFromAlbedo('tex/hall_floor.png', { size: 2048, normalStrength: 2.0, roughBase: 0.82, roughRange: 0.45, anisotropy: aniso }),
  ]);
  for (const t of [hall.map, hall.nr]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping; // generated seamless: plain repeat (mirroring makes butterfly slabs)
    t.needsUpdate = true;
  }
  const terrain = buildTerrain(createTerrainMaterial(cobble, dirt, hall));
  // stone for the causeway flanks, placeholders and far silhouettes (normal map packed with roughness: use rgb only)
  const stoneMat = patchWorldMaterial(new THREE.MeshStandardMaterial({ map: stone.map, normalMap: stone.nr, normalScale: new THREE.Vector2(0.8, 0.8), color: 0x7f837e, roughness: 0.93 }), 'masonry');
  const causeway = buildCauseway(stoneMat);
  const grass = buildGrass(isBlocked);
  scene.add(terrain, causeway, grass);
  return { terrain, causeway, grass, stoneMat, stoneMap: stone.map, textures: { cobble, dirt, stone, hall } };
}
