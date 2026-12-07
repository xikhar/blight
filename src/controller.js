// Third-person character controller + animation state machine, on a fixed 60 Hz combat clock.
//
// Combat (docs/soulslike_design.md section 1): every action is a row of src/combat/tuning.js ACTIONS - startup /
// active / cancel windows / i-frames in on-screen milliseconds and a per-phase time warp of its clip. The controller
// owns the clock, the single-slot input buffer, the action runtime and the pose; src/combat/combat.js owns vitals,
// taking hits, the blade sweep and lock-on.
//
// Layers, all driven by explicit per-frame weights (the mixer only blends):
//   locomotion : Idle / Walk / Run / WalkBack / StrafeL / StrafeR on a shared, speed-matched gait phase
//   block      : Block pose through a feathered per-bone mask (full body when standing, upper body when moving)
//   one-shots  : attacks (3-hit combo), heavy, roll, hit, jump, death - full body, with authored root motion
// To get a true per-bone mask out of THREE.AnimationMixer every locomotion clip and the Block clip are
// split into one sub-clip per mask group; the groups' weights always sum to 1, so nothing leaks to bind pose.
import * as THREE from 'three';
import { normalizeName } from './bones.js';
import { STEP_HZ, MAX_STEPS, ACTIONS, CURVES, INPUT, MOVE, VITALS, HURT, CAMERA } from './combat/tuning.js';
import { makeCurve } from './combat/curve.js';
import { events } from './combat/events.js';

const STEP = 1 / STEP_HZ;
// reported state name per action (the clip state otherwise)
const STATE_NAME = { light1: 'Attack1', light2: 'Attack2', light3: 'Attack3', heavy: 'AttackHeavy', runAttack: 'AttackRun', jumpAttack: 'AttackJump', guardCounter: 'AttackCounter', critical: 'AttackCritical', roll: 'Roll', backstep: 'Backstep', backstepLand: 'Backstep', jump: 'Jump', parry: 'Parry', guardBreak: 'GuardBreak', hitShort: 'Hit', hitModerate: 'HitHeavy', knockdown: 'Knockdown', getUp: 'GetUp', death: 'Death', heal: 'Heal' };
const FOOTFALL = [[0.25, 'L'], [0.75, 'R']];
const _des = new THREE.Vector3();
const _dif = new THREE.Vector3();

const LOCO = ['Idle', 'Walk', 'Run', 'Sprint', 'WalkBack', 'RunBack', 'StrafeL', 'StrafeR'];
const GAIT = ['Walk', 'Run', 'Sprint', 'WalkBack', 'RunBack', 'StrafeL', 'StrafeR'];
const REPORT_AS = { Hit2: 'Hit' };

const angleDelta = (a, b) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _e = new THREE.Vector3();
const _f = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _q3b = new THREE.Quaternion();
const _g = new THREE.Vector3();
const _h = new THREE.Vector3();
/** Rotate a bone by a world-space quaternion about its own origin. */
function rotateWorld(bone, qWorld) {
  bone.parent.getWorldQuaternion(_q3);
  const inv = _q3.clone().invert();
  bone.quaternion.premultiply(_q3).premultiply(qWorld).premultiply(inv);
}
const ramp = (v, target, step) => (v < target ? Math.min(v + step, target) : Math.max(v - step, target));
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

export class Controller {
  constructor({ root, model, mixer, clips, config, assetConfig, resolveBone, cameraRig, animData = null }) {
    this.root = root;
    this.model = model;
    this.mixer = mixer;
    this.config = config;
    this.cameraRig = cameraRig;
    this.rawClips = clips;
    this.animData = animData;

    this.state = 'Idle';
    this.transitions = []; // { t, from, to }
    this.time = 0;
    this.velocity = new THREE.Vector3();
    this.speed = 0;
    this.yaw = 0;
    this.vy = 0;
    this.grounded = true;
    this.dead = false;
    this.blocking = false;
    this.input = { x: 0, z: 0, run: false, block: false, heavy: false };
    this.oneShot = null; // the running action: { id, def, state, action, t, ... } (see _enter)
    this.osLayers = []; // fading action layers: { action, w, target, fade }
    // ---- combat clock + runtime
    this.combat = null; // src/combat/combat.js (set by main.js): vitals, hits, lock-on
    this.clock = 0; // real seconds of fixed steps (the buffer, stamina and windows between actions run on it)
    this.buffer = null; // single input slot: { type, until }
    this.hitstop = 0; // seconds left; the knight's own clocks run at CAMERA.hitstopScale meanwhile
    this.invuln = false; // inside an action's i-frame window this step
    this.frozen = false; // cutscenes / respawn: input is ignored
    this.sprinting = false;
    this.sprintT = 0;
    this.sprintEndedAt = -1e9;
    this.sprintDry = false;
    this.walkToggle = false;
    this.guardSince = -1e9;
    this.guardEndedAt = -1e9;
    this.guardSpam = false;
    this.lastBlockedAt = -1e9;
    this.recoilUntil = -1e9;
    this.lean = 0;
    this.twist = 0; // hip twist (rad): while locked on at speed the legs run along the travel direction under a torso that keeps facing the target
    this.backMode = false; // locked-on travel in the rear half: the legs back-pedal
    this.dirSum = 1;
    this.footLock = [0, 1].map(() => ({ locked: false, lx: 0, lz: 0, ox: 0, oz: 0 }));
    this.footLockOn = true;
    this.handBackAt = -1e9; // clock of the last moment an action handed control back (stamina regen counts from it)
    this.kick = null;
    this.healW = 0;
    this.overlay = null;
    this.collide = null; // (position) => moved: world + target-body collision, run every step
    this.blockedSteps = 0;
    this.pos = root.position.clone(); // logical position (root.position is the interpolated one between frames)
    this.prevPos = root.position.clone();
    this.prevYaw = 0;
    this._acc = 0;
    this.steps = 0;
    this._warps = Object.fromEntries(Object.entries(ACTIONS).filter(([, d]) => d.warp).map(([id, d]) => [id, makeCurve(d.warp)]));
    this._curves = Object.fromEntries(Object.entries(CURVES).map(([k, v]) => [k, makeCurve(v)]));
    this.forced = null;
    this.phase = 0;
    this.phaseRate = 0; // gait cycles per second right now
    this.stopPhaseRate = 0;
    this.stopRate = null; // deceleration (m/s^2) of the stop in progress, planned so it ends on a mid-stance pose
    this.maxYawRate = 0; // fastest turn since the last reset (tests)
    this.stops = []; // { from, time } of the last planned stops (tests)
    this.blockAmt = 0;
    this.moveAmt = 0;
    this.hitFlip = false;
    this.playbackRate = 0;
    // ground clamp: lift applied to the model so no foot joint ever sinks below its floor-contact height
    this.lift = 0;
    this.groundBones = ['toeL', 'toeR', 'footL', 'footR'].map((a) => resolveBone(a));
    this.groundMin = { lowestBall: Infinity, lowestAnkle: Infinity, maxLift: 0, maxRaise: 0 }; // worst case since last reset (tests)
    this._gp = new THREE.Vector3();
    // crouch limiter (see _limitCrouch): pelvis + leg chains + the plates that ride on the hips
    this.pelvis = resolveBone('hips');
    this.legs = ['L', 'R'].map((s) => ({
      thigh: resolveBone(`upperLeg${s}`),
      calf: resolveBone(`lowerLeg${s}`),
      foot: resolveBone(`foot${s}`),
      tasset: resolveBone(`tasset_${s.toLowerCase()}`),
      target: new THREE.Vector3(),
      footQ: new THREE.Quaternion(),
    }));
    if (this.legs.some((l) => !l.thigh || !l.calf || !l.foot) || !this.pelvis) this.legs = null;
    // the pelvis' own down / forward axes (the model is still in its bind pose here: model-space -Y / +Z)
    if (this.pelvis) {
      root.updateMatrixWorld(true);
      const qi = this.pelvis.getWorldQuaternion(new THREE.Quaternion()).invert();
      const mq = model.getWorldQuaternion(new THREE.Quaternion());
      this.pelvisDown = new THREE.Vector3(0, -1, 0).applyQuaternion(mq).applyQuaternion(qi);
      this.pelvisFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(mq).applyQuaternion(qi);
    }
    this.postureW = 1;
    this.raise = 0;
    // additive layers (see _additive): idle arm adduction, hit recoil chain [bone, pitch share, twist share]
    this.add = {
      armL: resolveBone('upperArmL'),
      armR: resolveBone('upperArmR'),
      foreL: resolveBone('lowerArmL'),
      handL: resolveBone('handL'),
      head: resolveBone('head'),
      // [bone, recoil pitch share, recoil twist share, lean share, drink share]
      // (+ the share of the hip twist each takes back out: the chest ends 25 % off the target, the head on it)
      spine: [[resolveBone('spine'), 0.2, 0.15, 0.35, 0, 0.25], [resolveBone('spine2'), 0.3, 0.35, 0.35, 0, 0.25], [resolveBone('chest'), 0.3, 0.5, 0.3, 0.2, 0.25], [resolveBone('neck'), 0.1, 0, -0.15, 0.3, 0.1], [resolveBone('head'), 0.25, -0.3, -0.25, 0.5, 0.15]],
    };
    this.recoil = 0;
    // every bone the controller post-processes after the mixer (see update): mixer output is saved / restored per frame
    this.fx = [...new Set([this.pelvis, ...(this.legs || []).flatMap((l) => [l.thigh, l.calf, l.foot, l.tasset]), this.add.armL, this.add.armR, this.add.foreL, this.add.handL, ...this.add.spine.map((x) => x[0])].filter(Boolean))].map((bone) => ({ bone, q: new THREE.Quaternion(), p: new THREE.Vector3(), saved: false }));

    // ---- resolve clips
    const byName = new Map(clips.map((c) => [normalizeName(c.name), c]));
    const rootBone = resolveBone('root');
    if (assetConfig.stripRootMotion && rootBone) clips.forEach((c) => stripRootMotion(c, rootBone));

    this.actions = {}; // state -> AnimationAction (first mask group for split clips)
    this.clipInfo = {}; // state -> { clip, source, timeScale, duration }
    const native = {};
    for (const [state, candidates] of Object.entries(config.clips)) {
      const clip = candidates.map((n) => byName.get(normalizeName(n))).find(Boolean);
      if (clip) native[state] = clip;
    }
    const resolved = {};
    for (const state of Object.keys(config.clips)) {
      let clip = native[state];
      let source = 'native';
      let timeScale = 1;
      if (!clip) {
        const fb = config.clipFallback[state];
        if (fb && native[fb.from]) {
          clip = native[fb.from].clone();
          clip.name = `${state}<-${native[fb.from].name}`;
          source = `fallback:${fb.from}`;
          timeScale = fb.timeScale ?? 1;
        }
      }
      if (!clip) {
        this.clipInfo[state] = { clip: null, source: 'missing', timeScale: 1 };
        continue;
      }
      this.clipInfo[state] = { clip: clip.name, source, timeScale, duration: clip.duration, srcName: source === 'native' ? clip.name : native[config.clipFallback[state].from].name };
      resolved[state] = clip;
    }

    // ---- the attack clips carry two-frame pelvis pops where the generated motion starts its recovery (5 - 6 cm in
    // 33 ms): the pelvis translation of every `arc` action clip is low-passed (binomial, about +-2 keys) before use
    if (this.pelvis) {
      const done = new Set();
      for (const d of Object.values(ACTIONS)) {
        const clip = d.arc && resolved[d.clip];
        if (!clip || done.has(clip)) continue;
        done.add(clip);
        const tr = clip.tracks.find((t) => t.name === `${this.pelvis.name}.position`);
        if (tr) smoothTrack(tr, 3);
      }
    }

    // ---- mask groups: bones grouped by their Block-overlay weight
    const maskOf = new Map(); // bone name -> weight
    if (resolved.Block) {
      for (const m of config.blockMask || []) {
        const b = resolveBone(m.bone);
        if (b) b.traverse((o) => maskOf.set(o.name, m.weight));
      }
    }
    this._rootBoneName = rootBone?.name;
    const weights = [...new Set([0, ...maskOf.values()])].sort((a, b) => a - b);
    this.groups = weights.map((w) => ({ mask: w }));
    const groupOfTrack = (track) => {
      const bone = track.name.slice(0, track.name.lastIndexOf('.'));
      return weights.indexOf(maskOf.get(bone) ?? 0);
    };

    this._groupOfTrack = groupOfTrack;
    // ---- actions
    this.parts = {}; // split states -> [action per group]
    this.actionsB = {};
    for (const [state, clip] of Object.entries(resolved)) {
      if (LOCO.includes(state) || state === 'Block') {
        this.parts[state] = this.groups.map((g, gi) => {
          const sub = new THREE.AnimationClip(`${clip.name}#${gi}`, clip.duration, clip.tracks.filter((t) => groupOfTrack(t) === gi));
          const a = mixer.clipAction(sub);
          a.setLoop(THREE.LoopRepeat, Infinity);
          a.enabled = true;
          a.setEffectiveWeight(0);
          a.play();
          return a;
        });
        this.actions[state] = this.parts[state][0];
      } else {
        const a = mixer.clipAction(clip);
        a.enabled = true;
        a.setEffectiveWeight(0);
        this.actions[state] = a;
        // a twin on the same tracks, so an action can cross-fade into itself (heavy -> heavy, Attack2 -> running attack)
        const b = mixer.clipAction(new THREE.AnimationClip(`${clip.name}#twin`, clip.duration, clip.tracks));
        b.enabled = true;
        b.setEffectiveWeight(0);
        this.actionsB[state] = b;
      }
    }
    for (const s of GAIT) for (const a of this.parts[s] || []) a.timeScale = 0; // time is written from the shared gait phase

    // ---- locomotion data: authored speeds + gait phase alignment
    this.clipSpeed = { ...config.clipSpeed };
    this.speedSource = 'config';
    if (animData?.clip_speeds) {
      for (const s of GAIT) {
        const info = this.clipInfo[s];
        const m = info?.source === 'native' && animData.clip_speeds[info.clip];
        if (m) {
          this.clipSpeed[s] = m.speed;
          this.speedSource = 'anim.json';
        }
      }
    }
    // RunBack is the built-in Run played backwards (the locked-on back-pedal above walking pace): same stride, same speed
    if (this.clipInfo.RunBack?.source?.startsWith('fallback')) this.clipSpeed.RunBack = this.clipSpeed.Run;
    this.phaseOffset = {};
    const footL = resolveBone('footL');
    const footR = resolveBone('footR');
    if (footL && footR) {
      const tmp = new THREE.AnimationMixer(model);
      for (const s of GAIT) {
        if (!resolved[s]) continue;
        const ph = gaitPhase(tmp, resolved[s], model, footL, footR);
        this.phaseOffset[s] = this.clipInfo[s].timeScale < 0 ? (1 - ph + 1) % 1 : ph; // a reversed clip meets the same pose at 1 - phase
      }
      tmp.stopAllAction();
      tmp.uncacheRoot(model);
    }
    this._gaitFeet = footL && footR ? [footL, footR] : null;
    this._phaseRaw = { ...this.phaseOffset };
    const ref = this.phaseOffset.Walk ?? 0;
    for (const s of GAIT) this.phaseOffset[s] = ((this.phaseOffset[s] ?? ref) - ref + 1) % 1;

    // ---- root motion curves for one-shots (metres along facing / to the character's left, per clip frame)
    this.rootMotion = {};
    for (const [state, info] of Object.entries(this.clipInfo)) {
      const rm = info.source === 'native' && animData?.root_motion?.[info.clip];
      if (rm) this.rootMotion[state] = rm;
    }

    // ---- airborne clips flown lower (see lowerArc)
    for (const [state, c] of Object.entries(config.oneShot)) {
      if (c.lowerArc && resolved[state] && this.pelvis) this.clipInfo[state].arcDrop = lowerArc(resolved[state], model, this.pelvis, c.lowerArc);
    }

    // ---- motion measure of the action clips: actions with `arc` in the tuning table are time-warped in "motion"
    // space instead of clip seconds, so the sword hand's speed on screen is a smooth curve whatever the clip does
    this.motion = {};
    const handR = resolveBone('handR');
    if (handR && this.pelvis) {
      const states = new Set(Object.values(ACTIONS).filter((d) => d.arc && d.clip && resolved[d.clip]).map((d) => d.clip));
      for (const state of states) this.motion[state] = motionTable(resolved[state], model, [[handR, 1], [this.pelvis, 1.5]], 0.5);
      for (const [id, d] of Object.entries(ACTIONS)) {
        const M = d.arc && this.motion[d.clip];
        if (M) this._warps[id] = arcWarp(M, d.warp);
      }
    }

    this.lw = Object.fromEntries(LOCO.map((k) => [k, k === 'Idle' ? 1 : 0]));
    this._applyWeights();
  }

