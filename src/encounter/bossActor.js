// The boss in the game scene. Wraps the Boss class (src/boss, public API only: update, setTarget, playMove, reset,
// setBehaviour, setTier, events, shapes) and plugs it into the combat target registry.
//   - loads rig.json + moves.json, builds placeholders, swaps in the real GLB parts and the dressing when they load
//   - places it at the hall's boss spot facing the door, dormant (the wreckage-heap move) or standing
//   - registers a target: hurt capsules with per-part multipliers, lock points core / head / low, HP, hidden stance
//     meter with regeneration, stance break into the kneel move with a critical window, hitstop
//   - keeps the knight out of its body and feeds his position as its target
// Moves are looked up by role (category / events / name patterns), never by a fixed name, so the move library can
// change under it; see findMove().
import * as THREE from 'three';
import movesData from '../boss/moves.json';
import { Boss } from '../boss/boss.js';
import { loadRigData } from '../boss/rig.js';
import { buildPlaceholders, loadParts } from '../boss/partLoader.js';
import { BossDressing } from '../boss/dressing.js';
import { events as combatEvents } from '../combat/events.js';
import { createSolidResolver } from '../combat/solid.js';

export const BOSS_TUNING = {
  hp: 900, // design 2.2: about 60 landed hits; a competent player lands 2 hits per 6 s opening -> a 3-5 minute fight
  stance: 100,
  stanceRegen: 13, // per second ...
  stanceRegenDelay: 7.5, // ... after this long without stance damage
  stanceBreakBonus: 1.25, // damage taken while collapsed (no critical)
  transitionArmour: 0.5, // damage factor during the phase-change tell
  partMult: { head: 1.3, core: 1.3 }, // on top of rig.json's own `mult` when that is missing
  // sword damage on a limb (by hurt-capsule id without its _l / _r); wins over rig.json's `mult`. Body 1.0, head / core 1.3.
  limbMult: { upperarm: 0.75, midarm: 0.75, forearm: 0.75, hand: 0.6, thigh: 0.8, shin: 0.8 },
  // solid limbs + body (src/combat/solid.js): the knight's capsule against boss.shapes.solid
  solid: { on: true, range: 10, standHeight: 1.8, minHeight: 0.9, bodyFloor: 0.4 },
  bodyHeight: 1.75, // body circles only block the knight while their underside is below this
};

const _v = new THREE.Vector3();
const total = (m) => (m ? m.total / 1000 : 0);

/** Find a move by role. Returns the compiled move (boss.moves[name]) or null. */
export function findMove(boss, role, opts = {}) {
  const all = Object.values(boss.moves);
  const has = (m, type) => m.events.some((e) => e.type === type);
  const named = (re, cat) => all.find((m) => re.test(m.name) && (!cat || m.def.category === cat)) || null;
  switch (role) {
    case 'sleep': return all.find((m) => m.def.category === 'scripted' && m.def.loop && /sleep|heap|curl|dormant/i.test(m.name)) || all.find((m) => m.def.category === 'scripted' && m.def.loop && !has(m, 'death_start')) || null;
    case 'wake': return all.find((m) => has(m, 'intro_done')) || named(/wake|rise|unfold/i, 'scripted');
    case 'death': return all.find((m) => has(m, 'death_start')) || named(/death|die/i);
    case 'phase': return all.find((m) => has(m, 'phase_change')) || named(/roar|phase/i);
    case 'kneel': return all.find((m) => has(m, 'critical_window')) || named(/stance|kneel|collapse/i, 'reaction');
    case 'recover': return named(/^recover|get_?up/i, 'reaction') || named(/recover/i);
    case 'stagger': return named(/stagger|flinch/i, 'reaction');
    case 'slam': {
      const side = opts.side || 'r';
      const slams = all.filter((m) => m.def.category === 'attack' && m.hits.some((h) => h.kind === 'strike') && m.hits.length <= 2 && /slam/i.test(m.name));
      return slams.find((m) => m.def.side === side) || slams[0] || all.find((m) => m.def.category === 'attack' && m.hits.some((h) => h.kind === 'strike')) || null;
    }
    case 'notice': return all.find((m) => m.def.category === 'idle' && /cock|menace|look|notice/i.test(m.name)) || all.find((m) => m.def.category === 'idle') || null;
    case 'idle': return all.find((m) => m.def.category === 'idle' && /breath/i.test(m.name)) || null;
    default: return boss.moves[role] || null;
  }
}

