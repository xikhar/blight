// Siege gatehouse world: replaces the sandbox viewer's environment.js behind the same small interface
// ({ envReady, follow(p, dt, body), occluders }) and adds collision, atmosphere and the fake distance.
//   layout.js    what stands where            settings.js  fog / light / wind / particles / matte numbers
//   assets.js    GLB-or-placeholder instancing  ground.js   terrain, causeway, grass
//   particles.js smoke, embers, dust, fires   far.js       sky dome, matte cards, silhouettes, env map
import * as THREE from 'three';
import ATMOS from './settings.js';
import wind from './wind.js';
import { installWorldFog } from './fog.js';
import { createCollision } from './collision.js';
import { createGround } from './ground.js';
import { loadWorldAssets } from './assets.js';
import { createSky, createMatteLayers, createFarCastle, createEnvironmentMap } from './far.js';
import { createParticles, createFireLights, softDepth } from './particles.js';
import { seeThrough, worldLook, setPlacementVisible, MAX_SOOT_FIRES, updateAssetLods, lodStats } from './assets.js';
import { createBanners } from './banners.js';
import { createHall } from './hall.js';
import { installGrade } from './grade.js';
import { createLighting } from './lighting.js';
import { loadTexture } from '../opt.js';
import { MANIFEST, PLACEMENTS, SPAWN, HALL, CHECKPOINT, CHECKPOINT_FIRE, FIRES, WALKABLE } from './layout.js';

// What the gameplay code needs from the world (see README "Hall interface"):
//   HALL         arena description: floor / bounds rectangles, centre, piers (with `breakable`), triggerZ, seal,
//                checkpoint { pos, spawn }, bossRest, dais, wallTop, trussHeight
//   world.setSealed(on, { instant })     ash seal across the gate passage: visual + collision
//   world.breakPier(index)               pier -> rubble pile (visual + collision + camera occluder); returns its position
//   world.setCheckpointLit(on)           the checkpoint brazier's flame and light
//   world.setExteriorVisible(on)         drop the camp / causeway asset cells and grass while sealed (render budget)
//   world.zone                           0 outside .. 1 in the hall (drives fog, light and grade crossfade)
export { SPAWN, HALL, CHECKPOINT, WALKABLE };

