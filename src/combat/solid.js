// Solid capsules: keeps an upright actor capsule (the knight) out of a set of world-space capsules (the boss's limbs
// and body) in the ground plane.
//   resolve(p, caps, opts)  p: feet position, edited in place (x / z only: never lifted, never dropped)
//     caps   [{ a, b, r, side?: {x, z, t} }]   world space, this step (the `side` field is the resolver's own memory)
//     opts   { radius, height, world: { resolve(p), isFree(x, z) }, centre: {x, z} }
//   - a penetrating capsule pushes him out along the horizontal part of the contact normal, so he slides along it;
//     a capsule that is clearly above his head (3D distance) does not touch him
//   - the side he was on last step is remembered per capsule: a limb that sweeps past its own half-width in one step
//     still shoves him ahead of it instead of popping him out behind it
//   - the world (walls, piers, the seal) is resolved after every pass and always wins; if he is still inside a capsule
//     after that (pinned between a limb and a wall) he is moved to the nearest spot that is free of both
//   depth(p, caps, opts) -> deepest penetration in metres (0 = clear), for tests and the debug overlay.
import * as THREE from 'three';
import { closestSegments } from './combat.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c1 = new THREE.Vector3(), _c2 = new THREE.Vector3();
const SKIN = 0.004;
const _q = { x: 0, y: 0, z: 0 };

export function createSolidResolver() {
  let tick = 0;
  const S = {
    stats: { pushes: 0, escapes: 0, maxDepth: 0, lastEscape: 0 },
    /** deepest penetration of the actor capsule at p (metres) */
    depth(p, caps, { radius = 0.38, height = 1.8 } = {}) {
      let worst = 0;
      const top = Math.max(height - radius, radius + 0.02);
      _a.set(p.x, p.y + radius, p.z); _b.set(p.x, p.y + top, p.z);
      for (let i = 0; i < caps.length; i++) {
        const c = caps[i], rr = c.r + radius;
        if (far(p, c, rr)) continue;
        const d2 = closestSegments(_a, _b, c.a, c.b, _c1, _c2);
        if (d2 < rr * rr) worst = Math.max(worst, rr - Math.sqrt(d2));
      }
      return worst;
    },
    resolve(p, caps, opts = {}) {
      const { radius = 0.38, height = 1.8, world = null, centre = null } = opts;
      tick++;
      if (!caps.length) return false;
      const x0 = p.x, z0 = p.z;
      let touched = false;
      for (let it = 0; it < 6; it++) {
        const a = pass(p, caps, radius, height, centre, it === 0);
        const w = world ? world.resolve(p) : false;
        touched = touched || a;
        if (!a && !w) break;
      }
      if (touched) {
        S.stats.pushes++;
        const left = S.depth(p, caps, opts);
        if (left > 0.02) escape(p, caps, opts, left);
      }
      return Math.abs(p.x - x0) > 1e-6 || Math.abs(p.z - z0) > 1e-6;
    },
    /** forget the remembered sides (after a teleport / respawn) */
    forget(caps) { for (const c of caps) if (c.side) c.side.t = -10; },
  };
  const far = (p, c, rr) => {
    const ax = c.a.x, bx = c.b.x, az = c.a.z, bz = c.b.z;
    return p.x < (ax < bx ? ax : bx) - rr || p.x > (ax > bx ? ax : bx) + rr || p.z < (az < bz ? az : bz) - rr || p.z > (az > bz ? az : bz) + rr;
  };
  function pass(p, caps, radius, height, centre, first) {
    let moved = false;
    const top = Math.max(height - radius, radius + 0.02);
    for (let i = 0; i < caps.length; i++) {
      const c = caps[i], rr = c.r + radius;
      if (far(p, c, rr + 0.5)) continue;
      _a.set(p.x, p.y + radius, p.z); _b.set(p.x, p.y + top, p.z);
      const d2 = closestSegments(_a, _b, c.a, c.b, _c1, _c2);
      let hx = p.x - _c2.x, hz = p.z - _c2.z;
      const hl = Math.hypot(hx, hz);
      const side = (c.side ||= { x: 0, z: 0, t: -10 });
      const fresh = tick - side.t <= 3;
      if (d2 >= rr * rr) {
        // clear of it: remember which side he stands on (first pass only: the position the step really reached)
        if (first && hl > 1e-3 && d2 < (rr + 0.6) * (rr + 0.6)) { side.x = hx / hl; side.z = hz / hl; side.t = tick; }
        continue;
      }
      const d = Math.sqrt(d2);
      S.stats.maxDepth = Math.max(S.stats.maxDepth, rr - d);
      const dy = _c1.y - _c2.y;
      const need = Math.sqrt(Math.max(rr * rr - dy * dy, 0)) + SKIN;
      if (hl > 1e-3) { hx /= hl; hz /= hl; }
      else if (fresh) { hx = side.x; hz = side.z; }
      else {
        // dead centre: away from the creature, else across the capsule's own axis
        let ox = centre ? p.x - centre.x : 0, oz = centre ? p.z - centre.z : 0, ol = Math.hypot(ox, oz);
        if (ol < 1e-3) { ox = -(c.b.z - c.a.z); oz = c.b.x - c.a.x; ol = Math.hypot(ox, oz); }
        if (ol < 1e-3) { ox = 1; oz = 0; ol = 1; }
        hx = ox / ol; hz = oz / ol;
      }
      // it swept past his centre since the last step: keep him on the side he was on
      if (fresh && hx * side.x + hz * side.z < -0.2) { hx = side.x; hz = side.z; }
      p.x = _c2.x + hx * need; p.z = _c2.z + hz * need;
      side.x = hx; side.z = hz; side.t = tick;
      moved = true;
    }
    return moved;
  }
  /** pinned: the nearest spot that is free of the world and of every capsule (rings of 16 bearings, 0.2 m apart) */
  function escape(p, caps, opts, left) {
    const world = opts.world, centre = opts.centre;
    const base = centre ? Math.atan2(p.x - centre.x, p.z - centre.z) : 0;
    _q.y = p.y;
    for (let r = 0.2; r <= 6.01; r += 0.2) {
      for (let k = 0; k < 16; k++) {
        // bearings fan out from "away from the creature"
        const ang = base + ((k + 1) >> 1) * (k & 1 ? -1 : 1) * (Math.PI / 8);
        _q.x = p.x + Math.sin(ang) * r; _q.z = p.z + Math.cos(ang) * r;
        if (world && !world.isFree(_q.x, _q.z)) continue;
        if (S.depth(_q, caps, opts) > 0.002) continue;
        p.x = _q.x; p.z = _q.z;
        S.forget(caps);
        S.stats.escapes++; S.stats.lastEscape = r;
        return true;
      }
    }
    return false;
  }
  return S;
}
