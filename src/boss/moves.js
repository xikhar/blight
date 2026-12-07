// Data-driven move player for the Gate-Mother.
// A move (see moves.json) is a list of named phases with durations in ms and a set of keyframed tracks:
//   limb targets   hand_l hand_r foot_l foot_r   [x,y,z] in "root" space (root frame, y = height above the floor),
//                  "anchor" space (root frame frozen at move start) or "world"; key.hold freezes the limb where it is;
//                  key.aim shifts z by how far the target is from the move's nominal distance
//   body channels  body_pos body_rot(pitch up, yaw left, roll left-up; degrees) pelvis_pos pelvis_rot
//                  neck(yaw, pitch, droop) look head_roll gate furnace fold_l/r pole_l/r knee_l/r curl_l/r splay_l/r
//                  drum_l/r shake
//   root motion    root [dx,dz] (metres, cumulative, in the creature's current facing) and root_yaw [deg]
// plus events (sfx / vfx / camera shake / hazards) and hits (attack shapes active for a phase).
// Keys are placed by phase: { p:"strike", f:1, v:[...], e:"inQuart" } = reach v at the END of phase "strike".
// A track eases from wherever the creature is at move start (limbs: the live gait position), so every move blends
// in over its first key and limbs are handed back to the gait after their last key.
import * as THREE from 'three';
import { EASE, clamp, damp, rotY, DEG } from './mathx.js';

export const CHANNEL_DEFAULTS = {
  body_pos: [0, 0, 0], body_rot: [0, 0, 0], pelvis_pos: [0, 0, 0], pelvis_rot: [0, 0, 0],
  neck: [0, 0, 1], look: [1], head_roll: [0], gate: [0], furnace: [0.35],
  fold_l: [0], fold_r: [0], pole_l: [0.7, 1, 0], pole_r: [-0.7, 1, 0], knee_l: [0.8, 0.7, 0.55], knee_r: [-0.8, 0.7, 0.55],
  curl_l: [0.25], curl_r: [0.25], splay_l: [1], splay_r: [1], drum_l: [0], drum_r: [0], shake: [0], stance: [1],
};
export const LIMB_TRACKS = ['hand_l', 'hand_r', 'foot_l', 'foot_r'];
const ROOT_TRACKS = { root: 2, root_yaw: 1 };
export const TRACKING = { fast: 160, slow: 30, lockMs: 150, fastShare: 0.65 };

// Heavy-limb eases: a strike accelerates at a steady rate and then cruises (no last-frame whip), a withdraw
// drags off the floor slowly.
EASE.heavy = (t) => (t < 0.7 ? t * t : 0.49 + 1.4 * (t - 0.7)) / 0.91; // peak speed 1.54 x average, reached at 70 %
EASE.inSine = (t) => 1 - Math.cos((t * Math.PI) / 2);
EASE.outSine = (t) => Math.sin((t * Math.PI) / 2);
EASE.inOutSine = (t) => 0.5 - 0.5 * Math.cos(Math.PI * t);
// fast pass: a strike that is at full speed after its first third and stays there (peak speed only 1.2 x the average,
// so a short strike fits under the wrist speed cap and still lands accelerating, never as a one-frame jump)
EASE.snap = (t) => (t < 0.35 ? (t * t) / 0.5775 : (t - 0.175) / 0.825);
// anticipation: dips 8 % the wrong way first, then goes (wind-ups that coil before they rise)
EASE.antic = (t) => (t < 0.3 ? -0.08 * Math.sin((t / 0.3) * Math.PI) : 0) + t * t * (3 - 2 * t);

/**
 * Proportions the keyframes were authored against are stored in moves.json ("authored": arm reach, leg reach,
 * ribcage height, hand/foot home spots). At load every positional key is rescaled to the rig that is actually
 * loaded, so a key is in effect a reach fraction / body-height fraction:
 *   hand keys   x,z about the shoulder line by (arm reach now / authored), y by the same factor
 *   foot keys   by the leg reach ratio,  body_pos / pelvis_pos by the ribcage-height ratio,
 *   root motion and aim distances by the arm reach ratio.
 * With the authored rig the factors are exactly 1.
 */
