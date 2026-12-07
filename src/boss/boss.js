// THE SIEGE ITSELF (asset id still "gate_mother"): a rigid segmented puppet driven procedurally.
//   root (ground position + yaw)  <- locomotion intent, move root motion, yaw tracking rules
//   limb targets                  <- gait (procedural steps) or the move player (keyframed IK targets)
//   ribcage / pelvis              <- body solve from the limbs (springs: height, roll, yaw lead, weight shift,
//                                    breathing) + move body channels
//   arms / legs                   <- planar IK with joint limits (ik.js); hands and feet conform to the floor
//   lumbar, neck, head, veil, skin curtains, arrows <- secondary motion (secondary.js)
// Every segment is a rigid Object3D: position + rotation only, never scale, so no pose can stretch or collapse it.
// three.js only; no dependency on the game's controller or combat code.
import * as THREE from 'three';
import { Rig } from './rig.js';
import { solveChain, solveTwoLink } from './ik.js';
import { Gait, TIERS, LIMBS } from './gait.js';
import { DirChain, VerletCloth, PropJiggle, BridgeSheet, WireBundle } from './secondary.js';
import { MovePlayer, compileMoves, validateMoves, CHANNEL_DEFAULTS } from './moves.js';
import { HitShapes, distPointSeg } from './hitshapes.js';
import { segSeg } from './checks.js';
import { clamp, lerp, saturate, smoothstep, wrapPi, damp, DEG, Spring, Spring3, rotY, yawQuat, quatFromYZ, quatFromYX, quatFromZY, liftDir, rng } from './mathx.js';

const PELVIS_PROBES = [[0.78, -0.1, -0.62], [-0.78, -0.1, -0.62], [0.9, 0.2, -0.4], [-0.9, 0.2, -0.4], [0.6, -0.58, 0], [-0.6, -0.58, 0], [0, -0.58, 0.4], [0, -0.58, -0.4]].map((p) => new THREE.Vector3(...p)), _pp = new THREE.Vector3();
const SIDES = ['l', 'r'];
const PIVOT_Z = -1.9; // root-frame z of the point a hold-mode pivot turns about
const isHandName = (n) => n.charCodeAt(0) === 104; // 'h'
const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _eu = new THREE.Euler();
const _av1 = new THREE.Vector3(), _av2 = new THREE.Vector3(), _av3 = new THREE.Vector3();
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export const BANDS = { under: 2.0, close: 3.5, mid: 7.5 };

