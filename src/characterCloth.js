// Wires the generic cloth module to a loaded character: uses Cape*/Tabard*
// meshes from the GLB when present, otherwise builds procedural panels.
import * as THREE from 'three';
import { createCloth, createColliders, createTatteredMaterial } from './cloth.js';

export function setupCharacterCloth({ model, scene, resolveBone, config }) {
  const cc = config.cloth;
  model.updateMatrixWorld(true);

  const colliders = createColliders(cc.colliders, resolveBone, { scale: cc.colliderScale, space: model });
  colliders.update();
  scene.add(colliders.helper);
  if (colliders.missing.length) console.warn('[cloth] colliders skipped (bones not found):', colliders.missing.join(', '));

  const baseParams = {
    substeps: cc.substeps,
    iterations: cc.iterations,
    gravity: cc.gravity,
    damping: cc.damping,
    stretchCompliance: cc.stretchCompliance,
    bendCompliance: cc.bendCompliance,
    maxStrain: cc.maxStrain,
    tetherSlack: cc.tetherSlack,
    thickness: cc.thickness,
    friction: cc.friction,
    worldInertia: cc.worldInertia,
    maxSpeed: cc.maxSpeed,
    groundY: cc.groundY,
    pinThreshold: cc.pinThreshold,
    pinCollisionRamp: cc.pinCollisionRamp,
    sideCore: cc.sideCore,
    floorFriction: cc.floorFriction,
    gravityScale: cc.gravityScale,
    maxWorldSpeed: cc.maxWorldSpeed,
    wind: cc.wind,
  };
  const paramsFor = (name) => {
    // the most specific (longest) matching prefix wins
    const key = Object.keys(cc.perCloth || {})
      .filter((p) => name.toLowerCase().startsWith(p.toLowerCase()))
      .sort((a, b) => b.length - a.length)[0];
    return { ...baseParams, restore: cc.restore, ...(key ? cc.perCloth[key] : {}) };
  };
  // model-space direction (bind pose) -> a vector riding on `bone`
  const _bq = new THREE.Quaternion();
  const modelQ = model.getWorldQuaternion(new THREE.Quaternion());
  const rider = (boneAlias, v) => {
    const bone = boneAlias?.isObject3D ? boneAlias : resolveBone(boneAlias);
    if (!bone) return null;
    const local = new THREE.Vector3().fromArray(v).applyQuaternion(modelQ).applyQuaternion(bone.getWorldQuaternion(_bq).invert()).normalize();
    return { bone, local, world: new THREE.Vector3() };
  };
  const riders = [];
  const cones = []; // { cloth, up, out, cfg }
  const legBones = ['L', 'R'].map((s) => [resolveBone(`upperLeg${s}`), resolveBone(`lowerLeg${s}`)]).filter((l) => l[0] && l[1]);
  const _h = new THREE.Vector3();
  const _k = new THREE.Vector3();
  const D2R = Math.PI / 180;
  const refresh = () => {
    for (const r of riders) {
      r.world.copy(r.local).applyQuaternion(r.bone.getWorldQuaternion(_bq));
      r.origin?.setFromMatrixPosition(r.bone.matrixWorld);
    }
    // max-angle limit of every panel: its base angle, opened up to a thigh that is raised under it (+ margin), never past `cap`
    for (const c of cones) {
      let ang = c.cfg.maxAngle * D2R;
      if (c.cfg.legs) {
        for (const [thigh, calf] of legBones) {
          _k.setFromMatrixPosition(calf.matrixWorld).sub(_h.setFromMatrixPosition(thigh.matrixWorld)).normalize();
          if (_k.dot(c.out.world) < 0.05) continue;
          ang = Math.max(ang, Math.acos(Math.min(Math.max(-_k.dot(c.up.world), -1), 1)) + (c.cfg.margin ?? 12) * D2R);
        }
      }
      c.cloth.coneAngle = Math.min(ang, (c.cfg.cap ?? 100) * D2R);
    }
  };
  /** Wool with a readable shadow side: sheen lobe + a low self-lit floor in the cloth's own colour (never black-purple in shade). */
  const woolMaterial = (src, look) => {
    const m = new THREE.MeshPhysicalMaterial();
    THREE.MeshStandardMaterial.prototype.copy.call(m, src);
    m.defines = { STANDARD: '', PHYSICAL: '' };
    m.name = src.name;
    m.side = THREE.DoubleSide; // back faces are shaded with the flipped normal
    m.shadowSide = THREE.DoubleSide;
    m.sheen = look.sheen ?? 1;
    m.sheenRoughness = look.sheenRoughness ?? 0.5;
    m.sheenColor = new THREE.Color(look.sheenColor ?? 0x8a2a30);
    m.emissive = new THREE.Color(look.shade ?? 0x3a0a10);
    m.emissiveMap = src.map || null;
    m.emissiveIntensity = look.shadeIntensity ?? 1;
    m.envMapIntensity = look.envMapIntensity ?? 1.6;
    m.roughness = Math.min(src.roughness, 0.95);
    return m;
  };

  const cloths = [];
  let source = 'glb';

  // ---- 1. authored cloth meshes
  const authored = [];
  model.traverse((o) => {
    if (!o.isMesh) return;
    const prefix = cc.meshPrefixes.find((p) => o.name.toLowerCase().startsWith(p.toLowerCase()));
    if (prefix) authored.push({ mesh: o, prefix });
  });
  const skeletons = new Set();
  for (const { mesh, prefix } of authored) {
    try {
      if (mesh.isSkinnedMesh) {
        mesh.skeleton.update();
        skeletons.add(mesh.skeleton);
      }
      const params = paramsFor(mesh.name);
      const cloth = createCloth({
        name: mesh.name,
        mesh,
        pinBone: resolveBone(params.pinTo || cc.rigidPinBone[prefix]) || mesh.parent,
        rigidPins: !!params.pinTo,
        colliders,
        space: model,
        params,
      });
      // lateral axis (restoring drift + spread monitor) and one-sided collider groups, riding on their bones
      if (params.lateral) {
        const r = rider(params.lateral.bone, params.lateral.axis);
        if (r) {
          riders.push(r);
          r.origin = new THREE.Vector3();
          refresh();
          cloth.setLateral(r.world, r.origin);
        }
      }
      const groups = [];
      for (const g of params.sided || []) {
        if (g.bone === 'self') {
          // the direction rides on each collider's own bone (feet: on the shin), i.e. the anatomical front / back of
          // that limb segment - always perpendicular to it, whatever the pose
          for (const c of colliders.list) {
            if (!g.colliders.includes(c.name) || !c.boneA) continue;
            const r = rider(/sabaton|heel/.test(c.name) ? c.boneA.parent : c.boneA, g.dir);
            if (!r) continue;
            riders.push(r);
            groups.push({ dir: r.world, up: 0, reach: g.reach ?? 0.1, colliders: [c.name] });
          }
          continue;
        }
        const r = rider(g.bone, g.dir);
        if (!r) continue;
        riders.push(r);
        groups.push({ dir: r.world, up: g.up || 0, reach: g.reach ?? 0.1, colliders: g.colliders });
      }
      if (groups.length) cloth.setSided(groups);
      if (params.cone) {
        const up = rider(params.cone.bone, params.cone.up || [0, 1, 0]);
        const out = rider(params.cone.bone, params.cone.out || [0, 0, 1]);
        if (up && out) {
          riders.push(up, out);
          cones.push({ cloth, up, out, cfg: params.cone });
          cloth.setCone(up.world, out.world);
        }
      }
      // gathered pin line: the rigid pins are drawn together across the panel and pleated in depth, so the cloth
      // below (cut wider than its pinned edge now is) falls in folds instead of hanging off a flat board
      const G = params.gather;
      if (G && cloth.lat0 && cloth.pinned.some((q) => q.bone)) {
        const ax = cloth.latAxis;
        const og = cloth.latOrigin;
        const outw = rider(params.pinTo || 'chest', G.out || [0, 0, -1]);
        outw.world.copy(outw.local).applyQuaternion(outw.bone.getWorldQuaternion(_bq));
        let lo = Infinity;
        let hi = -Infinity;
        const w = new THREE.Vector3();
        for (const q of cloth.pinned) {
          if (!q.bone) continue;
          const u = w.copy(q.local).applyMatrix4(q.bone.matrixWorld).sub(og).dot(ax);
          lo = Math.min(lo, u);
          hi = Math.max(hi, u);
        }
        const mid = (lo + hi) / 2;
        const half = Math.max((hi - lo) / 2, 1e-3);
        const lambda = (2 * half * (1 - G.compress)) / G.pleats;
        const amp = G.depth ?? (lambda * Math.sqrt(G.compress)) / Math.PI;
        for (const q of cloth.pinned) {
          if (!q.bone) continue;
          w.copy(q.local).applyMatrix4(q.bone.matrixWorld);
          const u = w.clone().sub(og).dot(ax) - mid;
          const t = u / half; // -1 .. 1 across the pinned edge
          w.addScaledVector(ax, -u * G.compress);
          w.addScaledVector(outw.world, amp * Math.cos(Math.PI * G.pleats * t) + (G.curve ?? 0) * (1 - t * t));
          q.local.copy(q.bone.worldToLocal(w));
        }
      }
      if (cc.look && cloth.mesh.material.isMeshStandardMaterial) cloth.mesh.material = woolMaterial(cloth.mesh.material, cc.look);
      cloth.mesh.material.alphaToCoverage = true; // MSAA-resolved tatter edges instead of stair steps
      scene.add(cloth.mesh);
      cloths.push(cloth);
    } catch (e) {
      console.warn(`[cloth] failed to build cloth from mesh "${mesh.name}"`, e);
    }
  }

  // ---- 2. procedural placeholder panels
  if (cloths.length === 0) {
    source = 'procedural';
    const pc = cc.procedural;
    const chest = resolveBone('chest');
    const hips = resolveBone('hips');
    const armL = resolveBone('upperArmL');
    const armR = resolveBone('upperArmR');
    const P = (b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);

    if (chest && armL && armR) {
      const sL = P(armL);
      const sR = P(armR);
      const mid = sL.clone().add(sR).multiplyScalar(0.5);
      const right = sR.clone().sub(sL).setY(0).normalize();
      const fwd = new THREE.Vector3(0, 1, 0).cross(right).normalize(); // character forward at bind (up x right)
      const s = pc.cape;
      // keep the pinned edges outside the collision volumes they hang from
      const radiusOf = (n) => colliders.list.find((c) => c.name === n)?.radius ?? 0;
      const capeBack = Math.max(s.backOffset, radiusOf('chest') + cc.thickness + 0.03 + 0.012);
      const beltOut = radiusOf('pelvis') + cc.thickness + 0.012;
      const cloth = createCloth({
        name: 'Cape(procedural)',
        grid: {
          cols: s.cols,
          rows: s.rows,
          position(u, v, out) {
            const width = THREE.MathUtils.lerp(s.topWidth, s.bottomWidth, v);
            const wrap = Math.pow(Math.abs(u - 0.5) * 2, 2) * 0.07 * (1 - v); // collar wraps round the shoulders
            return out
              .copy(mid)
              .addScaledVector(right, (u - 0.5) * width)
              .addScaledVector(fwd, -(capeBack + v * 0.22) + wrap)
              .setY(mid.y + s.drop - v * s.length);
          },
        },
        pins: [{ row: 0, bone: chest }],
        colliders,
        material: createTatteredMaterial({ color: pc.color, seed: 3, tatter: 0.2, holes: 6 }),
        params: { ...baseParams, layerOffset: 0.012 },
      });
      scene.add(cloth.mesh);
      cloths.push(cloth);

      if (hips) {
        const h = P(hips);
        for (const [name, s2, dir, seed] of [
          ['TabardFront(procedural)', pc.tabardFront, 1, 7],
          ['TabardBack(procedural)', pc.tabardBack, -1, 11],
        ]) {
          const tab = createCloth({
            name,
            grid: {
              cols: s2.cols,
              rows: s2.rows,
              position(u, v, out) {
                const width = THREE.MathUtils.lerp(s2.topWidth, s2.bottomWidth, v);
                return out
                  .copy(h)
                  .addScaledVector(right, (u - 0.5) * width * dir)
                  .addScaledVector(fwd, dir * (Math.max(s2.offset, beltOut) + v * 0.05))
                  .setY(h.y + 0.06 - v * s2.length);
              },
            },
            pins: [{ row: 0, bone: hips }],
            colliders,
            material: createTatteredMaterial({ color: pc.color, seed, tatter: 0.14, holes: 2 }),
            params: { ...baseParams },
          });
          scene.add(tab.mesh);
          cloths.push(tab);
        }
      }
    } else {
      console.warn('[cloth] cannot build procedural cloth: chest / upper-arm bones not resolved');
    }
  }

  // ---- layering (cape rides outside the back tabard) + solve order (inner cloths first)
  const find = (prefix) => cloths.find((c) => c.name.toLowerCase().startsWith(prefix.toLowerCase()));
  for (const L of cc.layers || []) {
    const outer = find(L.outer);
    const inner = find(L.inner);
    if (outer && inner && outer !== inner) {
      outer.layerOutside(inner, L.margin, colliders.list.find((c) => c.name === (L.ref || 'pelvis')) || null);
      cloths.splice(cloths.indexOf(outer), 1);
      cloths.push(outer);
    }
  }

  const prefixes = cc.meshPrefixes.map((p) => p.toLowerCase());
  const isCloth = (o) => prefixes.some((p) => o.name.toLowerCase().startsWith(p));
  const _p = new THREE.Vector3();
  const _n = new THREE.Vector3();
  const _nm = new THREE.Matrix3();

  /** Visit world-space (position, normal, dominant bone name) of every `step`-th vertex of the body + prop meshes. */
  function forEachBodyVertex(step, fn, skip = null) {
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      if (!o.isMesh || isCloth(o) || !o.visible) return;
      if (skip && skip.test(o.material?.name || '')) return;
      const g = o.geometry;
      const pos = g.attributes.position;
      const nor = g.attributes.normal;
      if (!nor) return;
      if (o.isSkinnedMesh) o.skeleton.update();
      else _nm.getNormalMatrix(o.matrixWorld);
      const si = g.attributes.skinIndex;
      const sw = g.attributes.skinWeight;
      for (let i = 0; i < pos.count; i += step) {
        let bone = o.name;
        if (o.isSkinnedMesh) {
          o.getVertexPosition(i, _p);
          _n.fromBufferAttribute(pos, i).addScaledVector(_v.fromBufferAttribute(nor, i), 0.01);
          o.applyBoneTransform(i, _n);
          _p.applyMatrix4(o.matrixWorld);
          _n.applyMatrix4(o.matrixWorld).sub(_p).normalize();
          let bw = -1;
          for (let k = 0; k < 4; k++) {
            const w = sw.getComponent(i, k);
            if (w > bw) {
              bw = w;
              bone = o.skeleton.bones[si.getComponent(i, k)].name;
            }
          }
        } else {
          _p.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          _n.fromBufferAttribute(nor, i).applyMatrix3(_nm).normalize();
        }
        fn(_p, _n, bone);
      }
    });
  }
  const _v = new THREE.Vector3();

  const system = {
    source,
    cloths,
    colliders,
    byName: Object.fromEntries(cloths.map((c) => [c.name, c])),
    enabled: true,
    ms: 0, // smoothed CPU time of the cloth step
    calm: 1, // smoothed 0..1: how settled the character is (drives leash tightness + drape restoring)
    untangles: 0, // how often the untangle fallback fired (should stay 0)
    cones,
    update(dt, ctx) {
      if (!this.enabled) return;
      dt = Math.min(dt, 1 / 30);
      if (dt <= 0) return;
      const t0 = performance.now();
      for (const s of skeletons) s.update(); // bone matrices for this frame's pose (the renderer would only refresh them at draw time)
      colliders.update();
      refresh();
      // calm: drops at once when an action starts, recovers over ~0.3 s afterwards
      const target = ctx?.calm ?? 1;
      this.calm = target < this.calm ? Math.max(target, this.calm - dt / 0.08) : Math.min(target, this.calm + dt / (cc.restore?.calmRise ?? 0.3));
      for (const c of cloths) {
        c.calm = this.calm;
        // per-action leash scale (e.g. the tabards ride close to their skinned drape through a roll), eased over ~0.1 s
        const ls = c.params.leash?.actions?.[ctx?.action] ?? 1;
        c.leashScale = (c.leashScale ?? 1) + (ls - (c.leashScale ?? 1)) * Math.min(1, dt / 0.1);
        // untangle fallback: a panel that stays collapsed / off-centre while the character is calm is blended back onto its drape
        const u = cc.restore?.untangle;
        if (!u || !c.lat0 || c.untangleT > 0) continue;
        const sp = c.spread();
        const bad = target >= 1 && (sp.ratio < u.minRatio * (c.restRatio ?? 1) || Math.abs(sp.offset - (c.restOffset ?? 0)) > u.maxOffset);
        c._badT = bad ? (c._badT || 0) + dt : 0;
        if (c._badT > u.after) {
          c.untangleT = u.duration;
          c.untangles++;
          this.untangles++;
          c._badT = 0;
        }
      }
      const sub = Math.max(1, cc.substeps | 0);
      for (const c of cloths) c.beginFrame(dt, ctx);
      for (let s = 0; s < sub; s++) {
        colliders.setAlpha((s + 1) / sub, 1 / sub);
        for (const c of cloths) c.substep(dt / sub, (s + 1) / sub);
      }
      for (const c of cloths) c.endFrame();
      this.ms += (performance.now() - t0 - this.ms) * 0.05;
    },
    /** Snap every panel onto its skinned drape in the current pose and let it settle for `frames` steps. */
    settle(frames = 0, dt = 1 / 60, animate = null) {
      for (const s of skeletons) s.update();
      colliders.snap();
      refresh();
      for (const c of cloths) c.reset();
      // animate(dt): advances the character's pose between steps, so the drape settles under the same breathing idle
      // it will hang from once the viewer runs (a frozen pose settles wider and then creeps for seconds on screen)
      for (let i = 0; i < frames; i++) {
        animate?.(dt);
        this.update(dt, null);
      }
      for (const c of cloths) {
        c.worst = { stretch: 1, penetration: 0, penetrationDepth: 0, resets: 0 };
        // the natural hang in the idle stance is the reference the untangle fallback compares against
        const sp = c.spread();
        c.restRatio = sp.ratio;
        c.restOffset = sp.offset;
        c._badT = 0;
        c.untangles = 0;
      }
      this.untangles = 0;
    },
    translate(dx, dy, dz) {
      colliders.translate(dx, dy, dz);
      for (const c of cloths) c.translate(dx, dy, dz);
    },
    setCollidersVisible(v) {
      colliders.helper.visible = v;
      if (v) colliders.update();
    },
    /** Per-frame worst-case bookkeeping (max stretch, collider penetration) on / off. */
    setTracking(on) {
      for (const c of cloths) {
        c.track = on;
        c.worst = { stretch: 1, penetration: 0, penetrationDepth: 0, resets: c.worst.resets };
      }
    },
    stats: () => cloths.map((c) => c.stats()),
    /** Lower-half lateral spread of every panel vs its drape: { name: { span, rest, ratio, offset } }. */
    spread: () => Object.fromEntries(cloths.map((c) => [c.name, c.spread()])),

    /**
     * How well the collider set hugs the armour in the current pose: per dominant bone, the share of
     * armour vertices that poke out of the collider union (cloth could clip there) and how deep the
     * armour sits inside it on average (cloth floats that far off the surface).
     */
    coverage({ step = 3, tol = 0.012 } = {}) {
      for (const s of skeletons) s.update();
      colliders.update();
      const by = {};
      const sd = {};
      forEachBodyVertex(step, (p, n, bone) => {
        colliders.signedDistance(p, sd);
        const r = (by[bone] ||= { n: 0, out: 0, maxOut: 0, inSum: 0, inN: 0, near: {} });
        r.n++;
        if (sd.d > tol) {
          r.out++;
          r.near[sd.name] = (r.near[sd.name] || 0) + 1;
        }
        if (sd.d > r.maxOut) r.maxOut = sd.d;
        if (sd.d < 0) {
          r.inSum -= sd.d;
          r.inN++;
        }
      });
      const out = {};
      for (const [b, r] of Object.entries(by)) out[b] = { n: r.n, outPct: +((100 * r.out) / r.n).toFixed(1), maxOut: +r.maxOut.toFixed(3), meanDepth: +(r.inSum / Math.max(r.inN, 1)).toFixed(3), near: r.near };
      return out;
    },

    /**
     * Ground-truth clipping check against the rendered armour (not the colliders): a cloth particle
     * counts as penetrating when it lies more than `depth` behind the surface at its nearest armour
     * vertex and behind at least `agree` of all armour vertices within `radius`. Slow (CPU-skins the whole body) - call from tests on a frozen frame.
     */
    meshPenetration({ step = 2, radius = 0.035, depth = 0.006, agree = 0.8, points = null } = {}) {
      const cell = radius;
      const grid = new Map();
      const vx = [];
      const key = (x, y, z) => (Math.floor(x / cell) * 73856093) ^ (Math.floor(y / cell) * 19349663) ^ (Math.floor(z / cell) * 83492791);
      const bones = [];
      // (inner faces of the plates - the lining - face the body: a particle hanging past a plate's rim would read as
      //  "behind" them, so they are not part of the surface the cloth is tested against)
      forEachBodyVertex(step, (p, n, bone) => {
        const id = vx.length / 6;
        vx.push(p.x, p.y, p.z, n.x, n.y, n.z);
        bones.push(bone);
        const k = key(p.x, p.y, p.z);
        const a = grid.get(k);
        if (a) a.push(id);
        else grid.set(k, [id]);
      }, /lining/i);
      const res = {};
      for (const c of cloths) {
        let count = 0;
        let maxDepth = 0;
        let near = 0;
        let nearPin = 0;
        const where = {};
        for (let i = 0; i < c.count; i++) {
          if (c.invMass[i] === 0) continue;
          const x = c.pos[i * 3];
          const y = c.pos[i * 3 + 1];
          const z = c.pos[i * 3 + 2];
          let best = radius * radius;
          let bi = -1;
          let nNear = 0;
          let nBehind = 0;
          for (let dx = -1; dx <= 1; dx++)
            for (let dy = -1; dy <= 1; dy++)
              for (let dz = -1; dz <= 1; dz++) {
                const a = grid.get(key(x + dx * cell, y + dy * cell, z + dz * cell));
                if (!a) continue;
                for (const id of a) {
                  const o = id * 6;
                  const ex = vx[o] - x;
                  const ey = vx[o + 1] - y;
                  const ez = vx[o + 2] - z;
                  const d2 = ex * ex + ey * ey + ez * ez;
                  if (d2 >= radius * radius) continue;
                  nNear++;
                  if (-(ex * vx[o + 3] + ey * vx[o + 4] + ez * vx[o + 5]) < -depth) nBehind++;
                  if (d2 < best) {
                    best = d2;
                    bi = id;
                  }
                }
              }
          if (bi < 0) continue;
          near++;
          const o = bi * 6;
          const dn = (x - vx[o]) * vx[o + 3] + (y - vx[o + 1]) * vx[o + 4] + (z - vx[o + 2]) * vx[o + 5];
          // under the surface at the nearest vertex AND for the bulk of the surface around it
          // (a particle hanging just past a plate's rim is behind the rim's normal but in front of its neighbours)
          if (dn < -depth && nNear >= 3 && nBehind >= agree * nNear) {
            count++;
            if (-dn > maxDepth) maxDepth = -dn;
            where[bones[bi]] = (where[bones[bi]] || 0) + 1;
            if (points) points.push(x, y, z);
            if (c.collideW[i] < 1) nearPin++;
          }
        }
        res[c.name] = { penetrating: count, maxDepth: +maxDepth.toFixed(3), nearPin, where, nearArmour: near, particles: c.count };
      }
      return res;
    },
  };
  return system;
}
