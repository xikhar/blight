// Boss AI (docs/soulslike_design.md 2.3 - 2.5), fast pass: aggressive, still fair, data-driven.
//   - the move table is built at load from whatever src/boss/moves.json holds (category 'attack', its bands, stage,
//     cooldown, group, punish window, hits, events) plus the band weights in its "ai" block; nothing here names a move
//     except through tags / groups / the json's own follow-up list
//   - tempo: an attack is committed until its CANCEL POINT (last active frame + the move's punish window, never under
//     0.8 s). From there the AI either chains straight into the next attack (the player stayed in range), or drops the
//     rest of the recovery and repositions for a short gap (movement while recovering), or - when its aggression meter
//     is spent, after 2-3 strings - takes a breather. That is what gives one attack or string every ~3 s in phase 1
//     and ~2.2 s in phase 2 instead of one every 6 s.
//   - selector: distance band -> weights -> minus cooldowns (per move and per group: jumps, ranged, area, grabs) /
//     immediate repeats / wrong phase / blocked lanes -> reads (he backed off: gap closers; flank: backhands, scissor,
//     whirl; leg-hugging: area moves; roll spam: delayed moves; heal: the hop, the leap or the lob) -> weighted pick
//   - evasive hops between attacks: a hop that turns it to face a target behind it, a backward spring that is followed
//     at once by a gap closer or the lob, a side hop instead of the slow strafe
//   - tracking and the yaw lock before every active window live in the move player (src/boss/moves.js); the validator
//     below checks every attack against the fairness rules and logs what breaks them
//   - arena: leash to the hall floor inset, pier avoidance for gap closers and hops, breakable piers break when a
//     strike or the ram lands on them
//   - `difficulty` (0.25 .. 2, ?difficulty=) scales gaps, breathers, punish windows, chaining and the meter
//   - fix round: JUMPS ARE PART OF THE NORMAL FIGHT. If it has not left the ground for jumpEvery seconds it does so next:
//     a leap, the double-arm crash or the hop slam when one fits the distance, otherwise a backward spring straight into
//     one (that spring -> leap is also a regular pattern at close and mid range, not only an answer to leg-hugging).
//     A chain out of a recovery never puts a hit closer than chainTell ms to the cancel point (he may be mid-swing in the
//     punish window): a quick opener waits out the difference in the recovery pose first. Phase 2: shorter breathers, cheaper strings, and beyond 7.5 m it does not idle, it closes.
import * as THREE from 'three';

export const AI_TUNING = {
  gap: { p1: [0.2, 0.5], p2: [0.05, 0.2] }, // idle beat after the cancel point when it does not chain (s)
  breather: { p1: [1.2, 1.7], p2: [0.5, 0.8] }, // forced rest when the aggression meter is spent (s)
  chain: { p1: 0.5, p2: 0.85 }, // chance to go straight into the next attack at the cancel point (player in reach)
  punishScale: { p1: 1, p2: 0.75 }, // on each move's punish window (never under 0.8 s)
  aggression: { max: 100, regen: { p1: 9, p2: 12 }, busyRegen: { p1: 4, p2: 6 }, restRegen: 45, cost: { single: 12, string: 34, jump: 28, ranged: 18, area: 24, grab: 24 }, costP2: { single: 9, string: 22, jump: 20, ranged: 14, area: 18, grab: 20 }, min: 14 },
  groupCooldown: { jump: { p1: 4.5, p2: 2.8 }, ranged: { p1: 7, p2: 4.5 }, area: { p1: 6, p2: 4.5 }, grab: { p1: 12, p2: 9 } },
  jumpEvery: { p1: 13, p2: 10 }, // s without a jump before one is forced
  springLeap: { p1: 0.1, p2: 0.14 }, // chance per pick (close / mid, nothing forced) of the backward spring -> leap pattern
  chainTell: 620, // ms: the least time between a cancel point and the first active frame of the move chained into
  farGap: { p1: 0.25, p2: 0.08 }, // idle beat when he is beyond 7.5 m at the cancel point: it closes instead of idling
  openerDelay: 0.8, // after control returns, before the opener's wind-up starts
  orbit: [4.4, 5.4], // strafe radius between attacks
  healPunish: { delay: 0.25, chance: [0.55, 0.8], cooldown: 7, minDist: 4 },
  flank: { angle: [50, 130], hold: 1.3, cooldown: 4 }, // player parked on one side (deg off its facing) for `hold` s
  hug: { window: 8, limit: 4 }, // s in the under band within the window
  rollSpam: { count: 3, window: 2 },
  backOff: 1.6, // m gained on it during the last attack = "he backed off"
  hops: { turnCooldown: 2.5, springCooldown: 7, sideCooldown: 4.5, sideChance: { p1: 0.25, p2: 0.4 }, ventChance: 0.22 },
  maxDamage: 55, // % of player HP from one hit (design 2.4)
  maxString: 85, // % of player HP from one whole move if every hit lands
  pierClear: 1.5, // m kept between a gap closer's lane and an intact pier
  settle: 0.3, // s it may wait for its limbs before a strike
  defaultWeight: 8,
};
const DEG = Math.PI / 180;
const wrapPi = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
const family = (n) => n.replace(/_(l|r)$/, '').replace(/\d+$/, '').replace(/_(feint|burst|delay)$/, '');
const lerp = (a, b, t) => a + (b - a) * t;
const isJump = (r) => r.group === 'jump' && /leap|pounce|hop/.test(r.name); // leaves the ground (the ram charge does not)

