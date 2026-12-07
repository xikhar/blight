// Small math helpers shared by the Gate-Mother runtime (three.js only, no DOM).
import * as THREE from 'three';

export const DEG = Math.PI / 180;
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const saturate = (x) => clamp(x, 0, 1);
export const smoothstep = (a, b, x) => { const t = saturate((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const wrapPi = (a) => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
export const damp = (cur, target, lambda, dt) => target + (cur - target) * Math.exp(-lambda * dt);
export const moveToward = (cur, target, maxStep) => (Math.abs(target - cur) <= maxStep ? target : cur + Math.sign(target - cur) * maxStep);

export const EASE = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)),
  inCubic: (t) => t * t * t,
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inQuart: (t) => t * t * t * t,
  outQuart: (t) => 1 - Math.pow(1 - t, 4),
  inExpo: (t) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10)),
  outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inBack: (t) => { const c = 1.70158; return (c + 1) * t * t * t - c * t * t; },
  outBack: (t) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  outElastic: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI / 3)) + 1),
  outBounce: (t) => {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  },
  step: (t) => (t >= 1 ? 1 : 0),
  snap: () => 1,
};

// Damped spring on a scalar. freq in Hz, zeta = damping ratio (1 = critical).
export class Spring {
  constructor(x = 0, freq = 2, zeta = 0.8) { this.x = x; this.v = 0; this.freq = freq; this.zeta = zeta; }
  update(target, dt) {
    const w = 2 * Math.PI * this.freq;
    // semi-implicit, stable for the dt range we use (<= 1/20 s) and freq <= 8 Hz
    const a = w * w * (target - this.x) - 2 * this.zeta * w * this.v;
    this.v += a * dt;
    this.x += this.v * dt;
    return this.x;
  }
  reset(x) { this.x = x; this.v = 0; }
}

export class Spring3 {
  constructor(freq = 2, zeta = 0.8) { this.x = new THREE.Vector3(); this.v = new THREE.Vector3(); this.freq = freq; this.zeta = zeta; }
  update(target, dt) {
    const w = 2 * Math.PI * this.freq, k = w * w, c = 2 * this.zeta * w;
    this.v.x += (k * (target.x - this.x.x) - c * this.v.x) * dt;
    this.v.y += (k * (target.y - this.x.y) - c * this.v.y) * dt;
    this.v.z += (k * (target.z - this.x.z) - c * this.v.z) * dt;
    this.x.addScaledVector(this.v, dt);
    return this.x;
  }
  reset(x) { this.x.copy(x); this.v.set(0, 0, 0); }
}

export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const _x = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4();
// Quaternion whose local +Y is `dir` and whose local +Z is as close to zRef as possible.
export function quatFromYZ(out, dir, zRef) {
  _x.crossVectors(dir, zRef);
  if (_x.lengthSq() < 1e-8) { _x.set(1, 0, 0).cross(dir); if (_x.lengthSq() < 1e-8) _x.set(0, 0, 1).cross(dir); _x.negate(); }
  _x.normalize();
  _z.crossVectors(_x, dir).normalize();
  _m.makeBasis(_x, dir, _z);
  return out.setFromRotationMatrix(_m);
}
// Quaternion whose local +Y is `dir` and whose local +X is as close to xRef as possible (roll reference = the
// normal of the limb's bend plane, which is never parallel to a segment lying in that plane).
export function quatFromYX(out, dir, xRef) {
  _z.crossVectors(xRef, dir);
  if (_z.lengthSq() < 1e-8) { _z.set(0, 0, 1).addScaledVector(dir, -dir.z); if (_z.lengthSq() < 1e-8) _z.set(1, 0, 0); }
  _z.normalize();
  _x.crossVectors(dir, _z).normalize();
  _m.makeBasis(_x, dir, _z);
  return out.setFromRotationMatrix(_m);
}
// Quaternion whose local +Z is `fwd` and whose local +Y is as close to yRef as possible.
export function quatFromZY(out, fwd, yRef) {
  _x.crossVectors(yRef, fwd);
  if (_x.lengthSq() < 1e-8) _x.set(1, 0, 0);
  _x.normalize();
  _z.crossVectors(fwd, _x).normalize(); // local Y
  _m.makeBasis(_x, _z, fwd);
  return out.setFromRotationMatrix(_m);
}
const _Y = new THREE.Vector3(0, 1, 0);
export function rotY(out, v, yaw) {
  const s = Math.sin(yaw), c = Math.cos(yaw), x = v.x, z = v.z;
  out.set(x * c + z * s, v.y, -x * s + z * c);
  return out;
}
export function yawQuat(out, yaw) { return out.setFromAxisAngle(_Y, yaw); }
// Keep a unit direction's y above a floor (used to keep rigid tips out of the ground) and renormalise.
export function liftDir(dir, minY) {
  if (dir.y >= minY) return dir;
  minY = Math.min(minY, 0.999);
  const h = Math.hypot(dir.x, dir.z), want = Math.sqrt(1 - minY * minY);
  if (h < 1e-6) { dir.set(want, minY, 0); return dir; }
  dir.x *= want / h; dir.z *= want / h; dir.y = minY;
  return dir;
}
