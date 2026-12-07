// Procedural quadruped crawl for 2 very long arms + 2 hind legs.
// Each limb keeps a planted world position. When the body has carried its "home" spot far enough from the plant
// (distance trigger) or the creature has been still for a while (settle trigger), the limb takes a step: a short
// anticipation where the fingers peel off, a slow lift, a fast swing and a hard plant slightly ahead of where the
// body will be. Diagonal limbs may move together, the two hands (or two feet) never do. The body solve in boss.js
// reads lift/contact/plant events from here for height, roll, yaw lead and the surge after each hand plant.
import * as THREE from 'three';
import { clamp, lerp, saturate, smoothstep, rotY, damp } from './mathx.js';

export const TIERS = {
  //          root speed, trigger radius, swing time, lift height, anticipation, limbs in the air, body drop
  // fast pass: every tier is quicker (crawl 2.0 -> 2.9 m/s, scuttle 4.0 -> 5.6 m/s) with shorter swings to match
  creep:   { speed: 1.3, handR: 0.5,  footR: 0.45, handDur: 0.7,  footDur: 0.58, handLift: 0.6,  footLift: 0.1,  pre: 0.14, maxAir: 1, bodyDrop: 0.0,  surge: 0.6 },
  crawl:   { speed: 2.9, handR: 0.82, footR: 0.74, handDur: 0.4,  footDur: 0.34, handLift: 0.9,  footLift: 0.16, pre: 0.06, maxAir: 2, bodyDrop: 0.1,  surge: 0.45 },
  scuttle: { speed: 5.6, handR: 0.92, footR: 0.86, handDur: 0.2,  footDur: 0.18, handLift: 0.5,  footLift: 0.26, pre: 0.01, maxAir: 2, bodyDrop: 0.42, surge: 0.18 },
  // fix round: turning on the spot to face a target that got behind it: quick low steps, both diagonals working
  pivot:   { speed: 2.9, handR: 0.95, footR: 0.82, handDur: 0.21, footDur: 0.19, handLift: 0.6,  footLift: 0.2,  pre: 0.03, maxAir: 2, bodyDrop: 0.1, surge: 0.2 },
};
export const LIMBS = ['hand_l', 'foot_r', 'hand_r', 'foot_l'];
const DIAG = { hand_l: 'foot_r', foot_r: 'hand_l', hand_r: 'foot_l', foot_l: 'hand_r' };
const PAIR = { hand_l: 'hand_r', hand_r: 'hand_l', foot_l: 'foot_r', foot_r: 'foot_l' };

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

export class Gait {
  constructor(rigData) {
    const arm = rigData.arm, leg = rigData.leg;
    this.limbs = {};
    for (const name of LIMBS) {
      const isHand = name.startsWith('hand'), sx = name.endsWith('_l') ? 1 : -1;
      const h = isHand ? arm.home : leg.home;
      this.limbs[name] = {
        name, isHand, side: sx,
        home: new THREE.Vector3(h[0] * sx, 0, h[2]),
        pos: new THREE.Vector3(), planted: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(),
        stepping: false, t: 0, dur: 0.5, pre: 0, lift: 0, liftH: 0.5, contact: 1, sincePlant: 9, plantYaw: 0, err: 0,
      };
    }
    this.events = [];
    this.surge = 1; // multiplier on root speed: slow while a hand swings, a lurch after it plants
    this._surgeKick = 0;
    this.sinceStep = 9;
    this.homeScale = new THREE.Vector3(1, 1, 1); // moves/tiers can narrow or widen the stance
    this.stepCount = 0;
    this.pivotRate = 0; // rad/s the root wants to turn at while pivoting on the spot (set by boss.js)
  }

  reset(rootPos, yaw) {
    for (const name of LIMBS) {
      const l = this.limbs[name];
      this.ideal(l, rootPos, yaw, l.planted);
      l.pos.copy(l.planted); l.stepping = false; l.lift = 0; l.contact = 1; l.sincePlant = 9; l.plantYaw = yaw; l.t = 0;
    }
    this.events.length = 0; this.surge = 1; this._surgeKick = 0; this.sinceStep = 9;
  }

  ideal(l, rootPos, yaw, out) {
    _v.set(l.home.x * this.homeScale.x, 0, l.home.z * this.homeScale.z);
    rotY(out, _v, yaw).add(rootPos);
    out.y = 0;
    return out;
  }