/** the most a move can deal if every one of its hits lands: one hit per active window (the largest), plus hazards */
export function stringDamage(m) {
  const by = new Map();
  for (const h of m.hits) { const k = Math.round(h.t0 / 50); by.set(k, Math.max(by.get(k) || 0, (h.damage || 0) * (h.tickMs ? Math.max(1, Math.floor((h.t1 - h.t0) / h.tickMs)) : 1))); }
  let sum = 0; for (const v of by.values()) sum += v;
  for (const e of m.events) if ((e.type === 'hazard' || e.type === 'projectile') && !e.lingerMs) sum += e.count ? 0 : (e.damage || 0);
  return sum;
}

/** One row per attack: what the selector needs, derived from the compiled move. */
const RETIRED = new Set(['whirl_slam']);
export function buildMoveTable(boss) {
  const bandsCfg = boss.movesData?.ai?.bands || {};
  const rows = [];
  for (const m of Object.values(boss.moves)) {
    const d = m.def;
    if (d.category !== 'attack') continue;
    if (RETIRED.has(m.name)) continue; // removed from the fight (user request): the spin on the spot
    const hazards = m.events.filter((e) => e.type === 'hazard' || e.type === 'projectile');
    if (!m.hits.length && !hazards.length) continue;
    if (m.events.some((e) => e.type === 'phase_change')) continue; // scripted: the phase transition
    const stage = d.stage || (d.phase2 ? ['p2'] : ['p1', 'p2']);
    const bands = (d.bands && d.bands.length ? d.bands : Object.keys(bandsCfg).filter((b) => bandsCfg[b][m.name] != null));
    if (!bands.length) continue;
    const tags = new Set(d.tags || []);
    if (hazards.some((e) => !e.stage) || m.hits.some((h) => h.shape === 'cone')) tags.add('ranged');
    if (d.commit || (m.aim && m.aim.max > 6.5) || /charge|pounce|leap|lunge|grab|hop/i.test(m.name)) tags.add('gapcloser');
    if (m.hits.some((h) => h.react === 'grab')) tags.add('grab');
    if (m.hits.some((h) => h.block === false) || m.events.some((e) => e.unblockable)) tags.add('unblockable');
    if (m.hits.some((h) => h.kind === 'strike' || (h.kind === 'sustained' && h.shape === 'capsule'))) tags.add('heavy');
    if (m.hits.some((h) => h.kind === 'sweep')) tags.add('sweep');
    if (m.hits.some((h) => h.shape === 'ring') && m.hits.every((h) => h.shape === 'ring')) tags.add('aoe');
    if (m.phases.some((p) => /delay|feint/i.test(p.name)) || /delay|feint/.test(m.name)) tags.add('delay');
    if (stage.length === 1 && stage[0] === 'p2') tags.add('phase2');
    const strikes = new Set(m.hits.filter((h) => h.kind !== 'ring').map((h) => h.t0)).size;
    const group = d.group || (tags.has('grab') ? 'grab' : tags.has('ranged') ? 'ranged' : tags.has('aoe') ? 'area' : d.commit ? 'jump' : strikes > 1 ? 'string' : 'single');
    const weights = {};
    for (const b of bands) weights[b] = bandsCfg[b]?.[m.name] ?? AI_TUNING.defaultWeight;
    const travel = m.tracks.root ? Math.max(...m.tracks.root.keys.map((k) => Math.hypot(k.v[0], k.v[1]))) : 0;
    rows.push({ name: m.name, family: family(m.name), move: m, bands, stage, weights, tags, group, strikes, side: d.side || null, cooldown: d.cooldown || 0, total: m.total / 1000, tell: m.windup ?? 0, aim: m.aim, travel,
      cancel: (m.cancelT ?? m.total) / 1000, lastHit: (m.lastHitEnd ?? m.total) / 1000,
      maxDamage: Math.max(0, ...m.hits.map((h) => h.damage || 0), ...hazards.map((h) => h.damage || 0)), stringDamage: stringDamage(m) });
  }
  return rows;
}

/** Fairness rules (design 2.3 / 2.4) over the table; returns the list of violations (also logged once). */
export function validateTable(boss, table) {
  const out = [];
  const base = Object.fromEntries((boss.fairness || []).map((r) => [r.move, r]));
  for (const r of table) {
    const issues = [...(base[r.name]?.issues || [])];
    if (r.move.hits.length && r.tell < 400) issues.push(`tell ${r.tell} ms < 400`);
    if (r.maxDamage > AI_TUNING.maxDamage) issues.push(`damage ${r.maxDamage} > ${AI_TUNING.maxDamage} % (clamped at run time)`);
    if (r.stringDamage > AI_TUNING.maxString && !r.move.hits.some((h) => h.tickMs)) issues.push(`whole move ${r.stringDamage} > ${AI_TUNING.maxString} % (clamped at run time)`);
    if (r.tags.has('gapcloser') && r.group !== 'string' && r.cooldown < 3) issues.push(`gap closer with cooldown ${r.cooldown} s < 3`);
    if (r.tags.has('unblockable') && !r.move.events.some((e) => e.type === 'tell')) issues.push('unblockable without a tell cue');
    if (r.tags.has('ranged') && r.tell < 600 && r.move.hits.length) issues.push(`ranged move tell ${r.tell} ms < 600`);
    if (r.group === 'jump' && r.cancel - r.lastHit < 1.0) issues.push(`jump with a punish window of ${Math.round((r.cancel - r.lastHit) * 1000)} ms < 1000`);
    const uniq = [...new Set(issues)];
    if (uniq.length) out.push({ move: r.name, issues: uniq });
  }
  for (const band of ['under', 'close', 'mid', 'far', 'rear']) for (const ph of ['p1', 'p2']) if (!table.some((r) => r.bands.includes(band) && r.stage.includes(ph))) out.push({ move: '*', issues: [`no ${ph} move for the ${band} band`] });
  return out;
}