export class Boss {
  /** rigData: public/boss/rig.json, movesData: src/boss/moves.json. opts: { clothMaterial, seed } */
  constructor(rigData, movesData, opts = {}) {
    this.rig = new Rig(rigData);
    this.group = this.rig.group;
    const d = rigData;
    this.d = d;
    this.listeners = {};
    this.eventLog = [];
    this.moves = compileMoves(movesData, rigData);
    this.movesData = movesData;
    this.player = new MovePlayer(this.moves, (type, data) => this._onMoveEvent(type, data));
    this.gait = new Gait(d);
    this.root = { pos: V(), yaw: 0 };
    this.vel = V(); this.yawRate = 0;
    this.target = new THREE.Vector3(0, 0, 8);
    this.targetDist = 8; this.targetBearing = 0;
    this.tierName = 'crawl';
    this.behaviour = 'hold'; // hold | follow | approach | orbit | retreat | turn
    this.standoff = 5.5; this.orbitDir = 1;
    this.speedScale = 1;
    this.time = 0; this.frame = 0;
    this.gateOpen = 0; this.furnace = 0.35;
    this.dead = false;
    this.phase = 1; // fight phase (2 after the roar): phase-gated move events and hits read it
    this.bounds = null; // { minX, maxX, minZ, maxZ } leash for the root
    this.rand = rng(opts.seed || 7);
    this.wristSpeedCap = 24; // m/s; keeps fingertip speed near 35 m/s in the fastest strikes

    // pose buffers
    this.pose = {
      rib: { pos: V(), quat: new THREE.Quaternion() }, pelvis: { pos: V(), quat: new THREE.Quaternion() },
      shoulder: { l: V(), r: V() }, hip: { l: V(), r: V() }, shoulderAxis: { l: V(), r: V() }, hipAxis: { l: V(), r: V() },
      arm: { l: [V(), V(), V(), V()], r: [V(), V(), V(), V()] }, leg: { l: [V(), V(), V()], r: [V(), V(), V()] },
      palm: { l: new THREE.Quaternion(), r: new THREE.Quaternion() },
      fingerBase: { l: Array.from({ length: 5 }, () => V()), r: Array.from({ length: 5 }, () => V()) },
      lumbar: [V(), V(), V()], neck: null, ribRear: V(), pelvisFront: V(), neckBase: V(), gate: V(), gateDir: V(0, 0, 1),
      limb: { hand_l: V(), hand_r: V(), foot_l: V(), foot_r: V() }, contact: { hand_l: 1, hand_r: 1, foot_l: 1, foot_r: 1 }, lift: { hand_l: 0, hand_r: 0, foot_l: 0, foot_r: 0 },
    };
    this.ikState = { arm_l: { roll: 0 }, arm_r: { roll: 0 }, leg_l: { roll: 0 }, leg_r: { roll: 0 } };
    this.armLens = d.arm.segments.map((s) => s.length);
    this.legLens = d.leg.segments.map((s) => s.length);
    const ribR = [d.ribcage.size[0] / 2 + 0.08, d.ribcage.size[1] / 2 + 0.05, d.ribcage.size[2] / 2 + 0.05];
    this.ribRadii = ribR;
    this.ribMinY = d.ribcage.size[1] / 2 + 0.1; // the cage never goes through the floor
    { const g = d.ribcage.gate, hx = d.ribcage.size[0] / 2, hy = d.ribcage.size[1] / 2, hz = d.ribcage.size[2] / 2, gl = g.length / 2 + (g.spike || 0) + 0.04;
      const gy = g.hinge[1] - gl * g.axis[1], gz = g.hinge[2] - gl * g.axis[2] + 0.1;
      const oy = gy + g.normal[1] * g.leafWidth, oz = gz + g.normal[2] * g.leafWidth; // leaf tips when the gate is swung open
      // probes under the cage; the last four move with the leaves (rest: hanging closed, open: swung out and down)
      const bw = g.bowDrop || 0; // the bowed leaves hang lower at the midline (fix round)
      this.ribProbes = [V(g.hinge[0], gy, gz), V(-g.hinge[0], gy, gz), V(0, gy + g.normal[1] * bw, gz + g.normal[2] * bw), V(g.hinge[0] * 0.5, gy + g.normal[1] * bw * 0.8, gz + g.normal[2] * bw * 0.8), V(-g.hinge[0] * 0.5, gy + g.normal[1] * bw * 0.8, gz + g.normal[2] * bw * 0.8), V(0, -hy, 0), V(0, -hy * 0.8, -hz * 0.75), V(0, -hy * 0.8, hz * 0.7), V(hx, -0.1, 0), V(-hx, -0.1, 0), V(hx * 0.8, -hy * 0.6, hz * 0.5), V(-hx * 0.8, -hy * 0.6, hz * 0.5), V(hx * 0.8, -hy * 0.6, -hz * 0.5), V(-hx * 0.8, -hy * 0.6, -hz * 0.5),
        V(hx * 0.91, -hy * 1.16, hz * 0.44), V(-hx * 0.91, -hy * 1.16, hz * 0.44),   // feet of the timber gate frame (lowest mesh points of the rebuilt cage)
        V(g.hinge[0], gy, gz), V(-g.hinge[0], gy, gz), V(g.hinge[0], gy, gz), V(-g.hinge[0], gy, gz)];
      this.ribProbesOpen = [V(g.hinge[0], oy, oz), V(-g.hinge[0], oy, oz), V(g.hinge[0] + g.leafWidth, gy, gz), V(-g.hinge[0] - g.leafWidth, gy, gz)];
      this.ribProbesShut = [V(g.hinge[0], gy, gz), V(-g.hinge[0], gy, gz), V(0.25, gy + g.normal[1] * bw, gz + g.normal[2] * bw), V(-0.25, gy + g.normal[1] * bw, gz + g.normal[2] * bw)]; }
    // bulk: extra radius per segment against the neck and head only (the ram lashed to the right forearm rides 0.32 m off its axis)
    const avoidFor = (skipFirst, crest, key, radii, bulk = null) => (joints, n) => {
      // depth of limb sample points inside the (slightly inflated) ribcage ellipsoid
      let c = 0;
      _qi.copy(this.pose.rib.quat).invert();
      for (let i = 0; i < n; i++) {
        for (let k = 0; k <= 4; k++) {
          const f = k / 4;
          if (i === 0 && f < skipFirst) continue;
          _e.lerpVectors(joints[i], joints[i + 1], f).sub(this.pose.rib.pos).applyQuaternion(_qi);
          const e = Math.sqrt((_e.x / ribR[0]) ** 2 + (_e.y / ribR[1]) ** 2 + (_e.z / ribR[2]) ** 2);
          if (e < 1) c += (1 - e) * 0.8;
          // the spine crest with its arrows and spear stumps: arms may not lie across the top of the cage
          else if (crest && _e.y > 0 && _e.y < ribR[1] + 0.9 && Math.abs(_e.x) < 0.42 && Math.abs(_e.z) < ribR[2]) c += (0.42 - Math.abs(_e.x)) * 0.8;
        }
      }
      // other body parts as capsules (neck, head, the other limbs, the haunch): same proxies the overlap check uses
      const caps = this._avoidCaps && this._avoidCaps[key];
      if (caps) for (let i = 0; i < n; i++) {
        const L = _av3.subVectors(joints[i + 1], joints[i]).length(), sh = Math.min(0.12, L * 0.2) / (L || 1);
        _av1.lerpVectors(joints[i], joints[i + 1], sh); _av2.lerpVectors(joints[i], joints[i + 1], 1 - sh);
        const ri = radii[i];
        for (const cp of caps) {
          if (cp.skip && cp.skip[i]) continue;
          const pen = ri + (bulk && cp.body ? bulk[i] : 0) + cp.r + 0.035 - segSeg(_av1, _av2, cp.a, cp.b);
          if (pen > 0) c += pen;
        }
      }
      return c;
    };
    // grafts that ride well off a limb's axis (rig.json "grafts"): how far the mass reaches beyond the bare limb proxy
    const graftBulk = (key) => { const sd = key.slice(-1); let any = false; const out = d.arm.segments.map((g) => { let m = 0; for (const gr of d.grafts || []) if (gr.seg === `${g.id}_${sd}` && gr.kind === 'ram') m = Math.max(m, Math.hypot(gr.a[0], gr.a[2]) + gr.r * 0.7 - g.radius * 0.7); if (m > 0) any = true; return m; }); return any ? out : null; };
    this.armLim = {}; this.legLim = {};
    for (const s of SIDES) {
      const sx = s === 'l' ? 1 : -1;
      this.armLim[s] = { angles: this.rig.limits.arm, stretch: d.arm.stretch, coneAxis: this.pose.shoulderAxis[s], coneAngle: this.rig.limits.shoulderCone, jointMinY: d.arm.jointMinY, endMinY: d.arm.wristHeight, avoid: avoidFor(0.5, true, `arm_${s}`, d.arm.segments.map((g) => g.radius * 0.7), graftBulk(`arm_${s}`)), pole2: V() };
      this.legLim[s] = { angles: this.rig.limits.leg, stretch: d.leg.stretch, coneAxis: this.pose.hipAxis[s], coneAngle: this.rig.limits.hipCone, jointMinY: d.leg.jointMinY, endMinY: d.leg.ankleHeight, avoid: avoidFor(2, false, `leg_${s}`, d.leg.segments.map((g) => g.radius * 0.65)), pole2: V() };
      this.armLim[s]._pole2 = V(d.arm.pole2[0] * sx, d.arm.pole2[1], d.arm.pole2[2]);
      this.legLim[s]._pole2 = V(d.leg.pole2[0] * sx, d.leg.pole2[1], d.leg.pole2[2]);
      this.armLim[s]._axis = V(d.arm.shoulderAxis[0] * sx, d.arm.shoulderAxis[1], d.arm.shoulderAxis[2]).normalize();
      this.legLim[s]._axis = V(d.leg.hipAxis[0] * sx, d.leg.hipAxis[1], d.leg.hipAxis[2]).normalize();
    }

    // capsule proxies each limb is kept out of (end points are live vectors refreshed in update())
    {
      const cap = (r, skip) => ({ a: V(), b: V(), r, skip });
      const A = d.arm.segments, Lg = d.leg.segments;
      this._caps = {
        neck: Array.from({ length: d.neck.count }, (_, i) => ({ ...cap(0.09, i === 0 ? [true, false, false] : null), body: true })), head: { ...cap(0.17), body: true },
        pelvis: cap(0.36, [true, false]),
        arm: { l: A.map((g) => cap(g.radius * 0.7)), r: A.map((g) => cap(g.radius * 0.7)) }, palm: { l: cap(0.11), r: cap(0.11) },
        leg: { l: Lg.map((g) => cap(g.radius * 0.65)), r: Lg.map((g) => cap(g.radius * 0.65)) },
      };
      const C = this._caps, o = { l: 'r', r: 'l' };
      this._avoidCaps = {};
      for (const s of SIDES) {
        this._avoidCaps[`arm_${s}`] = [...C.neck, C.head, ...C.arm[o[s]], C.palm[o[s]], ...C.leg.l, ...C.leg.r];
        this._avoidCaps[`leg_${s}`] = [C.pelvis, ...C.leg[o[s]]];
      }
    }
    // fix round: clearance probes measured on the real meshes (rig.json, written by assemble.py) when they are there
    const toV = (arr) => { const o = []; for (let i = 0; i + 2 < arr.length; i += 3) o.push(V(arr[i], arr[i + 1], arr[i + 2])); return o; };
    this._pelvisProbes = d.pelvis.probes && d.pelvis.probes.length ? toV(d.pelvis.probes) : PELVIS_PROBES;
    const gp = d.ribcage.gate.probes; this._gateProbes = gp ? { l: toV(gp.l || []), r: toV(gp.r || []) } : null;
    this._plant = {}; for (const n of LIMBS) this._plant[n] = { on: false, pos: V(), off: V(), prev: V(), has: false };
    this.pose.planted = { hand_l: true, hand_r: true, foot_l: true, foot_r: true };
    this.deflect = { active: false, halfAngleDeg: 70, until: 0 };
    this._mark = V();

    // springs
    this.bodySpring = new Spring3(1.7, 0.62);
    this.rollSpring = new Spring(0, 1.9, 0.6); this.pitchSpring = new Spring(0, 1.8, 0.65); this.yawSpring = new Spring(0, 1.6, 0.7);
    this.pelvisSpring = new Spring3(2.1, 0.6); this.pelvisYaw = new Spring(0, 1.25, 0.75); this.pelvisRoll = new Spring(0, 2, 0.6);
    this.headRoll = new Spring(0, 1.4, 0.35);
    this.breath = 0;

    // neck chain (4 neck segments + head)
    const nk = d.neck;
    this.neck = new DirChain([...Array(nk.count).fill(nk.length), d.head.length], [3.4, 3.0, 2.6, 2.3, 2.0], 0.5);
    this.neckTargets = Array.from({ length: nk.count + 1 }, () => V(0, 0, 1));
    this.pose.neck = this.neck.joints;
    this._prevNeckBase = V(); this._prevNeckVel = V(); this._neckAccel = V();

    // cloth
    const clothMat = opts.clothMaterial || new THREE.MeshStandardMaterial({ color: 0x6a5a4c, roughness: 1, side: THREE.DoubleSide });
    this.clothMaterial = clothMat;
    this.cloths = [];
    let seed = 11;
    for (const c of d.curtains) {
      for (const s of c.mirror ? SIDES : ['']) {
        const sx = s === 'r' ? -1 : 1;
        const natural = c.parent === 'ribcage' || c.parent === 'pelvis';
        const segId = natural ? c.parent : `${c.parent}_${s}`;
        const cloth = new VerletCloth(c.cols, c.rows, c.drop, { seed: seed++, material: clothMat, name: `${c.id}${s ? '_' + s : ''}`, ragged: c.ragged, edgeTaper: true });
        const kx = natural ? sx : 1;
        cloth.la = V(c.a[0] * kx, c.a[1], c.a[2]); cloth.lb = V(c.b[0] * kx, c.b[1], c.b[2]);
        cloth.lm = c.m ? V(c.m[0] * kx, c.m[1], c.m[2]) : null; // optional middle control point: the pin row is a curve
        cloth.cfg = c;
        cloth.segId = segId;
        if (c.collide === 'ribcage') cloth.colliders.push({ centre: this.pose.rib.pos, quat: this.pose.rib.quat, radii: [ribR[0] - 0.04, ribR[1], ribR[2]] });
        this.cloths.push(cloth);
        this.group.add(cloth.mesh);
      }
    }
    // chain-mail veil: independent strips hung from the sides and back of the crown (the face stays open)
    const vd = d.head.veil;
    const veilMat = opts.veilMaterial || new THREE.MeshStandardMaterial({ color: 0x6f6a66, roughness: 0.55, metalness: 0.6, side: THREE.DoubleSide });
    this.veilCentre = V();
    this.veilStrips = [];
    const nStrips = vd.strips || 7, vr = rng(99);
    for (let k = 0; k < nStrips; k++) {
      const a0 = vd.openDeg / 2 + ((360 - vd.openDeg) * k) / nStrips, a1 = vd.openDeg / 2 + ((360 - vd.openDeg) * (k + 1.04)) / nStrips;
      const drop = vd.drop * (0.62 + 0.38 * vr()) * (k === 0 || k === nStrips - 1 ? 0.8 : 1);
      const st = new VerletCloth(vd.cols || 3, vd.rows || 6, drop, { seed: 99 + k, ragged: 0.12, holes: 0, material: veilMat, name: `veil_${k}`, damping: 0.975 });
      st.a0 = a0 * DEG; st.a1 = a1 * DEG; st.u0 = k / nStrips; st.u1 = (k + 1.04) / nStrips;
      st.colliders.push({ centre: this.veilCentre, quat: null, radii: Array(3).fill(vd.collideRadius || d.head.radius * 0.95) });
      this.veilStrips.push(st); this.group.add(st.mesh);
    }
    this.veil = { strips: this.veilStrips, maxStretch: () => { let m = 0; for (const st of this.veilStrips) m = Math.max(m, st.maxStretch()); return m; } };
    // slack hide bridging the ribcage to the haunch (anchored at both ends, so it survives any spine twist)
    this.bridges = [];
    for (const b of d.bridges || []) {
      for (const sd of b.mirror ? SIDES : ['']) {
        const sx = sd === 'r' ? -1 : 1;
        // loose cables instead of a stretched hide tube (user request); BridgeSheet stays for reference
        const br = new WireBundle(b.mirror ? 4 : 7, { name: `${b.id}${sd ? '_' + sd : ''}`, seed: seed++ });
        const P = (a) => V(a[0] * sx * 1.1, a[1] * 1.1, a[2]); // 10% out from the segment axis: the pinned ends sit on the hide, not inside it
        br.A = [P(b.a0), P(b.am || b.a0.map((x, i) => (x + b.a1[i]) / 2)), P(b.a1)]; br.B = [P(b.b0), P(b.bm || b.b0.map((x, i) => (x + b.b1[i]) / 2)), P(b.b1)];
        br.from = b.from; br.to = b.to; br.cfg = b;
        this.bridges.push(br); this.group.add(br.mesh);
      }
    }
    this.props = new PropJiggle(this.rig.props);
    this.shapes = new HitShapes(this);
    this.fairness = validateMoves(this.moves);
    this.ai = { enabled: false, cooldowns: {}, last: null, repeat: 0, idleUntil: 0, phase: 1, log: [] };
    this.stats = { clamps: 0 };
    this.reset(new THREE.Vector3(0, 0, 0), 0);
  }

