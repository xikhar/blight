// Part loader for the Gate-Mother.
// buildPlaceholders(rig): bone-like stand-in geometry for every rigid segment, sized from rig.json.
// loadParts(rig, url):    loads gate_mother.glb if it exists; every segment node's meshes are already in the segment
//                         frame and are attached as they are (see the function comment).
// Each segment gets two child groups, "ph" (placeholder) and "real"; rig.setPartMode('placeholder'|'real') flips
// them. Segments with no real mesh keep their placeholder so the creature is never missing a piece.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);

export function makeMaterials() {
  return {
    bone: new THREE.MeshStandardMaterial({ color: 0xb7aa93, roughness: 0.82, metalness: 0.0 }),
    joint: new THREE.MeshStandardMaterial({ color: 0x7b6c5c, roughness: 0.9 }),
    skin: new THREE.MeshStandardMaterial({ color: 0x8a7b6b, roughness: 0.95 }),
    iron: new THREE.MeshStandardMaterial({ color: 0x4a403a, roughness: 0.6, metalness: 0.7 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x2a2320, roughness: 1 }),
    furnace: new THREE.MeshStandardMaterial({ color: 0x1a0a04, emissive: 0xff5a14, emissiveIntensity: 0.4, roughness: 1 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 0.9 }),
  };
}

const geo = {
  // tapered bone along +Y from 0..L with knobs at both ends
  limb(L, r0, r1, knob = 1.35) {
    const parts = [];
    const shaft = new THREE.CylinderGeometry(r1, r0, L, 10, 1); shaft.translate(0, L / 2, 0); parts.push(shaft);
    const k0 = new THREE.SphereGeometry(r0 * knob, 12, 8); parts.push(k0);
    const k1 = new THREE.SphereGeometry(r1 * knob * 0.95, 10, 7); k1.translate(0, L, 0); parts.push(k1);
    // a dorsal ridge so twist is readable
    const ridge = new THREE.BoxGeometry(r0 * 0.35, L * 0.8, r0 * 0.6); ridge.translate(0, L * 0.5, r0 * 0.75); parts.push(ridge);
    return mergeGeometries(parts.map((g) => g.toNonIndexed()));
  },
  box(w, h, d, x = 0, y = 0, z = 0) { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; },
  merge(list) { return mergeGeometries(list.map((g) => g.toNonIndexed())); },
};

function mesh(g, m, shadow = true) { const o = new THREE.Mesh(g, m); o.castShadow = shadow; o.receiveShadow = shadow; return o; }