export function rigScale(json, rig) {
  const a = json.authored;
  if (!a || !rig) return { arm: 1, leg: 1, body: 1 };
  const sum = (segs) => segs.reduce((t, s) => t + s.length, 0);
  return { arm: sum(rig.arm.segments) / a.armReach, leg: sum(rig.leg.segments) / a.legReach, body: rig.ribcage.centre[1] / a.bodyHeight };
}

export function compileMoves(json, rig = null) {
  const out = {};
  const k = rigScale(json, rig);
  for (const name in json.moves) out[name] = compileMove(name, json.moves[name], k);
  return out;
}

function scaleKey(ch, v, k) {
  if (!v) return v;
  if (ch === 'hand_l' || ch === 'hand_r' || ch === 'root') return v.map((x) => x * k.arm);
  if (ch === 'foot_l' || ch === 'foot_r') return v.map((x) => x * k.leg);
  if (ch === 'body_pos' || ch === 'pelvis_pos') return v.map((x) => x * k.body);
  return v;
}

function compileMove(name, def, k = { arm: 1, leg: 1, body: 1 }) {
  if (k.arm !== 1 || k.leg !== 1 || k.body !== 1) {
    def = JSON.parse(JSON.stringify(def));
    for (const ch in def.tracks || {}) for (const key of def.tracks[ch].keys) if (key.v != null && Array.isArray(key.v)) key.v = scaleKey(ch, key.v, k);
    if (def.aim) for (const f of ['nominal', 'min', 'max']) def.aim[f] *= k.arm;
  }
  const phases = []; let t = 0;
  for (const [pn, ms] of def.phases) { phases.push({ name: pn, start: t, ms }); t += ms; }
  const total = t;
  const at = (p, f = 1) => { const ph = phases.find((x) => x.name === p); if (!ph) throw new Error(`move ${name}: unknown phase "${p}"`); return ph.start + ph.ms * f; };
  const tracks = {};
  for (const ch in def.tracks || {}) {
    const src = def.tracks[ch];
    const isLimb = LIMB_TRACKS.includes(ch);
    if (!isLimb && !(ch in CHANNEL_DEFAULTS) && !(ch in ROOT_TRACKS)) throw new Error(`move ${name}: unknown channel "${ch}"`);
    const keys = src.keys.map((k) => ({ t: at(k.p, k.f ?? 1), v: k.v == null ? null : Array.isArray(k.v) ? k.v.slice() : [k.v], e: k.e || 'inOutCubic', aim: k.aim === true ? 1 : k.aim || 0, hold: !!k.hold }));
    for (let i = 1; i < keys.length; i++) if (keys[i].t < keys[i - 1].t) throw new Error(`move ${name}/${ch}: keys out of order at ${keys[i].t} ms`);
    for (const k of keys) { if (!EASE[k.e]) throw new Error(`move ${name}/${ch}: unknown ease "${k.e}"`); if (!k.hold && !k.v) throw new Error(`move ${name}/${ch}: key without value`); }
    tracks[ch] = { ch, isLimb, space: src.space || 'root', keep: !!src.keep, keys };
  }
  const hits = (def.hits || []).map((h) => ({ ...h, t0: h.phase ? at(h.phase, 0) : h.t0, t1: h.phase ? at(h.phase, 1) : h.t1 }));
  hits.sort((a, b) => a.t0 - b.t0);
  const events = (def.events || []).map((e) => ({ ...e, t: at(e.p, e.f ?? 0) }));
  for (const ph of phases) events.push({ t: ph.start, type: 'phase', name: ph.name });
  events.sort((a, b) => a.t - b.t);
  const windup = hits.length ? hits[0].t0 : null;
  const tracking = def.tracking || (hits.length ? 'attack' : 'none');
  // commit: yaw and aim distance freeze 150 ms before the first active frame, or earlier at the end of the phase
  // named by def.commit (a leap commits at take-off, not in mid-air)
  let lockT = windup == null ? null : Math.max(0, windup - TRACKING.lockMs);
  if (def.commit) lockT = lockT == null ? at(def.commit, def.commitF ?? 1) : Math.min(lockT, at(def.commit, def.commitF ?? 1));
  // fast pass: strings. Between two hits the creature may turn toward the target again (def.retrack, deg/s) and re-aim
  // its reach (def.reaim); both stop 150 ms before the next active window. relocks = [{ from, lock }] per later hit.
  const relocks = [];
  { let end = -1; for (const h of hits) { if (end >= 0 && h.t0 > end + 1) relocks.push({ from: end, lock: Math.max(end, h.t0 - TRACKING.lockMs) }); end = Math.max(end, h.t1); } }
  const lastHitEnd = hits.length ? Math.max(...hits.map((h) => h.t1)) : null;
  // cancel: the earliest moment the AI may leave the recovery (ms). Default: 1000 ms of punish window after the last hit.
  const cancelT = lastHitEnd == null ? (def.cancel != null ? def.cancel : total) : Math.min(total, lastHitEnd + (def.punish ?? 1000));
  return { name, def, phases, total, tracks, hits, events, windup, tracking, lockT, aim: def.aim || null, relocks, retrack: def.retrack || 0, reaim: !!def.reaim, lastHitEnd, cancelT };
}

