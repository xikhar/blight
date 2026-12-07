// VFX pass (docs/soulslike_design.md 5): pooled, instanced, tier-scaled effects driven by the combat bus, the
// encounter bus and the boss's move events.
//   textures.js  procedural atlases        sprites.js  billboard particles (2 systems = 2 draw calls)
//   decals.js    ground decals (1 draw)    ribbon.js   blade trail + the boss's arm smears
//   meshes.js    debris, arrows, the furnace jet, pooled point lights
//   screen.js    Finish-pass screen effects (shock refraction, heat haze, radial blur, CA, DoF, damage vignette)
//   mood.js      phase-2 / victory room mood      effects.js  the effect library      bind.js  game bindings
//   gallery.js   review mode: ?vfx=gallery or the O key plays every effect in turn at the hall centre
// Draw calls at rest: 9 (2 sprite systems, decals, 3 ribbons, debris, arrows, chunk, jet are all instanced / single
// meshes with zero instances when idle). Lights: 3 unshadowed point lights that stay in the scene at intensity 0.
import * as THREE from 'three';
import { DEBUG } from '../build.js';
import { softDepth } from '../world/particles.js';
import { makeNoise, makePuffAtlas, makeSparkAtlas, makeCrack } from './textures.js';
import { Sprites } from './sprites.js';
import { Decals } from './decals.js';
import { Ribbon } from './ribbon.js';
import { Debris, Arrows, FireJet, LightPool } from './meshes.js';
import { createScreen } from './screen.js';
import { createMood } from './mood.js';
import { createEffects } from './effects.js';
import { bindCombat, bindEncounter } from './bind.js';
import { createGallery } from './gallery.js';
import { createBlood } from './blood.js'; // [blood] sword cuts on the boss

const TIER = { high: { scale: 1, distortion: true, dof: true }, medium: { scale: 0.5, distortion: true, dof: true }, low: { scale: 0.28, distortion: false, dof: false } };

