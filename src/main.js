import * as THREE from 'three';
import { DEBUG, urlParams } from './build.js';
import config from './config.js';
import { loadCharacter } from './loader.js';
import { createWorld, SPAWN, HALL } from './world/index.js';
import ATMOS, { POST } from './world/settings.js';
import { createPost } from './post.js';
import { createBoneResolver } from './bones.js';
import { setupCharacterCloth } from './characterCloth.js';
import { Controller } from './controller.js';
import { CameraRig, bindInput } from './input.js';
import { createHud, setLoading, setLoadingProgress } from './hud.js';
import { optReady, progress } from './opt.js';
import { createQuality } from './quality.js';
import { installShadowPassSwaps, setupKnightLods } from './perf.js';
import { createInspector } from './inspect.js';
import { setupLocomotionVariants } from './variants.js';
import tuning, { MOVE, DUMMIES } from './combat/tuning.js';
import { events } from './combat/events.js';
import { createTargets, createDummy } from './combat/targets.js';
import { createCombat } from './combat/combat.js';
import { createCombatVfx } from './combat/vfx.js';
import { createCombatDebug } from './combat/debug.js';
import { createEncounter } from './encounter/encounter.js'; // [encounter hook]
import { createGameAudio } from './audio/gameAudio.js'; // [audio hook]

const params = urlParams();
if (params.has('asset')) config.asset.url = params.get('asset');
if (params.get('post') === '0') config.render.post.enabled = false;
if (params.get('cloth') === '0') config.cloth.enabled = false;
// test switches for the blank-frame regression (scripts/live.mjs): turn the NaN safety nets off one by one
if (params.get('sanitize') === '0') config.render.post.sanitize = false;
if (params.get('repair') === '0') config.asset.repairTangents = false;

// ---- world overrides of the sandbox config (the character code itself is untouched)
config.move.arenaRadius = 0; // the sandbox's round arena wall is replaced by world collision (world/collision.js)
// combat pacing (src/combat/tuning.js MOVE): run by default, stamina-gated sprint, snappier starts / stops / turns
Object.assign(config.move, { ...MOVE, lock: undefined, runBlendSpeed: MOVE.runSpeed, blockAccel: 9, blockDecel: 11 });
Object.assign(config.render.post, POST, params.get('post') === '0' ? { enabled: false } : {});
config.camera.yaw = SPAWN.cameraYaw;
config.camera.pitch = SPAWN.cameraPitch;
config.camera.maxDistance = 9;
config.camera.fov = 44; // wider than the sandbox's portrait lens: the gatehouse needs room
config.camera.distance = 4.6;
config.camera.height = 1.5; // look over his shoulder at the gatehouse rather than at his belt
// the knight's cape and tabard feel the same wind as the banners, grass and smoke
config.cloth.wind = { ...config.cloth.wind, direction: [...ATMOS.wind.dir], strength: 0.55 * ATMOS.wind.strength, gustStrength: 1.35 * ATMOS.wind.gust, gustFrequency: ATMOS.wind.gustFreq };

const canvas = document.getElementById('view');
// the post chain multisamples its own scene target, so the canvas itself only needs MSAA when post is off from the start
const renderer = new THREE.WebGLRenderer({ canvas, antialias: params.get('post') === '0', powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2, Math.sqrt(3.7e6 / Math.max(window.innerWidth * window.innerHeight, 1)))); // (src/quality.js takes over below)
renderer.setSize(window.innerWidth, window.innerHeight);
const shadowSwaps = installShadowPassSwaps(renderer);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = config.render.exposure;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.VSMShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(config.camera.fov, window.innerWidth / window.innerHeight, 0.1, 1600);
const cameraRig = new CameraRig(camera, config.camera);
const env = createWorld({ scene, renderer, camera });
cameraRig.occluders = env.occluders;
env.cameraRig = cameraRig;
const post = createPost({ renderer, scene, camera, config });
env.setPost(post);
const hud = createHud();
// quality tier (auto-picked behind the loading screen), pixel cap, dynamic resolution: src/quality.js
const quality = createQuality({ renderer, camera, post, world: env, config, onChange: (q) => { shadowSwaps.skipReceivers = !q.settings.shadowReceivers; env.lighting?.setTier(q.tier); } }); // [lighting hook] tier -> volumetrics
quality.apply(quality.tier);
// loading bar: downloads fill the first 85 %, compiling / warming the scene the rest
progress.listeners.add((p) => setLoadingProgress(0.85 * p.fraction));

