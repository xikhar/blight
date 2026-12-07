// Pose checks on the rigid segments as they are posed right now (used by the lab test and the headless scan).
//   jointGaps(boss): every joint of the puppet is a pair of ball ends that must stay concentric. For each joint the
//     distance between the proximal segment's joint point and the distal segment's pivot is measured on the Object3Ds,
//     and the gap between the two ball surfaces (pivot distance minus both ball radii, 0 when they overlap). Radii come
//     from rig.json "joints" (measured on the part meshes). Returns { offset, gap, at } in metres.
//   interpenetration(boss): capsule proxies of all segments; deepest overlap between segments that do not share a
//     joint. Returns { depth, pair }.
import * as THREE from 'three';

const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3(), _r = new THREE.Vector3();
const SIDES = ['l', 'r'];

function build(boss) {
  const rig = boss.rig, d = rig.data, J = d.joints || {};
  const joints = [], caps = [], adj = new Set();
  const link = (a, b) => { adj.add(a + '|' + b); adj.add(b + '|' + a); };
  // joint: A's point (local to A) must coincide with B's origin
  const joint = (name, a, la, b, key) => { const r = J[key] || [0.1, 0.1]; joints.push({ name, a: rig.seg[a], la: new THREE.Vector3(...la), b: rig.seg[b], ra: r[0], rb: r[1] }); link(a, b); };
  const cap = (id, a, b, r) => caps.push({ id, seg: rig.seg[id], la: new THREE.Vector3(...a), lb: new THREE.Vector3(...b), r, a: new THREE.Vector3(), b: new THREE.Vector3() });
  const R = d.ribcage, P = d.pelvis, A = d.arm.segments, L = d.leg.segments, N = d.neck, LU = d.lumbar;
  cap('ribcage', [0, 0, -R.size[2] * 0.22], [0, 0, R.size[2] * 0.22], Math.min(R.size[0], R.size[1]) * 0.42); cap('pelvis', [-0.16, -0.05, 0], [0.16, -0.05, 0], 0.36);
  cap('head', [0, 0.12, 0.1], [0, 0.12, 0.22], 0.17);
  joint('neck_root', 'ribcage', R.neckBase, 'neck_0', 'neck_root');
  for (let i = 0; i < N.count; i++) { cap(`neck_${i}`, [0, 0, 0], [0, N.length, 0], 0.09); joint(`neck_${i + 1}`, `neck_${i}`, [0, N.length, 0], i + 1 < N.count ? `neck_${i + 1}` : 'head', i + 1 < N.count ? 'neck' : 'head'); }
  joint('lumbar_root', 'ribcage', R.rear, 'lumbar_0', 'lumbar_root');
  for (let i = 0; i < LU.count; i++) { cap(`lumbar_${i}`, [0, 0, 0], [0, LU.length, 0], 0.14); if (i + 1 < LU.count) joint(`lumbar_${i + 1}`, `lumbar_${i}`, [0, LU.length, 0], `lumbar_${i + 1}`, 'lumbar'); }
  // the pelvis end of the lumbar chain: pelvis.front (pelvis frame) must coincide with the last lumbar's distal end
  joints.push({ name: 'lumbar_pelvis', a: rig.seg[`lumbar_${LU.count - 1}`], la: new THREE.Vector3(0, LU.length, 0), b: rig.seg.pelvis, lb: new THREE.Vector3(...P.front), ra: (J.lumbar_pelvis || [0.07, 0.09])[0], rb: (J.lumbar_pelvis || [0.07, 0.09])[1] });
  link(`lumbar_${LU.count - 1}`, 'pelvis'); link('lumbar_0', 'pelvis'); link('lumbar_1', 'ribcage'); link('neck_1', 'ribcage');
  for (const s of SIDES) {
    const sx = s === 'l' ? 1 : -1;
    joint(`shoulder_${s}`, 'ribcage', [R.shoulder[0] * sx, R.shoulder[1], R.shoulder[2]], `arm_upper_${s}`, 'shoulder');
    joint(`elbow1_${s}`, `arm_upper_${s}`, [0, A[0].length, 0], `arm_mid_${s}`, 'elbow1');
    joint(`elbow2_${s}`, `arm_mid_${s}`, [0, A[1].length, 0], `arm_fore_${s}`, 'elbow2');
    joint(`wrist_${s}`, `arm_fore_${s}`, [0, A[2].length, 0], `palm_${s}`, 'wrist');
    for (let i = 0; i < 3; i++) cap(`${A[i].id}_${s}`, [0, 0.12, 0], [0, A[i].length - 0.12, 0], A[i].radius * 0.7);
    cap(`palm_${s}`, [0, 0.12, 0], [0, d.arm.hand.palm.length * 0.76, 0], 0.11);
    const H = d.arm.hand;
    for (let f = 0; f < H.fingers; f++) {
      const len = H.finger.length * H.fingerScale[f];
      joint(`knuckle_${s}_${f}`, `palm_${s}`, [-H.fingerBaseX[f] * sx, H.fingerBaseY[f], H.fingerBaseZ ? H.fingerBaseZ[f] : 0], `finger_${s}_${f}_0`, 'knuckle');
      const ss = H.finger.segScale || [1, 1, 1];
      for (let j = 0; j + 1 < H.finger.segments; j++) joint(`finger_${s}_${f}_${j}`, `finger_${s}_${f}_${j}`, [0, len * ss[j], 0], `finger_${s}_${f}_${j + 1}`, 'finger');
    }
    joint(`hip_${s}`, 'pelvis', [P.hip[0] * sx, P.hip[1], P.hip[2]], `leg_thigh_${s}`, 'hip');
    joint(`knee_${s}`, `leg_thigh_${s}`, [0, L[0].length, 0], `leg_shin_${s}`, 'knee');
    joint(`ankle_${s}`, `leg_shin_${s}`, [0, L[1].length, 0], `foot_${s}`, 'ankle');
    for (let i = 0; i < 2; i++) cap(`${L[i].id}_${s}`, [0, 0.12, 0], [0, L[i].length - 0.12, 0], L[i].radius * 0.65);
    cap(`foot_${s}`, [0, -0.2, 0.05], [0, -0.26, 0.4], 0.08);
    // the palm of a planted hand and the foot lie against their own forearm / shin by design
    link(`palm_${s}`, `arm_mid_${s}`); link(`foot_${s}`, `leg_thigh_${s}`);
  }
  // grafted masses (rig.json "grafts", written by assemble.py from the real meshes): shields, soldiers, timbers, the ram.
  // Same 0.7 shrink as the limb proxies; the banner counts as its pole only (the cloth is cloth).
  const TORSO = /^(ribcage|pelvis|neck_|lumbar_|head)/;
  const grafts = (d.grafts || []).filter((g) => rig.seg[g.seg]).map((g) => ({ id: g.seg, name: g.id, torso: TORSO.test(g.seg), seg: rig.seg[g.seg], la: new THREE.Vector3(...g.a), lb: new THREE.Vector3(...g.b), r: g.kind === 'banner' ? 0.08 : g.r * 0.7, a: new THREE.Vector3(), b: new THREE.Vector3() }));
  for (const c of caps) c.torso = TORSO.test(c.id);
  return { joints, caps, adj, grafts };
}