function ribcagePlaceholder(d, M) {
  const g = new THREE.Group();
  const [w, h, l] = d.ribcage.size;
  const rx = w / 2, ry = h / 2, rz = l / 2;
  // ribs: open hoops around the body axis, gap at the bottom where the gate hangs
  const ribs = [];
  const N = 8;
  for (let i = 0; i < N; i++) {
    const z = -rz + 0.16 + ((l - 0.32) * i) / (N - 1);
    const k = Math.sqrt(Math.max(0.2, 1 - Math.pow(z / (rz * 1.25), 2)));
    const t = new THREE.TorusGeometry(1, 0.055 / k, 6, 28, (298 * Math.PI) / 180);
    t.rotateZ((-59 * Math.PI) / 180);
    t.scale(rx * k, ry * k, 1);
    t.translate(0, 0, z);
    ribs.push(t);
  }
  g.add(mesh(geo.merge(ribs), M.bone));
  // spine ridge on top with dorsal spikes, sternum plates at both ends
  const spine = [geo.box(0.26, 0.2, l + 0.1, 0, ry - 0.02, 0)];
  for (let i = 0; i < 7; i++) { const c = new THREE.ConeGeometry(0.09, 0.32, 6); c.translate(0, ry + 0.2, -rz + 0.25 + i * ((l - 0.5) / 6)); spine.push(c); }
  g.add(mesh(geo.merge(spine), M.joint));
  const caps = [];
  const front = new THREE.SphereGeometry(1, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.42); front.rotateX(Math.PI / 2); front.scale(rx * 0.62, ry * 0.66, 0.35); front.translate(0, 0.12, rz - 0.25); caps.push(front);
  const back = new THREE.SphereGeometry(1, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.42); back.rotateX(-Math.PI / 2); back.scale(rx * 0.6, ry * 0.62, 0.35); back.translate(0, 0.1, -rz + 0.25); caps.push(back);
  // shoulder bosses
  for (const sx of [1, -1]) { const s = new THREE.SphereGeometry(0.3, 12, 9); s.translate(d.ribcage.shoulder[0] * sx, d.ribcage.shoulder[1], d.ribcage.shoulder[2]); caps.push(s); }
  g.add(mesh(geo.merge(caps), M.skin));
  // furnace: a dark hull with a glowing core that shows between the ribs
  const core = mesh(new THREE.SphereGeometry(1, 20, 14), M.furnace, false);
  core.scale.set(rx * 0.62, ry * 0.6, rz * 0.72); core.position.fromArray(d.ribcage.furnace); core.name = 'furnace_core';
  g.add(core);
  const light = new THREE.PointLight(0xff6a22, 0, 14, 1.6); light.position.fromArray(d.ribcage.furnace); light.name = 'furnace_light';
  g.add(light);
  return g;
}

function gatePlaceholder(d, M, sx) {
  // one leaf of the rib gate: hinge along +Z at the origin, the leaf reaches toward the body centre line
  const gd = d.ribcage.gate, w = gd.leafWidth, L = gd.length;
  const bars = [];
  const N = 7;
  for (let i = 0; i < N; i++) {
    const z = -L / 2 + (L * i) / (N - 1);
    const b = new THREE.CylinderGeometry(0.035, 0.045, w + 0.05, 6); b.rotateZ(Math.PI / 2); b.translate((-sx * w) / 2, 0, z); bars.push(b);
    const spike = new THREE.ConeGeometry(0.05, 0.16, 5); spike.rotateZ((sx * Math.PI) / 2); spike.translate(-sx * (w + 0.06), 0, z); bars.push(spike);
  }
  for (const f of [0.08, 0.55, 0.95]) { const r = new THREE.CylinderGeometry(0.03, 0.03, L, 6); r.rotateX(Math.PI / 2); r.translate(-sx * w * f, 0, 0); bars.push(r); }
  return mesh(geo.merge(bars), M.iron);
}

function headPlaceholder(d, M) {
  const g = new THREE.Group();
  const r = d.head.radius, L = d.head.length;
  const skull = new THREE.SphereGeometry(r, 16, 12); skull.scale(0.9, 1, 1.15); skull.translate(0, 0, L * 0.5);
  const jaw = geo.box(r * 1.1, r * 0.5, r * 1.1, 0, -r * 0.75, L * 0.62);
  const brow = geo.box(r * 1.5, r * 0.22, r * 0.5, 0, r * 0.25, L * 0.5 + r * 0.95);
  g.add(mesh(geo.merge([skull, jaw, brow]), M.bone));
  const crown = [];
  const band = new THREE.TorusGeometry(r * 0.98, 0.035, 6, 20); band.rotateX(Math.PI / 2); band.translate(0, r * 0.42, L * 0.5); crown.push(band);
  for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; const c = new THREE.ConeGeometry(0.035, i % 2 ? 0.2 : 0.32, 5); c.translate(Math.sin(a) * r * 0.98, r * 0.42 + (i % 2 ? 0.1 : 0.16), L * 0.5 + Math.cos(a) * r * 0.98); crown.push(c); }
  g.add(mesh(geo.merge(crown), M.iron));
  const eyes = [];
  for (const sx of [1, -1]) { const e = new THREE.SphereGeometry(0.045, 8, 6); e.translate(sx * r * 0.36, 0.0, L * 0.5 + r * 1.08); eyes.push(e); }
  g.add(mesh(geo.merge(eyes), M.furnace, false));
  return g;
}