export function createVfx({ scene, combat, camera, renderer, post, world, controller, cameraRig, quality, hall, toggles }) {
  const noise = makeNoise(128), crack = makeCrack(256);
  const puffs = new Sprites({ cap: 1100, map: makePuffAtlas(128), softDepth, fade: 0.45, order: 6, name: 'VfxPuffs' });
  const sparks = new Sprites({ cap: 1400, map: makeSparkAtlas(64), softDepth, fade: 0.1, order: 8, name: 'VfxSparks' });
  const decals = new Decals({ cap: 48, noise, crack });
  const debris = new Debris({ cap: 72 });
  const arrows = new Arrows({ cap: 48 });
  const jet = new FireJet({ noise, softDepth });
  const lights = new LightPool(scene, 3);
  const trail = new Ribbon({ noise, max: 30, sub: 4, life: 0.17, minStep: 0.02, name: 'BladeTrail', order: 5 });
  const armTrails = { l: new Ribbon({ noise, max: 24, sub: 3, life: 0.34, minStep: 0.08, name: 'VfxArmTrailL', smear: true, order: 4 }), r: new Ribbon({ noise, max: 24, sub: 3, life: 0.34, minStep: 0.08, name: 'VfxArmTrailR', smear: true, order: 4 }) };
  for (const s of ['l', 'r']) { const u = armTrails[s].uniforms; u.uTint.value.setRGB(0.2, 0.185, 0.17); u.uHeatCol.value.setRGB(4.2, 1.3, 0.25); u.uHeat.value = 1; u.uGain.value = 0.8; }
  const group = new THREE.Group();
  group.name = 'Vfx';
  group.add(decals.mesh, puffs.mesh, sparks.mesh, debris.mesh, arrows.mesh, jet.mesh, trail.mesh, armTrails.l.mesh, armTrails.r.mesh);
  scene.add(group);

  const screen = post?.fx ? createScreen({ post, camera }) : null;
  const noScreen = { ca() {}, radialBlur() {}, shock() {}, heat() {}, flash() {}, damage() {}, lowHealth() {}, cutscene() {}, reset() {}, update() {} };
  const mood = createMood({ scene, world, post, renderer });
  const fx = createEffects({ puffs, sparks, decals, debris, arrows, jet, lights, screen: screen || noScreen, camera });
  fx.decals = decals;
  // [blood] droplets + floor spots (2 instanced draws, empty at rest) and the mist through the puff system
  const blood = createBlood({ puffs });
  group.add(...blood.meshes);
  fx.blood = (p, dir, power, opts) => blood.splash(p, dir, power, opts);
  group.add(fx.chunkMesh);
  fx.shake = (trauma, pos) => {
    const p = controller.root.position, d = pos ? Math.hypot(pos.x - p.x, pos.z - p.z) : 0, k = THREE.MathUtils.clamp(1 - (d - 4) / 16, 0, 1);
    if (trauma * k > 0.02) cameraRig.shake?.(1.5 * trauma * k, 0.18 + 0.4 * trauma);
  };
  const state = { heat: 0, bossTarget: null, phase2: false, scene, lighting: world?.lighting || null };
  const bc = bindCombat({ fx, screen: screen || noScreen, trail, combat, controller, hall, state });
  let be = null, tierName = null;
  const stats = { cpuMs: 0, maxMs: 0, tier: '' };

  const api = {
    fx, screen, mood, lights, blood, puffs, sparks, decals, debris, arrows, jet, group, stats, state,
    trail: trail.mesh, // (the placeholder's fields, kept for the tests that look at them)
    sparksMesh: sparks.mesh,
    ribbon: trail,
    gallery: null,
    /** slow-motion factor of the stance-break beat; main.js multiplies the simulation step by it */
    timeScale: 1,
    bindEncounter(encounter) {
      if (!encounter || be) return;
      be = bindEncounter({ fx, screen: screen || noScreen, mood, encounter, world, hall, controller, armTrails, state });
      api.encounter = encounter;
    },
    setTier(name) {
      const t = TIER[name] || TIER.high;
      tierName = name; stats.tier = name;
      fx.scale = t.scale; fx.distortion = t.distortion; blood.scale = t.scale;
      if (screen) { screen.distortion = t.distortion; screen.dof = t.dof; }
    },
    /** dt: simulation step of this frame (hit-stop and slow motion included); realDt: wall clock x test time scale. */
    update(dt, realDt = dt) {
      const t0 = performance.now();
      if (quality && quality.tier !== tierName) api.setTier(quality.tier);
      // particles keep moving through hit-stop and slow motion (at half speed at least), so sparks burst during the freeze
      const pdt = realDt > 0 && dt < realDt * 0.5 ? realDt * 0.5 : dt;
      fx.focus.copy(controller.root.position);
      bc.update(dt);
      be?.update(dt);
      api.gallery?.update(realDt);
      fx.update(pdt);
      puffs.update(pdt, scene); sparks.update(pdt, scene); decals.update(pdt, scene); debris.update(pdt); lights.update(pdt); blood.update(pdt, scene);
      mood.update(realDt);
      // lighting pass: standing heat haze over the furnace (slot 2) and the fire nearest the camera (slot 3)
      const L = world?.lighting;
      if (screen && L && fx.distortion) {
        if (L.furnace.on) screen.heat(2, L.furnace.pos, 2.6, 0.0011 + 0.000035 * Math.min(L.furnace.power, 90));
        const nf = L.nearestFire(camera.position, 18);
        if (nf) screen.heat(3, nf, 1.5, 0.0017);
      }
      screen?.update(pdt, realDt);
      const sm = fx.slowmo;
      sm.t += realDt;
      api.timeScale = sm.t < sm.dur ? sm.scale : sm.t < sm.dur + 0.18 ? sm.scale + (1 - sm.scale) * ((sm.t - sm.dur) / 0.18) : 1;
      const ms = performance.now() - t0;
      stats.cpuMs += (ms - stats.cpuMs) * 0.05;
      if (ms > stats.maxMs) stats.maxMs = ms;
    },
    /** after the game / cutscene camera is solved: the gallery's fixed review camera */
    applyCamera() { api.gallery?.applyCamera(); },
  };
  api.setTier(quality?.tier || 'high');
  // one instance of everything, far under the floor, so the warm-up frames behind the loading screen really draw
  // (and upload) each pool once; they expire by themselves
  {
    const P0 = { frame: 0, mode: 0 };
    puffs.spawn(P0, 0, -60, 0, 0, 0, 0, 0.5, 0.1, 0, 0, 0, 0);
    sparks.spawn(P0, 0, -60, 0, 0, 0, 0, 0.5, 0.1, 0, 0, 0, 0);
    const d = decals.add(8, 0, 0, 0.1, 0.5, 0, 0, 0, 0); d.y = -60;
    debris.spawn(0, -60, 0, 0, 0, 0, 0.05, 0.5);
    arrows.spawn(new THREE.Vector3(0, -60, 0), new THREE.Vector3(0, -61, 0), 0.2, 0.3);
    blood.warm();
    api.update(0, 0);
  }
  api.gallery = createGallery({ vfx: api, fx, screen: screen || noScreen, mood, trail, camera, controller, world, hall, toggles: () => toggles?.() });
  if (DEBUG) window.__vfx = api;
  return api;
}
