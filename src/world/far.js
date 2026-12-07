// Fake distance: sky dome (generated overcast panorama), curved matte-painting cards keyed from magenta and
// graded into the fog, and low-poly castle silhouettes in the mid distance so the gatehouse does not end abruptly.
import * as THREE from 'three';
import { FAR_CASTLE, MANIFEST } from './layout.js';
import { placementMatrix } from './assets.js';
import { heightAt } from './ground.js';
import ATMOS from './settings.js';
import wind from './wind.js';
import { loadTexture } from '../opt.js';

const loadTex = (url, opts = {}) =>
  loadTexture(url).then((t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    Object.assign(t, opts);
    t.needsUpdate = true;
    return t;
  });

export async function createSky(scene) {
  const sc = ATMOS.sky;
  const tex = await loadTex(sc.texture, { wrapS: THREE.MirroredRepeatWrapping, wrapT: THREE.ClampToEdgeWrapping });
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    uniforms: { map: { value: tex }, fogCol: { value: new THREE.Color(ATMOS.fog.color) }, tint: { value: new THREE.Color(sc.tint).multiplyScalar(sc.brightness) }, blend: { value: sc.horizonBlend }, uTime: wind.uniforms.uTime, gain: { value: sc.gain ?? 3.2 }, lift: { value: sc.lift ?? 0.12 }, glow: { value: new THREE.Color(sc.horizonGlow ?? 0x000000).multiplyScalar(sc.horizonGlowAmount ?? 0) }, sunDir: { value: new THREE.Vector3(ATMOS.light.keyDir[0], 0, ATMOS.light.keyDir[2]).normalize() } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D map; uniform vec3 fogCol; uniform vec3 tint; uniform float blend; uniform float uTime; uniform float gain; uniform float lift; uniform vec3 glow; uniform vec3 sunDir; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        float el = asin(clamp(d.y, -1.0, 1.0)) / 1.5708;
        // the panorama is mirrored once around the compass so it has no seam; slow drift with the wind
        vec2 uv = vec2(atan(d.z, d.x) / 3.14159265 + uTime * 0.0012, 0.05 + 0.93 * pow(max(el, 0.0), 0.75));
        vec3 sky = texture2D(map, uv).rgb;
        // lift the cloud base: an overcast sky is the brightest thing in the frame
        sky = (sky * gain + lift) * tint;
        vec3 c = mix(fogCol, sky, smoothstep(0.0, blend, el));
        // a warm break low in the cloud on the key light's side: the one warm note in a cool sky
        float toSun = max(dot(normalize(vec3(d.x, 0.0, d.z)), sunDir), 0.0);
        c += glow * pow(toSun, 3.0) * smoothstep(0.0, 0.06, el) * (1.0 - smoothstep(0.06, 0.34, el));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1200, 48, 24), mat);
  sky.name = 'Sky';
  sky.renderOrder = -100;
  sky.frustumCulled = false;
  sky.userData.noAO = true;
  scene.add(sky);
  return sky;
}

