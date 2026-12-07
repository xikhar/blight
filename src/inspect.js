// Inspection tools: M cycles a close-up camera lock over the body parts (Shift+M returns to the
// normal follow camera), V overlays the wireframe, N swaps every material for a plain white one.
import * as THREE from 'three';

// a/b: bone (or node) names, t: where between them the camera looks, up: extra height (m),
// dist: camera distance (m), yaw: camera angle around the part, 0 = in front of the knight,
// +90 deg = at the knight's left, 180 deg = behind.
const D = Math.PI / 180;
const PARTS = [
  { name: 'Helmet', a: 'Head', up: 0.09, dist: 0.85, yaw: 20 * D },
  { name: 'Cuirass (front)', a: 'spine_03', b: 'spine_02', t: 0.4, dist: 1.15, yaw: 0 },
  { name: 'Cuirass (back)', a: 'spine_03', b: 'spine_02', t: 0.4, dist: 1.25, yaw: 180 * D },
  { name: 'Left pauldron', a: 'upperarm_l', up: 0.03, dist: 0.8, yaw: 60 * D },
  { name: 'Right pauldron', a: 'upperarm_r', up: 0.03, dist: 0.8, yaw: -60 * D },
  { name: 'Left arm', a: 'lowerarm_l', dist: 0.8, yaw: 80 * D },
  { name: 'Right arm', a: 'lowerarm_r', dist: 0.8, yaw: -80 * D },
  { name: 'Left gauntlet', a: 'hand_l', b: 'lowerarm_l', t: 0.25, dist: 0.6, yaw: 110 * D },
  { name: 'Right gauntlet', a: 'hand_r', b: 'lowerarm_r', t: 0.25, dist: 0.6, yaw: -70 * D },
  { name: 'Waist and tassets', a: 'pelvis', up: -0.06, dist: 1.1, yaw: 15 * D },
  { name: 'Left leg', a: 'calf_l', b: 'thigh_l', t: 0.15, dist: 1.0, yaw: 35 * D },
  { name: 'Right leg', a: 'calf_r', b: 'thigh_r', t: 0.15, dist: 1.0, yaw: -35 * D },
  { name: 'Left sabaton', a: 'foot_l', b: 'ball_l', t: 0.5, dist: 0.65, yaw: 50 * D, pitch: 0.45 },
  { name: 'Right sabaton', a: 'foot_r', b: 'ball_r', t: 0.5, dist: 0.65, yaw: -50 * D, pitch: 0.45 },
  { name: 'Sword', mesh: 'Sword', dist: 1.2, yaw: -70 * D },
  { name: 'Shield', mesh: 'Shield', dist: 1.2, yaw: 80 * D },
  { name: 'Cape', a: 'spine_02', b: 'pelvis', t: 0.6, dist: 1.6, yaw: 180 * D },
  { name: 'Tabard', a: 'pelvis', up: -0.3, dist: 1.2, yaw: 0 },
];