// closest distance between segments p1-q1 and p2-q2
export function segSeg(p1, q1, p2, q2) {
  _d1.subVectors(q1, p1); _d2.subVectors(q2, p2); _r.subVectors(p1, p2);
  const a = _d1.dot(_d1), e = _d2.dot(_d2), f = _d2.dot(_r);
  let s, t;
  if (a <= 1e-9 && e <= 1e-9) return _r.length();
  if (a <= 1e-9) { s = 0; t = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = _d1.dot(_r);
    if (e <= 1e-9) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = _d1.dot(_d2), den = a * e - b * b;
      s = den > 1e-9 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); } else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  _p.copy(p1).addScaledVector(_d1, s); _q.copy(p2).addScaledVector(_d2, t);
  return _p.distanceTo(_q);
}

export class PoseChecks {
  constructor(boss) { this.boss = boss; Object.assign(this, build(boss)); }
  jointGaps() {
    let offset = 0, gap = 0, at = null;
    for (const j of this.joints) {
      _p.copy(j.la).applyQuaternion(j.a.quaternion).add(j.a.position);
      if (j.lb) _q.copy(j.lb).applyQuaternion(j.b.quaternion).add(j.b.position); else _q.copy(j.b.position);
      const dist = _p.distanceTo(_q), g = Math.max(0, dist - (j.ra + j.rb));
      if (dist > offset) { offset = dist; at = j.name; }
      if (g > gap) gap = g;
    }
    return { offset, gap, at };
  }
  /** deepest overlap of a grafted mass with a limb proxy or with a graft on another limb (segments sharing a joint and
   *  torso-on-torso pairs are skipped). Call after interpenetration(), which refreshes the limb capsules. */
  graftOverlap() {
    let depth = 0, pair = null;
    const G = this.grafts, n = G.length;
    for (const g of G) { g.a.copy(g.la).applyQuaternion(g.seg.quaternion).add(g.seg.position); g.b.copy(g.lb).applyQuaternion(g.seg.quaternion).add(g.seg.position); }
    for (let i = 0; i < n; i++) {
      const A = G[i];
      for (const B of this.caps) {
        if (A.id === B.id || (A.torso && B.torso) || this.adj.has(A.id + '|' + B.id)) continue;
        const pen = A.r + B.r - segSeg(A.a, A.b, B.a, B.b);
        if (pen > depth) { depth = pen; pair = A.name + '@' + A.id + ' x ' + B.id; }
      }
      for (let k = i + 1; k < n; k++) {
        const B = G[k];
        if (A.id === B.id || (A.torso && B.torso) || this.adj.has(A.id + '|' + B.id)) continue;
        const pen = A.r + B.r - segSeg(A.a, A.b, B.a, B.b);
        if (pen > depth) { depth = pen; pair = A.name + '@' + A.id + ' x ' + B.name + '@' + B.id; }
      }
    }
    return { depth, pair };
  }
  interpenetration() {
    for (const c of this.caps) { c.a.copy(c.la).applyQuaternion(c.seg.quaternion).add(c.seg.position); c.b.copy(c.lb).applyQuaternion(c.seg.quaternion).add(c.seg.position); }
    let depth = 0, pair = null;
    const n = this.caps.length;
    for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) {
      const A = this.caps[i], B = this.caps[k];
      if (this.adj.has(A.id + '|' + B.id)) continue;
      const pen = A.r + B.r - segSeg(A.a, A.b, B.a, B.b);
      if (pen > depth) { depth = pen; pair = A.id + ' x ' + B.id; }
    }
    return { depth, pair };
  }
}