  // A move hands a limb back: plant where it is if it is on the ground, otherwise step home from mid-air.
  adopt(name, worldPos, rootPos, yaw, tier = TIERS.crawl) {
    const l = this.limbs[name];
    if (worldPos.y < 0.2) {
      l.planted.set(worldPos.x, 0, worldPos.z); l.pos.copy(l.planted); l.stepping = false; l.lift = 0; l.contact = 1; l.sincePlant = 0.2; l.plantYaw = yaw;
    } else {
      l.pos.copy(worldPos); l.from.copy(worldPos); this.ideal(l, rootPos, yaw, l.to);
      l.stepping = true; l.t = 0; l.pre = 0; l.dur = (l.isHand ? tier.handDur : tier.footDur) * 1.1; l.liftH = 0.25; l.contact = 0; l.fromAir = true; l.yawFrom = l.plantYaw;
    }
  }
  // Put a limb down right now (used when a move starts and needs a stable base).
  forcePlant(name) {
    const l = this.limbs[name];
    if (!l.stepping) return;
    l.planted.set(l.pos.x, 0, l.pos.z); l.pos.copy(l.planted); l.stepping = false; l.lift = 0; l.contact = 1; l.sincePlant = 0;
  }

  /**
   * dt, root {pos, yaw}, vel (world, m/s), yawRate (rad/s), tier (TIERS entry), busy: {limb:true} limbs a move
   * owns, locked: {limb:true} limbs that must stay planted.
   */
  update(dt, root, vel, yawRate, tier, busy = {}, locked = {}) {
    this.events.length = 0;
    this.sinceStep += dt;
    const speed = Math.hypot(vel.x, vel.z);
    // fix round: while the creature is pivoting to face its target the steps keep their walking cadence and lead the
    // turn it WANTS to make (pivotRate), not the throttled one. Before, the yaw throttle dropped the rate under the
    // "moving" threshold, the gait fell back to unhurried settle steps and a 180 degree turn took 7.8 s in fits and starts.
    const pivoting = !!this.pivotRate;
    const moving = speed > 0.12 || Math.abs(yawRate) > 0.12 || pivoting;
    const leadYaw = pivoting && Math.abs(this.pivotRate) > Math.abs(yawRate) ? yawRate + (this.pivotRate - yawRate) * 0.7 : yawRate; // hands only: the feet sit near the pivot
    let air = 0;
    for (const n of LIMBS) if (this.limbs[n].stepping && !busy[n]) air++;

    // --- advance steps in flight ---
    for (const name of LIMBS) {
      const l = this.limbs[name];
      l.sincePlant += dt;
      if (busy[name]) { l.stepping = false; continue; }
      if (!l.stepping) continue;
      if (l.pre > 0) { // anticipation: fingers peel, wrist has not left yet
        l.pre -= dt; l.contact = Math.max(0.15, l.contact - dt * 6); l.from.copy(l.pos);
        continue;
      }
      l.t += dt / l.dur;
      const s = saturate(l.t);
      // re-aim while there is still time, so the plant lands where the body will be
      if (s < 0.7) { this.landing(l, root, vel, l.isHand ? leadYaw : yawRate, tier, (1 - s) * l.dur, _v2); l.to.lerp(_v2, 1 - Math.exp(-10 * dt)); }
      // slow peel, fast swing, hard plant: horizontal progress is back-loaded, the arc peaks late
      const h = l.isHand ? lerp(s * s * (3 - 2 * s), Math.pow(s, 2.4), 0.55) : s * s * (3 - 2 * s);
      const arc = l.isHand ? Math.pow(Math.sin(Math.PI * Math.pow(s, 1.35)), 0.9) : Math.sin(Math.PI * s);
      l.pos.lerpVectors(l.from, l.to, h);
      // the hand / foot turns to its landing heading during the swing, never on the ground
      if (l.yawFrom != null) l.plantYaw = l.yawFrom + (root.yaw + yawRate * (1 - s) * l.dur - l.yawFrom) * (s * s * (3 - 2 * s));
      // a swinging foot goes round the other foot, never through it (quick pivots used to cross the shins)
      if (!l.isHand) {
        const o = this.limbs[PAIR[name]]; let dx = l.pos.x - o.pos.x, dz = l.pos.z - o.pos.z; const dd = Math.hypot(dx, dz), MIN = 0.95;
        if (dd < MIN) { if (dd < 1e-3) { dx = l.side * Math.cos(root.yaw); dz = -l.side * Math.sin(root.yaw); } else { dx /= dd; dz /= dd; } const k = (MIN - dd) * Math.sin(Math.PI * s); l.pos.x += dx * k; l.pos.z += dz * k; }
      }
      const baseY = l.fromAir ? l.from.y * (1 - s) * (1 - s) : 0;
      l.pos.y = baseY + arc * l.liftH;
      l.lift = saturate(l.pos.y / Math.max(l.liftH, 0.2));
      l.contact = s > 0.85 ? (s - 0.85) / 0.15 : 0;
      if (s >= 1) {
        l.stepping = false; l.fromAir = false; l.planted.copy(l.to); l.planted.y = 0; l.pos.copy(l.planted); l.lift = 0; l.contact = 1; l.sincePlant = 0; if (l.yawFrom == null) l.plantYaw = root.yaw; l.yawFrom = null;
        const strength = l.isHand ? clamp(0.5 + l.liftH * 0.6, 0.4, 1.2) : 0.35;
        this.events.push({ type: 'step', limb: name, pos: l.planted.clone(), strength });
        if (l.isHand) this._surgeKick = 1;
        this.stepCount++;
      }
    }

    // --- decide new steps ---
    let best = null, bestRatio = 0;
    for (const name of LIMBS) {
      const l = this.limbs[name];
      if (busy[name] || locked[name]) { l.err = 0; continue; }
      if (l.stepping) continue;
      this.ideal(l, root.pos, root.yaw, _v);
      l.err = Math.hypot(l.planted.x - _v.x, l.planted.z - _v.z);
      const R = moving ? (l.isHand ? tier.handR : tier.footR) : 0.32;
      const ratio = l.err / R;
      if (ratio < 1) continue;
      const pair = this.limbs[PAIR[name]];
      const pairDown = !pair.stepping && !(busy[PAIR[name]]) && pair.sincePlant > 0.06;
      if (!pairDown && ratio < 3.2) continue; // never both hands (or both feet) in the air unless badly strained
      if (!moving && this.sinceStep < 0.38) continue; // settle steps come one at a time, unhurried
      if (air >= tier.maxAir && ratio < 2.2) continue;
      if (air >= 1 && tier.maxAir >= 2 && ratio < 2.2) {
        // the only limb allowed to join one that is already swinging is its diagonal partner
        const diag = this.limbs[DIAG[name]];
        if (!diag.stepping) continue;
      }
      if (l.sincePlant < 0.1) continue;
      if (ratio > bestRatio) { bestRatio = ratio; best = l; }
    }
    if (best) {
      const l = best;
      l.stepping = true; l.t = 0; l.fromAir = false; l.yawFrom = l.plantYaw;
      l.from.copy(l.planted);
      l.dur = (l.isHand ? tier.handDur : tier.footDur) * (moving ? 1 : 1.25);
      l.pre = moving ? tier.pre : 0.14;
      l.liftH = (l.isHand ? tier.handLift : tier.footLift) * (moving ? 1 : 0.55);
      this.landing(l, root, vel, l.isHand ? leadYaw : yawRate, tier, l.dur + l.pre, l.to);
      const dist = l.from.distanceTo(l.to);
      l.dur *= clamp(dist / 1.6, 0.7, 1.25);
      this.sinceStep = 0;
      this.events.push({ type: 'lift', limb: l.name, pos: l.from.clone() });
    }

    // --- surge: the body hangs back while a hand reaches, then lurches as the planted hand hauls it forward ---
    let handAir = 0;
    for (const n of ['hand_l', 'hand_r']) { const l = this.limbs[n]; if (l.stepping && !busy[n]) handAir = Math.max(handAir, l.pre > 0 ? 0.5 : 1); }
    this._surgeKick = damp(this._surgeKick, 0, 4.5, dt);
    const target = 1 - tier.surge * handAir * 0.75 + tier.surge * 1.5 * this._surgeKick;
    this.surge = damp(this.surge, target, 9, dt);
  }