  /** Swap the clip a gait state (Walk, Run, ...) plays, keeping the shared gait phase. speed = its authored ground speed in m/s. */
  setGaitClip(state, srcClip, speed) {
    if (!this.parts[state]) return false;
    const pelvisName = this.pelvis?.name;
    // rotations only, plus the pelvis translation: the same channels the built-in clips carry
    const tracks = srcClip.tracks.filter((t) => {
      const dot = t.name.lastIndexOf('.');
      const bone = t.name.slice(0, dot);
      const prop = t.name.slice(dot + 1);
      if (bone === 'root' || bone === 'Armature') return false;
      return prop === 'quaternion' || (prop === 'position' && bone === pelvisName);
    });
    const clip = new THREE.AnimationClip(srcClip.name, srcClip.duration, tracks);
    const old = this.parts[state];
    this.parts[state] = this.groups.map((g, gi) => {
      const sub = new THREE.AnimationClip(`${clip.name}#${gi}`, clip.duration, clip.tracks.filter((t) => this._groupOfTrack(t) === gi));
      const a = this.mixer.clipAction(sub);
      a.setLoop(THREE.LoopRepeat, Infinity);
      a.enabled = true;
      a.setEffectiveWeight(old[gi] ? old[gi].getEffectiveWeight() : 0);
      a.timeScale = 0;
      a.play();
      return a;
    });
    for (const a of old) {
      if (this.parts[state].includes(a)) continue;
      a.stop();
      this.mixer.uncacheAction(a.getClip());
    }
    this.actions[state] = this.parts[state][0];
    this.clipInfo[state] = { clip: clip.name, source: 'native', timeScale: 1, duration: clip.duration, srcName: clip.name };
    if (speed > 0) this.clipSpeed[state] = speed;
    if (this._gaitFeet) {
      const tmp = new THREE.AnimationMixer(this.model);
      this._phaseRaw[state] = gaitPhase(tmp, clip, this.model, this._gaitFeet[0], this._gaitFeet[1]);
      tmp.stopAllAction();
      tmp.uncacheRoot(this.model);
      const ref = this._phaseRaw.Walk ?? 0;
      for (const s of GAIT) this.phaseOffset[s] = ((this._phaseRaw[s] ?? ref) - ref + 1) % 1;
    }
    this._applyWeights();
    return true;
  }


  _setState(s) {
    s = REPORT_AS[s] || s;
    if (s === this.state) return;
    this.transitions.push({ t: +this.time.toFixed(3), from: this.state, to: s });
    if (this.transitions.length > 500) this.transitions.shift();
    this.state = s;
  }

  // ------------------------------------------------------------ commands
  // Every action input goes through one single-slot buffer (INPUT.buffer ms, last press wins). The fixed step starts
  // it on the first step in which that input's cancel window is open (see _resolve); nothing cancels startup or the
  // active frames, the guard never cancels an attack, a roll only cancels recovery.

  get busy() {
    return !!this.oneShot;
  }

  /** type: 'light' | 'heavy' | 'roll' | 'jump' | 'heal' */
  press(type) {
    if (this.forced) this.releaseForced();
    if (this.dead || this.frozen) return false;
    this.buffer = { type, until: this.clock + INPUT.buffer / 1000 };
    return true;
  }

  attackLight() {
    return this.press('light');
  }

  attackHeavy() {
    return this.press('heavy');
  }

  roll() {
    return this.press('roll');
  }

  jump() {
    return this.press('jump');
  }

  heal() {
    return this.press('heal');
  }

  /** Debug / legacy: a test hit from the front (H). */
  hit(tier = 'short') {
    if (this.forced) this.releaseForced();
    if (this.combat) return this.combat.scriptHit({ tier, damage: tier === 'short' ? 8 : tier === 'moderate' ? 18 : 28, delay: 0 });
    if (!this.dead) this._enter(HURT[tier].action);
    return null;
  }

  /** Debug / legacy (X): kill the knight; the death flow respawns him. */
  toggleDeath() {
    if (this.forced) this.releaseForced();
    if (this.combat) this.combat.kill();
  }

  /** The action a buffered input would start right now, or null while its window is closed. */
  _resolve(type) {
    const os = this.oneShot;
    const d = os?.def;
    const ms = os ? os.t * 1000 : 0;
    if (this.clock < this.recoilUntil) return null; // guard recoil
    switch (type) {
      case 'roll':
        if (!this.grounded || (os && ms < d.rollAt)) return null;
        return this._inputDir() ? 'roll' : 'backstep';
      case 'jump':
        if (!this.grounded || (os && ms < d.moveAt)) return null;
        return 'jump';
      case 'heal':
        if (os && ms < (d.kind === 'heal' ? d.chainAt : d.moveAt)) return null;
        return this.grounded ? 'heal' : null;
      case 'light':
        if (!this.grounded) return null;
        if (os && ms < d.attackAt) return null;
        if (os && d.kind === 'attack' && d.next) return d.next; // combo chain
        if (this.combat?.criticalTarget()) return 'critical';
        if (this.sprinting || this.clock - this.sprintEndedAt < 0.15) return 'runAttack';
        return 'light1';
      case 'heavy':
        if (os && d.airAttack && os.launched && !this.grounded) return d.airAttack;
        if (!this.grounded) return null;
        if (os && ms < d.attackAt) return null;
        if (this.clock - this.lastBlockedAt < INPUT.guardCounterWindow / 1000) return 'guardCounter';
        return 'heavy';
      default:
        return null;
    }
  }

  _consume() {
    const b = this.buffer;
    if (!b) return false;
    if (this.clock > b.until || this.dead || this.frozen) {
      this.buffer = null;
      return false;
    }
    const id = this._resolve(b.type);
    if (!id) return false;
    this.buffer = null;
    const def = ACTIONS[id];
    const C = this.combat;
    if (C) {
      if (id === 'heal' && !C.useFlask()) return false;
      if (def.stamina > 0 && !C.spend(def.stamina, id)) return false; // refused at stamina <= 0 (the HUD bar flashes)
      C.onPlayerAction(id);
    }
    this._enter(id);
    return true;
  }