  // ---- events ----------------------------------------------------------------------------------------------
  on(type, fn) { (this.listeners[type] ||= []).push(fn); return () => { this.listeners[type] = this.listeners[type].filter((f) => f !== fn); }; }
  emit(type, data = {}) {
    data.type = type; data.time = this.time;
    if (!this.muted) {
      this.eventLog.push(data); if (this.eventLog.length > 400) this.eventLog.shift();
      for (const fn of this.listeners[type] || []) fn(data);
      for (const fn of this.listeners['*'] || []) fn(data);
    }
  }
  _onMoveEvent(type, data) {
    // fast pass: 'cinders' = burning patches a jump leaves where it lands, in phase 2 only; published as an ordinary hazard
    if (type === 'cinders') { if (this.phase < 2) return; type = 'hazard'; }
    if (type === 'active_start') this.shapes.begin(data.move, data.hit);
    else if (type === 'active_end') this.shapes.end(data.move, data.hit);
    else if (type === 'hazard') data = { ...data, points: this._hazardPoints(data) };
    else if (type === 'mark' && data.at === 'landing') {
      // fast pass: where a committed leap comes down = the root travel still to come, from where it is now
      const rem = this.player.rootRemaining(), y = this.root.yaw;
      rem[1] += data.ahead || 0; // the marker sits under the chest and palms, which land ahead of the root
      this._mark.set(this.root.pos.x + rem[0] * Math.cos(y) + rem[1] * Math.sin(y), 0, this.root.pos.z - rem[0] * Math.sin(y) + rem[1] * Math.cos(y));
      if (this.bounds) { this._mark.x = clamp(this._mark.x, this.bounds.minX, this.bounds.maxX); this._mark.z = clamp(this._mark.z, this.bounds.minZ, this.bounds.maxZ); }
      data = { ...data, pos: this._mark.clone(), radius: data.radius ?? 3 };
    } else if (type === 'mark') {
      // the spot a lobbed chunk will land on: the target's position now, kept inside the throw's range band
      const dx = this.target.x - this.root.pos.x, dz = this.target.z - this.root.pos.z, dist = Math.hypot(dx, dz) || 1;
      const r = clamp(dist, data.min ?? 4, data.max ?? 16);
      this._mark.set(this.root.pos.x + (dx / dist) * r, 0, this.root.pos.z + (dz / dist) * r);
      data = { ...data, pos: this._mark.clone(), radius: data.radius ?? 2.2 };
    } else if (type === 'projectile') {
      const from = this.shapes.point(data.at || 'hand_r', V());
      data = { ...data, from, to: this._mark.clone(), target: this._mark.clone(), flightMs: data.flightMs ?? 1200, radius: data.radius ?? 2.2 };
      // the landing is also published as a delayed hazard so anything that already handles hazards handles this
      this.emit('hazard', { move: data.move, name: data.name || 'burning_chunk', points: [{ x: this._mark.x, z: this._mark.z, delay: data.flightMs, r: data.radius }], damage: data.damage ?? 34, stam: data.stam ?? 40 });
    } else if (type === 'deflect') {
      this.deflect.active = !!data.on; this.deflect.halfAngleDeg = data.halfAngleDeg ?? 70;
    } else if (type === 'move_end') this.deflect.active = false;
    else if (type === 'vfx' || type === 'shake' || type === 'sfx') { if (data.at) { data = { ...data, pos: this.shapes.point(data.at, V()) }; } }
    this.emit(type, data);
  }
  _hazardPoints(e) {
    // positions for delayed hazards (burning arrows shaken loose): a ring around the body or around the target
    const pts = [], n = e.count || 8, c = e.around === 'target' ? this.target : this.root.pos;
    const off = this.rand() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const a = off + (i / n) * Math.PI * 2 + (this.rand() - 0.5) * 0.5, r = (e.radius || 5) * (0.75 + this.rand() * 0.5);
      pts.push({ x: c.x + Math.sin(a) * r, z: c.z + Math.cos(a) * r, delay: (e.delayMs || 900) + i * (e.staggerMs || 90), r: e.hitRadius || 1.1 });
    }
    return pts;
  }

  // ---- public API -------------------------------------------------------------------------------------------
  setTarget(p) { this.target.set(p.x, 0, p.z); }
  setTier(name) { if (TIERS[name]) this.tierName = name; }
  setBehaviour(mode, opts = {}) { this.behaviour = mode; if (opts.standoff != null) this.standoff = opts.standoff; if (opts.dir != null) this.orbitDir = opts.dir; }
  playMove(name, opts) { if (this.dead && name !== 'death') return null; const m = this.player.play(name, this, opts); if (name === 'death') this.dead = true; return m; }
  stopMove() { this.player.stop(this); this.shapes.clear(); }
  get state() {
    const p = this.player;
    if (p.cur) return { kind: 'move', move: p.cur.name, phase: p.phase, t: p.t, total: p.cur.total, category: p.cur.def.category };
    const sp = Math.hypot(this.vel.x, this.vel.z);
    return { kind: sp > 0.1 || Math.abs(this.yawRate) > 0.15 ? 'locomote' : 'idle', move: null, phase: null, t: 0, total: 0, tier: this.tierName };
  }
  /** true when every limb is down and near its home spot: the moment to start a strike from */
  get settled() { const tier = TIERS[this.tierName]; for (const n of LIMBS) { const g = this.gait.limbs[n]; if (g.stepping || g.err / (g.isHand ? tier.handR : tier.footR) > 0.8) return false; } return true; }
  get band() {
    const dth = Math.abs(wrapPi(this.targetBearing - this.root.yaw));
    if (dth > 120 * DEG && this.targetDist < 4) return 'rear';
    return this.targetDist < BANDS.under ? 'under' : this.targetDist < BANDS.close ? 'close' : this.targetDist < BANDS.mid ? 'mid' : 'far';
  }
  limbWorld(name) { return this.pose.limb[name]; }

  reset(pos, yaw = 0) {
    this.root.pos.set(pos.x, 0, pos.z); this.root.yaw = yaw;
    this.vel.set(0, 0, 0); this.yawRate = 0; this.dead = false;
    if (this.player.cur) { this.muted = true; this.player.stop(this); this.muted = false; }
    this.player.released.length = 0; this.player.queue.length = 0;
    for (const k in CHANNEL_DEFAULTS) this.player.ch[k] = CHANNEL_DEFAULTS[k].slice();
    this.gait.reset(this.root.pos, yaw);
    this.bodySpring.reset(_a.set(0, 0, 0)); this.rollSpring.reset(0); this.pitchSpring.reset(0); this.yawSpring.reset(0);
    this.pelvisYaw.reset(yaw); this.pelvisRoll.reset(0); this.headRoll.reset(0);
    this._pelvisInit = false; this._neckInit = false; this._clothInit = false;
    for (const k in this.ikState) { const st = this.ikState[k]; st.init = false; st.roll = 0; st.th2 = null; }
    this._limbPrev = null; this._hand = null; for (const n of LIMBS) { this._plant[n].has = false; this._plant[n].on = false; } this.deflect.active = false;
    this.shapes.reset(); this.props.reset();
    this.ai.cooldowns = {}; this.ai.last = null; this.ai.repeat = 0; this.ai.idleUntil = 0;
    this.gateOpen = 0;
    const m = this.muted; this.muted = true;
    this.update(1 / 60); this.update(1 / 60);
    this.muted = m;
  }

  // ---- per-frame ---------------------------------------------------------------------------------------------
  update(dt) {
    dt = clamp(dt, 1e-4, 1 / 20);
    this.time += dt; this.frame++;
    const P = this.player, d = this.d, root = this.root, pose = this.pose;
    const dxT = this.target.x - root.pos.x, dzT = this.target.z - root.pos.z;
    this.targetDist = Math.hypot(dxT, dzT);
    this.targetBearing = Math.atan2(dxT, dzT);
    if (this.ai.enabled) this._aiThink(dt);
    P.update(dt, this);
    const ch = P.ch;
    const cur = P.cur;
    const loco = cur ? cur.def.locomotion : null;
    // (a hold-mode pivot of more than 35 degrees borrows the quick 'pivot' gait until it is within 12 degrees)
    { const ye = Math.abs(wrapPi(this.targetBearing - root.yaw)); this._pivotGait = !cur && !this.dead && this.behaviour === 'hold' && this._turning && ye > (this._pivotGait ? 8 : 35) * DEG; }
    const tier = this._pivotGait ? TIERS.pivot : TIERS[(cur && cur.def.tier) || (loco && loco.tier) || this.tierName];

    // ---- intent: desired velocity (world) and yaw rate --------------------------------------------------------
    const yawErr = wrapPi(this.targetBearing - root.yaw);
    let wantVX = 0, wantVZ = 0, wantYaw = 0, useSurge = false;
    if (cur && !loco) {
      // an attack may only swivel as far as its planted limbs allow: the further a supporting hand / foot is from
      // where it should be under the body, the less the root may keep turning (the gait cannot step during a strike)
      let strain = 0;
      for (const n of LIMBS) {
        const gl2 = this.gait.limbs[n]; this.gait.ideal(gl2, root.pos, root.yaw, _e);
        // (a keyframed limb counts while it is standing on the floor: a held foot must not be left behind either)
        const lp = P.limb[n].active ? pose.limb[n] : gl2.planted;
        if (P.limb[n].active && (lp.y > 0.05 || gl2.isHand)) continue;
        strain = Math.max(strain, Math.hypot(lp.x - _e.x, lp.z - _e.z) / (gl2.isHand ? 1.0 : 0.5));
      }
      const maxRate = (P.trackRate || 0) * DEG * (1 - smoothstep(0.9, 1.5, strain));
      wantYaw = clamp(yawErr * 6, -maxRate, maxRate);
      // ...and only toward the target when that does not make the strain worse (it may always turn back)
      if (strain > 1.5) wantYaw = 0;
    } else if (!this.dead) {
      const mode = loco ? loco.mode : this.behaviour;
      const speed = tier.speed * this.speedScale * (loco && loco.speed != null ? loco.speed : 1);
      // turning is paid for in steps: the yaw rate drops as the hands fall behind their home spots, so the creature
      // walks its hands round instead of twisting its arms through its own chest
      let strain = 0;
      for (const hn of ['hand_l', 'hand_r', 'foot_l', 'foot_r']) { const gl2 = this.gait.limbs[hn]; strain = Math.max(strain, gl2.err / (gl2.isHand ? tier.handR : tier.footR)); }
      const turnMax = (this.tierName === 'creep' && !loco ? 75 : tier === TIERS.scuttle ? 165 : 120) * DEG * (1 - 0.92 * smoothstep(0.95, 1.7, strain));
      // a pivot (target well off the nose) may turn faster than a walking correction: 100 deg/s, still paid for in steps
      const pivotMax = (this.tierName === 'creep' && !loco ? 80 : 135) * DEG * (0.6 + 0.4 * smoothstep(3.4, 5.5, this.targetDist));
      this._pivotWant = 0;
      const fwdX = Math.sin(root.yaw), fwdZ = Math.cos(root.yaw), lx = Math.cos(root.yaw), lz = -Math.sin(root.yaw);
      const facing = Math.cos(clamp(yawErr, -Math.PI / 2, Math.PI / 2));
      let pivotWant = 0;
      const face = () => { wantYaw = clamp(yawErr * 5, -turnMax, turnMax); if (Math.abs(yawErr) > 10 * DEG) pivotWant = clamp(yawErr * 5, -pivotMax, pivotMax); };
      const standoff = loco && loco.standoff != null ? loco.standoff : this.standoff;
      if (mode === 'hold') {
        if (this._settling && this.ai.enabled) this._turning = false; // getting its limbs under it before a strike: no chasing
        else if (Math.abs(yawErr) > (this._turning ? 4 : 22) * DEG) { this._turning = true; face(); if (this._pivotGait) { const k = 1 - 0.8 * smoothstep(1.5, 2.6, strain); wantYaw = clamp(yawErr * 5, -pivotMax * k, pivotMax * k); } this._pivotWant = pivotWant; } else this._turning = false;
      } else if (mode === 'turn') face();
      else if (mode === 'follow' || mode === 'approach') {
        face();
        const far = this.targetDist - standoff;
        let f = 0;
        if (far > (this._advancing ? 0.15 : 1.2)) { f = saturate(far / 1.2) * Math.max(0, facing * facing * (Math.abs(yawErr) < 65 * DEG ? 1 : 0)); this._advancing = true; }
        else { this._advancing = false; if (mode === 'follow' && far < -1.6) f = -0.55 * saturate((-far - 1.2) / 1.0); }
        wantVX = fwdX * speed * f; wantVZ = fwdZ * speed * f; useSurge = true;
      } else if (mode === 'retreat') {
        face();
        const f = this.targetDist < standoff ? -0.7 : 0;
        wantVX = fwdX * speed * f; wantVZ = fwdZ * speed * f; useSurge = true;
      } else if (mode === 'orbit') {
        face();
        const dir = loco && loco.dir != null ? loco.dir : this.orbitDir;
        const rad = clamp((this.targetDist - standoff) * 0.8, -1, 1);
        const lat = dir * 0.85, fw = rad * 0.6;
        wantVX = (lx * lat + fwdX * fw) * speed; wantVZ = (lz * lat + fwdZ * fw) * speed; useSurge = true;
      }
    }
    // the body never outruns its hands: when a limb is badly strained the root eases off until the step lands
    if (!(cur && !loco) && (wantVX || wantVZ)) {
      let st2 = 0; for (const hn of LIMBS) { const g2 = this.gait.limbs[hn]; st2 = Math.max(st2, g2.err / (g2.isHand ? tier.handR : tier.footR)); }
      const k2 = 1 - 0.75 * smoothstep(1.35, 2.3, st2); wantVX *= k2; wantVZ *= k2;
    }
    const acc = cur && !loco ? 12 : 3.2;
    this.vel.x = damp(this.vel.x, wantVX, acc, dt); this.vel.z = damp(this.vel.z, wantVZ, acc, dt);
    this.yawRate = damp(this.yawRate, wantYaw, cur && !loco ? 14 : 7, dt);
    const surge = useSurge ? this.gait.surge : 1;
    root.pos.x += this.vel.x * surge * dt; root.pos.z += this.vel.z * surge * dt;
    root.yaw += this.yawRate * dt + P.yawDelta;
    if (P.rootDelta.x || P.rootDelta.y) { _a.set(P.rootDelta.x, 0, P.rootDelta.y); rotY(_a, _a, root.yaw); root.pos.add(_a); }
    if (this.bounds) { root.pos.x = clamp(root.pos.x, this.bounds.minX, this.bounds.maxX); root.pos.z = clamp(root.pos.z, this.bounds.minZ, this.bounds.maxZ); }
    // effective root velocity for the gait's landing prediction (includes move root motion)
    _b.set(this.vel.x * surge + (_a.x / dt) * (P.rootDelta.x || P.rootDelta.y ? 1 : 0), 0, this.vel.z * surge + (_a.z / dt) * (P.rootDelta.x || P.rootDelta.y ? 1 : 0));
    // fix round: a pivot swings the forebody round a point between the haunches and the chest (the feet barely travel, so
    // they cannot cross), instead of spinning the whole creature about its middle
    if (this._pivotGait) {
      const pz = PIVOT_Z * smoothstep(3.4, 5.5, this.targetDist), y1 = root.yaw, y0 = y1 - this.yawRate * dt;
      const dx = pz * (Math.sin(y0) - Math.sin(y1)), dz = pz * (Math.cos(y0) - Math.cos(y1));
      root.pos.x += dx; root.pos.z += dz; _b.x += dx / dt; _b.z += dz / dt;
    }
    const gaitYawRate = this.yawRate + P.yawDelta / dt;

    // ---- limbs: gait or move ----------------------------------------------------------------------------------
    for (const name of P.released) if (!P.limb[name].active) this.gait.adopt(name, pose.limb[name], root.pos, root.yaw, tier);
    P.released.length = 0;
    const busy = this._busy ||= {}, locked = this._locked ||= {};
    for (const n of LIMBS) {
      busy[n] = P.limb[n].active; locked[n] = !!(cur && cur.def.lock && (cur.def.lock === 'all' || cur.def.lock.includes(n))) || this.dead;
      // a supporting limb that starts a strike badly placed may still take one settling step during the tell (never
      // in the last 350 ms before the hit, never once it is near home)
      if (locked[n] && !this.dead && cur.windup != null && P.t < cur.windup - 350) {
        const g2 = this.gait.limbs[n]; this.gait.ideal(g2, root.pos, root.yaw, _e);
        if (g2.stepping || Math.hypot(g2.planted.x - _e.x, g2.planted.z - _e.z) > (g2.isHand ? 1.0 : 0.75)) locked[n] = false;
      }
    }
    this.gait.pivotRate = cur || this.dead ? 0 : (this._pivotWant || 0);
    this.gait.homeScale.set(ch.stance[0], 1, tier === TIERS.scuttle ? 0.92 : 1);
    this.gait.update(dt, root, _b, gaitYawRate, tier, busy, locked);
    for (const ev of this.gait.events) this._onGaitEvent(ev);
    for (const n of LIMBS) {
      const g = this.gait.limbs[n];
      const pl = this._plant[n];
      if (busy[n]) {
        const tgt = P.limb[n].pos;
        // raw speed of the keyframed target along the floor
        if (!pl.has || !this._wasBusy?.[n]) { pl.prev.copy(tgt); pl.has = true; pl.on = false; pl.off.set(0, 0, 0); pl.out = pose.limb[n].clone(); }
        const spT = Math.hypot(tgt.x - pl.prev.x, tgt.z - pl.prev.z) / dt;
        pl.prev.copy(tgt);
        // PLANT LOCK: a keyframed hand / foot that is down and (nearly) still is pinned to the world until it lifts
        // or is pulled well away; the offset is then bled off instead of snapping
        if (!pl.on) {
          if (tgt.y < 0.02 && spT < 0.5 && pl.off.lengthSq() < 0.0004) { pl.on = true; pl.pos.set(tgt.x + pl.off.x, 0, tgt.z + pl.off.z); pl.yaw = root.yaw; }
        } else if (tgt.y > 0.03 || spT > 1.1 || Math.hypot(tgt.x - pl.pos.x, tgt.z - pl.pos.z) > 0.22) { pl.on = false; pl.off.set(pl.pos.x - tgt.x, 0, pl.pos.z - tgt.z); }
        if (pl.on) _c.copy(pl.pos);
        else { const kk = Math.exp(-dt / 0.09); pl.off.multiplyScalar(pl.off.lengthSq() < 1e-6 ? 0 : kk); _c.copy(tgt).add(pl.off); }
        // heavy limbs: the wrist never moves faster than tipSpeedCap allows (the fingertips ride ~1.25x further out)
        const vmax = (isHandName(n) ? this.wristSpeedCap : 18) * dt, out = pl.out;
        const dd = out.distanceTo(_c);
        // fix round (weight): a hand leaving the floor cannot reach full speed at once. Going up, its speed may only grow
        // by 75 m/s^2, so a raise that was keyed in 130 ms now takes about 350 ms; strikes (going down) are untouched.
        let vm = vmax;
        if (isHandName(n) && _c.y > out.y + 0.02) vm = Math.min(vmax, Math.max(1.5, (pl.sp || 0) + 75 * dt) * dt);
        if (dd > vm) out.lerp(_c, vm / dd); else out.copy(_c);
        pl.sp = Math.min(dd, vm) / dt;
        pose.limb[n].copy(out);
        const y = out.y;
        // a limb that is being dragged or swept along the floor is not planted: contact drops with its ground speed
        const c = pl.on && dd <= vmax ? 1 : (1 - smoothstep(0.04, 0.55, y)) * (1 - 0.85 * smoothstep(0.35, 1.6, spT)) * 0.98;
        if (pose.contact[n] < 0.5 && c >= 0.5 && this._wasBusy?.[n]) this.emit('plant', { limb: n, pos: pose.limb[n].clone(), strength: 1, move: cur ? cur.name : null });
        pose.contact[n] = c; pose.lift[n] = saturate(y / 1.4) * 0.6;
        pose.planted[n] = pl.on && dd <= vmax;
        g.plantYaw = pl.on ? pl.yaw : root.yaw;
      } else { pose.limb[n].copy(g.pos); pose.contact[n] = g.contact; pose.lift[n] = g.lift; pl.has = false; pl.on = false; pose.planted[n] = !g.stepping; }
    }
    (this._wasBusy ||= {}); for (const n of LIMBS) this._wasBusy[n] = busy[n];

    // ---- body solve --------------------------------------------------------------------------------------------
    this.breath += dt * (0.21 + 0.25 * saturate(ch.furnace[0] - 0.6)) * 2 * Math.PI;
    const br = Math.sin(this.breath);
    const local = (name, out) => rotY(out, _c.subVectors(pose.limb[name], root.pos), -root.yaw);
    const hl = local('hand_l', _a).z - this.gait.limbs.hand_l.home.z, hr = local('hand_r', _d).z - this.gait.limbs.hand_r.home.z;
    const fl = local('foot_l', _a).z - this.gait.limbs.foot_l.home.z, fr = local('foot_r', _d).z - this.gait.limbs.foot_r.home.z;
    const gl = (n) => (busy[n] ? 0 : pose.lift[n]);
    const liftL = gl('hand_l'), liftR = gl('hand_r'), liftFL = gl('foot_l'), liftFR = gl('foot_r');
    _a.set(0.24 * (liftR - liftL), -tier.bodyDrop + 0.035 * br - 0.05 * (liftL + liftR), 0.1 * clamp((hl + hr) / 2, -1, 1));
    this.bodySpring.update(_a, dt);
    const roll = this.rollSpring.update(6 * DEG * (liftL - liftR), dt);
    const pitch = this.pitchSpring.update((tier === TIERS.scuttle && Math.hypot(this.vel.x, this.vel.z) > 0.5 ? -4 : 0) * DEG + 0.8 * DEG * br, dt);
    const yawOff = this.yawSpring.update(clamp(0.1 * ((busy.hand_l ? 0 : hl) - (busy.hand_r ? 0 : hr)), -0.3, 0.3), dt);
    const sh = ch.shake[0];
    const t = this.time;
    _a.set(d.ribcage.centre[0] + this.bodySpring.x.x + ch.body_pos[0] + sh * 0.05 * Math.sin(t * 53), d.ribcage.centre[1] + this.bodySpring.x.y + ch.body_pos[1] + sh * 0.035 * Math.sin(t * 71 + 1), d.ribcage.centre[2] + this.bodySpring.x.z + ch.body_pos[2] + sh * 0.03 * Math.sin(t * 43 + 2));
    if (_a.y < this.ribMinY) _a.y = this.ribMinY;
    rotY(pose.rib.pos, _a, root.yaw).add(root.pos);
    const ribYaw = root.yaw + yawOff + ch.body_rot[1] * DEG;
    const ribPitch = pitch + ch.body_rot[0] * DEG;
    const ribRoll = roll + ch.body_rot[2] * DEG + sh * 2.2 * DEG * Math.sin(t * 61);
    _eu.set(-ribPitch, ribYaw, ribRoll, 'YXZ');
    pose.rib.quat.setFromEuler(_eu);
    // the cage (and the portcullis spikes hanging under its front) never goes through the floor, whatever its tilt
    { const np = this.ribProbes.length - 4, go = saturate(ch.gate[0]); for (let k = 0; k < 4; k++) this.ribProbes[np + k].lerpVectors(this.ribProbesShut[k], this.ribProbesOpen[k], go);
      let low = 1e9; for (const p of this.ribProbes) { const y = _c.copy(p).applyQuaternion(pose.rib.quat).y + pose.rib.pos.y; if (y < low) low = y; }
      // the leaves themselves, as they were swung last frame (bowed bars and spikes hang lower than the hinge line)
      if (this._gateProbes) for (const sd of SIDES) { const gs = this.rig.seg[`gate_${sd}`]; for (const p of this._gateProbes[sd]) { const y = _c.copy(p).applyQuaternion(gs.quaternion).add(gs.position).applyQuaternion(pose.rib.quat).y + pose.rib.pos.y; if (y < low) low = y; } }
      if (low < 0.05) pose.rib.pos.y += 0.05 - low; }
    const ribPt = (arr, sx, out) => out.set(arr[0] * sx, arr[1], arr[2]).applyQuaternion(pose.rib.quat).add(pose.rib.pos);
    ribPt(d.ribcage.rear, 1, pose.ribRear); ribPt(d.ribcage.neckBase, 1, pose.neckBase);
    for (const s of SIDES) { const sx = s === 'l' ? 1 : -1; ribPt(d.ribcage.shoulder, sx, pose.shoulder[s]); pose.shoulderAxis[s].copy(this.armLim[s]._axis).applyQuaternion(pose.rib.quat); }

    // pelvis: trails the ribcage on a lagged yaw, clamped to the reach of the two rigid lumbar links
    const pYawT = root.yaw + clamp(0.09 * (fl - fr), -0.25, 0.25) + ch.pelvis_rot[1] * DEG;
    if (!this._pelvisInit) this.pelvisYaw.reset(pYawT);
    // keep the spring on the same turn as the root (yaw is unbounded)
    const pYaw = this.pelvisYaw.update(pYawT, dt);
    _a.set(d.pelvis.rest[0] + 0.12 * (liftFR - liftFL) + ch.pelvis_pos[0] + ch.body_pos[0] * 0.35, d.pelvis.rest[1] - tier.bodyDrop * 0.6 + 0.02 * br + ch.pelvis_pos[1] + ch.body_pos[1] * 0.25, d.pelvis.rest[2] + ch.pelvis_pos[2] + ch.body_pos[2] * 0.5);
    rotY(_b, _a, pYaw).add(root.pos);
    if (!this._pelvisInit) { this.pelvisSpring.reset(_b); this._pelvisInit = true; }
    this.pelvisSpring.update(_b, dt);
    const pRoll = this.pelvisRoll.update(5 * DEG * (liftFL - liftFR), dt) + ch.pelvis_rot[2] * DEG + ribRoll * 0.35;
    // front anchor target, then clamp its distance to the ribcage rear anchor
    const lum = d.lumbar, lumMax = lum.count * lum.length * lum.stretch, lumMin = 2 * lum.length * Math.cos(this.rig.limits.lumbarBend / 2) + 0.01;
    const solvePelvis = (pitchP) => {
      _eu.set(-pitchP, pYaw, pRoll, 'YXZ'); pose.pelvis.quat.setFromEuler(_eu);
      _c.fromArray(d.pelvis.front).applyQuaternion(pose.pelvis.quat);
      // keeps the pelvis block (and the hips) off the floor; when the haunch is rolled onto its side (death, sleep) the
      // soldiers grafted on its flanks are the lowest thing, so the clearance follows the rotated probes (integration pass)
      let lowP = 0; for (const pr of this._pelvisProbes) { const y = _pp.copy(pr).applyQuaternion(pose.pelvis.quat).y; if (y < lowP) lowP = y; }
      const yMin = Math.max(d.pelvis.size[1] / 2 + 0.08, 0.04 - lowP) + _c.y;
      pose.pelvisFront.copy(this.pelvisSpring.x).add(_c);
      if (pose.pelvisFront.y < yMin) pose.pelvisFront.y = yMin;
      _d.subVectors(pose.pelvisFront, pose.ribRear);
      let len = _d.length();
      if (len < 1e-4) { _d.set(0, 0, -1).applyQuaternion(pose.rib.quat); len = 1; }
      const cl = clamp(len, lumMin, lumMax);
      pose.pelvisFront.copy(pose.ribRear).addScaledVector(_d, cl / len);
      if (pose.pelvisFront.y < yMin) {
        // keep the lumbar reach but slide along the floor instead of going through it
        const drop = pose.ribRear.y - yMin, h = Math.sqrt(Math.max(cl * cl - drop * drop, 0.0004));
        _d.y = 0; if (_d.lengthSq() < 1e-6) _d.set(0, 0, -1).applyQuaternion(pose.rib.quat).setY(0); _d.normalize();
        pose.pelvisFront.set(pose.ribRear.x + _d.x * h, yMin, pose.ribRear.z + _d.z * h);
      }
      pose.pelvis.pos.copy(pose.pelvisFront).sub(_c);
    };
    solvePelvis(0);
    _d.subVectors(pose.ribRear, pose.pelvisFront).normalize();
    solvePelvis(clamp(Math.asin(clamp(_d.y, -1, 1)) * 0.45, -0.5, 0.6) + ch.pelvis_rot[0] * DEG);
    // the spring must not wind up against the clamp
    _a.copy(pose.pelvisFront).sub(_c);
    if (_a.distanceToSquared(this.pelvisSpring.x) > 1e-6) { this.pelvisSpring.x.lerp(_a, 0.5); }
    // lumbar: two rigid links, arched upward
    _a.set(0, 1, 0).applyQuaternion(pose.rib.quat).add(_b.set(0, 1, 0).applyQuaternion(pose.pelvis.quat)).add(UP).normalize();
    pose.lumbar[0].copy(pose.ribRear); pose.lumbar[2].copy(pose.pelvisFront);
    solveTwoLink(pose.lumbar[1], pose.ribRear, pose.pelvisFront, _a, lum.length);
    this._lumbarUp = (this._lumbarUp || V()).copy(_a);
    for (const s of SIDES) { const sx = s === 'l' ? 1 : -1; pose.hip[s].set(d.pelvis.hip[0] * sx, d.pelvis.hip[1], d.pelvis.hip[2]).applyQuaternion(pose.pelvis.quat).add(pose.pelvis.pos); pose.hipAxis[s].copy(this.legLim[s]._axis).applyQuaternion(pose.pelvis.quat); }

    // ---- limbs IK ------------------------------------------------------------------------------------------------
    this._refreshCaps();
    let residual = 0;
    for (const s of SIDES) {
      const sx = s === 'l' ? 1 : -1;
      // arm
      const hn = `hand_${s}`, lim = this.armLim[s];
      _a.copy(pose.limb[hn]); _a.y += d.arm.wristHeight;
      rotY(_b, _c.fromArray(ch[`pole_${s}`]), root.yaw);
      rotY(lim.pole2, lim._pole2, root.yaw);
      this.ikState[`arm_${s}`].dt = dt; this.ikState[`leg_${s}`].dt = dt;
      const st = solveChain(pose.arm[s], pose.shoulder[s], _a, _b, this.armLens, lim, this.ikState[`arm_${s}`], ch[`fold_${s}`][0]);
      residual = Math.max(residual, st.residual);
      const aj = pose.arm[s], seg = d.arm.segments;
      for (let i = 0; i < 3; i++) this.rig.setLimbX(`${seg[i].id}_${s}`, aj[i], aj[i + 1], st.nrm);
      this._solveHand(s, sx, st.nrm, pose.contact[hn], this.gait.limbs[hn].plantYaw, ch, dt);
      // leg
      const fn = `foot_${s}`, llim = this.legLim[s];
      _a.copy(pose.limb[fn]); _a.y += d.leg.ankleHeight;
      rotY(_b, _c.fromArray(ch[`knee_${s}`]), pYaw);
      rotY(llim.pole2, llim._pole2, pYaw);
      const ls = solveChain(pose.leg[s], pose.hip[s], _a, _b, this.legLens, llim, this.ikState[`leg_${s}`], 0);
      residual = Math.max(residual, ls.residual);
      const lj = pose.leg[s];
      this.rig.setLimbX(`leg_thigh_${s}`, lj[0], lj[1], ls.nrm); this.rig.setLimbX(`leg_shin_${s}`, lj[1], lj[2], ls.nrm);
      // foot: flat when planted, toes hang when lifted
      const fYaw = this.gait.limbs[fn].plantYaw + sx * d.leg.foot.plantYawDeg * DEG;
      const cw = Math.max(pose.contact[fn], 1 - smoothstep(0.05, 0.5, lj[2].y - d.leg.ankleHeight));
      const droop = (1 - cw) * 42 * DEG;
      _c.set(Math.sin(fYaw) * Math.cos(droop), -Math.sin(droop), Math.cos(fYaw) * Math.cos(droop));
      liftDir(_c, (0.04 + (d.leg.foot.sole || 0) * 0.95 - lj[2].y) / d.leg.foot.length);
      const foot = this.rig.seg[fn];
      foot.position.copy(lj[2]);
      quatFromZY(foot.quaternion, _c, UP);
    }
    this.ikResidual = residual;

    // ---- spine segments -------------------------------------------------------------------------------------------
    this.rig.setPose('ribcage', pose.rib.pos, pose.rib.quat);
    this.rig.setPose('pelvis', pose.pelvis.pos, pose.pelvis.quat);
    this.rig.setLimb('lumbar_0', pose.lumbar[0], pose.lumbar[1], this._lumbarUp);
    this.rig.setLimb('lumbar_1', pose.lumbar[1], pose.lumbar[2], this._lumbarUp);

    // gate + furnace
    this.gateOpen = saturate(ch.gate[0]);
    this.furnace = Math.max(0, ch.furnace[0] * (1 + 0.1 * br + 0.05 * Math.sin(t * 17)) + sh * 0.1);
    const gAng = (this.gateOpen * d.ribcage.gate.openDeg + 1.5 * br + sh * 4 * Math.sin(t * 39)) * DEG;
    // each leaf swings about the hinge axis given in the ribcage frame (mirrored in X for the right leaf)
    const gax = d.ribcage.gate.axis || [0, 0, 1];
    this.rig.seg.gate_l.quaternion.setFromAxisAngle(_a.set(gax[0], gax[1], gax[2]).normalize(), gAng);
    this.rig.seg.gate_r.quaternion.setFromAxisAngle(_a.set(-gax[0], gax[1], gax[2]).normalize(), -gAng);
    pose.gate.fromArray(d.ribcage.gate.mouth || [0, -0.75, 0.35]).applyQuaternion(pose.rib.quat).add(pose.rib.pos);
    pose.gateDir.fromArray(d.ribcage.gate.normal).normalize().applyQuaternion(pose.rib.quat);
    if (this.rig.furnaceUpdate) this.rig.furnaceUpdate(this.furnace, this.gateOpen);

    // ---- neck + head ----------------------------------------------------------------------------------------------
    this._solveNeck(dt, ch, ribYaw, ribPitch);

    // ---- secondary: props, cloth ----------------------------------------------------------------------------------
    this.rig.group.updateMatrixWorld(true);
    this.props.update(dt, sh, t);
    const init = !this._clothInit;
    for (const c of this.cloths) {
      const o = this.rig.seg[c.segId];
      for (let i = 0; i < c.cols; i++) {
        const u = i / (c.cols - 1), pin = c.pins[i];
        if (c.lm) { const k0 = (1 - u) * (1 - u), k1 = 2 * u * (1 - u), k2 = u * u; pin.set(c.la.x * k0 + c.lm.x * k1 + c.lb.x * k2, c.la.y * k0 + c.lm.y * k1 + c.lb.y * k2, c.la.z * k0 + c.lm.z * k1 + c.lb.z * k2); }
        else pin.lerpVectors(c.la, c.lb, u);
        pin.applyQuaternion(o.quaternion).add(o.position);
      }
      if (init) c.reset();
      c.update(dt);
    }
    {
      const vd = d.head.veil, head = this.rig.seg.head;
      this.veilCentre.fromArray(vd.centre || [0, -0.02, vd.rimZ]).applyQuaternion(head.quaternion).add(head.position);
      for (const st of this.veilStrips) {
        for (let i = 0; i < st.cols; i++) {
          const a = st.a0 + ((st.a1 - st.a0) * i) / (st.cols - 1); // 0 = straight ahead of the face
          st.pins[i].set(vd.rimX + Math.sin(a) * vd.halfX, vd.rimY, vd.rimZ + Math.cos(a) * vd.halfZ).applyQuaternion(head.quaternion).add(head.position);
        }
        if (init) st.reset();
        st.update(dt);
      }
    }
    for (const b of this.bridges) {
      const f = this.rig.seg[b.from], t2 = this.rig.seg[b.to];
      b.update(dt, f.position, f.quaternion, t2.position, t2.quaternion, init);
    }
    this._clothInit = true;
    this.shapes.update(dt);
  }

  // capsule proxies of the neck / head (last frame), the haunch (this frame) and the limbs (as last solved)
  _refreshCaps() {
    const C = this._caps, pose = this.pose, d = this.d, rig = this.rig;
    if (pose.neck) for (let i = 0; i < C.neck.length; i++) { C.neck[i].a.copy(pose.neck[i]); C.neck[i].b.copy(pose.neck[i + 1]); }
    const head = rig.seg.head;
    C.head.a.set(0, 0.12, 0.1).applyQuaternion(head.quaternion).add(head.position); C.head.b.set(0, 0.12, 0.22).applyQuaternion(head.quaternion).add(head.position);
    C.pelvis.a.set(-0.16, -0.05, 0).applyQuaternion(pose.pelvis.quat).add(pose.pelvis.pos); C.pelvis.b.set(0.16, -0.05, 0).applyQuaternion(pose.pelvis.quat).add(pose.pelvis.pos);
    for (const s of SIDES) {
      const aj = pose.arm[s], lj = pose.leg[s];
      for (let i = 0; i < 3; i++) { const L = aj[i].distanceTo(aj[i + 1]) || 1, f = 0.12 / L; C.arm[s][i].a.lerpVectors(aj[i], aj[i + 1], f); C.arm[s][i].b.lerpVectors(aj[i], aj[i + 1], 1 - f); }
      for (let i = 0; i < 2; i++) { const L = lj[i].distanceTo(lj[i + 1]) || 1, f = 0.12 / L; C.leg[s][i].a.lerpVectors(lj[i], lj[i + 1], f); C.leg[s][i].b.lerpVectors(lj[i], lj[i + 1], 1 - f); }
      const palm = rig.seg[`palm_${s}`];
      C.palm[s].a.set(0, 0.12, 0).applyQuaternion(palm.quaternion).add(palm.position); C.palm[s].b.set(0, d.arm.hand.palm.length * 0.76, 0).applyQuaternion(palm.quaternion).add(palm.position);
    }
  }

  /** true when a hit arriving from world position `from` meets the raised shield wall (front arc) */
  deflects(from) {
    if (!this.deflect.active) return false;
    const a = Math.atan2(from.x - this.root.pos.x, from.z - this.root.pos.z);
    return Math.abs(wrapPi(a - this.root.yaw)) <= this.deflect.halfAngleDeg * DEG;
  }

  _onGaitEvent(ev) {
    if (ev.type === 'step') {
      if (ev.limb.startsWith('hand')) { this.bodySpring.v.y -= 0.75 * ev.strength; this.pitchSpring.v -= 0.12 * ev.strength; }
      else this.pelvisSpring.v.y -= 0.6;
      this.emit('step', { limb: ev.limb, pos: ev.pos, strength: ev.strength, trauma: 0.08 + 0.04 * Math.min(1, ev.strength) });
    } else this.emit('lift', ev);
  }

  _solveHand(s, sx, nrm, contact, plantYaw, ch, dt) {
    const d = this.d, hand = d.arm.hand, pose = this.pose, aj = pose.arm[s];
    const W = aj[3];
    const palm = this.rig.seg[`palm_${s}`];
    // in the air the palm continues the forearm with a slight droop; near the floor it lies flat on it
    _a.subVectors(aj[3], aj[2]).normalize();
    _b.copy(_a).addScaledVector(UP, -0.22).normalize();
    quatFromYX(_q, _b, nrm);
    const yaw = plantYaw + sx * hand.plantYawDeg * DEG;
    _c.set(Math.sin(yaw), 0, Math.cos(yaw));
    quatFromYZ(_q2, _c, UP);
    // how flat the hand lies: 1 on the floor, 0 in the air. It opens ahead of a landing (the wrist's height a tenth
    // of a second from now) and the blend itself is rate-limited, so the fingers never snap between the two poses
    const hs = (this._hand ||= {})[s] || (this._hand[s] = { flat: 1, y: W.y, init: false });
    const vy = hs.init ? (W.y - hs.y) / dt : 0; hs.y = W.y;
    const flatT = Math.max(contact, 1 - smoothstep(0.2, 1.35, W.y + Math.min(0, vy) * 0.17 - d.arm.wristHeight));
    if (!hs.init) { hs.flat = flatT; hs.init = true; } else hs.flat += clamp(flatT - hs.flat, -dt / 0.24, dt / 0.13);
    const flat = hs.flat;
    const fall = Math.max(-2.2, Math.min(0, vy) * 0.1);
    if (_q.dot(_q2) < 0) { _q.x = -_q.x; _q.y = -_q.y; _q.z = -_q.z; _q.w = -_q.w; }
    _q.slerp(_q2, flat);
    // keep the palm's far end off the floor (applied to the target, and again after the rate limit)
    const need = (d.arm.wristHeight * 0.92 - W.y) / hand.palm.length;
    const farEnd = () => { _b.set(0, 1, 0).applyQuaternion(_q); if (_b.y < need) { liftDir(_b, need); _c.set(0, 0, 1).applyQuaternion(_q); quatFromYZ(_q, _b, _c); } };
    farEnd();
    // the palm is a heavy slab on a wrist: it turns at a limited rate (it lags a fast forearm and settles after it)
    if (!hs.q) hs.q = _q.clone(); else { hs.q.rotateTowards(_q, 10 * dt); _q.copy(hs.q); }
    farEnd();
    // no knuckle under the floor either: if a finger root would dip (the palm rolled or lagging), take the smallest
    // blend toward the flat pose that clears it
    {
      const low = (q) => { let m = 1e9; for (let f = 0; f < hand.fingers; f++) { _e.set(-hand.fingerBaseX[f] * sx, hand.fingerBaseY[f], hand.fingerBaseZ ? hand.fingerBaseZ[f] : 0).applyQuaternion(q); const y = W.y + _e.y - (hand.finger.jointY ? hand.finger.jointY[0] : 0.1) * hand.fingerScale[f]; if (y < m) m = y; } return m; };
      if (low(_q) < 0 && low(_q2) >= 0) { let lo = 0, hi = 1; for (let it = 0; it < 6; it++) { const mid = (lo + hi) / 2; _q3.copy(_q).slerp(_q2, mid); if (low(_q3) >= 0) hi = mid; else lo = mid; } _q.slerp(_q2, hi); }
    }
    hs.q.copy(_q);
    palm.position.copy(W); palm.quaternion.copy(_q);
    pose.palm[s].copy(_q);
    const X = _a.set(1, 0, 0).applyQuaternion(_q).clone(), Y = _b.set(0, 1, 0).applyQuaternion(_q).clone(), Z = _c.set(0, 0, 1).applyQuaternion(_q).clone();
    const curl = saturate(ch[`curl_${s}`][0]), splay = ch[`splay_${s}`][0], drum = ch[`drum_${s}`][0];
    // a fist only closes once the hand is clear of the floor (claws never tuck under into the ground)
    const curlA = curl * smoothstep(0.55, 1.9, W.y - d.arm.wristHeight);
    const F = hand.finger, L0 = F.length, nseg = F.segments, segScale = F.segScale || [1, 1, 1], jy = F.jointY || [0.04, 0.035, 0.03, 0.03];
    const pos = this._fp || (this._fp = V()), hinge = this._fh || (this._fh = V());
    for (let f = 0; f < hand.fingers; f++) {
      const k = hand.fingerScale[f];
      const base = pose.fingerBase[s][f];
      base.copy(W).addScaledVector(X, -hand.fingerBaseX[f] * sx).addScaledVector(Y, hand.fingerBaseY[f]);
      if (hand.fingerBaseZ) base.addScaledVector(Z, hand.fingerBaseZ[f]);
      const a = -hand.fingerSplayDeg[f] * sx * DEG * lerp(0.45, 1.15, saturate(splay)) * (1 - 0.55 * curl * (1 - flat));
      _d.copy(Y).multiplyScalar(Math.cos(a)).addScaledVector(X, Math.sin(a)); // finger forward in the palm plane
      hinge.crossVectors(_d, Z).normalize(); // the knuckles' hinge axis: the roll reference of every phalanx
      const tap = drum * Math.max(0, Math.sin(this.time * 11 - f * 1.05)) * 22 * DEG;
      // air pose: claw; flat pose: knuckle arched up, the next phalanx back down to the floor, the claw tip on it
      let pAir = lerp(14, -34, curlA) * DEG;
      pos.copy(base);
      for (let j = 0; j < nseg; j++) {
        const L = L0 * k * segScale[j];
        if (j === 1) pAir -= lerp(30, 100, curlA) * DEG; else if (j >= 2) pAir -= lerp(26, 78, curlA) * DEG;
        const minY = jy[j + 1] * k;
        // (fast pass: a hand that is falling fast opens its claws for where it will be a tenth of a second from now, so the
        // floor never has to knock them open in one frame)
        const pFlat = j === 0 ? (f === 0 ? 14 : 22) * DEG + tap : Math.max(Math.asin(clamp((minY - pos.y) / L, -1, 1)), Math.min(0, Math.asin(clamp((minY - (pos.y + fall)) / L, -1, 1))), (j === 1 ? -42 : -34) * DEG) + (j === 1 ? tap * 0.4 : 0);
        // knuckles turn at a limited rate too (no one-frame finger flicks when the contact state changes)
        const fp = (hs.p ||= []), fi = f * 4 + j;
        const pw = lerp(pAir, pFlat, flat);
        // (fix round: each finger has its own rate, 400-520 deg/s, so they peel and close one after another)
        const rate = (7 + 0.5 * ((f * 3) % 5)) * dt;
        let p = fp[fi] == null ? pw : fp[fi] + clamp(pw - fp[fi], -rate, rate);
        fp[fi] = p;
        // floor: the phalanx opens within its own hinge plane until it clears (always toward the open side). The old
        // world-space lift kept the azimuth, which flipped a claw from forward to backward in one frame (up to 175 deg)
        // whenever a phalanx swung through the vertical near the floor.
        // The allowed pitches are the arc within w of phi (the plane's highest direction). When the wanted pitch is outside
        // it the phalanx rides the edge of the arc NEAREST TO WHERE IT WAS LAST FRAME, so it can never flip side; when the
        // floor lets go it returns to the wanted pitch at a limited rate.
        const need = (minY - pos.y) / L, A = Math.hypot(_d.y, Z.y), fc = (hs.pc ||= []), pc0 = fc[fi] == null ? p : fc[fi];
        // the step it would take toward the wanted pitch this frame; if that lands inside the floor it rides the edge instead
        // (the two edges meet as the finger lifts clear, so letting go is continuous too)
        p = pc0 + clamp(wrapPi(p - pc0), -14 * dt, 14 * dt);
        if (need > -1 && A > 1e-4) {
          const phi = Math.atan2(Z.y, _d.y);
          if (need < A) {
            const w = Math.acos(clamp(need / A, -1, 1));
            if (Math.abs(wrapPi(p - phi)) > w) { const c1 = wrapPi(phi - w - pc0), c2 = wrapPi(phi + w - pc0); p = pc0 + clamp(Math.abs(c1) <= Math.abs(c2) ? c1 : c2, -0.7, 0.7); }
          } else p = pc0 + clamp(wrapPi(phi - pc0), -0.6, 0.6);
        }
        fc[fi] = p;
        const dir = _e.copy(_d).multiplyScalar(Math.cos(p)).addScaledVector(Z, Math.sin(p));
        if (dir.y < need - 0.04) liftDir(dir, need - 0.04); // (last resort only: the in-plane edge above does the work)
        const sg = this.rig.seg[`finger_${s}_${f}_${j}`];
        sg.position.copy(pos); quatFromYX(sg.quaternion, dir, hinge);
        pos.addScaledVector(dir, L);
      }
    }
  }

  _solveNeck(dt, ch, ribYaw, ribPitch) {
    const d = this.d, nk = d.neck, pose = this.pose, n = nk.count + 1;
    const look = saturate(ch.look[0]);
    const yawMax = nk.yawMaxDeg * DEG;
    // the head gets out of the way of its own arms: when an elbow or forearm comes within reach of the skull the neck
    // swings to the other side and lifts (smoothed, so it reads as a flinch and never as a snap)
    let dodgeYawT = 0, dodgePitchT = 0;
    {
      const hp = this.rig.seg.head.position, R = 0.75;
      for (const s of SIDES) {
        const aj = pose.arm[s];
        for (let i = 0; i < 3; i++) {
          const dd = i === 0 ? distPointSeg(hp, _d.lerpVectors(aj[0], aj[1], 0.4), aj[1]) : distPointSeg(hp, aj[i], aj[i + 1]);
          if (dd >= R) continue;
          const k = (R - dd) / R;
          _e.addVectors(aj[i], aj[i + 1]).multiplyScalar(0.5).sub(hp);
          const lx = _e.x * Math.cos(ribYaw) - _e.z * Math.sin(ribYaw); // + = the arm is on the creature's left of the head
          dodgeYawT += -(lx >= 0 ? 1 : -1) * k * 0.7; dodgePitchT += (_e.y <= 0.2 ? 1 : -0.6) * k * 0.45;
        }
      }
    }
    const dz = (this._dodge ||= { yaw: 0, pitch: 0 });
    dz.yaw = damp(dz.yaw, clamp(dodgeYawT, -0.8, 0.8), dodgeYawT ? 9 : 3, dt); dz.pitch = damp(dz.pitch, clamp(dodgePitchT, -0.4, 0.5), dodgePitchT ? 9 : 3, dt);
    const lookYaw = clamp(wrapPi(this.targetBearing - ribYaw), -yawMax, yawMax) * look + ch.neck[0] * DEG + dz.yaw;
    // aim the face at the target's chest: positive lifts the head
    const headP = pose.neck[n] || pose.neckBase;
    const lookPitch = clamp(Math.atan2(1.3 - headP.y, Math.max(1.5, this.targetDist - 2.4)), -0.5, 0.6) * look * 0.5;
    const droop = ch.neck[2];
    // target pitch per segment; then make the target chain itself clear the floor (so the springs never have to
    // fight the ground) by curling the neck up from the tip, within the hinge limit
    const pit = (this._neckPitch ||= new Array(n).fill(0)), yws = (this._neckYaw ||= new Array(n).fill(0));
    let yawAcc = 0;
    for (let i = 0; i < n; i++) {
      const rest = (i < nk.count ? nk.restPitchDeg[i] : nk.headRestPitchDeg) * DEG;
      yawAcc += nk.yawShare[i] * lookYaw;
      const share = (i + 1) / n;
      pit[i] = clamp(rest * droop + ribPitch * (1 - 0.18 * i) + (ch.neck[1] * DEG + lookPitch + dz.pitch) * share * 1.6 + (i >= nk.count ? lookPitch : 0), -1.45, 1.45);
      yws[i] = ribYaw + yawAcc;
    }
    const lens = this.neck.lens, maxStep = this.rig.limits.neckBend * 0.8, floorY = d.head.minY + 0.08;
    const parentPitch = ribPitch + 0.245;
    for (let it = 0; it < 12; it++) {
      let y = pose.neckBase.y, low = -1;
      for (let i = 0; i < n; i++) { y += Math.sin(pit[i]) * lens[i]; if (y < floorY) { low = i; break; } }
      if (low < 0) break;
      for (let i = 0; i <= low; i++) pit[i] += 0.07 * ((i + 1) / (low + 1));
      for (let i = low + 1; i < n; i++) pit[i] += 0.07;
    }
    for (let i = 0; i < n; i++) {
      const prev = i === 0 ? parentPitch : pit[i - 1];
      pit[i] = clamp(pit[i], prev - maxStep, prev + maxStep);
      this.neckTargets[i].set(Math.sin(yws[i]) * Math.cos(pit[i]), Math.sin(pit[i]), Math.cos(yws[i]) * Math.cos(pit[i]));
    }
    if (!this._neckInit) { this.neck.reset(this.neckTargets); this._prevNeckBase.copy(pose.neckBase); this._prevNeckVel.set(0, 0, 0); this._neckInit = true; }
    _a.subVectors(pose.neckBase, this._prevNeckBase).multiplyScalar(1 / dt);
    this._neckAccel.subVectors(_a, this._prevNeckVel).multiplyScalar(1 / dt).clampLength(0, 60);
    this._prevNeckVel.copy(_a); this._prevNeckBase.copy(pose.neckBase);
    _b.set(0, 0.25, 1).normalize().applyQuaternion(pose.rib.quat);
    this.neck.update(dt, pose.neckBase, this.neckTargets, _b, this.rig.limits.neckBend, d.head.minY, this._neckAccel);
    const j = this.neck.joints;
    // segment twist reference: the creature's up, falling back to its forward when a segment points straight up/down
    _c.set(0, 0, 1).applyQuaternion(pose.rib.quat);
    for (let i = 0; i < nk.count; i++) { _d.copy(UP).addScaledVector(_c, -0.6 * this.neck.dir[i].y); this.rig.setLimb(`neck_${i}`, j[i], j[i + 1], _d); }
    // head: +Z along the last chain direction; crown up (leans forward when the face points at the floor)
    const fwd = this.neck.dir[nk.count];
    _d.copy(UP).addScaledVector(_c, -0.9 * fwd.y).normalize();
    const head = this.rig.seg.head;
    head.position.copy(j[nk.count]);
    quatFromZY(head.quaternion, fwd, _d);
    // loll: lateral acceleration and the authored roll tilt the skull about its facing axis
    rotY(_e, this._neckAccel, -ribYaw);
    const rollT = clamp(-_e.x * 0.012, -0.5, 0.5) + ch.head_roll[0] * DEG;
    const r = this.headRoll.update(rollT, dt);
    head.quaternion.multiply(_q.setFromAxisAngle(_a.set(0, 0, 1), r));
  }

  // ---- AI demo: chain moves by distance band (weights and cooldowns live in moves.json "ai") ---------------------
  _aiThink(dt) {
    const ai = this.ai, P = this.player;
    for (const k in ai.cooldowns) ai.cooldowns[k] -= dt;
    if (this.dead) return;
    // fast pass (same rule as the encounter AI): an attack is committed until its cancel point; from there it either
    // chains straight into the next pick or drops the rest of the recovery and strafes a short beat
    let chaining = false;
    if (P.cur && !(P.cur.def.category === 'idle')) {
      const m = P.cur;
      if (!(m.def.category === 'attack' && P.t >= m.cancelT && m.cancelT < m.total)) return;
      if (ai.chain) chaining = true;
      else { this.stopMove(); ai.idleUntil = this.time + (ai.phase < 2 ? 0.3 + this.rand() * 0.45 : 0.12 + this.rand() * 0.28); return; }
    }
    if (!chaining && this.time < ai.idleUntil) return;
    // plant before striking: stop strafing and wait (up to 1.5 s) until no limb is in the air or far from home
    if (!chaining) {
      const tier = TIERS[this.tierName]; let strain = 0, stepping = false;
      for (const n of LIMBS) { const g = this.gait.limbs[n]; strain = Math.max(strain, g.err / (g.isHand ? tier.handR : tier.footR)); stepping = stepping || g.stepping; }
      if (strain > 0.8 || stepping) { if (!ai.settleSince) { ai.settleSince = this.time; this.behaviour = 'hold'; } this._settling = true; if (this.time - ai.settleSince < 0.9) return; }
      ai.settleSince = 0; this._settling = false;
    }
    const table = this.movesData.ai;
    const band = this.band;
    const row = table.bands[band] || table.bands.mid;
    const opts = [];
    let sum = 0;
    for (const [name, w0] of Object.entries(row)) {
      let w = w0;
      const m = this.moves[name];
      if (!m) continue;
      if ((ai.cooldowns[name] || 0) > 0) w = 0;
      if (ai.last === name && ai.repeat >= 2) w = 0;
      if ((m.def.phase2 && ai.phase < 2) || (m.def.stage && !m.def.stage.includes(ai.phase < 2 ? 'p1' : 'p2'))) w = 0;
      if (m.def.side && (band === 'under' || band === 'rear' || band === 'close')) {
        // sided moves (backhand, sweep) favour the side the target is actually on
        const lx = (this.target.x - this.root.pos.x) * Math.cos(this.root.yaw) - (this.target.z - this.root.pos.z) * Math.sin(this.root.yaw);
        if (Math.abs(lx) > 0.4 && (lx > 0) !== (m.def.side === 'l')) w *= name.startsWith('backhand') ? 0.05 : 0.5;
      }
      if (chaining && m.def.group === 'jump') w = 0; // a leap starts from a settled stance, never straight out of a recovery
      if (w > 0) { opts.push([name, w]); sum += w; }
    }
    if (!opts.length) { if (chaining) this.stopMove(); ai.idleUntil = this.time + 0.4; return; }
    let r = this.rand() * sum, pick = opts[0][0];
    for (const [name, w] of opts) { r -= w; if (r <= 0) { pick = name; break; } }
    ai.repeat = ai.last === pick ? ai.repeat + 1 : 1; ai.last = pick;
    const m = this.moves[pick];
    ai.cooldowns[pick] = (m.def.cooldown || 0) + m.total / 1000;
    const beat = ai.phase < 2 ? 0.12 + this.rand() * 0.28 : 0.3 + this.rand() * 0.45;
    ai.idleUntil = this.time + m.total / 1000 + (m.def.locomotion ? 0.1 : beat);
    ai.chain = this.rand() < (ai.phase < 2 ? 0.4 : 0.62); this.phase = ai.phase;
    // between attacks: strafe on a 4.5-5.5 m orbit
    this.behaviour = 'orbit'; this.standoff = 4.5 + this.rand(); this.orbitDir = this.rand() < 0.5 ? 1 : -1; this.tierName = 'crawl';
    ai.log.push({ t: +this.time.toFixed(2), band, pick }); if (ai.log.length > 60) ai.log.shift();
    this.playMove(pick);
    this.emit('ai_pick', { band, move: pick });
  }

  // numbers for validators: what is on the rigid segments right now
  measure() {
    const m = this.rig.measure(this.pose);
    m.residual = this.ikResidual;
    let cs = 0; for (const c of this.cloths) cs = Math.max(cs, c.maxStretch()); m.clothStretch = Math.max(cs, this.veil.maxStretch());
    m.contact = this.pose.contact;
    // limb segments inside the ribcage volume (capsule sample test, metres of depth, first half of the upper arm excluded)
    let pen = 0;
    _qi.copy(this.pose.rib.quat).invert();
    const R = [this.d.ribcage.size[0] / 2 - 0.12, this.d.ribcage.size[1] / 2 - 0.1, this.d.ribcage.size[2] / 2 - 0.12];
    const test = (a, b, r, f0) => { for (let k = 0; k <= 8; k++) { const f = k / 8; if (f < f0) continue; _e.lerpVectors(a, b, f).sub(this.pose.rib.pos).applyQuaternion(_qi); const e = Math.sqrt((_e.x / R[0]) ** 2 + (_e.y / R[1]) ** 2 + (_e.z / R[2]) ** 2); if (e < 1) pen = Math.max(pen, (1 - e) * Math.min(R[0], R[1])); } };
    for (const s of SIDES) { const aj = this.pose.arm[s], lj = this.pose.leg[s]; test(aj[0], aj[1], 0.2, 0.5); test(aj[1], aj[2], 0.15, 0); test(aj[2], aj[3], 0.12, 0); test(lj[0], lj[1], 0.2, 0); test(lj[1], lj[2], 0.14, 0); }
    m.ribPen = pen;
    m.headY = this.rig.seg.head.position.y;
    return m;
  }
}

export { TIERS, validateMoves };
