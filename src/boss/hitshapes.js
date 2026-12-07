// Hurt capsules on the boss's segments (The Siege Itself) and attack volumes that follow hands / arms / body.
// Plain data + update(); nothing here depends on the game's combat code. The combat system reads
//   shapes.hurt   -> [{ id, a, b, r, mult, active }]                 world-space capsules, refreshed every update
//   shapes.attacks-> [{ type:'capsule', a, b, pa, pb, r, ... } | { type:'ring', c, r, thick, height } |
//                     { type:'cone', o, dir, cosHalf, len } ] each with { move, hit } (damage, stam, block, react)
// pa/pb are the previous frame's end points so a caller can sweep (sub-step) fast limbs.
import * as THREE from 'three';
import { clamp } from './mathx.js';

const _v = new THREE.Vector3(), _w = new THREE.Vector3();
// solid-capsule extras (metres, segment-local): the hand with its fingers, the foot, the smallest graft that blocks
export const SOLID = { hand: 0.42, foot: { a: [0, -0.25, 0.05], b: [0, -0.28, 0.7], r: 0.24 }, graftMin: 0.2 };

export class HitShapes {
  constructor(boss) {
    this.boss = boss;
    this.hurt = boss.rig.data.hurt.map((h) => ({ id: h.id, seg: h.seg, la: new THREE.Vector3().fromArray(h.a), lb: new THREE.Vector3().fromArray(h.b), a: new THREE.Vector3(), b: new THREE.Vector3(), r: h.r, mult: h.mult, whenGateOpen: h.whenGateOpen ?? null, active: true }));
    this.body = boss.rig.data.bodyColliders.map((c) => ({ seg: c.seg, r: c.r, c: new THREE.Vector3() }));
    this.attacks = [];
    // Solid capsules (what the knight cannot pass through): every hurt capsule except the furnace core inside the
    // ribcage, a bigger hand (palm + splayed fingers), the feet, and the grafted masses on the limbs (shields, the
    // ram, soldiers). World space, refreshed every update; pa / pb are the previous end points.
    //   -> [{ id, seg, limb, a, b, pa, pb, r }]
    const LIMB = /^(arm_|leg_|palm_|foot_)/, V = (v) => new THREE.Vector3().fromArray(v);
    const solid = (id, seg, la, lb, r) => ({ id, seg, la, lb, r, limb: LIMB.test(seg), a: new THREE.Vector3(), b: new THREE.Vector3(), pa: new THREE.Vector3(), pb: new THREE.Vector3(), fresh: true });
    this.solid = [];
    for (const h of this.hurt) {
      if (h.id === 'core') continue;
      if (h.seg.startsWith('palm_')) this.solid.push(solid(h.id, h.seg, V([0, 0.1, 0]), V([0, 1.05, 0]), SOLID.hand));
      else this.solid.push(solid(h.id, h.seg, h.la, h.lb, h.r));
    }
    for (const s of ['l', 'r']) if (boss.rig.seg[`foot_${s}`]) this.solid.push(solid(`foot_${s}`, `foot_${s}`, V(SOLID.foot.a), V(SOLID.foot.b), SOLID.foot.r));
    for (const g of boss.rig.data.grafts || []) if (LIMB.test(g.seg) && g.r >= SOLID.graftMin && g.kind !== 'banner' && boss.rig.seg[g.seg]) this.solid.push(solid(g.id, g.seg, V(g.a), V(g.b), g.r));
  }
  reset() { this.attacks.length = 0; if (this.solid) for (const c of this.solid) c.fresh = true; }

