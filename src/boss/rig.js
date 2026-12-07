// Gate-Mother skeleton: a flat set of RIGID segments (one Object3D per segment, world space under rig.group).
// Nothing is skinned. The solvers write joint positions; this module turns them into rigid transforms and can
// measure what was actually written (joint gaps = "stretch", hinge angles, ground clearance) for the validators.
import * as THREE from 'three';
import { DEG, quatFromYZ, quatFromYX } from './mathx.js';
import { interiorAngle } from './ik.js';

const SIDES = ['l', 'r'];
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();

export class Rig {
  constructor(data) {
    this.data = data;
    this.group = new THREE.Group();
    this.group.name = 'gate_mother_rig';
    this.seg = {};
    this.chains = {}; // name -> [segment ids] proximal to distal (for gap measurement)
    const d = data;
    const add = (id, part, length, radius, extra = {}, parent = this.group) => {
      const o = new THREE.Object3D();
      o.name = id;
      o.userData = { part, length, radius, ...extra };
      parent.add(o);
      this.seg[id] = o;
      return o;
    };
    const rib = add('ribcage', 'ribcage', d.ribcage.size[2], d.ribcage.size[0] / 2, { natural: true });
    for (const s of SIDES) {
      const g = add(`gate_${s}`, 'gate', d.ribcage.gate.length, 0.05, { natural: true, side: s, optionalPart: true }, rib);
      g.position.set((s === 'l' ? 1 : -1) * d.ribcage.gate.hinge[0], d.ribcage.gate.hinge[1], d.ribcage.gate.hinge[2]);
    }
    for (let i = 0; i < d.lumbar.count; i++) add(`lumbar_${i}`, d.lumbar.part, d.lumbar.length, d.lumbar.radius, { index: i });
    add('pelvis', 'pelvis', d.pelvis.size[2], d.pelvis.size[0] / 2, { natural: true });
    for (let i = 0; i < d.neck.count; i++) add(`neck_${i}`, d.neck.part, d.neck.length, d.neck.radius * (1 - i * 0.07), { index: i });
    add('head', 'head', d.head.length, d.head.radius, { natural: true });
    this.chains.lumbar = Array.from({ length: d.lumbar.count }, (_, i) => `lumbar_${i}`);
    this.chains.neck = Array.from({ length: d.neck.count }, (_, i) => `neck_${i}`);
    for (const s of SIDES) {
      const arm = [];
      for (const sg of d.arm.segments) { add(`${sg.id}_${s}`, sg.id, sg.length, sg.radius, { side: s }); arm.push(`${sg.id}_${s}`); }
      const hand = d.arm.hand;
      add(`palm_${s}`, hand.palm.part, hand.palm.length, hand.palm.width / 2, { side: s });
      arm.push(`palm_${s}`);
      this.chains[`arm_${s}`] = arm;
      for (let f = 0; f < hand.fingers; f++) {
        const ids = [];
        const F = hand.finger, segScale = F.segScale || [1, 1, 1], parts = F.parts || [];
        for (let j = 0; j < F.segments; j++) {
          const id = `finger_${s}_${f}_${j}`;
          add(id, parts[j] || F.part, F.length * hand.fingerScale[f] * segScale[j], F.radius, { side: s, finger: f, joint: j, scale: hand.fingerScale[f], tip: j === F.segments - 1 });
          ids.push(id);
        }
        this.chains[`finger_${s}_${f}`] = ids;
      }
      const leg = [];
      for (const sg of d.leg.segments) { add(`${sg.id}_${s}`, sg.id, sg.length, sg.radius, { side: s }); leg.push(`${sg.id}_${s}`); }
      add(`foot_${s}`, d.leg.foot.part, d.leg.foot.length, d.leg.foot.width / 2, { natural: true, side: s });
      this.chains[`leg_${s}`] = leg;
    }
    this.props = [];
    d.props.forEach((p, i) => {
      const o = add(`${p.part}_${i}`, p.part, p.length, p.part === 'arrow' ? 0.018 : 0.035, { prop: true }, this.seg[p.parent]);
      o.position.fromArray(p.pos);
      const dir = new THREE.Vector3().fromArray(p.dir).normalize();
      const rest = quatFromYZ(new THREE.Quaternion(), dir, new THREE.Vector3(0, 0, 1)).clone();
      o.quaternion.copy(rest);
      this.props.push({ obj: o, parent: this.seg[p.parent], rest, dir });
    });
    // limits in radians
    this.limits = {
      arm: [d.arm.limitsDeg.elbow1.map((x) => x * DEG), d.arm.limitsDeg.elbow2.map((x) => x * DEG)],
      leg: [d.leg.limitsDeg.knee.map((x) => x * DEG)],
      shoulderCone: d.arm.limitsDeg.shoulderCone * DEG,
      hipCone: d.leg.limitsDeg.hipCone * DEG,
      neckBend: d.neck.bendMaxDeg * DEG,
      lumbarBend: d.lumbar.bendMaxDeg * DEG,
    };
  }

  // Place a limb-like segment from joint a toward joint b (rigid: only position + rotation are written).
  setLimb(id, a, b, zRef) {
    const o = this.seg[id];
    o.position.copy(a);
    _v.subVectors(b, a).normalize();
    quatFromYZ(o.quaternion, _v, zRef);
  }
  // Same, with the roll taken from the bend-plane normal (segment +X): no flip when the segment crosses the pole.
  setLimbX(id, a, b, xRef) {
    const o = this.seg[id];
    o.position.copy(a);
    _v.subVectors(b, a).normalize();
    quatFromYX(o.quaternion, _v, xRef);
  }
  setPose(id, pos, quat) { const o = this.seg[id]; o.position.copy(pos); o.quaternion.copy(quat); }