function placeholderFor(id, o, d, M) {
  const u = o.userData, L = u.length, r = u.radius;
  switch (u.part) {
    case 'ribcage': return ribcagePlaceholder(d, M);
    case 'gate': return gatePlaceholder(d, M, u.side === 'l' ? 1 : -1);
    case 'pelvis': {
      const [w, h, l] = d.pelvis.size;
      const parts = [geo.box(w * 0.55, h * 0.8, l, 0, 0, 0)];
      for (const sx of [1, -1]) { const s = new THREE.SphereGeometry(0.3, 12, 9); s.scale(0.8, 1, 1.1); s.translate(sx * w * 0.42, 0.02, -0.05); parts.push(s); }
      const tail = new THREE.ConeGeometry(0.12, 0.5, 6); tail.rotateX(-Math.PI / 2 - 0.4); tail.translate(0, -0.05, -l / 2 - 0.2); parts.push(tail);
      return mesh(geo.merge(parts), M.bone);
    }
    case 'lumbar_seg': case 'neck_seg': {
      const parts = [geo.limb(L, r, r * 0.92, 1.25)];
      const spike = new THREE.ConeGeometry(r * 0.45, r * 2.2, 5); spike.rotateX(Math.PI / 2 - 0.5); spike.translate(0, L * 0.5, r * 1.5); parts.push(spike);
      return mesh(geo.merge(parts), u.part === 'neck_seg' ? M.skin : M.bone);
    }
    case 'head': return headPlaceholder(d, M);
    case 'palm': {
      const p = d.arm.hand.palm;
      const g = new THREE.BoxGeometry(p.width, p.length, p.thickness); g.translate(0, p.length / 2, 0);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) if (pos.getY(i) < 0.01) pos.setX(i, pos.getX(i) * 0.55); // narrower at the wrist
      const k = new THREE.SphereGeometry(p.thickness * 1.1, 10, 8);
      return mesh(geo.merge([g, k]), M.skin);
    }
    case 'finger_seg': {
      const parts = [geo.limb(L, r, r * 0.8, 1.5)];
      if (u.tip) { const claw = new THREE.ConeGeometry(r * 0.85, L * 0.45, 6); claw.translate(0, L + L * 0.2, 0); parts.push(claw); }
      return mesh(geo.merge(parts), u.tip ? M.joint : M.bone);
    }
    case 'foot': {
      const f = d.leg.foot;
      const g = new THREE.BoxGeometry(f.width, 0.14, f.length); g.translate(0, -0.06, f.length / 2 - 0.08);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) if (pos.getZ(i) > f.length / 2) { pos.setX(i, pos.getX(i) * 1.5); pos.setY(i, pos.getY(i) * 0.6 - 0.02); }
      const heel = new THREE.SphereGeometry(0.15, 10, 8);
      return mesh(geo.merge([g, heel]), M.skin);
    }
    case 'arrow': {
      const shaft = new THREE.CylinderGeometry(0.014, 0.014, L, 5); shaft.translate(0, L / 2, 0);
      const f1 = geo.box(0.12, 0.2, 0.008, 0, L - 0.12, 0), f2 = geo.box(0.008, 0.2, 0.12, 0, L - 0.12, 0);
      return mesh(geo.merge([shaft, f1, f2]), M.wood);
    }
    case 'spear_broken': {
      const shaft = new THREE.CylinderGeometry(0.03, 0.035, L, 6); shaft.translate(0, L / 2, 0);
      const tip = new THREE.ConeGeometry(0.05, 0.14, 4); tip.rotateZ(0.5); tip.translate(0.02, L + 0.05, 0);
      return mesh(geo.merge([shaft, tip]), M.wood);
    }
    default: {
      // long bones: arms and legs
      const taper = { arm_upper: 0.78, arm_mid: 0.8, arm_fore: 0.7, leg_thigh: 0.72, leg_shin: 0.62 }[u.part] ?? 0.8;
      return mesh(geo.limb(L, r, r * taper), M.bone);
    }
  }
}

