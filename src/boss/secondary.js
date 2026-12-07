// Secondary motion for the Gate-Mother: direction-spring chains (neck + head), verlet cloth (veil, skin curtains)
// and jiggle for the arrows / broken spears along the spine. All of it is driven by the primary pose and can never
// change a rigid segment's length: chains are rebuilt from unit directions, cloth is tethered to its pin row.
import * as THREE from 'three';
import { clamp, DEG, rng, liftDir } from './mathx.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion();

// ---- chain of unit directions, each a damped spring toward its target direction ----------------------------
export class DirChain {
  // lens: segment lengths (last one is the head). stiff: per-segment spring frequency (Hz).
  constructor(lens, stiff, zeta = 0.55) {
    this.lens = lens; this.stiff = stiff; this.zeta = zeta;
    this.dir = lens.map(() => new THREE.Vector3(0, 0, 1));
    this.vel = lens.map(() => new THREE.Vector3());
    this.joints = Array.from({ length: lens.length + 1 }, () => new THREE.Vector3());
  }
  reset(targets) { for (let i = 0; i < this.dir.length; i++) { this.dir[i].copy(targets[i]); this.vel[i].set(0, 0, 0); } }
  // base: world start point. targets: unit dirs. parentDir: direction the first segment is limited against.
  update(dt, base, targets, parentDir, bendMax, minY, baseAccel) {
    const n = this.dir.length;
    for (let i = 0; i < n; i++) {
      const w = 2 * Math.PI * this.stiff[i], d = this.dir[i], v = this.vel[i];
      _a.subVectors(targets[i], d).multiplyScalar(w * w).addScaledVector(v, -2 * this.zeta * w);
      // inertia: the base's acceleration swings the chain the other way (follow-through), more toward the tip
      if (baseAccel) _a.addScaledVector(baseAccel, -0.35 * (i + 1) / n);
      v.addScaledVector(_a, dt);
      const sp = v.length(); if (sp > 14) v.multiplyScalar(14 / sp);
      d.addScaledVector(v, dt).normalize();
      // hinge limit against the previous segment
      const prev = i === 0 ? parentDir : this.dir[i - 1];
      const cosMax = Math.cos(bendMax);
      const dot = d.dot(prev);
      if (dot < cosMax) {
        _b.copy(d).addScaledVector(prev, -dot);
        if (_b.lengthSq() < 1e-10) _b.set(0, 1, 0);
        _b.normalize();
        d.copy(prev).multiplyScalar(cosMax).addScaledVector(_b, Math.sin(bendMax) * 0.9995).normalize();
        v.addScaledVector(_b, -Math.max(0, v.dot(_b)));
      }
    }
    // rebuild rigidly; keep every joint above minY by lifting directions (re-checks the hinge limit afterwards)
    for (let pass = 0; pass < 3; pass++) {
      this.joints[0].copy(base);
      let ok = true;
      for (let i = 0; i < n; i++) {
        const need = (minY - this.joints[i].y) / this.lens[i];
        if (this.dir[i].y < need) { liftDir(this.dir[i], Math.min(need, 0.98)); ok = false; if (this.vel[i].y < 0) this.vel[i].y = 0; }
        this.joints[i + 1].copy(this.joints[i]).addScaledVector(this.dir[i], this.lens[i]);
      }
      if (ok) break;
      for (let i = 0; i < n; i++) {
        const prev = i === 0 ? parentDir : this.dir[i - 1];
        const cosMax = Math.cos(bendMax), d = this.dir[i], dot = d.dot(prev);
        if (dot < cosMax) {
          _b.copy(d).addScaledVector(prev, -dot);
          if (_b.lengthSq() < 1e-10) _b.set(0, 1, 0);
          _b.normalize();
          d.copy(prev).multiplyScalar(cosMax).addScaledVector(_b, Math.sin(bendMax) * 0.9995).normalize();
        }
      }
    }
    // final rebuild: the floor wins, and the bend it needs is passed back up the chain so no hinge over-bends
    const cosMax = Math.cos(bendMax);
    for (let pass = 0; pass < 6; pass++) {
      this.joints[0].copy(base);
      let lifted = -1;
      for (let i = 0; i < n; i++) {
        const need = (minY - this.joints[i].y) / this.lens[i];
        if (this.dir[i].y < need - 1e-6) { liftDir(this.dir[i], Math.min(need + 0.01, 0.98)); if (lifted < 0) lifted = i; }
        this.joints[i + 1].copy(this.joints[i]).addScaledVector(this.dir[i], this.lens[i]);
      }
      if (lifted < 0) break;
      let changed = false;
      for (let k = lifted - 1; k >= 0; k--) {
        const d = this.dir[k], next = this.dir[k + 1], dot = d.dot(next);
        if (dot >= cosMax) break;
        _b.copy(d).addScaledVector(next, -dot);
        if (_b.lengthSq() < 1e-10) break;
        _b.normalize();
        d.copy(next).multiplyScalar(cosMax + 0.002).addScaledVector(_b, Math.sin(bendMax) * 0.995).normalize();
        changed = true;
      }
      // the first segment still answers to the body
      const d0 = this.dir[0], dot0 = d0.dot(parentDir);
      if (dot0 < cosMax) { _b.copy(d0).addScaledVector(parentDir, -dot0).normalize(); d0.copy(parentDir).multiplyScalar(cosMax).addScaledVector(_b, Math.sin(bendMax) * 0.9995).normalize(); }
      if (!changed && pass > 0) break;
    }
    this.joints[0].copy(base);
    for (let i = 0; i < n; i++) this.joints[i + 1].copy(this.joints[i]).addScaledVector(this.dir[i], this.lens[i]);
  }
}

