// Target registry: everything the knight can lock on to and hit. The boss plugs in here later with the same shape.
//
//   targets.add({
//     id, name,
//     position: THREE.Vector3            feet, world (read every step; a live reference)
//     radius                             body circle the knight cannot walk through (0 = none)
//     hp, maxHp, stance, maxStance       plain numbers the registry updates in damage()
//     capsules(out)                      -> [{ a: Vector3, b: Vector3, r, part }] hurt capsules, world space, this step
//     lockPoints                         [{ name, get(out: Vector3) }]  first = default
//     camera: { scale }                  boom factor for the locked camera (1 = boss size, 0.62 = man size)
//     bar: 'world' | 'boss' | null       which health bar the HUD draws
//     activeWindow()                     -> true while the target's own attack is active (counter-hit bonus)
//     onHit(hit, result)                 after damage was applied (stagger, VFX, AI)
//     onDeath(hit) / reset()
//   })
//   targets.damage(target, { damage, stance, point, dir, action, critical }) -> { damage, killed, stanceBroken, counter }
import * as THREE from 'three';
import { events } from './events.js';
import { VITALS, DUMMY, CRIT } from './tuning.js';

export function createTargets() {
  const list = [];
  const api = {
    list,
    add(t) {
      t.alive = t.alive ?? true;
      t.maxHp = t.maxHp ?? t.hp ?? 100;
      t.hp = t.hp ?? t.maxHp;
      t.maxStance = t.maxStance ?? t.stance ?? 0;
      t.stance = t.maxStance;
      t.stanceBroken = 0; // seconds left
      t.lastHit = -1e9; // registry clock of the last damage (ghost bars)
      t.recent = 0; // damage accumulated in the current string
      t.camera = t.camera ?? { scale: 1 };
      list.push(t);
      return t;
    },
    remove(t) {
      const i = list.indexOf(t);
      if (i >= 0) list.splice(i, 1);
    },
    get(id) {
      return list.find((t) => t.id === id) || null;
    },
    time: 0,
    update(dt) {
      api.time += dt;
      for (const t of list) {
        if (t.stanceBroken > 0) {
          t.stanceBroken -= dt;
          if (t.stanceBroken <= 0) t.stance = t.maxStance;
        }
        if (api.time - t.lastHit > 2) t.recent = 0;
        t.update?.(dt, api.time);
      }
    },
    damage(t, hit) {
      if (!t.alive) return { damage: 0, killed: false };
      const counter = !!t.activeWindow?.();
      let dmg = hit.damage * (counter ? VITALS.counterHitBonus : 1);
      dmg = Math.round(dmg * 10) / 10;
      t.hp = Math.max(t.hp - dmg, 0);
      t.lastHit = api.time;
      t.recent += dmg;
      let stanceBroken = false;
      if (hit.critical) {
        t.stanceBroken = 0;
        t.stance = t.maxStance;
      } else if (t.maxStance > 0 && t.stanceBroken <= 0 && hit.stance) {
        t.stance -= hit.stance;
        if (t.stance <= 0) {
          t.stanceBroken = CRIT.stanceBrokenTime / 1000;
          stanceBroken = true;
        }
      }
      const killed = t.hp <= 0;
      const result = { damage: dmg, killed, stanceBroken, counter };
      t.onHit?.(hit, result);
      if (stanceBroken) events.emit('targetStanceBreak', { target: t });
      if (killed) {
        t.alive = false;
        t.onDeath?.(hit);
        events.emit('targetDeath', { target: t });
      }
      return result;
    },
    resetAll() {
      for (const t of list) t.reset?.();
    },
  };
  return api;
}

// ---------------------------------------------------------------------------------------------------------------
// Training dummy: an armour stand (post, cross-bar, straw-stuffed gambeson, dented breastplate, kettle helm) built
// from primitives. It takes hits, rocks on a damped spring away from the blow, falls apart at 0 HP and stands up again.
const _v = new THREE.Vector3();
let dummyMats = null;
function materials() {
  if (dummyMats) return dummyMats;
  dummyMats = {
    wood: new THREE.MeshStandardMaterial({ color: 0x4a3524, roughness: 0.92, metalness: 0 }),
    straw: new THREE.MeshStandardMaterial({ color: 0x5e4f30, roughness: 1, metalness: 0 }),
    cloth: new THREE.MeshStandardMaterial({ color: 0x4d2a22, roughness: 0.95, metalness: 0 }),
    steel: new THREE.MeshStandardMaterial({ color: 0x6d7275, roughness: 0.48, metalness: 0.85 }),
    rope: new THREE.MeshStandardMaterial({ color: 0x6b5a3c, roughness: 1, metalness: 0 }),
  };
  return dummyMats;
}