export class BossAI {
  constructor({ actor, world, hall, bus, controller, combat, difficulty = 1, rand = Math.random }) {
    this.actor = actor; this.boss = actor.boss; this.world = world; this.hall = hall; this.bus = bus; this.controller = controller; this.combat = combat;
    this.difficulty = difficulty; this.rand = rand;
    this.table = buildMoveTable(this.boss);
    this.byName = Object.fromEntries(this.table.map((r) => [r.name, r]));
    this.followups = this.boss.movesData?.ai?.followups || {};
    this.violations = validateTable(this.boss, this.table);
    if (this.violations.length) console.info(`[encounter] move table: ${this.table.length} attacks, ${this.violations.length} with fairness notes\n${this.violations.map((v) => `  ${v.move}: ${v.issues.join('; ')}`).join('\n')}`);
    else console.info(`[encounter] move table: ${this.table.length} attacks, all pass the fairness rules`);
    const all = Object.values(this.boss.moves), ev = (re) => all.filter((m) => m.def.category === 'evade' && re.test(m.name));
    this.hops = { turn: ev(/turn/)[0] || null, back: ev(/back/)[0] || null, side: { l: ev(/side_l$/)[0] || null, r: ev(/side_r$/)[0] || null } };
    this.enabled = false; this.phase = 1; this.time = 0;
    this.cooldowns = {}; this.groupCd = {}; this.last = null; this.repeat = 0; this.idleUntil = 0; this.queue = []; this.current = null; this.log = [];
    this.aggro = AI_TUNING.aggression.max; this.resting = false;
    this.healSeen = false; this.healAt = -1e9; this.healPending = null;
    this.flankT = 0; this.flankSide = 0; this.flankAt = -1e9;
    this.hug = []; this.rolls = []; this.farT = 0; this.quietT = 0;
    this.suspended = false; // stance break, phase change, death: the encounter drives the body
    this.stats = { picks: 0, byMove: {}, piers: 0, chains: 0, breathers: 0, hops: 0, jumps: 0, forcedJumps: 0, springLeaps: 0, starts: { 1: [], 2: [] } };
    this.lastJumpAt = 0; this.queueForced = false;
    this._offs = [
      this.boss.on('move_end', (e) => this._onMoveEnd(e)),
      this.boss.on('tell', (e) => bus.emit('boss:tell', { move: e.move, sfx: e.sfx, unblockable: !!e.unblockable, pos: this.boss.root.pos.clone(), lead: e.lead, beat: e.beat || 0, jump: !!e.jump })),
    ];
  }
  dispose() { for (const off of this._offs) off(); }
  get stage() { return this.phase < 2 ? 'p1' : 'p2'; }
  _cost(group) { const A = AI_TUNING.aggression; return (this.phase >= 2 ? A.costP2[group] : A.cost[group]) ?? 24; }
  get jumpDue() { return this.time - this.lastJumpAt > AI_TUNING.jumpEvery[this.stage] / Math.min(Math.max(this.difficulty, 0.6), 1.5); }

  /** Start fighting. opener: the slow first move (a sweep, never a gap closer). */
  start({ phase = 1, opener = true } = {}) {
    this.enabled = true; this.suspended = false; this.phase = phase; this.boss.phase = phase; this.cooldowns = {}; this.groupCd = {}; this.last = null; this.lastFamily = null; this.lastGroup = null; this.repeat = 0; this.queue.length = 0; this.current = null;
    this.healPending = null; this.chainPick = null; this.hug.length = 0; this.rolls.length = 0; this.flankT = 0; this.farT = 0; this.quietT = 0;
    this.aggro = AI_TUNING.aggression.max; this.resting = false; this.hopCd = { turn: 0, back: 0, side: 0 };
    this.lastJumpAt = this.time - AI_TUNING.jumpEvery[phase < 2 ? 'p1' : 'p2'] * 0.55; this.queueForced = false; // the first jump comes a few seconds in
    this.idleUntil = this.time + (opener ? AI_TUNING.openerDelay : 0.3);
    this.opener = opener;
    this.boss.setBehaviour('hold');
  }
  /** Stop choosing; the move in progress plays out and it then stands. */
  stop() { this.enabled = false; this.queue.length = 0; this.healPending = null; this.current = null; this.boss.setBehaviour('hold'); }
  setPhase(n) { this.phase = n; this.boss.phase = n; }
  onRoll() { this.rolls.push(this.time); }

  /** mean seconds between attack starts in a phase (measured, for the debug panel and the tests) */
  cadence(phase = this.phase) { const s = this.stats.starts[phase] || []; if (s.length < 2) return null; let sum = 0, n = 0; for (let i = 1; i < s.length; i++) { const d = s[i] - s[i - 1]; if (d < 12) { sum += d; n++; } } return n ? sum / n : null; }