// ---- verlet cloth strip with a pinned top row ----------------------------------------------------------------
export class VerletCloth {
  /**
   * cols x rows grid; row 0 is pinned every frame to pins[] (world). drop: hanging length.
   * opts: { seed, ragged (0..1), material, ground, damping, gravity, wind }
   */
  constructor(cols, rows, drop, opts = {}) {
    this.cols = cols; this.rows = rows; this.drop = drop;
    const r = rng(opts.seed || 1);
    // irregular hem: a smooth random profile (not per-column noise) so a sheet hangs in a few long tongues
    const rg = opts.ragged ?? 0.45, ph = r() * 6.28, ph2 = r() * 6.28, f1 = 1.1 + r() * 1.2;
    this.colLen = Array.from({ length: cols }, (_, i) => { const u = i / Math.max(1, cols - 1); const w = 0.5 + 0.3 * Math.sin(u * f1 * 6.28 + ph) + 0.2 * Math.sin(u * 13 + ph2); return (1 - rg * clamp(w + 0.25 * (r() - 0.5), 0, 1)) * (opts.edgeTaper ? 0.55 + 0.45 * Math.min(1, Math.sin(Math.PI * u) * 2.2) : 1); });
    this.seg = drop / (rows - 1);
    const n = cols * rows;
    this.p = new Float32Array(n * 3); this.o = new Float32Array(n * 3);
    this.pins = Array.from({ length: cols }, () => new THREE.Vector3());
    this.ground = opts.ground ?? 0.03;
    this.damping = opts.damping ?? 0.985;
    this.gravity = opts.gravity ?? -14;
    this.colliders = []; // { centre:Vector3 (world), quat, radii:[x,y,z] } ellipsoids / spheres
    this.inited = false;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    const uv = new Float32Array(n * 2);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { uv[(j * cols + i) * 2] = i / (cols - 1); uv[(j * cols + i) * 2 + 1] = 1 - j / (rows - 1); }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const idx = [];
    for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
      // tatters: drop some quads toward the hem
      if (j >= 1 && r() < (opts.holes ?? 0.22) * (j / (rows - 1)) * 1.6) continue;
      const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, opts.material);
    this.mesh.frustumCulled = false;
    this.mesh.name = opts.name || 'cloth';
    this.mesh.castShadow = true;
  }
  _rest(j, i) { return this.seg * this.colLen[i]; }
  reset() {
    const { cols, rows, p, o } = this;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const k = (j * cols + i) * 3, pin = this.pins[i];
      p[k] = o[k] = pin.x; p[k + 2] = o[k + 2] = pin.z;
      p[k + 1] = o[k + 1] = Math.max(this.ground, pin.y - j * this._rest(j, i));
    }
    this.inited = true;
  }
  update(dt, wind) {
    if (!this.inited) this.reset();
    const { cols, rows, p, o } = this;
    const g = this.gravity * dt * dt, damp = this.damping;
    for (let j = 1; j < rows; j++) for (let i = 0; i < cols; i++) {
      const k = (j * cols + i) * 3;
      const x = p[k], y = p[k + 1], z = p[k + 2];
      p[k] += (x - o[k]) * damp + (wind ? wind.x * dt * dt : 0);
      p[k + 1] += (y - o[k + 1]) * damp + g;
      p[k + 2] += (z - o[k + 2]) * damp + (wind ? wind.z * dt * dt : 0);
      o[k] = x; o[k + 1] = y; o[k + 2] = z;
    }
    for (let i = 0; i < cols; i++) { const k = i * 3, pin = this.pins[i]; p[k] = pin.x; p[k + 1] = pin.y; p[k + 2] = pin.z; o[k] = pin.x; o[k + 1] = pin.y; o[k + 2] = pin.z; }
    for (let it = 0; it < 4; it++) {
      // vertical (inextensible-ish, top-down so the pin wins)
      for (let j = 1; j < rows; j++) for (let i = 0; i < cols; i++) {
        const a = ((j - 1) * cols + i) * 3, b = (j * cols + i) * 3, rest = this._rest(j, i);
        let dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
        const d = Math.hypot(dx, dy, dz) || 1e-6, f = (d - rest) / d;
        const wa = j === 1 ? 0 : 0.35, wb = 1 - wa;
        p[a] += dx * f * wa; p[a + 1] += dy * f * wa; p[a + 2] += dz * f * wa;
        p[b] -= dx * f * wb; p[b + 1] -= dy * f * wb; p[b + 2] -= dz * f * wb;
      }
      // horizontal (only resists stretching, so the strip can bunch up)
      for (let j = 1; j < rows; j++) for (let i = 0; i + 1 < cols; i++) {
        const a = (j * cols + i) * 3, b = a + 3;
        const rest = this.pins[i].distanceTo(this.pins[i + 1]) * 1.05;
        let dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
        const d = Math.hypot(dx, dy, dz) || 1e-6;
        if (d <= rest) continue;
        const f = ((d - rest) / d) * 0.5;
        p[a] += dx * f; p[a + 1] += dy * f; p[a + 2] += dz * f;
        p[b] -= dx * f; p[b + 1] -= dy * f; p[b + 2] -= dz * f;
      }
    }
    // tether to the pin (hard cap: no stretch on violent moves), colliders, ground
    for (let j = 1; j < rows; j++) for (let i = 0; i < cols; i++) {
      const k = (j * cols + i) * 3, pin = this.pins[i], max = j * this._rest(j, i) * 1.02;
      let dx = p[k] - pin.x, dy = p[k + 1] - pin.y, dz = p[k + 2] - pin.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > max) { const s = max / d; p[k] = pin.x + dx * s; p[k + 1] = pin.y + dy * s; p[k + 2] = pin.z + dz * s; }
      for (const col of this.colliders) {
        _a.set(p[k], p[k + 1], p[k + 2]).sub(col.centre);
        if (col.quat) _a.applyQuaternion(_q.copy(col.quat).invert());
        const rx = col.radii[0], ry = col.radii[1], rz = col.radii[2];
        const e = Math.sqrt((_a.x / rx) ** 2 + (_a.y / ry) ** 2 + (_a.z / rz) ** 2);
        if (e < 1 && e > 1e-5) {
          _a.multiplyScalar(1 / e);
          if (col.quat) _a.applyQuaternion(col.quat);
          p[k] = col.centre.x + _a.x; p[k + 1] = col.centre.y + _a.y; p[k + 2] = col.centre.z + _a.z;
        }
      }
      if (p[k + 1] < this.ground) { p[k + 1] = this.ground; p[k] = o[k] + (p[k] - o[k]) * 0.5; p[k + 2] = o[k + 2] + (p[k + 2] - o[k + 2]) * 0.5; }
      if (!Number.isFinite(p[k] + p[k + 1] + p[k + 2])) { p[k] = pin.x; p[k + 1] = pin.y; p[k + 2] = pin.z; o[k] = pin.x; o[k + 1] = pin.y; o[k + 2] = pin.z; }
    }
    // final top-down pass: no vertical link may be longer than its rest length (+3 %), whatever pushed it
    for (let j = 1; j < rows; j++) for (let i = 0; i < cols; i++) {
      const a = ((j - 1) * cols + i) * 3, b = (j * cols + i) * 3, max = this._rest(j, i) * 1.03;
      const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d > max) { const s = max / d; p[b] = p[a] + dx * s; p[b + 1] = p[a + 1] + dy * s; p[b + 2] = p[a + 2] + dz * s; }
    }
    const geo = this.mesh.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  }
  // largest vertical-link stretch ratio (for the validator)
  maxStretch() {
    const { cols, rows, p } = this; let m = 0;
    for (let j = 1; j < rows; j++) for (let i = 0; i < cols; i++) {
      const a = ((j - 1) * cols + i) * 3, b = (j * cols + i) * 3;
      const d = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
      m = Math.max(m, d / this._rest(j, i) - 1);
    }
    return m;
  }
}