  /** Debug: play raw clip #index from the GLB on loop, bypassing the state machine. */
  forceClip(index) {
    const clip = this.rawClips[index];
    if (!clip) return false;
    this.releaseForced();
    if (this.oneShot) this._exit();
    const c = clip.clone();
    c.name = `forced:${clip.name}`;
    const action = this.mixer.clipAction(c);
    action.reset().setLoop(THREE.LoopRepeat, Infinity).setEffectiveWeight(0).play();
    this.forced = { action, clip: c, name: clip.name, w: 0 };
    this._setState(`Forced:${clip.name}`);
    return true;
  }

  releaseForced() {
    if (!this.forced) return;
    const f = this.forced;
    f.action.stop();
    this.mixer.uncacheAction(f.clip);
    this.mixer.uncacheClip(f.clip);
    this.forced = null;
  }

  // ------------------------------------------------------------ actions (one-shots)

  _layerFor(action) {
    let l = this.osLayers.find((x) => x.action === action);
    if (!l) this.osLayers.push((l = { action, w: 0, target: 0, fade: 0.15 }));
    return l;
  }

  /** A paused action for `state` whose time the controller writes itself (time warp); the twin if the first is still on screen. */
  _claim(state) {
    let action = this.actions[state] || null;
    if (!action) return null;
    const twin = this.actionsB[state];
    const live = (a) => this.osLayers.find((l) => l.action === a && l.w > 0.02);
    if (live(action) && twin) {
      const la = live(action);
      const lb = live(twin);
      if (!lb || lb.w < la.w) action = twin;
    }
    action.reset();
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.timeScale = 0;
    action.play();
    return action;
  }

  _enter(id, opts = {}) {
    const def = ACTIONS[id];
    if (!def) return;
    const prev = this.oneShot;
    if (prev) this._closeWindows(prev);
    let state = def.clip;
    if (def.altClip && this.actions[def.altClip]) {
      this.hitFlip = !this.hitFlip;
      if (this.hitFlip) state = def.altClip;
    }
    const action = state ? this._claim(state) : null;
    const fadeIn = def.fadeIn ?? this.config.fade.oneShotIn;
    for (const l of this.osLayers) {
      if (l.action !== action) {
        l.target = 0;
        l.fade = Math.max(fadeIn, 0.03);
      }
    }
    if (this.overlay) this.overlay = null;
    const warp = this._warps[id];
    if (action) {
      action.time = Math.min(Math.max(warp ? warp(0) : 0, 0), action.getClip().duration - 1e-4);
      const l = this._layerFor(action);
      l.target = 1;
      l.fade = fadeIn;
    }
    const dir = this._inputDir();
    const lockYaw = this.combat?.lockBearing(this.root.position) ?? null;
    const isAttack = def.kind === 'attack';
    let aim = null;
    if (def.kind === 'roll') aim = dir ? Math.atan2(dir.x, dir.z) : null;
    else if (isAttack) aim = lockYaw !== null ? lockYaw : dir ? Math.atan2(dir.x, dir.z) : null;
    const rm = (state && this.rootMotion[state]) || null;
    this.oneShot = {
      id,
      def,
      state: state || id,
      report: STATE_NAME[id] || state || id,
      action,
      warp,
      t: 0,
      duration: Math.min(def.end, 9000) / 1000,
      held: 0,
      holding: false,
      holdDone: false,
      charge: 0,
      active: false,
      trail: false,
      sfxI: 0,
      hitSet: new Set(),
      aimYaw: aim,
      aim0: aim,
      rootMotion: rm,
      rmPrev: rm && warp ? this._rootAt(rm, warp(0)) : [0, 0],
      moveCurve: def.move ? this._curves[def.move.curve || 'out'] : null,
      movePrev: 0,
      away: opts.from ? this._awayFrom(opts.from) : prev?.away || null,
      launched: false,
      cfg: def,
    };
    if (def.hop) {
      this.vy = def.hop;
      this.grounded = false;
    }
    if (prev && !this.grounded && isAttack) this.oneShot.launched = true; // air attack: the jump is already flying
    this._setState(this.oneShot.report);
    if (isAttack) events.emit('swingStart', { action: id });
    else if (id === 'roll' || id === 'backstep') events.emit('roll', { backstep: id === 'backstep', dir: aim });
  }

  _awayFrom(p) {
    const dx = this.root.position.x - p.x;
    const dz = this.root.position.z - p.z;
    const l = Math.sqrt(dx * dx + dz * dz);
    return l > 1e-4 ? [dx / l, dz / l] : [-Math.sin(this.yaw), -Math.cos(this.yaw)];
  }

  _closeWindows(os) {
    if (os.active) {
      os.active = false;
      events.emit('swingEnd', { action: os.id });
    }
    if (os.trail) {
      os.trail = false;
      events.emit('trail', { on: false });
    }
  }

  _exit(fade) {
    const os = this.oneShot;
    if (!os) return;
    this._closeWindows(os);
    if (os.action) {
      const l = this._layerFor(os.action);
      l.target = 0;
      l.fade = fade ?? os.def.fadeOut ?? this.config.fade.oneShotOut;
    }
    const kind = os.def.kind;
    if (kind === 'roll' && this._inputDir() && this.grounded) {
      // a roll runs out into the run: keep some of its pace
      const sp = Math.min(this.config.move.runSpeed * 0.6, 2);
      this.velocity.set(Math.sin(this.yaw) * sp, 0, Math.cos(this.yaw) * sp);
    } else if (kind !== 'jump' && !os.def.mobile) this.velocity.set(0, 0, 0); // no residual lunge drift
    this.oneShot = null;
  }

  /** Back on his feet at (x, z) facing `yaw`: every action layer is dropped at once (respawn). */
  respawn(x, z, yaw = 0) {
    if (this.forced) this.releaseForced();
    if (this.oneShot) this._closeWindows(this.oneShot);
    this.oneShot = null;
    for (const l of this.osLayers) l.action.stop();
    this.osLayers.length = 0;
    this.overlay = null;
    this.dead = false;
    this.buffer = null;
    this.velocity.set(0, 0, 0);
    this.speed = 0;
    this.vy = 0;
    this.grounded = true;
    this.sprinting = false;
    this.hitstop = 0;
    this.kick = null;
    this.recoil = 0;
    this.yaw = yaw;
    this.twist = 0;
    this.backMode = false;
    this.warpTo(x, z);
    this.root.position.y = 0;
    this.pos.y = 0;
    this.prevPos.y = 0;
    this.lw = Object.fromEntries(LOCO.map((k) => [k, k === 'Idle' ? 1 : 0]));
    this._setState('Idle');
  }

  /** Teleport the logical position (the render interpolation would otherwise undo a write to root.position). */
  warpTo(x, z) {
    this.root.position.x = x;
    this.root.position.z = z;
    this.pos.copy(this.root.position);
    this.prevPos.copy(this.root.position);
    this.prevYaw = this.yaw;
    for (const L of this.footLock) Object.assign(L, { locked: false, ox: 0, oz: 0 });
  }

  // ------------------------------------------------------------ update

  _inputDir() {
    if (this.autoDir) return this.autoDir.clone(); // [encounter hook] scripted walk (cutscene walk-in): a world-space unit direction, wins over frozen
    if (this.frozen) return null;
    const { x, z } = this.input;
    if (x === 0 && z === 0) return null;
    const yaw = this.cameraRig.yaw;
    // camera forward on the ground plane and its right vector
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const dx = fx * z + -fz * x;
    const dz = fz * z + fx * x;
    const l = Math.sqrt(dx * dx + dz * dz) || 1;
    return new THREE.Vector3(dx / l, 0, dz / l);
  }

  /**
   * Stops are synchronised with the gait. The idle stance is staggered (left foot in front), so only one pose of the
   * cycle blends into it without dragging a planted foot: move.stopPhase. A stop therefore
   *   - coasts on (at most move.stopCoast s, speed held) until the cycle is one stop-time short of stopPhase, then
   *   - decelerates over exactly the time the cycle needs to reach stopPhase,
   * the walk / idle weights following the speed down. Returns the deceleration (m/s^2), or 0 while still coasting.
   */
  _planStop(sp, dt) {
    const mv = this.config.move;
    const f = Math.max(this.phaseRate, 0.6);
    const target = mv.stopPhase ?? 0;
    const d = (((target - this.phase) % 1) + 1) % 1; // cycle left to the matching pose
    // the stop lasts as long as the speed needs (tPlan) and must END on the matching pose, so it begins when exactly
    // that much of the cycle is left; until then the knight walks on (a heavy man takes the step he has started)
    const tPlan = Math.min(Math.max(mv.stopMin ?? 0.22, sp / (mv.maxStopDecel ?? 9)), Math.max(mv.stopMax ?? 0.5, mv.stopMin ?? 0.22));
    const need = f * tPlan;
    const inWindow = d <= need * 1.06 && d >= need * (mv.stopEarly ?? 0.65);
    this.coast = (this.coast || 0) + dt;
    if (!inWindow && sp > 0.5 && this.coast < (mv.stopCoast ?? 0.35)) return 0;
    const t = inWindow ? d / f : tPlan;
    this.stops.push({ from: +sp.toFixed(2), time: +t.toFixed(3), phase: +this.phase.toFixed(3), coast: +(this.coast - dt).toFixed(3), synced: inWindow });
    if (this.stops.length > 20) this.stops.shift();
    this.coast = 0;
    return sp / Math.max(t, 1e-3);
  }

  /** Authored root displacement [forward, left] (m) at clip time t. */
  _rootAt(rm, t) {
    const f = Math.min(Math.max(t * rm.fps, 0), rm.forward.length - 1);
    const i = Math.floor(f);
    const j = Math.min(i + 1, rm.forward.length - 1);
    const k = f - i;
    return [rm.forward[i] + (rm.forward[j] - rm.forward[i]) * k, rm.left[i] + (rm.left[j] - rm.left[i]) * k];
  }

  /**
   * Per rendered frame. The simulation (input buffer, action clocks, movement, pose, hit detection) advances in fixed
   * 1 / STEP_HZ steps, at most MAX_STEPS per frame; the root transform shown is interpolated between the last two steps.
   */
  update(dt) {
    const root = this.root;
    root.position.copy(this.pos);
    if (dt <= 0) {
      this._step(0);
      this.pos.copy(root.position);
      this.prevPos.copy(root.position);
      this.prevYaw = this.yaw;
      this.steps = 0;
      return;
    }
    this._acc += dt;
    let n = 0;
    while (this._acc >= STEP - 1e-6 && n < MAX_STEPS) {
      this.prevPos.copy(root.position);
      this.prevYaw = this.yaw;
      this._step(STEP);
      this._acc -= STEP;
      n++;
    }
    if (this._acc >= STEP) this._acc = 0; // backlog dropped: the game slows down rather than spiral
    if (this._acc < 0) this._acc = 0;
    this.steps = n;
    this.pos.copy(root.position);
    const a = Math.min(this._acc / STEP, 1);
    // shown one step behind the simulation, sliding from the previous step to the current one
    root.position.lerpVectors(this.prevPos, this.pos, a);
    root.rotation.y = this.prevYaw + angleDelta(this.prevYaw, this.yaw) * a;
  }

