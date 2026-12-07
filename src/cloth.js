// ---------------------------------------------------------------------------
// Real-time cloth: small-step XPBD (verlet) with
//   - stretch + bend distance constraints solved pin-outward,
//   - long-range tethers to the nearest pin and a one-sided strain limiter
//     (keeps total and per-edge stretch bounded under any motion),
//   - a max-distance leash to the skinned "authored drape" of the source mesh,
//   - sphere / tapered-capsule / oriented-box colliders that are interpolated
//     across substeps and apply friction relative to the moving collider,
//   - optional layering against another cloth (cape rides outside the tabard).
//
//   const colliders = createColliders(specs, resolveBone, { scale, model });
//   const cloth = createCloth({ name, mesh | grid, pins, colliders, params });
//   per frame:  colliders.update();  cloth.beginFrame(dt, ctx);
//               for each substep s:   colliders.setAlpha((s+1)/n); cloth.substep(dt/n, (s+1)/n);
//               cloth.endFrame();
//   (cloth.update(dt, ctx) does all of that for a single cloth.)
//
// Simulation runs in world space. Pinned particles follow bones (rigid pins)
// or the skinned source mesh (skinned pins); everything else is free.
// ---------------------------------------------------------------------------
import * as THREE from 'three';

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _one = new THREE.Vector3(1, 1, 1);

// ---------------------------------------------------------------- colliders

/**
 * specs:
 *   { name, type:'sphere',  bone, radius, offset? }
 *   { name, type:'capsule', a, b, radius, radiusB?, offsetA?, offsetB? }   (tapered when radiusB is given)
 *   { name, type:'box',     bone, center:[x,y,z], half:[x,y,z] }           (oriented with the bone)
 *   { name, type:'meshCapsule', mesh, radius, trim?:[t0,t1] }              (fitted along the long axis of a rigid mesh)
 *   { name, type:'meshBoxes',   mesh, strips, pad? }                       (thin boxes fitted to slices of a rigid, curved plate)
 * Bone / mesh names go through resolveBone(alias) -> Object3D | null. Offsets are metres in bone-local axes.
 * Instead of offset / offsetA / offsetB a point can be authored as at / atA / atB: a position in the
 * model's own space in the pose the rig is in when createColliders() runs (the bind pose), which is
 * then frozen into the bone's local frame. `space` is the model root those coordinates live in.
 */
export function createColliders(specs, resolveBone, { scale = 1, space = null } = {}) {
  const list = [];
  const boxes = [];
  const missing = [];

  const push = (c) => {
    c.a = new THREE.Vector3();
    c.b = new THREE.Vector3();
    c.a0 = new THREE.Vector3();
    c.b0 = new THREE.Vector3();
    c.a1 = new THREE.Vector3();
    c.b1 = new THREE.Vector3();
    c.da = new THREE.Vector3(); // displacement of a / b over the current substep (for friction)
    c.db = new THREE.Vector3();
    c.index = list.length;
    list.push(c);
  };
  const pushBox = (name, node, center, half) => {
    const c = {
      name,
      type: 'box',
      node,
      center: new THREE.Vector3().fromArray(center),
      half: new THREE.Vector3().fromArray(half),
      p0: new THREE.Vector3(),
      p1: new THREE.Vector3(),
      q0: new THREE.Quaternion(),
      q1: new THREE.Quaternion(),
      m: new THREE.Matrix4(),
      mInv: new THREE.Matrix4(),
      mPrev: new THREE.Matrix4(),
      radius: Math.sqrt(half[0] * half[0] + half[1] * half[1] + half[2] * half[2]), // bounding radius, for culling
      boxIndex: boxes.length,
    };
    c.thin = half[0] <= half[1] && half[0] <= half[2] ? 0 : half[1] <= half[2] ? 1 : 2;
    boxes.push(c);
    push(c);
  };

  for (const s of specs) {
    if (s.type === 'meshCapsule' || s.type === 'meshBoxes') {
      const mesh = resolveBone(s.mesh);
      if (!mesh || !mesh.geometry) {
        missing.push(s.name);
        continue;
      }
      const pos = mesh.geometry.attributes.position;
      const bb = new THREE.Box3().setFromBufferAttribute(pos);
      const size = bb.getSize(new THREE.Vector3()).toArray();
      const lo = bb.min.toArray();
      const order = [0, 1, 2].sort((i, j) => size[j] - size[i]); // longest first
      if (s.type === 'meshCapsule') {
        // centre line = centroid of the vertices in the two end thirds of the long axis
        const ax = order[0];
        const trim = s.trim || [0, 1];
        const ends = [new THREE.Vector3(), new THREE.Vector3()];
        const n = [0, 0];
        for (let i = 0; i < pos.count; i++) {
          _v.fromBufferAttribute(pos, i);
          const t = (_v.getComponent(ax) - lo[ax]) / size[ax];
          const e = t < 0.35 ? 0 : t > 0.65 ? 1 : -1;
          if (e < 0) continue;
          ends[e].add(_v);
          n[e]++;
        }
        ends[0].multiplyScalar(1 / Math.max(n[0], 1));
        ends[1].multiplyScalar(1 / Math.max(n[1], 1));
        // extend the centre line to the trimmed bbox ends
        const dir = ends[1].clone().sub(ends[0]);
        const k = (t) => (lo[ax] + size[ax] * t - ends[0].getComponent(ax)) / (dir.getComponent(ax) || 1);
        const A = ends[0].clone().addScaledVector(dir, k(trim[0]));
        const B = ends[0].clone().addScaledVector(dir, k(trim[1]));
        push({ name: s.name, type: 'capsule', radius: s.radius * scale, radiusB: (s.radiusB ?? s.radius) * scale, boneA: mesh, boneB: mesh, offsetA: A, offsetB: B, localOffsets: true });
      } else {
        // slice the plate along its second-longest axis (the curved width) into thin boxes
        const ax = order[1];
        const strips = s.strips || 3;
        const pad = s.pad ?? 0;
        const sb = Array.from({ length: strips }, () => new THREE.Box3());
        for (let i = 0; i < pos.count; i++) {
          _v.fromBufferAttribute(pos, i);
          const t = (_v.getComponent(ax) - lo[ax]) / size[ax];
          const k = Math.min(strips - 1, Math.floor(t * strips));
          sb[k].expandByPoint(_v);
          // overlap neighbours a little so there is no seam
          const f = t * strips - k;
          if (f < 0.15 && k > 0) sb[k - 1].expandByPoint(_v);
          if (f > 0.85 && k < strips - 1) sb[k + 1].expandByPoint(_v);
        }
        sb.forEach((b, k) => {
          if (b.isEmpty()) return;
          const c = b.getCenter(new THREE.Vector3());
          const h = b.getSize(new THREE.Vector3()).multiplyScalar(0.5).addScalar(pad);
          pushBox(`${s.name}${k}`, mesh, c.toArray(), h.toArray());
        });
      }
      continue;
    }
    if (s.type === 'box') {
      const node = resolveBone(s.bone);
      if (!node) {
        missing.push(s.name);
        continue;
      }
      pushBox(s.name, node, s.center || [0, 0, 0], s.half);
      continue;
    }
    const boneA = resolveBone(s.type === 'sphere' ? s.bone : s.a ?? s.bone);
    const boneB = s.type === 'capsule' ? resolveBone(s.b ?? s.a ?? s.bone) : null;
    if (!boneA || (s.type === 'capsule' && !boneB)) {
      missing.push(s.name);
      continue;
    }
    const atA = s.at || s.atA;
    const local = !!atA;
    const toLocal = (bone, at) => bone.worldToLocal(space ? space.localToWorld(new THREE.Vector3().fromArray(at)) : new THREE.Vector3().fromArray(at));
    push({
      name: s.name,
      type: s.type,
      radius: s.radius * scale,
      radiusB: (s.radiusB ?? s.radius) * scale,
      boneA,
      boneB,
      offsetA: local ? toLocal(boneA, atA) : new THREE.Vector3().fromArray(s.offset || s.offsetA || [0, 0, 0]),
      offsetB: local ? (s.atB ? toLocal(boneB, s.atB) : new THREE.Vector3()) : new THREE.Vector3().fromArray(s.offsetB || [0, 0, 0]),
      localOffsets: local,
    });
  }

  const helper = new THREE.Group();
  helper.name = 'ClothColliderHelpers';
  helper.visible = false;
  // debug look: translucent shells that the armour occludes (teal showing = collider outside the plate,
  // i.e. where cloth floats; plate showing = armour outside the collider) plus a faint x-ray wireframe
  const shell = new THREE.MeshBasicMaterial({ color: 0x35e0c0, transparent: true, opacity: 0.22, depthWrite: false, fog: false });
  const shellBox = new THREE.MeshBasicMaterial({ color: 0xffb040, transparent: true, opacity: 0.28, depthWrite: false, fog: false, side: THREE.DoubleSide });
  const mat = new THREE.MeshBasicMaterial({ color: 0x9ffff0, wireframe: true, transparent: true, opacity: 0.07, depthTest: false, fog: false });
  const matBox = new THREE.MeshBasicMaterial({ color: 0xffd080, wireframe: true, transparent: true, opacity: 0.25, depthTest: false, fog: false });
  let helpersBuilt = false;
  let first = true;

  function worldPoint(bone, offset, out, local) {
    if (local) return out.copy(offset).applyMatrix4(bone.matrixWorld);
    // offset is in metres along the bone's local axes (bone scale ignored).
    out.setFromMatrixPosition(bone.matrixWorld);
    if (offset.lengthSq() > 0) {
      bone.getWorldQuaternion(_q);
      out.add(_v.copy(offset).applyQuaternion(_q));
    }
    return out;
  }

  /** Sample the rig. Call once per frame after the skeleton's world matrices are current. */
  function update() {
    for (const c of list) {
      if (c.type === 'box') {
        c.p0.copy(c.p1);
        c.q0.copy(c.q1);
        c.node.matrixWorld.decompose(c.p1, c.q1, _s);
        if (first) {
          c.p0.copy(c.p1);
          c.q0.copy(c.q1);
        }
        continue;
      }
      c.a0.copy(c.a1);
      c.b0.copy(c.b1);
      worldPoint(c.boneA, c.offsetA, c.a1, c.localOffsets);
      if (c.type === 'capsule') worldPoint(c.boneB, c.offsetB, c.b1, c.localOffsets);
      else c.b1.copy(c.a1);
      if (first) {
        c.a0.copy(c.a1);
        c.b0.copy(c.b1);
      }
    }
    first = false;
    setAlpha(1, 1);
    if (helper.visible) updateHelpers();
  }

  /** Position the colliders at fraction `alpha` of the frame; `dAlpha` = size of the substep (for collider velocity). */
  function setAlpha(alpha, dAlpha = 0) {
    const prevA = Math.max(0, alpha - dAlpha);
    for (const c of list) {
      if (c.type === 'box') {
        _w.lerpVectors(c.p0, c.p1, prevA);
        _q.slerpQuaternions(c.q0, c.q1, prevA);
        c.mPrev.compose(_w, _q, _one);
        _w.lerpVectors(c.p0, c.p1, alpha);
        _q.slerpQuaternions(c.q0, c.q1, alpha);
        c.m.compose(_w, _q, _one);
        c.mInv.copy(c.m).invert();
        c.a.copy(c.center).applyMatrix4(c.m);
        c.b.copy(c.a);
        continue;
      }
      c.a.lerpVectors(c.a0, c.a1, alpha);
      c.b.lerpVectors(c.b0, c.b1, alpha);
      c.da.subVectors(c.a1, c.a0).multiplyScalar(alpha - prevA);
      c.db.subVectors(c.b1, c.b0).multiplyScalar(alpha - prevA);
    }
  }

  /** Forget the previous frame (after a teleport). */
  function snap() {
    first = true;
    update();
  }

  /** Rigidly shift the stored previous-frame samples (keeps substep interpolation valid across a teleport). */
  function translate(dx, dy, dz) {
    _v.set(dx, dy, dz);
    for (const c of list) {
      if (c.type === 'box') c.p1.add(_v), c.p0.add(_v);
      else c.a1.add(_v), c.b1.add(_v), c.a0.add(_v), c.b0.add(_v);
    }
  }

  function updateHelpers() {
    if (!helpersBuilt) {
      for (const c of list) {
        let geo;
        if (c.type === 'box') geo = new THREE.BoxGeometry(c.half.x * 2, c.half.y * 2, c.half.z * 2, 1, 2, 1);
        else if (c.type === 'sphere') geo = new THREE.SphereGeometry(c.radius, 14, 10);
        else {
          // tapered capsule: lathe profile between the two end spheres
          const len = Math.max(c.a1.distanceTo(c.b1), 1e-3);
          const pts = [];
          for (let i = 0; i <= 5; i++) pts.push(new THREE.Vector2(Math.sin((i / 5) * Math.PI * 0.5) * c.radius, -len / 2 - Math.cos((i / 5) * Math.PI * 0.5) * c.radius));
          for (let i = 5; i >= 0; i--) pts.push(new THREE.Vector2(Math.sin((i / 5) * Math.PI * 0.5) * c.radiusB, len / 2 + Math.cos((i / 5) * Math.PI * 0.5) * c.radiusB));
          geo = new THREE.LatheGeometry(pts, 14);
        }
        const m = new THREE.Mesh(geo, c.type === 'box' ? shellBox : shell);
        m.renderOrder = 998;
        m.userData.collider = c;
        const wire = new THREE.Mesh(geo, c.type === 'box' ? matBox : mat);
        wire.renderOrder = 999;
        m.add(wire);
        helper.add(m);
      }
      helpersBuilt = true;
    }
    for (const m of helper.children) {
      const c = m.userData.collider;
      if (c.type === 'box') {
        m.position.copy(c.center).applyQuaternion(c.q1).add(c.p1);
        m.quaternion.copy(c.q1);
        continue;
      }
      m.position.addVectors(c.a1, c.b1).multiplyScalar(0.5);
      if (c.type === 'capsule') {
        _v.subVectors(c.b1, c.a1);
        if (_v.lengthSq() > 1e-8) m.quaternion.setFromUnitVectors(_up, _v.normalize());
      }
    }
  }

  /**
   * Signed distance from a world point to the union of colliders at their end-of-frame pose
   * (negative = inside). Returns { d, name }.
   */
  function signedDistance(p, out = {}) {
    let best = Infinity;
    let name = null;
    for (const c of list) {
      let d;
      if (c.type === 'box') {
        _m.compose(c.p1, c.q1, _one).invert();
        _v.copy(p).applyMatrix4(_m).sub(c.center);
        const qx = Math.abs(_v.x) - c.half.x;
        const qy = Math.abs(_v.y) - c.half.y;
        const qz = Math.abs(_v.z) - c.half.z;
        d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
      } else {
        _v.subVectors(c.b1, c.a1);
        const len2 = _v.lengthSq();
        let t = len2 > 1e-10 ? _w.subVectors(p, c.a1).dot(_v) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        d = _w.copy(c.a1).addScaledVector(_v, t).distanceTo(p) - (c.radius + (c.radiusB - c.radius) * t);
      }
      if (d < best) {
        best = d;
        name = c.name;
      }
    }
    out.d = best;
    out.name = name;
    return out;
  }

  return { list, boxes, missing, helper, update, setAlpha, snap, translate, signedDistance };
}