// ---- slack sheet anchored along two edges (ribcage rim -> haunch rim) --------------------------------------------
// Not a simulation: a ruled surface between the two pinned edge curves that sags by the slack it has left (taut when
// the spine stretches, hanging in a belly when it folds) and lags a little behind the body. It cannot tear or blow up.
export class BridgeSheet {
  constructor(cols, rows, opts = {}) {
    this.cols = cols; this.rows = rows; this.slack = opts.slack ?? 0.12;
    const n = cols * rows, r = rng(opts.seed || 5);
    this.p = new Float32Array(n * 3);
    this.rest = new Float32Array(cols); this.k = Array.from({ length: cols }, () => 0.75 + 0.5 * r());
    this.sway = new THREE.Vector3(); this.swayV = new THREE.Vector3(); this.prev = new THREE.Vector3(); this.prevV = new THREE.Vector3();
    this.ground = 0.03; this.inited = false;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    const uv = new Float32Array(n * 2);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { uv[(j * cols + i) * 2] = i / (cols - 1); uv[(j * cols + i) * 2 + 1] = 1 - j / (rows - 1); }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const idx = [];
    for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) { const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1; idx.push(a, c, b, b, c, d); }
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, opts.material); this.mesh.frustumCulled = false; this.mesh.name = opts.name || 'bridge'; this.mesh.castShadow = true;
    this.k[0] = this.k[cols - 1] = 0.5;
    this.A = null; this.B = null; // 3 control points each (segment-local), set by the owner
  }
  update(dt, pa, qa, pb, qb, reset) {
    const { cols, rows, p } = this;
    const q3 = (C, u, pos, quat, out) => { const k0 = (1 - u) * (1 - u), k1 = 2 * u * (1 - u), k2 = u * u; return out.set(C[0].x * k0 + C[1].x * k1 + C[2].x * k2, C[0].y * k0 + C[1].y * k1 + C[2].y * k2, C[0].z * k0 + C[1].z * k1 + C[2].z * k2).applyQuaternion(quat).add(pos); };
    // inertia: the sheet's middle lags behind the midpoint of its anchors
    _c.addVectors(pa, pb).multiplyScalar(0.5);
    if (!this.inited || reset) { this.prev.copy(_c); this.prevV.set(0, 0, 0); this.sway.set(0, 0, 0); this.swayV.set(0, 0, 0); }
    _a.subVectors(_c, this.prev).multiplyScalar(1 / dt); _b.subVectors(_a, this.prevV).multiplyScalar(1 / dt).clampLength(0, 80);
    this.prev.copy(_c); this.prevV.copy(_a);
    const w = 2 * Math.PI * 1.6;
    this.swayV.x += (-w * w * this.sway.x - 2 * 0.35 * w * this.swayV.x - _b.x * 0.9) * dt; this.swayV.y += (-w * w * this.sway.y - 2 * 0.35 * w * this.swayV.y - _b.y * 0.9) * dt; this.swayV.z += (-w * w * this.sway.z - 2 * 0.35 * w * this.swayV.z - _b.z * 0.9) * dt;
    this.sway.addScaledVector(this.swayV, dt).clampLength(0, 0.25);
    for (let i = 0; i < cols; i++) {
      const u = i / (cols - 1);
      q3(this.A, u, pa, qa, _a); q3(this.B, u, pb, qb, _b);
      const span = _a.distanceTo(_b);
      if (!this.inited || reset) this.rest[i] = span * (1 + this.slack * this.k[i]);
      const L = this.rest[i];
      const sag = 0.5 * Math.sqrt(Math.max(L * L - span * span, 0)) * 0.8;
      for (let j = 0; j < rows; j++) {
        const v = j / (rows - 1), k = (j * cols + i) * 3, s = Math.sin(Math.PI * v);
        p[k] = _a.x + (_b.x - _a.x) * v + this.sway.x * s; p[k + 1] = Math.max(this.ground, _a.y + (_b.y - _a.y) * v - sag * s + this.sway.y * s); p[k + 2] = _a.z + (_b.z - _a.z) * v + this.sway.z * s;
      }
    }
    this.inited = true;
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
  }
}