  _step(H) {
    this.clock += H;
    // hitstop: the knight's own clocks (action time, movement, mixer) crawl; stamina, buffer and the world do not
    let dt = H;
    if (this.hitstop > 0) {
      this.hitstop -= H;
      dt = H * CAMERA.hitstopScale;
    }
    this.time += dt;
    const cfg = this.config;
    const mv = cfg.move;
    const C = this.combat;
    C?.pre(H);
    const dir = this._inputDir();
    if (dir && this.forced) this.releaseForced();
    this._consume();

    // ---- action progress
    let lockMove = false;
    let osStep = null; // displacement of the action this step (world XZ)
    let capSpeed = Infinity;
    this.invuln = false;
    if (this.oneShot) {
      const os = this.oneShot;
      const def = os.def;
      // hold: the clock stalls at the top of the wind-up (charged heavy) or until touchdown (jump attack)
      let adv = dt;
      const hold = def.hold;
      if (hold && !os.holdDone && os.t * 1000 >= hold.at) {
        const cond = hold.while === 'charge' ? !!this.input.heavy : !this.grounded;
        if (cond && os.held * 1000 < hold.max) {
          os.held += dt;
          os.holding = true;
          adv = 0;
        } else {
          os.holdDone = true;
          os.holding = false;
          const ch = def.charge;
          if (ch && os.held * 1000 > ch.after) {
            os.charge = Math.min((os.held * 1000 - ch.after) / Math.max(hold.max - ch.after, 1), 1);
            C?.spend(ch.stamina, os.id, true);
            events.emit('swingStart', { action: os.id, charged: os.charge });
          }
        }
      }
      const msPrev = os.t * 1000;
      os.t += adv;
      const ms = os.t * 1000;
      lockMove = !def.mobile;
      if (def.mobile) capSpeed = def.speed ?? mv.walkSpeed;

      // facing: rolls turn to the stick, attacks to the stick or the lock target; during startup the lunge keeps
      // following a locked target, but only within track.angle of where the swing was first aimed
      if (def.turn && os.aimYaw !== null && ms < def.turn.until) this.yaw += angleDelta(this.yaw, os.aimYaw) * (1 - Math.exp(-def.turn.rate * dt));
      else if (def.kind === 'attack' && os.aim0 !== null && ms < (def.track?.until ?? 120)) {
        let aim = os.aim0;
        const bearing = def.track ? C?.lockBearing(this.root.position) ?? null : null;
        if (bearing !== null) {
          const lim = (def.track.angle * Math.PI) / 180;
          aim = os.aim0 + Math.min(Math.max(angleDelta(os.aim0, bearing), -lim), lim);
        }
        os.aimYaw = aim;
        this.yaw += angleDelta(this.yaw, aim) * (1 - Math.exp(-14 * dt));
      }

      // displacement: authored root motion at the warped clip time + the scripted travel curve
      let fwd = 0;
      let left = 0;
      const clipT = os.warp ? os.warp(ms) : os.t;
      if (os.rootMotion) {
        const now = this._rootAt(os.rootMotion, clipT);
        const k = def.rootScale ?? 1;
        const scale = def.charge?.rootScale ? k + (def.charge.rootScale - k) * os.charge : k;
        fwd = (now[0] - os.rmPrev[0]) * scale;
        left = (now[1] - os.rmPrev[1]) * scale;
        os.rmPrev = now;
      }
      let wx = 0;
      let wz = 0;
      if (os.moveCurve) {
        const [w0, w1] = def.move.window;
        const f = os.moveCurve(Math.min(Math.max((ms - w0) / (w1 - w0), 0), 1));
        const d = def.move.dist * (f - os.movePrev);
        os.movePrev = f;
        if (def.move.away && os.away) {
          wx = os.away[0] * -d; // dist is negative for "backwards": away = +
          wz = os.away[1] * -d;
        } else fwd += d;
      }
      {
        const s = Math.sin(this.yaw);
        const c = Math.cos(this.yaw);
        osStep = [s * fwd + c * left + wx, c * fwd - s * left + wz];
      }

      // jump: take-off, flight, landing
      if (def.takeoff !== undefined && !os.launched && ms >= def.takeoff) {
        os.launched = true;
        this.vy = mv.jumpSpeed;
        this.grounded = false;
        events.emit('jump', {});
      }

      // named moments, windows
      while (def.sfx && os.sfxI < def.sfx.length && ms >= def.sfx[os.sfxI][0]) events.emit('sfx', { name: def.sfx[os.sfxI++][1], action: os.id });
      if (def.trail) {
        const on = ms >= def.trail[0] && ms < def.trail[1];
        if (on !== os.trail) {
          os.trail = on;
          events.emit('trail', { on });
        }
      }
      if (def.kind === 'attack') {
        const on = ms >= def.startup && ms < def.startup + def.active;
        if (on !== os.active) {
          os.active = on;
          events.emit(on ? 'swingActive' : 'swingEnd', { action: os.id });
        }
      }
      if (def.iframes) this.invuln = ms >= def.iframes[0] && ms < def.iframes[1];
      if (def.heal && C) C.healTick(def.heal, msPrev, ms);

      // pose time
      if (os.action) os.action.time = Math.min(Math.max(clipT, 0), os.action.getClip().duration - 1e-4);

      // hand-over
      if (msPrev < def.moveAt && ms >= def.moveAt) this.handBackAt = this.clock;
      if (def.then && ms >= def.end) this._enter(def.then);
      else if (def.holdEnd) {
        /* death: lies where he fell until respawn() */
      } else if (ms >= def.end) this._exit();
      else if (!def.mobile && ms >= def.moveAt && this.grounded && (dir || this.input.block)) this._exit();
      if (this._consume()) osStep = null;
    }

    // ---- sprint (stamina-gated; running dry needs VITALS.sprintResume back before it re-engages)
    const stam = C ? C.stamina : 100;
    const wantSprint = !!this.input.run && !!dir && !this.oneShot && !this.input.block && !this.forced && !this.dead;
    if (this.sprintDry && stam >= VITALS.sprintResume) this.sprintDry = false;
    if (!this.sprinting && wantSprint && stam > 0 && !this.sprintDry) {
      this.sprinting = true;
      this.sprintT = 0;
      events.emit('sprint', { on: true });
    } else if (this.sprinting && (!wantSprint || stam <= 0)) {
      this.sprinting = false;
      this.sprintEndedAt = this.clock;
      if (stam <= 0) this.sprintDry = true;
      events.emit('sprint', { on: false });
    }
    if (this.sprinting) {
      this.sprintT += H;
      C?.drain(VITALS.sprintDrain * H);
    }

    // ---- facing (before the velocity: on his feet the knight moves where he faces)
    const wasBlocking = this.blocking;
    this.blocking = !this.oneShot && !this.dead && !this.forced && !this.frozen && !!this.input.block;
    if (this.blocking && !wasBlocking) {
      this.guardSpam = this.clock - this.guardEndedAt < INPUT.parrySpamTime / 1000;
      this.guardSince = this.clock;
      this._startOverlay('BlockEnter');
    } else if (!this.blocking && wasBlocking) this.guardEndedAt = this.clock;
    const lockYaw = !this.dead && C ? C.lockBearing(this.root.position) : null;
    const strafing = this.blocking || (lockYaw !== null && !this.sprinting && !lockMove);
    const yawBefore = this.yaw;
    let targetYaw = null;
    let maxRate = null;
    if (lockMove) targetYaw = null;
    else if (strafing && lockYaw !== null) {
      targetYaw = lockYaw;
      maxRate = MOVE.lock.turnRate;
    } else if (this.blocking) targetYaw = Math.atan2(-Math.sin(this.cameraRig.yaw), -Math.cos(this.cameraRig.yaw));
    else if (dir) targetYaw = Math.atan2(dir.x, dir.z);
    let yawErr = 0;
    if (targetYaw !== null) {
      yawErr = angleDelta(this.yaw, targetYaw);
      // a man in plate does not pivot on the spot: the turn rate is capped, lower at a run than at a walk, lowest at a sprint
      if (maxRate === null) {
        const runAmt = Math.min(Math.max((this.speed - mv.walkSpeed) / Math.max(mv.runSpeed - mv.walkSpeed, 1e-3), 0), 1);
        const spAmt = Math.min(Math.max((this.speed - mv.runSpeed) / Math.max(mv.sprintSpeed - mv.runSpeed, 1e-3), 0), 1);
        maxRate = (mv.turnRateWalk ?? 6.5) + ((mv.turnRateRun ?? 4.5) - (mv.turnRateWalk ?? 6.5)) * runAmt;
        maxRate += ((mv.turnRateSprint ?? maxRate) - maxRate) * spAmt;
      }
      const step = yawErr * (1 - Math.exp(-mv.turnSpeed * dt));
      const cap = maxRate * dt;
      this.yaw += Math.min(Math.max(step, -cap), cap);
      yawErr = angleDelta(this.yaw, targetYaw);
    }
    if (dt > 0) this.maxYawRate = Math.max(this.maxYawRate, Math.abs(angleDelta(yawBefore, this.yaw)) / dt);

    // ---- horizontal velocity
    const desired = _des.set(0, 0, 0);
    const spBefore = this.speed;
    if (this.oneShot && lockMove) {
      const os = this.oneShot;
      if (os.def.kind === 'jump') {
        // keeps the momentum carried into it; once landed it bleeds off during the landing recovery
        if (os.launched && this.grounded) {
          const k = Math.exp(-6 * dt);
          this.velocity.x *= k;
          this.velocity.z *= k;
        }
      } else if (!this.grounded && os.launched) {
        // jump attack still in the air: flies on
      } else if (osStep && dt > 0) this.velocity.set(osStep[0] / dt, 0, osStep[1] / dt);
      else this.velocity.set(0, 0, 0);
      this.stopRate = null;
    } else if (strafing) {
      // guard up or locked on: camera-relative movement with the body turned to the target (or the camera's forward)
      this.stopRate = null;
      let top = mv.blockSpeed;
      let acc = mv.blockAccel ?? mv.accel;
      let dec = mv.blockDecel ?? mv.decel;
      if (dir && !this.blocking) {
        // top speed by direction: an ellipse through the forward / side / back paces
        const L = MOVE.lock;
        const f = dir.x * Math.sin(this.yaw) + dir.z * Math.cos(this.yaw);
        const l = dir.x * Math.cos(this.yaw) - dir.z * Math.sin(this.yaw);
        const a = f >= 0 ? L.forward : L.back;
        top = 1 / Math.sqrt((f * f) / (a * a) + (l * l) / (L.side * L.side));
        if (this.walkToggle) top = Math.min(top, mv.walkSpeed);
        acc = L.accel;
        dec = L.decel;
      }
      top = Math.min(top, capSpeed);
      if (dir && !this.forced) desired.copy(dir).multiplyScalar(top);
      const rate = (desired.lengthSq() > this.velocity.lengthSq() ? acc : dec) * dt;
      const diff = _dif.copy(desired).sub(this.velocity);
      const dl = diff.length();
      if (dl <= rate) this.velocity.copy(desired);
      else this.velocity.addScaledVector(diff, rate / dl);
    } else {
      // on his feet: speed along the facing direction. Starts and stops take a few tenths of a second (the walk / idle
      // weights follow the speed, so the blend is as long as the speed ramp), reversals brake before they turn.
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      let sp = Math.max(this.velocity.x * fx + this.velocity.z * fz, 0);
      const moving = !!dir && !this.forced && !this.dead;
      let target = 0;
      if (moving) {
        const a = Math.abs(yawErr);
        const lo = mv.reverseSpeed ?? 0.3; // share of the top speed kept while the body is still turned away from the stick
        const turn = a > 2.2 ? lo : a > 0.9 ? 1 - ((a - 0.9) / 1.3) * (1 - lo) : 1;
        const top = this.sprinting ? mv.sprintSpeed : this.walkToggle ? mv.walkSpeed : mv.runSpeed;
        target = Math.min(top, capSpeed) * turn;
      }
      if (target >= sp) {
        sp = Math.min(sp + mv.accel * dt, target);
        this.stopRate = null;
        this.coast = 0;
      } else {
        if (!moving && !this.stopRate) this.stopRate = this._planStop(sp, dt);
        sp = Math.max(sp - (moving ? mv.decel : this.stopRate) * dt, target);
      }
      if (sp <= 1e-4) {
        this.stopRate = null;
        this.coast = 0;
      }
      this.velocity.set(fx * sp, 0, fz * sp);
    }
    this.speed = Math.sqrt(this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z);

    // ---- integrate
    const arena = cfg.move.arenaRadius;
    if (arena) {
      const px = this.root.position.x;
      const pz = this.root.position.z;
      const r = Math.sqrt(px * px + pz * pz);
      const band = mv.arenaBand ?? 3;
      const edge = (r - (arena - band)) / band;
      if (edge > 0 && r > 1e-6) {
        const out = (this.velocity.x * px + this.velocity.z * pz) / r;
        if (out > 0) {
          const k = out * Math.min(edge, 1);
          this.velocity.x -= (px / r) * k;
          this.velocity.z -= (pz / r) * k;
          this.speed = Math.sqrt(this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z);
        }
      }
    }
    this.root.position.x += this.velocity.x * dt;
    this.root.position.z += this.velocity.z * dt;
    if (!this.grounded) {
      this.vy -= mv.gravity * dt;
      this.root.position.y += this.vy * dt;
      if (this.root.position.y <= 0) {
        this.root.position.y = 0;
        this.vy = 0;
        this.grounded = true;
        events.emit('land', { hard: this.oneShot?.id === 'jumpAttack' });
      }
    }
    // world bounds + props + target bodies (after the move: covers walking, rolls and attack lunges alike)
    if (this.collide && this.collide(this.root.position)) this.blockedSteps++;
    this.root.rotation.y = this.yaw;

    // lean: forward into a start or a sprint, back into a stop (degrees, low-passed)
    {
      const fwdSp = this.oneShot && lockMove ? 0 : this.speed;
      const acc = dt > 0 && !(this.oneShot && lockMove) ? (fwdSp - spBefore) / dt : 0;
      let want = Math.min(Math.max(acc / mv.accel, -1), 1) * (MOVE.leanMax ?? 0) * (strafing ? 0.4 : 1);
      if (this.sprinting && this.sprintT * 1000 < MOVE.sprintLeanIn) want = MOVE.leanMax;
      this.lean += (want - this.lean) * (1 - Math.exp(-11 * dt));
    }

    // ---- hip twist (locked on, guard down): above a slow strafe the legs turn into the travel direction and run /
    // back-pedal along it, the torso is twisted back onto the target (see _additive). phi = travel direction off the facing.
    let phi = 0;
    {
      let want = 0;
      const free = strafing && !this.blocking && !(this.oneShot && lockMove) && this.grounded;
      if (free && this.speed > 0.05) {
        const fw = (this.velocity.x * Math.sin(this.yaw) + this.velocity.z * Math.cos(this.yaw)) / this.speed;
        const lf = (this.velocity.x * Math.cos(this.yaw) - this.velocity.z * Math.sin(this.yaw)) / this.speed;
        phi = Math.atan2(lf, fw);
        const a = Math.abs(phi);
        const T = MOVE.lock.twist;
        if (!this.backMode && a > T.backAt) this.backMode = true;
        else if (this.backMode && a < T.fwdAt) this.backMode = false;
        const k = smooth((this.speed - T.from) / (T.full - T.from));
        want = Math.min(Math.max(this.backMode ? phi - Math.sign(phi || 1) * Math.PI : phi, -T.max), T.max) * k;
      } else if (!free) this.backMode = false;
      this.twist += (want - this.twist) * (1 - Math.exp(-(MOVE.lock.twist.rate ?? 10) * dt));
      if (Math.abs(this.twist) < 1e-4 && want === 0) this.twist = 0;
    }

    // ---- locomotion weights
    const w = { Idle: 0, Walk: 0, Run: 0, Sprint: 0, WalkBack: 0, RunBack: 0, StrafeL: 0, StrafeR: 0 };
    this.dirSum = 1;
    // action lunges must not leak walk/run into the fading locomotion layer
    const s = this.oneShot && lockMove ? 0 : this.speed;
    const runBlend = mv.runBlendSpeed ?? mv.runSpeed;
    if (strafing) {
      const m = Math.min(s / mv.blockSpeed, 1);
      w.Idle = 1 - m;
      if (s > 1e-3) {
        // travel direction in the frame of the (twisted) legs. The clips are mixed in proportion to direction / clip
        // speed, so the blended stride covers exactly the ground the root does on both axes (no skating off-axis).
        const al = (this.velocity.lengthSq() > 1e-6 ? Math.atan2(this.velocity.x * Math.cos(this.yaw) - this.velocity.z * Math.sin(this.yaw), this.velocity.x * Math.sin(this.yaw) + this.velocity.z * Math.cos(this.yaw)) : 0) - this.twist; // +X is character-left at yaw 0
        const fwd = Math.cos(al);
        const left = Math.sin(al);
        const af = Math.abs(fwd);
        const alf = Math.abs(left);
        const side = left >= 0 ? 'StrafeL' : 'StrafeR';
        const vS = this.parts[side] ? this.clipSpeed[side] ?? mv.blockSpeed : mv.blockSpeed;
        let a = 'Walk';
        let b = 'Run';
        let r = Math.min(Math.max((s * af - mv.walkSpeed) / Math.max(runBlend - mv.walkSpeed, 1e-3), 0), 1);
        if (fwd < 0) {
          a = 'WalkBack';
          b = 'RunBack';
          const v0 = (this.clipSpeed.WalkBack ?? 0.72) * 1.25;
          r = this.parts.RunBack ? Math.min(Math.max((s * af - v0) / Math.max(MOVE.lock.back - v0, 1e-3), 0), 1) : 0;
        }
        const vF = (this.clipSpeed[a] ?? mv.walkSpeed) * (1 - r) + (this.clipSpeed[b] ?? mv.runSpeed) * r;
        const kF = af / vF;
        const kS = alf / vS;
        const D = Math.max(kF + kS, 1e-6);
        w[a] += (m * (kF / D)) * (1 - r);
        w[b] += (m * (kF / D)) * r;
        w[side] += m * (kS / D);
        this.dirSum = af + alf;
      }
    } else if (s < mv.walkSpeed) {
      w.Walk = s / mv.walkSpeed;
      w.Idle = 1 - w.Walk;
    } else if (s <= runBlend || !this.parts.Sprint) {
      w.Run = Math.min((s - mv.walkSpeed) / Math.max(runBlend - mv.walkSpeed, 1e-3), 1);
      w.Walk = 1 - w.Run;
    } else {
      w.Sprint = Math.min((s - runBlend) / Math.max(mv.sprintSpeed - runBlend, 1e-3), 1);
      w.Run = 1 - w.Sprint;
    }
    // states without a clip hand their weight to Idle
    for (const k of LOCO) {
      if (k !== 'Idle' && !this.parts[k]) {
        w.Idle += w[k];
        w[k] = 0;
      }
    }
    // slowing toward Idle (a stop) keeps its own, shorter ramp: the stop is planned to end on the gait pose that matches
    // the idle stance (_planStop), and weights that lag the speed further make the cycle fall short of it (feet drag)
    const lstep = dt / Math.max((w.Idle > this.lw.Idle + 1e-4 ? cfg.fade.locomotionStop ?? cfg.fade.locomotion : cfg.fade.locomotion) * 0.6, 1e-3);
    let sum = 0;
    for (const k of LOCO) {
      this.lw[k] = ramp(this.lw[k], w[k], lstep);
      sum += this.lw[k];
    }
    if (sum > 1e-5) for (const k of LOCO) this.lw[k] /= sum;
    else this.lw.Idle = 1;

    // ---- block overlay amounts
    this.blockAmt = ramp(this.blockAmt, this.blocking && this.parts.Block ? 1 : 0, dt / cfg.fade.block);
    this.moveAmt = ramp(this.moveAmt, this.blocking ? Math.min(s / (mv.blockSpeed * 0.4), 1) : this.moveAmt, dt / (cfg.fade.guardWalk ?? 0.18));

    // ---- overlay (BlockEnter): a short full-body clip over the guard while he stands still
    if (this.overlay) {
      const o = this.overlay;
      o.t += dt;
      const l = this._layerFor(o.action);
      o.action.time = Math.min(o.clip0 + (o.t / o.dur) * (o.clip1 - o.clip0), o.action.getClip().duration - 1e-4);
      if (!this.blocking || s > 0.3 || o.t >= o.dur) {
        l.target = 0;
        l.fade = o.t >= o.dur ? cfg.fade.overlayOut ?? 0.12 : cfg.fade.overlayCut ?? 0.06;
        this.overlay = null;
      }
    }

    // ---- action layers (linear clocks; the weight applied is the smoothstep of it, so cross-fades start and end at rest)
    for (const l of this.osLayers) l.w = ramp(l.w, l.target, dt / Math.max(l.fade, 1e-3));
    for (let i = this.osLayers.length - 1; i >= 0; i--) {
      const l = this.osLayers[i];
      if (l.w === 0 && l.target === 0) {
        l.action.stop();
        this.osLayers.splice(i, 1);
      }
    }
    if (this.forced) this.forced.w = Math.min(this.forced.w + dt / 0.2, 1);

    // ---- shared gait phase (keeps walk/run/strafe feet in sync, speed-matched to the ground)
    let wm = 0;
    let freq = 0;
    let ref = 0;
    for (const k of GAIT) {
      if (!this.parts[k]) continue;
      const lw = this.lw[k];
      if (lw <= 0) continue;
      const info = this.clipInfo[k];
      wm += lw;
      freq += (lw * Math.abs(info.timeScale)) / info.duration;
      ref += lw * (this.clipSpeed[k] ?? mv.walkSpeed);
    }
    const phasePrev = this.phase;
    if (wm > 1e-4) {
      // `ref` is the ground speed the blended pose covers at rate 1, Idle included (it contributes none): while the
      // walk fades in or out against Idle the cycle keeps its tempo and the stride shortens, so a planted foot stays put
      this.playbackRate = Math.min((s * this.dirSum) / Math.max(ref, 1e-3), mv.maxAnimRate ?? 1.35);
      this.phaseRate = (freq / wm) * this.playbackRate;
      this.phase = (this.phase + dt * this.phaseRate) % 1;
      // footfalls: the left foot peaks at phase 0, so it lands a quarter cycle later; the right one opposite
      if (s > 0.4 && wm > 0.3 && this.grounded && !(this.oneShot && lockMove)) {
        for (const [p, foot] of FOOTFALL) {
          const crossed = phasePrev <= this.phase ? phasePrev < p && this.phase >= p : phasePrev < p || this.phase >= p;
          if (crossed) events.emit('footstep', { foot, speed: s, sprint: this.sprinting, pos: this.root.position });
        }
      }
    } else {
      this.playbackRate = 0;
      this.phaseRate = 0;
      this.phase = mv.startPhase ?? 0; // standing: the next start begins as one foot leaves the ground, the other under the hip
    }
    this._wmPrev = wm;
    for (const k of GAIT) {
      if (!this.parts[k]) continue;
      const info = this.clipInfo[k];
      const ph = (this.phase + this.phaseOffset[k]) % 1;
      const t = (info.timeScale < 0 ? 1 - ph : ph) * info.duration;
      for (const a of this.parts[k]) a.time = t;
    }
    for (const k of ['Idle', 'Block']) {
      const p = this.parts[k];
      if (p) for (let g = 1; g < p.length; g++) p[g].time = p[0].time;
    }

    this._applyWeights();
    // The mixer only writes a bone when its blended value changed since the last frame, so anything this controller
    // rotates after the mixer (posture limiter, additive layers) would pile up on bones whose clip value holds still
    // (a frozen frame, a held pose). The post-processed bones are therefore put back to the mixer's own output first.
    for (const f of this.fx) {
      if (!f.saved) continue;
      f.bone.quaternion.copy(f.q);
      f.bone.position.copy(f.p);
    }
    this.mixer.update(dt);
    for (const f of this.fx) {
      f.q.copy(f.bone.quaternion);
      f.p.copy(f.bone.position);
      f.saved = true;
    }
    this._additive(dt);
    this._groundClamp(dt);

    // ---- reported state
    if (this.forced) {
      /* state set in forceClip */
    } else if (!this.oneShot) {
      if (this.blocking) this._setState('Block');
      else if (this.sprinting && s > mv.runSpeed + 0.2) this._setState('Sprint');
      else if (s > (mv.walkSpeed + mv.runSpeed) * 0.5) this._setState('Run');
      else if (s > 0.15) this._setState('Walk');
      else this._setState('Idle');
    } else if (this.oneShot.def.mobile) this._setState(this.oneShot.report);

    // ---- hit detection on the pose of this step
    C?.post(H);
  }