// ---- frame-to-frame continuity: call step(dt) once per simulated frame -----------------------------------------------
//   pop    an elbow / knee moved while BOTH ends of its chain were still (< 3 cm in the frame): maxPop is the largest
//          such jump in metres (pass: <= 0.2), pops counts the frames over 0.2 m
//   excess largest (middle joint travel - 1.5 x travel of the chain's ends) on any frame: catches teleports that happen
//          while the limb is also moving (pass: <= 0.2)
//   flip   a limb / hand / foot / neck segment turned more than 60 deg about its own long axis in one frame while its
//          direction changed < 25 deg (roll flip). maxTwist is the largest such twist in degrees.
//   slide  largest drift (metres) of a hand / foot from where it was planted while boss.pose.planted says it is planted
//   tipSpeed fastest middle-fingertip speed in m/s
export class MotionChecks {
  constructor(boss) {
    this.boss = boss; this.prev = null; this.ids = [];
    for (const s of SIDES) this.ids.push(`arm_upper_${s}`, `arm_mid_${s}`, `arm_fore_${s}`, `palm_${s}`, `leg_thigh_${s}`, `leg_shin_${s}`);
    for (let i = 0; i < boss.d.neck.count; i++) this.ids.push(`neck_${i}`);
    this.q = this.ids.map(() => new THREE.Quaternion()); this.y = this.ids.map(() => new THREE.Vector3());
    this.tip = { l: new THREE.Vector3(), r: new THREE.Vector3() }; this.anchor = {};
    this.fingerIds = { l: [], r: [] }; this.fq = {};
    for (const s of SIDES) for (const id in boss.rig.seg) if (id.startsWith(`finger_${s}_`)) this.fingerIds[s].push(id);
    this.reset();
  }
  reset() { this.prev = null; this.pops = 0; this.flips = 0; this.maxPop = 0; this.popAt = null; this.excess = 0; this.excessAt = null; this.slide = 0; this.slideAt = null; this.maxTwist = 0; this.twistAt = null; this.tipSpeed = 0; this.tipAt = null; this.frame = 0; this.anchor = {}; this.maxFinger = 0; this.fingerAt = null; }
  step(dt = 1 / 60) {
    const b = this.boss, pose = b.pose; this.frame++;
    const cur = [];
    for (const s of SIDES) { cur.push([`arm_${s}`, pose.arm[s][0], pose.arm[s][3], [pose.arm[s][1], pose.arm[s][2]]]); cur.push([`leg_${s}`, pose.leg[s][0], pose.leg[s][2], [pose.leg[s][1]]]); }
    const snap = cur.map(([n, r, e, mids]) => ({ n, r: r.clone(), e: e.clone(), mids: mids.map((m) => m.clone()) }));
    const tips = {};
    for (const s of SIDES) { const id = `finger_${s}_2_${b.d.arm.hand.finger.segments - 1}`; tips[s] = b.rig.distal(id, new THREE.Vector3()); }
    if (this.prev) {
      snap.forEach((c, i) => {
        const p = this.prev.snap[i];
        const dr = c.r.distanceTo(p.r), de = c.e.distanceTo(p.e);
        c.mids.forEach((m, k) => {
          const dd = m.distanceTo(p.mids[k]);
          if (dr < 0.03 && de < 0.03) { if (dd > this.maxPop) { this.maxPop = dd; this.popAt = `${c.n} f${this.frame}`; } if (dd > 0.2) this.pops++; }
          const ex = dd - 1.5 * (dr + de); if (ex > this.excess) { this.excess = ex; this.excessAt = `${c.n} f${this.frame}`; }
        });
      });
      this.ids.forEach((id, i) => {
        const o = b.rig.seg[id];
        _p.set(0, 1, 0).applyQuaternion(o.quaternion);
        const dirAng = Math.acos(Math.min(1, Math.max(-1, _p.dot(this.y[i]))));
        // twist of the frame-to-frame rotation about the segment's own axis (swing-twist split)
        _qd.copy(this.q[i]).invert().premultiply(o.quaternion); // world delta: q_now * q_prev^-1
        const proj = _qd.x * _p.x + _qd.y * _p.y + _qd.z * _p.z;
        const tw = 2 * Math.atan2(Math.abs(proj), Math.abs(_qd.w)) * 57.2958;
        if (dirAng < 0.44) { if (tw > this.maxTwist) { this.maxTwist = tw; this.twistAt = `${id} f${this.frame}`; } if (tw > 60) this.flips++; }
      });
      // fix round: every finger phalanx, relative to its palm. More than 60 deg in one 60 Hz frame is a flip (the
      // old floor clamp reached 175 deg at every lift-off); the largest value is reported as maxFinger.
      for (const s of SIDES) {
        _qd.copy(b.rig.seg[`palm_${s}`].quaternion).invert();
        for (const id of this.fingerIds[s]) {
          const lq = (this.fq[id] ||= new THREE.Quaternion()), cq = _qf.copy(_qd).multiply(b.rig.seg[id].quaternion);
          const a = lq.angleTo(cq) * 57.2958; lq.copy(cq);
          if (this.frame > 2) { if (a > this.maxFinger) { this.maxFinger = a; this.fingerAt = `${id} f${this.frame}`; } if (a > 60) this.flips++; }
        }
      }
      for (const s of SIDES) { const v = tips[s].distanceTo(this.prev.tips[s]) / dt; if (v > this.tipSpeed) { this.tipSpeed = v; this.tipAt = `${s} f${this.frame}`; } }
    }
    for (const n of ['hand_l', 'hand_r', 'foot_l', 'foot_r']) {
      const planted = pose.planted ? pose.planted[n] : pose.contact[n] > 0.995;
      if (!planted) { this.anchor[n] = null; continue; }
      const p = pose.limb[n];
      if (!this.anchor[n]) this.anchor[n] = p.clone();
      else { const dd = Math.hypot(p.x - this.anchor[n].x, p.z - this.anchor[n].z); if (dd > this.slide) { this.slide = dd; this.slideAt = `${n} f${this.frame}`; } }
    }
    this.ids.forEach((id, i) => { const o = b.rig.seg[id]; this.q[i].copy(o.quaternion); this.y[i].set(0, 1, 0).applyQuaternion(o.quaternion); });
    this.prev = { snap, tips };
  }
}
const _qd = new THREE.Quaternion(); const _qf = new THREE.Quaternion();

// ---- mesh-level floor test: sampled vertices of the real part meshes (boss/assemble/hulls.json, written by assemble.py)
// in each segment's frame. Returns the lowest sampled mesh point (metres, negative = under the floor) and its segment.
export function meshMinY(boss, hulls) {
  let min = 1e9, at = null;
  for (const id in hulls) {
    const o = boss.rig.seg[id]; if (!o) continue;
    const pts = hulls[id];
    o.updateWorldMatrix(true, false);
    const e = o.matrixWorld.elements;
    for (let i = 0; i < pts.length; i += 3) { const y = e[1] * pts[i] + e[5] * pts[i + 1] + e[9] * pts[i + 2] + e[13]; if (y < min) { min = y; at = id; } }
  }
  return { min, at };
}
