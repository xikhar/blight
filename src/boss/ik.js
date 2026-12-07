// Planar analytic IK for the Gate-Mother's limbs: 2-segment legs and 3-segment arms (extra elbow).
// The chain is solved in the plane through root->target that contains the pole (bend direction) vector, so segment
// lengths are exact by construction and every hinge bends one way only. Limits are enforced inside the solve:
//   - hinge angles (interior angle at each elbow/knee) clamped to [min,max] by moving the effective target distance,
//   - a stretch clamp (the chain never goes fully straight),
//   - a "roll search": the bend plane is rolled about the root->target axis by the smallest angle that clears the
//     shoulder/hip cone, the ground under the middle joints and an optional avoid() volume (ribcage).
// Nothing here can change a segment length, so limbs cannot stretch whatever the targets do.
import * as THREE from 'three';
import { clamp, lerp, smoothstep, DEG } from './mathx.js';

const _u = new THREE.Vector3(), _w0 = new THREE.Vector3(), _w = new THREE.Vector3(), _n = new THREE.Vector3();
const _t = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _wd = new THREE.Vector3(), _wp = new THREE.Vector3();
const acosS = (x) => Math.acos(clamp(x, -1, 1));

// --- planar plans: return 2D joint coords (along u, along w) for a given root->target distance ---------------
function plan2(a, b, d, lim, out) {
  const [mn, mx] = lim.angles[0];
  const dLo = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(mn));
  const dHi = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(mx));
  d = clamp(d, dLo, dHi);
  const g = acosS((a * a + d * d - b * b) / (2 * a * d));
  out.d = d;
  out.p[0] = a * Math.cos(g); out.p[1] = a * Math.sin(g);
  return out;
}

function feas3(a, b, c, d, th2, lim) {
  const m = Math.sqrt(b * b + c * c - 2 * b * c * Math.cos(th2));
  if (d > a + m - 1e-6 || d < Math.abs(a - m) + 1e-6) return -1;
  const al = acosS((a * a + m * m - d * d) / (2 * a * m));
  const be = acosS((b * b + m * m - c * c) / (2 * b * m));
  const e1 = al + be;
  if (e1 < lim.angles[0][0] || e1 > lim.angles[0][1]) return -1;
  return m;
}

function coords3(a, b, c, d, th2, out) {
  const m = Math.sqrt(b * b + c * c - 2 * b * c * Math.cos(th2));
  const g = acosS((a * a + d * d - m * m) / (2 * a * d));
  const e1x = a * Math.cos(g), e1y = a * Math.sin(g);
  // second elbow: from E1 toward T rotated by beta to the convex side (away from the root)
  const be = acosS((b * b + m * m - c * c) / (2 * b * m));
  let ex = d - e1x, ey = -e1y; const el = Math.hypot(ex, ey) || 1; ex /= el; ey /= el;
  let px = -ey, py = ex;
  if (px * e1x + py * e1y < 0) { px = -px; py = -py; }
  out.d = d; out.th2 = th2;
  out.p[0] = e1x; out.p[1] = e1y;
  out.p[2] = e1x + b * (Math.cos(be) * ex + Math.sin(be) * px);
  out.p[3] = e1y + b * (Math.cos(be) * ey + Math.sin(be) * py);
  return out;
}

function plan3(a, b, c, d, lim, bend, out) {
  const [mn2, mx2] = lim.angles[1];
  const total = a + b + c;
  let th2 = -1;
  for (let grow = 0; grow < 80 && th2 < 0; grow++, d += 0.04) {
    // preferred second-elbow angle: folds when the hand is near, opens as it reaches; `bend` (-1..1) biases it
    const pref = clamp(lerp(62 * DEG, 172 * DEG, smoothstep(0.3, 0.97, d / total)) - bend * 60 * DEG, mn2, mx2);
    if (feas3(a, b, c, d, pref, lim) >= 0) { th2 = pref; break; }
    const N = 40;
    let best = -1, bestDist = 1e9;
    for (let i = 0; i <= N; i++) {
      const th = mn2 + ((mx2 - mn2) * i) / N;
      if (feas3(a, b, c, d, th, lim) < 0) continue;
      const dist = Math.abs(th - pref);
      if (dist < bestDist) { bestDist = dist; best = th; }
    }
    if (best < 0) continue;
    let lo = best, hi = pref;
    for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (feas3(a, b, c, d, mid, lim) >= 0) lo = mid; else hi = mid; }
    th2 = lo;
    break;
  }
  if (th2 < 0) { th2 = mx2; d = total * 0.98; }
  return coords3(a, b, c, d, th2, out);
}