// Fairness rules from the design doc (2.3), checked over the compiled table. Returns one row per move.
export function validateMoves(compiled) {
  const rows = [];
  for (const name in compiled) {
    const m = compiled[name], issues = [];
    const row = { move: name, category: m.def.category, total: m.total, tell: m.windup, actives: m.hits.map((h) => Math.round(h.t1 - h.t0)), recovery: null, issues };
    if (m.hits.length) {
      if (m.windup < 400) issues.push(`tell ${m.windup} ms < 400`);
      let lastEnd = 0;
      m.hits.forEach((h, i) => {
        const a = h.t1 - h.t0;
        if (h.kind === 'sustained' || h.kind === 'ring') { /* long by design: a vent / an expanding ring */ }
        else if (h.kind === 'sweep') { if (a < 70 || a > 240) issues.push(`sweep active ${a} ms outside 70-240`); }
        else if (a < 70 || a > 130) issues.push(`active ${a} ms outside 70-130`);
        if (i > 0 && h.t0 > lastEnd) { const gap = h.t0 - m.hits[i - 1].t0; if (gap < 450 && h.kind !== 'ring' && m.hits[i - 1].kind !== 'ring') issues.push(`string gap ${gap} ms < 450`); }
        lastEnd = Math.max(lastEnd, h.t1);
      });
      row.recovery = m.total - lastEnd;
      if (row.recovery < 1000) issues.push(`recovery ${row.recovery} ms < 1000`);
      const hold = m.phases.find((p) => p.name === 'hold');
      if (hold && hold.ms < 150) issues.push(`wind-up hold ${hold.ms} ms < 150`);
      const bait = m.phases.find((p) => p.name === 'bait');
      if (bait && bait.ms < 240) issues.push(`end-pose hold ${bait.ms} ms < 240`);
      if (m.lockT == null || m.windup - m.lockT < 150 - 1e-6) { if (m.windup >= 150) issues.push('yaw lock < 150 ms before active'); }
      if (!m.events.some((e) => e.type === 'tell')) issues.push('no tell event (audio cue) at the anticipation pose');
      // fast pass: every later hit of a string has its own cue no later than 300 ms before it, and the turn toward the
      // target stops 150 ms before each of them; a jump is readable for at least 900 ms; the punish window is real
      const starts = [...new Set(m.hits.filter((h) => h.kind !== 'ring').map((h) => h.t0))].sort((a, b) => a - b);
      starts.slice(1).forEach((t0, i) => { if (t0 - starts[i] < 200) return; if (!m.events.some((e) => e.type === 'tell' && e.t > starts[i] && e.t <= t0 - 240)) issues.push(`hit at ${t0} ms has no tell cue of its own`); });
      if (m.def.group === 'jump' && m.windup < 900) issues.push(`jump lands ${m.windup} ms after its first cue (< 900)`);
      if (m.cancelT - m.lastHitEnd < 800) issues.push(`punish window ${m.cancelT - m.lastHitEnd} ms < 800`);
      row.punish = m.cancelT - m.lastHitEnd; row.strikes = starts.length;
    }
    row.ok = issues.length === 0;
    rows.push(row);
  }
  return rows;
}

