// Combat VFX entry point. The first-pass placeholders (a flat ribbon and a Points cloud) are gone: this delegates to
// the VFX pass in src/vfx/ (blade trail ribbon, impact sparks, flashes, pooled lights, dust, and everything the boss
// fight draws), which listens to the same combat bus (events.js) plus the encounter bus.
//   const vfx = createCombatVfx({ scene, combat, camera, renderer, post, world, controller, cameraRig, quality, hall });
//   vfx.bindEncounter(encounter);  vfx.update(dt, realDt);  vfx.applyCamera();  vfx.timeScale
import { createVfx } from '../vfx/index.js';

export function createCombatVfx(ctx) {
  return createVfx(ctx);
}