  _onMoveEnd(e) {
    if (this.current && e.move === this.current.name && !e.interrupted) this._finish(false);
    else if (this.hopping && e.move === this.hopping) {
      this.hopping = null;
      if (e.interrupted) { this.queue.length = 0; return; }
      // out of the backward spring: the follow-up comes at once
      if (this.queue.length && this.enabled && !this.suspended) {
        // the first of the queued follow-ups that fits where it landed (a forced jump ignores the jump group cooldown)
        const forced = this.queueForced; this.queueForced = false;
        const rows = this.queue.splice(0);
        for (const row of rows) if (this._usable(row, forced) && this._play(row, forced ? 'spring into jump' : 'follow-up')) return;
        this.stats.springFail = (this.stats.springFail || 0) + 1; this.stats.springFailWhy = rows.map((r) => `${r.name}: cd ${(this.cooldowns[r.name] || 0).toFixed(1)} dist ${this.boss.targetDist.toFixed(1)} aim ${r.aim ? r.aim.min + '-' + r.aim.max : '-'} lane ${JSON.stringify(this._lane(Math.max(Math.min(r.travel, this.boss.targetDist + 1), this.boss.targetDist), 1.3).clear)} state ${this.boss.state.kind}/${this.boss.state.move}`).join(' | ');
      }
      this.idleUntil = Math.min(this.idleUntil, this.time + 0.1);
    }
  }

  /** the attack in progress has reached its cancel point (or ended): chain, gap or breather */
  _finish(canStop) {
    const T = AI_TUNING, row = this.current, st = this.stage, boss = this.boss;
    this.current = null;
    const d = Math.max(this.difficulty, 0.25), dist = boss.targetDist;
    const inReach = dist < 7.5 && Math.abs(wrapPi(boss.targetBearing - boss.root.yaw)) < 75 * DEG;
    let gap;
    if (this.aggro < T.aggression.min) { const [a, b] = T.breather[st]; gap = lerp(a, b, this.rand()) / d; this.resting = true; this.stats.breathers++; this.bus.emit('boss:breather', { for: gap }); }
    else if (this.jumpDue) gap = 0.25; // a jump is owed: it starts from a settled stance, not out of a recovery
    else if (inReach && this.rand() < T.chain[st] * Math.min(d, 1.5)) { gap = 0; this.stats.chains++; }
    else if (dist > 7.5) gap = T.farGap[st] / d; // he is out of reach: no idling, the next pick is a gap closer
    else { const [a, b] = T.gap[st]; gap = lerp(a, b, this.rand()) / d; }
    this.backedOff = row && this.distAtPick != null && dist - this.distAtPick > T.backOff;
    this.idleUntil = this.time + gap;
    if (gap <= 0) return;
    // movement while recovering: the rest of the recovery is dropped and it repositions (the hands walk home)
    if (canStop && boss.state.kind === 'move') boss.stopMove();
    this._reposition(gap);
  }

  _reposition(gap) {
    const T = AI_TUNING, boss = this.boss, dist = boss.targetDist, st = this.stage;
    this.holdAt = this.idleUntil - 0.18;
    // a side hop instead of the strafe, when there is room
    if (gap > 0.45 && dist < 8 && dist > 2.2 && this.hopCd.side <= 0 && this.rand() < T.hops.sideChance[st]) {
      const local = this.actor.localOf(this.controller.root.position), side = (local.x >= 0) === (this.rand() < 0.7) ? 'r' : 'l';
      if (this._hop(this.hops.side[side], side === 'l' ? 4.5 : -4.5, 0.6)) { this.hopCd.side = T.hops.sideCooldown; return; }
    }
    if (dist > 6.5) { boss.setTier(dist > 9.5 ? 'scuttle' : 'crawl'); boss.setBehaviour('approach', { standoff: 4.6 }); }
    else if (dist < 2.4) { boss.setTier('crawl'); boss.setBehaviour('retreat', { standoff: 4.2 }); }
    else { boss.setTier('crawl'); boss.setBehaviour('orbit', { standoff: lerp(T.orbit[0], T.orbit[1], this.rand()), dir: this.rand() < 0.5 ? 1 : -1 }); }
  }

  /** is the spot (local dx to its left, dz forward) inside the leash and clear of intact piers? */
  _clearAt(dx, dz, r = 2.6) {
    const b = this.boss.root, c = Math.cos(b.yaw), s = Math.sin(b.yaw), x = b.pos.x + dx * c + dz * s, z = b.pos.z - dx * s + dz * c, B = this.boss.bounds;
    if (B && (x < B.minX + 0.5 || x > B.maxX - 0.5 || z < B.minZ + 0.5 || z > B.maxZ - 0.5)) return false;
    for (const pier of this.hall.piers) { if (this.world.brokenPiers?.has(pier.index)) continue; if (Math.hypot(pier.x - x, pier.z - z) < pier.radius + r) return false; }
    return true;
  }
  _hop(move, dx, dz) {
    if (!move || !this._clearAt(dx, dz) || !this._clearAt(dx * 0.5, dz * 0.5, 2.0)) return false;
    if (!this.boss.playMove(move.name)) return false;
    this.hopping = move.name; this.stats.hops++;
    this.idleUntil = Math.max(this.idleUntil, this.time + move.total / 1000 * 0.86);
    this.holdAt = 0; this.boss.setBehaviour('hold');
    this.bus.emit('boss:hop', { move: move.name });
    return true;
  }