export function createWorld({ scene, renderer, camera }) {
  const lc = ATMOS.light;
  installWorldFog(ATMOS.fog, lc.keyDir); // before any material compiles
  const fogColor = new THREE.Color(ATMOS.fog.color);
  scene.fog = new THREE.FogExp2(fogColor, ATMOS.fog.density);
  scene.background = fogColor.clone();
  renderer.toneMappingExposure = lc.exposure;

  // ---- overcast key (soft shadows that follow the knight) + sky fill
  const key = new THREE.DirectionalLight(lc.keyColor, lc.keyIntensity);
  key.castShadow = true;
  key.shadow.mapSize.set(lc.shadowMapSize, lc.shadowMapSize);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 260;
  const ext = lc.shadowExtent;
  Object.assign(key.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.06;
  key.shadow.radius = lc.shadowRadius;
  key.shadow.blurSamples = 12;
  scene.add(key, key.target);
  const hemi = new THREE.HemisphereLight(lc.hemiSky, lc.hemiGround, lc.hemiIntensity);
  scene.add(hemi);
  const envOut = createEnvironmentMap(renderer, scene);

  const collision = createCollision();
  const assets = new THREE.Group();
  assets.name = 'WorldAssets';
  scene.add(assets);
  const fires = createFireLights(scene, lc.maxFireLights ?? 7);
  const particles = createParticles(scene);
  // the light director: zone key / fill / rim, probes, eye adaptation, shadow fit, volumetrics, fake shadows (lighting.js)
  const lighting = createLighting({ scene, renderer, camera, key, hemi, envOut, fires, softDepth, wind });
  // soot above every fire (asset material patch): xyz + radius
  const sootSlots = new Map();
  FIRES.slice(0, MAX_SOOT_FIRES).forEach((f, i) => {
    worldLook.uWFires.value[i].set(f.pos[0], f.pos[1], f.pos[2], (f.brazier ? 1.5 : 2.3) * f.size);
    sootSlots.set(f, i);
  });
  const smooth01 = (a, b, x) => {
    const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
    return t * t * (3 - 2 * t);
  };
  let hall = null;
  const TALL = new Set(['hall_wall_bay', 'curtain_wall', 'tower', 'gate_arch', 'hall_pier']); // what shows above the gatehouse from outside
  let grade = null;
  let timeAcc = 0;

  // ---- contact shadow under the knight (same as the sandbox)
  const blobTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(0,0,0,0.62)');
    gr.addColorStop(0.45, 'rgba(0,0,0,0.3)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  })();
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, color: 0x05080a, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.012;
  blob.scale.set(1.25, 1.25, 1);
  blob.renderOrder = 1;
  blob.name = 'ContactShadow';
  blob.userData.noAO = true;
  scene.add(blob);

  const world = {
    key,
    hemi,
    lighting,
    collision,
    occluders: collision.occluders,
    assets,
    assetStatus: {},
    wind,
    fires,
    particles,
    manifest: MANIFEST,
    placements: PLACEMENTS,
    spawn: SPAWN,
    sky: null,
    softFrames: 0,
    envReady: null,
    post: null,
    seeThrough,
    /** The post chain: its AO pass's depth pre-pass feeds the soft particles (one frame old, which smoke forgives). */
    setPost(post) {
      world.post = post;
      grade = installGrade(post);
      world.grade = grade;
    },
    lodStats,
    hallInfo: HALL,
    checkpoint: CHECKPOINT,
    hall: null,
    zone: 0,
    sealed: false,
    brokenPiers: new Set(),
    /** The ash seal across the gate passage (visual + a wall for the knight). `instant` skips the forming animation. */
    setSealed(on, { instant = false } = {}) {
      world.sealed = !!on;
      collision.setSeal(on);
      hall?.seal.userData.set(on, instant);
    },
    /** Break a pier (index into HALL.piers): the pier goes, a rubble pile takes its place, colliders follow. Returns its position or null. */
    breakPier(index) {
      const pier = HALL.piers[index];
      if (!pier || world.brokenPiers.has(index)) return null;
      world.brokenPiers.add(index);
      for (const p of PLACEMENTS) {
        if (p.pier === index) setPlacementVisible(p, false);
        if (p.pierRubble === index) setPlacementVisible(p, true);
      }
      collision.removeTagged(`pier:${index}`);
      collision.addCircle(pier.x, pier.z, 1.3, 1.2, `pierRubble:${index}`);
      return new THREE.Vector3(pier.x, 0, pier.z);
    },
    /** Put every broken pier back (retry after death). */
    resetPiers() {
      for (const index of world.brokenPiers) {
        for (const p of PLACEMENTS) {
          if (p.pier === index) setPlacementVisible(p, true);
          if (p.pierRubble === index) setPlacementVisible(p, false);
        }
        collision.removeTagged(`pierRubble:${index}`);
        collision.addCircle(HALL.piers[index].x, HALL.piers[index].z, HALL.piers[index].radius, HALL.piers[index].height, `pier:${index}`);
      }
      world.brokenPiers.clear();
    },
    /** Light / put out the checkpoint brazier (flame, light, soot). */
    setCheckpointLit(on) {
      world.checkpointLit = !!on;
      if (hall) hall.checkpointFlame.visible = !!on && world._hallDetail !== false;
      fires.setOn(CHECKPOINT_FIRE, on);
      const slot = sootSlots.get(CHECKPOINT_FIRE);
      if (slot !== undefined) worldLook.uWFires.value[slot].w = on ? 1.2 : 0;
    },
    checkpointLit: true,
    /** Hide / show the camp and causeway (asset cells in z bands 0-1, grass) while the fight is sealed in the hall. */
    setExteriorVisible(on) {
      world.exteriorWanted = !!on;
    },
    exteriorWanted: true,
    /** Per frame: wind, fires, shadow frustum + sky follow the knight / camera. */
    follow(p, dt = 0, body = null) {
      wind.update(dt || 0);
      timeAcc += dt || 0;
      fires.update(wind.time, p, dt || 0);
      hall?.update(dt || 0, wind.time);
      // zone blend: the exterior look gives way to the hall's as he comes through the gate (z 43 -> 50)
      const zone = smooth01(43, 50, p.z) * (Math.abs(p.x) < 24 ? 1 : 0);
      if (Math.abs(zone - world.zone) > 1e-3 || timeAcc === 0) {
        world.zone = zone;
        grade?.setZone(zone);
      }
      // ---- visibility by place (no occlusion culling in three: whole asset cells are switched instead)
      //   the hall's small furniture is not drawn from the camp / causeway (only what shows over the gatehouse is);
      //   the camp and causeway are not drawn while he is sealed in the hall (nothing of them shows over the walls)
      const hallDetail = p.z > 30;
      const exterior = world.exteriorWanted && !(world.sealed && p.z > 47.5 && (hall ? hall.seal.userData.amount > 0.98 : true));
      if (hallDetail !== world._hallDetail || exterior !== world._exterior) {
        world._hallDetail = hallDetail;
        world._exterior = exterior;
        for (const o of assets.children) {
          if (o.userData.zBand === 3) o.visible = hallDetail || TALL.has(o.userData.assetId);
          else if (o.userData.zBand <= 1) o.visible = exterior;
        }
        // (the ash seal is not hall furniture: it fills the gate opening and reads from the far end of the causeway, so it
        // is never switched by distance - it used to pop in 16 m from the gate)
        if (hall) for (const o of hall.group.children) if (o !== hall.roof && o !== hall.seal) o.visible = hallDetail && (o !== hall.checkpointFlame || world.checkpointLit);
        if (world.ground) world.ground.grass.visible = exterior;
        if (world.banners) for (const o of world.banners.children) o.visible = o.userData.hallBanner ? hallDetail : exterior;
      }
      const b = body || p;
      blob.position.x = b.x;
      blob.position.z = b.z;
      blob.material.opacity = 0.85 * (1 - 0.7 * Math.min(Math.max(p.y / 0.8, 0), 1));
      if (camera) updateAssetLods(camera.position); // distance LODs of the prop cells (assets.js)
      if (world.sky && camera) world.sky.position.copy(camera.position);
      if (world.cameraRig) {
        seeThrough.uSeeAmt.value = world.cameraRig._see > 0.02 ? world.cameraRig._see : 0;
        seeThrough.uSeeTarget.value.copy(world.cameraRig.target);
      }
      const post = world.post;
      const depth = post && post.enabled && post.gtao && post.gtao.enabled !== false ? post.gtao.depthTexture : null;
      softDepth.tDepth.value = depth;
      softDepth.uSoft.value = depth && world.softFrames++ > 2 ? 1 : 0;
      if (!depth) world.softFrames = 0;
      if (camera) softDepth.uNearFar.value.set(camera.near, camera.far);
      renderer.getDrawingBufferSize(softDepth.uRes.value);
      // lights, fog, probes, exposure, shadow fit, fake shadows, volumetrics (after the soft-depth state above is known)
      lighting.shadows.broken = world.brokenPiers;
      lighting.update(dt || 0, world.zone, p, b, post);
      if (hall) hall.shafts.visible = world._hallDetail !== false && !lighting.volumetrics.active; // card shafts only where the volume is off (low tier, no post)
    },
  };

  world.envReady = (async () => {
    const ground = await createGround({
      scene,
      renderer,
      // no grass inside props / walls
      isBlocked: (x, z) => collision.shapes.some((s) => (s.type === 'circle' ? Math.hypot(x - s.x, z - s.z) < s.r : Math.abs((x - s.x) * s.cos - (z - s.z) * s.sin) < s.hx && Math.abs((x - s.x) * s.sin + (z - s.z) * s.cos) < s.hz)),
    });
    world.ground = ground;
    // the look pass's shared textures: grey tiling stone for the detail read, the generated moss
    worldLook.tWDetail.value = ground.stoneMap;
    const moss = await loadTexture('tex/moss.png');
    moss.colorSpace = THREE.SRGBColorSpace;
    moss.wrapS = moss.wrapT = THREE.RepeatWrapping;
    moss.anisotropy = 4;
    worldLook.tWMoss.value = moss;
    hall = createHall({ scene, stone: ground.textures.stone });
    world.hall = hall;
    hall.seal.userData.set(world.sealed, true);
    hall.checkpointFlame.visible = world.checkpointLit;
    const [status, sky, , banners] = await Promise.all([
      loadWorldAssets({ renderer, group: assets, stoneMap: ground.stoneMap }),
      createSky(scene),
      createMatteLayers(scene),
      createBanners(scene),
    ]);
    world.banners = banners;
    world._hallDetail = world._exterior = undefined; // re-apply the visibility rules to what just loaded
    world.farCastle = createFarCastle(scene, status.sources, status.farSources);
    world.assetStatus = status;
    world.sky = sky;
    const ph = Object.entries(status).filter(([, s]) => s.source === 'placeholder').map(([id]) => id);
    console.info(`[world] assets: ${Object.keys(status).length - ph.length} GLB, ${ph.length} placeholder${ph.length ? ` (${ph.join(', ')})` : ''}`);
    return true;
  })();

  return world;
}
