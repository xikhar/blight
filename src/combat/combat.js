// Player combat state: vitals (HP, stamina with overdraw, flasks), taking hits (i-frames, guard arc, perfect guard,
// guard break, hit tiers, anti-stunlock), the swept blade capsule, lock-on and the death / respawn timeline.
// The controller calls pre() / post() from its fixed step; main.js calls frame() once per rendered frame.
import * as THREE from 'three';
import { VITALS, INPUT, ACTIONS, HURT, WEAPON, CRIT, LOCK, CAMERA, DEATH } from './tuning.js';
import { events } from './events.js';

// ?god in the address: infinite health. Read straight from the URL so it works in release builds too, where every
// other URL switch is locked.
const GOD = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('god');
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const angleDelta = (a, b) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};

/** Closest points of segments p1-q1 and p2-q2 (Ericson 5.1.9). Returns the squared distance; c1 / c2 receive the points. */
export function closestSegments(p1, q1, p2, q2, c1, c2) {
  const d1 = _a.subVectors(q1, p1);
  const d2 = _b.subVectors(q2, p2);
  const r = _c.subVectors(p1, p2);
  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);
  let s;
  let t;
  if (a <= 1e-9 && e <= 1e-9) {
    s = t = 0;
  } else if (a <= 1e-9) {
    s = 0;
    t = Math.min(Math.max(f / e, 0), 1);
  } else {
    const c = d1.dot(r);
    if (e <= 1e-9) {
      t = 0;
      s = Math.min(Math.max(-c / a, 0), 1);
    } else {
      const b = d1.dot(d2);
      const den = a * e - b * b;
      s = den > 1e-9 ? Math.min(Math.max((b * f - c * e) / den, 0), 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.min(Math.max(-c / a, 0), 1);
      } else if (t > 1) {
        t = 1;
        s = Math.min(Math.max((b - c) / a, 0), 1);
      }
    }
  }
  c1.copy(p1).addScaledVector(d1, s);
  c2.copy(p2).addScaledVector(d2, t);
  return c1.distanceToSquared(c2);
}