  /** is the straight lane from the boss toward the player (length len, half-width hw) clear of intact piers? */
  _lane(len, hw, back = 0) {
    const r0 = this.boss.root, p = this.controller.root.position;
    const b = back ? { x: r0.pos.x - Math.sin(r0.yaw) * back, z: r0.pos.z - Math.cos(r0.yaw) * back } : r0.pos; // `back`: from where a backward spring will land
    if (back) len += back;
    const dx = p.x - b.x, dz = p.z - b.z, d = Math.hypot(dx, dz) || 1, ux = dx / d, uz = dz / d;
    let breakable = null;
    for (const pier of this.hall.piers) {
      if (this.world.brokenPiers?.has(pier.index)) continue;
      const rx = pier.x - b.x, rz = pier.z - b.z, along = rx * ux + rz * uz;
      if (along < 0 || along > len + pier.radius) continue;
      const off = Math.abs(rx * uz - rz * ux);
      if (off < hw + pier.radius + AI_TUNING.pierClear) { if (pier.breakable && off < hw + pier.radius) breakable = pier; else return { clear: false, pier }; }
    }
    // the lane must also end inside the leash
    const B = this.boss.bounds, ex = b.x + ux * len, ez = b.z + uz * len;
    if (B && (ex < B.minX - 1 || ex > B.maxX + 1 || ez < B.minZ - 1 || ez > B.maxZ + 1) && len > d + 2) return { clear: false, wall: true };
    return { clear: true, breakable };
  }

  _usable(r, ignoreGroup = false) {
    if (!r || !r.stage.includes(this.stage)) return false;
    if ((this.cooldowns[r.name] || 0) > 0 || (!ignoreGroup && (this.groupCd[r.group] || 0) > 0)) return false;
    const dist = this.boss.targetDist;
    if (r.aim && (dist < r.aim.min - 1.5 || dist > r.aim.max + 2.5)) return false;
    if ((r.tags.has('gapcloser') || r.travel > 4) && !this._lane(Math.max(Math.min(r.travel, dist + 1), dist), isJump(r) ? 0.8 : 1.3).clear) return false;
    return true;
  }

  _candidates(band) {
    const T = AI_TUNING, stage = this.stage;
    const local = this.actor.localOf(this.controller.root.position);
    const dist = this.boss.targetDist;
    const out = [];
    const flanked = this.flankT > T.flank.hold * 0.6, hugging = this._hugging(), spam = this._rollSpam();
    for (const r of this.table) {
      if (!r.bands.includes(band) || !r.stage.includes(stage)) continue;
      if ((this.cooldowns[r.name] || 0) > 0 || (this.groupCd[r.group] || 0) > 0) continue;
      if (this.last === r.name) continue; // no immediate repeat
      if (this.lastFamily === r.family && (this.repeat >= 2 || r.group !== 'single')) continue; // nor its mirror / variant right after it
      if (this._cost(r.group) > this.aggro + 20) continue; // not enough left in the meter for this one
      let w = r.weights[band] ?? T.defaultWeight;
      if (r.side && Math.abs(local.x) > 0.4 && (local.x > 0) !== (r.side === 'l')) w *= band === 'rear' || band === 'under' ? 0.05 : 0.5;
      if (r.aim && (dist < r.aim.min - 0.8 || dist > r.aim.max + 1.5)) w *= 0.15;
      if (r.tags.has('gapcloser') || r.travel > 4) { const lane = this._lane(Math.max(Math.min(r.travel, dist + 1), dist), isJump(r) ? 0.8 : 1.3); if (!lane.clear) w = 0; }
      if (this.phase >= 2 && r.tags.has('phase2')) w *= 1.3;
      if (this.phase >= 2 && r.group === 'single') w *= 1.85; // phase 2 keeps the tempo up with quick single blows between the long strings
      // variety and reads
      if (this.lastGroup === 'string' && r.group === 'string') w *= 0.6;
      if (this.lastGroup === r.group && r.group !== 'single' && r.group !== 'string') w *= 0.4;
      if (this.backedOff && (r.tags.has('gapcloser') || r.tags.has('gapcloser_walk') || r.group === 'ranged')) w *= 2.2;
      if (flanked && r.tags.has('flank')) w *= 2.5;
      if (hugging && (r.tags.has('aoe') || r.group === 'area' || band === 'under')) w *= 1.6;
      if (spam && r.tags.has('delay')) w *= 2.5;
      if (w > 0) out.push([r, w]);
    }
    return out;
  }
  _hugging() { const t = this.time; let s = 0; for (const h of this.hug) if (t - h.t <= AI_TUNING.hug.window) s += h.dt; return s > AI_TUNING.hug.limit; }
  _rollSpam() { const t = this.time; this.rolls = this.rolls.filter((x) => t - x <= AI_TUNING.rollSpam.window); return this.rolls.length >= AI_TUNING.rollSpam.count; }