// ---------------------------------------------------------------- grid spec

/**
 * Build an indexed plane geometry from a grid spec.
 * grid: { cols, rows, position(u, v, out:Vector3) -> world position }
 * u runs across (0..1), v runs down from the pinned edge (0..1).
 */
export function buildGridGeometry(grid) {
  const { cols, rows } = grid;
  const n = cols * rows;
  const pos = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const u = c / (cols - 1);
      const v = r / (rows - 1);
      grid.position(u, v, _v);
      pos[i * 3] = _v.x;
      pos[i * 3 + 1] = _v.y;
      pos[i * 3 + 2] = _v.z;
      uv[i * 2] = u;
      uv[i * 2 + 1] = 1 - v;
    }
  }
  const idx = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i = r * cols + c;
      // alternate the diagonal so the cloth has no directional bias
      if ((r + c) % 2 === 0) idx.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
      else idx.push(i, i + cols, i + cols + 1, i, i + cols + 1, i + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// ---------------------------------------------------------------- materials

/** Double-sided, alpha-tested "tattered" cloth material generated on a canvas. */
export function createTatteredMaterial({ color = 0x5a1016, seed = 1, tatter = 0.16, holes = 5 } = {}) {
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const W = 256;
  const H = 512;

  // alpha: ragged hem, frayed side nicks, a few holes / slits
  const ac = document.createElement('canvas');
  ac.width = W;
  ac.height = H;
  const a = ac.getContext('2d');
  a.fillStyle = '#fff';
  a.fillRect(0, 0, W, H);
  a.fillStyle = '#000';
  a.beginPath();
  a.moveTo(0, H);
  let x = 0;
  while (x < W) {
    const depth = H * tatter * (0.15 + rnd() * rnd());
    a.lineTo(x, H - depth);
    x += 4 + rnd() * 22;
    a.lineTo(x, H - H * tatter * 0.1 * rnd());
    x += 2 + rnd() * 10;
  }
  a.lineTo(W, H);
  a.closePath();
  a.fill();
  for (const side of [0, W]) {
    for (let i = 0; i < 9; i++) {
      const y = H * (0.3 + rnd() * 0.7);
      const d = 4 + rnd() * 14 * (y / H);
      a.beginPath();
      a.moveTo(side, y - 5 - rnd() * 8);
      a.lineTo(side === 0 ? d : W - d, y);
      a.lineTo(side, y + 5 + rnd() * 8);
      a.fill();
    }
  }
  for (let i = 0; i < holes; i++) {
    const hx = W * (0.12 + rnd() * 0.76);
    const hy = H * (0.45 + rnd() * 0.45);
    a.save();
    a.translate(hx, hy);
    a.rotate((rnd() - 0.5) * 0.6);
    a.beginPath();
    a.ellipse(0, 0, 2 + rnd() * 5, 6 + rnd() * 22, 0, 0, Math.PI * 2);
    a.fill();
    a.restore();
  }

  // colour: woven noise, grime gradient toward the hem
  const cc = document.createElement('canvas');
  cc.width = W;
  cc.height = H;
  const c = cc.getContext('2d');
  const base = new THREE.Color(color);
  c.fillStyle = `#${base.getHexString()}`;
  c.fillRect(0, 0, W, H);
  const img = c.getImageData(0, 0, W, H);
  for (let y = 0; y < H; y++) {
    for (let xx = 0; xx < W; xx++) {
      const i = (y * W + xx) * 4;
      const weave = ((xx % 3 === 0 ? 1 : 0) + (y % 3 === 0 ? 1 : 0)) * 0.05;
      const n = (rnd() - 0.5) * 0.14 - weave;
      const grime = 1 - 0.55 * Math.pow(y / H, 2.2);
      for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] * (1 + n) * grime));
    }
  }
  c.putImageData(img, 0, 0);

  const map = new THREE.CanvasTexture(cc);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const alphaMap = new THREE.CanvasTexture(ac);
  return new THREE.MeshStandardMaterial({
    map,
    alphaMap,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.92,
    metalness: 0,
    envMapIntensity: 0.6,
  });
}

// ---------------------------------------------------------------- cloth

const DEFAULTS = {
  substeps: 10,
  iterations: 1, // constraint sweeps per substep (small steps beat many iterations)
  gravity: -9.81,
  damping: 1.0, // 1/s exponential velocity decay
  stretchCompliance: 0, // m/N; 0 = inextensible
  bendCompliance: 0.006, // m/N on the across-edge distance constraints (lower = stiffer cloth)
  maxStrain: 0.03, // hard per-edge stretch cap enforced by the one-sided limiter
  tetherSlack: 0.02, // long-range tether to nearest pin: geodesic length * (1 + slack)
  leash: null, // { base, gain, pow, calm }: max distance (m) from the skinned drape = base + gain * (pinDistance/maxPinDistance)^pow; x `calm` in calm states
  // restoring behaviour toward the skinned drape (velocity-neutral drift, no spring):
  //   tauCalm / tauAction : time constants (s) of the lateral (across-the-panel) relaxation in calm states / during actions
  //   untangleTau         : time constant of the full 3D blend used by the untangle fallback
  restore: { tauCalm: 0.45, tauAction: 2.5, untangleTau: 0.12 },
  thickness: 0.012, // collision margin added to every collider
  layerOffset: 0, // extra margin for this cloth (stacks cape outside tabard on shared colliders)
  friction: 0.15,
  worldInertia: 0.85, // 1 = full world-space inertia, 0 = cloth glued to character frame
  maxSpeed: 14, // m/s clamp per particle
  groundY: 0.012,
  pinThreshold: 0.5,
  pinCollisionRamp: 0.16, // m below a pin over which collision response fades in
  maxPush: 0.02, // m a collider may move a particle per substep
  gravityScale: 1, // heavy wool: > 1 raises the gravity-to-inertia ratio (hangs dead, swings less, settles sooner)
  floorFriction: 0.6, // share of the sliding velocity lost per substep on the ground (cloth lying on flagstones stays put)
  cone: null, // { maxAngle, cap }: max angle (deg) between pin -> particle and the owning bone's down axis (see setCone)
  // quadratic aerodynamic drag along the surface normal: a = drag * vn * |vn| (+ a little linear term)
  wind: { direction: [-0.6, 0, -0.8], strength: 1.2, gustStrength: 2.4, gustFrequency: 0.22, drag: 0.3, linearDrag: 0.12 },
};

/**
 * createCloth({
 *   name,
 *   mesh,        // THREE.Mesh | THREE.SkinnedMesh already in the scene graph (world matrices current), OR
 *   grid,        // { cols, rows, position(u,v,out) } -> procedural panel
 *   pins,        // rigid pins: [{ indices:[...] | row:0 | test:(i,u,v)=>bool, bone:Object3D }]
 *   pinWeights,  // optional Float32Array per render-vertex (overrides _PIN / COLOR_0.r lookup)
 *   pinBone,     // bone used for pinned vertices of a NON-skinned mesh
 *   rigidPins,   // true: pin a skinned mesh's pinned vertices rigidly to pinBone too (a pinned edge that is
 *                //       skinned across several bones tears when they move apart; rigid pins never stretch)
 *   colliders,   // result of createColliders()
 *   material,    // optional override
 *   space,       // Object3D the rest shape rides on for resets (the character root); default: world
 *   params,      // see DEFAULTS
 * })
 */
export function createCloth(opts) {
  return new Cloth(opts);
}

export class Cloth {
  constructor({ name = 'Cloth', mesh = null, grid = null, pins = [], pinWeights = null, pinBone = null, rigidPins = false, colliders = null, material = null, params = {}, space = null }) {
    this.name = name;
    this.params = { ...DEFAULTS, ...params, wind: { ...DEFAULTS.wind, ...(params.wind || {}) } };
    this.colliders = colliders;
    this.source = mesh;
    this.enabled = true;
    this.time = 0;
    this.layerOver = null; // { cloth, margin, ref } set by layerOutside()
    this.calm = 1; // 0 = mid-action (loose leash, weak restore) .. 1 = calm (tight leash, drape restores); set by the owner every frame
    // lateral frame (see setLateral): world axis across the panel + a point on its centre line, kept current by the owner
    this.latAxis = null;
    this.latOrigin = null;
    this.lat0 = null; // authored lateral coordinate of every particle in that frame
    this.untangleT = 0; // seconds of untangle blend left
    this.untangles = 0;
    this.track = false; // per-frame worst-case bookkeeping (tests / debug HUD)
    this.worst = { stretch: 1, penetration: 0, penetrationDepth: 0, resets: 0 };

    // ---- gather render vertices in world space
    let srcGeo;
    let worldPos;
    const skinned = (this.skinned = !!(mesh && mesh.isSkinnedMesh));
    if (mesh) {
      srcGeo = mesh.geometry;
      const count = srcGeo.attributes.position.count;
      worldPos = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        mesh.getVertexPosition(i, _v).applyMatrix4(mesh.matrixWorld);
        _v.toArray(worldPos, i * 3);
      }
    } else if (grid) {
      srcGeo = buildGridGeometry(grid);
      worldPos = srcGeo.attributes.position.array.slice();
    } else {
      throw new Error('createCloth: need `mesh` or `grid`');
    }
    const vcount = worldPos.length / 3;

    // ---- pin weights from attributes
    if (!pinWeights && mesh) {
      const pa = srcGeo.attributes._pin || srcGeo.attributes._PIN;
      const ca = srcGeo.attributes.color;
      if (pa) {
        pinWeights = new Float32Array(vcount);
        for (let i = 0; i < vcount; i++) pinWeights[i] = pa.getX(i);
        this.pinSource = '_PIN';
      } else if (ca) {
        pinWeights = new Float32Array(vcount);
        for (let i = 0; i < vcount; i++) pinWeights[i] = ca.getX(i);
        this.pinSource = 'COLOR_0.r';
      }
    }

