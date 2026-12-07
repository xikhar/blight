// Keyboard + mouse -> controller commands, plus the orbit / lock-on camera rig.
import * as THREE from 'three';
import { DEBUG } from './build.js';
import { CAMERA, INPUT } from './combat/tuning.js';

const angleDelta = (a, b) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};
// smooth value noise in [-1, 1], one new value every unit of x
const hash = (n) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
};
const noise = (x, seed) => {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i + seed) * (1 - u) + hash(i + 1 + seed) * u;
};

export class CameraRig {
  constructor(camera, cfg) {
    this.camera = camera;
    this.cfg = cfg;
    this.yaw = cfg.yaw;
    this.pitch = cfg.pitch;
    this.distance = cfg.distance;
    this.target = new THREE.Vector3(0, cfg.height, 0);
    this._dist = cfg.distance;
    this.height = cfg.height; // look-at height above the followed point (lowered while the character lies dead)
    this.occluders = []; // meshes the camera must not hide behind / inside
    this._ray = new THREE.Raycaster();
    this._dir = new THREE.Vector3();
    this._clip = Infinity;
    this._see = 0; // 0..1: how much of whatever still stands between camera and character must be dithered away
    this._lift = 0;
    // ---- combat camera (docs/soulslike_design.md 1.8 / 2.8)
    this.lockPoint = null; // THREE.Vector3 (filtered lock point) while locked on, else null
    this.lockPos = null; // the target's feet
    this.lockScale = 1; // boom factor of the locked target (1 = boss size)
    this.lockAim = null; // point the camera frames (set by combat: the lock point, or the target's low point up close)
    this.lockWide = 0; // 0..1: the target is airborne / winding up something hall-wide: the boom gets CAMERA.lock.wide m more
    this.lockUnder = 0; // 0..1: the knight stands under the target: wider lens
    this.fight = false; // a boss is up: the unlocked camera sits further back with a wider lens
    this._fightAmt = 0;
    this._wide = 0;
    this._under = 0;
    this._wallPitch = 0; // extra pitch while a wall shortens the boom
    this.sprint = false;
    this._lockAmt = 0; // 0..1 blend of the look-at toward the lock point
    this._sprintAmt = 0;
    this._look = new THREE.Vector3();
    this._fov = camera.fov;
    this.baseFov = cfg.fov;
    this.trauma = 0;
    this._traumaDecay = 1;
    this._shakeT = 0;
    this.shakeScale = CAMERA.shake.scale; // option slider 0..1
    this.onFlick = null; // (dir) => void: a fast horizontal mouse flick while locked
    this._flick = [];
  }

