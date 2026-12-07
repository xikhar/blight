// Damage from the boss to the knight, and everything that is not a limb: delayed hazards (burning arrows, the lobbed
// chunk), lingering fire, telegraph markers on the floor, the grab, breakable piers, distance-scaled camera shake.
//   - attack shapes come from boss.shapes.attacks (capsules with previous end points, expanding rings, the breath cone)
//     and are tested against the knight's hurt capsule every step, sub-stepped along a fast limb's travel
//   - every hit goes through combat.receiveHit(), so i-frames, the guard arc, perfect guard, guard break, the hit
//     tiers and the anti-stunlock rule are the combat system's; nothing here bypasses them
//   - one hit per attack window (sustained shapes tick), one hit per move within 0.3 s (a slam and its own splash
//     do not both land; the hits of a string are 450 ms or more apart and all count), nothing above 55 % of the
//     knight's health from one hit and nothing above 85 % from one whole move
// The markers here are plain placeholder meshes; a VFX pass can hide them (`damage.markers.visible = false`) and
// draw its own from the bus: 'telegraph', 'hazard:spawn', 'hazard:impact', 'hazard:end', 'projectile', 'pier:break'.
import * as THREE from 'three';
import { closestSegments } from '../combat/combat.js';
import { AI_TUNING } from './bossAI.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3(), _f = new THREE.Vector3();
const TIER = { short: 'short', moderate: 'moderate', knockdown: 'knockdown', grab: 'knockdown', pull: 'moderate' };