const _v = new THREE.Vector3();

export class MovePlayer {
  constructor(compiled, emit) {
    this.moves = compiled;
    this.emit = emit;
    this.ch = {};
    for (const k in CHANNEL_DEFAULTS) this.ch[k] = CHANNEL_DEFAULTS[k].slice();
    this.limb = {};
    for (const l of LIMB_TRACKS) this.limb[l] = { active: false, pos: new THREE.Vector3() };
    this.rootDelta = new THREE.Vector2();
    this.yawDelta = 0;
    this.cur = null; this.t = 0; this.speed = 1; this.paused = false;
    this.released = [];
    this.trackRate = null;
    this.aimD = 0;
    this.queue = [];
  }
  get name() { return this.cur ? this.cur.name : null; }
  get phase() {
    if (!this.cur) return null;
    let p = this.cur.phases[0];
    for (const ph of this.cur.phases) if (this.t >= ph.start) p = ph;
    return p.name;
  }

  play(name, ctx, opts = {}) {
    const m = this.moves[name];
    if (!m) throw new Error(`unknown move "${name}"`);
    if (this.cur) this._end(ctx, true);
    this.cur = m; this.t = opts.startMs || 0; this.done = false; this.loopHold = false;
    this.anchorPos = ctx.root.pos.clone(); this.anchorYaw = ctx.root.yaw;
    this.aimLatched = false; this.aimD = 0;
    this.run = {};
    for (const ch in m.tracks) {
      const tr = m.tracks[ch];
      const r = { seg: -1, enter: null, last: null, released: false };
      if (tr.isLimb) { r.start = ctx.limbWorld(ch).clone(); r.enter = r.start.clone(); r.last = r.start.clone(); this.limb[ch].active = true; this.limb[ch].pos.copy(r.start); }
      else if (ch in ROOT_TRACKS) { r.start = new Array(ROOT_TRACKS[ch]).fill(0); r.prev = r.start.slice(); }
      else r.start = this.ch[ch].slice();
      this.run[ch] = r;
    }
    this.hitState = m.hits.map(() => 0);
    this.evIdx = 0;
    this.emit('move_start', { move: name, total: m.total });
    return m;
  }

  stop(ctx) { if (this.cur) this._end(ctx, true); }

  _end(ctx, interrupted) {
    const m = this.cur;
    m.hits.forEach((h, i) => { if (this.hitState[i] === 1) { this.hitState[i] = 2; this.emit('active_end', { move: m.name, hit: h }); } });
    for (const l of LIMB_TRACKS) if (this.limb[l].active) { this.limb[l].active = false; this.released.push(l); }
    this.cur = null;
    this.emit('move_end', { move: m.name, interrupted });
  }

  _resolveLimb(tr, key, ctx, out) {
    const v = key.v;
    _v.set(v[0], v[1], v[2] + key.aim * this.aimD);
    if (tr.space === 'world') return out.copy(_v);
    if (tr.space === 'anchor') return rotY(out, _v, this.anchorYaw).add(this.anchorPos);
    return rotY(out, _v, ctx.root.yaw).add(ctx.root.pos);
  }