export function createCombat({ controller, targets, cameraRig, model, pelvis, occluders = () => [], spawn, onRespawn = null }) {
  const c = controller;
  let sword = null;
  model.traverse((o) => {
    if (o.isMesh && o.name === 'Sword') sword = o;
  });
  let baseL = null;
  let tipL = null;
  if (sword) {
    if (!sword.geometry.boundingBox) sword.geometry.computeBoundingBox();
    const bb = sword.geometry.boundingBox;
    const cx = (bb.min.x + bb.max.x) / 2;
    const cy = (bb.min.y + bb.max.y) / 2;
    baseL = new THREE.Vector3(cx, cy, WEAPON.base);
    tipL = new THREE.Vector3(cx, cy, bb.min.z + WEAPON.tipInset);
  }
  const ray = new THREE.Raycaster();
  const scripted = []; // pending scripted hits: { at (clock), hit }
  const caps = [];

  const C = {
    hp: VITALS.hp,
    maxHp: VITALS.hp,
    stamina: VITALS.stamina,
    maxStamina: VITALS.stamina,
    flasks: VITALS.flasks,
    maxFlasks: VITALS.flasks,
    regenAt: 0, // controller clock at which stamina regen resumes
    refusedAt: -1e9,
    hpGhost: VITALS.hp, // delayed-damage bar
    lastDamageAt: -1e9,
    invulnUntil: -1e9,
    hitsInRow: 0,
    targets,
    lock: null,
    lockPoint: new THREE.Vector3(),
    camAim: new THREE.Vector3(), // what the lock camera frames: the lock point, or the target's low point up close
    lowRest: null, // resting height of the locked target's low point (airborne test)
    lockPointIndex: 0,
    lostSight: 0,
    blade: { base: new THREE.Vector3(), tip: new THREE.Vector3(), prevBase: new THREE.Vector3(), prevTip: new THREE.Vector3(), valid: false, active: false },
    lastHit: null, // { target, damage, action, point, t } (tests / debug)
    hits: 0,
    worldScale: 1, // main.js multiplies the frame dt by this (death slow-motion)
    deathT: -1, // seconds since death (real time), -1 alive
    respawns: 0,
    hurt: { a: new THREE.Vector3(), b: new THREE.Vector3(), r: HURT.capsule.radius },
    results: [], // outcome of the last scripted / received hits (tests)

    // ---------------------------------------------------------------- stamina / flasks
    /** Pay for an action. Refused (false) at stamina <= 0 unless `force`; may overdraw down to VITALS.staminaFloor. */
    spend(cost, id, force = false) {
      if (C.stamina <= 0 && !force) {
        C.refusedAt = c.clock;
        events.emit('refused', { action: id });
        return false;
      }
      C.stamina = Math.max(C.stamina - cost, VITALS.staminaFloor);
      C.regenAt = c.clock + VITALS.regenDelay / 1000;
      if (C.stamina <= 0) events.emit('staminaEmpty', {});
      return true;
    },
    drain(amount) {
      const was = C.stamina;
      C.stamina = Math.max(C.stamina - amount, VITALS.staminaFloor);
      C.regenAt = c.clock + VITALS.regenDelay / 1000;
      if (was > 0 && C.stamina <= 0) events.emit('staminaEmpty', {});
    },
    useFlask() {
      if (C.flasks <= 0) {
        events.emit('flaskEmpty', {});
        return false;
      }
      C.flasks--;
      return true;
    },
    healTick(def, msPrev, ms) {
      const f = (x) => Math.min(Math.max((x - def.from) / def.over, 0), 1);
      const amount = VITALS.flaskHeal * (f(ms) - f(msPrev));
      if (amount <= 0) return;
      C.hp = Math.min(C.hp + amount, C.maxHp);
      if (C.hpGhost < C.hp) C.hpGhost = C.hp;
      if (f(ms) >= 1 && f(msPrev) < 1) events.emit('heal', { amount: VITALS.flaskHeal, hp: C.hp, flasks: C.flasks });
    },
    onPlayerAction() {
      C.hitsInRow = 0;
    },

    // ---------------------------------------------------------------- lock-on
    /** Bearing (yaw) from p to the locked target, or null. */
    lockBearing(p) {
      const t = C.lock;
      if (!t) return null;
      const dx = t.position.x - p.x;
      const dz = t.position.z - p.z;
      if (dx * dx + dz * dz < 1e-6) return null;
      return Math.atan2(dx, dz);
    },
    _sight(from, to) {
      const occ = occluders();
      if (!occ.length) return true;
      _a.subVectors(to, from);
      const dist = _a.length();
      if (dist < 0.3) return true;
      ray.set(from, _a.divideScalar(dist));
      ray.far = dist - 0.2;
      return ray.intersectObjects(occ, false).length === 0;
    },
    _candidates() {
      const p = c.root.position;
      const fx = -Math.sin(cameraRig.yaw);
      const fz = -Math.cos(cameraRig.yaw);
      const eye = _p1.set(p.x, 1.4, p.z);
      const out = [];
      for (const t of targets.list) {
        if (!t.alive || !t.lockPoints?.length) continue;
        t.lockPoints[0].get(_p2);
        const dx = _p2.x - cameraRig.camera.position.x;
        const dz = _p2.z - cameraRig.camera.position.z;
        const dist = Math.sqrt((t.position.x - p.x) * (t.position.x - p.x) + (t.position.z - p.z) * (t.position.z - p.z));
        if (dist > LOCK.acquire) continue;
        const l = Math.sqrt(dx * dx + dz * dz) || 1;
        const cos = (dx * fx + dz * fz) / l;
        const ang = Math.acos(Math.min(Math.max(cos, -1), 1));
        const side = dx * fz - dz * fx; // > 0: to the left on screen
        if (ang > (LOCK.cone * Math.PI) / 180) continue;
        if (!C._sight(eye, _p2)) continue;
        out.push({ t, ang, signed: side >= 0 ? -ang : ang, dist });
      }
      return out;
    },
    acquire() {
      const list = C._candidates().sort((a, b) => a.ang - b.ang);
      if (!list.length) return false;
      C._setLock(list[0].t);
      return true;
    },
    _setLock(t) {
      C.lock = t;
      C.lockPointIndex = 0;
      C.lostSight = 0;
      t.lockPoints[0].get(C.lockPoint);
      C.camAim.copy(C.lockPoint);
      C.lowRest = null;
      events.emit('lockOn', { target: t });
    },
    unlock(reason = 'toggle') {
      if (!C.lock) return;
      C.lock = null;
      events.emit('lockOff', { reason });
    },
    toggleLock() {
      if (C.lock) {
        C.unlock('toggle');
        return false;
      }
      return C.acquire();
    },
    /** Next target to the right (dir > 0) or left of the current one on screen; next lock point if it is the only target. */
    cycleLock(dir = 1) {
      if (!C.lock) return C.acquire();
      const list = C._candidates().sort((a, b) => a.signed - b.signed);
      const others = list.filter((x) => x.t !== C.lock);
      if (!others.length) {
        // one big target: a flick switches core <-> head (its `low` point is the camera's own, up close)
        const pts = C.lock.lockPoints;
        const pick = pts.map((p, i) => i).filter((i) => pts[i].name !== 'low');
        const n = pick.length;
        if (n > 1) C.lockPointIndex = pick[(Math.max(pick.indexOf(C.lockPointIndex), 0) + (dir > 0 ? 1 : n - 1)) % n];
        return n > 1;
      }
      const i = list.findIndex((x) => x.t === C.lock);
      const next = i < 0 ? others[0] : list[(i + (dir > 0 ? 1 : list.length - 1)) % list.length];
      C._setLock(next.t === C.lock ? others[0].t : next.t);
      return true;
    },
    /** A stance-broken target in front of the knight, within reach of the riposte. */
    criticalTarget() {
      const p = c.root.position;
      for (const t of targets.list) {
        if (!t.alive || !(t.stanceBroken > 0)) continue;
        const dx = t.position.x - p.x;
        const dz = t.position.z - p.z;
        if (Math.sqrt(dx * dx + dz * dz) > CRIT.range + (t.radius || 0)) continue;
        if (Math.abs(angleDelta(c.yaw, Math.atan2(dx, dz))) > (CRIT.angle * Math.PI) / 180) continue;
        return t;
      }
      return null;
    },

    // ---------------------------------------------------------------- taking hits
    /**
     * A hit on the knight. { damage, stamina (stamina damage if blocked; default = damage), tier: 'short' | 'moderate'
     * | 'knockdown', from: Vector3 (attacker position; default: straight ahead), unblockable, source: target, ignoreIframes }
     * Returns 'iframe' | 'parry' | 'block' | 'guardBreak' | 'hit' | 'death' | 'dead'.
     */
    receiveHit(hit) {
      const res = C._receive(hit);
      C.results.push({ result: res, t: c.clock, hp: C.hp, stamina: C.stamina });
      if (C.results.length > 50) C.results.shift();
      return res;
    },
    _receive(hit) {
      if (c.dead) return 'dead';
      const p = c.root.position;
      const from = hit.from || _d.set(p.x + Math.sin(c.yaw) * 1.5, 0, p.z + Math.cos(c.yaw) * 1.5);
      if (!hit.ignoreIframes && (c.invuln || c.clock < C.invulnUntil)) {
        events.emit('dodge', { from: from.clone() });
        return 'iframe';
      }
      const point = _p1.set(p.x, 1.2, p.z).lerp(_p2.set(from.x, 1.2, from.z), 0.25).clone();
      // guard: a frontal arc, counted from INPUT.guardStartup after the press; the first INPUT.parryWindow ms are a perfect guard
      const off = Math.abs(angleDelta(c.yaw, Math.atan2(from.x - p.x, from.z - p.z)));
      if (c.blocking && !hit.unblockable && off <= ((VITALS.guardArc / 2) * Math.PI) / 180) {
        const age = (c.clock - c.guardSince) * 1000;
        const win = c.guardSpam ? INPUT.parryWindowSpam : INPUT.parryWindow;
        if (age <= win) {
          c._enter('parry');
          c.hitstop = HURT.parryHitstop / 1000;
          C.shake('parry');
          C.lastBlockedAt = c.lastBlockedAt = c.clock;
          if (hit.source) targets.damage(hit.source, { damage: 0, stance: HURT.parryStance, point, dir: _a.subVectors(from, p).normalize().clone(), action: 'parry' });
          events.emit('parry', { point, from: from.clone() });
          events.emit('hitstop', { ms: HURT.parryHitstop });
          return 'parry';
        }
        if (age >= INPUT.guardStartup) {
          const cost = (hit.stamina ?? hit.damage) * VITALS.guardStaminaFactor;
          C.stamina = Math.max(C.stamina - cost, VITALS.staminaFloor);
          C.shake('block');
          if (C.stamina <= 0) {
            C.regenAt = c.clock + VITALS.regenDelayGuardBreak / 1000;
            c.buffer = null;
            c._enter('guardBreak', { from });
            events.emit('guardBreak', {});
            return 'guardBreak';
          }
          C.regenAt = c.clock + VITALS.regenDelay / 1000;
          c.lastBlockedAt = c.clock;
          c.recoilUntil = c.clock + HURT.blockRecoil / 1000;
          c.kickBack(0.4, 1);
          events.emit('block', { point, from: from.clone(), staminaLeft: C.stamina });
          return 'block';
        }
      }
      // damage
      let dmg = hit.damage;
      if (c.oneShot?.def.vulnerable) dmg *= VITALS.guardBreakVulnerable;
      C.hp = GOD ? C.maxHp : Math.max(C.hp - dmg, 0); // ?god: hits still land and stagger, health never drops
      C.lastDamageAt = c.clock;
      c.buffer = null;
      const tier = HURT[hit.tier] ? hit.tier : 'short';
      c.hitstop = HURT[tier].hitstop / 1000;
      C.shake(HURT[tier].shake);
      c.kickBack(1, (C.kickSide = -(C.kickSide || 1)));
      events.emit('playerHit', { damage: dmg, tier, from: from.clone(), hp: C.hp, point });
      events.emit('hitstop', { ms: HURT[tier].hitstop });
      if (C.hp <= 0) {
        C._die();
        return 'death';
      }
      if (++C.hitsInRow >= VITALS.antiStunHits) {
        C.hitsInRow = 0;
        C.invulnUntil = c.clock + VITALS.antiStunInvuln / 1000;
      }
      c._enter(HURT[tier].action, { from });
      return 'hit';
    },
    /** Tests / debug: a hit that lands `delay` ms from now (default from straight ahead, 1.5 m). */
    scriptHit({ delay = 0, ...hit } = {}) {
      if (delay <= 0) return C.receiveHit(hit);
      scripted.push({ at: c.clock + delay / 1000, hit });
      return 'scheduled';
    },
    kill() {
      if (c.dead) return;
      if (GOD) return; // ?god: nothing kills him (falls, grabs, test kill)
      C.hp = 0;
      C.lastDamageAt = c.clock;
      C._die();
    },
    _die() {
      c.dead = true;
      c.buffer = null;
      c._enter('death');
      C.unlock('death');
      C.deathT = 0;
      events.emit('death', {});
    },
    respawn() {
      C.hp = C.maxHp;
      C.hpGhost = C.maxHp;
      C.stamina = C.maxStamina;
      C.flasks = C.maxFlasks;
      C.invulnUntil = -1e9;
      C.hitsInRow = 0;
      C.regenAt = 0;
      scripted.length = 0;
      C.unlock('respawn');
      targets.resetAll();
      const s = spawn();
      if (onRespawn) onRespawn(s);
      else c.respawn(s.pos[0], s.pos[2], s.yaw || 0);
      C.respawns++;
      events.emit('respawn', {});
    },
    shake(kind) {
      const k = CAMERA.shake[kind];
      if (!k) return;
      cameraRig.shake?.(k.angle, k.time);
      events.emit('shake', { kind });
    },

    // ---------------------------------------------------------------- per fixed step
    /** Before the controller's own step: stamina regen, scripted hits, targets, lock upkeep. H = real step seconds. */
    pre(H) {
      // stamina: nothing while sprinting / rolling / attacking, slower behind the shield
      const os = c.oneShot;
      // (an action counts until it hands control back at its moveAt, not until its clip has played out)
      const busy = c.sprinting || (os && (os.def.kind === 'attack' || os.def.kind === 'roll' || os.def.kind === 'jump') && os.t * 1000 < os.def.moveAt);
      const regenAt = Math.max(C.regenAt, c.handBackAt + VITALS.regenAfterAction / 1000);
      if (!busy && c.clock >= regenAt && C.stamina < C.maxStamina && !c.dead) {
        C.stamina = Math.min(C.stamina + VITALS.regen * (c.blocking ? VITALS.regenGuardFactor : 1) * H, C.maxStamina);
      }
      // ghost bar: holds 0.8 s after the last damage, then drains
      if (C.hpGhost > C.hp && c.clock - C.lastDamageAt > 0.8) C.hpGhost = Math.max(C.hpGhost - C.maxHp * 1.2 * H, C.hp);
      if (C.hpGhost < C.hp) C.hpGhost = C.hp;
      for (let i = scripted.length - 1; i >= 0; i--) {
        if (c.clock >= scripted[i].at) {
          const s = scripted.splice(i, 1)[0];
          C.receiveHit(s.hit);
        }
      }
      targets.update(H);
      // a boss that is up and near: the unlocked camera takes its fight framing
      {
        const p = c.root.position;
        let fight = false;
        for (const b of targets.list) {
          if (b.kind !== 'boss' || !b.alive || c.dead) continue;
          if ((b.position.x - p.x) ** 2 + (b.position.z - p.z) ** 2 > 40 * 40) continue;
          if (b.capsules(caps).length) fight = true;
        }
        cameraRig.fight = fight;
      }
      // lock upkeep
      const t = C.lock;
      if (!t) cameraRig.lockAim = null;
      if (t) {
        const p = c.root.position;
        const lp = t.lockPoints[Math.min(C.lockPointIndex, t.lockPoints.length - 1)];
        lp.get(_p2);
        C.lockPoint.lerp(_p2, 1 - Math.exp(-2 * Math.PI * 10 * H)); // 10 Hz low-pass
        // camera aim (doc 2.8): up close the view frames the low point so it does not pitch into the sky; a low point
        // well above its resting height = the target is in the air (the boom gets longer)
        {
          const L = CAMERA.lock;
          const low = t.lockPoints.find((q) => q.name === 'low');
          const ds = Math.sqrt((t.position.x - p.x) * (t.position.x - p.x) + (t.position.z - p.z) * (t.position.z - p.z));
          let wide = t.camera?.wide ? 1 : 0;
          _c.copy(_p2);
          if (low) {
            low.get(_d);
            if (C.lowRest === null || _d.y < C.lowRest) C.lowRest = _d.y;
            else C.lowRest += (_d.y - C.lowRest) * (1 - Math.exp(-0.15 * H)); // drifts to the current stance over seconds
            if (_d.y - C.lowRest > L.airborneLift) wide = 1;
            const close = Math.min(Math.max((L.closeBand + 0.8 - ds) / 0.8, 0), 1);
            _c.lerp(_d, close);
          }
          C.camAim.lerp(_c, 1 - Math.exp(-2 * Math.PI * 4 * H));
          cameraRig.lockAim = C.camAim;
          cameraRig.lockWide = wide;
          cameraRig.lockUnder = Math.min(Math.max((L.underBand + 0.6 - ds) / 0.6, 0), 1);
        }
        const dist = Math.sqrt((t.position.x - p.x) * (t.position.x - p.x) + (t.position.z - p.z) * (t.position.z - p.z));
        if (!t.alive) C.unlock('targetDeath');
        else if (dist > LOCK.breakDistance && !t.noBreak) C.unlock('distance');
        else {
          C.lostSight = C._sight(_p1.set(p.x, 1.4, p.z), _p2) ? 0 : C.lostSight + H * 1000;
          if (C.lostSight > LOCK.lostSight && !t.noBreak) C.unlock('sight');
        }
      }
    },
    /** Keep the knight out of target bodies (called from the controller's collide hook). */
    resolveBodies(p, radius = 0.38) {
      let moved = false;
      for (const t of targets.list) {
        if (!t.alive || !(t.radius > 0)) continue;
        const dx = p.x - t.position.x;
        const dz = p.z - t.position.z;
        const rr = t.radius + radius;
        const d2 = dx * dx + dz * dz;
        if (d2 < rr * rr) {
          const d = Math.sqrt(d2) || 1e-4;
          p.x = t.position.x + (dx / d) * rr;
          p.z = t.position.z + (dz / d) * rr;
          moved = true;
        }
      }
      return moved;
    },
    /** After the pose of this step is final: the blade sweep. */
    post() {
      // hurt capsule: upright over the root, dropped to the pelvis while the body is low (roll, knockdown)
      const p = c.root.position;
      let top = HURT.capsule.height;
      if (pelvis) top = Math.min(top, Math.max(_a.setFromMatrixPosition(pelvis.matrixWorld).y - p.y + 0.75, 0.8));
      C.hurt.a.set(p.x, p.y + C.hurt.r, p.z);
      C.hurt.b.set(p.x, p.y + top - C.hurt.r, p.z);
      if (!sword) return;
      const B = C.blade;
      B.prevBase.copy(B.base);
      B.prevTip.copy(B.tip);
      sword.updateWorldMatrix(true, false);
      B.base.copy(baseL).applyMatrix4(sword.matrixWorld);
      B.tip.copy(tipL).applyMatrix4(sword.matrixWorld);
      const os = c.oneShot;
      B.active = !!os?.active;
      if (!B.valid) {
        B.valid = true;
        return;
      }
      if (!os || !os.active) return;
      const def = os.def;
      const travel = B.tip.distanceTo(B.prevTip);
      const n = Math.min(Math.max(Math.ceil(travel / WEAPON.substep), 1), 16);
      for (const t of targets.list) {
        if (!t.alive || os.hitSet.has(t)) continue;
        // broad phase
        const reach = 2.6 + (t.radius || 0.5) + (t.reach || 0);
        if (Math.sqrt((t.position.x - p.x) * (t.position.x - p.x) + (t.position.z - p.z) * (t.position.z - p.z)) > reach + 3) continue;
        const list = t.capsules(caps);
        let best = null;
        for (let i = 1; i <= n && !best; i++) {
          const k = i / n;
          const b = _p1.lerpVectors(B.prevBase, B.base, k);
          const tp = _p2.lerpVectors(B.prevTip, B.tip, k);
          // of everything the blade touches at this sub-step, the capsule met nearest the hilt is the one struck
          // (an arm in front of the ribcage takes the cut, not the ribcage behind it)
          let bestS = 1e9;
          for (const cap of list) {
            const d2 = closestSegments(b, tp, cap.a, cap.b, _c, _d);
            const rr = WEAPON.radius + cap.r;
            if (d2 <= rr * rr) {
              const d = Math.sqrt(d2);
              // where the blade enters the capsule, measured from the hilt
              const s = Math.max(_c.distanceTo(b) - Math.sqrt(Math.max(rr * rr - d2, 0)), 0);
              if (s >= bestS) continue;
              bestS = s;
              // contact on the capsule's surface, toward the blade
              // (always on the surface, also when the blade is already inside a big capsule at its first active step)
              const point = d > 1e-3 ? _d.clone().addScaledVector(_c.clone().sub(_d), cap.r / d) : _d.clone().addScaledVector(_c.subVectors(b, _d).normalize(), cap.r);
              best = { cap, point };
            }
          }
        }
        if (!best) continue;
        os.hitSet.add(t);
        const ch = def.charge && os.charge > 0 ? os.charge : 0;
        const lerp = (a, b2) => a + ((b2 ?? a) - a) * ch;
        const hit = {
          action: os.id,
          damage: lerp(def.damage, def.charge?.damage),
          stance: lerp(def.stance, def.charge?.stance),
          critical: !!def.critical,
          point: best.point,
          part: best.cap.part,
          dir: _a.subVectors(B.tip, B.prevTip).normalize().clone(),
          charge: ch,
        };
        const res = targets.damage(t, hit);
        // hitstop on confirmed damage only, never stacked
        const stop = res.killed ? 300 : ch > 0.5 ? def.charge.hitstop : def.hitstop;
        if (c.hitstop <= 0) c.hitstop = stop / 1000;
        t.hitstop = stop / 1000;
        C.shake(ch > 0.5 ? def.charge.shake : def.shake);
        C.hits++;
        C.lastHit = { target: t.id, damage: res.damage, action: os.id, t: c.clock, ms: Math.round(os.t * 1000), part: hit.part, point: hit.point.toArray(), base: hit.damage, limb: !!best.cap.limb, surface: +(Math.sqrt(closestSegments(hit.point, hit.point, best.cap.a, best.cap.b, _c, _d)) - best.cap.r).toFixed(3), killed: res.killed, charge: ch };
        events.emit('hit', { ...hit, target: t, normal: _b.copy(hit.dir).negate().clone(), damage: res.damage, counter: res.counter, killed: res.killed, stanceBroken: res.stanceBroken });
        events.emit('hitstop', { ms: stop });
      }
    },

    // ---------------------------------------------------------------- per rendered frame (real seconds)
    frame(dtReal) {
      if (C.deathT < 0) {
        C.worldScale = 1;
        return;
      }
      const t0 = C.deathT;
      C.deathT += dtReal;
      const t = C.deathT;
      C.worldScale = t < DEATH.slowmo.time ? DEATH.slowmo.scale : 1;
      if (t0 < DEATH.resetAt && t >= DEATH.resetAt) {
        c.frozen = true;
        C.respawn();
      }
      if (t >= DEATH.controlAt) {
        c.frozen = false;
        C.deathT = -1;
      }
    },
    snapshot() {
      const os = c.oneShot;
      return {
        hp: +C.hp.toFixed(1),
        stamina: +C.stamina.toFixed(1),
        flasks: C.flasks,
        lock: C.lock ? C.lock.id : null,
        dead: c.dead,
        invuln: c.invuln || c.clock < C.invulnUntil,
        blocking: c.blocking,
        guardAge: c.blocking ? Math.round((c.clock - c.guardSince) * 1000) : null,
        action: os ? os.id : null,
        ms: os ? Math.round(os.t * 1000) : null,
        active: !!os?.active,
        hits: C.hits,
        lastHit: C.lastHit,
        deathT: C.deathT,
        respawns: C.respawns,
        clock: +c.clock.toFixed(3),
      };
    },
  };
  return C;
}

export { ACTIONS };
