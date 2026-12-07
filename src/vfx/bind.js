// Game bindings: the combat bus, the encounter bus and the boss's own events drive the effect library.
// Nothing here edits the boss or the encounter; it listens, reads public pose data and draws.
import * as THREE from 'three';
import { events as combatEvents } from '../combat/events.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const HEAVY = /heavy|charge|jump|counter|critical|runAttack/i;
const surfaceOf = (part) => (/core|torso|pelvis/.test(part || '') ? 'iron' : /head|neck|hand|arm|shin|thigh|spine/.test(part || '') ? 'bone' : 'wood');

export function bindCombat({ fx, screen, trail, combat, controller, hall, state }) {
  let trailOn = false;
  combatEvents.on('trail', (e) => { trailOn = e.on; });
  combatEvents.on('swingStart', (e) => { state.heat = e.charged > 0.5 ? 1 : HEAVY.test(e.action || '') ? 0.65 : 0; });
  combatEvents.on('hit', (e) => {
    if (!e.point) return;
    const boss = state.bossTarget && e.target === state.bossTarget;
    const power = Math.min(Math.max((e.charge || 0) * 0.6 + (e.stance || 6) / 40 + (e.critical ? 0.5 : 0) + (e.killed ? 0.4 : 0), 0.15), 1);
    // [blood] a cut on the boss: the metal spark is cut to 40 % and the blood splash goes along the blade's travel
    const fxScale = fx.scale;
    if (boss && fx.blood && e.damage > 0) fx.scale = fxScale * 0.4;
    fx.hit(e.point, e.normal, boss ? surfaceOf(e.part) : e.target?.surface || 'wood', power);
    fx.scale = fxScale;
    if (boss) fx.bossAsh(e.point, e.normal, power);
    if (boss && fx.blood && e.damage > 0) fx.blood(e.point, e.dir, power, { limb: /arm|hand|thigh|shin/.test(e.part || '') });
    if (power > 0.7) screen.ca(0.0025, 0.15);
    if (power > 0.45) state.lighting?.pulse(0.3 * power, 0.18); // lighting pass: a heavy hit flickers the room
  });
  combatEvents.on('block', (e) => e.point && fx.block(e.point));
  combatEvents.on('parry', (e) => e.point && fx.parry(e.point));
  combatEvents.on('guardBreak', () => { const p = controller.root.position; _a.set(p.x, p.y + 1.1, p.z); fx.block(_a); fx.block(_a); screen.ca(0.004, 0.25); });
  combatEvents.on('playerHit', (e) => { const p = controller.root.position; fx.playerHit(e.point || _a.set(p.x, p.y + 1.1, p.z), e.tier === 'knockdown' ? 1 : e.tier === 'moderate' ? 0.6 : 0.25); });
  let rollT = 0, rollAcc = 0;
  combatEvents.on('roll', (e) => {
    // e.dir is the roll's heading (a yaw angle, or null for a backstep / neutral roll): a kick of dust now, then a trail while he tumbles
    const yaw = typeof e.dir === 'number' ? e.dir : controller.yaw + (e.backstep ? Math.PI : 0);
    fx.rollDust(controller.root.position, _b.set(Math.sin(yaw), 0, Math.cos(yaw)));
    rollT = e.backstep ? 0.25 : 0.55; rollAcc = 0;
  });
  combatEvents.on('land', (e) => fx.landDust(controller.root.position, !!e.hard));
  combatEvents.on('heal', () => fx.heal(controller.root.position));
  combatEvents.on('footstep', (e) => {
    const p = e.pos; // the ash only lies in the hall
    if (p && p.z > hall.floor.z0 && p.z < hall.floor.z1 && Math.abs(p.x) < hall.floor.x1 && p.y < 0.2) fx.footDust(p, e.sprint ? 1 : Math.min((e.speed || 2) / 5, 0.8));
  });
  combatEvents.on('death', () => screen.damage(0.85, 2.5));
  combatEvents.on('respawn', () => { screen.reset(); });
  return {
    update(dt) {
      const B = combat.blade;
      if (trailOn && B.valid) trail.push(B.base.x + (B.tip.x - B.base.x) * 0.3, B.base.y + (B.tip.y - B.base.y) * 0.3, B.base.z + (B.tip.z - B.base.z) * 0.3, B.tip.x, B.tip.y, B.tip.z);
      const u = trail.uniforms;
      u.uHeat.value += (state.heat - u.uHeat.value) * (1 - Math.exp(-14 * dt));
      u.uGain.value = 1.0 + 0.9 * u.uHeat.value;
      trail.update(dt);
      if (rollT > 0) {
        rollT -= dt; rollAcc += dt * 30;
        const p = controller.root.position;
        while (rollAcc >= 1) { rollAcc--; if (p.y < 0.3) fx.footDust(p, 1.6); }
      }
      const dead = controller.dead, f = combat.hp / combat.maxHp;
      screen.lowHealth(!dead && f < 0.3 ? 1 - f / 0.3 * 0.5 : 0);
    },
  };
}