// ---- fence wire strung between two edges (ribcage rim -> haunch rim) ----------------------------------------------
// A few thick, gnarled two-strand cables with barbs, like old fence wire. Both ends are pinned to fixed points on the
// two body segments (they never slide); in between each cable sags by its own slack, kinks along a fixed crooked shape
// and swings a little behind the body. Not a simulation, so it cannot stretch or blow up.
const _w1 = new THREE.Vector3(), _w2 = new THREE.Vector3(), _w3 = new THREE.Vector3();
// rusted iron for the wire: tileable colour / roughness-metalness / bump maps made once from value noise
let _wireMat = null;
function wireMaterial() {
  if (_wireMat) return _wireMat;
  const N = 256, r = rng(91), L = 16, lat = Array.from({ length: 3 }, () => Float32Array.from({ length: L * L }, () => r()));
  const vn = (g, x, y, f) => { // tileable value noise, f cells across
    x *= f; y *= f; const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const at = (a, b) => g[(((b % f) + f) % f % L) * L + ((((a % f) + f) % f) % L)];
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
  };
  const col = new Uint8Array(N * N * 4), orm = new Uint8Array(N * N * 4), bmp = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N, k = (y * N + x) * 4;
    const n = vn(lat[0], u, v, 4) * 0.5 + vn(lat[1], u, v, 8) * 0.3 + vn(lat[2], u, v, 16) * 0.2; // 0..1
    const rust = Math.min(Math.max((n - 0.42) * 3.2, 0), 1), pit = vn(lat[1], u, v, 16);
    // dark drawn iron -> orange-brown rust, with a little pale scale
    const ir = [38, 34, 32], ru = [92, 50, 30], sc = [120, 92, 70], f2 = rust * rust * (pit > 0.72 ? 1 : 0) * 0.5;
    for (let c = 0; c < 3; c++) col[k + c] = Math.round((ir[c] * (1 - rust) + ru[c] * rust) * (1 - f2) + sc[c] * f2);
    col[k + 3] = 255;
    orm[k] = 255; orm[k + 1] = Math.round(255 * (0.42 + 0.5 * rust)); orm[k + 2] = Math.round(255 * (0.9 - 0.75 * rust)); orm[k + 3] = 255; // G rough, B metal
    const groove = 0.5 + 0.5 * Math.sin((u * 2 + v * 6) * 6.28318); // drawn-wire lay lines
    const h = Math.round(255 * Math.min(Math.max(0.35 * groove + 0.45 * n + 0.2 * pit, 0), 1)); bmp[k] = bmp[k + 1] = bmp[k + 2] = h; bmp[k + 3] = 255;
  }
  const tex = (d, srgb) => { const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t; };
  const o = tex(orm, false);
  _wireMat = new THREE.MeshStandardMaterial({ map: tex(col, true), roughnessMap: o, metalnessMap: o, bumpMap: tex(bmp, false), bumpScale: 1.4, roughness: 1, metalness: 0.45, color: 0x8a8480, envMapIntensity: 0.25 });
  _wireMat.userData.noRim = true; // thin wire is all grazing angles: the boss's edge light and fill turned it pale (lighting.js addRim skips it)
  return _wireMat;
}
export class WireBundle {
  constructor(count, opts = {}) {
    this.count = count; this.wires = true; this.cols = count;
    const S = (this.S = 44), R = (this.R = 8), NB = (this.NB = 7), MJ = (this.MJ = 10), MN = (this.MN = 5), CR = (this.CR = 6), r = rng(opts.seed || 7);
    this.w = Array.from({ length: count }, (_, i) => ({
      ua: (i + 0.2 + 0.6 * r()) / count, ub: Math.min(Math.max((i + 0.5 + (r() - 0.5) * 1.6) / count, 0.02), 0.98),
      slack: r() < 0.35 ? 0.04 + 0.05 * r() : 0.14 + 0.3 * r(), rad: 0.017 + 0.01 * r(), sway: 0.5 + 0.9 * r(), rest: 0,
      twist: 7 + 5 * r(), ph: r() * 6.28,
      g: Array.from({ length: 6 }, (_, k) => ({ f: 1.5 + k * 1.7 + r() * 1.5, a: (0.07 / (1 + k * 0.6)) * (0.5 + r()), p: r() * 6.28 })),
      barbs: Array.from({ length: NB }, (_, k) => ({ t: (k + 0.3 + 0.4 * r()) / NB, a: r() * 6.28, len: 0.045 + 0.03 * r(), tilt: (r() - 0.5) * 0.7 })),
    }));
    const strandV = 2 * (S + 1) * R, barbV = MJ * MN + 4 * (CR + 1), perWire = strandV + NB * barbV, n = count * perWire;
    this.perWire = perWire;
    this.p = new Float32Array(n * 3); this.nrm = new Float32Array(n * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.p, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(this.nrm, 3));
    const uv = new Float32Array(n * 2), idx = [];
    for (let w = 0; w < count; w++) {
      const base = w * perWire;
      for (let st = 0; st < 2; st++) for (let j = 0; j <= S; j++) for (let k = 0; k < R; k++) {
        const v = base + (st * (S + 1) + j) * R + k; uv[v * 2] = (k / R) * 2; uv[v * 2 + 1] = (j / S) * 14;
        if (j < S) { const a = v, b = base + (st * (S + 1) + j) * R + ((k + 1) % R), c = a + R, d = b + R; idx.push(a, c, b, b, c, d); }
      }
      for (let m = 0; m < NB; m++) {
        const o = base + strandV + m * barbV;
        // the wrap: a small torus round the cable
        for (let a = 0; a < MJ; a++) for (let b = 0; b < MN; b++) {
          const v0 = o + a * MN + b, v1 = o + a * MN + ((b + 1) % MN), v2 = o + ((a + 1) % MJ) * MN + b, v3 = o + ((a + 1) % MJ) * MN + ((b + 1) % MN);
          uv[v0 * 2] = b / MN; uv[v0 * 2 + 1] = a / MJ; idx.push(v0, v2, v1, v1, v2, v3);
        }
        // four points: cones
        for (let c = 0; c < 4; c++) { const q = o + MJ * MN + c * (CR + 1); for (let k = 0; k < CR; k++) { uv[(q + k) * 2] = k / CR; uv[(q + k) * 2 + 1] = 0; idx.push(q + k, q + ((k + 1) % CR), q + CR); } uv[(q + CR) * 2] = 0.5; uv[(q + CR) * 2 + 1] = 0.6; }
      }
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); geo.setIndex(idx);
    this.material = opts.material || wireMaterial();
    this.mesh = new THREE.Mesh(geo, this.material); this.mesh.frustumCulled = false; this.mesh.name = opts.name || 'wires'; this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    this.sway = new THREE.Vector3(); this.swayV = new THREE.Vector3(); this.prev = new THREE.Vector3(); this.prevV = new THREE.Vector3();
    this.ground = 0.03; this.inited = false; this.A = null; this.B = null;
    this._c = new Float32Array((S + 1) * 3);
  }
  update(dt, pa, qa, pb, qb, reset) {
    const { S, R, NB, MJ, MN, CR, p, nrm } = this, C = this._c;
    const q3 = (Cv, u, pos, quat, out) => { const k0 = (1 - u) * (1 - u), k1 = 2 * u * (1 - u), k2 = u * u; return out.set(Cv[0].x * k0 + Cv[1].x * k1 + Cv[2].x * k2, Cv[0].y * k0 + Cv[1].y * k1 + Cv[2].y * k2, Cv[0].z * k0 + Cv[1].z * k1 + Cv[2].z * k2).applyQuaternion(quat).add(pos); };
    _c.addVectors(pa, pb).multiplyScalar(0.5);
    if (!this.inited || reset) { this.prev.copy(_c); this.prevV.set(0, 0, 0); this.sway.set(0, 0, 0); this.swayV.set(0, 0, 0); }
    _a.subVectors(_c, this.prev).multiplyScalar(1 / dt); _b.subVectors(_a, this.prevV).multiplyScalar(1 / dt).clampLength(0, 80);
    this.prev.copy(_c); this.prevV.copy(_a);
    const om = 2 * Math.PI * 1.5, z = 0.4; // stiff wire: a short, damped swing
    this.swayV.x += (-om * om * this.sway.x - 2 * z * om * this.swayV.x - _b.x * 0.9) * dt; this.swayV.y += (-om * om * this.sway.y - 2 * z * om * this.swayV.y - _b.y * 0.9) * dt; this.swayV.z += (-om * om * this.sway.z - 2 * z * om * this.swayV.z - _b.z * 0.9) * dt;
    this.sway.addScaledVector(this.swayV, dt).clampLength(0, 0.22);
    const ex = () => 0;
    for (let i = 0; i < this.count; i++) {
      const W = this.w[i];
      q3(this.A, W.ua, pa, qa, _a); q3(this.B, W.ub, pb, qb, _b); // the two pinned ends: fixed points on each segment
      const span = _a.distanceTo(_b);
      if (!this.inited || reset) W.rest = span * (1 + W.slack);
      const sag = 0.5 * Math.sqrt(Math.max(W.rest * W.rest - span * span, 0)) * 0.85;
      _w1.subVectors(_b, _a).normalize(); _w2.set(-_w1.z, 0, _w1.x); if (_w2.lengthSq() < 1e-6) _w2.set(1, 0, 0); _w2.normalize(); _w3.crossVectors(_w1, _w2);
      const T = _w1, E = _w2, F = _w3;
      for (let j = 0; j <= S; j++) {
        const t = j / S, s = Math.sin(Math.PI * t), sw = s * W.sway, env = Math.min(t, 1 - t, 0.12) / 0.12; // kinks fade to zero at the pins
        let g1 = 0, g2 = 0; for (const g of W.g) { g1 += Math.sin(t * g.f * 6.28 + g.p) * g.a; g2 += Math.cos(t * g.f * 5.1 + g.p * 1.7) * g.a; }
        g1 *= env; g2 *= env;
        C[j * 3] = _a.x + (_b.x - _a.x) * t + this.sway.x * sw + E.x * g1 + F.x * g2;
        C[j * 3 + 1] = Math.max(this.ground + W.rad * 2, _a.y + (_b.y - _a.y) * t - sag * s + this.sway.y * sw + E.y * g1 + F.y * g2);
        C[j * 3 + 2] = _a.z + (_b.z - _a.z) * t + this.sway.z * sw + E.z * g1 + F.z * g2;
      }
      let v = i * this.perWire * 3;
      // two strands twisted round each other
      for (let st = 0; st < 2; st++) for (let j = 0; j <= S; j++) {
        const t = j / S, th = W.ph + t * W.twist * 6.28 + st * Math.PI, hr = W.rad * 0.9, ct = Math.cos(th), sn0 = Math.sin(th);
        const ox = (E.x * ct + F.x * sn0) * hr, oy = (E.y * ct + F.y * sn0) * hr, oz = (E.z * ct + F.z * sn0) * hr;
        for (let k = 0; k < R; k++, v += 3) {
          const an = (k / R) * 6.28318, c = Math.cos(an), sn = Math.sin(an);
          const nx = E.x * c + F.x * sn, ny = E.y * c + F.y * sn, nz = E.z * c + F.z * sn;
          p[v] = C[j * 3] + ox + nx * W.rad; p[v + 1] = C[j * 3 + 1] + oy + ny * W.rad; p[v + 2] = C[j * 3 + 2] + oz + nz * W.rad; nrm[v] = nx; nrm[v + 1] = ny; nrm[v + 2] = nz;
        }
      }
      // barbs: a wrap of thinner wire round the cable and four sharp points
      const RM = W.rad * 2.0, rm = W.rad * 0.55;
      for (let m = 0; m < NB; m++) {
        const B = W.barbs[m], j = Math.min(Math.round(B.t * S), S), cx = C[j * 3], cy = C[j * 3 + 1], cz = C[j * 3 + 2];
        for (let a = 0; a < MJ; a++) {
          const A1 = (a / MJ) * 6.28318, ca = Math.cos(A1), sa = Math.sin(A1), rx = E.x * ca + F.x * sa, ry = E.y * ca + F.y * sa, rz = E.z * ca + F.z * sa;
          const lift = Math.sin(A1) * rm * 0.9; // the wrap is a slanted turn, not a flat ring
          for (let b = 0; b < MN; b++, v += 3) {
            const B1 = (b / MN) * 6.28318, cb = Math.cos(B1), sb = Math.sin(B1), nx = rx * cb + T.x * sb, ny = ry * cb + T.y * sb, nz = rz * cb + T.z * sb;
            p[v] = cx + rx * RM + T.x * lift + nx * rm; p[v + 1] = cy + ry * RM + T.y * lift + ny * rm; p[v + 2] = cz + rz * RM + T.z * lift + nz * rm; nrm[v] = nx; nrm[v + 1] = ny; nrm[v + 2] = nz;
          }
        }
        for (let c = 0; c < 4; c++) {
          const A2 = B.a + c * 1.5708 + (c & 1 ? 0.35 : 0), tl = (c & 1 ? 1 : -1) * (0.35 + B.tilt), ca = Math.cos(A2), sa = Math.sin(A2);
          let dx = E.x * ca + F.x * sa + T.x * tl, dy = E.y * ca + F.y * sa + T.y * tl, dz = E.z * ca + F.z * sa + T.z * tl; const dl = Math.hypot(dx, dy, dz); dx /= dl; dy /= dl; dz /= dl;
          // basis across the point
          let ux = dy * T.z - dz * T.y, uy = dz * T.x - dx * T.z, uz = dx * T.y - dy * T.x; const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
          const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
          const bx = cx + dx * RM * 0.8, by = cy + dy * RM * 0.8, bz = cz + dz * RM * 0.8, br = rm * 0.95;
          for (let k = 0; k < CR; k++, v += 3) { const an = (k / CR) * 6.28318, cc = Math.cos(an), ss = Math.sin(an), nx = ux * cc + vx * ss, ny = uy * cc + vy * ss, nz = uz * cc + vz * ss; p[v] = bx + nx * br; p[v + 1] = by + ny * br; p[v + 2] = bz + nz * br; nrm[v] = nx; nrm[v + 1] = ny; nrm[v + 2] = nz; }
          const L = RM + B.len;
          p[v] = cx + dx * L; p[v + 1] = cy + dy * L; p[v + 2] = cz + dz * L; nrm[v] = dx; nrm[v + 1] = dy; nrm[v + 2] = dz; v += 3;
        }
      }
    }
    this.inited = true;
    this.mesh.geometry.attributes.position.needsUpdate = true; this.mesh.geometry.attributes.normal.needsUpdate = true;
  }
}