  _startOverlay(state) {
    if (this.speed > 0.3 || !this.actions[state]) return;
    const action = this._claim(state);
    const l = this._layerFor(action);
    l.target = 1;
    l.fade = this.config.fade.overlayIn ?? 0.05;
    const d = action.getClip().duration;
    this.overlay = { action, t: 0, dur: INPUT.guardStartup / 1000 + 0.04, clip0: 0.03, clip1: d - 0.01 };
    action.time = 0.03;
  }

  /** Start the recoil layer: amp 1 = a hit taken, less for a blocked one. */
  kickBack(amp = 1, side = 1) {
    this.kick = { t: 0, amp, side };
  }

  /**
   * Procedural layers on top of the evaluated pose (the clips of the library are generic, the knight is not):
   *   idle  : the upper arms are brought `idlePose.armsIn` degrees toward the torso (the library idle holds them wide)
   *   recoil: a kick through spine, neck and head - sharp attack, slower recovery - on a hit taken (kickBack(1)) or,
   *           smaller, on a blocked one; alternates sides
   *   lean  : the spine leans into a start or a sprint and back into a stop (this.lean, degrees)
   *   flask : the left hand is brought to the visor (two-bone IK) and the head tips back while the heal action drinks
   */
  _additive(dt) {
    const A = this.add;
    if (!A) return;
    const cfg = this.config;
    let osW = 0;
    for (const l of this.osLayers) osW += smooth(l.w);
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    const armsIn = ((cfg.idlePose?.armsIn ?? 0) * Math.PI) / 180;
    const wIdle = this.lw.Idle * (1 - Math.min(osW, 1)) * (1 - this.blockAmt) * (this.forced ? 1 - this.forced.w : 1);
    // recoil envelope
    const H = cfg.hitRecoil;
    if (this.kick && H) {
      const k = this.kick;
      k.t += dt;
      this.recoil = k.amp * Math.sin((Math.min(k.t / H.attack, 1) * Math.PI) / 2) * Math.exp(-Math.max(k.t - H.attack, 0) / H.decay);
      this.recoilSide = k.side;
      if (k.t > H.attack + H.decay * 5) {
        this.kick = null;
        this.recoil = 0;
      }
    } else this.recoil = 0;
    // flask pose weight
    const os = this.oneShot;
    let healT = 0;
    if (os?.def.pose) {
      const ms = os.t * 1000;
      const [a, b] = os.def.pose;
      healT = smooth((ms - a) / 250) * (1 - smooth((ms - (b - 250)) / 250));
    }
    this.healW = ramp(this.healW || 0, healT, dt / 0.1);
    // the sip: the head tips back only while the flask is at the visor
    let sipT = 0;
    if (os?.def.pose) {
      const ms = os.t * 1000;
      const [a, b] = os.def.sip || os.def.pose;
      sipT = smooth((ms - a) / 220) * (1 - smooth((ms - (b - 200)) / 200));
    }
    this.sipW = ramp(this.sipW || 0, sipT, dt / 0.1);
    if (this.flask) this.flask.visible = this.healW > 0.04;
    const lean = (this.lean || 0) * (1 - Math.min(osW, 1));
    const tw = this.twist * (1 - Math.min(osW, 1)) * (this.forced ? 1 - this.forced.w : 1);
    if (!(armsIn && wIdle > 1e-3) && !(this.recoil > 1e-3) && Math.abs(lean) < 0.05 && this.healW < 1e-3 && Math.abs(tw) < 1e-3) return;
    this.root.updateMatrixWorld(true); // parents' world orientations for this frame's pose
    // ---- hip twist: the pelvis (and the legs with it) turns into the travel direction; the spine takes it back out below
    if (Math.abs(tw) >= 1e-3 && this.pelvis) {
      rotateWorld(this.pelvis, _q1.setFromAxisAngle(_b.set(0, 1, 0), tw));
      this.pelvis.updateMatrixWorld(true);
    }
    if (armsIn && wIdle > 1e-3 && A.armL && A.armR) {
      _a.set(sy, 0, cy); // character forward
      rotateWorld(A.armL, _q1.setFromAxisAngle(_a, -armsIn * wIdle));
      rotateWorld(A.armR, _q1.setFromAxisAngle(_a, armsIn * wIdle));
    }
    // ---- spine: recoil (back, with a twist) + lean (forward positive) + the drinker's head
    if (this.recoil > 1e-3 || Math.abs(lean) >= 0.05 || this.sipW > 1e-3 || Math.abs(tw) >= 1e-3) {
      const k = (this.recoil * Math.PI) / 180;
      const lk = (lean * Math.PI) / 180;
      _a.set(cy, 0, -sy); // character left: a positive turn about it leans the torso forward
      _b.set(0, 1, 0);
      for (const [bone, pitch, twist, leanShare, drink, untwist] of A.spine) {
        if (!bone) continue;
        _q1.setFromAxisAngle(_a, -(H?.pitch ?? 0) * pitch * k + lk * leanShare - drink * 0.42 * this.sipW);
        _q2.setFromAxisAngle(_b, (H?.twist ?? 0) * twist * k * (this.recoilSide || 1) - tw * untwist);
        rotateWorld(bone, _q1.premultiply(_q2));
        bone.updateMatrixWorld(true);
      }
    }
    // ---- flask: left hand to the visor
    if (this.healW > 1e-3 && A.armL && A.foreL && A.handL && A.head) {
      A.armL.updateMatrixWorld(true);
      const S = _c.setFromMatrixPosition(A.armL.matrixWorld);
      const K = _d.setFromMatrixPosition(A.foreL.matrixWorld);
      const E = _e.setFromMatrixPosition(A.handL.matrixWorld);
      // wrist a hand's breadth in front of and below the mouth, to the left of the centre line (the flask tips in from the side)
      const P = this.config.healPose || {};
      const [gf, gl, gu] = P.wrist || [0.2, 0.1, 0.0];
      const goal = _f.setFromMatrixPosition(A.head.matrixWorld);
      goal.x += sy * gf + cy * gl;
      goal.z += cy * gf - sy * gl;
      goal.y += gu + (P.sipLift ?? 0.04) * this.sipW;
      const tgt = _g.copy(E).lerp(goal, this.healW);
      const up = _h.subVectors(K, S);
      const lo = _a.subVectors(E, K);
      const l1 = up.length();
      const l2 = lo.length();
      const d = Math.min(Math.max(S.distanceTo(tgt), Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4);
      const bend0 = up.angleTo(lo);
      const bend1 = Math.PI - Math.acos(Math.min(Math.max((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1), 1));
      const axis = _b.crossVectors(up, lo);
      if (axis.lengthSq() < 1e-8) axis.set(sy, 0, cy);
      rotateWorld(A.foreL, _q1.setFromAxisAngle(axis.normalize(), bend1 - bend0));
      A.foreL.updateMatrixWorld(true);
      E.setFromMatrixPosition(A.handL.matrixWorld);
      _q2.setFromUnitVectors(_a.subVectors(E, S).normalize(), _h.subVectors(tgt, S).normalize());
      rotateWorld(A.armL, _q2);
      A.armL.updateMatrixWorld(true);
      // swivel: the elbow goes out to the left and up, so the forearm comes to the mouth from the side and the shield
      // strapped to it stays beside the head instead of in front of the visor
      const [pf, pl, pu] = P.elbow || [0.1, 1, -0.25];
      const n = _a.subVectors(tgt, S).normalize();
      K.setFromMatrixPosition(A.foreL.matrixWorld);
      const cur = _h.subVectors(K, S).addScaledVector(n, -_h.dot(n));
      const want = _e.set(sy * pf + cy * pl, pu, cy * pf - sy * pl);
      want.addScaledVector(n, -want.dot(n));
      if (cur.lengthSq() > 1e-8 && want.lengthSq() > 1e-8) {
        cur.normalize();
        want.normalize();
        const ang = Math.atan2(_b.crossVectors(cur, want).dot(n), cur.dot(want));
        rotateWorld(A.armL, _q1.setFromAxisAngle(n, ang * this.healW));
        A.armL.updateMatrixWorld(true);
      }
      // wrist: roll the forearm so the fist tips the flask toward the mouth
      if (P.wristRoll && A.handL) {
        A.foreL.updateMatrixWorld(true);
        K.setFromMatrixPosition(A.foreL.matrixWorld);
        E.setFromMatrixPosition(A.handL.matrixWorld);
        rotateWorld(A.handL, _q1.setFromAxisAngle(_a.subVectors(E, K).normalize(), P.wristRoll * this.healW));
        rotateWorld(A.handL, _q1.setFromAxisAngle(_b.set(cy, 0, -sy), (P.wristTip ?? 0) * this.sipW));
      }
    }
  }

  /**
   * Cross-fading two crouched poses (combo hand-offs) or a deep lunge can drive the feet through the floor for a few
   * frames. After the pose is evaluated the model is lifted by exactly the deficit of the lowest foot joint against
   * its contact height (and eased back down), so the soles never go under the flagstones. Not applied while the body
   * itself lies on the ground (roll, death).
   */
  _groundClamp(dt) {
    const g = this.config.ground;
    const [toeL, toeR, footL, footR] = this.groundBones;
    if (!g || !toeL || !toeR || !footL || !footR) return;
    const os = this.oneShot;
    const off = os && (os.state === 'Roll' || os.state === 'Death' || os.state === 'Knockdown');
    this.model.position.y = 0;
    this.root.updateMatrixWorld(true);
    // (the clips keyed from the video references are authored within the limits already: config.posture.skip)
    const free = off || (os && this.config.posture?.skip?.includes(os.state));
    this.postureW = ramp(this.postureW, free ? 0 : 1, dt / (free && !off ? 0.1 : 0.25));
    this.raise = this.config.posture && this.legs && this.postureW > 0 ? this._limitCrouch(this.config.posture) : 0;
    if (this.raise > this.groundMin.maxRaise) this.groundMin.maxRaise = this.raise;
    if (this.legs && this.config.footLock) this._footLock(dt, off || !this.grounded || !!this.forced || !this.footLockOn);
    const y0 = this.root.position.y;
    const h = (b) => this._gp.setFromMatrixPosition(b.matrixWorld).y - y0;
    const ball = Math.min(h(toeL), h(toeR));
    const ankle = Math.min(h(footL), h(footR));
    const deficit = off ? 0 : Math.max(g.ball - ball, g.ankle - ankle, 0);
    this.lift = deficit >= this.lift ? deficit : Math.max(deficit, this.lift - g.release * dt);
    this.model.position.y = this.lift;
    const m = this.groundMin;
    if (!off && dt > 0) {
      if (ball + this.lift < m.lowestBall) m.lowestBall = ball + this.lift;
      if (ankle + this.lift < m.lowestAnkle) m.lowestAnkle = ankle + this.lift;
      if (this.lift > m.maxLift) m.maxLift = this.lift;
    }
  }

  /**
   * Foot lock. A foot that the evaluated pose puts flat on the ground is pinned where it stands (world XZ) for as long
   * as it stays down: cross-fades (idle -> walk on a start, into and out of an attack), the posture limiter and
   * residual speed mismatches then no longer drag a planted foot across the flagstones. The leg is re-solved with
   * two-bone IK onto the pin; the pin gives way past `max` metres (the foot then drags at that offset instead of
   * stretching the leg), creeps back slowly while he stands, and the offset is blended out once the foot lifts.
   */
  _footLock(dt, off) {
    const F = this.config.footLock;
    const g = this.config.ground;
    const y0 = this.root.position.y;
    const toes = this.groundBones;
    const still = !this.oneShot && this.speed < 0.05;
    for (let i = 0; i < 2; i++) {
      const l = this.legs[i];
      const L = this.footLock[i];
      const A = _a.setFromMatrixPosition(l.foot.matrixWorld);
      const ty = _b.setFromMatrixPosition(toes[i].matrixWorld).y - y0;
      const planted = !off && dt > 0 && A.y - y0 < g.ankle + F.ankle && ty < g.ball + F.ball;
      if (planted) {
        if (!L.locked) {
          L.locked = true;
          L.lx = A.x + L.ox;
          L.lz = A.z + L.oz;
        }
        // slow creep back under the body (faster while he just stands: the stance re-forms)
        const k = 1 - Math.exp(-dt / (still ? F.creepIdle : F.creep));
        L.lx += (A.x - L.lx) * k;
        L.lz += (A.z - L.lz) * k;
        let ox = L.lx - A.x;
        let oz = L.lz - A.z;
        const d = Math.sqrt(ox * ox + oz * oz);
        if (d > F.max) {
          ox *= F.max / d;
          oz *= F.max / d;
          L.lx = A.x + ox;
          L.lz = A.z + oz;
        }
        L.ox = ox;
        L.oz = oz;
      } else {
        L.locked = false;
        const k = off && dt > 0 ? 0 : Math.exp(-dt / F.release);
        L.ox *= k;
        L.oz *= k;
      }
      if (L.ox * L.ox + L.oz * L.oz < 1e-8) continue;
      this._solveLeg(l, _g.set(A.x + L.ox, A.y, A.z + L.oz));
    }
  }

  /** Two-bone IK: put the ankle of leg `l` on `target` (world), keeping the sole oriented as animated. */
  _solveLeg(l, target) {
    const H = _a.setFromMatrixPosition(l.thigh.matrixWorld);
    const K = _b.setFromMatrixPosition(l.calf.matrixWorld);
    const A = _c.setFromMatrixPosition(l.foot.matrixWorld);
    l.foot.getWorldQuaternion(l.footQ);
    const up = _d.subVectors(K, H);
    const lo = _e.subVectors(A, K);
    const l1 = up.length();
    const l2 = lo.length();
    const d = Math.min(Math.max(H.distanceTo(target), Math.abs(l1 - l2) + 1e-4), (l1 + l2) * 0.998);
    const bend0 = up.angleTo(lo);
    const bend1 = Math.PI - Math.acos(Math.min(Math.max((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1), 1));
    const axis = _f.crossVectors(up, lo);
    if (axis.lengthSq() < 1e-10) axis.set(1, 0, 0).transformDirection(l.thigh.matrixWorld);
    rotateWorld(l.calf, _q1.setFromAxisAngle(axis.normalize(), bend1 - bend0));
    l.calf.updateMatrixWorld(true);
    A.setFromMatrixPosition(l.foot.matrixWorld);
    _q2.setFromUnitVectors(_d.subVectors(A, H).normalize(), _e.subVectors(target, H).normalize());
    rotateWorld(l.thigh, _q2);
    if (l.tasset) rotateWorld(l.tasset, _q1.identity().slerp(_q2, 0.6));
    l.thigh.updateMatrixWorld(true);
    l.tasset?.updateMatrixWorld(true);
    l.calf.getWorldQuaternion(_q1).invert();
    l.foot.quaternion.copy(_q1.multiply(l.footQ));
    l.foot.updateMatrixWorld(true);
  }

  /**
   * Posture limiter. The light attacks of the clip library drop into a near-kneel (pelvis down to 0.36 m, the leading
   * knee up at belly height), which reads as an acrobat rather than a man in plate, folds the tabards into the hip
   * crease and drives the thighs through the fauld. Three corrections, all pose-driven (no state, so no pops):
   *   1. below `posture.height` only the share `posture.keep` of the pelvis dip survives - the pelvis is raised;
   *   2. both legs are re-solved with two-bone IK onto the feet the clip planted; a foot the raised hip can no longer
   *      reach is drawn in toward the hip (up to `maxPull` m: a shorter lunge stance), and only then is the raise capped;
   *   3. hip flexion beyond `flex.from` degrees (thigh against the pelvis' own down axis) is compressed to the share
   *      `flex.keep`; the knee then bends just enough to put the ankle back at its animated height, so a planted foot
   *      stays on the ground (it lands a little further forward) and a tucked jump keeps its feet up.
   * Returns the raise applied (m).
   */
  _limitCrouch(P) {
    const pelvis = this.pelvis;
    const y0 = this.root.position.y;
    const hy = _a.setFromMatrixPosition(pelvis.matrixWorld).y - y0;
    const W = this.postureW;
    let raise = hy < P.height ? (P.height - hy) * (1 - P.keep) * W : 0;
    const maxPull = (P.maxPull ?? 0) * W;
    for (const l of this.legs) {
      _a.setFromMatrixPosition(l.thigh.matrixWorld);
      _b.setFromMatrixPosition(l.calf.matrixWorld);
      l.target.setFromMatrixPosition(l.foot.matrixWorld);
      l.foot.getWorldQuaternion(l.footQ);
      l.len = (_a.distanceTo(_b) + _b.distanceTo(l.target)) * 0.995;
      l.moved = false;
      if (raise > 0) {
        const h = Math.max(Math.sqrt((_a.x - l.target.x) * (_a.x - l.target.x) + (_a.z - l.target.z) * (_a.z - l.target.z)) - maxPull, 0);
        const room = l.target.y + Math.sqrt(Math.max(l.len * l.len - h * h, 0)) - _a.y; // how far this hip can rise with the foot drawn in
        raise = Math.min(raise, Math.max(room, 0));
      }
    }
    if (raise >= 1e-4) {
      pelvis.parent.getWorldQuaternion(_q1).invert();
      pelvis.position.add(_c.set(0, raise / (pelvis.parent.getWorldScale(_d).y || 1), 0).applyQuaternion(_q1));
      pelvis.updateMatrixWorld(true);
      for (const l of this.legs) {
        // stance: draw the foot in until the raised hip reaches it
        const H = _a.setFromMatrixPosition(l.thigh.matrixWorld);
        const h = Math.sqrt((H.x - l.target.x) * (H.x - l.target.x) + (H.z - l.target.z) * (H.z - l.target.z));
        const hMax = Math.sqrt(Math.max(l.len * l.len - (H.y - l.target.y) ** 2, 0));
        if (h > hMax && h > 1e-5) {
          l.target.x = H.x + ((l.target.x - H.x) * hMax) / h;
          l.target.z = H.z + ((l.target.z - H.z) * hMax) / h;
        }
        // 1. knee: bend to the angle that puts the ankle at the right distance from the hip
        const K = _b.setFromMatrixPosition(l.calf.matrixWorld);
        const A = _c.setFromMatrixPosition(l.foot.matrixWorld);
        const up = _d.subVectors(K, H);
        const lo = _e.subVectors(A, K);
        const l1 = up.length();
        const l2 = lo.length();
        const d = Math.min(Math.max(H.distanceTo(l.target), Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4);
        const bend0 = up.angleTo(lo);
        const bend1 = Math.PI - Math.acos(Math.min(Math.max((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1), 1));
        const axis = _f.crossVectors(up, lo);
        if (axis.lengthSq() < 1e-10) axis.set(1, 0, 0).transformDirection(l.thigh.matrixWorld);
        rotateWorld(l.calf, _q1.setFromAxisAngle(axis.normalize(), bend1 - bend0));
        l.calf.updateMatrixWorld(true);
        // 2. hip: swing the whole leg so the ankle lands on its target
        A.setFromMatrixPosition(l.foot.matrixWorld);
        _q2.setFromUnitVectors(_d.subVectors(A, H).normalize(), _e.subVectors(l.target, H).normalize());
        rotateWorld(l.thigh, _q2);
        // the tasset is driven by baked keys that follow the thigh: give it the same correction (it rides ~60 % of the hip swing)
        if (l.tasset) rotateWorld(l.tasset, _q1.identity().slerp(_q2, 0.6));
        l.thigh.updateMatrixWorld(true);
        l.tasset?.updateMatrixWorld(true);
        l.moved = true;
      }
    }
    // 3. hip flexion
    const F = P.flex;
    if (F && W > 0) {
      pelvis.getWorldQuaternion(_q1);
      const down = _g.copy(this.pelvisDown).applyQuaternion(_q1);
      const fwd = _h.copy(this.pelvisFwd).applyQuaternion(_q1);
      const from = (F.from * Math.PI) / 180;
      for (const l of this.legs) {
        const H = _a.setFromMatrixPosition(l.thigh.matrixWorld);
        const K = _b.setFromMatrixPosition(l.calf.matrixWorld);
        const dir = _d.subVectors(K, H).normalize();
        const flex = Math.acos(Math.min(Math.max(dir.dot(down), -1), 1));
        if (flex <= from || dir.dot(fwd) <= 0) continue;
        const delta = (flex - from) * (1 - F.keep) * W;
        const A0y = _c.setFromMatrixPosition(l.foot.matrixWorld).y;
        _q2.setFromAxisAngle(_f.crossVectors(dir, down).normalize(), delta);
        rotateWorld(l.thigh, _q2);
        if (l.tasset) rotateWorld(l.tasset, _q3b.identity().slerp(_q2, 0.6));
        l.thigh.updateMatrixWorld(true);
        l.tasset?.updateMatrixWorld(true);
        // knee: bend until the ankle is back at its animated height (a cos t + b sin t = c for the rotated shin)
        K.setFromMatrixPosition(l.calf.matrixWorld);
        const lo = _e.setFromMatrixPosition(l.foot.matrixWorld).sub(K);
        if (K.y + lo.y < A0y - 1e-4) {
          const axis = _f.crossVectors(_d.subVectors(K, H), lo);
          if (axis.lengthSq() < 1e-10) axis.set(1, 0, 0).transformDirection(l.thigh.matrixWorld);
          axis.normalize();
          const a = lo.y;
          const b = _c.crossVectors(axis, lo).y;
          const R = Math.sqrt(a * a + b * b);
          const phi = Math.atan2(b, a);
          const c = Math.min(Math.max((A0y - K.y) / (R || 1), -1), 1);
          let t = phi - Math.acos(c);
          if (t < 0) t = phi + Math.acos(c);
          t = Math.min(Math.max(t, 0), 1.6);
          rotateWorld(l.calf, _q2.setFromAxisAngle(axis, t));
          l.calf.updateMatrixWorld(true);
        }
        l.moved = true;
      }
    }
    // feet: keep the soles oriented as animated
    for (const l of this.legs) {
      if (!l.moved) continue;
      l.calf.getWorldQuaternion(_q1).invert();
      l.foot.quaternion.copy(_q1.multiply(l.footQ));
      l.foot.updateMatrixWorld(true);
    }
    return raise;
  }

  _applyWeights() {
    const forcedK = this.forced ? 1 - this.forced.w : 1;
    let osW = 0;
    for (const l of this.osLayers) osW += smooth(l.w);
    const base = (1 - Math.min(osW, 1)) * forcedK;
    const hasBlock = !!this.parts.Block;
    this.groups.forEach((g, gi) => {
      // standing: the whole body takes the guard stance; moving: only the masked share does
      const bw = hasBlock ? this.blockAmt * (1 + (g.mask - 1) * this.moveAmt) : 0;
      for (const k of LOCO) this.parts[k]?.[gi].setEffectiveWeight(this.lw[k] * (1 - bw) * base);
      if (hasBlock) this.parts.Block[gi].setEffectiveWeight(bw * base);
    });
    for (const l of this.osLayers) l.action.setEffectiveWeight(smooth(l.w) * forcedK);
    if (this.forced) this.forced.action.setEffectiveWeight(this.forced.w);
  }

  /** Snapshot for HUD / tests. */
  debug() {
    const weights = {};
    const top = this.groups.length - 1;
    for (const [k, p] of Object.entries(this.parts)) {
      const lo = p[0].getEffectiveWeight();
      const up = p[top].getEffectiveWeight();
      if (lo > 0.001 || up > 0.001) weights[k] = Math.abs(lo - up) < 0.005 ? +lo.toFixed(2) : `${lo.toFixed(2)}/${up.toFixed(2)}`;
    }
    for (const l of this.osLayers) if (l.w > 0.001) weights[Object.keys(this.actions).find((k) => this.actions[k] === l.action) || '?'] = +l.w.toFixed(2);
    return {
      state: this.state,
      speed: +this.speed.toFixed(2),
      playbackRate: +(this.playbackRate || 0).toFixed(2),
      yaw: +this.yaw.toFixed(2),
      weights,
      blockAmt: +this.blockAmt.toFixed(2),
      moveAmt: +this.moveAmt.toFixed(2),
      grounded: this.grounded,
      oneShot: this.oneShot ? { id: this.oneShot.id, state: this.oneShot.state, t: +this.oneShot.t.toFixed(3), duration: +this.oneShot.duration.toFixed(2), clip: !!this.oneShot.action || !ACTIONS[this.oneShot.id].clip, rootMotion: !!this.oneShot.rootMotion, active: this.oneShot.active, holding: this.oneShot.holding, charge: +this.oneShot.charge.toFixed(2) } : null,
      sprinting: this.sprinting,
      invuln: this.invuln,
      buffer: this.buffer ? this.buffer.type : null,
      hitstop: this.hitstop > 0,
      steps: this.steps,
    };
  }
}

/** Low-pass a vector track in place: `passes` rounds of a (1, 2, 1) / 4 kernel over neighbouring keys; the end keys stay. */
function smoothTrack(track, passes = 2) {
  const v = track.values;
  const n = track.times.length;
  const dim = v.length / n;
  const tmp = new Float32Array(v.length);
  for (let p = 0; p < passes; p++) {
    tmp.set(v);
    for (let i = 1; i < n - 1; i++) for (let c = 0; c < dim; c++) v[i * dim + c] = (tmp[(i - 1) * dim + c] + 2 * tmp[i * dim + c] + tmp[(i + 1) * dim + c]) / 4;
  }
}

/**
 * Motion measure of a clip: M(t) = integral of (sum of weight x bone speed + base) dt, sampled at 240 Hz. `base` (m/s)
 * keeps M strictly increasing through held poses. Returns { dt, M: Float64Array, total }.
 */
function motionTable(clip, model, bones, base = 0.5) {
  const mixer = new THREE.AnimationMixer(model);
  const a = mixer.clipAction(clip);
  a.play();
  const dt = 1 / 240;
  const n = Math.ceil(clip.duration / dt) + 1;
  const M = new Float64Array(n);
  const prev = bones.map(() => new THREE.Vector3());
  const p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    mixer.setTime(Math.min(i * dt, clip.duration - 1e-4));
    model.updateMatrixWorld(true);
    let sp = 0;
    bones.forEach(([b, w], bi) => {
      p.setFromMatrixPosition(b.matrixWorld);
      if (i > 0) sp += w * p.distanceTo(prev[bi]);
      prev[bi].copy(p);
    });
    M[i] = i > 0 ? M[i - 1] + sp + base * dt : 0;
  }
  a.stop();
  mixer.uncacheClip(clip);
  mixer.uncacheRoot(model);
  return { dt, M, total: M[n - 1] };
}

/** Time warp through [ms, clip seconds] knots, interpolated (monotone cubic) in the clip's motion measure. */
function arcWarp(T, knots) {
  const { dt, M } = T;
  const n = M.length;
  const at = (t) => {
    const f = Math.min(Math.max(t / dt, 0), n - 1);
    const i = Math.min(Math.floor(f), n - 2);
    return M[i] + (M[i + 1] - M[i]) * (f - i);
  };
  const inv = (m) => {
    if (m <= M[0]) return 0;
    if (m >= M[n - 1]) return (n - 1) * dt;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (M[mid] <= m) lo = mid;
      else hi = mid;
    }
    return (lo + (m - M[lo]) / Math.max(M[hi] - M[lo], 1e-12)) * dt;
  };
  const curve = makeCurve(knots.map(([ms, t]) => [ms, at(t)]));
  const f = (ms) => inv(curve(ms));
  f.x0 = curve.x0;
  f.x1 = curve.x1;
  return f;
}

/**
 * Phase (0..1) of the gait cycle of an in-place locomotion clip: the fundamental of
 * (left foot height - right foot height). Used to line up walk / run / strafe footfalls.
 */
function gaitPhase(mixer, clip, model, footL, footR) {
  const a = mixer.clipAction(clip);
  a.play();
  const N = 48;
  let sx = 0;
  let sy = 0;
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    mixer.setTime((clip.duration * i) / N);
    model.updateMatrixWorld(true);
    const d = p.setFromMatrixPosition(footL.matrixWorld).y - q.setFromMatrixPosition(footR.matrixWorld).y;
    sx += d * Math.cos((2 * Math.PI * i) / N);
    sy += d * Math.sin((2 * Math.PI * i) / N);
  }
  a.stop();
  mixer.uncacheClip(clip);
  // clip time fraction at which the left foot peaks; offsetting by it aligns that event to phase 0
  return ((Math.atan2(sy, sx) / (2 * Math.PI)) % 1 + 1) % 1;
}

/**
 * Fly an airborne clip lower. The library's dodge is a head-high dive (pelvis at 1.16 m) into a roll - a gymnast, not
 * a man in plate. For every key of the pelvis track the clearance of the whole figure over the floor is measured (all
 * joints + the corners of the rigid props) and the pelvis is dropped by (1 - keep) of whatever exceeds `floor`: the body
 * skims the ground through the dive, while every frame that already touches it (take-off, the roll itself, the
 * recovery) is left exactly as authored. Returns the largest drop (m).
 */
function lowerArc(clip, model, pelvis, { floor = 0.14, keep = 0.3 } = {}) {
  const track = clip.tracks.find((t) => t.name === `${pelvis.name}.position`);
  if (!track) return 0;
  const mixer = new THREE.AnimationMixer(model);
  const action = mixer.clipAction(clip);
  action.play();
  const bones = [];
  const props = [];
  pelvis.traverse((o) => {
    // (the pelvis subtree only: the root bone and any floor-level helper stay at the origin)
    if (o.isBone) bones.push(o);
    else if (o.isMesh && !o.isSkinnedMesh && o.parent?.isBone) {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      props.push(o);
    }
  });
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const y0 = model.getWorldPosition(new THREE.Vector3()).y;
  const drops = [];
  for (let i = 0; i < track.times.length; i++) {
    mixer.setTime(track.times[i]);
    model.updateMatrixWorld(true);
    let low = Infinity;
    for (const b of bones) low = Math.min(low, p.setFromMatrixPosition(b.matrixWorld).y);
    for (const o of props) {
      const bb = o.geometry.boundingBox;
      for (let c = 0; c < 8; c++) low = Math.min(low, p.set(c & 1 ? bb.max.x : bb.min.x, c & 2 ? bb.max.y : bb.min.y, c & 4 ? bb.max.z : bb.min.z).applyMatrix4(o.matrixWorld).y);
    }
    drops.push(Math.max(low - y0 - floor, 0) * (1 - keep));
  }
  action.stop();
  mixer.uncacheClip(clip);
  mixer.uncacheRoot(model);
  // world-down in the space of the pelvis' parent (the root bone is never animated)
  pelvis.parent.updateWorldMatrix(true, false);
  pelvis.parent.matrixWorld.decompose(p, q, s);
  const down = new THREE.Vector3(0, -1, 0).applyQuaternion(q.invert()).divideScalar(s.y || 1);
  const v = track.values;
  let max = 0;
  for (let i = 0; i < drops.length; i++) {
    // light smoothing over neighbouring keys keeps the velocity of the arc continuous
    const d = (drops[Math.max(i - 1, 0)] + 2 * drops[i] + drops[Math.min(i + 1, drops.length - 1)]) / 4;
    v[i * 3] += down.x * d;
    v[i * 3 + 1] += down.y * d;
    v[i * 3 + 2] += down.z * d;
    if (d > max) max = d;
  }
  return max;
}

/**
 * Remove net horizontal drift from the root bone's translation track so clips
 * play in place (linear detrend in world-horizontal axes; hip sway is kept).
 * Loops that are already in place are left untouched.
 */
function stripRootMotion(clip, rootBone) {
  const track = clip.tracks.find((t) => t.name === `${rootBone.name}.position`);
  if (!track || track.times.length < 2) return;
  const q = new THREE.Quaternion();
  if (rootBone.parent) rootBone.parent.getWorldQuaternion(q);
  const qi = q.clone().invert();
  const v = track.values;
  const n = track.times.length;
  const first = new THREE.Vector3().fromArray(v, 0).applyQuaternion(q);
  const last = new THREE.Vector3().fromArray(v, (n - 1) * 3).applyQuaternion(q);
  const drift = last.sub(first).setY(0);
  if (drift.length() < 1e-4 * Math.max(1, first.length())) return;
  const t0 = track.times[0];
  const span = track.times[n - 1] - t0 || 1;
  const p = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    p.fromArray(v, i * 3);
    d.copy(drift).multiplyScalar((track.times[i] - t0) / span).applyQuaternion(qi);
    p.sub(d).toArray(v, i * 3);
  }
}