export function bindEncounter({ fx, screen, mood, encounter, world, hall, controller, armTrails, state }) {
  const bus = encounter.bus, actor = encounter.actor, boss = encounter.boss, damage = encounter.damage;
  state.bossTarget = actor.target;
  if (damage?.markers) damage.markers.visible = false; // the placeholder telegraphs: the decals below replace them
  const followers = []; // { decal, serial, kind, length, width }
  const ringOf = (move) => boss.moves[move]?.hits.find((h) => h.shape === 'ring' || h.kind === 'ring');
  let breath = null, wake = 0, shotHidden = false;
  const hand = { l: { p: new THREE.Vector3(), v: 0, acc: 0, init: false }, r: { p: new THREE.Vector3(), v: 0, acc: 0, init: false } };
  const segs = () => Object.values(boss.rig.seg);
  let segList = null;
  const sampleBody = (out) => {
    segList ||= segs().filter((o) => o && o.position);
    const o = segList[(Math.random() * segList.length) | 0];
    return out.copy(o.position).add(_c.set((Math.random() - 0.5) * 0.9, (Math.random() - 0.3) * 0.6, (Math.random() - 0.5) * 0.9));
  };

  // ---- the boss's own move events
  boss.on('vfx', (e) => {
    if (!actor.enabled) return;
    const p = e.pos || boss.root.pos, name = e.name || '';
    if (name === 'ground_shock') {
      const ring = ringOf(e.move), r = ring?.r1 ?? e.radius ?? 3.2;
      const bigSlam = r >= 5.5 || /double|pounce|roar|ram|death/.test(e.move || '');
      fx.slam(p, r, bigSlam);
      world?.lighting?.pulse(bigSlam ? 0.9 : 0.55, bigSlam ? 0.45 : 0.32); // lighting pass: the room's fill kicks with the impact
    } else if (name === 'sweep_dust' || name === 'charge_dust' || name === 'dust_puff' || name === 'chunk_grab') { fx.landDust(p, true); if (name === 'chunk_grab') fx.hit(_a.set(p.x, 0.2, p.z), null, 'stone', 0.8); }
    else if (name === 'claw_scrape') { _b.set(Math.sin(boss.root.yaw), 0, Math.cos(boss.root.yaw)); fx.clawScrape(p, _b); }
    else if (name === 'cinder_burst') fx.cinderBurst(boss.root.pos, ringOf(e.move)?.r1 ?? 5);
    else if (name === 'phase_burst') { fx.phaseBurst(boss.pose.gate, boss.pose.gateDir); fx.shake(0.8, boss.root.pos); world?.lighting?.pulse(1, 0.7); }
    else if (name === 'arrows_loose') { for (let i = 0; i < 6; i++) fx.ashShed(sampleBody(_a), 1); fx.hit(boss.pose.rib.pos, null, 'wood', 0.6); }
    else if (name === 'last_smoke') { for (let i = 0; i < 8; i++) fx.ashShed(sampleBody(_a), 1.5); }
  });
  boss.on('active_start', (e) => { const h = e.hit; if (h && h.shape === 'cone') breath = { len: h.length ?? 9, half: ((h.halfAngleDeg ?? 22) * Math.PI) / 180 }; });
  boss.on('active_end', (e) => { if (e.hit && e.hit.shape === 'cone') { breath = null; fx.breathStop(); } });
  boss.on('move_end', () => {
    if (breath) { breath = null; fx.breathStop(); }
    for (const f of followers) if (f.decal.serial === f.serial) fx.decals.kill(f.decal, 0.15);
    followers.length = 0;
  });
  boss.on('tell', (e) => { if (actor.enabled && e.unblockable) fx.flare(boss.pose.gate); });
  boss.on('fire_out', () => { mood.setEmber(0); });

  // ---- the encounter bus
  bus.on('telegraph', (e) => {
    return; // floor markers before attacks are off (user request): the boss's own wind-up is the tell
    const dur = Math.max(e.duration || 1, 0.2);
    if (e.kind === 'ring') { const d = fx.telegraphRing(boss.root.pos, e.r || 4, dur); followers.push({ decal: d, serial: d.serial, kind: 'ring' }); }
    else if (e.kind === 'disc') fx.telegraphTarget(e.pos, e.r || 2.2, dur);
    else if (e.kind === 'lane') { const d = fx.telegraphLane(e.pos, e.yaw || 0, e.length || 8, e.width || 2.4, dur + 0.45); followers.push({ decal: d, serial: d.serial, kind: 'lane', length: e.length || 8 }); }
    else if (e.kind === 'cone') { const d = fx.telegraphCone(boss.pose.gate, Math.atan2(boss.pose.gateDir.x, boss.pose.gateDir.z), e.r || 9, ((e.half || 22) * Math.PI) / 180, dur + 2.5); followers.push({ decal: d, serial: d.serial, kind: 'cone' }); }
  });
  bus.on('hazard:spawn', (e) => {
    if (/arrow/.test(e.name || '')) { fx.arrowVolley(e.pos, e.r || 1.2, e.delay || 0.9); }
  });
  bus.on('hazard:impact', (e) => {
    const h = damage.hazards.find((x) => x.x === e.pos.x && x.z === e.pos.z);
    const big = /chunk/.test(e.name || '') || (h && h.damage >= 30);
    if (big) fx.explosion(e.pos, e.r || 2.2);
    else { _a.set(e.pos.x, 0.15, e.pos.z); fx.hit(_a, null, 'stone', 0.3); }
    if (h && h.linger > 0) fx.firePatch(e.pos, (e.r || 1.2) * 0.85, h.linger);
  });
  bus.on('hazard:end', (e) => fx.endPatch(e.pos.x, e.pos.z));
  bus.on('projectile', (e) => {
    fx.lob(e.from, e.to, e.flight || 1.2, e.arc ?? 6, false);
    if (!shotHidden) { // the placeholder lump shares one material: hide it once, the burning chunk above replaces it
      for (let i = state.scene.children.length - 1; i >= 0; i--) { const o = state.scene.children[i]; if (o.isMesh && o.geometry?.type === 'IcosahedronGeometry' && o.material?.isMeshBasicMaterial && o.material.color.getHex() === 0xff8a30) { o.material.visible = false; shotHidden = true; break; } }
    }
  });
  bus.on('pier:break', (e) => fx.pierBreak(e.pos));
  bus.on('boss:deflect', (e) => e.point && fx.hit(e.point, null, 'iron', 0.7));
  bus.on('boss:stancebreak', () => fx.stanceBreak(boss.pose.rib.pos));
  bus.on('boss:stance', (e) => { if (e.warn) fx.hit(boss.pose.rib.pos, null, 'iron', 0.9); });
  bus.on('boss:stagger', (e) => { if (e.kind === 'phase') mood.dim(0.3, 1.6); });
  bus.on('boss:phase2', () => { mood.setEmber(1); state.phase2 = true; });
  bus.on('boss:fight', (e) => { state.phase2 = e.phase === 2; mood.setEmber(e.phase === 2 ? 1 : 0); mood.setVictory(0); });
  bus.on('boss:wake', () => { wake = 5; });
  bus.on('boss_death', () => { mood.setEmber(0); state.phase2 = false; fx.deathStart(sampleBody, 16); });
  bus.on('victory', () => mood.setVictory(1));
  bus.on('reset', () => { fx.clear(); mood.reset(true); screen.reset(); state.phase2 = false; breath = null; followers.length = 0; wake = 0; });
  bus.on('seal_close', () => { if (world.sealed) fx.sealClose(hall.seal.pos[0], hall.seal.pos[2], hall.seal.halfWidth, hall.seal.height); });
  bus.on('brazier', (e) => fx.brazierIgnite(e.pos));
  bus.on('cutscene:title', () => { screen.ca(0.011, 1.3); screen.flash(1, 0.8, 0.6, 0.05, 0.25); });
  bus.on('cutscene:skip', () => { wake = 0; });

  return {
    update(dt) {
      const en = actor.enabled && boss.group.visible;
      // cutscene post
      const cs = encounter.cutscene;
      screen.cutscene(!!(cs && cs.active && cs.ownsCamera), cs?.post?.dof);
      // the seal sheds while it stands
      fx.sealState.on = !!world.sealed && (world.hall ? world.hall.seal.userData.amount > 0.5 : true);
      fx.sealState.x = hall.seal.pos[0]; fx.sealState.z = hall.seal.pos[2]; fx.sealState.half = hall.seal.halfWidth; fx.sealState.height = hall.seal.height;
      fx.storm += ((state.phase2 ? 1 : 0) - fx.storm) * (1 - Math.exp(-0.8 * dt));
      if (!en || dt <= 0) return;
      // furnace breath follows the gate
      if (breath) fx.breathSet(boss.pose.gate, boss.pose.gateDir, breath.len, breath.half);
      // telegraphs that travel with the body
      for (const f of followers) {
        const d = f.decal; if (d.serial !== f.serial || !d.on) continue;
        if (f.kind === 'lane') { const yaw = boss.root.yaw; d.rot = yaw; d.x = boss.root.pos.x + Math.sin(yaw) * f.length / 2; d.z = boss.root.pos.z + Math.cos(yaw) * f.length / 2; }
        else if (f.kind === 'cone') { d.x = boss.pose.gate.x; d.z = boss.pose.gate.z; d.rot = Math.atan2(boss.pose.gateDir.x, boss.pose.gateDir.z); }
      }
      // arms: smear ribbon while an attack is live, dust where a fast hand rakes the floor
      const attacking = boss.shapes.attacks.length > 0 && boss.state.kind === 'move';
      for (const s of ['l', 'r']) {
        const H = hand[s], aj = boss.pose.arm[s], p = aj[3], w = aj[2], tr = armTrails[s];
        if (!H.init) { H.p.copy(p); H.init = true; }
        const dx = p.x - H.p.x, dy = p.y - H.p.y, dz = p.z - H.p.z, dist = Math.hypot(dx, dy, dz), sp = dist / dt;
        if (attacking && sp > 6 && sp < 80) {
          tr.push(w.x, w.y, w.z, p.x, p.y, p.z);
          if (p.y < 1.1) { H.acc += dist; while (H.acc > 0.45) { H.acc -= 0.45; fx.dragDust(p.x, p.z, dx / dt, dz / dt, 1); } }
        }
        H.p.copy(p);
        tr.uniforms.uSmear.value = state.phase2 ? 0 : 1;
        tr.update(dt);
      }
      // waking: ash runs off the body
      if (wake > 0) { wake -= dt; if (Math.random() < dt * 30) fx.ashShed(sampleBody(_a), 1); }
    },
  };
}