  /** `sens` scales the drag sensitivity (pointer-lock mouse look passes its own, lower, radians-per-count factor). */
  orbit(dx, dy, sens = 1) {
    if (this.lockPoint) {
      // locked: the mouse never breaks the lock; a flick switches the target
      const now = performance.now();
      this._flick.push({ t: now, dx });
      while (this._flick.length && now - this._flick[0].t > INPUT.flick.ms) this._flick.shift();
      const sum = this._flick.reduce((s, f) => s + f.dx, 0);
      if (Math.abs(sum) > INPUT.flick.px) {
        this._flick.length = 0;
        this.onFlick?.(Math.sign(sum));
      }
      return;
    }
    this.yaw -= dx * 0.0055 * sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.0045 * sens, -0.25, 1.35);
  }

  zoom(delta) {
    this.distance = THREE.MathUtils.clamp(this.distance * Math.exp(delta * 0.0012), this.cfg.minDistance, this.cfg.maxDistance);
  }

  /** Trauma shake, rotation only: `angle` degrees at the peak, gone after `time` seconds. */
  shake(angle, time) {
    const t = Math.sqrt(Math.min(angle / CAMERA.shake.maxAngle, 1));
    if (t >= this.trauma) {
      this.trauma = t;
      this._traumaDecay = t / Math.max(time, 0.02);
    }
  }

  update(dt, followPos, snap = false) {
    const L = CAMERA.lock;
    const F = CAMERA.fight;
    const locked = !!this.lockPoint;
    const k = snap ? 1 : 1 - Math.exp(-10 * dt);
    const ease = (rate) => (snap ? 1 : 1 - Math.exp(-rate * dt));
    this._lockAmt += ((locked ? 1 : 0) - this._lockAmt) * ease(6);
    this._fightAmt += ((this.fight || locked ? 1 : 0) - this._fightAmt) * ease(3);
    this._wide += ((locked ? this.lockWide : 0) - this._wide) * ease(4);
    this._under += ((locked ? this.lockUnder : 0) - this._under) * ease(4);
    this._sprintAmt += ((this.sprint && !locked ? 1 : 0) - this._sprintAmt) * (snap ? 1 : 1 - Math.exp(-dt / (CAMERA.sprint.ease * 0.4)));
    // unlocked: the exploration boom, eased to the fight boom / lens while a boss is up
    const fa = this.fight && !locked ? this._fightAmt : 0;
    let wantDist = this.distance + (Math.max(F.distance, this.distance) - this.distance) * fa + CAMERA.sprint.distance * this._sprintAmt;
    let wantFov = this.baseFov + (F.fov - this.baseFov) * fa + CAMERA.sprint.fov * this._sprintAmt;
    let distK = snap ? 1 : 1 - Math.exp(-(fa > 0.01 ? L.lambdaDist : 12) * dt);
    const pivotH = this.height + (L.pivot - this.cfg.height) * Math.max(this._lockAmt, fa) * (this.height / this.cfg.height);
    if (locked) {
      // yaw from the target -> knight line (the camera sits behind him), pitch from the framed point's height
      const aim = this.lockAim || this.lockPoint;
      const dx = followPos.x - this.lockPos.x;
      const dz = followPos.z - this.lockPos.z;
      const s = Math.sqrt(dx * dx + dz * dz);
      const a = ease(L.lambda);
      if (s > L.minS) this.yaw += angleDelta(this.yaw, Math.atan2(dx, dz)) * a;
      const pitchWant = THREE.MathUtils.clamp(L.pitchBase + L.pitchGain * THREE.MathUtils.radToDeg(Math.atan2(aim.y - (followPos.y + L.pivot), Math.max(s, L.minS))), L.pitchMin, L.pitchMax);
      this.pitch += (THREE.MathUtils.degToRad(pitchWant) - this.pitch) * a;
      const near = THREE.MathUtils.clamp((L.sFar - s) / (L.sFar - L.sNear), 0, 1);
      wantDist = Math.min((L.distFar + (L.distNear - L.distFar) * near) * this.lockScale + L.wide * this._wide, Math.max(L.distCap * this.lockScale, L.distFar * this.lockScale));
      wantFov = L.fov + L.fovUnder * this._under;
      distK = ease(L.lambdaDist);
    }
    // pivot: above the knight, shifted to the right shoulder while locked
    const sh = L.shoulder * this._lockAmt;
    const px = followPos.x + Math.cos(this.yaw) * sh;
    const pz = followPos.z - Math.sin(this.yaw) * sh;
    this.target.x += (px - this.target.x) * k;
    this.target.y += (followPos.y + pivotH - this.target.y) * k;
    this.target.z += (pz - this.target.z) * k;
    this._dist += (wantDist - this._dist) * distK;
    this._fov += (wantFov - this._fov) * (snap ? 1 : 1 - Math.exp(-5 * dt));
    const cam = this.camera;
    if (Math.abs(cam.fov - this._fov) > 0.01) {
      cam.fov = this._fov;
      cam.updateProjectionMatrix();
    }
    // occlusion. Exploration: pull the camera in front of anything between it and the character (eased back out).
    // Fight (doc 2.8): piers are dithered away instead of pulling the camera in; a wall shortens the boom no further
    // than F.wallMin and the pitch rises instead, so the camera slides up the wall; everything is damped, nothing snaps.
    let dist = this._dist;
    let blocked = 0;
    let wallPitch = 0;
    const fighting = this._fightAmt > 0.5;
    const MIN = Math.min(this.cfg.occlusionMinDistance ?? 1.6, dist);
    let cp = Math.cos(this.pitch);
    if (this.occluders.length) {
      this._dir.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp).normalize();
      this._ray.set(this.target, this._dir);
      this._ray.far = dist + 0.4;
      const hits = this._ray.intersectObjects(this.occluders, false);
      let hit = null;
      for (const h of hits) {
        if (fighting && typeof h.object.userData.tag === 'string' && h.object.userData.tag.startsWith('pier')) {
          blocked = 1; // a pier between camera and knight: see-through, no pull-in
          continue;
        }
        hit = h;
        break;
      }
      let want = dist;
      if (hit) {
        const room = hit.distance - 0.35;
        if (fighting && room < dist) {
          // horizontal room to the wall along the boom; keep at least wallMin of boom by pitching up over the knight
          const hRoom = Math.max(room * cp, 0.2);
          const keep = Math.min(Math.max(room, Math.min(F.wallMin, dist)), dist);
          const maxPitch = THREE.MathUtils.degToRad(F.wallPitchMax);
          const need = Math.acos(Math.min(hRoom / keep, 1));
          if (need > this.pitch) wallPitch = Math.min(need, maxPitch) - this.pitch;
          want = need > maxPitch ? Math.max(hRoom / Math.cos(maxPitch), MIN) : keep;
          if (want <= MIN + 1e-3) blocked = 1;
        } else {
          // never closer than MIN: past that the occluder is dithered away instead (world/assets.js seeThrough)
          want = Math.max(room, MIN);
          if (room < MIN) blocked = 1;
        }
      }
      if (snap) this._clip = want;
      else if (want < this._clip) this._clip = fighting ? Math.max(want, this._clip + (want - this._clip) * (1 - Math.exp(-F.clipIn * dt))) : want;
      else this._clip += (want - this._clip) * (1 - Math.exp(-(fighting ? F.clipOut : 4) * dt));
      dist = Math.min(dist, this._clip);
    }
    const ke = snap ? 1 : 1 - Math.exp(-9 * dt);
    this._see += (blocked - this._see) * ke;
    this._wallPitch += (wallPitch - this._wallPitch) * (snap ? 1 : 1 - Math.exp(-(wallPitch > this._wallPitch ? F.clipIn : F.clipOut) * dt));
    const pitch = this.pitch + this._wallPitch;
    cp = Math.cos(pitch);
    // as the camera is pushed in it rises and looks down over the shoulder, so the torso never fills the frame
    const pushed = THREE.MathUtils.clamp((this._dist - dist) / 0.8, 0, 1);
    const lift = pushed * (1 - THREE.MathUtils.smoothstep(dist, MIN, 3.6)) * 0.75;
    this._lift += (lift - this._lift) * ke;
    cam.position.set(this.target.x + Math.sin(this.yaw) * cp * dist, this.target.y + Math.sin(pitch) * dist + this._lift, this.target.z + Math.cos(this.yaw) * cp * dist);
    if (cam.position.y < 0.15) cam.position.y = 0.15; // stay above the ground
    // look-at: the pivot, drawn L.lookLerp of the way to the lock point while locked
    this._look.copy(this.target);
    if (this._lockAmt > 1e-3 && (this.lockPoint || this._lastLock)) {
      if (this.lockPoint) this._lastLock = (this._lastLock || new THREE.Vector3()).copy(this.lockAim || this.lockPoint);
      // the look-ahead is capped by the boom in use (a far target, or a boom shortened by a wall, must not carry the
      // view off the knight)
      const span = this._look.distanceTo(this._lastLock);
      const f = Math.min(L.lookLerp, (L.lookAhead * dist + 2.2) / Math.max(span, 1e-3));
      this._look.lerp(this._lastLock, f * this._lockAmt);
    }
    cam.lookAt(this._look);
    // shake (rotation only, after the framing)
    if (this.trauma > 0) {
      this._shakeT += dt;
      const amp = THREE.MathUtils.degToRad(CAMERA.shake.maxAngle * this.trauma * this.trauma * this.shakeScale);
      const x = this._shakeT * CAMERA.shake.hz;
      cam.rotateX(noise(x, 11) * amp);
      cam.rotateY(noise(x, 47) * amp);
      cam.rotateZ(noise(x, 83) * amp * 0.6);
      this.trauma = Math.max(this.trauma - this._traumaDecay * dt, 0);
    }
  }
}