    // An untouched COLOR_0 is white everywhere (= everything pinned). Treat that as
    // "no pin data" and pin the top 8% of the mesh height instead so it still simulates.
    if (pinWeights && mesh) {
      let all = true;
      for (let i = 0; i < vcount && all; i++) all = pinWeights[i] >= this.params.pinThreshold;
      if (all) {
        console.warn(`[cloth] "${name}": every vertex is pinned via ${this.pinSource}; pinning the top edge instead`);
        pinWeights = null;
      }
    }
    if (!pinWeights && mesh && pins.length === 0) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < vcount; i++) {
        lo = Math.min(lo, worldPos[i * 3 + 1]);
        hi = Math.max(hi, worldPos[i * 3 + 1]);
      }
      pinWeights = new Float32Array(vcount);
      for (let i = 0; i < vcount; i++) pinWeights[i] = worldPos[i * 3 + 1] >= hi - (hi - lo) * 0.08 ? 1 : 0;
      this.pinSource = 'auto-top-edge';
    }

    // ---- weld render vertices into particles
    const vmap = new Uint32Array(vcount);
    const keyToP = new Map();
    const ppos = [];
    const pvert = [];
    for (let i = 0; i < vcount; i++) {
      const x = worldPos[i * 3];
      const y = worldPos[i * 3 + 1];
      const z = worldPos[i * 3 + 2];
      const key = `${Math.round(x * 1e4)}_${Math.round(y * 1e4)}_${Math.round(z * 1e4)}`;
      let p = keyToP.get(key);
      if (p === undefined) {
        p = ppos.length / 3;
        keyToP.set(key, p);
        ppos.push(x, y, z);
        pvert.push(i);
      }
      vmap[i] = p;
    }
    const n = (this.count = ppos.length / 3);
    this.vmap = vmap;
    this.pvert = Uint32Array.from(pvert); // representative render vertex per particle (skinned drape lookup)
    this.pos = new Float32Array(ppos);
    this.prev = new Float32Array(ppos);
    this.skin = new Float32Array(ppos); // skinned drape target (world), refreshed every frame
    this.space = space;
    this.restLocal = new Float32Array(ppos); // rest shape in `space` coordinates (a strain-free state to reset to)
    if (space) {
      for (let i = 0; i < n; i++) {
        space.worldToLocal(_v.fromArray(ppos, i * 3));
        _v.toArray(this.restLocal, i * 3);
      }
    }
    this.normals = new Float32Array(n * 3);
    this.invMass = new Float32Array(n).fill(1);
    this.contact = new Uint8Array(n);
    this.pinStart = new Float32Array(n * 3);
    this.pos0 = new Float32Array(ppos); // start-of-frame particle / drape positions (relative speed clamp)
    this.skin0 = new Float32Array(ppos);
    this.dampScale = 1;
    this.coneUp = null; // world up axis of the bone the panel hangs from + outward direction (see setCone)
    this.coneOut = null;
    this.coneAngle = Math.PI;
    this.pinTarget = new Float32Array(n * 3);

    // ---- pins
    this.pinned = []; // { p, bone, local } | { p, vert } (skinned)
    const pinnedSet = new Set();
    const addRigid = (p, bone) => {
      if (pinnedSet.has(p) || !bone) return;
      pinnedSet.add(p);
      const local = bone.worldToLocal(new THREE.Vector3(this.pos[p * 3], this.pos[p * 3 + 1], this.pos[p * 3 + 2]));
      this.pinned.push({ p, bone, local });
    };
    if (pinWeights) {
      for (let i = 0; i < vcount; i++) {
        if (pinWeights[i] < this.params.pinThreshold) continue;
        const p = vmap[i];
        if (skinned && !(rigidPins && pinBone)) {
          if (!pinnedSet.has(p)) {
            pinnedSet.add(p);
            this.pinned.push({ p, vert: i });
          }
        } else addRigid(p, pinBone || (mesh && mesh.parent));
      }
    }
    for (const pin of pins) {
      if (pin.indices) for (const i of pin.indices) addRigid(vmap[i], pin.bone);
      if (grid && (pin.row !== undefined || pin.test)) {
        for (let r = 0; r < grid.rows; r++) {
          for (let c = 0; c < grid.cols; c++) {
            const i = r * grid.cols + c;
            const hit = pin.row !== undefined ? r === pin.row : pin.test(i, c / (grid.cols - 1), r / (grid.rows - 1));
            if (hit) addRigid(vmap[i], pin.bone);
          }
        }
      }
    }
    for (const p of pinnedSet) this.invMass[p] = 0;
    if (this.pinned.length === 0) console.warn(`[cloth] "${name}" has no pinned vertices - it will fall to the ground`);

    // ---- edges from triangles
    const index = srcGeo.index ? srcGeo.index.array : Uint32Array.from({ length: vcount }, (_, i) => i);
    const tris = new Uint32Array(index.length);
    for (let i = 0; i < index.length; i++) tris[i] = vmap[index[i]];
    this.tris = tris;
    const edges = new Map();
    const addEdge = (i, j, opp) => {
      if (i === j) return;
      const key = i < j ? i * n + j : j * n + i;
      let e = edges.get(key);
      if (!e) edges.set(key, (e = { i, j, opp: [] }));
      e.opp.push(opp);
    };
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t];
      const b = tris[t + 1];
      const c = tris[t + 2];
      addEdge(a, b, c);
      addEdge(b, c, a);
      addEdge(c, a, b);
    }
    const dist = (i, j) => Math.sqrt((this.pos[i * 3] - this.pos[j * 3]) * (this.pos[i * 3] - this.pos[j * 3]) + (this.pos[i * 3 + 1] - this.pos[j * 3 + 1]) * (this.pos[i * 3 + 1] - this.pos[j * 3 + 1]) + (this.pos[i * 3 + 2] - this.pos[j * 3 + 2]) * (this.pos[i * 3 + 2] - this.pos[j * 3 + 2]));

    // ---- geodesic distance to the nearest pin (Dijkstra over the edge graph) -> tethers + solve order
    const adj = Array.from({ length: n }, () => []);
    let edgeSum = 0;
    for (const e of edges.values()) {
      const d = dist(e.i, e.j);
      adj[e.i].push([e.j, d]);
      adj[e.j].push([e.i, d]);
      edgeSum += d;
    }
    this.avgEdge = edgeSum / Math.max(edges.size, 1);
    const pinDist = (this.pinDist = new Float64Array(n).fill(Infinity)); // float64: the heap compares against these values
    const anchor = (this.anchor = new Int32Array(n).fill(-1));
    {
      // simple binary heap
      const heap = [];
      const pushH = (d, p) => {
        heap.push([d, p]);
        let i = heap.length - 1;
        while (i > 0) {
          const k = (i - 1) >> 1;
          if (heap[k][0] <= heap[i][0]) break;
          [heap[k], heap[i]] = [heap[i], heap[k]];
          i = k;
        }
      };
      const popH = () => {
        const top = heap[0];
        const last = heap.pop();
        if (heap.length) {
          heap[0] = last;
          let i = 0;
          for (;;) {
            const l = i * 2 + 1;
            const r = l + 1;
            let m = i;
            if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
            if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
            if (m === i) break;
            [heap[m], heap[i]] = [heap[i], heap[m]];
            i = m;
          }
        }
        return top;
      };
      for (const p of pinnedSet) {
        pinDist[p] = 0;
        anchor[p] = p;
        pushH(0, p);
      }
      while (heap.length) {
        const [d, p] = popH();
        if (d > pinDist[p]) continue;
        for (const [q, w] of adj[p]) {
          if (d + w < pinDist[q]) {
            pinDist[q] = d + w;
            anchor[q] = anchor[p];
            pushH(d + w, q);
          }
        }
      }
    }
    let maxPinDist = 0;
    for (let i = 0; i < n; i++) if (Number.isFinite(pinDist[i])) maxPinDist = Math.max(maxPinDist, pinDist[i]);
    this.maxPinDist = maxPinDist || 1;
    // tether length = straight-line rest distance to the anchor, never longer than the geodesic
    this.tetherLen = new Float32Array(n);
    for (let i = 0; i < n; i++) this.tetherLen[i] = anchor[i] >= 0 && anchor[i] !== i ? Math.max(dist(i, anchor[i]), pinDist[i] * 0.97) : 0;
    // collision response fades in over the first centimetres below a pin, so pinned edges that sit
    // inside a collider's margin do not stretch the first row of free cloth
    this.collideW = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = Math.min(pinDist[i] / (this.params.pinCollisionRamp || 0.16), 1);
      this.collideW[i] = t * t * (3 - 2 * t);
    }
    this.maxDist = new Float32Array(n).fill(Infinity);
    this.setLeash(this.params.leash);

    // ---- constraints, ordered pin-outward so one Gauss-Seidel sweep carries corrections down the cloth
    const cons = [];
    for (const e of edges.values()) {
      const near = pinDist[e.i] <= pinDist[e.j] ? e.i : e.j;
      const far = near === e.i ? e.j : e.i;
      if (this.invMass[near] + this.invMass[far] > 0) cons.push({ i: near, j: far, rest: dist(near, far), kind: 0, key: pinDist[near] });
      if (e.opp.length === 2 && e.opp[0] !== e.opp[1]) {
        const [a, b] = pinDist[e.opp[0]] <= pinDist[e.opp[1]] ? e.opp : [e.opp[1], e.opp[0]];
        if (this.invMass[a] + this.invMass[b] > 0) cons.push({ i: a, j: b, rest: dist(a, b), kind: 1, key: pinDist[a] });
      }
    }
    cons.sort((p, q) => p.key - q.key);
    this.cI = Uint32Array.from(cons, (c) => c.i);
    this.cJ = Uint32Array.from(cons, (c) => c.j);
    this.cRest = Float32Array.from(cons, (c) => c.rest);
    this.cKind = Uint8Array.from(cons, (c) => c.kind);
    this.sIdx = Uint32Array.from(cons.map((c, i) => (c.kind === 0 ? i : -1)).filter((i) => i >= 0)); // structural edges
    // strain limiter tables: particles ordered pin-outward, each with its inbound edges (to neighbours
    // nearer a pin). Placing a particle only after all of its parents are final lets one pass bound
    // every edge, however violently the pins moved.
    {
      const rank = new Float64Array(n);
      for (let i = 0; i < n; i++) rank[i] = pinDist[i] + i * 1e-9;
      const order = Array.from({ length: n }, (_, i) => i).filter((i) => this.invMass[i] > 0 && Number.isFinite(pinDist[i])).sort((a, b) => rank[a] - rank[b]);
      const start = [0];
      const par = [];
      const len = [];
      // edges that run mostly across the cloth (both ends about equally far from a pin) are "lateral":
      // they are relaxed symmetrically instead, otherwise a particle placed between two already-final
      // row neighbours could not reach both
      const latI = [];
      const latJ = [];
      const latR = [];
      for (const j of order) {
        for (const [i, d] of adj[j]) {
          if (rank[i] >= rank[j]) continue;
          if (pinDist[j] - pinDist[i] > 0.35 * d || this.invMass[i] === 0) {
            par.push(i);
            len.push(d);
          } else {
            latI.push(i);
            latJ.push(j);
            latR.push(d);
          }
        }
        start.push(par.length);
      }
      this.limOrder = Uint32Array.from(order);
      this.limStart = Uint32Array.from(start);
      this.limParent = Uint32Array.from(par);
      this.limRest = Float32Array.from(len);
      // orient the lateral edges centre-outward along the pinned edge's long axis, so a single ordered
      // sweep can shorten a whole row that has been pushed outward (symmetric sweeps only diffuse that slowly)
      const mean = [0, 0, 0];
      const pins = [...pinnedSet];
      for (const p of pins) for (let a = 0; a < 3; a++) mean[a] += this.pos[p * 3 + a] / Math.max(pins.length, 1);
      let axis = [1, 0, 0];
      {
        // dominant direction of the pinned particles (power iteration on their covariance)
        const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
        for (const p of pins) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) cov[a * 3 + b] += (this.pos[p * 3 + a] - mean[a]) * (this.pos[p * 3 + b] - mean[b]);
        for (let it = 0; it < 24; it++) {
          const v = [0, 1, 2].map((a) => cov[a * 3] * axis[0] + cov[a * 3 + 1] * axis[1] + cov[a * 3 + 2] * axis[2]);
          const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
          if (l < 1e-12) break;
          axis = v.map((x) => x / l);
        }
      }
      const u = (i) => Math.abs((this.pos[i * 3] - mean[0]) * axis[0] + (this.pos[i * 3 + 1] - mean[1]) * axis[1] + (this.pos[i * 3 + 2] - mean[2]) * axis[2]);
      const lat = latI.map((i, e) => (u(i) <= u(latJ[e]) ? { i, j: latJ[e], r: latR[e], key: u(i) } : { i: latJ[e], j: i, r: latR[e], key: u(latJ[e]) }));
      lat.sort((a, b) => a.key - b.key);
      this.latI = Uint32Array.from(lat, (x) => x.i); // inner end (nearer the centre line)
      this.latJ = Uint32Array.from(lat, (x) => x.j); // outer end
      this.latRest = Float32Array.from(lat, (x) => x.r);
    }
    this.active = []; // colliders near this cloth this frame
    this.MAXC = 24; // per-particle collider candidates (narrow phase list, rebuilt every frame)
    this.cand = new Uint8Array(n * this.MAXC);
    this.candN = new Uint8Array(n);
    this.frame = 0;
    // flat adjacency (hill-climbing nearest-particle queries from another cloth)
    this.adjStart = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) this.adjStart[i + 1] = this.adjStart[i] + adj[i].length;
    this.adjList = new Uint32Array(this.adjStart[n]);
    for (let i = 0; i < n; i++) adj[i].forEach(([q], k) => (this.adjList[this.adjStart[i] + k] = q));
    this.layerCache = null;
    // skinning tables for the drape target (same maths as SkinnedMesh.applyBoneTransform, on flat arrays)
    if (skinned) {
      const si = srcGeo.attributes.skinIndex;
      const sw = srcGeo.attributes.skinWeight;
      this.skI = new Uint16Array(n * 4);
      this.skW = new Float32Array(n * 4);
      this.skP = new Float32Array(n * 3);
      for (let p = 0; p < n; p++) {
        const v = this.pvert[p];
        _v.fromBufferAttribute(srcGeo.attributes.position, v).applyMatrix4(mesh.bindMatrix);
        _v.toArray(this.skP, p * 3);
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += sw.getComponent(v, k);
        for (let k = 0; k < 4; k++) {
          this.skI[p * 4 + k] = si.getComponent(v, k);
          this.skW[p * 4 + k] = sw.getComponent(v, k) / (sum || 1);
        }
      }
    }
    this.boxSide = colliders && colliders.boxes.length ? new Int8Array(n * colliders.boxes.length) : null;
    // one-sided colliders (see setSided): per collider a world direction the cloth must stay on
    const nc = colliders ? colliders.list.length : 0;
    this.sideGroup = new Int8Array(nc).fill(-1); // collider index -> group
    this.sideGroups = []; // { dir: Vector3 (world, refreshed by the owner), up: number, reach: number }
    this.sideOn = new Uint8Array(nc);
    this.sideVec = new Float32Array(nc * 3);
    this.sideReach = new Float32Array(nc);
    // particles of the lower half of the panel (by distance from the pins): the part whose spread is monitored
    this.lowIdx = Uint32Array.from(Array.from({ length: n }, (_, i) => i).filter((i) => pinDist[i] > 0.5 * this.maxPinDist && Number.isFinite(pinDist[i])));

    // ---- render mesh (world space, identity transform)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(worldPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vcount * 3), 3).setUsage(THREE.DynamicDrawUsage));
    for (const name of ['uv', 'uv1', 'tangent']) if (srcGeo.attributes[name]) geo.setAttribute(name, srcGeo.attributes[name].clone());
    geo.setIndex(Array.from(index));
    let mat = material;
    if (!mat && mesh) {
      mat = mesh.material.clone();
      mat.side = THREE.DoubleSide;
      if (this.pinSource === 'COLOR_0.r') mat.vertexColors = false; // COLOR_0 carries pin weights, not paint
      if (mat.transparent) {
        // BLEND cloth sorts badly when double sided; alpha-test instead
        mat.transparent = false;
        mat.alphaTest = mat.alphaTest || 0.5;
      }
    }
    if (!mat) mat = createTatteredMaterial();
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = `${name}_Sim`;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    if (mesh) mesh.visible = false; // hide the source, keep it for skinned pin lookup
    this._computeNormals();
    this._writeGeometry();
  }

  setLeash(leash) {
    this.params.leash = leash;
    const { maxDist, pinDist, maxPinDist, count } = this;
    for (let i = 0; i < count; i++) maxDist[i] = leash && this.skinned ? leash.base + leash.gain * Math.pow(Math.min(pinDist[i] / maxPinDist, 1), leash.pow ?? 1) : Infinity;
    this.latSlack = new Float32Array(count).fill(Infinity);
    if (leash?.lat && this.skinned) for (let i = 0; i < count; i++) this.latSlack[i] = leash.lat.base + leash.lat.gain * Math.min(pinDist[i] / maxPinDist, 1);
  }

  /**
   * Keep this cloth on the outer side of `other` (e.g. cape over the back tabard). "Outer" is decided per particle
   * from the body-outward direction (collider `ref` -> particle), never from which side the particle happens to be
   * on, so a panel that crossed over during a spin is pushed back out instead of being locked in.
   */
  layerOutside(other, margin = 0.012, ref = null) {
    this.layerOver = { cloth: other, margin, ref, reach: Math.max(other.avgEdge * 1.6, 0.06) };
  }

  /**
   * Lateral frame of the panel: `axis` (world Vector3, across the panel) and `origin` (world Vector3 on the centre
   * line), both riding on the bone the panel hangs from and refreshed by the owner every frame. The authored
   * lateral coordinate of every particle is recorded now (bind pose); the restoring drift and the lateral leash
   * pull toward it. Unlike the skinned drape it does not follow the legs, so it is a clean "hangs straight" target.
   */
  setLateral(axis, origin) {
    this.latAxis = axis;
    this.latOrigin = origin;
    this.lat0 = new Float32Array(this.count);
    for (let i = 0; i < this.count; i++) this.lat0[i] = (this.pos[i * 3] - origin.x) * axis.x + (this.pos[i * 3 + 1] - origin.y) * axis.y + (this.pos[i * 3 + 2] - origin.z) * axis.z;
  }

  /**
   * One-sided colliders. groups: [{ dir: Vector3 (world; the owner keeps it current), up, reach, colliders: [names] }].
   * Against these colliders the cloth is not pushed out along the nearest normal but always toward `dir + up * worldUp`
   * (made perpendicular to a capsule's axis): cloth that a fast limb cut through ends up draped over the limb's outer
   * side again instead of straddling it or staying trapped on the body side.
   */
  setSided(groups) {
    this.sideGroups = groups;
    this.sideGroup.fill(-1);
    if (!this.colliders) return;
    groups.forEach((g, gi) => {
      for (const c of this.colliders.list) if (g.colliders.some((n) => c.name === n || c.name.replace(/\d+$/, '') === n)) this.sideGroup[c.index] = gi;
    });
  }

  /**
   * Max-angle constraint from the pin line. `up` / `out` are world Vector3s riding on the bone the panel hangs from (kept
   * current by the owner, like the lateral frame); the owner also writes `coneAngle` (radians) every frame. No particle
   * may sit further than that angle from the bone's own down axis, seen from its pin: the panel cannot fold up over the
   * belt onto the chest / helmet in a roll, stand as a tent on a lying body or flip horizontal in a swing.
   */
  setCone(up, out) {
    this.coneUp = up;
    this.coneOut = out;
  }

  _cone() {
    const U = this.coneUp;
    if (!U) return;
    const O = this.coneOut;
    const { pos, prev, invMass, anchor, count, collideW } = this;
    const ang = this.coneAngle;
    if (!(ang < Math.PI - 1e-3)) return;
    const cm = Math.cos(ang);
    const sm = Math.sin(ang);
    const ux = U.x, uy = U.y, uz = U.z;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const a = anchor[i];
      if (a < 0) continue;
      const o = i * 3;
      const ao = a * 3;
      const dx = pos[o] - pos[ao];
      const dy = pos[o + 1] - pos[ao + 1];
      const dz = pos[o + 2] - pos[ao + 2];
      const L = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (L < 0.02) continue;
      const h = dx * ux + dy * uy + dz * uz;
      if (h <= -cm * L) continue;
      // radial direction (perpendicular to up); straight above the pin: fall outward
      let rx = dx - h * ux;
      let ry = dy - h * uy;
      let rz = dz - h * uz;
      let rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
      if (rl < 1e-4) {
        rx = O.x; ry = O.y; rz = O.z;
        rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
      }
      const k = 0.5 * collideW[i];
      const ex = (pos[ao] + L * (-cm * ux + (sm * rx) / rl) - pos[o]) * k;
      const ey = (pos[ao + 1] + L * (-cm * uy + (sm * ry) / rl) - pos[o + 1]) * k;
      const ez = (pos[ao + 2] + L * (-cm * uz + (sm * rz) / rl) - pos[o + 2]) * k;
      // inelastic: half of the correction is taken out of the velocity as well, so the panel does not bounce off the limit
      pos[o] += ex; pos[o + 1] += ey; pos[o + 2] += ez;
      prev[o] += ex * 0.5; prev[o + 1] += ey * 0.5; prev[o + 2] += ez * 0.5;
    }
  }

  /**
   * Thin plates (the shield) against the middle of every structural edge: a particle-only test lets a coarse sheet
   * straddle the plate's rim with one end on either face. Both ends of an edge whose midpoint is inside the slab are
   * moved out through the face the edge belongs to (velocity-neutral).
   */
  _collideBoxEdges() {
    const boxes = this._boxes;
    if (!boxes || !boxes.length) return;
    const { pos, prev, invMass, cI, cJ, sIdx, boxSide, params } = this;
    const nBoxes = this.colliders.boxes.length;
    const pad = (params.thickness + params.layerOffset) * 0.6;
    const maxPush = params.maxPush;
    const gy = params.groundY;
    for (const c of boxes) {
      const e = c.mInv.elements;
      const m = c.m.elements;
      const T = c.thin;
      const H = (T === 0 ? c.half.x : T === 1 ? c.half.y : c.half.z) + pad;
      const nx = m[T * 4], ny = m[T * 4 + 1], nz = m[T * 4 + 2]; // world direction of the thin axis
      const R2 = (c.br + 0.05) * (c.br + 0.05);
      const near = this._boxEdges[c.boxIndex];
      const nn = this._boxEdgeN[c.boxIndex];
      for (let q = 0; q < nn; q++) {
        const k = near[q];
        const a = cI[k];
        const b = cJ[k];
        const i = a * 3;
        const j = b * 3;
        const x = (pos[i] + pos[j]) * 0.5;
        const y = (pos[i + 1] + pos[j + 1]) * 0.5;
        const z = (pos[i + 2] + pos[j + 2]) * 0.5;
        const ddx = x - c.bx, ddy = y - c.by, ddz = z - c.bz;
        if (ddx * ddx + ddy * ddy + ddz * ddz > R2) continue;
        const lx = e[0] * x + e[4] * y + e[8] * z + e[12] - c.center.x;
        const ly = e[1] * x + e[5] * y + e[9] * z + e[13] - c.center.y;
        const lz = e[2] * x + e[6] * y + e[10] * z + e[14] - c.center.z;
        const lt = T === 0 ? lx : T === 1 ? ly : lz;
        if (lt >= H || lt <= -H) continue;
        if ((T !== 0 && Math.abs(lx) > c.half.x) || (T !== 1 && Math.abs(ly) > c.half.y) || (T !== 2 && Math.abs(lz) > c.half.z)) continue;
        const sa = boxSide[a * nBoxes + c.boxIndex];
        const sb = boxSide[b * nBoxes + c.boxIndex];
        let sgn = sa || sb || (lt >= 0 ? 1 : -1); // (the end nearer the pins decides when the edge straddles the plate)
        let push = sgn * H - lt;
        // a plate lying on the ground: the cloth cannot go under it, it ends up on top
        if (y + ny * push < gy && ny * sgn < 0) {
          sgn = -sgn;
          push = sgn * H - lt;
        }
        if (sa !== sgn && invMass[a] !== 0) boxSide[a * nBoxes + c.boxIndex] = sgn;
        if (sb !== sgn && invMass[b] !== 0) boxSide[b * nBoxes + c.boxIndex] = sgn;
        if (push > maxPush) push = maxPush;
        else if (push < -maxPush) push = -maxPush;
        const px = nx * push, py = ny * push, pz = nz * push;
        if (invMass[a] !== 0) { pos[i] += px; pos[i + 1] += py; pos[i + 2] += pz; prev[i] += px; prev[i + 1] += py; prev[i + 2] += pz; }
        if (invMass[b] !== 0) { pos[j] += px; pos[j + 1] += py; pos[j + 2] += pz; prev[j] += px; prev[j + 1] += py; prev[j + 2] += pz; }
      }
    }
  }

  /** Per frame: the structural edges near each active plate (the per-substep edge test only walks these). */
  _cullBoxEdges() {
    const boxes = (this._boxes ||= []);
    boxes.length = 0;
    for (const c of this.active) if (c.type === 'box') boxes.push(c);
    if (!boxes.length) return;
    const { pos, cI, cJ, sIdx } = this;
    this._boxEdges ||= this.colliders.boxes.map(() => new Uint32Array(sIdx.length));
    this._boxEdgeN ||= new Uint32Array(this.colliders.boxes.length);
    for (const c of boxes) {
      const list = this._boxEdges[c.boxIndex];
      const R = c.br + 0.16; // + how far cloth can travel relative to the plate within one frame
      const R2 = R * R;
      let n = 0;
      for (let q = 0; q < sIdx.length; q++) {
        const k = sIdx[q];
        const i = cI[k] * 3;
        const j = cJ[k] * 3;
        const dx = (pos[i] + pos[j]) * 0.5 - c.bx;
        const dy = (pos[i + 1] + pos[j + 1]) * 0.5 - c.by;
        const dz = (pos[i + 2] + pos[j + 2]) * 0.5 - c.bz;
        if (dx * dx + dy * dy + dz * dz < R2) list[n++] = k;
      }
      this._boxEdgeN[c.boxIndex] = n;
    }
  }

  /** Structural edges whose ends sit on opposite faces of a thin plate, inside its outline (cloth cut by the shield). */
  plateCrossings() {
    let n = 0;
    if (!this.colliders) return 0;
    const { pos, cI, cJ, sIdx } = this;
    const l = [0, 0, 0, 0, 0, 0];
    for (const c of this.colliders.boxes) {
      _m.compose(c.p1, c.q1, _one).invert();
      const e = _m.elements;
      const T = c.thin;
      for (let q = 0; q < sIdx.length; q++) {
        const k = sIdx[q];
        for (let s = 0; s < 2; s++) {
          const o = (s ? cJ[k] : cI[k]) * 3;
          const x = pos[o], y = pos[o + 1], z = pos[o + 2];
          l[s * 3] = e[0] * x + e[4] * y + e[8] * z + e[12] - c.center.x;
          l[s * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13] - c.center.y;
          l[s * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14] - c.center.z;
        }
        if (l[T] * l[3 + T] >= 0) continue;
        const t = l[T] / (l[T] - l[3 + T]); // where the edge meets the plate's mid plane
        let inside = true;
        for (let ax = 0; ax < 3; ax++) if (ax !== T && Math.abs(l[ax] + (l[3 + ax] - l[ax]) * t) > c.half.getComponent(ax)) inside = false;
        if (inside) n++;
      }
    }
    return n;
  }

  _nearest(x, y, z, maxD) {
    const { pos, count } = this;
    let best = maxD * maxD;
    let bi = -1;
    for (let j = 0; j < count; j++) {
      const o = j * 3;
      const dx = pos[o] - x;
      const dy = pos[o + 1] - y;
      const dz = pos[o + 2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < best) {
        best = d2;
        bi = j;
      }
    }
    return bi;
  }

  /** Teleport-safe shift: moves every particle rigidly with the given world delta. */
  translate(dx, dy, dz) {
    for (const arr of [this.pos, this.prev, this.skin]) {
      for (let i = 0; i < this.count; i++) {
        arr[i * 3] += dx;
        arr[i * 3 + 1] += dy;
        arr[i * 3 + 2] += dz;
      }
    }
  }

  _updateTargets() {
    const { pinned, pinTarget, pinStart, pos, source, skin, count } = this;
    const gy = this.params.groundY * 0.5;
    if (this.skinned) {
      const bm = source.skeleton.boneMatrices;
      const e = _m.multiplyMatrices(source.matrixWorld, source.bindMatrixInverse).elements;
      const { skI, skW, skP } = this;
      for (let p = 0; p < count; p++) {
        const x = skP[p * 3];
        const y = skP[p * 3 + 1];
        const z = skP[p * 3 + 2];
        let ax = 0;
        let ay = 0;
        let az = 0;
        for (let k = 0; k < 4; k++) {
          const w = skW[p * 4 + k];
          if (w === 0) continue;
          const o = skI[p * 4 + k] * 16;
          ax += w * (bm[o] * x + bm[o + 4] * y + bm[o + 8] * z + bm[o + 12]);
          ay += w * (bm[o + 1] * x + bm[o + 5] * y + bm[o + 9] * z + bm[o + 13]);
          az += w * (bm[o + 2] * x + bm[o + 6] * y + bm[o + 10] * z + bm[o + 14]);
        }
        skin[p * 3] = e[0] * ax + e[4] * ay + e[8] * az + e[12];
        skin[p * 3 + 1] = e[1] * ax + e[5] * ay + e[9] * az + e[13];
        skin[p * 3 + 2] = e[2] * ax + e[6] * ay + e[10] * az + e[14];
      }
    }
    for (const pin of pinned) {
      const o = pin.p * 3;
      pinStart[o] = pos[o];
      pinStart[o + 1] = pos[o + 1];
      pinStart[o + 2] = pos[o + 2];
      if (pin.bone) {
        _v.copy(pin.local).applyMatrix4(pin.bone.matrixWorld);
        pinTarget[o] = _v.x;
        pinTarget[o + 1] = _v.y;
        pinTarget[o + 2] = _v.z;
      } else {
        pinTarget[o] = skin[o];
        pinTarget[o + 1] = skin[o + 1];
        pinTarget[o + 2] = skin[o + 2];
      }
      // a pinned edge pressed onto the flagstones (shoulders in a roll, the body lying dead) stays on top of them
      if (pinTarget[o + 1] < gy) pinTarget[o + 1] = gy;
    }
  }

  _computeNormals() {
    const { pos, normals, tris } = this;
    normals.fill(0);
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t] * 3;
      const b = tris[t + 1] * 3;
      const c = tris[t + 2] * 3;
      const e1x = pos[b] - pos[a];
      const e1y = pos[b + 1] - pos[a + 1];
      const e1z = pos[b + 2] - pos[a + 2];
      const e2x = pos[c] - pos[a];
      const e2y = pos[c + 1] - pos[a + 1];
      const e2z = pos[c + 2] - pos[a + 2];
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
      normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
      normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const l = Math.sqrt(normals[i] * normals[i] + (normals[i + 1]) * (normals[i + 1]) + (normals[i + 2]) * (normals[i + 2])) || 1;
      normals[i] /= l;
      normals[i + 1] /= l;
      normals[i + 2] /= l;
    }
  }

  _writeGeometry() {
    const { pos, normals, vmap } = this;
    const gp = this.mesh.geometry.attributes.position;
    const gn = this.mesh.geometry.attributes.normal;
    const pa = gp.array;
    const na = gn.array;
    for (let i = 0; i < vmap.length; i++) {
      const p = vmap[i] * 3;
      const o = i * 3;
      pa[o] = pos[p]; pa[o + 1] = pos[p + 1]; pa[o + 2] = pos[p + 2];
      na[o] = normals[p]; na[o + 1] = normals[p + 1]; na[o + 2] = normals[p + 2];
    }
    gp.needsUpdate = true;
    gn.needsUpdate = true;
  }

  /** Broad phase: colliders whose swept bounds come near this cloth's bounds this frame. */
  _cullColliders() {
    const { pos, count, pinTarget, pinned } = this;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      if (pos[o] < x0) x0 = pos[o];
      if (pos[o] > x1) x1 = pos[o];
      if (pos[o + 1] < y0) y0 = pos[o + 1];
      if (pos[o + 1] > y1) y1 = pos[o + 1];
      if (pos[o + 2] < z0) z0 = pos[o + 2];
      if (pos[o + 2] > z1) z1 = pos[o + 2];
    }
    for (const pin of pinned) {
      const o = pin.p * 3;
      if (pinTarget[o] < x0) x0 = pinTarget[o];
      if (pinTarget[o] > x1) x1 = pinTarget[o];
      if (pinTarget[o + 1] < y0) y0 = pinTarget[o + 1];
      if (pinTarget[o + 1] > y1) y1 = pinTarget[o + 1];
      if (pinTarget[o + 2] < z0) z0 = pinTarget[o + 2];
      if (pinTarget[o + 2] > z1) z1 = pinTarget[o + 2];
    }
    const m = 0.2;
    const active = this.active;
    active.length = 0;
    if (!this.colliders) return;
    for (const c of this.colliders.list) {
      let ax, ay, az, bx, by, bz, r;
      if (c.type === 'box') {
        ax = Math.min(c.p0.x, c.p1.x); bx = Math.max(c.p0.x, c.p1.x);
        ay = Math.min(c.p0.y, c.p1.y); by = Math.max(c.p0.y, c.p1.y);
        az = Math.min(c.p0.z, c.p1.z); bz = Math.max(c.p0.z, c.p1.z);
        r = c.radius + c.center.length();
      } else {
        ax = Math.min(c.a0.x, c.a1.x, c.b0.x, c.b1.x); bx = Math.max(c.a0.x, c.a1.x, c.b0.x, c.b1.x);
        ay = Math.min(c.a0.y, c.a1.y, c.b0.y, c.b1.y); by = Math.max(c.a0.y, c.a1.y, c.b0.y, c.b1.y);
        az = Math.min(c.a0.z, c.a1.z, c.b0.z, c.b1.z); bz = Math.max(c.a0.z, c.a1.z, c.b0.z, c.b1.z);
        r = Math.max(c.radius, c.radiusB);
      }
      r += m;
      if (bx + r < x0 || ax - r > x1 || by + r < y0 || ay - r > y1 || bz + r < z0 || az - r > z1) continue;
      // bounding sphere of the collider's sweep over this frame (narrow-phase candidate test)
      if (c.type === 'box') {
        c.bx = (c.p0.x + c.p1.x) * 0.5; c.by = (c.p0.y + c.p1.y) * 0.5; c.bz = (c.p0.z + c.p1.z) * 0.5;
        c.br = c.radius + c.center.length() + c.p0.distanceTo(c.p1) * 0.5;
      } else {
        c.bx = (c.a0.x + c.a1.x + c.b0.x + c.b1.x) * 0.25; c.by = (c.a0.y + c.a1.y + c.b0.y + c.b1.y) * 0.25; c.bz = (c.a0.z + c.a1.z + c.b0.z + c.b1.z) * 0.25;
        let d = 0;
        for (const q of [c.a0, c.a1, c.b0, c.b1]) d = Math.max(d, Math.sqrt((q.x - c.bx) * (q.x - c.bx) + (q.y - c.by) * (q.y - c.by) + (q.z - c.bz) * (q.z - c.bz)));
        c.br = d + Math.max(c.radius, c.radiusB);
      }
      active.push(c);
    }
    // one-sided colliders: outer direction for this frame, perpendicular to the capsule axis
    const { sideGroup, sideGroups, sideOn, sideVec, sideReach } = this;
    for (const c of active) {
      const gi = sideGroup[c.index];
      sideOn[c.index] = 0;
      if (gi < 0 || c.type === 'box') continue;
      const g = sideGroups[gi];
      let bx = g.dir.x;
      let by = g.dir.y + (g.up || 0);
      let bz = g.dir.z;
      if (c.type === 'capsule') {
        const ax = c.b1.x - c.a1.x;
        const ay = c.b1.y - c.a1.y;
        const az = c.b1.z - c.a1.z;
        const al = Math.sqrt(ax * ax + ay * ay + az * az);
        if (al > 1e-4) {
          const d = (bx * ax + by * ay + bz * az) / (al * al);
          bx -= ax * d;
          by -= ay * d;
          bz -= az * d;
        }
      }
      const bl = Math.sqrt(bx * bx + by * by + bz * bz);
      if (bl < 0.45 * Math.hypot(g.dir.x, g.dir.y + (g.up || 0), g.dir.z)) continue; // limb points along the outer direction: plain radial response
      const o = c.index * 3;
      sideVec[o] = bx / bl;
      sideVec[o + 1] = by / bl;
      sideVec[o + 2] = bz / bl;
      sideReach[c.index] = 1 + (g.reach ?? 0.1) / Math.max(c.radius, 0.02);
      sideOn[c.index] = 1;
    }
    // per-particle candidate lists
    const { cand, candN, MAXC, invMass } = this;
    const reach = 0.12 + this.params.thickness + this.params.layerOffset;
    const na = Math.min(active.length, 255);
    for (let i = 0; i < count; i++) {
      let k = 0;
      if (invMass[i] !== 0) {
        const o = i * 3;
        const x = pos[o];
        const y = pos[o + 1];
        const z = pos[o + 2];
        const base = i * MAXC;
        for (let a = 0; a < na && k < MAXC; a++) {
          const c = active[a];
          const dx = x - c.bx;
          const dy = y - c.by;
          const dz = z - c.bz;
          const R = c.br + reach;
          if (dx * dx + dy * dy + dz * dz < R * R) cand[base + k++] = a;
        }
      }
      candN[i] = k;
    }
  }

  /** neutral = true: pure position projection (previous positions move along, no friction) */
  _collide(neutral = false) {
    const { pos, prev, invMass, count, params, contact, boxSide, cand, candN, MAXC, collideW } = this;
    const list = this.active;
    const nBoxes = this.colliders ? this.colliders.boxes.length : 0;
    const pad = params.thickness + params.layerOffset;
    const keep = 1 - params.friction;
    const keepFloor = 1 - Math.max(params.friction, params.floorFriction ?? 0);
    const gy = params.groundY;
    const maxPush = params.maxPush;
    const { sideOn, sideVec, sideReach } = this;
    const sideCore = params.sideCore ?? 1; // share of R^2 (lateral offset from the limb axis, seen along the outer direction) that is one-sided
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      let x = pos[o];
      let y = pos[o + 1];
      let z = pos[o + 2];
      let hit = false;
      let cx_ = 0, cy_ = 0, cz_ = 0; // collider displacement at the contact over this substep
      let floor = false;
      if (y < gy) {
        y = gy;
        hit = true;
        floor = true;
      }
      const cb = i * MAXC;
      const cn = candN[i];
      // candidates are visited last-to-first: limbs and props before the torso, so where a raised thigh and the
      // fauld both claim a particle (the hip crease) the torso has the last word and the cloth is squeezed out
      // along the limb instead of into the plates
      for (let k = cn - 1; k >= 0; k--) {
        const c = list[cand[cb + k]];
        if (c.type === 'box') {
          const e = c.mInv.elements;
          const lx = e[0] * x + e[4] * y + e[8] * z + e[12] - c.center.x;
          const ly = e[1] * x + e[5] * y + e[9] * z + e[13] - c.center.y;
          const lz = e[2] * x + e[6] * y + e[10] * z + e[14] - c.center.z;
          const T = c.thin;
          const lt = T === 0 ? lx : T === 1 ? ly : lz;
          const H = (T === 0 ? c.half.x : T === 1 ? c.half.y : c.half.z) + pad;
          const si = i * nBoxes + c.boxIndex;
          if ((T !== 0 && Math.abs(lx) > c.half.x + pad) || (T !== 1 && Math.abs(ly) > c.half.y + pad) || (T !== 2 && Math.abs(lz) > c.half.z + pad)) {
            boxSide[si] = lt > 0 ? 1 : -1; // beside the plate: free to pass round its rim
            continue;
          }
          let sgn = boxSide[si];
          if (lt >= H || lt <= -H) {
            const now = lt > 0 ? 1 : -1;
            // clear of the plate. Inside its outline a change of face can only mean the particle was carried through
            // (tethers, leash, limiter): within 8 cm it is brought back, further away the new side is accepted
            if (sgn === 0 || sgn === now || lt > H + 0.08 || lt < -H - 0.08) {
              boxSide[si] = now;
              continue;
            }
          }
          if (sgn === 0) sgn = lt >= 0 ? 1 : -1;
          const m = c.m.elements;
          // a plate lying on the ground: cloth cannot be pushed out underneath it, it ends up on top
          if (m[T * 4 + 1] * sgn < 0 && m[T * 4 + 1] * (sgn * H - lt) + y < gy) sgn = -sgn;
          boxSide[si] = sgn;
          const nlx = (T === 0 ? sgn * H : lx) + c.center.x;
          const nly = (T === 1 ? sgn * H : ly) + c.center.y;
          const nlz = (T === 2 ? sgn * H : lz) + c.center.z;
          x = m[0] * nlx + m[4] * nly + m[8] * nlz + m[12];
          y = m[1] * nlx + m[5] * nly + m[9] * nlz + m[13];
          z = m[2] * nlx + m[6] * nly + m[10] * nlz + m[14];
          const q = c.mPrev.elements;
          cx_ = x - (q[0] * nlx + q[4] * nly + q[8] * nlz + q[12]);
          cy_ = y - (q[1] * nlx + q[5] * nly + q[9] * nlz + q[13]);
          cz_ = z - (q[2] * nlx + q[6] * nly + q[10] * nlz + q[14]);
          hit = true;
          continue;
        }
        let px = c.a.x;
        let py = c.a.y;
        let pz = c.a.z;
        let R = c.radius;
        let t = 0;
        if (c.type === 'capsule') {
          const abx = c.b.x - px;
          const aby = c.b.y - py;
          const abz = c.b.z - pz;
          const len2 = abx * abx + aby * aby + abz * abz;
          t = len2 > 1e-10 ? ((x - px) * abx + (y - py) * aby + (z - pz) * abz) / len2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          px += abx * t;
          py += aby * t;
          pz += abz * t;
          R += (c.radiusB - R) * t;
        }
        R += pad;
        const dx = x - px;
        const dy = y - py;
        const dz = z - pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (sideOn[c.index] === 1) {
          // one-sided: the particle must sit on the outer side of the collider along b (see setSided)
          const so = c.index * 3;
          const bx = sideVec[so];
          const by = sideVec[so + 1];
          const bz = sideVec[so + 2];
          const u = dx * bx + dy * by + dz * bz;
          const lat2 = d2 - u * u;
          // only the middle of the limb (seen along b) is one-sided; cloth that touches its flank is pushed out
          // radially like on any collider, so it slides round the limb instead of being walked through its core
          if (lat2 >= R * R * sideCore) {
            if (d2 < R * R && d2 > 1e-12) {
              const s = 1 + (R / Math.sqrt(d2) - 1) * collideW[i];
              x = px + dx * s;
              y = py + dy * s;
              z = pz + dz * s;
              cx_ = c.da.x + (c.db.x - c.da.x) * t;
              cy_ = c.da.y + (c.db.y - c.da.y) * t;
              cz_ = c.da.z + (c.db.z - c.da.z) * t;
              hit = true;
            }
            continue;
          }
          {
            const sN = Math.sqrt(R * R - lat2);
            if (u < sN && u > -sN * sideReach[c.index]) {
              const push = (sN - u) * collideW[i];
              x += bx * push;
              y += by * push;
              z += bz * push;
              cx_ = c.da.x + (c.db.x - c.da.x) * t;
              cy_ = c.da.y + (c.db.y - c.da.y) * t;
              cz_ = c.da.z + (c.db.z - c.da.z) * t;
              hit = true;
            }
          }
          continue;
        }
        if (d2 < R * R && d2 > 1e-12) {
          const s = 1 + (R / Math.sqrt(d2) - 1) * collideW[i];
          x = px + dx * s;
          y = py + dy * s;
          z = pz + dz * s;
          cx_ = c.da.x + (c.db.x - c.da.x) * t;
          cy_ = c.da.y + (c.db.y - c.da.y) * t;
          cz_ = c.da.z + (c.db.z - c.da.z) * t;
          hit = true;
        }
      }
      contact[i] = hit ? 1 : 0;
      if (hit) {
        // a collider may move a particle at most `maxPush` per substep: deep overlaps (a limb swung through
        // the cloth) resolve over a few substeps instead of one violent shove the limiter has to undo
        const ex = x - pos[o];
        const ey = y - pos[o + 1];
        const ez = z - pos[o + 2];
        const e2 = ex * ex + ey * ey + ez * ez;
        if (e2 > maxPush * maxPush) {
          const f = maxPush / Math.sqrt(e2);
          x = pos[o] + ex * f;
          y = pos[o + 1] + ey * f;
          z = pos[o + 2] + ez * f;
          if (y < gy) y = gy;
        }
        if (neutral) {
          prev[o] += x - pos[o]; prev[o + 1] += y - pos[o + 1]; prev[o + 2] += z - pos[o + 2];
          pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
          continue;
        }
        pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
        // friction: bleed off the velocity relative to the (moving) collider; the ground grips harder than polished plate
        const kf = floor || y <= gy + 1e-4 ? keepFloor : keep;
        prev[o] = x - cx_ - (x - prev[o] - cx_) * kf;
        prev[o + 1] = y - cy_ - (y - prev[o + 1] - cy_) * kf;
        prev[o + 2] = z - cz_ - (z - prev[o + 2] - cz_) * kf;
      }
    }
  }

  /**
   * Strain limiter. Positions and previous positions move together, so it removes strain without
   * injecting velocity.
   *   down pass : walk the particles pin-outward and pull each one to within `limit` x rest length of
   *               every neighbour nearer a pin (bounds the load-carrying edges in one pass)
   *   lateral   : edges running across the cloth are shortened symmetrically (both ends are free)
   */
  _limitStrain(limit, rounds = 1) {
    for (let r = 0; r < rounds; r++) {
      const a = this._limitDown(limit);
      const b = this._limitOut(limit);
      if (!a && !b) return; // nothing was over the limit
    }
    this._limitDown(limit);
  }

  /** Lateral edges, swept centre-outward: an over-long edge pulls its outer end in. */
  _limitOut(limit) {
    const { pos, prev, invMass, latI, latJ, latRest } = this;
    let any = false;
    for (let e = 0; e < latI.length; e++) {
      const i = latI[e] * 3;
      const j = latJ[e] * 3;
      const dx = pos[j] - pos[i];
      const dy = pos[j + 1] - pos[i + 1];
      const dz = pos[j + 2] - pos[i + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      const maxL = latRest[e] * limit;
      if (d2 <= maxL * maxL) continue;
      if (invMass[latJ[e]] === 0) continue;
      any = true;
      const s = 1 - maxL / Math.sqrt(d2);
      pos[j] -= dx * s; pos[j + 1] -= dy * s; pos[j + 2] -= dz * s;
      prev[j] -= dx * s; prev[j + 1] -= dy * s; prev[j + 2] -= dz * s;
    }
    return any;
  }

  /** One symmetric Gauss-Seidel sweep over every structural edge longer than limit x rest; returns the worst ratio seen. */
  _limitSym(limit) {
    const { pos, prev, invMass, cI, cJ, cRest, sIdx } = this;
    let worst = 1;
    for (let q = 0; q < sIdx.length; q++) {
      const c = sIdx[q];
      const a = cI[c];
      const b = cJ[c];
      const i = a * 3;
      const j = b * 3;
      const dx = pos[j] - pos[i];
      const dy = pos[j + 1] - pos[i + 1];
      const dz = pos[j + 2] - pos[i + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      const maxL = cRest[c] * limit;
      if (d2 <= maxL * maxL) continue;
      const d = Math.sqrt(d2);
      if (d / cRest[c] > worst) worst = d / cRest[c];
      const wi = invMass[a];
      const wj = invMass[b];
      const s = (1 - maxL / d) / (wi + wj);
      const mx = dx * s;
      const my = dy * s;
      const mz = dz * s;
      pos[i] += mx * wi; pos[i + 1] += my * wi; pos[i + 2] += mz * wi;
      prev[i] += mx * wi; prev[i + 1] += my * wi; prev[i + 2] += mz * wi;
      pos[j] -= mx * wj; pos[j + 1] -= my * wj; pos[j + 2] -= mz * wj;
      prev[j] -= mx * wj; prev[j + 1] -= my * wj; prev[j + 2] -= mz * wj;
    }
    return worst;
  }

  _limitDown(limit) {
    const { pos, prev, limOrder, limStart, limParent, limRest } = this;
    let anyMoved = false;
    for (let k = 0; k < limOrder.length; k++) {
      const j = limOrder[k] * 3;
      const e0 = limStart[k];
      const e1 = limStart[k + 1];
      let x = pos[j];
      let y = pos[j + 1];
      let z = pos[j + 2];
      let moved = false;
      for (let pass = 0; pass < 3; pass++) {
        let any = false;
        for (let e = e0; e < e1; e++) {
          const i = limParent[e] * 3;
          const dx = x - pos[i];
          const dy = y - pos[i + 1];
          const dz = z - pos[i + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          const maxL = limRest[e] * limit;
          if (d2 <= maxL * maxL) continue;
          const s = maxL / Math.sqrt(d2);
          x = pos[i] + dx * s;
          y = pos[i + 1] + dy * s;
          z = pos[i + 2] + dz * s;
          any = true;
        }
        if (!any) break;
        moved = true;
      }
      if (moved) {
        anyMoved = true;
        prev[j] += x - pos[j];
        prev[j + 1] += y - pos[j + 1];
        prev[j + 2] += z - pos[j + 2];
        pos[j] = x;
        pos[j + 1] = y;
        pos[j + 2] = z;
      }
    }
    return anyMoved;
  }

  _tethers() {
    const { pos, invMass, anchor, tetherLen, count, maxDist, skin } = this;
    const slack = 1 + this.params.tetherSlack;
    const leash = this.skinned && this.params.leash;
    const leashK = leash ? (1 + ((leash.calm ?? 1) - 1) * this.calm) * (this.leashScale ?? 1) : 1; // leashScale: per-action tightening set by the owner (roll)
    // lateral leash: across the panel a particle may sit at most latSlack off its place in the drape (tight when calm,
    // `lat.action` times looser mid-action), which bounds how far a panel can stay folded, twisted or pushed aside
    const lat = leash && this.lat0 ? leash.lat : null;
    const latK = lat ? (lat.action ?? 3) + (1 - (lat.action ?? 3)) * this.calm : 0;
    const lax = lat ? this.latAxis.x : 0;
    const lay = lat ? this.latAxis.y : 0;
    const laz = lat ? this.latAxis.z : 0;
    const latSlack = this.latSlack;
    const lat0 = this.lat0;
    const lox = lat ? this.latOrigin.x : 0;
    const loy = lat ? this.latOrigin.y : 0;
    const loz = lat ? this.latOrigin.z : 0;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      const a = anchor[i];
      if (a >= 0) {
        const ao = a * 3;
        const dx = pos[o] - pos[ao];
        const dy = pos[o + 1] - pos[ao + 1];
        const dz = pos[o + 2] - pos[ao + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        const L = tetherLen[i] * slack;
        if (d2 > L * L) {
          const s = L / Math.sqrt(d2);
          pos[o] = pos[ao] + dx * s;
          pos[o + 1] = pos[ao + 1] + dy * s;
          pos[o + 2] = pos[ao + 2] + dz * s;
        }
      }
      if (leash) {
        const dx = pos[o] - skin[o];
        const dy = pos[o + 1] - skin[o + 1];
        const dz = pos[o + 2] - skin[o + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        const L = maxDist[i] * leashK;
        if (d2 > L * L) {
          const s = L / Math.sqrt(d2);
          pos[o] = skin[o] + dx * s;
          pos[o + 1] = skin[o + 1] + dy * s;
          pos[o + 2] = skin[o + 2] + dz * s;
        }
        if (lat) {
          const e = (pos[o] - lox) * lax + (pos[o + 1] - loy) * lay + (pos[o + 2] - loz) * laz - lat0[i];
          const Ls = latSlack[i] * latK;
          if (e > Ls || e < -Ls) {
            const c = e > 0 ? e - Ls : e + Ls;
            pos[o] -= lax * c;
            pos[o + 1] -= lay * c;
            pos[o + 2] -= laz * c;
          }
        }
      }
    }
  }

  /**
   * Restoring drift toward the skinned drape. Positions and previous positions move together (no velocity is
   * injected, so it cannot oscillate): the lateral coordinate of every particle relaxes toward the drape's, which
   * re-opens a panel that an action left folded, twisted or pushed onto one hip, while depth and height stay free.
   * During an untangle (see untangleT) the whole panel is blended toward the drape instead.
   */
  _restore(h) {
    const R = this.params.restore;
    if (!R || !this.skinned) return;
    const { pos, prev, skin, invMass, count, collideW } = this;
    if (this.untangleT > 0) {
      this.untangleT -= h;
      const k = 1 - Math.exp(-h / R.untangleTau);
      for (let i = 0; i < count; i++) {
        if (invMass[i] === 0) continue;
        const o = i * 3;
        const ex = (skin[o] - pos[o]) * k;
        const ey = (skin[o + 1] - pos[o + 1]) * k;
        const ez = (skin[o + 2] - pos[o + 2]) * k;
        pos[o] += ex; pos[o + 1] += ey; pos[o + 2] += ez;
        prev[o] += ex; prev[o + 1] += ey; prev[o + 2] += ez;
      }
      return;
    }
    const ax = this.latAxis;
    const lat0 = this.lat0;
    if (!lat0) return;
    const tau = R.tauAction + (R.tauCalm - R.tauAction) * this.calm;
    if (!(tau > 0)) return;
    const k = 1 - Math.exp(-h / tau);
    const axx = ax.x;
    const axy = ax.y;
    const axz = ax.z;
    const og = this.latOrigin;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      const e = (lat0[i] - ((pos[o] - og.x) * axx + (pos[o + 1] - og.y) * axy + (pos[o + 2] - og.z) * axz)) * k * collideW[i];
      pos[o] += axx * e; pos[o + 1] += axy * e; pos[o + 2] += axz * e;
      prev[o] += axx * e; prev[o + 1] += axy * e; prev[o + 2] += axz * e;
    }
  }

  /**
   * Lateral spread of the lower half of the panel along latAxis, for the simulated state and for the authored panel:
   * { span, rest, ratio, offset } (offset = how far the lower half sits off its authored centre line).
   */
  spread() {
    const ax = this.latAxis;
    const og = this.latOrigin;
    if (!this.lat0) return { span: 0, rest: 0, ratio: 1, offset: 0 };
    const { pos, lat0, lowIdx } = this;
    let lo = Infinity, hi = -Infinity, slo = Infinity, shi = -Infinity, m = 0, sm = 0;
    for (let k = 0; k < lowIdx.length; k++) {
      const o = lowIdx[k] * 3;
      const a = (pos[o] - og.x) * ax.x + (pos[o + 1] - og.y) * ax.y + (pos[o + 2] - og.z) * ax.z;
      const b = lat0[lowIdx[k]];
      if (a < lo) lo = a;
      if (a > hi) hi = a;
      if (b < slo) slo = b;
      if (b > shi) shi = b;
      m += a;
      sm += b;
    }
    const n = Math.max(lowIdx.length, 1);
    return { span: hi - lo, rest: shi - slo, ratio: (hi - lo) / Math.max(shi - slo, 1e-6), offset: (m - sm) / n };
  }

  /** Keep this cloth on the outer side of layerOver.cloth (nearest-particle plane test). */
  _layer(refresh) {
    const L = this.layerOver;
    if (!L) return;
    const o = L.cloth;
    const op = o.pos;
    const on = o.normals;
    const om = o.invMass;
    const oc = o.count;
    const as = o.adjStart;
    const al = o.adjList;
    // bounds of the inner cloth
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let j = 0; j < oc; j++) {
      const q = j * 3;
      if (op[q] < x0) x0 = op[q];
      if (op[q] > x1) x1 = op[q];
      if (op[q + 1] < y0) y0 = op[q + 1];
      if (op[q + 1] > y1) y1 = op[q + 1];
      if (op[q + 2] < z0) z0 = op[q + 2];
      if (op[q + 2] > z1) z1 = op[q + 2];
    }
    const reach = L.reach;
    const r2 = reach * reach;
    x0 -= reach; y0 -= reach; z0 -= reach; x1 += reach; y1 += reach; z1 += reach;
    // body-outward reference: the middle of the reference collider (falls back to the inner cloth's pin centroid)
    let rx = 0, ry = 0, rz = 0;
    if (L.ref) {
      rx = (L.ref.a.x + L.ref.b.x) * 0.5; ry = (L.ref.a.y + L.ref.b.y) * 0.5; rz = (L.ref.a.z + L.ref.b.z) * 0.5;
    } else {
      for (const pin of o.pinned) { rx += op[pin.p * 3]; ry += op[pin.p * 3 + 1]; rz += op[pin.p * 3 + 2]; }
      const k = 1 / Math.max(o.pinned.length, 1);
      rx *= k; ry *= k; rz *= k;
    }
    const { pos, invMass, count } = this;
    const cache = (this.layerCache ||= new Int32Array(count).fill(-1));
    const fr = this.frame;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const p = i * 3;
      const x = pos[p];
      const y = pos[p + 1];
      const z = pos[p + 2];
      if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) {
        cache[i] = -1;
        continue;
      }
      let bj = cache[i];
      let best = Infinity;
      if (refresh && (bj < 0 || (i + fr) % 6 === 0)) {
        // full search (amortised: a sixth of the particles per frame)
        bj = -1;
        for (let j = 0; j < oc; j++) {
          const q = j * 3;
          const dx = op[q] - x;
          const dy = op[q + 1] - y;
          const dz = op[q + 2] - z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < best) {
            best = d2;
            bj = j;
          }
        }
      } else if (bj >= 0) {
        // hill-climb over the inner cloth's edge graph from last frame's nearest particle
        let q = bj * 3;
        best = (op[q] - x) * (op[q] - x) + (op[q + 1] - y) * (op[q + 1] - y) + (op[q + 2] - z) * (op[q + 2] - z);
        for (let hop = 0; hop < 4; hop++) {
          let nb = -1;
          for (let a = as[bj]; a < as[bj + 1]; a++) {
            q = al[a] * 3;
            const d2 = (op[q] - x) * (op[q] - x) + (op[q + 1] - y) * (op[q + 1] - y) + (op[q + 2] - z) * (op[q + 2] - z);
            if (d2 < best) {
              best = d2;
              nb = al[a];
            }
          }
          if (nb < 0) break;
          bj = nb;
        }
      }
      cache[i] = bj;
      if (bj < 0 || best > r2) continue;
      const q = bj * 3;
      // orient the inner cloth's normal body-outward; skip where it is edge-on to that direction (folded / flying)
      const ox = x - rx;
      const oy = (y - ry) * 0.3;
      const oz = z - rz;
      const ol = Math.sqrt(ox * ox + oy * oy + oz * oz) || 1;
      const dir = (on[q] * ox + on[q + 1] * oy + on[q + 2] * oz) / ol;
      if (dir > -0.3 && dir < 0.3) continue;
      const sg = dir > 0 ? 1 : -1;
      const nx = on[q] * sg;
      const ny = on[q + 1] * sg;
      const nz = on[q + 2] * sg;
      const dn = (x - op[q]) * nx + (y - op[q + 1]) * ny + (z - op[q + 2]) * nz;
      if (dn >= L.margin) continue;
      // fade the push toward the edge of the inner cloth so the outer one can slide off it
      const lat2 = Math.max(best - dn * dn, 0);
      const f = 1 - Math.min(Math.max((Math.sqrt(lat2) / reach - 0.6) / 0.4, 0), 1);
      if (f <= 0) continue;
      const push = Math.min((L.margin - dn) * f, 0.006) * this.collideW[i];
      const wj = 0; // the inner cloth is not pushed back: it already ran its strain limiter this substep
      pos[p] += nx * push * (1 - wj);
      pos[p + 1] += ny * push * (1 - wj);
      pos[p + 2] += nz * push * (1 - wj);
      if (wj) {
        op[q] -= nx * push * wj;
        op[q + 1] -= ny * push * wj;
        op[q + 2] -= nz * push * wj;
      }
    }
  }

  /**
   * ctx: { rootPos:Vector3, rootPrevPos:Vector3, rootYawDelta:number } describing how the
   * character root moved this frame (used for the partial-inertia step).
   */
  beginFrame(dt, ctx = null) {
    const P = this.params;
    const { pos, prev, invMass, count } = this;
    this.time += dt;
    this._dt = dt;
    this.dampScale = ctx?.damp ?? 1;
    this.bendScale = ctx?.bend ?? 1; // > 1 = limper cloth (bend compliance multiplier, e.g. on the dead body)

    // -- partial inertia: drag free particles along with a fraction of the root motion
    if (ctx && P.worldInertia < 1) {
      const k = 1 - P.worldInertia;
      const cos = Math.cos(ctx.rootYawDelta);
      const sin = Math.sin(ctx.rootYawDelta);
      const px = ctx.rootPrevPos.x;
      const pz = ctx.rootPrevPos.z;
      const tx = ctx.rootPos.x;
      const ty = ctx.rootPos.y - ctx.rootPrevPos.y;
      const tz = ctx.rootPos.z;
      for (let i = 0; i < count; i++) {
        if (invMass[i] === 0) continue;
        const o = i * 3;
        const rx = pos[o] - px;
        const rz = pos[o + 2] - pz;
        const dx = (tx + rx * cos + rz * sin - pos[o]) * k;
        const dz = (tz - rx * sin + rz * cos - pos[o + 2]) * k;
        const dy = ty * k;
        pos[o] += dx; pos[o + 1] += dy; pos[o + 2] += dz;
        prev[o] += dx; prev[o + 1] += dy; prev[o + 2] += dz;
      }
    }

    this.frame++;
    this._firstSub = true;
    this.pos0.set(pos);
    this.skin0.set(this.skin);
    this._updateTargets();
    if (this._fresh) {
      this.skin0.set(this.skin); // first frame after a reset: no drape motion to speak of
      this._fresh = false;
    }
    this._computeNormals();
    this._cullColliders();
    this._cullBoxEdges();

    // -- wind with layered gusts
    const w = P.wind;
    const t = this.time * Math.PI * 2 * w.gustFrequency;
    const gust = Math.max(0, 0.5 + 0.5 * Math.sin(t) * Math.sin(t * 0.37 + 1.3) + 0.25 * Math.sin(t * 2.3 + 0.7));
    const wl = Math.sqrt(w.direction[0] * w.direction[0] + w.direction[1] * w.direction[1] + w.direction[2] * w.direction[2]) || 1;
    const wmag = (w.strength + w.gustStrength * gust) / wl;
    const sway = Math.sin(t * 0.61) * 0.35;
    this._wx = (w.direction[0] + w.direction[2] * sway) * wmag;
    this._wy = w.direction[1] * wmag;
    this._wz = (w.direction[2] - w.direction[0] * sway) * wmag;
  }

  /** One small step of size h (s). alpha = fraction of the frame reached at the end of this step. */
  substep(h, alpha) {
    const P = this.params;
    const { pos, prev, invMass, normals, count, cI, cJ, cRest, cKind, pinned, pinStart, pinTarget } = this;
    const h2 = h * h;
    const keepV = Math.exp(-P.damping * this.dampScale * h);
    const grav = P.gravity * (P.gravityScale ?? 1);
    const maxStep = P.maxSpeed * h;
    const w = P.wind;
    const wx = this._wx;
    const wy = this._wy;
    const wz = this._wz;

    for (let k = 0; k < pinned.length; k++) {
      const o = pinned[k].p * 3;
      pos[o] = prev[o] = pinStart[o] + (pinTarget[o] - pinStart[o]) * alpha;
      pos[o + 1] = prev[o + 1] = pinStart[o + 1] + (pinTarget[o + 1] - pinStart[o + 1]) * alpha;
      pos[o + 2] = prev[o + 2] = pinStart[o + 2] + (pinTarget[o + 2] - pinStart[o + 2]) * alpha;
    }

    // integrate
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      let vx = (pos[o] - prev[o]) * keepV;
      let vy = (pos[o + 1] - prev[o + 1]) * keepV;
      let vz = (pos[o + 2] - prev[o + 2]) * keepV;
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (sp > maxStep) {
        const f = maxStep / sp;
        vx *= f; vy *= f; vz *= f;
      }
      // aerodynamic force along the normal from the relative wind (quadratic + a little linear)
      const nx = normals[o];
      const ny = normals[o + 1];
      const nz = normals[o + 2];
      const vn = nx * (wx - vx / h) + ny * (wy - vy / h) + nz * (wz - vz / h);
      let acc = vn * (w.linearDrag + w.drag * Math.abs(vn));
      // explicit drag must never reverse the relative normal velocity within one step
      const lim = Math.abs(vn) / h;
      if (acc > lim) acc = lim;
      else if (acc < -lim) acc = -lim;
      prev[o] = pos[o];
      prev[o + 1] = pos[o + 1];
      prev[o + 2] = pos[o + 2];
      pos[o] += vx + nx * acc * h2;
      pos[o + 1] += vy + (grav + ny * acc) * h2;
      pos[o + 2] += vz + nz * acc * h2;
    }

    this._restore(h);

    // XPBD distance constraints (lambda is not accumulated: one sweep per small step)
    const aS = P.stretchCompliance / h2;
    const aB = (P.bendCompliance * (this.bendScale ?? 1)) / h2;
    for (let it = 0; it < P.iterations; it++) {
      for (let c = 0; c < cI.length; c++) {
        const i = cI[c];
        const j = cJ[c];
        const oi = i * 3;
        const oj = j * 3;
        const dx = pos[oj] - pos[oi];
        const dy = pos[oj + 1] - pos[oi + 1];
        const dz = pos[oj + 2] - pos[oi + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 1e-9) continue;
        const wi = invMass[i];
        const wj = invMass[j];
        const corr = (d - cRest[c]) / d / (wi + wj + (cKind[c] === 0 ? aS : aB));
        pos[oi] += dx * corr * wi;
        pos[oi + 1] += dy * corr * wi;
        pos[oi + 2] += dz * corr * wi;
        pos[oj] -= dx * corr * wj;
        pos[oj + 1] -= dy * corr * wj;
        pos[oj + 2] -= dz * corr * wj;
      }
    }
    this._tethers();
    this._layer(this._firstSub);
    this._firstSub = false;
    this._collide();
    this._collideBoxEdges();
    this._cone();
    // the limiter has the last word: where pins, colliders and cloth length cannot all be satisfied
    // (cloth trapped under a rolling body) the cloth gives into the collision margin instead of stretching
    this._limitStrain(1 + P.maxStrain);
  }

  endFrame() {
    const P = this.params;
    const { pos, prev, skin, count } = this;
    // settle the state that gets rendered: alternate strain limiting and (velocity-neutral) collision so
    // that both hold wherever that is possible, then give the limiter the last word and polish it with
    // symmetric sweeps until no edge is over the cap
    const limit = 1 + P.maxStrain;
    this._clampSpeed();
    for (let k = 0; k < 2; k++) {
      this._limitStrain(limit, 2);
      this._collide(true);
    }
    this._limitStrain(limit, 6);
    this._clampSpeed(); // (again: the passes above move particles too; the polish below only makes small corrections)
    // symmetric polish with the floor inside the loop: the limiter must not leave cloth under the flagstones (cloth
    // trapped under the body in a roll / death), and lifting it back must not leave an edge over the cap either
    const gy0 = P.groundY;
    for (let k = 0; k < 150; k++) {
      const worst = this._limitSym(limit);
      let lifted = false;
      for (let i = 0; i < count; i++) {
        const o = i * 3 + 1;
        if (pos[o] < gy0 && this.invMass[i] !== 0) {
          if (pos[o] < gy0 - 1e-4) lifted = true;
          prev[o] += gy0 - pos[o];
          pos[o] = gy0;
        }
      }
      if (worst < limit + 0.004 && !lifted) break;
    }

    // blow-up guard: a broken sim must never take the viewer down or leave cloth in orbit
    let bad = !Number.isFinite(pos[0] + pos[pos.length - 1]);
    if (!bad && this.skinned) {
      for (let i = 0; i < count && !bad; i += 7) {
        const o = i * 3;
        const dx = pos[o] - skin[o];
        const dy = pos[o + 1] - skin[o + 1];
        const dz = pos[o + 2] - skin[o + 2];
        if (!(dx * dx + dy * dy + dz * dz < 9)) bad = true;
      }
    }
    if (bad) {
      this.reset();
      this.worst.resets++;
    }
    if (this.track) {
      const s = this._stretch();
      if (s.max > this.worst.stretch) {
        this.worst.stretch = s.max;
        const a = this.cI[s.arg];
        const b = this.cJ[s.arg];
        this.worst.edge = { i: a, j: b, pinI: this.invMass[a] === 0, pinJ: this.invMass[b] === 0, distI: +this.pinDist[a].toFixed(3), distJ: +this.pinDist[b].toFixed(3), contactI: this.contact[a], contactJ: this.contact[b], over8: s.over, y: +this.pos[a * 3 + 1].toFixed(2) };
      }
      if (s.maxFree > (this.worst.freeStretch || 1)) this.worst.freeStretch = s.maxFree;
      const ps = this._pinStretch();
      if (ps > (this.worst.pinStretch || 1)) this.worst.pinStretch = ps;
      const sp = this._speed();
      if (sp.rel > (this.worst.speed || 0)) this.worst.speed = sp.rel;
      if (sp.world > (this.worst.worldSpeed || 0)) this.worst.worldSpeed = sp.world;
      const rise = this._rise();
      if (rise > (this.worst.rise ?? -9)) this.worst.rise = rise;
      const pen = this._penetration();
      if (pen.count > this.worst.penetration) this.worst.penetration = pen.count;
      if (pen.depth > this.worst.penetrationDepth) this.worst.penetrationDepth = pen.depth;
    }
    this._computeNormals();
    this._writeGeometry();
  }

  /**
   * Per-frame speed clamp. The integrator's clamp only bounds the velocity a particle carries into a step; tethers,
   * leash, colliders and the limiter then move it again. Here the displacement of every free particle over the whole
   * frame, measured relative to the motion of its place in the skinned drape (the body carries the cloth along at any
   * speed), is cut back to maxSpeed * dt. Velocity-neutral.
   */
  _clampSpeed() {
    const { pos, prev, pos0, skin, skin0, invMass, count } = this;
    const max = this.params.maxSpeed * (this._dt || 1 / 60);
    const m2 = max * max;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      const bx = pos0[o] + skin[o] - skin0[o];
      const by = pos0[o + 1] + skin[o + 1] - skin0[o + 1];
      const bz = pos0[o + 2] + skin[o + 2] - skin0[o + 2];
      const dx = pos[o] - bx;
      const dy = pos[o + 1] - by;
      const dz = pos[o + 2] - bz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= m2) continue;
      const f = max / Math.sqrt(d2) - 1;
      pos[o] += dx * f; pos[o + 1] += dy * f; pos[o + 2] += dz * f;
      prev[o] += dx * f; prev[o + 1] += dy * f; prev[o + 2] += dz * f;
    }
    // absolute cap: in a spin the hem lags and wraps instead of being whipped round at the drape's own tip speed
    const maxW = (this.params.maxWorldSpeed ?? Infinity) * (this._dt || 1 / 60);
    if (!(maxW < Infinity)) return;
    const w2 = maxW * maxW;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      const dx = pos[o] - pos0[o];
      const dy = pos[o + 1] - pos0[o + 1];
      const dz = pos[o + 2] - pos0[o + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= w2) continue;
      const f = maxW / Math.sqrt(d2) - 1;
      pos[o] += dx * f; pos[o + 1] += dy * f; pos[o + 2] += dz * f;
      prev[o] += dx * f; prev[o + 1] += dy * f; prev[o + 2] += dz * f;
    }
  }

  /** Fastest free particle this frame (m/s): relative to its place in the moving drape, and in the world. */
  _speed() {
    const { pos, pos0, skin, skin0, invMass, count } = this;
    const dt = this._dt || 1 / 60;
    let rel = 0;
    let world = 0;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0) continue;
      const o = i * 3;
      const wx = pos[o] - pos0[o], wy = pos[o + 1] - pos0[o + 1], wz = pos[o + 2] - pos0[o + 2];
      const w2 = wx * wx + wy * wy + wz * wz;
      if (w2 > world) world = w2;
      const rx = wx - (skin[o] - skin0[o]), ry = wy - (skin[o + 1] - skin0[o + 1]), rz = wz - (skin[o + 2] - skin0[o + 2]);
      const r2 = rx * rx + ry * ry + rz * rz;
      if (r2 > rel) rel = r2;
    }
    return { rel: Math.sqrt(rel) / dt, world: Math.sqrt(world) / dt };
  }

  /** Highest any free particle stands above its pin along the owning bone's up axis (m; negative = everything hangs below the pins). */
  _rise() {
    const U = this.coneUp;
    if (!U) return -9;
    const { pos, invMass, anchor, count } = this;
    let max = -9;
    for (let i = 0; i < count; i++) {
      const a = anchor[i];
      if (invMass[i] === 0 || a < 0) continue;
      const o = i * 3;
      const ao = a * 3;
      const h = (pos[o] - pos[ao]) * U.x + (pos[o + 1] - pos[ao + 1]) * U.y + (pos[o + 2] - pos[ao + 2]) * U.z;
      if (h > max) max = h;
    }
    return max;
  }

  /** Convenience for a stand-alone cloth: full frame with its own substep loop. */
  update(dt, ctx = null) {
    if (!this.enabled) return;
    dt = Math.min(dt, 1 / 30);
    if (dt <= 0) return;
    const sub = Math.max(1, this.params.substeps | 0);
    this.beginFrame(dt, ctx);
    for (let s = 0; s < sub; s++) {
      this.colliders?.setAlpha((s + 1) / sub, 1 / sub);
      this.substep(dt / sub, (s + 1) / sub);
    }
    this.endFrame();
  }

  /** Hard reset to the strain-free rest shape, carried along with `space` (the character root). */
  reset() {
    this._updateTargets();
    const { pos, prev, restLocal, space, count } = this;
    for (let i = 0; i < count; i++) {
      _v.fromArray(restLocal, i * 3);
      if (space) _v.applyMatrix4(space.matrixWorld);
      _v.toArray(pos, i * 3);
    }
    prev.set(pos);
    this.pos0.set(pos);
    this._fresh = true;
    this.boxSide?.fill(0);
    this.layerCache?.fill(-1);
  }

  /** Stretch ratios of the structural edges: worst overall, worst among edges with both ends free, mean. */
  _stretch() {
    const { pos, cI, cJ, cRest, cKind, invMass } = this;
    let max = 0;
    let maxFree = 0;
    let sum = 0;
    let n = 0;
    let over = 0;
    let arg = -1;
    for (let c = 0; c < cI.length; c++) {
      if (cKind[c] !== 0) continue;
      const i = cI[c] * 3;
      const j = cJ[c] * 3;
      const r = Math.sqrt((pos[i] - pos[j]) * (pos[i] - pos[j]) + (pos[i + 1] - pos[j + 1]) * (pos[i + 1] - pos[j + 1]) + (pos[i + 2] - pos[j + 2]) * (pos[i + 2] - pos[j + 2])) / cRest[c];
      if (r > max) {
        max = r;
        arg = c;
      }
      if (r > maxFree && invMass[cI[c]] > 0 && invMass[cJ[c]] > 0) maxFree = r;
      if (r > 1.08) over++;
      sum += r;
      n++;
    }
    return { max, maxFree, mean: sum / Math.max(n, 1), n, over, arg };
  }

  /** Worst stretch between neighbouring pinned particles (pure pin kinematics, outside the solver's control). */
  _pinStretch() {
    const { pos, invMass, adjStart, adjList, restLocal, pinned } = this;
    let max = 1;
    for (const pin of pinned) {
      const p = pin.p;
      for (let a = adjStart[p]; a < adjStart[p + 1]; a++) {
        const q = adjList[a];
        if (invMass[q] !== 0) continue;
        const d = Math.sqrt((pos[p * 3] - pos[q * 3]) * (pos[p * 3] - pos[q * 3]) + (pos[p * 3 + 1] - pos[q * 3 + 1]) * (pos[p * 3 + 1] - pos[q * 3 + 1]) + (pos[p * 3 + 2] - pos[q * 3 + 2]) * (pos[p * 3 + 2] - pos[q * 3 + 2]));
        const r = Math.sqrt((restLocal[p * 3] - restLocal[q * 3]) * (restLocal[p * 3] - restLocal[q * 3]) + (restLocal[p * 3 + 1] - restLocal[q * 3 + 1]) * (restLocal[p * 3 + 1] - restLocal[q * 3 + 1]) + (restLocal[p * 3 + 2] - restLocal[q * 3 + 2]) * (restLocal[p * 3 + 2] - restLocal[q * 3 + 2]));
        if (r > 1e-6 && d / r > max) max = d / r;
      }
    }
    return max;
  }

  /** Free particles inside a collider's true surface (no margin) by more than 3 mm, at the end-of-frame pose. */
  _penetration() {
    const { pos, invMass, count } = this;
    const gy = this.params.groundY;
    let cnt = 0;
    let depth = 0;
    const list = this.active;
    for (let i = 0; i < count; i++) {
      if (invMass[i] === 0 || this.collideW[i] < 1) continue; // the ramp-in rows next to a pin are allowed inside the margin
      const o = i * 3;
      const x = pos[o];
      const y = pos[o + 1];
      if (y < gy + 0.05) continue; // lying on the floor under the body: nowhere else to go, and hidden
      const z = pos[o + 2];
      let worst = 0;
      for (let k = 0; k < list.length; k++) {
        const c = list[k];
        let d;
        if (c.type === 'box') {
          const e = c.mInv.elements;
          const qx = Math.abs(e[0] * x + e[4] * y + e[8] * z + e[12] - c.center.x) - c.half.x;
          const qy = Math.abs(e[1] * x + e[5] * y + e[9] * z + e[13] - c.center.y) - c.half.y;
          const qz = Math.abs(e[2] * x + e[6] * y + e[10] * z + e[14] - c.center.z) - c.half.z;
          d = Math.max(qx, qy, qz);
        } else {
          let px = c.a.x;
          let py = c.a.y;
          let pz = c.a.z;
          let R = c.radius;
          if (c.type === 'capsule') {
            const abx = c.b.x - px;
            const aby = c.b.y - py;
            const abz = c.b.z - pz;
            const len2 = abx * abx + aby * aby + abz * abz;
            let t = len2 > 1e-10 ? ((x - px) * abx + (y - py) * aby + (z - pz) * abz) / len2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            px += abx * t;
            py += aby * t;
            pz += abz * t;
            R += (c.radiusB - R) * t;
          }
          if (py - R < gy + 0.06 && y < py) continue; // under a collider that is itself pressed onto the floor: sandwiched, hidden
          d = Math.sqrt((x - px) * (x - px) + (y - py) * (y - py) + (z - pz) * (z - pz)) - R;
        }
        if (-d > worst) worst = -d;
      }
      if (worst > 0.003) {
        cnt++;
        if (worst > depth) depth = worst;
      }
    }
    return { count: cnt, depth };
  }

  /** Summary numbers for automated tests. */
  stats() {
    const { pos, count } = this;
    let minY = Infinity;
    let maxY = -Infinity;
    let finite = true;
    for (let i = 0; i < count; i++) {
      const y = pos[i * 3 + 1];
      if (!Number.isFinite(y)) finite = false;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const s = this._stretch();
    const pen = this._penetration();
    return {
      name: this.name,
      particles: count,
      pinned: this.pinned.length,
      constraints: this.cI.length,
      structural: s.n,
      minY,
      maxY,
      maxStretch: s.max,
      meanStretch: s.mean,
      edgesOver8pct: s.over,
      colliderPenetration: pen.count,
      colliderPenetrationDepth: pen.depth,
      activeColliders: this.active.length,
      worst: { ...this.worst },
      finite,
    };
  }
}