export function createInspector({ model, scene, cameraRig, controller, cloth, config }) {
  const find = (n) => (n ? model.getObjectByName(n) : null);
  const parts = PARTS.map((p) => ({ ...p, A: find(p.a), B: find(p.b), M: find(p.mesh) })).filter((p) => p.A || p.M);

  // ---- part lock camera
  let index = -1;
  let saved = null;
  const pos = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const box = new THREE.Box3();

  const label = document.createElement('div');
  label.style.cssText =
    'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);padding:8px 16px;border-radius:8px;background:rgba(10,14,18,.78);color:#e8eef2;font:600 14px/1.3 system-ui,sans-serif;letter-spacing:.02em;pointer-events:none;z-index:20;display:none;text-align:center';
  document.body.appendChild(label);
  const flags = { wire: false, white: false };
  const refreshLabel = () => {
    const bits = [];
    if (index >= 0) bits.push(`${parts[index].name}  <span style="opacity:.6;font-weight:400">${index + 1}/${parts.length} · M next · Shift+M exit · drag to rotate · wheel to zoom</span>`);
    const modes = [flags.wire && 'wireframe', flags.white && 'white model'].filter(Boolean).join(' + ');
    if (modes) bits.push(`<span style="opacity:.75;font-weight:400">${modes}</span>`);
    label.innerHTML = bits.join('<br>');
    label.style.display = bits.length ? 'block' : 'none';
  };

  const partPos = (p) => {
    if (p.M) {
      const g = p.M.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      box.copy(g.boundingBox).getCenter(pos).applyMatrix4(p.M.matrixWorld);
    } else {
      pos.setFromMatrixPosition(p.A.matrixWorld);
      if (p.B) pos.lerp(tmp.setFromMatrixPosition(p.B.matrixWorld), p.t ?? 0.5);
      pos.y += p.up || 0;
    }
    return pos;
  };

  const enter = (i) => {
    if (!parts.length) return;
    if (index < 0) {
      saved = { yaw: cameraRig.yaw, pitch: cameraRig.pitch, distance: cameraRig.distance, min: cameraRig.cfg.minDistance, occluders: cameraRig.occluders };
      cameraRig.cfg.minDistance = 0.3;
      cameraRig.occluders = []; // do not let scenery push the close-up camera around
    }
    index = ((i % parts.length) + parts.length) % parts.length;
    const p = parts[index];
    cameraRig.yaw = controller.yaw + p.yaw;
    cameraRig.pitch = p.pitch ?? 0.12;
    cameraRig.distance = p.dist;
    refreshLabel();
  };
  const exit = () => {
    if (index < 0) return;
    index = -1;
    cameraRig.cfg.minDistance = saved.min;
    cameraRig.occluders = saved.occluders;
    cameraRig.yaw = saved.yaw;
    cameraRig.pitch = saved.pitch;
    cameraRig.distance = saved.distance;
    saved = null;
    refreshLabel();
  };

  // ---- wireframe overlay + plain white model
  const meshes = [];
  const seen = new Set();
  const collect = (o) => {
    if (o.isMesh && !seen.has(o) && !o.userData.inspectOverlay) {
      seen.add(o);
      meshes.push(o);
    }
  };
  const gather = () => {
    model.traverse(collect);
    for (const c of cloth?.cloths || []) if (c.mesh) collect(c.mesh);
  };

  const wireMat = new THREE.MeshBasicMaterial({ color: 0x35e0ff, wireframe: true, transparent: true, opacity: 0.55, fog: false, toneMapped: false });
  const wireDark = new THREE.MeshBasicMaterial({ color: 0x10161c, wireframe: true, transparent: true, opacity: 0.8, fog: false, toneMapped: false });
  const overlays = [];
  const buildOverlays = () => {
    gather();
    for (const o of meshes) {
      if (o.userData.inspectWire) continue;
      let w;
      if (o.isSkinnedMesh) {
        w = new THREE.SkinnedMesh(o.geometry, wireMat);
        w.bind(o.skeleton, o.bindMatrix);
        w.frustumCulled = false;
      } else {
        w = new THREE.Mesh(o.geometry, wireMat);
        w.frustumCulled = o.frustumCulled;
      }
      w.userData.inspectOverlay = true;
      w.castShadow = false;
      w.receiveShadow = false;
      w.renderOrder = 5;
      o.add(w); // identity child: follows the mesh's own transform
      o.userData.inspectWire = w;
      overlays.push(w);
    }
  };

  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xa9a9a9, roughness: 0.7, metalness: 0, side: THREE.DoubleSide });
  const originals = new Map();
  const offsetOn = (m, on) => {
    // push the solid surface back a little so the wire lines on top of it do not z-fight
    m.polygonOffset = on;
    m.polygonOffsetFactor = 1;
    m.polygonOffsetUnits = 1;
  };
  const apply = () => {
    gather();
    if (flags.wire) buildOverlays();
    for (const w of overlays) {
      w.visible = flags.wire && w.parent.visible;
      w.material = flags.white ? wireDark : wireMat;
    }
    for (const o of meshes) {
      if (flags.white) {
        if (!originals.has(o)) originals.set(o, o.material);
        o.material = whiteMat;
      } else if (originals.has(o)) {
        o.material = originals.get(o);
        originals.delete(o);
      }
      for (const m of [].concat(o.material)) offsetOn(m, flags.wire);
    }
    light.visible = flags.white || index >= 0;
    light.intensity = flags.white ? 0.5 : 1.6;
    refreshLabel();
  };

  // a soft light riding on the camera so close-ups and the white model are readable in the dusk scene
  const light = new THREE.DirectionalLight(0xffffff, 1.6);
  light.visible = false;
  light.castShadow = false;
  scene.add(light, light.target);

  return {
    get active() {
      return index >= 0;
    },
    get part() {
      return index >= 0 ? parts[index].name : null;
    },
    get flags() {
      return { ...flags };
    },
    parts: parts.map((p) => p.name),
    next() {
      enter(index + 1);
      light.visible = true;
    },
    goto(i) {
      enter(i);
      light.visible = true;
    },
    reset() {
      exit();
      light.visible = flags.white;
    },
    toggleWire() {
      flags.wire = !flags.wire;
      apply();
    },
    toggleWhite() {
      flags.white = !flags.white;
      apply();
    },
    /** Camera focus while a part is locked, else null. Call after the skeleton has been posed. */
    focus() {
      if (index < 0) return null;
      cameraRig.height = 0;
      return partPos(parts[index]);
    },
    update() {
      if (!light.visible) return;
      light.position.copy(cameraRig.camera.position);
      light.target.position.copy(cameraRig.target);
    },
  };
}