export function buildPlaceholders(rig, materials = makeMaterials()) {
  rig.materials = materials;
  for (const id in rig.seg) {
    const o = rig.seg[id];
    const ph = new THREE.Group(); ph.name = 'ph';
    ph.add(placeholderFor(id, o, rig.data, materials));
    o.add(ph);
    const real = new THREE.Group(); real.name = 'real'; real.visible = false;
    o.add(real);
    o.userData.ph = ph; o.userData.real = real; o.userData.hasReal = false;
  }
  const core = rig.seg.ribcage.getObjectByName('furnace_core'), light = rig.seg.ribcage.getObjectByName('furnace_light');
  rig.furnaceTargets = [materials.furnace];
  rig.furnaceUpdate = (intensity, gate) => {
    for (const m of rig.furnaceTargets) m.emissiveIntensity = 0.15 + intensity * 1.3;
    if (light) light.intensity = intensity * (6 + 30 * gate);
  };
  rig.partMode = 'placeholder';
  rig.setPartMode = (mode) => {
    rig.partMode = mode;
    for (const id in rig.seg) {
      const u = rig.seg[id].userData;
      const useReal = mode === 'real' && u.hasReal;
      u.real.visible = useReal; u.ph.visible = !useReal;
      // the furnace core and its light stay on in both modes unless the real ribcage brings its own
      if (id === 'ribcage' && useReal && !rig.realHasFurnace) { u.ph.visible = true; u.ph.children[0].children.forEach((c) => { c.visible = c.name === 'furnace_core' || c.name === 'furnace_light'; }); }
      else if (id === 'ribcage') u.ph.children[0].children.forEach((c) => { c.visible = true; });
    }
  };
  return rig;
}

// ---- quality pass helpers ---------------------------------------------------------------------------------------------
function glbExtensions(buf) {
  try { const dv = new DataView(buf); const n = dv.getUint32(12, true); return JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, n))).extensionsUsed || []; } catch { return []; }
}
// The game's shared KTX2 loader (one transcoder worker pool). Callers do not hand a renderer to loadParts, so when
// nothing has initialised it yet (the boss lab) the GPU formats are probed on a throw-away WebGL2 context.
let _ktx2 = null;
async function bossKTX2Loader() {
  if (_ktx2) return _ktx2;
  const { sharedKTX2Loader } = await import('../opt.js');
  const k = sharedKTX2Loader();
  if (!k.workerConfig) {
    const c = document.createElement('canvas'); c.width = c.height = 4;
    const gl = c.getContext('webgl2');
    k.detectSupport({ isWebGPURenderer: false, extensions: { has: (n) => !!(gl && gl.getExtension(n)), get: (n) => gl && gl.getExtension(n) } });
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return (_ktx2 = k);
}
export const BOSS_ANISO = 8;      // the hands and forearms are seen at grazing angles all fight long
function tuneTextures(root) {
  const seen = new Set();
  root.traverse((m) => {
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) {
        const t = mat[k]; if (!t || seen.has(t)) continue; seen.add(t);
        t.anisotropy = BOSS_ANISO;
        // KTX2 files carry their own mip chain; anything else gets trilinear mips from the GPU
        if (!t.isCompressedTexture) { t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; }
        t.needsUpdate = true;
      }
    }
  });
}

