// Light director (lighting pass): the one place that writes the scene's lights every frame.
//   key / fill / rim per zone   exterior: a low warm sun break through the overcast (long shadows, back-left rim),
//                               cool sky fill, warm ground bounce.  hall: the same sun as cold shafts through the open
//                               roof (the walls shade half the floor), dim cool fill, braziers + the furnace as warm practicals.
//   shadow fit                  follows the knight outside (texel-snapped); a fixed, tighter frustum over the whole hall inside
//   reflection probes           exterior sky probe / a hall probe (cold opening above, dark walls, warm brazier + furnace cards)
//   eye adaptation              exposure lags its zone target (slow to open up, quicker to close down)
//   rim                         Fresnel rim term spliced into the knight's and the boss's materials (uniform-driven)
//   mood + events               phase-2 ember room, victory, exposure dips, short light pulses (slams, hits)
//   fake shadows                contact blobs under the boss's hands / feet / body, long shadows the knight and the piers
//                               throw away from the furnace (world/fakeShadows.js)
//   volumetrics                 ray-marched shafts + firelight glow in the hall's air (world/volumetrics.js)
// Nothing here allocates per frame.
import * as THREE from 'three';
import ATMOS from './settings.js';
import { HALL, FIRES } from './layout.js';
import { createVolumetrics } from './volumetrics.js';
import { createFakeShadows } from './fakeShadows.js';

const lerp = (a, b, k) => a + (b - a) * k;
const clamp01 = (x) => Math.min(Math.max(x, 0), 1);
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Synthetic reflection probe of the hall: what plate and wet stone should mirror in there. */
function buildHallEnv(renderer, keyDir) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const s = new THREE.Scene();
  const g = new THREE.SphereGeometry(50, 32, 16);
  const col = new Float32Array(g.attributes.position.count * 3);
  const sky = new THREE.Color(0x8fa9c6).multiplyScalar(1.5), wallHi = new THREE.Color(0x2b3138), wallLo = new THREE.Color(0x15171a), floor = new THREE.Color(0x1c1612), c = new THREE.Color(), v = new THREE.Vector3();
  for (let i = 0; i < g.attributes.position.count; i++) {
    v.fromBufferAttribute(g.attributes.position, i).normalize();
    if (v.y > 0.42) c.copy(wallHi).lerp(sky, sstep(0.42, 0.6, v.y)); // the open roof
    else if (v.y > -0.08) c.copy(wallLo).lerp(wallHi, sstep(-0.08, 0.42, v.y)); // sooty walls, lighter toward the top
    else c.copy(wallLo).lerp(floor, sstep(-0.08, -0.4, v.y));
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  s.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const card = (dir, color, gain, w, h, dist = 22) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(gain), side: THREE.DoubleSide }));
    m.position.copy(dir).normalize().multiplyScalar(dist);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  card(new THREE.Vector3(...keyDir), 0xdfeaf6, 7, 9, 6); // the bright break in the cloud the shafts come from
  // lancet windows in the side and back walls
  for (const sx of [-1, 1]) for (const dz of [-0.6, 0, 0.6]) card(new THREE.Vector3(sx, 0.28, dz), 0x9fb8d2, 1.6, 1.6, 5.5);
  card(new THREE.Vector3(0.35, 0.28, 1), 0x9fb8d2, 1.6, 1.6, 5.5);
  card(new THREE.Vector3(-0.35, 0.28, 1), 0x9fb8d2, 1.6, 1.6, 5.5);
  // braziers (their real bearings from the hall centre) and the furnace at the dais
  for (const b of HALL.braziers) if (b.lit) card(new THREE.Vector3(b.pos[0] - HALL.centre[0], -2.2, b.pos[2] - HALL.centre[2]), 0xff7a2e, 9, 2.2, 2.6);
  card(new THREE.Vector3(0, -0.06, 1), 0xff5a1c, 3.2, 6, 3.4);
  // warm floor bounce under the fires
  card(new THREE.Vector3(0, -1, 0.35), 0x7a3a1c, 0.8, 26, 26, 24);
  const env = pmrem.fromScene(s, 0.035, 0.1, 100).texture;
  pmrem.dispose();
  s.traverse((o) => o.isMesh && (o.geometry.dispose(), o.material.dispose()));
  return env;
}