  begin(moveName, hit) {
    const b = this.boss;
    const mk = (extra) => ({ move: moveName, hit, age: 0, fresh: true, done: false, ...extra });
    const at = hit.attach || 'arm_l';
    if (hit.shape === 'ring') {
      const c = new THREE.Vector3();
      this.point(hit.centre || 'root', c); c.y = 0;
      this.attacks.push(mk({ type: 'ring', c, r: hit.r0 ?? 0.5, r0: hit.r0 ?? 0.5, r1: hit.r1 ?? 4.5, speed: hit.speed ?? 12, thick: hit.thick ?? 1.2, height: hit.height ?? 1.0, persist: true }));
    } else if (hit.shape === 'cone') {
      this.attacks.push(mk({ type: 'cone', o: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, 1), cosHalf: Math.cos(((hit.halfAngleDeg ?? 24) * Math.PI) / 180), len: 0, maxLen: hit.length ?? 9, grow: hit.grow ?? 22 }));
    } else {
      const parts = at === 'body' ? ['body'] : at === 'wall' ? ['wall'] : at === 'head' ? ['head'] : at.startsWith('hand') ? [at] : at.startsWith('arm_full') ? [at.replace('arm_full', 'armA'), at.replace('arm_full', 'armB'), at.replace('arm_full', 'hand')] : [at.replace('arm', 'armB'), at.replace('arm', 'hand')];
      // radii follow the rebuilt mass: the splayed hand is ~0.6 m to either side of its axis, the right forearm carries
      // the ram, and neither may be thinner than what the player sees coming
      const d = b.rig.data, handR = d.arm.hand.palm.width * 0.9, ram = (d.grafts || []).some((g) => g.kind === 'ram' && g.seg === 'arm_fore_r');
      const rad = (p) => { const r = hit.radius ?? 0.45; return p === 'wall' || p === 'head' ? r : p.startsWith('hand') ? Math.max(r, handR) : p === 'armB_r' && ram ? Math.max(r, 0.55) : r; };
      for (const p of parts) this.attacks.push(mk({ type: 'capsule', part: p, a: new THREE.Vector3(), b: new THREE.Vector3(), pa: new THREE.Vector3(), pb: new THREE.Vector3(), r: rad(p) }));
    }
  }
  end(moveName, hit) {
    for (const s of this.attacks) if (s.hit === hit && s.move === moveName && !s.persist) s.done = true;
  }
  clear() { this.attacks.length = 0; }

  point(name, out) {
    const b = this.boss, p = b.pose;
    if (name === 'root') return out.copy(b.root.pos);
    if (name === 'hand_l' || name === 'hand_r') return out.copy(p.arm[name.slice(-1)][3]);
    if (name === 'hands') return out.addVectors(p.arm.l[3], p.arm.r[3]).multiplyScalar(0.5);
    if (name === 'body') return out.copy(p.rib.pos);
    if (name === 'gate') return out.copy(p.gate);
    if (name === 'head') return out.copy(b.rig.seg.head.position);
    return out.copy(b.root.pos);
  }
  ends(part, a, b) {
    const p = this.boss.pose, s = part.slice(-1), rig = this.boss.rig;
    if (part === 'body') { const hz = rig.data.ribcage.size[2] * 0.27; a.set(0, -0.2, -hz).applyQuaternion(p.rib.quat).add(p.rib.pos); b.set(0, -0.2, hz).applyQuaternion(p.rib.quat).add(p.rib.pos); return; }
    // the face between the two forearms (shield wall shove, ladder drag): wrist to wrist, held at chest height or lower
    if (part === 'head') { const nk = p.neck; a.copy(nk[Math.max(0, nk.length - 3)]); b.copy(nk[nk.length - 1]); return; } // last neck link + skull
    if (part === 'wall') { a.copy(p.arm.l[3]); b.copy(p.arm.r[3]); a.y = Math.min(a.y, 1.2); b.y = Math.min(b.y, 1.2); return; }
    if (part.startsWith('hand')) { a.copy(p.arm[s][3]); rig.distal(`palm_${s}`, b); _v.subVectors(b, a).multiplyScalar(0.8); b.add(_v); return; }
    if (part.startsWith('armA')) { a.copy(p.arm[s][1]); b.copy(p.arm[s][2]); return; }
    if (part.startsWith('armB')) { a.copy(p.arm[s][2]); b.copy(p.arm[s][3]); return; }
  }

  update(dt) {
    const b = this.boss, p = b.pose;
    for (const h of this.hurt) {
      const o = b.rig.seg[h.seg];
      h.a.copy(h.la).applyQuaternion(o.quaternion).add(o.position);
      h.b.copy(h.lb).applyQuaternion(o.quaternion).add(o.position);
      h.active = h.whenGateOpen == null ? true : b.gateOpen >= h.whenGateOpen;
    }
    for (const c of this.body) c.c.copy(b.rig.seg[c.seg].position);
    for (const c of this.solid) {
      const o = b.rig.seg[c.seg];
      c.pa.copy(c.a); c.pb.copy(c.b);
      c.a.copy(c.la).applyQuaternion(o.quaternion).add(o.position);
      c.b.copy(c.lb).applyQuaternion(o.quaternion).add(o.position);
      if (c.fresh) { c.pa.copy(c.a); c.pb.copy(c.b); c.fresh = false; }
    }
    for (let i = this.attacks.length - 1; i >= 0; i--) {
      const s = this.attacks[i];
      s.age += dt;
      if (s.type === 'capsule') {
        if (s.fresh) { this.ends(s.part, s.a, s.b); s.pa.copy(s.a); s.pb.copy(s.b); }
        else { s.pa.copy(s.a); s.pb.copy(s.b); this.ends(s.part, s.a, s.b); }
      } else if (s.type === 'ring') {
        s.r = s.r0 + s.speed * s.age;
        if (s.r >= s.r1) s.done = true;
      } else if (s.type === 'cone') {
        s.o.copy(p.gate);
        s.dir.copy(p.gateDir);
        s.len = Math.min(s.maxLen, s.len + s.grow * dt);
      }
      s.fresh = false;
      if (s.done) this.attacks.splice(i, 1);
    }
  }

  // Convenience for a combat system or the lab: does a vertical capsule (feet at p, height h, radius r) touch
  // any active attack shape? Returns the list of shapes hit.
  testActor(p, r = 0.35, h = 1.8) {
    const out = [];
    for (const s of this.attacks) {
      if (s.type === 'capsule') {
        // distance between segment a-b and the vertical segment p..p+h (sampled on the actor axis)
        let best = 1e9;
        for (let k = 0; k <= 4; k++) {
          _v.set(p.x, p.y + (h * k) / 4, p.z);
          best = Math.min(best, distPointSeg(_v, s.a, s.b), distPointSeg(_v, s.pa, s.pb));
        }
        if (best <= r + s.r) out.push(s);
      } else if (s.type === 'ring') {
        const d = Math.hypot(p.x - s.c.x, p.z - s.c.z);
        if (Math.abs(d - s.r) <= s.thick / 2 + r && p.y < s.height) out.push(s);
      } else if (s.type === 'cone') {
        _v.set(p.x - s.o.x, 0, p.z - s.o.z);
        const d = _v.length();
        _w.set(s.dir.x, 0, s.dir.z).normalize();
        if (d < s.len && d > 0.01 && _v.dot(_w) / d >= s.cosHalf) out.push(s);
      }
    }
    return out;
  }
}

export function distPointSeg(p, a, b) {
  _w.subVectors(b, a);
  const l2 = _w.lengthSq();
  const t = l2 > 0 ? clamp((p.x - a.x) * _w.x / l2 + (p.y - a.y) * _w.y / l2 + (p.z - a.z) * _w.z / l2, 0, 1) : 0;
  return Math.hypot(p.x - (a.x + _w.x * t), p.y - (a.y + _w.y * t), p.z - (a.z + _w.z * t));
}