function arcCard(radius, height, y, a0, a1, repeat, offset) {
  const seg = Math.max(12, Math.round((a1 - a0) / 4));
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    const a = THREE.MathUtils.degToRad(a0 + (a1 - a0) * t);
    pos.push(Math.cos(a) * radius, y, Math.sin(a) * radius, Math.cos(a) * radius, y + height, Math.sin(a) * radius);
    uv.push(t * repeat + offset, 0, t * repeat + offset, 1);
    if (i < seg) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

export async function createMatteLayers(scene) {
  const group = new THREE.Group();
  group.name = 'MatteLayers';
  const cache = new Map();
  const fogCol = new THREE.Color(ATMOS.fog.color);
  const layers = [...ATMOS.matte].sort((a, b) => b.radius - a.radius);
  let order = -90;
  for (const L of layers) {
    if (!cache.has(L.texture)) cache.set(L.texture, loadTex(L.texture, { wrapS: THREE.MirroredRepeatWrapping, wrapT: THREE.ClampToEdgeWrapping, anisotropy: 4 }));
    const tex = await cache.get(L.texture);
    const full = L.arc[1] - L.arc[0] >= 360;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
      uniforms: { map: { value: tex }, fogCol: { value: fogCol }, haze: { value: L.haze }, edgeFade: { value: full ? 0 : 1 }, repeat: { value: L.repeat }, offset: { value: L.offset }, baseFade: { value: L === layers[0] ? 0 : 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform sampler2D map; uniform vec3 fogCol; uniform float haze; uniform float edgeFade; uniform float repeat; uniform float offset; uniform float baseFade; varying vec2 vUv;
        void main(){
          vec4 t = texture2D(map, vec2(vUv.x, 0.01 + vUv.y * 0.98));
          // key the flat magenta backdrop to alpha and pull its spill out of the edge pixels
          float key = clamp(min(t.r, t.b) - t.g, 0.0, 1.0);
          float a = 1.0 - smoothstep(0.02, 0.12, key);
          vec3 c = t.rgb;
          c.r -= key; c.b -= key;
          // grade into the haze: more with distance (haze) and toward the foot of the card, where the ground fog sits
          float lum = dot(c, vec3(0.3, 0.55, 0.15));
          c = mix(c, vec3(lum), 0.35);
          float h = clamp(haze + (1.0 - haze) * (1.0 - smoothstep(0.0, 0.42, vUv.y)), 0.0, 1.0);
          c = mix(c * 1.1, fogCol * 0.93, h);
          // partial arcs dissolve at their ends instead of stopping
          float u = (vUv.x - offset) / repeat;
          a *= mix(1.0, smoothstep(0.02, 0.3, vUv.y), baseFade); // nearer cards melt into the one behind instead of ending in a pale band
          a *= mix(1.0, smoothstep(0.0, 0.14, u) * (1.0 - smoothstep(0.86, 1.0, u)), edgeFade);
          gl_FragColor = vec4(c, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const mesh = new THREE.Mesh(arcCard(L.radius, L.height, L.y, L.arc[0], L.arc[1], L.repeat, L.offset), mat);
    mesh.renderOrder = order++;
    mesh.frustumCulled = false;
    mesh.userData.noAO = true;
    group.add(mesh);
  }
  scene.add(group);
  return group;
}

/**
 * Mid-distance castle: the Tripo GLBs again (sources from the asset loader), one InstancedMesh per GLB mesh, drawn
 * with an albedo-only Lambert material, no shadows, no AO pass. The scene fog grades them into the haze by distance.
 */
export function createFarCastle(scene, sources, farSources = null) {
  const group = new THREE.Group();
  group.name = 'FarCastle';
  const byId = new Map();
  for (const f of FAR_CASTLE) {
    if (!byId.has(f.id)) byId.set(f.id, []);
    byId.get(f.id).push(f);
  }
  const M = new THREE.Matrix4();
  for (const [id, list] of byId) {
    const src = sources?.[id];
    if (!src || !src.length) continue; // GLB missing: the matte layers alone carry the distance
    const sink = MANIFEST[id].sink ?? 0;
    // simplified far geometry when the optimised set has it (one mesh per id in these GLBs, so index 0 pairs up)
    const far = farSources?.[id];
    for (let si = 0; si < src.length; si++) {
      const { material } = src[si];
      const { geometry, local } = far && far.length === src.length ? far[si] : src[si];
      const mat = new THREE.MeshLambertMaterial({ map: material.map ?? null, color: material.color.clone().multiplyScalar(0.92) });
      const im = new THREE.InstancedMesh(geometry, mat, list.length);
      list.forEach((f, i) => {
        const sy = Array.isArray(f.scale) ? f.scale[1] : f.scale;
        // stand on the lowest ground under the footprint so nothing floats on the rolling terrain
        const r = 5 * (Array.isArray(f.scale) ? f.scale[0] : f.scale);
        const y = Math.min(heightAt(f.x, f.z), heightAt(f.x + r, f.z), heightAt(f.x - r, f.z), heightAt(f.x, f.z + r), heightAt(f.x, f.z - r)) - sink * sy - 0.6;
        placementMatrix({ pos: [f.x, y, f.z], rotY: f.rotY, scale: f.scale }, M);
        M.multiply(local);
        im.setMatrixAt(i, M);
      });
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = false;
      im.receiveShadow = false;
      im.userData.noAO = true;
      im.name = `far:${id}`;
      im.computeBoundingSphere();
      group.add(im);
    }
  }
  scene.add(group);
  return group;
}
/** Kept for callers of the old API: the procedural silhouettes were replaced by createFarCastle. */
export function createSilhouettes() {
  return null;
}

/** Prefiltered environment for the PBR materials: a soft overcast dome, brighter toward the key light, dark earth below. */
export function createEnvironmentMap(renderer, scene) {
  const lc = ATMOS.light;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const key = new THREE.Vector3(...lc.keyDir).normalize();
  const g = new THREE.SphereGeometry(50, 32, 16);
  const col = new Float32Array(g.attributes.position.count * 3);
  const top = new THREE.Color(0x9fb0b4), hor = new THREE.Color(ATMOS.fog.color), gnd = new THREE.Color(0x2c2a24), c = new THREE.Color(), v = new THREE.Vector3();
  for (let i = 0; i < g.attributes.position.count; i++) {
    v.fromBufferAttribute(g.attributes.position, i).normalize();
    if (v.y >= 0) c.copy(hor).lerp(top, Math.min(v.y * 1.6, 1)).multiplyScalar(1.5 + 2.2 * Math.pow(Math.max(v.dot(key), 0), 3));
    else c.copy(hor).lerp(gnd, Math.min(-v.y * 5, 1));
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  envScene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  // a cool rim card behind and a faint warm one low in front (fires), so the steel has something to catch
  const card = (dir, color, intensity, w, h) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
    m.position.copy(dir).normalize().multiplyScalar(22);
    m.lookAt(0, 0, 0);
    envScene.add(m);
  };
  card(new THREE.Vector3(-0.6, 0.5, -0.6), 0xcfe0e6, 5, 12, 7);
  card(new THREE.Vector3(0.7, 0.45, 0.2), 0xe8e6da, 4, 12, 7);
  card(new THREE.Vector3(0.3, 0.05, 1), 0xff9a5a, 1.6, 8, 2.5);
  const env = pmrem.fromScene(envScene, 0.03, 0.1, 100).texture;
  pmrem.dispose();
  envScene.traverse((o) => o.isMesh && (o.geometry.dispose(), o.material.dispose()));
  scene.environment = env;
  scene.environmentIntensity = lc.envIntensity;
  return env;
}