  _play(row, why) {
    const boss = this.boss, T = AI_TUNING, st = this.stage;
    const m = boss.playMove(row.name);
    if (!m) return false;
    this.current = row; this.resting = false; this.hopping = null;
    this.repeat = this.lastFamily === row.family ? this.repeat + 1 : 1;
    this.last = row.name; this.lastFamily = row.family; this.lastGroup = row.group;
    this.cooldowns[row.name] = row.cooldown + row.cancel;
    if (T.groupCooldown[row.group]) this.groupCd[row.group] = T.groupCooldown[row.group][st] / Math.max(this.difficulty, 0.5) + row.cancel;
    if (row.side) { const o = row.name.replace(/_(l|r)$/, (s) => (s === '_l' ? '_r' : '_l')); if (o !== row.name && row.cooldown > 0) this.cooldowns[o] = Math.max(this.cooldowns[o] || 0, row.cooldown * 0.5 + row.cancel); }
    this.aggro = Math.max(0, this.aggro - this._cost(row.group));
    if (isJump(row)) { this.lastJumpAt = this.time + row.cancel; this.stats.jumps++; }
    // the cancel point: the punish window after the last hit, scaled by phase and difficulty, never under 0.8 s
    const punish = Math.max(0.8, (row.cancel - row.lastHit) * T.punishScale[st] * Math.min(Math.max(1 / Math.max(this.difficulty, 0.25), 0.85), 1.6));
    this.cancelAt = Math.min(row.total, row.move.hits.length ? row.lastHit + punish : row.cancel) * 1000;
    this.idleUntil = this.time + row.total + 0.2; // refined at the cancel point
    this.moveStart = this.time; this.distAtPick = boss.targetDist; this.backedOff = false; this.holdAt = 0;
    this.stats.picks++; this.stats.byMove[row.name] = (this.stats.byMove[row.name] || 0) + 1; (this.stats.starts[this.phase] ||= []).push(+this.time.toFixed(2));
    this.log.push({ t: +this.time.toFixed(2), band: boss.band, dist: +boss.targetDist.toFixed(1), pick: row.name, why, aggro: Math.round(this.aggro) }); if (this.log.length > 60) this.log.shift();
    this.bus.emit('boss:move', { move: row.name, tags: [...row.tags], group: row.group, band: boss.band, why, tell: row.tell, total: row.total });
    return true;
  }