  // Distal end (world) of a limb-like segment as actually posed.
  distal(id, out) {
    const o = this.seg[id];
    return out.set(0, o.userData.length, 0).applyQuaternion(o.quaternion).add(o.position);
  }

  /**
   * Measure the pose that is on the Object3Ds right now. `pose` supplies the solved joint lists and frames
   * (see Boss.pose). Returns numbers a validator can assert on:
   *   stretch: max joint gap / segment length over all chains (rigid chain => ~1e-7)
   *   limit: max hinge limit violation in degrees (elbows, knees, neck, lumbar: exact by construction)
   *   cone: shoulder/hip cone overshoot in degrees (soft: the solver may cross it briefly while a limb swings round)
   *   groundEnd: deepest hand/foot point below the floor in metres (>= 0), groundJoint: same for elbows/knees/head
   *   scale: max deviation of any segment's scale from 1 (rigid => 0)
   */
  measure(pose) {
    const m = { stretch: 0, limit: 0, cone: 0, groundEnd: 0, groundJoint: 0, scale: 0, nan: 0 };
    for (const name in this.chains) {
      const ids = this.chains[name];
      for (let i = 0; i + 1 < ids.length; i++) {
        this.distal(ids[i], _v);
        const gap = _v.distanceTo(this.seg[ids[i + 1]].position);
        m.stretch = Math.max(m.stretch, gap / this.seg[ids[i]].userData.length);
      }
    }
    // chain roots/ends must sit on their anchors as well (shoulder, hip, wrist->palm, lumbar->pelvis, neck->head)
    const gapTo = (id, p, L) => { m.stretch = Math.max(m.stretch, this.distal(id, _v).distanceTo(p) / L); };
    const rootGap = (id, p, L) => { m.stretch = Math.max(m.stretch, this.seg[id].position.distanceTo(p) / L); };
    for (const s of SIDES) {
      rootGap(`arm_upper_${s}`, pose.shoulder[s], 2); rootGap(`leg_thigh_${s}`, pose.hip[s], 1.3);
      gapTo(`leg_shin_${s}`, this.seg[`foot_${s}`].position, 1.4);
      for (let f = 0; f < this.data.arm.hand.fingers; f++) rootGap(`finger_${s}_${f}_0`, pose.fingerBase[s][f], 0.38);
    }
    rootGap('lumbar_0', pose.ribRear, 0.6); gapTo(`lumbar_${this.data.lumbar.count - 1}`, pose.pelvisFront, 0.6);
    rootGap('neck_0', pose.neckBase, 0.42); gapTo(`neck_${this.data.neck.count - 1}`, this.seg.head.position, 0.42);
    const over = (ang, lo, hi) => Math.max(0, lo - ang, ang - hi) / DEG;
    for (const s of SIDES) {
      const aj = pose.arm[s], lj = pose.leg[s];
      m.limit = Math.max(m.limit, over(interiorAngle(aj, 1), ...this.limits.arm[0]), over(interiorAngle(aj, 2), ...this.limits.arm[1]), over(interiorAngle(lj, 1), ...this.limits.leg[0]));
      _v.subVectors(aj[1], aj[0]).normalize();
      m.cone = Math.max(m.cone, over(Math.acos(Math.min(1, Math.max(-1, _v.dot(pose.shoulderAxis[s])))), 0, this.limits.shoulderCone));
      _v.subVectors(lj[1], lj[0]).normalize();
      m.cone = Math.max(m.cone, over(Math.acos(Math.min(1, Math.max(-1, _v.dot(pose.hipAxis[s])))), 0, this.limits.hipCone));
      // ground: wrist, palm end, finger joints + tips, ankle, toe
      const lowEnd = (y) => { m.groundEnd = Math.max(m.groundEnd, -y); };
      lowEnd(aj[3].y); lowEnd(this.distal(`palm_${s}`, _v).y); lowEnd(lj[2].y);
      const foot = this.seg[`foot_${s}`];
      lowEnd(_v.set(0, 0, foot.userData.length).applyQuaternion(foot.quaternion).add(foot.position).y);
      for (let f = 0; f < this.data.arm.hand.fingers; f++) for (let j = 0; j < this.data.arm.hand.finger.segments; j++) lowEnd(this.distal(`finger_${s}_${f}_${j}`, _v).y);
      m.groundJoint = Math.max(m.groundJoint, -aj[1].y, -aj[2].y, -lj[1].y);
    }
    // spine + neck hinge limits
    const nj = pose.neck;
    for (let i = 1; i < nj.length - 1; i++) m.limit = Math.max(m.limit, over(Math.PI - interiorAngle(nj, i), 0, this.limits.neckBend + 1e-4));
    m.limit = Math.max(m.limit, over(Math.PI - interiorAngle(pose.lumbar, 1), 0, this.limits.lumbarBend + 1e-4));
    for (const p of nj) m.groundJoint = Math.max(m.groundJoint, -p.y);
    m.groundJoint = Math.max(m.groundJoint, -(pose.rib.pos.y - this.data.ribcage.size[1] / 2), -(pose.pelvis.pos.y - 0.25));
    for (const id in this.seg) {
      const o = this.seg[id];
      m.scale = Math.max(m.scale, Math.abs(o.scale.x - 1), Math.abs(o.scale.y - 1), Math.abs(o.scale.z - 1));
      if (!(Number.isFinite(o.position.x + o.position.y + o.position.z) && Number.isFinite(o.quaternion.x + o.quaternion.y + o.quaternion.z + o.quaternion.w))) m.nan++;
    }
    return m;
  }
}

export async function loadRigData(url = '/boss/rig.json') {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`rig.json: ${r.status}`);
  return r.json();
}