export function createDummy(scene, def) {
  const M = materials();
  const root = new THREE.Group();
  root.name = `Dummy:${def.id}`;
  const body = new THREE.Group(); // rocks about the foot of the post
  root.add(body);
  const add = (geo, mat, x, y, z, parent = body) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  // base: two crossed sleepers + wedges (stays put)
  for (const r of [0, Math.PI / 2]) add(new THREE.BoxGeometry(1.05, 0.1, 0.16), M.wood, 0, 0.05, 0, root).rotation.y = r + 0.3;
  add(new THREE.CylinderGeometry(0.075, 0.09, 1.72, 8), M.wood, 0, 0.86, 0); // post
  const bar = add(new THREE.CylinderGeometry(0.045, 0.045, 1.02, 8), M.wood, 0, 1.4, 0); // cross-bar (shoulders)
  bar.rotation.z = Math.PI / 2;
  // straw-stuffed gambeson + skirt
  const torso = add(new THREE.CapsuleGeometry(0.21, 0.36, 4, 12), M.cloth, 0, 1.13, 0);
  torso.scale.set(1.08, 1, 0.82);
  add(new THREE.CylinderGeometry(0.2, 0.3, 0.34, 12, 1, true), M.cloth, 0, 0.74, 0).material.side = THREE.DoubleSide;
  for (const s of [-1, 1]) {
    const arm = add(new THREE.CapsuleGeometry(0.075, 0.3, 3, 8), M.straw, s * 0.42, 1.36, 0);
    arm.rotation.z = s * 1.25;
    add(new THREE.TorusGeometry(0.08, 0.015, 6, 12), M.rope, s * 0.3, 1.39, 0).rotation.y = Math.PI / 2;
  }
  // dented breastplate: a squashed half-sphere on the chest, a gorget ring
  const plate = add(new THREE.SphereGeometry(0.235, 16, 10, 0, Math.PI), M.steel, 0, 1.2, 0.02);
  plate.scale.set(1.0, 1.12, 0.62);
  add(new THREE.TorusGeometry(0.115, 0.03, 6, 14), M.steel, 0, 1.47, 0).rotation.x = Math.PI / 2;
  // straw head in a kettle helm
  add(new THREE.SphereGeometry(0.125, 12, 10), M.straw, 0, 1.62, 0);
  const helm = add(new THREE.SphereGeometry(0.14, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), M.steel, 0, 1.65, 0);
  helm.scale.y = 0.95;
  const brim = add(new THREE.CylinderGeometry(0.215, 0.235, 0.022, 16), M.steel, 0, 1.655, 0);
  brim.rotation.x = 0.06;
  // a round wooden buckler hung on the left of the bar
  const buck = add(new THREE.CylinderGeometry(0.2, 0.2, 0.035, 14), M.wood, 0.47, 1.12, 0.06);
  buck.rotation.set(Math.PI / 2, 0, 0.2);
  add(new THREE.SphereGeometry(0.055, 8, 6), M.steel, 0.47, 1.12, 0.09);

  root.position.set(def.pos[0], 0, def.pos[1]);
  root.rotation.y = def.yaw || 0;
  scene.add(root);

  // rocking spring: tilt (rad) about two horizontal axes in the dummy's own frame
  const tilt = new THREE.Vector2();
  const tiltV = new THREE.Vector2();
  let down = 0; // > 0: knocked over, seconds until it stands up again
  let idle = 0;
  const position = root.position;
  const target = {
    id: def.id,
    name: def.name,
    kind: 'dummy',
    root,
    position,
    radius: DUMMY.radius,
    hp: def.hp,
    maxHp: def.hp,
    stance: def.stance,
    maxStance: def.stance,
    camera: { scale: 0.62 },
    bar: 'world',
    height: DUMMY.height,
    staggers: 0,
    capsules(out = []) {
      out.length = 0;
      if (down > 0) return out;
      out.push({ a: new THREE.Vector3(position.x, 0.25, position.z), b: new THREE.Vector3(position.x, 1.55, position.z), r: 0.3, part: 'body' });
      return out;
    },
    lockPoints: [{ name: 'core', get: (o) => o.set(position.x, down > 0 ? 0.5 : 1.2, position.z) }],
    onHit(hit, res) {
      idle = 0;
      // rock away from the blow (hit.dir = travel direction of the blade, world)
      const d = _v.copy(hit.dir || _v.set(0, 0, 1)).setY(0);
      if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
      d.normalize().applyAxisAngle(THREE.Object3D.DEFAULT_UP, -root.rotation.y);
      const k = 2.2 + (hit.stance || 6) * 0.22;
      tiltV.x += d.z * k; // tilt about local X = pitch forward / back
      tiltV.y -= d.x * k; // about local Z
      target.staggers++;
      events.emit('targetStagger', { target });
    },
    onDeath() {
      down = DUMMY.respawnAfter;
    },
    reset() {
      target.hp = target.maxHp;
      target.stance = target.maxStance;
      target.stanceBroken = 0;
      target.alive = true;
      target.recent = 0;
      down = 0;
      tilt.set(0, 0);
      tiltV.set(0, 0);
      body.rotation.set(0, 0, 0);
      events.emit('targetReset', { target });
    },
    update(dt) {
      if (down > 0) {
        down -= dt;
        // lies on its back, then is stood up again
        const want = down > 0.6 ? 1.45 : 0;
        tilt.x += (want - tilt.x) * (1 - Math.exp(-9 * dt));
        tilt.y *= Math.exp(-6 * dt);
        if (down <= 0) target.reset();
      } else {
        // damped spring (about 3 Hz, settles in a second); a stance-broken stand hangs back, open for the riposte
        const rest = target.stanceBroken > 0 ? 0.3 : 0;
        const k = 380;
        const c = 9;
        tiltV.x += (-k * (tilt.x - rest) - c * tiltV.x) * dt;
        tiltV.y += (-k * tilt.y - c * tiltV.y) * dt;
        tilt.x = Math.min(Math.max(tilt.x + tiltV.x * dt, -0.5), 0.5);
        tilt.y = Math.min(Math.max(tilt.y + tiltV.y * dt, -0.5), 0.5);
        idle += dt;
        if (idle > DUMMY.resetAfter && target.hp < target.maxHp) target.reset();
      }
      body.rotation.x = tilt.x;
      body.rotation.z = tilt.y;
    },
  };
  return target;
}