  update(dt, ctx) {
    this.rootDelta.set(0, 0); this.yawDelta = 0; this.trackRate = null;
    const m = this.cur;
    if (!m) {
      for (const k in CHANNEL_DEFAULTS) { const d = CHANNEL_DEFAULTS[k], c = this.ch[k]; for (let i = 0; i < d.length; i++) c[i] = damp(c[i], d[i], 5, dt); }
      return;
    }
    const prevT = this.t;
    if (!this.paused) this.t = Math.min(this.t + dt * 1000 * this.speed, m.total);
    const t = this.t;
    // aim: live until the yaw lock, frozen after it (no tracking after the commit)
    let relock = null;
    for (const w of m.relocks) if (t > w.from && t < w.lock) relock = w;
    if (m.aim && !this.aimLatched) {
      // def.aimOrigin: the distance is measured from where the move started (root travel so far is added back), so a
      // leap that keeps tracking in the air does not shorten its own jump as it closes on the target
      const gone = m.def.aimOrigin && this.run.root ? this.run.root.prev[1] : 0;
      this.aimD = clamp(ctx.targetDist + gone, m.aim.min, m.aim.max) - m.aim.nominal;
      if (m.lockT != null && t >= m.lockT) this.aimLatched = true;
    } else if (m.aim && m.reaim && relock) {
      // between the hits of a string the reach follows the target again, at a limited rate (no jump in the keys)
      const gone = m.def.aimOrigin && this.run.root ? this.run.root.prev[1] : 0;
      const want = clamp(ctx.targetDist + gone, m.aim.min, m.aim.max) - m.aim.nominal, lim = 7 * dt;
      this.aimD += clamp(want - this.aimD, -lim, lim);
    }
    // yaw tracking budget (deg/s)
    if (m.tracking === 'attack') {
      this.trackRate = t < m.windup * TRACKING.fastShare ? TRACKING.fast : t < m.lockT ? TRACKING.slow : 0;
      if (m.def.trackScale != null) this.trackRate *= m.def.trackScale;
      if (relock && m.retrack) this.trackRate = m.retrack;
    } else if (m.tracking === 'free') this.trackRate = TRACKING.fast * (m.def.trackScale ?? 1);
    else if (m.tracking === 'slow') this.trackRate = TRACKING.slow;
    else this.trackRate = 0;

    for (const ch in m.tracks) {
      const tr = m.tracks[ch], r = this.run[ch], keys = tr.keys;
      const lastT = keys[keys.length - 1].t;
      // segment index: the key we are heading to
      let j = keys.length;
      for (let i = 0; i < keys.length; i++) if (t <= keys[i].t) { j = i; break; }
      if (tr.isLimb) {
        const L = this.limb[ch];
        if (r.released) continue;
        if (j !== r.seg) {
          // entering a new segment: start from the exact value of every key just passed (a hold key keeps the
          // previous start), so holds freeze at the key pose and not at wherever the last frame happened to be
          for (let i = Math.max(0, r.seg + 1); i <= j; i++) { const pk = i - 1; if (pk >= 0 && pk < keys.length && !keys[pk].hold) this._resolveLimb(tr, keys[pk], ctx, r.enter); }
          if (r.seg === -2 && j > 0) { /* started mid-move */ }
          r.seg = j;
        }
        if (j >= keys.length) {
          if (tr.keep && t < m.total) { const k = keys[keys.length - 1]; if (k.hold) L.pos.copy(r.enter); else this._resolveLimb(tr, k, ctx, L.pos); r.last.copy(L.pos); continue; }
          r.released = true; L.active = false; this.released.push(ch); continue;
        }
        const k1 = keys[j], t0 = j === 0 ? 0 : keys[j - 1].t;
        const u = k1.t > t0 ? EASE[k1.e](clamp((t - t0) / (k1.t - t0), 0, 1)) : 1;
        const from = _from, to = _to;
        if (j === 0 || keys[j - 1].hold) from.copy(r.enter); else this._resolveLimb(tr, keys[j - 1], ctx, from);
        if (k1.hold) to.copy(r.enter); else this._resolveLimb(tr, k1, ctx, to);
        L.pos.lerpVectors(from, to, u);
        if (L.pos.y < 0) L.pos.y = 0;
        r.last.copy(L.pos);
      } else {
        const n = ch in ROOT_TRACKS ? ROOT_TRACKS[ch] : CHANNEL_DEFAULTS[ch].length;
        const val = _arr;
        if (j >= keys.length) { const k = keys[keys.length - 1]; for (let i = 0; i < n; i++) val[i] = k.v[i] + (ch === 'root' && i === 1 ? k.aim * this.aimD : 0); }
        else {
          const k1 = keys[j], t0 = j === 0 ? 0 : keys[j - 1].t;
          const u = k1.t > t0 ? EASE[k1.e](clamp((t - t0) / (k1.t - t0), 0, 1)) : 1;
          for (let i = 0; i < n; i++) {
            const aimAdd = (k, idx) => (ch === 'root' && idx === 1 ? k.aim * this.aimD : 0);
            const a = j === 0 ? r.start[i] : keys[j - 1].v[i] + aimAdd(keys[j - 1], i);
            val[i] = a + (k1.v[i] + aimAdd(k1, i) - a) * u;
          }
        }
        if (ch === 'root') { this.rootDelta.set(val[0] - r.prev[0], val[1] - r.prev[1]); r.prev[0] = val[0]; r.prev[1] = val[1]; }
        else if (ch === 'root_yaw') { this.yawDelta = (val[0] - r.prev[0]) * DEG; r.prev[0] = val[0]; }
        else for (let i = 0; i < n; i++) this.ch[ch][i] = val[i];
      }
    }
    // channels without a track drift back to neutral
    for (const k in CHANNEL_DEFAULTS) if (!m.tracks[k]) { const d = CHANNEL_DEFAULTS[k], c = this.ch[k]; for (let i = 0; i < d.length; i++) c[i] = damp(c[i], d[i], 5, dt); }

    // events and hit windows crossed this frame
    while (this.evIdx < m.events.length && m.events[this.evIdx].t <= t) {
      const e = m.events[this.evIdx++];
      if (e.stage && e.stage !== (ctx.phase >= 2 ? 'p2' : 'p1')) continue; // phase-gated events (fire patches, enders)
      if (e.t >= prevT || prevT === 0 || this.evIdx <= m.events.length) this.emit(e.type, { move: m.name, ...e });
    }
    m.hits.forEach((h, i) => {
      if (this.hitState[i] === 0 && t >= h.t0) { if (h.stage && h.stage !== (ctx.phase >= 2 ? 'p2' : 'p1')) { this.hitState[i] = 2; return; } this.hitState[i] = 1; this.emit('active_start', { move: m.name, hit: h }); }
      if (this.hitState[i] === 1 && t >= h.t1) { this.hitState[i] = 2; this.emit('active_end', { move: m.name, hit: h }); }
    });
    if (t >= m.total && !this.paused) {
      if (m.def.loop) { this.loopHold = true; return; }
      const next = m.def.next;
      this._end(ctx, false);
      if (next) this.play(next, ctx);
      else if (this.queue.length) this.play(this.queue.shift(), ctx);
    }
  }
}
const _from = new THREE.Vector3(), _to = new THREE.Vector3(), _arr = [0, 0, 0];

/** root travel still to come in the move being played, in the creature's frame: out = [dx, dz] (0 when it has no root track) */
MovePlayer.prototype.rootRemaining = function (out = [0, 0]) {
  out[0] = 0; out[1] = 0;
  const m = this.cur, tr = m && m.tracks.root; if (!tr) return out;
  const k = tr.keys[tr.keys.length - 1], r = this.run.root;
  out[0] = k.v[0] - r.prev[0]; out[1] = k.v[1] + k.aim * this.aimD - r.prev[1];
  return out;
};