export async function createBossActor({ scene, base = '/', world, hall, targets, combat, controller, bus, name = 'The Siege Itself' }) {
  const rigData = await loadRigData(`${base}boss/rig.json`);
  const boss = new Boss(rigData, movesData, { seed: 11 });
  buildPlaceholders(boss.rig);
  boss.group.name = 'Boss';
  boss.group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  scene.add(boss.group);
  let parts = { loaded: false, reason: 'not tried' };
  try { parts = await loadParts(boss.rig, `${base}boss/gate_mother.glb`); } catch (e) { parts = { loaded: false, reason: String(e?.message || e) }; }
  if (parts.loaded) boss.rig.setPartMode('real');
  let dress = null;
  try { dress = new BossDressing(boss, { base }); scene.add(dress.group); } catch (e) { console.warn('[encounter] boss dressing skipped:', e); }
  // nothing of the boss should be cut out by the camera see-through dither or skipped by culling while it animates
  boss.group.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });

  const rest = new THREE.Vector3(hall.bossRest[0], 0, hall.bossRest[2]);
  const restYaw = Math.PI; // facing the door (-Z)
  const inset = 3;
  boss.bounds = { minX: hall.bounds.x0 + inset, maxX: hall.bounds.x1 - inset, minZ: hall.bounds.z0 + inset, maxZ: Math.min(hall.bounds.z1 - inset, hall.dais.z0 - hall.dais.stepDepth - 1.2) };

  const T = BOSS_TUNING;
  const position = new THREE.Vector3().copy(rest); // what the registry / lock camera treat as "where it is"
  const headPos = new THREE.Vector3();
  const head = () => boss.rig.seg.head ? headPos.copy(boss.rig.seg.head.position) : headPos.copy(boss.pose.rib.pos).setY(boss.pose.rib.pos.y + 0.8);
  const capCache = [];
  const limbIds = {}; for (const h of boss.shapes.hurt) if (T.limbMult[h.id.replace(/_[lr]$/, '')] != null) limbIds[h.id] = true;
  const multOf = (h) => T.limbMult[h.id.replace(/_[lr]$/, '')] ?? h.mult ?? T.partMult[h.id] ?? 1;
  // ---- solid limbs and body --------------------------------------------------------------------------------------
  const solver = createSolidResolver();
  const solidList = [], bodyCaps = boss.shapes.body.map((c) => ({ id: `body:${c.seg}`, a: new THREE.Vector3(), b: new THREE.Vector3(), r: Math.min(c.r, 1.25), src: c }));
  const solidOpts = { radius: 0.38, height: 1.8, world: null, centre: boss.root.pos };
  const _sp = new THREE.Vector3();
  /** this step's solid capsules near p (broad phase: nothing beyond T.solid.range of the root) */
  const solids = (p) => {
    solidList.length = 0;
    if (!T.solid.on || !actor.enabled || actor.mode === 'hidden' || actor.grabbed) return solidList;
    const dx = p.x - boss.root.pos.x, dz = p.z - boss.root.pos.z;
    if (dx * dx + dz * dz > T.solid.range * T.solid.range) return solidList;
    for (const c of boss.shapes.solid) solidList.push(c);
    // ribcage + haunch: upright posts from near the floor to the body, while its underside is low enough to block him
    for (const c of bodyCaps) {
      const s = c.src.c;
      if (s.y - s.r > T.bodyHeight) continue;
      c.a.set(s.x, Math.min(T.solid.bodyFloor, s.y), s.z); c.b.set(s.x, s.y, s.z);
      solidList.push(c);
    }
    return solidList;
  };
  const knightHeight = (p) => {
    // the hurt capsule drops with the pelvis in a roll / knockdown: so does what the limbs can catch
    const h = combat?.hurt;
    return h && h.b.y > 0 ? THREE.MathUtils.clamp(h.b.y + h.r - p.y, T.solid.minHeight, T.solid.standHeight) : T.solid.standHeight;
  };
  const actor = {
    boss, dress, parts, rest, restYaw, position, tuning: T,
    mode: 'dormant', // dormant | awake | dead | hidden
    enabled: true, // false: no collision, no target, not updated (tests of the empty hall)
    armour: 1, // damage factor (phase-change tell)
    lastStanceHit: -1e9, time: 0, critOpen: false, kneeling: false, staggers: 0,
    metrics: null,
    target: null,
    find: (role, opts) => findMove(boss, role, opts),
    /** the heap on the dais: the sleep move held at its last frame */
    setDormant() {
      boss.reset(rest, restYaw);
      const m = findMove(boss, 'sleep');
      if (m) { boss.muted = true; boss.playMove(m.name, { startMs: Math.max(m.total - 50, 0) }); for (let i = 0; i < 30; i++) boss.update(1 / 30); boss.muted = false; }
      boss.setBehaviour('hold');
      actor.mode = 'dormant'; actor.kneeling = false; actor.critOpen = false; actor.armour = 1;
      actor._sync();
      bus.emit('boss:spawn', { dormant: true });
    },
    /** standing at the rest spot facing the door (retries, cutscene end state) */
    setAwake(pos = rest, yaw = restYaw) {
      boss.reset(pos, yaw);
      boss.setBehaviour('hold'); boss.setTier('crawl');
      boss.muted = true; for (let i = 0; i < 20; i++) boss.update(1 / 30); boss.muted = false;
      actor.mode = 'awake'; actor.kneeling = false; actor.critOpen = false; actor.armour = 1;
      actor._sync();
      bus.emit('boss:spawn', { dormant: false });
    },
    /** the dead heap (a defeated save): the death move at its last frame */
    setDead() {
      boss.reset(rest, restYaw);
      const m = findMove(boss, 'death');
      if (m) { boss.muted = true; boss.playMove(m.name, { startMs: Math.max(m.total - 50, 0) }); for (let i = 0; i < 30; i++) boss.update(1 / 30); boss.muted = false; }
      actor.mode = 'dead'; if (actor.target) actor.target.alive = false;
      actor._sync();
    },
    resetVitals() {
      const t = actor.target;
      t.hp = t.maxHp; t.stance = t.maxStance; t.stanceBroken = 0; t.alive = true; t.recent = 0; t.hitstop = 0;
      actor.kneeling = false; actor.critOpen = false; actor.armour = 1; actor.staggers = 0;
    },
    setEnabled(on) {
      actor.enabled = on;
      boss.group.visible = on; if (dress) { dress.group.visible = on; dress.enabled = on; }
      const i = targets.list.indexOf(actor.target);
      if (on && i < 0) targets.list.push(actor.target);
      if (!on && i >= 0) { targets.list.splice(i, 1); if (combat.lock === actor.target) combat.unlock('disabled'); }
    },
    _sync() {
      position.copy(boss.root.pos);
      if (actor.kneeling) { head(); position.x = headPos.x; position.z = headPos.z; }
    },
    solver, solids,
    grabbed: false, // set by damage.js while the grab drags him (no collision then)
    /**
     * keep the knight out of the body and the limbs (boss.shapes.solid + ribcage / haunch posts); called from the
     * controller's collide hook every fixed step, after his own move. Ground plane only; the world collision is
     * resolved again inside, so a limb never pushes him through a wall, a pier or the seal.
     */
    resolveBody(p, radius = 0.38) {
      if (!actor.enabled || actor.mode === 'hidden') return false;
      const list = solids(p);
      if (!list.length) return false;
      solidOpts.radius = radius; solidOpts.height = knightHeight(p); solidOpts.world = world?.collision || null;
      return solver.resolve(p, list, solidOpts);
    },
    /** deepest penetration of the knight into the solid capsules right now, metres (tests / debug) */
    penetration(p = controller.pos) {
      const list = solids(p);
      solidOpts.radius = world?.collision?.radius ?? 0.38; solidOpts.height = knightHeight(p);
      return list.length ? solver.depth(p, list, solidOpts) : 0;
    },
    /** after the boss has moved this frame: a limb that moved into him shoves him (logical + shown position alike) */
    _shove() {
      if (!controller || controller.dead || !controller.pos) return;
      _sp.copy(controller.pos);
      if (!actor.resolveBody(_sp, world?.collision?.radius ?? 0.38)) return;
      const dx = _sp.x - controller.pos.x, dz = _sp.z - controller.pos.z;
      controller.pos.x += dx; controller.pos.z += dz; controller.prevPos.x += dx; controller.prevPos.z += dz;
      controller.root.position.x += dx; controller.root.position.z += dz;
      actor.shoved = (actor.shoved || 0) + 1;
    },
    /** distance / bearing helpers for the AI */
    localOf(p, out = _v) {
      const dx = p.x - boss.root.pos.x, dz = p.z - boss.root.pos.z, c = Math.cos(boss.root.yaw), s = Math.sin(boss.root.yaw);
      return out.set(dx * c - dz * s, 0, dx * s + dz * c); // x = creature-left, z = forward
    },
    update(dt, playerPos) {
      if (!actor.enabled) return;
      actor.time += dt;
      const t = actor.target;
      // dormant and far away: nothing moves, nothing to pay for
      if ((actor.mode === 'dormant' || actor.mode === 'dead') && playerPos && playerPos.z < hall.bounds.z0 - 14) return;
      if (playerPos) boss.setTarget(playerPos);
      let step = dt;
      if (t.hitstop > 0) { t.hitstop -= dt; step = dt * 0.05; }
      if (step > 0) { boss.update(step); dress?.update(step); actor._shove(); }
      actor._sync();
      // hidden stance meter: regenerates after a quiet spell
      if (t.alive && !actor.kneeling && t.stance < t.maxStance && actor.time - actor.lastStanceHit > T.stanceRegenDelay) t.stance = Math.min(t.stance + T.stanceRegen * dt, t.maxStance);
    },
  };

  // ---- combat target ----------------------------------------------------------------------------------------------
  const target = {
    id: 'boss', name, kind: 'boss', position, radius: 0, reach: 7.5,
    hp: T.hp, maxHp: T.hp, stance: T.stance, maxStance: T.stance,
    camera: { scale: 1 }, bar: 'boss', noBreak: true, height: 4.3,
    capsules(out = capCache) {
      out.length = 0;
      if (!actor.enabled || actor.mode === 'dormant' || actor.mode === 'hidden') return out;
      for (const h of boss.shapes.hurt) if (h.active) out.push({ a: h.a, b: h.b, r: h.r, part: h.id, mult: multOf(h), limb: h.id in limbIds });
      return out;
    },
    lockPoints: [
      { name: 'core', get: (o) => (actor.kneeling ? o.copy(head()) : o.copy(boss.pose.rib.pos)) },
      { name: 'head', get: (o) => o.copy(head()) },
      { name: 'low', get: (o) => (actor.kneeling ? o.copy(head()) : o.copy(boss.pose.pelvis.pos)) },
    ],
    activeWindow: () => boss.shapes.attacks.length > 0,
    onHit(hit, res) {
      if (hit.action === 'parry') { actor.lastStanceHit = actor.time; bus.emit('boss:stance', { stance: target.stance, parry: true }); if (res.stanceBroken) actor._break(); return; }
      // the shield wall turns a blade from the front: no damage, the stance hit is refunded
      if (actor.mode === 'awake' && boss.deflects?.(controller.root.position)) {
        target.hp = Math.min(target.hp + res.damage, target.maxHp); if (hit.stance) target.stance = Math.min(target.stance + hit.stance, target.maxStance);
        res.damage = 0; res.deflected = true;
        if (res.killed) { res.killed = false; target._revive = true; }
        bus.emit('boss:deflect', { point: hit.point });
        return;
      }
      // per-part multiplier, collapse bonus, transition armour: applied on top of what the registry already took
      const cap = boss.shapes.hurt.find((h) => h.id === hit.part);
      let mult = cap ? multOf(cap) : 1;
      if (actor.kneeling && !hit.critical) mult *= T.stanceBreakBonus;
      mult *= actor.armour;
      const extra = res.damage * (mult - 1);
      if (extra) {
        target.hp = Math.min(Math.max(target.hp - extra, 0), target.maxHp);
        res.damage = Math.round((res.damage + extra) * 10) / 10;
        target.recent += extra;
        if (target.hp <= 0 && !res.killed) { res.killed = true; target._kill = hit; }
        if (target.hp > 0 && res.killed) { res.killed = false; target._revive = true; }
      }
      if (hit.stance) actor.lastStanceHit = actor.time;
      bus.emit('boss:hurt', { damage: res.damage, part: hit.part, limb: !!limbIds[hit.part], mult, hp: target.hp, critical: !!hit.critical, charge: hit.charge || 0, point: hit.point });
      if (hit.critical) { actor.kneeling = false; actor.critOpen = false; const r = findMove(boss, 'recover'); if (r && !boss.dead) boss.playMove(r.name); bus.emit('boss:recover', { critical: true }); }
      else if (res.stanceBroken) actor._break();
      else if (target.maxStance > 0 && target.stance / target.maxStance <= 0.3 && !actor._warned) { actor._warned = true; bus.emit('boss:stance', { stance: target.stance, warn: true }); }
    },
    onDeath(hit) { if (target.hp > 0) { target._revive = true; return; } actor._died(hit); },
    update() {
      // a kill the registry did not see (multiplier pushed it over) or one it saw that the armour took back
      if (target._revive) { target._revive = false; target.alive = true; }
      if (target._kill && target.alive) { const h = target._kill; target._kill = null; target.alive = false; actor._died(h); combatEvents.emit('targetDeath', { target }); }
    },
    reset() { /* combat.respawn() resets every target: the encounter decides what that means for the boss */ actor.onRespawn?.(); },
  };
  actor._break = () => {
    if (boss.dead || actor.mode !== 'awake') return;
    const k = findMove(boss, 'kneel');
    actor.kneeling = true; actor._warned = false;
    target.stanceBroken = k ? total(k) : 4.5; // the registry's critical window follows the move, not CRIT.stanceBrokenTime
    if (k) boss.playMove(k.name);
    bus.emit('boss:stancebreak', {}); bus.emit('boss:stagger', { kind: 'stance' }); bus.emit('stance_break', {});
  };
  actor._died = (hit) => { if (actor.mode === 'dead') return; actor.onDeath?.(hit); };
  boss.on('critical_window', (e) => { actor.critOpen = !!e.open; if (!e.open && actor.kneeling) { target.stanceBroken = 1e-3; } });
  boss.on('move_end', (e) => {
    const k = findMove(boss, 'kneel'), r = findMove(boss, 'recover');
    if (actor.kneeling && ((r && e.move === r.name) || (k && e.move === k.name && !k.def.next))) { actor.kneeling = false; target.stance = target.maxStance; bus.emit('boss:recover', {}); }
  });
  actor.target = targets.add(target);

  // ---- place it and measure it against the knight ----------------------------------------------------------------------
  actor.setAwake();
  try {
    const m = boss.measure();
    const reach = rigData.arm.segments.reduce((s, g) => s + g.length, 0);
    actor.metrics = { headY: +m.headY.toFixed(2), ribY: +boss.pose.rib.pos.y.toFixed(2), armReach: +reach.toFixed(2), knight: 1.88, ratio: +(Math.max(m.headY, boss.pose.rib.pos.y + rigData.ribcage.size[1] / 2) / 1.88).toFixed(2), real: parts.loaded, reason: parts.reason || '' };
    const ok = actor.metrics.ratio >= 1.4 && actor.metrics.ratio <= 3.2;
    console.info(`[encounter] boss: ${parts.loaded ? 'real parts' : `placeholders (${parts.reason})`}, head ${actor.metrics.headY} m, ribcage centre ${actor.metrics.ribY} m, arm reach ${actor.metrics.armReach} m = ${actor.metrics.ratio} x the knight${ok ? '' : '  (OUTSIDE the expected 1.4-3.2 x)'}`);
  } catch (e) { console.warn('[encounter] boss metrics skipped:', e); }
  return actor;
}