/**
 * handlers: { debugKey(code, e), lockToggle(), lockCycle(dir), cameraBusy() -> true while something else owns the camera }.
 */
export function bindInput({ dom, controller, cameraRig, handlers = {} }) {
  const keys = new Set();
  let mouseBlock = false;
  const pad = { x: 0, z: 0, walk: false }; // left stick (see the gamepad block below)

  const sync = () => {
    const i = controller.input;
    const kx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const kz = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    i.x = kx || pad.x; // keyboard wins; otherwise the left stick
    i.z = kz || pad.z;
    i.run = false; // sprint removed: run is the default pace, Shift walks
    controller.walkToggle = keys.has('ShiftLeft') || keys.has('ShiftRight') || pad.walk; // hold Shift: walk (running is the default)
    i.block = keys.has('KeyL') || mouseBlock;
    i.heavy = keys.has('KeyK');
  };

  const onKeyDown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const first = !keys.has(e.code);
    keys.add(e.code);
    sync();
    if (e.code === 'Tab' || e.code === 'Space') e.preventDefault();
    if (!first) return;
    // panels that need a cursor give the mouse back (a click on the view takes it again)
    if ((e.code === 'KeyI' || e.code === 'KeyO' || e.code === 'KeyM') && document.pointerLockElement === dom) document.exitPointerLock();
    switch (e.code) {
      case 'Space':
        controller.roll(); // on press: no release latency
        break;
      case 'KeyJ':
        controller.attackLight();
        break;
      case 'KeyK':
        controller.attackHeavy();
        break;
      case 'KeyF':
        controller.jump();
        break;
      case 'KeyR':
        controller.heal();
        break;
      case 'KeyQ':
        handlers.lockToggle?.();
        break;
      case 'Tab':
        handlers.lockCycle?.(e.shiftKey ? -1 : 1);
        break;
      case 'KeyH':
        if (DEBUG) controller.hit(e.shiftKey ? 'moderate' : 'short');
        break;
      case 'KeyG':
        if (DEBUG) controller.hit('knockdown');
        break;
      case 'KeyX':
        if (DEBUG) controller.toggleDeath();
        break;
      default:
        handlers.debugKey?.(e.code, e);
    }
  };
  const onKeyUp = (e) => {
    keys.delete(e.code);
    sync();
  };
  const onBlur = () => {
    keys.clear();
    mouseBlock = false;
    sync();
  };

  // ---- mouse look: the game takes the mouse (pointer lock) on the first click on the view. While it holds it the
  // cursor is hidden and every mouse movement orbits the camera (raw, unaccelerated counts where the browser has
  // them); LMB = light attack on press, RMB held = guard, MMB = lock on. Esc gives the mouse back (browser default),
  // the next click takes it again. Without pointer lock (refused, or released) the old drag-to-orbit still works.
  const LOOK = { sens: 0.42, maxStep: 400 }; // x the drag factors: 0.0023 rad / count yaw, 0.0019 pitch
  const isLocked = () => document.pointerLockElement === dom;
  let grabClick = false; // the click that took the mouse is not an attack
  const hint = document.createElement('div');
  hint.id = 'mouse-hint';
  hint.style.cssText = 'position:fixed;left:50%;bottom:44px;transform:translateX(-50%);padding:5px 12px;border-radius:3px;background:rgba(8,9,10,.55);color:rgba(226,230,228,.85);font:12px ui-monospace,Menlo,monospace;letter-spacing:.04em;pointer-events:none;z-index:20;transition:opacity .35s';
  hint.textContent = 'Click to take the camera  ·  Esc frees the mouse';
  document.body.appendChild(hint);
  const requestLock = () => {
    if (isLocked() || !dom.requestPointerLock) return;
    try {
      const p = dom.requestPointerLock({ unadjustedMovement: true });
      // raw input unsupported (or refused): ask again the plain way
      if (p && p.catch) p.catch(() => { try { const q = dom.requestPointerLock(); if (q && q.catch) q.catch(() => {}); } catch { /* not available */ } });
    } catch { /* not available */ }
  };
  const onLockChange = () => {
    const on = isLocked();
    hint.style.opacity = on ? 0 : 1;
    dom.style.cursor = on ? 'none' : '';
    drag = null;
    if (!on) {
      mouseBlock = false;
      sync();
    }
  };
  const onMouseMove = (e) => {
    if (!isLocked()) return;
    // the scripted cutscene camera owns the view: the mouse must not turn the rig under it
    if (handlers.cameraBusy?.()) return;
    const c = THREE.MathUtils.clamp;
    cameraRig.orbit(c(e.movementX || 0, -LOOK.maxStep, LOOK.maxStep), c(e.movementY || 0, -LOOK.maxStep, LOOK.maxStep), cameraRig.lockPoint ? 1 : LOOK.sens);
  };

  // mouse without pointer lock: left / middle drag = orbit, left click (no drag) = light attack, middle click = lock, right held = guard
  let drag = null;
  const onPointerDown = (e) => {
    if (isLocked()) {
      // the game has the mouse: buttons act on press
      if (e.button === 0) controller.attackLight();
      else if (e.button === 1) {
        e.preventDefault();
        handlers.lockToggle?.();
      } else if (e.button === 2) {
        mouseBlock = true;
        sync();
      }
      return;
    }
    grabClick = e.button === 0;
    if (e.button === 0) requestLock();
    if (e.button === 2) {
      mouseBlock = true;
      sync();
      return;
    }
    if (e.button === 1) e.preventDefault();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, button: e.button, t: performance.now() };
    try {
      dom.setPointerCapture?.(e.pointerId); // throws while a pointer-lock request is pending: the drag is not needed then
    } catch { /* ignore */ }
  };
  const onPointerMove = (e) => {
    if (!drag || e.pointerId !== drag.id || isLocked()) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved > 4) cameraRig.orbit(dx, dy);
  };
  const onPointerUp = (e) => {
    if (e.button === 2) {
      mouseBlock = false;
      sync();
      return;
    }
    if (drag && e.pointerId === drag.id) {
      const click = drag.moved <= 4 && performance.now() - drag.t < 350;
      if (click && drag.button === 0 && !(grabClick && isLocked())) controller.attackLight();
      else if (click && drag.button === 1) handlers.lockToggle?.();
      drag = null;
    }
  };
  const onWheel = (e) => {
    e.preventDefault();
    if (!cameraRig.lockPoint) cameraRig.zoom(e.deltaY);
  };
  const onContext = (e) => e.preventDefault();
  cameraRig.onFlick = (dir) => handlers.lockCycle?.(dir);

  // ---- gamepad (standard mapping: Xbox / PlayStation pads). Sticks are read every frame; buttons are turned into the
  // same key events the keyboard sends, so every system that listens for a key (combat, encounter prompts, cutscene
  // skip) works with the pad without knowing about it.
  //   left stick move (light tilt walks) · right stick camera (flick left/right switches target while locked)
  //   RB light attack · RT heavy (hold to charge) · LB / LT guard · B roll · A interact / hold to skip · X flask
  //   Y jump · R3 lock on · d-pad left/right switch target
  const PAD = { dead: 0.18, walkBelow: 0.6, yaw: 2.9, pitch: 1.9, trigger: 0.35 }; // rad/s at full tilt
  const PAD_KEYS = { 0: 'KeyE', 1: 'Space', 2: 'KeyR', 3: 'KeyF', 4: 'KeyL', 5: 'KeyJ', 6: 'KeyL', 7: 'KeyK', 11: 'KeyQ', 15: 'Tab' };
  const padDown = new Set(); // codes currently held by the pad
  const padHeld = new Map(); // code -> number of pad buttons holding it (LB and LT both guard)
  let padIndex = -1, padT = performance.now(), padSeen = false;
  const fireKey = (type, code, shiftKey = false) => window.dispatchEvent(new KeyboardEvent(type, { code, shiftKey, bubbles: true }));
  const curve = (v) => { const a = Math.abs(v); if (a < PAD.dead) return 0; const n = Math.min((a - PAD.dead) / (1 - PAD.dead), 1); return Math.sign(v) * n; };
  const pollPad = () => {
    requestAnimationFrame(pollPad);
    const now = performance.now(), dt = Math.min((now - padT) / 1000, 0.05); padT = now;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let gp = padIndex >= 0 ? pads[padIndex] : null;
    if (!gp || !gp.connected) { gp = null; for (const g of pads) if (g && g.connected && g.buttons.length >= 12) { gp = g; padIndex = g.index; break; } }
    if (!gp) {
      if (padSeen) { padSeen = false; for (const c of [...padDown]) fireKey('keyup', c); padDown.clear(); padHeld.clear(); pad.x = pad.z = 0; pad.walk = false; sync(); }
      return;
    }
    if (!padSeen) { padSeen = true; hint.textContent = 'Controller connected  ·  click or press a button'; setTimeout(() => { hint.style.opacity = 0; }, 2500); }
    // left stick: move, with a radial dead zone; a light tilt walks
    let lx = gp.axes[0] || 0, ly = gp.axes[1] || 0;
    const m = Math.hypot(lx, ly);
    if (m < PAD.dead) { lx = 0; ly = 0; } else { const n = Math.min((m - PAD.dead) / (1 - PAD.dead), 1) / m; lx *= n; ly *= n; }
    const mag = Math.hypot(lx, ly);
    const nx = mag > 0 ? lx / mag : 0, nz = mag > 0 ? -ly / mag : 0; // the controller wants a direction; pace comes from walk
    const walk = mag > 0 && mag < PAD.walkBelow;
    if (nx !== pad.x || nz !== pad.z || walk !== pad.walk) { pad.x = nx; pad.z = nz; pad.walk = walk; sync(); }
    // right stick: camera
    const rx = curve(gp.axes[2] || 0), ry = curve(gp.axes[3] || 0);
    if ((rx || ry) && !handlers.cameraBusy?.()) {
      if (cameraRig.lockPoint) cameraRig.orbit(rx * 40, 0); // locked: only a flick, which switches the target
      else cameraRig.orbit((rx * Math.abs(rx) * PAD.yaw * dt) / 0.0055, (ry * Math.abs(ry) * PAD.pitch * dt) / 0.0045);
    }
    // buttons -> key events
    const want = new Map();
    const pressed = (b, i) => !!b && (i === 6 || i === 7 ? b.value > PAD.trigger : b.pressed);
    for (const k in PAD_KEYS) if (pressed(gp.buttons[k], +k)) want.set(PAD_KEYS[k], 1);
    if (pressed(gp.buttons[14], 14)) want.set('Tab~', 1); // d-pad left: previous target
    for (const code of want.keys()) if (!padDown.has(code)) { padDown.add(code); if (code === 'Tab~') fireKey('keydown', 'Tab', true); else fireKey('keydown', code); }
    for (const code of [...padDown]) if (!want.has(code)) { padDown.delete(code); fireKey('keyup', code === 'Tab~' ? 'Tab' : code); }
  };
  requestAnimationFrame(pollPad);
  /** rumble on the active pad (no-op without one, or where the browser has no haptics) */
  const rumble = (strong = 0.5, weak = 0.5, ms = 120) => {
    const gp = padIndex >= 0 && navigator.getGamepads ? navigator.getGamepads()[padIndex] : null;
    const act = gp?.vibrationActuator;
    try { act?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: Math.min(strong, 1), weakMagnitude: Math.min(weak, 1) })?.catch?.(() => {}); } catch { /* no haptics */ }
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  document.addEventListener('pointerlockchange', onLockChange);
  document.addEventListener('pointerlockerror', onLockChange);
  document.addEventListener('mousemove', onMouseMove);
  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerUp);
  dom.addEventListener('pointercancel', onPointerUp);
  dom.addEventListener('wheel', onWheel, { passive: false });
  dom.addEventListener('contextmenu', onContext);
  dom.addEventListener('auxclick', (e) => e.preventDefault());
  return { keys, rumble, isLocked, requestLock, releaseLock: () => isLocked() && document.exitPointerLock() };
}