  landing(l, root, vel, yawRate, tier, tau, out) {
    // where will this limb's home spot be when the step lands, plus a lead in the direction it is travelling
    _v3.set(root.pos.x + vel.x * tau, 0, root.pos.z + vel.z * tau);
    this.ideal(l, _v3, root.yaw + yawRate * tau, out);
    // velocity of the home spot (linear + turning)
    const rx = out.x - _v3.x, rz = out.z - _v3.z;
    const vx = vel.x + yawRate * rz, vz = vel.z - yawRate * rx;
    const sp = Math.hypot(vx, vz);
    if (sp > 0.05) {
      const R = (l.isHand ? tier.handR : tier.footR) * 0.9 * saturate(sp / 0.5);
      out.x += (vx / sp) * R; out.z += (vz / sp) * R;
    }
    // a foot always lands on its own side of the body (a fast pivot must not cross the legs)
    if (!l.isHand) {
      const yl = root.yaw + yawRate * tau, cx = Math.cos(yl), sz = -Math.sin(yl), lxo = (out.x - _v3.x) * cx + (out.z - _v3.z) * sz, need = 0.6 - l.side * lxo;
      if (need > 0) { out.x += cx * need * l.side; out.z += sz * need * l.side; }
    }
    // feet never land on each other: keep a foot's landing spot clear of where the other foot is (or is going)
    if (!l.isHand) {
      const o = this.limbs[PAIR[l.name]], op = o.stepping ? o.to : o.planted;
      let dx = out.x - op.x, dz = out.z - op.z; const dd = Math.hypot(dx, dz), MIN = 1.15;
      if (dd < MIN) { if (dd < 1e-3) { dx = l.side * Math.cos(root.yaw); dz = -l.side * Math.sin(root.yaw); } else { dx /= dd; dz /= dd; } out.x = op.x + dx * MIN; out.z = op.z + dz * MIN; }
    }
    out.y = 0;
    return out;
  }
}