// ---- arrows / spear stumps: 2-axis angular jiggle driven by the motion of their base -------------------------
export class PropJiggle {
  constructor(props) {
    this.items = props.map((p, i) => ({ ...p, tilt: new THREE.Vector2(), vel: new THREE.Vector2(), prev: new THREE.Vector3(), prevV: new THREE.Vector3(), init: false, freq: 5.5 + (i % 3) * 1.3, len: p.obj.userData.length, loose: 0 }));
    this.maxTilt = 26 * DEG;
  }
  reset() { for (const it of this.items) { it.tilt.set(0, 0); it.vel.set(0, 0); it.init = false; it.obj.visible = true; it.loose = 0; } }
  update(dt, shake = 0, time = 0) {
    for (let n = 0; n < this.items.length; n++) {
      const it = this.items[n];
      it.obj.parent.updateWorldMatrix(true, false);
      _a.copy(it.obj.position).applyMatrix4(it.obj.parent.matrixWorld);
      if (!it.init) { it.prev.copy(_a); it.prevV.set(0, 0, 0); it.init = true; }
      _b.subVectors(_a, it.prev).multiplyScalar(1 / dt); // base velocity
      _c.subVectors(_b, it.prevV).multiplyScalar(1 / dt); // base acceleration
      it.prev.copy(_a); it.prevV.copy(_b);
      // into the parent's local frame, then onto the prop's two tilt axes (parent-local X and Z)
      it.obj.parent.getWorldQuaternion(_q).invert();
      _c.applyQuaternion(_q);
      const ax = clamp(_c.x, -60, 60), az = clamp(_c.z, -60, 60);
      const w = 2 * Math.PI * it.freq, zeta = 0.22;
      const drive = 0.02 / it.len;
      const sx = shake * Math.sin(time * (31 + n * 3.7) + n) * 40, sz = shake * Math.cos(time * (27 + n * 2.9) + n * 2) * 40;
      it.vel.x += (-w * w * it.tilt.x - 2 * zeta * w * it.vel.x - (ax + sx) * drive * w * w * 0.02) * dt;
      it.vel.y += (-w * w * it.tilt.y - 2 * zeta * w * it.vel.y - (az + sz) * drive * w * w * 0.02) * dt;
      it.tilt.x = clamp(it.tilt.x + it.vel.x * dt, -this.maxTilt, this.maxTilt);
      it.tilt.y = clamp(it.tilt.y + it.vel.y * dt, -this.maxTilt, this.maxTilt);
      // tilt about parent-local Z (by x accel) and X (by z accel)
      _q.setFromEuler(_e.set(it.tilt.y, 0, -it.tilt.x));
      it.obj.quaternion.copy(_q).multiply(it.rest);
    }
  }
}
const _e = new THREE.Euler();