const rimmed = new WeakSet();
const RIM_GLSL = `{
    float rimNV = saturate(dot(geometryNormal, geometryViewDir));
    float rimF = pow(1.0 - rimNV, uRimPow);
    float rimD = saturate(dot(geometryNormal, uRimDirV) * 0.65 + 0.42);
    // (on cloth the rim takes the cloth's own colour: a white edge over a wide lobe would wash the cape to pink)
    outgoingLight += uRimCol * (rimF * rimD) * mix(diffuseColor.rgb * 2.2 + 0.05, vec3(1.0), metalnessFactor);
    // hero fill: an unshadowed, camera-side fill on this character only (albedo-coloured, so the cape stays red and
    // the plate keeps its steel when the key is behind him); wraps a little so the silhouette edge is not left black
    outgoingLight += diffuseColor.rgb * uHeroCol * ((0.45 + 0.55 * rimNV) * mix(1.7, 0.2, metalnessFactor));
  }
  #include <opaque_fragment>`;

export function createLighting({ scene, renderer, camera, key, hemi, envOut, fires, softDepth, wind }) {
  const lc = ATMOS.light, hc = ATMOS.hall;
  const keyDirOut = new THREE.Vector3(...lc.keyDir).normalize(), keyDirHall = new THREE.Vector3(...(hc.keyDir ?? lc.keyDir)).normalize();
  const keyDir = keyDirOut.clone(); // the current direction (toward the light): tilts from the exterior's to the hall's with the zone
  const keyOffset = keyDir.clone().multiplyScalar(110);
  const envHall = buildHallEnv(renderer, hc.keyDir ?? lc.keyDir);
  const C = (hex) => new THREE.Color(hex);
  const col = {
    keyOut: C(lc.keyColor), keyHall: C(hc.keyColor ?? lc.keyColor), keyEmber: new THREE.Color(1.0, 0.5, 0.3),
    skyOut: C(lc.hemiSky), skyHall: C(hc.hemiSky), skyEmber: C(0x9a4a2c),
    gndOut: C(lc.hemiGround), gndHall: C(hc.hemiGround ?? lc.hemiGround), gndEmber: C(0x6a2410),
    fogOut: C(ATMOS.fog.color), fogHall: C(hc.fogColor), fogEmber: C(0x6a2c1a), fogGold: C(0x8f9a94),
    rimOut: C(lc.rimColor ?? 0xffe0c0), rimHall: C(hc.rimColor ?? 0xbfd6f0), rimEmber: C(0xff6a2a), pulse: C(0xffb070),
    heroOut: C(lc.heroColor ?? 0xc8d4e0), heroHall: C(hc.heroColor ?? 0xc4d6ee), heroEmber: C(0xffb690),
  };
  const rimU = { uRimCol: { value: new THREE.Color(0, 0, 0) }, uRimDirV: { value: new THREE.Vector3(0, 0.6, -0.8) }, uRimPow: { value: lc.rimPow ?? 1.8 }, uHeroCol: { value: new THREE.Color(0, 0, 0) } };
  const bossRimU = { uRimCol: { value: new THREE.Color(0, 0, 0) }, uRimDirV: rimU.uRimDirV, uRimPow: { value: 2.2 }, uHeroCol: { value: new THREE.Color(0, 0, 0) } };
  const _v = new THREE.Vector3(), _f = new THREE.Vector3();
  const hallCentre = new THREE.Vector3(HALL.centre[0], 0, HALL.centre[2]);
  const hallFires = FIRES.filter((f) => f.light && f.pos[2] > 40);
  const shadowCam = key.shadow.camera;
  let fit = -1;
  const setFit = (ext) => { Object.assign(shadowCam, { left: -ext, right: ext, top: ext, bottom: -ext }); shadowCam.updateProjectionMatrix(); };

  const L = {
    envOut, envHall, rimU, bossRimU, keyDir,
    exposure: lc.exposure,
    mood: { ember: 0, victory: 0, dip: 0 }, // written by src/vfx/mood.js
    _pulse: 0, _pulseDur: 0.3, _pulseT: 1e9,
    furnace: { pos: new THREE.Vector3(0, 2, HALL.bossRest[2]), power: 0, on: false },
    encounter: null, dress: null, boss: null, tier: 'high',
    volumetrics: null, shadows: null, hallShafts: null,
    /** A short warm kick of the room's fill + exposure (slam impacts, heavy hits). amount 0..1 */
    pulse(amount = 0.5, dur = 0.28) { if (amount >= L._pulse * Math.max(1 - L._pulseT / L._pulseDur, 0)) { L._pulse = Math.min(amount, 1); L._pulseDur = dur; L._pulseT = 0; } },
    /** Fresnel rim on every opaque standard material under `root` (uniform-driven; chains an existing onBeforeCompile). */
    addRim(root, uniforms = rimU) {
      root.traverse((o) => {
        if (!o.isMesh) return;
        for (const m of [].concat(o.material)) {
          if (!m || !m.isMeshStandardMaterial || m.transparent || m.userData?.noRim || rimmed.has(m)) continue; // (a WeakSet, not userData: Material.copy() clones userData but not the hook)
          rimmed.add(m);
          const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey ? m.customProgramCacheKey.call(m) : '';
          m.onBeforeCompile = function (sh, r) {
            prev?.call(this, sh, r);
            if (!sh.fragmentShader.includes('#include <opaque_fragment>')) return;
            Object.assign(sh.uniforms, uniforms);
            sh.fragmentShader = 'uniform vec3 uRimCol; uniform vec3 uRimDirV; uniform float uRimPow; uniform vec3 uHeroCol;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', RIM_GLSL);
          };
          m.customProgramCacheKey = () => `${prevKey}|rim${uniforms === rimU ? 'K' : 'B'}`;
          m.needsUpdate = true;
        }
      });
    },
    /** [lighting hook] the boss: rim on its materials, the furnace as a tracked light source. */
    bindEncounter(encounter) {
      L.encounter = encounter;
      const actor = encounter?.actor;
      L.dress = actor?.dress || null;
      L.boss = actor?.boss || null;
      try {
        if (L.boss?.group) L.addRim(L.boss.group, bossRimU);
        if (L.dress?.group) L.addRim(L.dress.group, bossRimU);
      } catch (e) { console.warn('[lighting] boss rim skipped:', e); }
      L.shadows?.bindBoss(L.boss);
    },
    /** The lit fire nearest a point (within `range` m), as a point just above the flame; null if none. For the heat haze. */
    nearestFire(pos, range = 18) {
      let best = null, bd = range * range;
      for (let i = 0; i < fires.fires.length; i++) {
        const s = fires.fires[i];
        if (s.gain < 0.3) continue;
        const dx = s.f.pos[0] - pos.x, dy = s.f.pos[1] - pos.y, dz = s.f.pos[2] - pos.z, d = dx * dx + dy * dy + dz * dz;
        if (d < bd) { bd = d; best = s; }
      }
      return best ? _f.set(best.f.pos[0], best.f.pos[1] + (best.f.brazier ? 1.0 : 1.3) * best.f.size, best.f.pos[2]) : null;
    },
    setTier(tier) { L.tier = tier; L.volumetrics?.setTier(tier); },
    update(dt, zone, p, focus, post) {
      const m = L.mood, z = zone, e = m.ember * z, v = m.victory * z;
      L._pulseT += dt;
      const pk = L._pulse * Math.max(1 - L._pulseT / L._pulseDur, 0) ** 2 * z;
      // ---- key (sun break / cold shafts) + sky fill + ground bounce
      key.color.copy(col.keyOut).lerp(col.keyHall, z).lerp(col.keyEmber, 0.6 * e);
      key.intensity = lerp(lc.keyIntensity, hc.keyIntensity, z) * (1 - 0.5 * e + 0.25 * v);
      hemi.color.copy(col.skyOut).lerp(col.skyHall, z).lerp(col.skyEmber, 0.5 * e);
      hemi.groundColor.copy(col.gndOut).lerp(col.gndHall, z).lerp(col.gndEmber, 0.8 * e).lerp(col.pulse, 0.5 * pk);
      hemi.intensity = lerp(lc.hemiIntensity, hc.hemiIntensity, z) * (1 - 0.18 * e + 0.25 * v) * (1 + 0.9 * pk);
      // ---- fog
      scene.fog.color.copy(col.fogOut).lerp(col.fogHall, z).lerp(col.fogEmber, 0.7 * e).lerp(col.fogGold, 0.35 * v);
      scene.fog.density = lerp(ATMOS.fog.density, hc.fogDensity, z) * (1 + 0.55 * e - 0.3 * v);
      // ---- reflection probe: swapped in the dark of the gate passage, the intensity dips through the swap
      const wantEnv = z > 0.5 ? envHall : envOut;
      if (scene.environment !== wantEnv) scene.environment = wantEnv;
      scene.environmentIntensity = (z > 0.5 ? lerp(0.3, 1, sstep(0.5, 1, z)) * (hc.envIntensity ?? lc.envIntensity) : lerp(1, 0.3, sstep(0, 0.5, z)) * lc.envIntensity) * (1 - 0.25 * e + 0.15 * v);
      // ---- eye adaptation
      // (zone targets, not a meter: the dark gate passage asks for a wide-open eye, the hall for a tighter one than the
      // overcast outside; the lag is what reads as adaptation: he comes into the hall a little bright and it settles)
      const target = (lerp(lc.exposure, hc.exposure, z) + ((hc.passageExposure ?? 1.5) - 0.5 * (lc.exposure + hc.exposure)) * 4 * z * (1 - z)) * (1 - 0.06 * e + 0.06 * v);
      const tau = target > L.exposure ? (lc.adaptUp ?? 1.6) : (lc.adaptDown ?? 0.7);
      L.exposure += (target - L.exposure) * (dt > 0 ? 1 - Math.exp(-dt / tau) : 1);
      renderer.toneMappingExposure = L.exposure * (1 - m.dip) * (1 + 0.1 * pk);
      // ---- shadow frustum: follow the knight outside, the whole hall (fixed) inside
      const inHall = z > 0.5 ? 1 : 0;
      if (inHall !== fit) { fit = inHall; setFit(inHall ? hc.shadowExtent ?? 30 : lc.shadowExtent); }
      if (inHall) key.target.position.copy(hallCentre);
      else {
        const ext = lc.shadowExtent, snap = ((ext * 2) / key.shadow.mapSize.x) * 8;
        key.target.position.set(Math.round(p.x / snap) * snap, 0, Math.round(p.z / snap) * snap);
      }
      keyDir.copy(keyDirOut).lerp(keyDirHall, z).normalize();
      keyOffset.copy(keyDir).multiplyScalar(110);
      key.position.copy(key.target.position).add(keyOffset);
      // ---- rim: toward the key in view space, biased up and away from the camera
      if (camera) {
        _v.copy(keyDir).transformDirection(camera.matrixWorldInverse);
        rimU.uRimDirV.value.set(_v.x * 0.75, _v.y * 0.75 + 0.45, _v.z * 0.75 - 0.5).normalize();
      }
      const rimAmt = lerp(lc.rimAmount ?? 0.3, hc.rimAmount ?? 0.4, z);
      rimU.uRimCol.value.copy(col.rimOut).lerp(col.rimHall, z).lerp(col.rimEmber, 0.65 * e).multiplyScalar(rimAmt * (1 - 0.2 * e));
      rimU.uHeroCol.value.copy(col.heroOut).lerp(col.heroHall, z).lerp(col.heroEmber, 0.6 * e).multiplyScalar(lerp(lc.heroFill ?? 0.15, hc.heroFill ?? 0.7, z) * (1 + 0.2 * v));
      bossRimU.uRimCol.value.copy(col.rimHall).lerp(col.rimEmber, 0.5 * e).multiplyScalar((hc.bossRimAmount ?? 0.55) * z);
      bossRimU.uHeroCol.value.copy(col.heroHall).lerp(col.heroEmber, 0.5 * e).multiplyScalar((hc.bossFill ?? 0.5) * z); // camera-side fill so the boss is not a black mass
      // ---- the furnace as a light source (read from the boss dressing's own lights)
      const F = L.furnace, d = L.dress;
      if (d && d.enabled && d.light && d.light.intensity > 0) {
        d.light.getWorldPosition(F.pos);
        F.power = d.light.intensity + 0.6 * (d.spill?.intensity || 0);
        F.on = true;
      } else { F.on = false; F.power = 0; }
      L.shadows?.update(dt, z, focus || p, F, L.encounter);
      L.volumetrics?.update(dt, z, key, F, d, m, post, pk, sstep(hc.volumetric?.fadeZ0 ?? 44, hc.volumetric?.fadeZ1 ?? 58, p.z));
    },
  };
  L.volumetrics = createVolumetrics({ scene, camera, renderer, key, keyDir: keyDirHall, fires, hallFires, softDepth, wind });
  L.shadows = createFakeShadows({ scene });
  void _f;
  return L;
}