const _res = [0, 0, 0];
const _plan = { d: 0, th2: 0, p: [0, 0, 0, 0] }, _plan2 = { d: 0, th2: 0, p: [0, 0, 0, 0] };
const _gw = [0, 1, 2, 3].map(() => new THREE.Vector3());

/**
 * Solve a 2- or 3-segment chain.
 * joints: array of n+1 Vector3 (written). S root joint, T target for the end joint, pole: bend direction (world).
 * lens: segment lengths. lim: { angles:[[min,max]..] rad, stretch, coneAxis:Vector3|null, coneCos, jointMinY, endMinY, avoid:(joints,n)=>depth|null, pole2 }
 * state: { roll } persisted per limb for temporal coherence. bend: -1..1 fold bias for the 3-segment chain.
 * Returns info { reachErr, roll, residual } (residual: remaining cone/ground/avoid cost in metres-ish; 0 when clean).
 */
export function solveChain(joints, S, T, pole, lens, lim, state, bend = 0) {
  const n = lens.length;
  let total = 0; for (let i = 0; i < n; i++) total += lens[i];
  _t.copy(T);
  if (_t.y < lim.endMinY) _t.y = lim.endMinY;
  _u.subVectors(_t, S);
  let d0 = _u.length();
  if (d0 < 1e-5) { _u.set(0, -1, 0); d0 = 1e-5; } else _u.multiplyScalar(1 / d0);
  let d = Math.min(d0, total * lim.stretch);
  const plan = n === 2 ? plan2(lens[0], lens[1], d, lim, _plan) : plan3(lens[0], lens[1], lens[2], d, lim, bend, _plan);
  d = plan.d;
  // end point actually used
  _t.copy(S).addScaledVector(_u, d);
  if (_t.y < lim.endMinY - 1e-6 && d > d0) {
    // the chain had to be pushed out (target too close): slide along the ground instead of going under it
    const drop = S.y - lim.endMinY;
    const h = Math.sqrt(Math.max(d * d - drop * drop, 1e-6));
    _a.set(_u.x, 0, _u.z);
    if (_a.lengthSq() < 1e-6) _a.set(pole.x, 0, pole.z);
    if (_a.lengthSq() < 1e-6) _a.set(1, 0, 0);
    _a.normalize();
    _t.set(S.x + _a.x * h, lim.endMinY, S.z + _a.z * h);
    _u.subVectors(_t, S).normalize();
  }
  // bend plane basis: w0 = pole made perpendicular to u (falls back to pole2 near the singularity)
  _w0.copy(pole).addScaledVector(_u, -pole.dot(_u));
  const wl = _w0.length() / (pole.length() || 1);
  if (wl < 0.35 && lim.pole2) {
    const k = 1 - smoothstep(0.05, 0.35, wl);
    _a.copy(lim.pole2).addScaledVector(_u, -lim.pole2.dot(_u));
    if (_a.lengthSq() > 1e-8) _w0.normalize().multiplyScalar(1 - k).addScaledVector(_a.normalize(), k);
  }
  if (_w0.lengthSq() < 1e-8) { _w0.set(0, 1, 0).addScaledVector(_u, -_u.y); if (_w0.lengthSq() < 1e-8) _w0.set(1, 0, 0); }
  _w0.normalize();
  _n.crossVectors(_u, _w0).normalize();

  const place = (roll) => {
    _w.copy(_w0).multiplyScalar(Math.cos(roll)).addScaledVector(_n, Math.sin(roll));
    joints[0].copy(S);
    for (let i = 1; i < n; i++) joints[i].copy(S).addScaledVector(_u, plan.p[(i - 1) * 2]).addScaledVector(_w, plan.p[(i - 1) * 2 + 1]);
    joints[n].copy(_t);
  };
  // hard cost: shoulder/hip cone + middle joints under the floor. soft cost: limb inside the avoid volume.
  const hard = () => {
    let c = 0;
    if (lim.coneAxis) {
      _a.subVectors(joints[1], S).normalize();
      const ang = acosS(_a.dot(lim.coneAxis));
      if (ang > lim.coneAngle) c += (ang - lim.coneAngle);
    }
    for (let i = 1; i < n; i++) if (joints[i].y < lim.jointMinY) c += lim.jointMinY - joints[i].y;
    return c;
  };
  const soft = () => (lim.avoid ? lim.avoid(joints, n) : 0);
  const EPS = 1e-4, STEP = 10 * DEG;
  // smallest |roll| that is clean. Returns [roll, hardCost, softCost]; pass 0: hard+soft clean, pass 1: hard clean.
  const rollSearch = (res) => {
    place(0);
    let h = hard(), sft = h <= EPS ? soft() : 1;
    if (h <= EPS && sft <= EPS) { res[0] = 0; res[1] = 0; res[2] = 0; return res; }
    const sgn = state.roll < 0 ? -1 : 1;
    let bestH = h, bestHR = 0, hardR = h <= EPS ? 0 : null, hardSoft = sft;
    for (let k = 1; k <= 18; k++) {
      for (let s2 = 0; s2 < 2; s2++) {
        const r = (s2 === 0 ? sgn : -sgn) * k * STEP;
        place(r);
        h = hard();
        if (h < bestH) { bestH = h; bestHR = r; }
        if (h > EPS) continue;
        sft = soft();
        if (hardR === null || sft < hardSoft - 1e-3) { if (hardR === null || Math.abs(r) <= 60 * DEG) { hardR = r; hardSoft = sft; } }
        if (sft <= EPS) {
          let lo = r - Math.sign(r) * STEP, hi = r;
          for (let i = 0; i < 8; i++) { const mid = (lo + hi) / 2; place(mid); if (hard() <= EPS && soft() <= EPS) hi = mid; else lo = mid; }
          res[0] = hi; res[1] = 0; res[2] = 0; return res;
        }
      }
    }
    if (hardR !== null) { res[0] = hardR; res[1] = 0; res[2] = hardSoft; return res; }
    res[0] = bestHR; res[1] = bestH; res[2] = 1; return res;
  };
  const res = _res;
  rollSearch(res);
  if (res[1] > EPS && n === 3) {
    // no roll keeps the elbows legal with this fold (typically a near-vertical reach, where rolling cannot raise
    // an elbow): search the second-elbow angle too, nearest to the preferred one first
    const [mn2, mx2] = lim.angles[1];
    const th0 = plan.th2, N = 24;
    let found = -1;
    for (let k = 1; k <= N && found < 0; k++) {
      for (let s2 = 0; s2 < 2 && found < 0; s2++) {
        const th = th0 + (s2 === 0 ? 1 : -1) * ((mx2 - mn2) * k) / N;
        if (th < mn2 || th > mx2 || feas3(lens[0], lens[1], lens[2], d, th, lim) < 0) continue;
        coords3(lens[0], lens[1], lens[2], d, th, plan);
        rollSearch(res);
        if (res[1] <= EPS) found = th;
      }
    }
    if (found >= 0) {
      // refine toward the preferred fold so the pose changes continuously as the limits come and go
      let lo = th0, hi = found;
      for (let i = 0; i < 7; i++) {
        const mid = (lo + hi) / 2;
        if (feas3(lens[0], lens[1], lens[2], d, mid, lim) >= 0) { coords3(lens[0], lens[1], lens[2], d, mid, plan); rollSearch(res); if (res[1] <= EPS) { hi = mid; continue; } }
        lo = mid;
      }
      coords3(lens[0], lens[1], lens[2], d, hi, plan); rollSearch(res);
    } else { coords3(lens[0], lens[1], lens[2], d, th0, plan); rollSearch(res); }
  }
  const roll = res[0];
  // ---- temporal coherence -----------------------------------------------------------------------------------
  // The search above is memoryless: when a limit comes or goes it can pick a bend plane (or a second-elbow fold)
  // far from last frame's, which teleports the elbows while the hand is still. So the SOLUTION is rate-limited:
  // last frame's bend-plane vector is carried by parallel transport onto the new root->target axis and turned
  // toward the wanted one by at most rollRate per frame; the fold angle likewise. Lengths stay exact; a limited
  // pose that is not yet clear of the floor / cone may turn up to 3x faster.
  _wd.copy(_w0).multiplyScalar(Math.cos(roll)).addScaledVector(_n, Math.sin(roll));
  const dtk = (state.dt || 1 / 60) * 60;
  let limited = false;
  if (state.init && state.w) {
    const th2Want = plan.th2;
    if (n === 3 && state.th2 != null) {
      const maxTh = (lim.foldRate || 4.5 * DEG) * dtk;
      let th = state.th2 + clamp(th2Want - state.th2, -maxTh, maxTh);
      if (Math.abs(th - th2Want) > 1e-5) {
        // stay feasible for this reach: walk from the limited fold toward the wanted one until it closes
        let ok = feas3(lens[0], lens[1], lens[2], d, th, lim) >= 0;
        for (let i = 1; i <= 8 && !ok; i++) { th = lerp(th, th2Want, i / 8); ok = feas3(lens[0], lens[1], lens[2], d, th, lim) >= 0; }
        if (!ok) th = th2Want;
        coords3(lens[0], lens[1], lens[2], d, th, plan);
        limited = Math.abs(th - th2Want) > 1e-5;
      }
    }
    // previous plane vector made perpendicular to the new axis
    _wp.copy(state.w).addScaledVector(_u, -state.w.dot(_u));
    if (_wp.lengthSq() > 1e-4) {
      _wp.normalize();
      const ang = Math.atan2(_a.crossVectors(_wp, _wd).dot(_u), _wp.dot(_wd)); // signed angle about u
      // rate cap: at most rollRate, and never more than ~0.17 m of elbow travel per 60 Hz frame
      let rPerp = 0.3; for (let i = 1; i < n; i++) rPerp = Math.max(rPerp, Math.abs(plan.p[(i - 1) * 2 + 1]));
      const maxR = Math.min(lim.rollRate || 8 * DEG, 0.14 / rPerp) * dtk;
      const turn = (a) => { const c = Math.cos(a), s2 = Math.sin(a); _b.crossVectors(_u, _wp); _w.copy(_wp).multiplyScalar(c).addScaledVector(_b, s2).normalize(); };
      const placeW = () => { for (let i = 1; i < n; i++) joints[i].copy(S).addScaledVector(_u, plan.p[(i - 1) * 2]).addScaledVector(_w, plan.p[(i - 1) * 2 + 1]); };
      if (Math.abs(ang) > maxR) {
        // which way round? the short way unless the limb would sweep through the body / floor / cone on it
        let dir = Math.sign(ang) || 1;
        if (state.turnDir) dir = state.turnDir;
        else if (Math.abs(ang) > 25 * DEG) {
          const pathCost = (total) => { let m = 0; const steps = Math.max(2, Math.ceil(Math.abs(total) / (20 * DEG))); for (let i = 1; i < steps; i++) { turn((total * i) / steps); placeW(); m = Math.max(m, hard() * 2 + soft()); } return m; };
          const cShort = pathCost(ang);
          if (cShort > 0.02) { const other = ang - Math.sign(ang) * 2 * Math.PI; if (pathCost(other) < cShort * 0.6) { dir = Math.sign(other); state.turnDir = dir; } }
        }
        turn(dir * maxR); placeW();
        if (hard() > EPS) { turn(dir * Math.min(dir === Math.sign(ang) ? Math.abs(ang) : Math.PI, maxR * 1.35)); }
        _wd.copy(_w); limited = true;
      } else state.turnDir = 0;
    }
  }
  if (limited && n >= 2) {
    // the floor is absolute: if the rate-limited plane leaves an elbow / knee under it, take the NEAREST plane
    // (searching outward from the limited one, toward the wanted side first) that clears it
    const placeD = () => { for (let i = 1; i < n; i++) joints[i].copy(S).addScaledVector(_u, plan.p[(i - 1) * 2]).addScaledVector(_w, plan.p[(i - 1) * 2 + 1]); };
    const under = () => { let c = 0; for (let i = 1; i < n; i++) if (joints[i].y < lim.jointMinY) c += lim.jointMinY - joints[i].y; return c; };
    _w.copy(_wd); placeD();
    const deep = under();
    if (deep > EPS) {
      // start from where the plane was before this frame's step (it was clear then): stay if that still clears,
      // otherwise the nearest clear plane on either side of it. Never hop across a blocked range toward the goal.
      _wp.copy(state.w).addScaledVector(_u, -state.w.dot(_u));
      if (_wp.lengthSq() < 1e-4) _wp.copy(_wd);
      _wp.normalize(); _b.crossVectors(_u, _wp);
      let found = false;
      for (let k = 0; k <= (deep > 0.08 ? 45 : 8) && !found; k++) for (let s2 = 0; s2 < (k ? 2 : 1) && !found; s2++) {
        const a = (s2 === 0 ? 1 : -1) * k * 3 * DEG;
        _w.copy(_wp).multiplyScalar(Math.cos(a)).addScaledVector(_b, Math.sin(a)).normalize(); placeD();
        if (under() <= EPS) { _wd.copy(_w); found = true; }
      }
    }
  }
  _w.copy(_wd);
  joints[0].copy(S);
  for (let i = 1; i < n; i++) joints[i].copy(S).addScaledVector(_u, plan.p[(i - 1) * 2]).addScaledVector(_w, plan.p[(i - 1) * 2 + 1]);
  joints[n].copy(_t);
  // ---- continuity guard -------------------------------------------------------------------------------------
  // Whatever the searches above decided (a limit coming or going, a fallback fold, a hop to the other clear plane,
  // a near-singular fold where a centimetre of reach swings the elbows half a metre), the middle joints may not
  // travel further in one frame than the chain's own ends did plus a fixed allowance. If they would, the pose is
  // re-picked from the neighbourhood of LAST frame's solution (fold angle x bend-plane angle, both warm-started):
  // the candidate that gets closest to the wanted pose without breaking the allowance wins. The floor and the
  // shoulder cone are costs here, not walls, so the limb never flickers between two legal planes.
  if (state.init && state.pj && !state.noGuard) {
    const dEnds = Math.max(S.distanceTo(state.pS), _t.distanceTo(state.pT));
    const allow = dEnds * 1.15 + (lim.jumpCap || 0.105) * Math.min(dtk, 2);
    let jump = 0; for (let i = 1; i < n; i++) jump = Math.max(jump, joints[i].distanceTo(state.pj[i]));
    if (jump > allow) {
      for (let i = 1; i < n; i++) _gw[i].copy(joints[i]); // the wanted pose
      const thWant = plan.th2;
      // previous plane vector carried onto the new axis
      _wp.copy(state.w).addScaledVector(_u, -state.w.dot(_u));
      if (_wp.lengthSq() < 1e-6) _wp.copy(_wd);
      _wp.normalize(); _b.crossVectors(_u, _wp);
      const [mn2, mx2] = n === 3 ? lim.angles[1] : [0, 0];
      const thPrev = n === 3 && state.th2 != null ? state.th2 : thWant;
      let bestC = 1e9, bestTh = thWant, bestA = 0, bestIsWant = true;
      const evalPose = () => {
        let jmp = 0, far = 0, fl = 0;
        for (let i = 1; i < n; i++) { jmp = Math.max(jmp, joints[i].distanceTo(state.pj[i])); far = Math.max(far, joints[i].distanceTo(_gw[i])); if (joints[i].y < lim.jointMinY) fl += lim.jointMinY - joints[i].y; }
        let cone = 0;
        if (lim.coneAxis) { _a.subVectors(joints[1], S).normalize(); const ang = acosS(_a.dot(lim.coneAxis)); if (ang > lim.coneAngle) cone = ang - lim.coneAngle; }
        return Math.max(0, jmp - allow) * 12 + far + fl * 2.5 + cone * 0.6;
      };
      const NT = n === 3 ? 6 : 0;
      for (let it = -NT; it <= NT; it++) {
        let th = thWant;
        if (n === 3) {
          th = clamp(thPrev + it * 2.5 * DEG * Math.min(dtk, 2), mn2, mx2);
          if (feas3(lens[0], lens[1], lens[2], d, th, lim) < 0) continue;
          coords3(lens[0], lens[1], lens[2], d, th, _plan2);
        } else { _plan2.p[0] = plan.p[0]; _plan2.p[1] = plan.p[1]; }
        let rP = 0.3; for (let i = 1; i < n; i++) rP = Math.max(rP, Math.abs(_plan2.p[(i - 1) * 2 + 1]));
        const da = Math.min(6 * DEG, (allow * 0.34) / rP);
        for (let ia = -5; ia <= 5; ia++) {
          const a = ia * da;
          _w.copy(_wp).multiplyScalar(Math.cos(a)).addScaledVector(_b, Math.sin(a));
          for (let i = 1; i < n; i++) joints[i].copy(S).addScaledVector(_u, _plan2.p[(i - 1) * 2]).addScaledVector(_w, _plan2.p[(i - 1) * 2 + 1]);
          const c = evalPose();
          if (c < bestC) { bestC = c; bestTh = th; bestA = a; bestIsWant = false; }
        }
      }
      if (!bestIsWant) {
        if (n === 3) coords3(lens[0], lens[1], lens[2], d, bestTh, plan);
        _w.copy(_wp).multiplyScalar(Math.cos(bestA)).addScaledVector(_b, Math.sin(bestA)).normalize();
        limited = true; state.guarded = (state.guarded || 0) + 1;
      } else _w.copy(_wd);
      for (let i = 1; i < n; i++) joints[i].copy(S).addScaledVector(_u, plan.p[(i - 1) * 2]).addScaledVector(_w, plan.p[(i - 1) * 2 + 1]);
    }
  }
  if (!state.pj) { state.pj = joints.map((j) => j.clone()); state.pS = new THREE.Vector3(); state.pT = new THREE.Vector3(); }
  const c0 = limited ? hard() : res[1];
  state.soft = res[2];
  state.roll = roll;
  state.th2 = plan.th2;
  if (state.debug) state.dbg = [plan.p[0], plan.p[1], plan.p[2], plan.p[3], d, d0];
  state.limited = limited;
  // remember the plane's convex side (w) and its normal (nrm = u x w) for segment orientation; nrm is the stable
  // roll reference: every segment of the chain lies in the plane, so it never becomes parallel to a segment
  state.w = (state.w || new THREE.Vector3()).copy(_w);
  // (the reference itself is carried from the previous frame by minimal rotation onto the new axis and may turn at most
  // 20 deg per 60 Hz frame toward the new plane normal: a near-straight or fully folded chain, whose plane is
  // ill-defined, can therefore never roll its segments 180 deg in one frame)
  _a.crossVectors(_u, _w).normalize();
  if (state.nrm && state.init) {
    _b.copy(state.nrm).addScaledVector(_u, -state.nrm.dot(_u));
    if (_b.lengthSq() > 1e-6) {
      _b.normalize();
      const ang = Math.acos(clamp(_b.dot(_a), -1, 1)), maxA = 20 * DEG * Math.min(dtk, 2);
      if (ang > maxA) { // slerp from the carried reference toward the new normal, about the chain axis
        const sgn = _wp.crossVectors(_b, _a).dot(_u) >= 0 ? 1 : -1, c = Math.cos(maxA), sn = Math.sin(maxA) * sgn;
        _wp.crossVectors(_u, _b); _a.copy(_b).multiplyScalar(c).addScaledVector(_wp, sn).normalize();
      }
    }
  }
  state.nrm = (state.nrm || new THREE.Vector3()).copy(_a);
  state.init = true;
  // exact lengths (kills float drift): rebuild forward along the solved directions
  for (let i = 1; i <= n; i++) {
    _a.subVectors(joints[i], joints[i - 1]).normalize();
    joints[i].copy(joints[i - 1]).addScaledVector(_a, lens[i - 1]);
  }
  for (let i = 0; i <= n; i++) state.pj[i].copy(joints[i]);
  state.pS.copy(S); state.pT.copy(joints[n]);
  state.reachErr = joints[n].distanceTo(T);
  state.residual = c0 > 1e-4 ? c0 : 0;
  return state;
}

// Interior angle (rad) at joint i of a joint list.
export function interiorAngle(joints, i) {
  _a.subVectors(joints[i - 1], joints[i]).normalize();
  _b.subVectors(joints[i + 1], joints[i]).normalize();
  return acosS(_a.dot(_b));
}

// Two rigid lumbar links between two anchors: returns the middle joint (bends toward `up`).
export function solveTwoLink(mid, A, B, up, len) {
  _u.subVectors(B, A);
  const d = _u.length();
  _u.multiplyScalar(1 / (d || 1));
  const h = Math.sqrt(Math.max(len * len - (d * d) / 4, 0));
  _w.copy(up).addScaledVector(_u, -up.dot(_u));
  if (_w.lengthSq() < 1e-8) _w.set(0, 1, 0);
  _w.normalize();
  return mid.copy(A).addScaledVector(_u, d / 2).addScaledVector(_w, h);
}