/**
 * Load the assembled creature (public/boss/gate_mother.glb, built by boss/scripts/assemble.py).
 * The file has one node per rigid segment, named exactly as the segment; everything under such a node that is not
 * itself a segment (part mesh, joint ball, sinew sleeve, gate leaf, furnace core) is already expressed in the
 * segment frame, so it is re-parented under the segment's "real" group with its local transform untouched: no
 * fitting, no scaling of the segment itself. Left/right and repeated parts are instances of one geometry.
 * Resolves to { loaded, attached:[ids], missing:[ids], reason, tris, materials }. Never throws: a missing or broken
 * file leaves the placeholders in place.
 */
export async function loadParts(rig, url = '/boss/gate_mother.glb') {
  const result = { loaded: false, attached: [], missing: [], reason: '', tris: 0, materials: [] };
  try {
    const res = await fetch(url);
    if (!res.ok) { result.reason = `HTTP ${res.status}`; return result; }
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 12 || new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== 'glTF') { result.reason = 'not a glb'; return result; }
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    // quality pass: the file is meshopt-compressed with KTX2 (Basis) textures; plain GLBs still load without either
    const need = glbExtensions(buf);
    if (need.includes('EXT_meshopt_compression')) loader.setMeshoptDecoder((await import('three/addons/libs/meshopt_decoder.module.js')).MeshoptDecoder);
    if (need.includes('KHR_texture_basisu')) loader.setKTX2Loader(await bossKTX2Loader());
    const gltf = await new Promise((ok, bad) => loader.parse(buf, '', ok, bad));
    tuneTextures(gltf.scene);
    const mats = new Map();
    rig.real = { materials: mats, furnaceCore: null, ribMaterial: null, coreMaterial: null };
    for (const id in rig.seg) {
      const seg = rig.seg[id], u = seg.userData;
      const node = gltf.scene.getObjectByName(id);
      if (!node) { if (!u.optionalPart) result.missing.push(id); continue; }
      const kids = node.children.filter((c) => !(c.name in rig.seg));
      if (!kids.length) { result.missing.push(id); continue; }
      for (const k of kids) {
        u.real.add(k);
        k.traverse((m) => {
          if (!m.isMesh) return;
          const mat = m.material; mats.set(mat.name, mat);
          const core = /furnace/i.test(mat.name);
          m.castShadow = !core; m.receiveShadow = !core;
          // quality pass: small grafts are flagged so the lower tiers can drop them from the shadow pass (setShadowDetail)
          m.userData.gmSmall = /__graft_(hand|shield|helm|bundle|ladder)|__ball_|arrow_|spear_|__tendons|__pad|__heel|__eye/.test(k.name) || /claw|finger/.test(id);
          result.tris += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
          if (core) { rig.real.furnaceCore = m; rig.real.coreMaterial = mat; rig.realHasFurnace = true; }
          if (/ribcage/i.test(mat.name) && mat.emissiveMap) rig.real.ribMaterial = mat;
        });
      }
      u.hasReal = true;
      result.attached.push(id);
    }
    result.materials = [...mats.keys()];
    // quality pass tier switch: 'high' = everything casts shadows; 'medium' / 'low' = the small grafts, fingers, joint
    // caps and arrows stay out of the shadow map (about 45 % fewer boss triangles in that pass; they only ever shadowed
    // the body they sit on). Starts from the game's quality setting (?quality= or the stored tier), 'auto' counts as high.
    rig.setShadowDetail = (tier) => {
      const full = tier !== 'medium' && tier !== 'low';
      for (const id of result.attached) rig.seg[id].userData.real.traverse((m) => { if (m.isMesh && m.userData.gmSmall) m.castShadow = full; });
      rig.shadowDetail = full ? 'high' : tier;
    };
    let tier = 'high';
    try { tier = new URLSearchParams(window.location.search).get('quality') || window.localStorage.getItem('blight.quality.v2') || 'high'; } catch { /* private mode */ }
    rig.setShadowDetail(tier);
    result.loaded = result.attached.length > 0;
    if (!result.loaded) result.reason = 'no node names matched the rig';
  } catch (e) { result.reason = String(e && e.message ? e.message : e); }
  return result;
}
