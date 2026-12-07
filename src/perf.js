// Run-time render savings that leave the picture alone:
//   - shadow pass: the knight is drawn from a ~20k-triangle proxy on the same skeleton (instead of the 240k hero
//     mesh), and pure receivers that only cost triangles there (the grass) are skipped
//   - knight LOD1 (~60k) once the camera is further than `lodDistance` (lock-on / fight framing, cutscene wides)
// Both come from opt/knight.lod1.glb / opt/knight.shadow.glb (scripts/optimize/build.mjs); without them nothing changes.
import * as THREE from 'three';
import { createGLTFLoader } from './loader.js';
import { optReady, absUrl } from './opt.js';

const NONE = [];
/** Objects in `hide` are invisible and objects in `show` visible for the shadow pass only. */
export function installShadowPassSwaps(renderer) {
  const sm = renderer.shadowMap;
  const orig = sm.render;
  // receivers: pure receivers that are only skipped when skipReceivers is on (medium / low tiers: it changes the
  // VSM penumbra on those props slightly, so the high tier keeps them)
  const swaps = { hide: [], show: [], receivers: [], skipReceivers: false, _h: [], _s: [], _r: [] };
  sm.render = function (lights, scene, camera) {
    if (!sm.enabled || (sm.autoUpdate === false && sm.needsUpdate === false) || lights.length === 0) return orig.call(this, lights, scene, camera);
    const { hide, show, _h, _s, _r } = swaps;
    const rx = swaps.skipReceivers ? swaps.receivers : NONE;
    for (let i = 0; i < hide.length; i++) { _h[i] = hide[i].visible; hide[i].visible = false; }
    for (let i = 0; i < rx.length; i++) { _r[i] = rx[i].visible; rx[i].visible = false; }
    for (let i = 0; i < show.length; i++) { _s[i] = show[i].visible; show[i].visible = true; }
    try {
      return orig.call(this, lights, scene, camera);
    } finally {
      for (let i = 0; i < hide.length; i++) hide[i].visible = _h[i];
      for (let i = 0; i < rx.length; i++) rx[i].visible = _r[i];
      for (let i = 0; i < show.length; i++) show[i].visible = _s[i];
    }
  };
  return swaps;
}

/**
 * Knight LODs. Returns { update(distance), lod, tris } or null when the optimised set has no LOD files.
 * The LOD meshes are bound to the hero's own skeleton (same joints, same order: they are cut from the same GLB).
 */
export async function setupKnightLods({ renderer, model, swaps, clothPrefixes = ['cape', 'tabard'], lodDistance = 6.2 }) {
  const info = (await optReady)?.lod?.knight;
  if (!info?.lod1 || !info?.shadow) return null;
  const loader = createGLTFLoader(renderer);
  let files;
  try {
    files = await Promise.all([loader.loadAsync(absUrl(info.lod1.url)), loader.loadAsync(absUrl(info.shadow.url))]);
  } catch (e) {
    console.warn(`[perf] knight LODs not loaded: ${e.message}`);
    return null;
  }
  const prefixes = clothPrefixes.map((p) => p.toLowerCase());
  const isCloth = (o) => prefixes.some((p) => (o.name || '').toLowerCase().startsWith(p) || (o.parent?.name || '').toLowerCase().startsWith(p));
  const hero = [];
  const matByName = new Map();
  let heroSkinned = null;
  model.traverse((o) => {
    if (!o.isMesh || isCloth(o) || !o.visible) return; // (the cloth's source meshes are hidden by the cloth setup: never touch them)
    hero.push(o);
    for (const m of [].concat(o.material)) if (m.name) matByName.set(m.name, m);
    if (o.isSkinnedMesh && !heroSkinned) heroSkinned = o;
  });
  if (!heroSkinned) return null;
  const sameJoints = (sk) => sk.bones.length === heroSkinned.skeleton.bones.length && sk.bones.every((b, i) => b.name === heroSkinned.skeleton.bones[i].name);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000 }); // only ever drawn with the shadow pass's own depth material
  const added = [];
  const fail = (why) => {
    console.warn(`[perf] knight LOD: ${why}`);
    return null;
  };
  const adopt = (gltf, shadowOnly) => {
    const out = [];
    const meshes = [];
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (o.isMesh) meshes.push(o);
    });
    for (const o of meshes) {
      const parent = o.parent && o.parent !== gltf.scene ? model.getObjectByName(o.parent.name) : model;
      if (!parent) return fail(`no node "${o.parent?.name}" in the hero`);
      if (o.isSkinnedMesh) {
        if (!sameJoints(o.skeleton)) return fail(`skeleton of ${o.name}: ${o.skeleton.bones.length} joints vs ${heroSkinned.skeleton.bones.length}`);
        o.bind(heroSkinned.skeleton, heroSkinned.bindMatrix);
      }
      if (shadowOnly) o.material = shadowMat;
      else {
        const m = matByName.get(o.material.name);
        if (!m) return fail(`no hero material "${o.material.name}"`);
        o.material = m;
      }
      parent.add(o); // keeps its local transform: the node hierarchy of the LOD file mirrors the hero's
      o.castShadow = shadowOnly;
      o.receiveShadow = !shadowOnly;
      o.frustumCulled = false;
      o.visible = false;
      o.userData.knightLod = shadowOnly ? 'shadow' : 'lod1';
      out.push(o);
      added.push(o);
    }
    return out;
  };
  const lod1 = adopt(files[0], false);
  const proxy = adopt(files[1], true);
  if (!lod1 || !proxy) {
    console.warn('[perf] knight LOD files do not match the hero rig; not used');
    for (const o of added) o.removeFromParent();
    return null;
  }
  // shadow pass: proxy instead of whichever LOD is on screen
  for (const o of hero) o.castShadow = true;
  swaps.hide.push(...hero, ...lod1);
  swaps.show.push(...proxy);
  const keepHero = (o) => /shield|sword/i.test(o.name || '') || /shield|sword/i.test(o.parent?.name || '');
  const api = {
    lod: 0,
    forceLod: null, // tests / cutscenes: 0 or 1
    hero,
    lod1,
    proxy,
    tris: { lod0: null, lod1: info.lod1.tris, shadow: info.shadow.tris },
    /** distance: camera to the knight. Hysteresis of 0.6 m around lodDistance. */
    update(distance) {
      const want = api.forceLod ?? (api.lod === 0 ? (distance > lodDistance + 0.3 ? 1 : 0) : distance < lodDistance - 0.3 ? 0 : 1);
      if (want === api.lod && api._init) return;
      api._init = true;
      api.lod = want;
      // the shield and the sword keep LOD0 at every distance: their LOD1 cuts shade wrongly (broken normals on the
      // shield face) and the swap sat at fight distance, where both are the largest things on the knight
      for (const o of hero) o.visible = want === 0 || keepHero(o);
      for (const o of lod1) o.visible = want === 1 && !keepHero(o);
    },
  };
  api.update(0);
  return api;
}