const knight = {
  ready: false,
  error: null,
  config,
  THREE,
  renderer,
  scene,
  camera,
  cameraRig,
  post,
  env,
  world: env,
  quality,
  progress,
  get state() {
    return this.controller ? this.controller.state : 'Loading';
  },
  get transitions() {
    return this.controller ? this.controller.transitions : [];
  },
  get fps() {
    return hud.fps;
  },
};
if (DEBUG) window.__knight = knight;

window.addEventListener('resize', () => quality.resize());

async function init() {
  setLoading('Loading the knight and the gatehouse…');
  await optReady;
  const [{ gltf, animData, assetConfig, usingPlaceholder, url, reason, tangentRepairs }] = await Promise.all([loadCharacter(renderer, config), env.envReady]);

  // root = controller-driven transform; model keeps the asset's own offset
  const root = new THREE.Group();
  root.name = 'CharacterRoot';
  const model = gltf.scene;
  model.rotation.y = assetConfig.yawOffset || 0;
  model.scale.multiplyScalar(assetConfig.scale || 1);
  root.add(model);
  scene.add(root);
  root.position.set(...SPAWN.pos);
  const tweaked = new Set();
  model.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      const t = config.render.materialTweaks?.[m.name];
      if (!t || tweaked.has(m)) continue;
      tweaked.add(m);
      if (t.color) m.color.multiplyScalar(t.color);
      if (t.envMapIntensity !== undefined) m.envMapIntensity = t.envMapIntensity;
    }
    o.castShadow = true;
    o.receiveShadow = true;
    if (o.isSkinnedMesh) o.frustumCulled = false; // bounds are bind-pose only
  });
  root.updateMatrixWorld(true);
  env.lighting?.addRim(model); // [lighting hook] Fresnel rim on the knight's plate (world/lighting.js)

  Object.assign(config.cloth, assetConfig.cloth || {});
  config.cloth.baseSubsteps = config.cloth.substeps ?? 10; // the asset's own substep count is the High tier's
  quality.apply(quality.tier);
  const resolveBone = createBoneResolver(model, config.bones);
  const mixer = new THREE.AnimationMixer(model);

  // cloth binds against the rest pose, before any clip is applied
  const cloth = config.cloth.enabled ? setupCharacterCloth({ model, scene, resolveBone, config }) : null;
  if (cloth?.cloths) for (const c of cloth.cloths) if (c.mesh) env.lighting?.addRim(c.mesh); // [lighting hook] the cape and tabard take the knight's rim + hero fill too (they live outside `model`)

  // knight LOD1 + shadow proxy on the same skeleton (after the cloth has claimed its meshes); null without the optimised set
  const lods = usingPlaceholder || params.get('lod') === '0' ? null : await setupKnightLods({ renderer, model, swaps: shadowSwaps, clothPrefixes: config.cloth.meshPrefixes });
  // the grass only costs triangles in the shadow pass (it casts nothing, and the terrain under it is in the map anyway)
  if (env.ground?.grass) shadowSwaps.hide.push(env.ground.grass);
  // prop cells that never cast (litter, ravine rocks, everything beyond |x| 24 m): with VSM three also draws pure
  // receivers into the shadow map, about half of that pass's triangles; the terrain under them stays in the map
  // (skipped on the medium / low tiers only: src/quality.js `shadowReceivers`)
  for (const o of env.assets.children) if (o.isInstancedMesh && !o.castShadow) shadowSwaps.receivers.push(o);
  shadowSwaps.skipReceivers = !quality.settings.shadowReceivers;
  env.ground?.grass?.userData.setDensity?.(quality.settings.grass);

  const controller = new Controller({ root, model, mixer, clips: gltf.animations, config, assetConfig, resolveBone, cameraRig, animData });
  controller.yaw = SPAWN.yaw || 0;

  // ---- combat: targets (training dummies for now; the boss registers itself the same way), vitals, hits, lock-on
  const targets = createTargets();
  const placed = [];
  const freeSpot = ([x, z]) => {
    // the layout is being rebuilt around them: a stand goes to the spot nearest its nominal place that is free, has a
    // clear 2 m wide lane of 5.5 m in front (south) of it to fight in, and leaves the centre line the knight runs along open
    const clear = (cx, cz) => {
      if (Math.abs(cx) < 1.3 || placed.some((p) => Math.hypot(p[0] - cx, p[1] - cz) < 3)) return false;
      for (let dz = -5.5; dz <= 1; dz += 0.5) for (let dx = -1; dx <= 1; dx += 0.5) if (!env.collision.isFree(cx + dx, cz + dz)) return false;
      return true;
    };
    let best = null;
    for (let dz = 0; dz <= 14 && !best; dz += 0.5) for (const sz of [1, -1]) for (const dx of [0, 0.4, -0.4, 0.8, -0.8]) {
      if (!best && clear(x + dx, z + sz * dz)) best = [x + dx, z + sz * dz];
    }
    best = best || [x, z];
    placed.push(best);
    return best;
  };
  if (params.has('dummies')) for (const d of DUMMIES) targets.add(createDummy(scene, { ...d, pos: freeSpot(d.pos) })); // training dummies removed from the start area (user request); ?dummies brings them back for tests
  const combat = createCombat({
    controller,
    targets,
    cameraRig,
    model,
    pelvis: resolveBone('hips'),
    occluders: () => env.occluders,
    spawn: () => knight.checkpoint || SPAWN,
    onRespawn: (s) => toggles.respawnAt(s),
  });
  controller.combat = combat;
  controller.collide = (p) => {
    const a = env.collision.resolve(p); // world bounds + props
    const b = combat.resolveBodies(p, env.collision.radius); // target bodies
    return a || b;
  };
  // [vfx hook] the VFX pass (src/vfx/): trail, impacts, boss effects, screen effects, room mood, the review gallery
  const vfx = createCombatVfx({ scene, combat, camera, renderer, post, world: env, controller, cameraRig, quality, hall: HALL, toggles: () => toggles });
  const combatDebug = createCombatDebug({ scene, controller, combat, targets });

  const inspector = createInspector({ model, scene, cameraRig, controller, cloth, config });
  setupLocomotionVariants({ renderer, controller, config }).then((v) => (knight.locomotion = v));
  // small transient message (quality tier changes)
  let toastEl = null, toastT = 0;
  const toast = (text) => {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'position:fixed;left:50%;top:18px;transform:translateX(-50%);padding:6px 12px;background:rgba(8,16,20,0.72);border:1px solid rgba(140,200,210,0.2);border-radius:6px;letter-spacing:0.06em;pointer-events:none;transition:opacity 0.3s;z-index:10';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.opacity = '1';
    clearTimeout(toastT);
    toastT = setTimeout(() => (toastEl.style.opacity = '0'), 2200);
  };
  let skeletonHelper = null;
  const debug = { colliders: false, skeleton: false };
  const toggles = {
    colliders() {
      debug.colliders = !debug.colliders;
      cloth?.setCollidersVisible(debug.colliders);
    },
    skeleton() {
      debug.skeleton = !debug.skeleton;
      if (!skeletonHelper) {
        skeletonHelper = new THREE.SkeletonHelper(model);
        skeletonHelper.material.depthTest = false;
        skeletonHelper.material.fog = false;
        skeletonHelper.renderOrder = 1000;
        scene.add(skeletonHelper);
      }
      skeletonHelper.visible = debug.skeleton;
    },
    post() {
      post.enabled = !post.enabled;
    },
    /** Move the knight (and his cloth, rigidly) to a point on the ground. */
    teleport(x, z) {
      const dx = x - root.position.x;
      const dz = z - root.position.z;
      cloth?.translate(dx, 0, dz);
      prevPos.x += dx;
      prevPos.z += dz;
      controller.warpTo(x, z);
      controller.velocity.set(0, 0, 0);
    },
    reset() {
      toggles.teleport(SPAWN.pos[0], SPAWN.pos[2]);
    },
    /** Respawn at a checkpoint { pos, yaw, cameraYaw, cameraPitch }: on his feet, camera behind him. */
    respawnAt(s) {
      const dx = s.pos[0] - root.position.x;
      const dz = s.pos[2] - root.position.z;
      cloth?.translate(dx, -root.position.y, dz);
      prevPos.set(s.pos[0], 0, s.pos[2]);
      controller.respawn(s.pos[0], s.pos[2], s.yaw || 0);
      prevYaw = controller.yaw;
      if (s.cameraYaw !== undefined) cameraRig.yaw = s.cameraYaw;
      if (s.cameraPitch !== undefined) cameraRig.pitch = s.cameraPitch;
      deadAmt = 0;
      root.updateMatrixWorld(true);
      cameraRig.update(0, updateFocus(0), true);
    },
    combatDebug(on) {
      combatDebug.toggle(on);
    },
  };

  // [encounter hook] the boss, its AI, the cutscenes and the fight state machine (src/encounter/). Loaded behind the
  // loading screen so its shaders compile in the warm-up below; if it fails the world still runs without a boss.
  let encounter = null;
  try {
    setLoading('Waking what lies in the hall…');
    encounter = await createEncounter({ scene, camera, world: env, hall: HALL, controller, combat, targets, cameraRig, hud, post, knight, toggles, base: import.meta.env.BASE_URL || '/' });
  } catch (e) {
    console.warn('[encounter] disabled:', e);
  }
  knight.encounter = encounter;
  // [boss quality hook] medium / low tiers drop the boss's small grafts from the shadow pass (rig.setShadowDetail, src/boss/partLoader.js)
  { let gmTier = null; setInterval(() => { const r = encounter?.boss?.rig; if (r?.setShadowDetail && quality.tier !== gmTier) r.setShadowDetail((gmTier = quality.tier)); }, 500); }
  try {
    env.lighting?.bindEncounter(encounter); // [lighting hook] boss rim, furnace light tracking, fake shadows
  } catch (e) {
    console.warn('[lighting] encounter lighting disabled:', e);
  }
  try {
    vfx.bindEncounter(encounter); // [vfx hook] boss / encounter events -> effects
  } catch (e) {
    console.warn('[vfx] encounter effects disabled:', e);
  }
  // [audio hook] sound: engine, ambience, foley, boss, music and voice (src/audio/gameAudio.js). ?audio=0 turns it off.
  let gameAudio = null;
  if (params.get('audio') !== '0') {
    try {
      gameAudio = createGameAudio({ camera, world: env, hall: HALL, controller, combat, events, encounter, hud, base: import.meta.env.BASE_URL || '/' });
    } catch (e) {
      console.warn('[audio] disabled:', e);
    }
  }
  knight.audio = gameAudio;

  const padInput = bindInput({
    dom: canvas,
    controller,
    cameraRig,
    handlers: {
      lockToggle: () => combat.toggleLock(),
      lockCycle: (dir) => combat.cycleLock(dir),
      cameraBusy: () => !!encounter?.cutscene?.ownsCamera, // [camera hook] mouse look yields to the cutscene camera
      debugKey(code, e) {
        if (!DEBUG) { if (code === 'KeyI') hud.toggleDev(); return; } // release: only the controls help
        if (knight.locomotion?.key?.(code, e)) return;
        if (code === 'KeyM') {
          if (e?.shiftKey) inspector.reset();
          else inspector.next();
        } else if (code === 'KeyV') inspector.toggleWire();
        else if (code === 'KeyN') inspector.toggleWhite();
        else if (code === 'KeyC') toggles.colliders();
        else if (code === 'KeyB') {
          if (e?.shiftKey) toggles.skeleton();
          else combatDebug.toggle();
        } else if (code === 'KeyP') toggles.post();
        else if (code === 'KeyT') toggles.reset();
        else if (code === 'KeyY') toast(`Quality: ${quality.cycle()}${quality.mode === 'auto' ? ` (${quality.tier})` : ''}`);
        else if (code === 'KeyI') hud.toggleDev();
        else if (code === 'KeyO') vfx.gallery?.toggle(); // [vfx hook] VFX review gallery
        else if (code === 'Backquote') hud.toggle();
        else if (code === 'Digit0' || code === 'Escape') {
          if (controller.forced) {
            controller.releaseForced();
          }
        } else if (/^Digit[1-9]$/.test(code)) controller.forceClip(Number(code.slice(5)) - 1);
      },
    },
  });
  // [gamepad hook] rumble on the pad for hits given and taken
  events.on('playerHit', (e) => padInput.rumble(1, 0.7, e?.heavy || (e?.damage ?? 0) > 30 ? 320 : 200));
  events.on('hit', () => padInput.rumble(0.35, 0.6, 90));
  events.on('block', () => padInput.rumble(0.6, 0.3, 140));
  events.on('guardBreak', () => padInput.rumble(1, 1, 380));
  events.on('death', () => padInput.rumble(1, 1, 700));

  hud.setStatic({
    asset: `${usingPlaceholder ? `${url} (placeholder)` : url} | world ${Object.values(env.assetStatus).filter((s) => s.source === 'glb').length}/${Object.keys(env.assetStatus).length} GLB`,
    cloth: cloth ? `${cloth.source}: ${cloth.cloths.map((c) => `${c.name.replace('(procedural)', '')}[${c.count}]`).join(' ')}` : 'off',
    clipInfo: controller.clipInfo,
    rawClips: gltf.animations.map((c) => c.name),
  });

  Object.assign(knight, {
    ready: true,
    usingPlaceholder,
    tangentRepairs,
    assetUrl: url,
    fallbackReason: usingPlaceholder ? reason : null,
    root,
    model,
    mixer,
    controller,
    actions: controller.actions,
    clipInfo: controller.clipInfo,
    clipNames: gltf.animations.map((c) => c.name),
    rawClips: gltf.animations,
    cloth,
    bones: resolveBone.table(),
    debug,
    toggles,
    inspector,
    combat,
    targets,
    events,
    tuning,
    hud,
    vfx,
    combatDebug,
    lods,
    shadowSwaps,
  });
  Object.defineProperty(knight, 'blocked', { get: () => controller.blockedSteps, configurable: true });

  // ---- main loop
  const timer = new THREE.Timer();
  timer.connect(document);
  const prevPos = root.position.clone();
  let prevYaw = root.rotation.y;
  controller.warpTo(root.position.x, root.position.z);
  // camera focus: the root normally; the body (pelvis) once it lies dead, with the look-at height dropped to it
  const pelvis = resolveBone('hips');
  const focus = root.position.clone();
  const _pv = new THREE.Vector3();
  let deadAmt = 0;
  const updateFocus = (dt) => {
    deadAmt += ((controller.dead ? 1 : 0) - deadAmt) * (dt > 0 ? 1 - Math.exp(-2.5 * dt) : 0);
    focus.copy(root.position);
    if (pelvis && deadAmt > 1e-3) {
      _pv.setFromMatrixPosition(pelvis.matrixWorld);
      focus.x += (_pv.x - focus.x) * deadAmt;
      focus.z += (_pv.z - focus.z) * deadAmt;
    }
    cameraRig.height = config.camera.height + (config.camera.deadHeight - config.camera.height) * deadAmt;
    return focus;
  };
  // how settled the character is, for the cloth: 1 idle / walk / guard, lower while running, 0 during actions
  const calmOf = () => (controller.oneShot || controller.forced ? 0 : controller.speed > config.move.walkSpeed * 1.3 ? 0.5 : 1);

  // pose the rig in its idle stance, then drop the cloth onto it and let it settle before the first frame
  controller.update(0);
  root.updateMatrixWorld(true);
  // 12 s of simulated drape under the playing idle clip: the cape has found its resting folds before the first visible frame
  cloth?.settle(360, 1 / 30, (dt) => {
    controller.update(dt);
    root.updateMatrixWorld(true);
  });

  cameraRig.update(0, updateFocus(0), true);
  env.follow(root.position);
  // compile every program and upload the textures behind the loading screen (two warm-up frames: the view ahead
  // and the view behind), so the first visible frame does not hitch
  setLoading('Preparing the scene…');
  setLoadingProgress(0.88);
  try {
    // every program the scene can show: both knight LODs and the shadow proxy visible for the compile
    if (lods) for (const o of [...lods.lod1, ...lods.proxy]) o.visible = true;
    await renderer.compileAsync(scene, camera);
    if (lods) {
      for (const o of lods.proxy) o.visible = false;
      lods._init = false;
      lods.update(0);
    }
    setLoadingProgress(0.94);
    const yaw0 = cameraRig.yaw;
    for (const dy of [Math.PI, 0]) {
      cameraRig.yaw = yaw0 + dy;
      cameraRig.update(0, updateFocus(0), true);
      post.render(0);
    }
    cameraRig.yaw = yaw0;
    cameraRig.update(0, updateFocus(0), true);
    // quick GPU timing of the finished scene (also serves as more warm-up frames): picks the tier when it is 'auto'
    const ms = quality.benchmark();
    console.info(`[quality] ${quality.mode === 'auto' ? 'auto -> ' : ''}${quality.tier} (${ms.toFixed(1)} ms per frame at ${renderer.domElement.width}x${renderer.domElement.height})`);
    if (quality.tier !== 'high') post.render(0); // re-allocated targets: one more frame behind the screen
  } catch (e) {
    console.warn('[world] warm-up skipped:', e);
  }
  setLoadingProgress(1);
  timer.update();
  setLoading(null);
  if (params.get('vfx') === 'gallery') vfx.gallery?.start(0, false); // [vfx hook] ?vfx=gallery
  canvas.focus();

  const clothInfo = cloth ? () => cloth.cloths.map((c) => `${((c._stretch().max - 1) * 100).toFixed(1)}%`).join(' ') : null;
  const perf = (knight.perf = { frameMs: 0, clothMs: 0, animMs: 0, renderMs: 0, maxFrameMs: 0 });
  // cloth: fixed 60 Hz step. A 60 Hz display steps it every frame exactly as before; a faster display steps it on the
  // frames that complete 1/60 s and, in between, carries the cloth rigidly with the root (so the cape never lags the
  // shoulders) instead of running the 10 substeps two or more times per 1/60 s.
  const CLOTH_STEP = 1 / 60;
  let clothAcc = 0;
  let clothCarried = false;
  const clothMeshes = cloth ? cloth.cloths.map((c) => c.mesh).filter((m) => m && m.parent === scene) : [];
  for (const m of clothMeshes) m.matrixAutoUpdate = false;
  const clothCtx = { rootPos: root.position, rootPrevPos: prevPos, rootYawDelta: 0, calm: 1, action: undefined, damp: 1, bend: 1 };
  const _carry = new THREE.Matrix4();
  const carryCloth = (on) => {
    if (!on && !clothCarried) return;
    if (on) {
      // p' = R(yaw now - yaw at the last step) * (p - root at the last step) + root now
      const a = root.rotation.y - prevYaw;
      const c = Math.cos(a), s = Math.sin(a);
      const px = prevPos.x, py = prevPos.y, pz = prevPos.z;
      _carry.set(c, 0, s, root.position.x - (c * px + s * pz), 0, 1, 0, root.position.y - py, -s, 0, c, root.position.z - (-s * px + c * pz), 0, 0, 0, 1);
    } else _carry.identity();
    for (let i = 0; i < clothMeshes.length; i++) {
      clothMeshes[i].matrix.copy(_carry);
      clothMeshes[i].matrixWorldNeedsUpdate = true;
    }
    clothCarried = on;
  };
  renderer.setAnimationLoop(() => {
    const t0 = performance.now();
    timer.update();
    const rawDt = timer.getDelta();
    let real = Math.min(rawDt, 0.05);
    // a 60 Hz display delivers 16.7 ms +- jitter: snapped to the combat step, so every frame runs exactly one step
    // (other refresh rates run 0 - 2 steps per frame and show the interpolated root transform)
    if (Math.abs(real - 1 / 60) < 0.0035) real = 1 / 60;
    if (knight.stepOnce !== undefined) {
      // tests: with timeScale 0 the sim is frozen; stepOnce = seconds advances it by exactly that much for one frame
      real = knight.stepOnce / (knight.timeScale || 1);
      knight.stepOnce = undefined;
      if (!knight.timeScale) knight.timeScaleOnce = 1;
    }
    const ts = knight.timeScaleOnce ?? knight.timeScale ?? 1;
    knight.timeScaleOnce = undefined;
    combat.frame(real * ts); // death / respawn timeline (real time)
    let dt = real * ts * combat.worldScale * (encounter?.timeScale ?? 1) * vfx.timeScale; // timeScale 0 freezes the sim (tests shoot one moment from several cameras); [encounter hook] kill-blow slow motion
    if (knight.skipFrameTime) {
      // a test spent wall-clock time measuring inside the last frame: do not feed that to the simulation as a hitch
      dt = Math.min(dt, (1 / 60) * ts);
      knight.skipFrameTime = false;
    }
    controller.update(dt); // fixed 60 Hz steps: input buffer -> actions -> velocity -> collision -> mixer -> hit detection
    root.updateMatrixWorld(true);
    encounter?.update(dt, real * ts); // [encounter hook] boss, AI, hits, cutscene clock, state machine
    const t1 = performance.now();
    if (cloth) {
      clothAcc += dt;
      if (clothAcc >= CLOTH_STEP - 1e-4) {
        carryCloth(false);
        const act = controller.oneShot?.state;
        clothCtx.rootYawDelta = root.rotation.y - prevYaw;
        clothCtx.calm = calmOf();
        clothCtx.action = act;
        clothCtx.damp = config.cloth.actionDamping?.[act] ?? 1;
        clothCtx.bend = config.cloth.actionBend?.[act] ?? 1;
        cloth.update(clothAcc, clothCtx); // (clamped to 1/30 s inside)
        clothAcc = 0;
        prevPos.copy(root.position);
        prevYaw = root.rotation.y;
      } else if (dt > 0) carryCloth(true);
    } else {
      prevPos.copy(root.position);
      prevYaw = root.rotation.y;
    }
    const t2 = performance.now();
    {
      const follow = updateFocus(dt);
      const lk = combat.lock;
      cameraRig.lockPoint = lk ? combat.lockPoint : null;
      cameraRig.lockPos = lk ? lk.position : null;
      cameraRig.lockScale = lk ? (lk.camera?.scale ?? 1) : 1;
      cameraRig.sprint = controller.sprinting;
      cameraRig.update(dt || 1 / 60, inspector.focus() || follow, dt === 0);
      encounter?.applyCamera(real * ts); // [encounter hook] scripted cutscene camera / hand-back blend
      vfx.applyCamera(); // [vfx hook] the gallery's fixed review camera
      inspector.update();
      lods?.update(inspector.focus() ? 0 : camera.position.distanceTo(root.position));
    }
    env.follow(root.position, dt, pelvis ? _pv.setFromMatrixPosition(pelvis.matrixWorld) : null);
    vfx.update(dt, real * ts); // [vfx hook] (particles keep moving through hit-stop: the second argument is un-stopped time)
    combatDebug.update();
    gameAudio?.update(dt, real * ts); // [audio hook] listener, ambience, boss loops (after the camera has moved)
    post.render(dt);
    const t3 = performance.now();
    knight.afterRender?.(dt); // tests: reads the presented framebuffer of every frame (blank-frame guard)
    perf.animMs += (t1 - t0 - perf.animMs) * 0.05;
    perf.clothMs += (t2 - t1 - perf.clothMs) * 0.05;
    perf.renderMs += (t3 - t2 - perf.renderMs) * 0.05;
    perf.frameMs += (t3 - t0 - perf.frameMs) * 0.05;
    if (t3 - t0 > perf.maxFrameMs) perf.maxFrameMs = t3 - t0;
    hud.update(dt, controller.debug(), `${debug.colliders ? 'colliders ' : ''}${debug.skeleton ? 'skeleton ' : ''}${post.enabled ? 'post' : 'no-post'}`, perf, clothInfo);
    hud.updateGame(real * ts, { combat, controller, camera, targets });
    quality.frame(rawDt, knight.timeScale === 0 || knight.stepOnce !== undefined || knight.afterRender !== undefined);
    knight.frame = (knight.frame || 0) + 1;
    knight.onFrame?.(dt);
  });
}

init().catch((e) => {
  console.error(e);
  knight.error = String(e?.message || e);
  setLoading(`Failed to load: ${knight.error}`, true);
});
