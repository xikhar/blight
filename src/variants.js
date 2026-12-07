// Live walk / run clip switcher: [ and ] cycle the walk clip, , and . cycle the run clip.
// Clips come from public/knight.variants.glb (animation only), listed in knight.variants.json; the first entry of each
// slot is the default (Walk_ref / Run_ref, keyed from the video references). The storage key carries a version so a
// choice stored before the defaults changed does not override them.
import { createGLTFLoader } from './loader.js';
import { DEBUG } from './build.js';
import { optReady, assetPath } from './opt.js';
import { MOVE } from './combat/tuning.js';

export async function setupLocomotionVariants({ renderer, controller, config }) {
  const api = { ready: false, list: { Walk: [], Run: [] }, index: { Walk: 0, Run: 0 }, current: { Walk: null, Run: null } };
  const label = document.createElement('div');
  label.style.cssText =
    'position:fixed;left:50%;top:18px;transform:translateX(-50%);padding:8px 16px;border-radius:8px;background:rgba(10,14,18,.8);color:#e8eef2;font:600 14px/1.4 system-ui,sans-serif;pointer-events:none;z-index:20;text-align:center;white-space:nowrap';
  label.className = 'dev-only';
  if (!DEBUG) label.style.visibility = 'hidden'; // shown with the developer panels (I), and for a moment after a change
  (document.getElementById('hud') || document.body).appendChild(label); // inside the HUD so the hide-HUD key hides it too
  let flashT = 0;
  const show = () => {
    const row = (slot, keys) => {
      const v = api.current[slot];
      return v ? `${slot} <span style="opacity:.6;font-weight:400">${keys}</span> ${api.index[slot] + 1}/${api.list[slot].length}: ${v.name} <span style="opacity:.6;font-weight:400">${v.source} · ${v.speed_mps.toFixed(2)} m/s</span>` : '';
    };
    label.innerHTML = `${row('Walk', '[ ]')}<br>${row('Run', ', .')}`;
  };
  const flash = () => {
    label.style.display = 'block';
    clearTimeout(flashT);
    flashT = setTimeout(() => (label.style.display = ''), 2500);
  };
  try {
    await optReady;
    const loader = createGLTFLoader(renderer);
    const [gltf, meta] = await Promise.all([loader.loadAsync(assetPath('knight.variants.glb')).catch(() => loader.loadAsync('knight.variants.glb')), fetch('knight.variants.json').then((r) => r.json())]);
    const byName = new Map(gltf.animations.map((c) => [c.name, c]));
    for (const v of meta.variants) {
      const clip = byName.get(v.name);
      if (clip && api.list[v.slot]) api.list[v.slot].push({ ...v, clip });
    }
  } catch (e) {
    console.warn('[variants] not loaded', e);
    label.remove();
    return api;
  }
  api.set = (slot, i, save = true) => {
    const list = api.list[slot];
    if (!list?.length) return;
    api.index[slot] = ((i % list.length) + list.length) % list.length;
    const v = list[api.index[slot]];
    controller.setGaitClip(slot, v.clip, v.speed_mps);
    const mv = config.move;
    // the walk keeps its clip's own pace; the run pace is the combat table's (the clip is rate-matched to it)
    if (slot === 'Walk') mv.walkSpeed = v.speed_mps * 1.03;
    mv.runSpeed = Math.max(MOVE.runSpeed, mv.walkSpeed + 0.6);
    mv.runBlendSpeed = mv.runSpeed;
    api.current[slot] = { name: v.name, source: v.source, speed_mps: v.speed_mps };
    if (save) {
      try {
        localStorage.setItem(`blight.variant.v4.${slot}`, v.name);
      } catch {}
    }
    show();
  };
  api.setByName = (slot, name) => {
    const i = api.list[slot].findIndex((v) => v.name === name);
    if (i >= 0) api.set(slot, i);
    return i >= 0;
  };
  api.step = (slot, d) => {
    api.set(slot, api.index[slot] + d);
    flash();
  };
  api.key = (code, e) => {
    const k = e?.key;
    if (code === 'BracketRight' || k === ']') api.step('Walk', 1);
    else if (code === 'BracketLeft' || k === '[') api.step('Walk', -1);
    else if (code === 'Period' || k === '.') api.step('Run', 1);
    else if (code === 'Comma' || k === ',') api.step('Run', -1);
    else return false;
    return true;
  };
  for (const slot of ['Walk', 'Run']) {
    let saved = null;
    try {
      saved = localStorage.getItem(`blight.variant.v4.${slot}`);
    } catch {}
    const i = api.list[slot].findIndex((v) => v.name === saved);
    api.set(slot, i >= 0 ? i : 0, false);
  }
  api.ready = true;
  return api;
}