export function createDamage({ scene, actor, combat, controller, cameraRig, world, hall, bus, getDifficulty = () => 1 }) {
  const boss = actor.boss;
  const markers = new THREE.Group(); markers.name = 'EncounterMarkers'; scene.add(markers);
  const ringGeo = new THREE.RingGeometry(0.93, 1, 48); ringGeo.rotateX(-Math.PI / 2);
  const discGeo = new THREE.CircleGeometry(1, 40); discGeo.rotateX(-Math.PI / 2);
  const planeGeo = new THREE.PlaneGeometry(1, 1); planeGeo.rotateX(-Math.PI / 2); planeGeo.translate(0, 0, 0.5);
  const mat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false, side: THREE.DoubleSide });
  const pool = [];
  const marks = []; // { mesh, fill, t, dur, kind, follow }
  function marker(kind, { pos, r = 1, length = 1, width = 1, duration = 1, color = 0xff5a20, yaw = 0, follow = null, half = 0.4 }) {
    let m = pool.pop();
    if (!m) { m = { group: new THREE.Group(), edge: new THREE.Mesh(ringGeo, mat(0xff5a20, 0.9)), fill: new THREE.Mesh(discGeo, mat(0xff5a20, 0.25)) }; m.group.add(m.edge, m.fill); m.edge.renderOrder = 3; m.fill.renderOrder = 2; m.group.userData.noAO = true; }
    m.kind = kind; m.t = 0; m.dur = duration; m.follow = follow; m.r = r; m.length = length; m.width = width;
    m.edge.material.color.set(color); m.fill.material.color.set(color);
    m.edge.geometry = ringGeo; m.fill.geometry = discGeo; m.edge.visible = true;
    if (kind === 'lane') { m.fill.geometry = planeGeo; m.edge.visible = false; m.fill.scale.set(width, 1, length); }
    else if (kind === 'cone') { m.fill.geometry = m.coneGeo ||= (() => { const g = new THREE.CircleGeometry(1, 20, Math.PI / 2 - half, half * 2); g.rotateX(-Math.PI / 2); return g; })(); m.edge.visible = false; m.fill.scale.set(r, 1, r); }
    else { m.edge.scale.set(r, 1, r); m.fill.scale.set(0.01, 1, 0.01); }
    m.group.position.set(pos.x, 0.035 + marks.length * 0.0015, pos.z); m.group.rotation.y = yaw;
    markers.add(m.group); marks.push(m);
    return m;
  }
  const dropMark = (m) => { const i = marks.indexOf(m); if (i >= 0) marks.splice(i, 1); markers.remove(m.group); pool.push(m); };

  // lobbed chunk: a glowing lump on a ballistic arc (placeholder)
  const shots = [];
  const shotGeo = new THREE.IcosahedronGeometry(0.45, 1), shotMat = new THREE.MeshBasicMaterial({ color: 0xff8a30, fog: false, toneMapped: false });

  const hazards = []; // { x, z, r, at (clock), name, damage, stam, linger, mark, hit, tickAt, move }
  const seen = new Map(); // attack window -> clock of the last hit it dealt
  let clock = 0, lastMoveHit = { move: null, t: -1e9 }, grab = null, moveSerial = 0;
  const dealt = { serial: -1, sum: 0 };
  const D = {
    markers, hazards, marks, enabled: false, log: [], stats: { hits: 0, blocked: 0, parried: 0, dodged: 0, damage: 0, hazardHits: 0 }, lastHitBy: null,
    clear() {
      for (const m of [...marks]) dropMark(m);
      for (const h of hazards) bus.emit('hazard:end', { pos: new THREE.Vector3(h.x, 0, h.z) });
      hazards.length = 0; seen.clear(); grab = null; actor.grabbed = false;
      for (const s of shots) scene.remove(s.mesh); shots.length = 0;
    },
    /** distance-scaled shake: full inside 4 m, zero at 20 m (design 1.8) */
    shake(trauma, pos) {
      const p = controller.root.position, d = pos ? Math.hypot(pos.x - p.x, pos.z - p.z) : 0;
      const k = THREE.MathUtils.clamp(1 - (d - 4) / 16, 0, 1);
      if (trauma * k > 0.02) cameraRig.shake?.(1.5 * trauma * k, 0.18 + 0.4 * trauma);
    },
  };

  function deal(hit, moveName, from, extra = {}) {
    const diff = getDifficulty();
    let dmg = Math.min((hit.damage ?? 10) * (0.6 + 0.4 * diff), AI_TUNING.maxDamage * combat.maxHp / 100);
    // fast pass: a whole string never takes more than 85 % of his health, however many of its hits land
    if (!extra.noSource) { if (dealt.serial !== moveSerial) { dealt.serial = moveSerial; dealt.sum = 0; } dmg = Math.max(Math.min(dmg, (AI_TUNING.maxString ?? 85) * combat.maxHp / 100 - dealt.sum), 1); }
    const tier = TIER[hit.react] || 'short';
    const hpBefore = combat.hp;
    const result = combat.receiveHit({ damage: dmg, stamina: hit.stam || undefined, tier, from, unblockable: hit.block === false, source: extra.noSource ? undefined : actor.target, ignoreIframes: !!extra.ignoreIframes });
    const S = D.stats;
    if ((result === 'hit' || result === 'death') && !extra.noSource) dealt.sum += hpBefore - combat.hp;
    if (result === 'hit' || result === 'death') { S.hits++; S.damage += hpBefore - combat.hp; D.lastHitBy = { move: moveName, hit: hit.id || hit.name, damage: +(hpBefore - combat.hp).toFixed(1), t: +clock.toFixed(2) }; }
    else if (result === 'block' || result === 'guardBreak') S.blocked++; else if (result === 'parry') S.parried++; else if (result === 'iframe') S.dodged++;
    D.log.push({ t: +clock.toFixed(2), move: moveName, hit: hit.id || hit.name, result, hp: +combat.hp.toFixed(1) }); if (D.log.length > 60) D.log.shift();
    bus.emit('boss:hit', { move: moveName, hit: hit.id || hit.name, result, damage: hpBefore - combat.hp, tier, react: hit.react });
    return result;
  }

  // ---- move events: telegraphs, hazards, projectiles, shake ---------------------------------------------------------
  const offs = [
    boss.on('move_start', () => { moveSerial++; }),
    boss.on('tell', (e) => {
      if (!D.enabled) return;
      const m = boss.moves[e.move]; if (!m) return;
      // (fast pass: a later beat of a string cues its own hit; only a beat that carries a decal draws a marker)
      if (e.beat && !e.decal) return;
      const now = boss.state.t || 0, nextHit = e.beat ? m.hits.find((h) => h.t0 > now) : null;
      const lead = Math.max(((nextHit ? nextHit.t0 : m.windup ?? 1000) - now) / 1000, 0.3);
      if (e.decal) {
        const dc = e.decal;
        if (dc.type === 'lane') { marker('lane', { pos: boss.root.pos, length: dc.length || 8, width: dc.width || 2.4, duration: lead + 0.6, follow: 'root', yaw: boss.root.yaw }); bus.emit('telegraph', { kind: 'lane', pos: boss.root.pos.clone(), yaw: boss.root.yaw, length: dc.length, width: dc.width, duration: lead, move: e.move }); }
        else { marker('ring', { pos: boss.root.pos, r: dc.r || 4, duration: lead, follow: 'root' }); bus.emit('telegraph', { kind: 'ring', pos: boss.root.pos.clone(), r: dc.r, duration: lead, move: e.move }); }
      } else {
        const cone = m.hits.find((h) => h.shape === 'cone');
        if (cone) { marker('cone', { pos: boss.root.pos, r: cone.length || 9, half: ((cone.halfAngleDeg || 22) * Math.PI) / 180, duration: lead + (cone.t1 - cone.t0) / 1000, follow: 'gate', color: 0xff4a18 }); bus.emit('telegraph', { kind: 'cone', pos: boss.root.pos.clone(), r: cone.length, half: cone.halfAngleDeg, duration: lead, move: e.move }); }
        const ring = !cone && m.hits.length && m.hits.every((h) => h.shape === 'ring') ? m.hits[0] : null;
        if (ring) { marker('ring', { pos: boss.root.pos, r: ring.r1 || 5, duration: lead, follow: 'root' }); bus.emit('telegraph', { kind: 'ring', pos: boss.root.pos.clone(), r: ring.r1, duration: lead, move: e.move }); }
      }
    }),
    boss.on('mark', (e) => {
      if (!D.enabled || !e.pos) return;
      const dur = (e.landsInMs || 2500) / 1000;
      marker('disc', { pos: e.pos, r: e.radius || 2.2, duration: dur, color: 0xff6a20 });
      bus.emit('telegraph', { kind: 'disc', pos: e.pos.clone(), r: e.radius || 2.2, duration: dur, move: e.move });
    }),
    boss.on('projectile', (e) => {
      if (!D.enabled || !e.from || !e.to) return;
      const mesh = new THREE.Mesh(shotGeo, shotMat); mesh.position.copy(e.from); scene.add(mesh);
      shots.push({ mesh, from: e.from.clone(), to: e.to.clone(), t: 0, dur: (e.flightMs || 1200) / 1000, arc: e.arc ?? 6 });
      bus.emit('projectile', { name: e.name, from: e.from.clone(), to: e.to.clone(), flight: (e.flightMs || 1200) / 1000, arc: e.arc ?? 6 });
    }),
    boss.on('hazard', (e) => {
      if (!D.enabled) return;
      for (const pt of e.points || []) {
        const delay = (pt.delay ?? 900) / 1000, r = pt.r || e.hitRadius || 1.2;
        const pos = new THREE.Vector3(pt.x, 0, pt.z);
        // keep them on the hall floor
        pos.x = THREE.MathUtils.clamp(pos.x, hall.bounds.x0 + 0.5, hall.bounds.x1 - 0.5); pos.z = THREE.MathUtils.clamp(pos.z, hall.bounds.z0 + 0.5, hall.bounds.z1 - 0.5);
        const already = marks.find((m) => m.kind === 'disc' && Math.hypot(m.group.position.x - pos.x, m.group.position.z - pos.z) < 0.3);
        const mark = already || marker('disc', { pos, r, duration: delay, color: 0xff6a20 });
        hazards.push({ x: pos.x, z: pos.z, r, at: clock + delay, name: e.name || 'hazard', damage: e.damage ?? 16, stam: e.stam ?? 20, linger: (e.lingerMs || 0) / 1000, mark, hit: false, move: e.move });
        bus.emit('hazard:spawn', { name: e.name, pos: pos.clone(), r, delay, move: e.move });
      }
    }),
    boss.on('shake', (e) => D.shake(e.trauma ?? 0.4, e.pos || boss.root.pos)),
    boss.on('step', (e) => { if (actor.mode === 'awake') D.shake(e.trauma ?? 0.1, e.pos); }),
    boss.on('plant', (e) => D.shake(0.14, e.pos)),
    boss.on('move_end', () => { for (const m of [...marks]) if (m.follow) dropMark(m); }),
  ];

  // ---- breakable piers: a strike / the ram / the lobbed chunk landing on one --------------------------------------------
  function pierAt(x, z, reach) {
    for (const p of hall.piers) {
      if (world.brokenPiers?.has(p.index)) continue;
      if (Math.hypot(p.x - x, p.z - z) < p.radius + reach) return p;
    }
    return null;
  }
  function tryBreak(x, z, reach, why) {
    const p = pierAt(x, z, reach);
    if (!p || !p.breakable) return false;
    const at = world.breakPier(p.index);
    D.shake(0.8, p);
    bus.emit('pier:break', { index: p.index, pos: new THREE.Vector3(p.x, 0, p.z), why, at });
    return true;
  }

  D.update = (dt) => {
    clock += dt;
    // markers: the fill grows to the edge as the hit approaches
    for (const m of [...marks]) {
      m.t += dt;
      const k = Math.min(m.t / Math.max(m.dur, 0.01), 1);
      if (m.follow === 'root') { m.group.position.x = boss.root.pos.x; m.group.position.z = boss.root.pos.z; m.group.rotation.y = boss.root.yaw; }
      else if (m.follow === 'gate') { const g = boss.pose.gate, gd = boss.pose.gateDir; m.group.position.x = g.x; m.group.position.z = g.z; m.group.rotation.y = Math.atan2(gd.x, gd.z); }
      if (m.kind === 'ring' || m.kind === 'disc') { const s = Math.max(m.r * (m.burning ? 1 : k), 0.01); m.fill.scale.set(s, 1, s); m.fill.material.opacity = m.burning ? 0.3 + 0.12 * Math.sin(clock * 9 + m.r) : 0.14 + 0.3 * k; m.edge.material.opacity = 0.55 + 0.4 * k; }
      else m.fill.material.opacity = 0.12 + 0.3 * k;
      if (k >= 1 && !m.hold) dropMark(m);
    }
    for (let i = shots.length - 1; i >= 0; i--) {
      const s = shots[i]; s.t += dt; const k = Math.min(s.t / s.dur, 1);
      s.mesh.position.lerpVectors(s.from, s.to, k); s.mesh.position.y += Math.sin(Math.PI * k) * s.arc;
      if (k >= 1) { scene.remove(s.mesh); shots.splice(i, 1); }
    }
    if (!D.enabled) return;
    const p = controller.root.position, H = combat.hurt;
    // ---- hazards -----------------------------------------------------------------------------------------------------
    for (let i = hazards.length - 1; i >= 0; i--) {
      const h = hazards[i];
      if (!h.hit && clock >= h.at) {
        h.hit = true;
        const inside = Math.hypot(p.x - h.x, p.z - h.z) <= h.r + 0.3;
        let res = null;
        if (inside && !controller.dead) { res = deal({ id: h.name, damage: h.damage, stam: h.stam, block: true, react: h.damage >= 30 ? 'knockdown' : 'moderate' }, h.move || h.name, _f.set(h.x, 0, h.z).clone(), { noSource: true }); D.stats.hazardHits++; }
        D.shake(h.damage >= 30 ? 0.6 : 0.2, h);
        if (h.damage >= 30) tryBreak(h.x, h.z, h.r * 0.6, 'chunk');
        bus.emit('hazard:impact', { name: h.name, pos: new THREE.Vector3(h.x, 0, h.z), r: h.r, hit: res });
        if (h.linger > 0) { h.until = clock + h.linger; h.tickAt = clock + 0.5; if (h.mark && marks.includes(h.mark)) { h.mark.hold = true; h.mark.burning = true; } else { h.mark = marker('disc', { pos: h, r: h.r, duration: h.linger, color: 0xff5a18 }); h.mark.hold = true; h.mark.burning = true; } h.mark.r = h.r * 0.8; }
        else { if (h.mark) dropMark(h.mark); hazards.splice(i, 1); }
        continue;
      }
      if (h.hit && h.linger > 0) {
        if (clock >= h.tickAt) { h.tickAt = clock + 0.5; if (!controller.dead && Math.hypot(p.x - h.x, p.z - h.z) <= h.r * 0.8 + 0.2 && p.y < 0.6) deal({ id: `${h.name}_fire`, damage: 6, stam: 0, block: false, react: 'short' }, h.move || h.name, _f.set(h.x, 0, h.z).clone(), { noSource: true }); }
        if (clock >= h.until) { if (h.mark) dropMark(h.mark); bus.emit('hazard:end', { pos: new THREE.Vector3(h.x, 0, h.z) }); hazards.splice(i, 1); }
      }
    }
    // ---- the grab: dragged to the gate, then thrown down ---------------------------------------------------------------
    actor.grabbed = !!grab; // (solid limbs are off while he is held: bossActor.solids)
    if (grab) {
      grab.t += dt;
      const g = boss.pose.gate, dx = g.x - p.x, dz = g.z - p.z, d = Math.hypot(dx, dz);
      if (d > 2.4 && !controller.dead) { const s = Math.min(7 * dt, d - 2.4); const mx = (dx / d) * s, mz = (dz / d) * s; controller.pos.x += mx; controller.pos.z += mz; controller.prevPos.x += mx; controller.prevPos.z += mz; controller.root.position.x += mx; controller.root.position.z += mz; }
      if (grab.t >= grab.dur) { if (!controller.dead) deal({ id: 'grab_throw', damage: grab.rest, block: false, react: 'knockdown' }, grab.move, boss.root.pos.clone(), { ignoreIframes: true }); grab = null; }
    }
    if (controller.dead) return;
    // ---- attack shapes vs the knight's hurt capsule ---------------------------------------------------------------------
    const R = H.r;
    let best = null;
    for (const s of boss.shapes.attacks) {
      const hit = s.hit; if (!hit) continue;
      const key = `${moveSerial}:${s.move}:${hit.id}`;
      const last = seen.get(key);
      if (last != null && (!hit.tickMs || clock - last < hit.tickMs / 1000)) { if (s.type === 'capsule') pierCheck(s); continue; }
      let touch = false;
      if (s.type === 'capsule') {
        pierCheck(s);
        const travel = Math.max(s.b.distanceTo(s.pb), s.a.distanceTo(s.pa));
        const n = Math.min(Math.max(Math.ceil(travel / Math.max(s.r, 0.2)), 1), 8);
        for (let i = 1; i <= n && !touch; i++) {
          const k = i / n;
          _a.lerpVectors(s.pa, s.a, k); _b.lerpVectors(s.pb, s.b, k);
          const rr = s.r + R;
          if (closestSegments(_a, _b, H.a, H.b, _c, _d) <= rr * rr) touch = true;
        }
        if (touch && hit.inner && Math.hypot(p.x - boss.root.pos.x, p.z - boss.root.pos.z) < hit.inner) touch = false; // the arm passes over a knight at its feet
      } else if (s.type === 'ring') {
        const d = Math.hypot(p.x - s.c.x, p.z - s.c.z);
        touch = Math.abs(d - s.r) <= s.thick / 2 + R && H.a.y - R < (s.height ?? 1.0);
      } else if (s.type === 'cone') {
        _e.set(p.x - s.o.x, 0, p.z - s.o.z); const d = _e.length();
        _f.set(s.dir.x, 0, s.dir.z).normalize();
        touch = d < s.len + R && d > 0.01 && _e.dot(_f) / d >= s.cosHalf;
      }
      if (!touch) continue;
      seen.set(key, clock);
      if (!best || (hit.damage || 0) > (best.hit.damage || 0)) best = s;
    }
    if (best && !(lastMoveHit.move === best.move && lastMoveHit.serial === moveSerial && clock - lastMoveHit.t < 0.3 && !best.hit.tickMs)) {
      const hit = best.hit;
      lastMoveHit = { move: best.move, serial: moveSerial, t: clock };
      if (hit.react === 'grab') {
        const res = deal({ ...hit, damage: Math.min(hit.damage, AI_TUNING.maxDamage) * 0.45 }, best.move, boss.root.pos.clone());
        if (res === 'hit') { const m = boss.moves[best.move]; const drag = m?.phases.find((ph) => /drag|pull|lift/i.test(ph.name)); grab = { t: 0, dur: (drag?.ms || 800) / 1000, rest: Math.min(hit.damage, AI_TUNING.maxDamage) * 0.55, move: best.move }; bus.emit('boss:grab', { move: best.move }); }
      } else {
        const res = deal(hit, best.move, boss.root.pos.clone());
        if (res === 'hit' && hit.react === 'pull') { const g = boss.pose.gate, dx = g.x - p.x, dz = g.z - p.z, d = Math.hypot(dx, dz) || 1, s = Math.min(1.6, Math.max(d - 2.6, 0)); controller.pos.x += (dx / d) * s; controller.pos.z += (dz / d) * s; }
      }
    }
    if (seen.size > 80) { for (const [k, t] of seen) if (clock - t > 6) seen.delete(k); }
  };
  function pierCheck(s) {
    if (!s.hit || !(s.hit.kind === 'strike' || s.hit.kind === 'sustained')) return;
    // the far end of the limb (hand / ram head), near the floor or at ram height
    if (s.b.y < 2.4) tryBreak(s.b.x, s.b.z, s.r * 0.8, s.move);
  }
  D.tryBreak = tryBreak;
  D.dispose = () => { for (const off of offs) off(); D.clear(); scene.remove(markers); };
  return D;
}