  update(dt) {
    this.time += dt;
    const boss = this.boss, T = AI_TUNING, c = this.controller, st = this.stage;
    for (const k in this.cooldowns) this.cooldowns[k] -= dt;
    for (const k in this.groupCd) this.groupCd[k] -= dt;
    if (this.hopCd) for (const k in this.hopCd) this.hopCd[k] -= dt;
    if (boss.dead) return;
    // arena: its root never stands inside an intact pier (a breakable one in the way of a strike or the ram is broken
    // by damage.js instead); the leash rectangle is boss.bounds
    if (this.actor.mode === 'awake') for (const pier of this.hall.piers) {
      if (this.world.brokenPiers?.has(pier.index)) continue;
      const dx = boss.root.pos.x - pier.x, dz = boss.root.pos.z - pier.z, d = Math.hypot(dx, dz), keep = pier.radius + 1.5;
      if (d < keep && d > 1e-3) { const push = Math.min(keep - d, 6 * dt); boss.root.pos.x += (dx / d) * push; boss.root.pos.z += (dz / d) * push; }
    }
    if (!this.enabled || this.suspended) return;
    const band = boss.band, dist = boss.targetDist;
    // ---- reads -------------------------------------------------------------------------------------------------------
    if (band === 'under') this.hug.push({ t: this.time, dt }); while (this.hug.length && this.time - this.hug[0].t > T.hug.window) this.hug.shift();
    const local = this.actor.localOf(c.root.position);
    const off = Math.abs(Math.atan2(local.x, local.z)) / DEG, side = Math.sign(local.x);
    if (off > T.flank.angle[0] && off < T.flank.angle[1] && dist < 6 && side === this.flankSide) this.flankT += dt; else { this.flankT = 0; this.flankSide = side; }
    this.farT = dist > 14 ? this.farT + dt : 0;
    const s = boss.state;
    const inMove = s.kind === 'move' && s.category !== 'idle' && s.category !== 'locomotion';
    // ---- the attack in progress: committed until its cancel point -------------------------------------------------------
    if (this.current && s.kind === 'move' && s.move === this.current.name) {
      if (s.t >= this.cancelAt) this._finish(true);
    } else if (this.current && !inMove) this.current = null; // it was interrupted from outside (stagger, kneel)
    // the meter refills whenever it is not inside an attack's committed part (faster while it rests)
    this.aggro = Math.min(T.aggression.max, this.aggro + (this.current ? T.aggression.busyRegen[st] : this.resting ? T.aggression.restRegen : T.aggression.regen[st]) * Math.max(this.difficulty, 0.5) * dt);
    // heal punish: react to the animation state, after a delay, from an idle body or one past its cancel point
    const healing = c.oneShot?.id === 'heal';
    if (healing && !this.healSeen) {
      this.bus.emit('boss:read', { kind: 'heal' });
      const chance = (this.phase < 2 ? T.healPunish.chance[0] : T.healPunish.chance[1]) * Math.min(this.difficulty, 1.5);
      if (!this.current && dist > T.healPunish.minDist && this.time - this.healAt > T.healPunish.cooldown && this.rand() < chance) this.healPending = this.time + T.healPunish.delay;
    }
    this.healSeen = healing;
    if (this.current) return;
    if (inMove && boss.state.kind === 'move' && boss.state.category !== 'idle' && boss.state.category !== 'locomotion' && boss.state.category !== 'attack') return; // a hop, a stagger: let it play
    if (this.healPending != null && this.time >= this.healPending) {
      this.healPending = null; this.healAt = this.time;
      const opts = this.table.filter((r) => (r.tags.has('punish_heal') || (r.group === 'ranged' && r.tags.has('ranged') && !r.tags.has('vent')) || (r.tags.has('gapcloser') && !r.tags.has('grab'))) && r.stage.includes(st) && (this.cooldowns[r.name] || 0) <= 0 && (!r.aim || (dist <= r.aim.max + 1.5 && dist >= r.aim.min - 1)) && r.bands.includes(band) && this._lane(Math.max(Math.min(r.travel, dist + 1), dist), 1.3).clear);
      opts.sort((a, b) => a.tell - b.tell);
      if (opts.length && this._play(opts[Math.min(opts.length - 1, Math.floor(this.rand() * 2))], 'heal punish')) return;
    }
    if (this.holdAt && this.time >= this.holdAt) { this.holdAt = 0; boss.setBehaviour('hold'); }
    if (this.time < this.idleUntil) return;
    this.resting = false;
    if (this.chainPick) { const r = this.chainPick; this.chainPick = null; if (this._usable(r) && r.bands.includes(band === 'rear' ? 'rear' : band) && this._play(r, `${band}, chained`)) return; }
    // ---- settle: hands down before a strike (it stops strafing first), but it does not wait long ------------------------
    if (boss.state.kind !== 'move' && !boss.settled) {
      if (!this.settleSince) { this.settleSince = this.time; boss.setBehaviour('hold'); }
      if (this.time - this.settleSince < T.settle) return;
    }
    this.settleSince = 0;
    // ---- the opener: a slow, plain sweep; walk into range first, never a gap closer -------------------------------------
    if (this.opener) {
      const sweeps = this.table.filter((r) => r.tags.has('sweep') && r.group === 'single' && r.stage.includes('p1') && !r.tags.has('gapcloser') && (r.bands.includes('mid') || r.bands.includes('close')) && r.tell >= 800);
      const pool = sweeps.length ? sweeps : this.table.filter((r) => !r.tags.has('gapcloser') && !r.tags.has('ranged') && r.group === 'single' && r.stage.includes('p1'));
      if (dist > 5.2) { boss.setTier('crawl'); boss.setBehaviour('approach', { standoff: 4.4 }); this.approachSince ??= this.time; if (this.time - this.approachSince < 10) return; }
      this.approachSince = undefined; this.opener = false;
      const row = pool.find((r) => !r.side || (local.x > 0) === (r.side === 'l')) || pool[0];
      if (row && this._play(row, 'opener')) return;
    }
    // ---- flank punish: he has been standing at one shoulder ---------------------------------------------------------------
    if (this.flankT > T.flank.hold && this.time - this.flankAt > T.flank.cooldown) {
      const want = local.x > 0 ? 'l' : 'r';
      const opts = this.table.filter((r) => (r.side === want || (!r.side && r.tags.has('flank'))) && r.stage.includes(st) && (r.tags.has('flank') || r.bands.includes('rear') || r.bands.includes('under')) && r.bands.includes(band === 'mid' ? 'close' : band) && (this.cooldowns[r.name] || 0) <= 0 && (this.groupCd[r.group] || 0) <= 0 && this.last !== r.name);
      this.flankAt = this.time; this.flankT = 0;
      if (opts.length && this._play(opts[Math.floor(this.rand() * opts.length)], 'flank punish')) return;
    }
    // ---- facing away: a hop that turns it (or the walking turn while the hop is on cooldown) -------------------------------
    const bearErr = Math.abs(wrapPi(boss.targetBearing - boss.root.yaw));
    if (bearErr > 95 * DEG && (band !== 'rear' || this.rand() < 0.5)) {
      if (this.hopCd.turn <= 0 && this._hop(this.hops.turn, 0, 0)) { this.hopCd.turn = T.hops.turnCooldown; return; }
      if (band !== 'rear') { if (boss.state.kind === 'move') boss.stopMove(); boss.setBehaviour('turn'); return; }
    }
    // ---- crowded under its chest with nothing to answer: spring back and come straight in again ---------------------------
    let cands = this._candidates(band);
    if ((band === 'under' || band === 'rear') && this.hopCd.back <= 0 && (this._hugging() || !cands.length) && this.hops.back && this._clearAt(0, -6.7, 3)) {
      const follow = (this.followups[this.hops.back.name] || []).map((n) => this.byName[n]).filter((r) => r && r.stage.includes(st) && (this.cooldowns[r.name] || 0) <= 0);
      if (this._hop(this.hops.back, 0, -6.7)) {
        this.hopCd.back = T.hops.springCooldown; this.queue.length = 0;
        if (follow.length) this.queue.push(follow[Math.floor(this.rand() * follow.length)]);
        return;
      }
    }
    // chaining straight out of a recovery: never into a jump (a leap starts from a settled stance), and if there is
    // nothing to chain into the recovery is dropped and it takes a short gap instead
    const chaining = boss.state.kind === 'move' && boss.state.category === 'attack';
    if (chaining) {
      cands = cands.filter(([r]) => r.group !== 'jump');
      if (!cands.length) { boss.stopMove(); this.idleUntil = this.time + 0.3; this._reposition(0.3); return; }
    }
    // ---- jumps are part of the normal fight ---------------------------------------------------------------------------------
    let forced = null;
    if (!chaining && band !== 'rear') {
      const due = this.jumpDue;
      const jumps = (ignoreGroup) => this.table.filter((r) => isJump(r) && this._usable(r, ignoreGroup) && (!r.aim || (dist >= r.aim.min - 0.3 && dist <= r.aim.max + 1)));
      if (due) {
        const opts = jumps(true);
        if (opts.length) {
          // the biggest jump that fits: leap > double-arm crash > hop slam (weights from the far column)
          let sum = 0; const ws = opts.map((r) => { const w = this.boss.movesData?.ai?.bands?.far?.[r.name] ?? 6; sum += w; return w; });
          let x = this.rand() * sum; forced = opts[0]; for (let i = 0; i < opts.length; i++) { x -= ws[i]; if (x <= 0) { forced = opts[i]; break; } }
        }
      }
      // the backward spring straight into a leap: forced when a jump is owed and none fits from here, otherwise now and then
      const wantSpring = (due && !forced) || (!due && (band === 'close' || band === 'mid') && dist < 6.2 && (this.groupCd.jump || 0) <= 0 && this.aggro > this._cost('jump') && this.rand() < T.springLeap[st] * Math.min(this.difficulty, 1.5));
      if (wantSpring && dist < 7 && this.hopCd.back <= (due ? 2.5 : 0) && this.hops.back && this._clearAt(0, -6.7, 3) && this._lane(dist, 0.8, 6.7).clear) {
        const names = [...new Set(this.followups[this.hops.back.name] || [])];
        const follow = names.map((n) => this.byName[n]).filter((r) => r && isJump(r) && r.name !== 'hop_slam' && r.stage.includes(st) && (this.cooldowns[r.name] || 0) <= 0);
        if (follow.length && this._hop(this.hops.back, 0, -6.7)) {
          this.hopCd.back = T.hops.springCooldown; this.queue.length = 0; this.queueForced = true; this.stats.springLeaps++;
          follow.sort(() => this.rand() - 0.5); this.queue.push(...follow);
          const hs = this.byName.hop_slam; if (hs) this.queue.push(hs);
          return;
        }
      }
      if (forced) {
        if (!boss.settled) { this.jumpWait ??= this.time; if (this.time - this.jumpWait < 0.6) { boss.setBehaviour('hold'); return; } }
        this.jumpWait = undefined;
        if (this._play(forced, 'jump owed')) { this.stats.forcedJumps++; return; }
      }
    }
    if (band === 'far') {
      // walk-in share: a plain approach now and then (less in phase 2), always when nothing is off cooldown
      const walk = this.phase < 2 ? 0.08 : 0.02;
      if (!cands.length || this.rand() < walk) {
        if (boss.state.kind === 'move') boss.stopMove();
        boss.setTier(dist > 9.5 ? 'scuttle' : 'crawl'); boss.setBehaviour('approach', { standoff: 4.8 });
        this.idleUntil = this.time + (this.phase < 2 ? 0.4 + this.rand() * 0.4 : 0.3); return;
      }
    }
    if (!cands.length) {
      // nothing off cooldown (or the meter is low) for this band: step out of the under band, otherwise strafe a beat
      if (band === 'under' || band === 'rear') { boss.setBehaviour('retreat', { standoff: 5 }); this.idleUntil = this.time + 0.6; }
      else { boss.setTier('crawl'); boss.setBehaviour('orbit', { standoff: 4.8, dir: this.rand() < 0.5 ? 1 : -1 }); this.idleUntil = this.time + 0.4; }
      return;
    }
    // phase 2: the furnace vents between strings
    if (this.phase >= 2 && this.lastGroup === 'string' && this.rand() < T.hops.ventChance) { const v = cands.find(([r]) => r.tags.has('vent')); if (v && this._play(v[0], 'vent between strings')) return; }
    let sum = 0; for (const [, w] of cands) sum += w;
    let r = this.rand() * sum, pick = cands[0][0];
    for (const [row, w] of cands) { r -= w; if (r <= 0) { pick = row; break; } }
    if (pick.group === 'jump' && !boss.settled) { this.jumpWait ??= this.time; if (this.time - this.jumpWait < 0.6) { boss.setBehaviour('hold'); return; } }
    this.jumpWait = undefined;
    // chaining into a quick opener: he may be mid-swing in the punish window, so the recovery plays on until at least
    // chainTell ms separate the cancel point from the first active frame (the move's own tell is not shortened)
    if (chaining && pick.tell < T.chainTell) { this.chainPick = pick; this.idleUntil = this.time + (T.chainTell - pick.tell) / 1000; return; }
    this._play(pick, this.backedOff ? `${band}, he backed off` : band);
  }

  /** debug panel */
  describe() {
    const cd = Object.entries(this.cooldowns).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v.toFixed(1)}`).slice(0, 8).join('  ');
    const gc = Object.entries(this.groupCd).filter(([, v]) => v > 0).map(([k, v]) => `[${k}] ${v.toFixed(1)}`).join('  ');
    const c1 = this.cadence(1), c2 = this.cadence(2);
    return { phase: this.phase, enabled: this.enabled, suspended: this.suspended, current: this.current?.name || null, idleIn: Math.max(0, this.idleUntil - this.time), cooldowns: `${gc}  ${cd}`.trim(),
      aggro: Math.round(this.aggro), resting: this.resting, cadence: `${c1 ? c1.toFixed(1) : '-'} / ${c2 ? c2.toFixed(1) : '-'} s`, last: this.log.slice(-4).map((l) => `${l.pick} (${l.why})`).join(' > ') };
  }
}
