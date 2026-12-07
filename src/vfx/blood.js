// Ember-blood: what a sword cut on the boss throws. A burst of dark red droplets (billboards stretched along their
// flight, CPU-integrated with gravity) that leave short-lived dark spots where they land on the floor, plus a brief
// red mist from the shared puff system. Two instanced draw calls (droplets, floor spots), zero instances at rest,
// fixed pools (oldest recycled), counts scaled by the quality tier (`blood.scale`, set from the VFX tier).
// The droplets carry a faint ember glow for the first third of their life (it is a furnace creature); the colour stays
// a dark arterial red so it reads as blood, not as sparks.
//   blood.splash(point, dir, power, { limb })   point: world hit point, dir: the blade's travel direction (unit)
import * as THREE from 'three';

export const BLOOD = {
  drops: 360, spots: 150, // pool sizes
  count: [22, 36], // droplets per hit: base + extra at full power (x tier scale)
  speed: [2.4, 6.8], // m/s along the blade's travel
  up: [0.8, 3.0], // extra upward speed
  back: 0.22, // share thrown back off the blade, toward the knight
  spread: 0.55, // cone half-angle, rad
  gravity: 11.5, drag: 0.5,
  size: [0.02, 0.055], // droplet radius, m
  life: 1.8,
  spotChance: 0.55, spotLife: [6.5, 10], spotSize: [0.04, 0.14],
  mist: [4, 5], // puffs per hit: base + extra at full power
  floorY: 0.0,
};

const DS = 12; // floats per droplet: pos3 vel3 age life size seed heat _
const R = Math.random;
const _d = new THREE.Vector3(), _u = new THREE.Vector3(), _v = new THREE.Vector3(), _w = new THREE.Vector3();
const MIST = { frame: 0, mode: 0, drag: 3.2, grav: 0.9, grow: 2.6, fadeIn: 0.08, spin: 1.2 };
const MIST_B = { frame: 1, mode: 0, drag: 2.6, grav: 0.6, grow: 3.0, fadeIn: 0.1, spin: 0.8 };

const FOG = `uniform vec3 uFogColor; uniform float uFogDensity;`;
const DROP_VERT = `
  attribute vec4 aA; attribute vec4 aB; attribute vec2 aC;
  varying vec2 vP; varying float vK; varying float vHeat; varying float vViewZ; varying float vLen;
  void main(){
    vec4 mv = viewMatrix * vec4(aA.xyz, 1.0);
    vec3 vv = (viewMatrix * vec4(aB.xyz, 0.0)).xyz;
    float sp = length(vv.xy);
    vec2 dir = sp > 1e-4 ? vv.xy / sp : vec2(0.0, 1.0);
    float size = aA.w;
    float len = max(size, size + sp * 0.022);
    mv.xy += dir * position.y * 2.0 * len + vec2(-dir.y, dir.x) * position.x * 2.0 * size;
    vP = position.xy * 2.0; vK = aB.w; vHeat = aC.y; vViewZ = -mv.z; vLen = len / size;
    gl_Position = projectionMatrix * mv;
  }`;
const DROP_FRAG = `
  ${FOG}
  varying vec2 vP; varying float vK; varying float vHeat; varying float vViewZ; varying float vLen;
  void main(){
    // a teardrop: round head, the tail thins toward the back of the streak
    float tail = smoothstep(-1.0, 0.6, vP.y);
    float w = mix(0.35, 1.0, tail);
    float r = length(vec2(vP.x / w, vP.y));
    float a = smoothstep(1.0, 0.72, r);
    if (a < 0.01) discard;
    a *= smoothstep(1.0, 0.82, vK) * clamp((vViewZ - 0.2) * 3.0, 0.0, 1.0);
    // dark body, a wet highlight off-centre, ember heat while it is young
    vec3 col = mix(vec3(0.07, 0.003, 0.003), vec3(0.24, 0.01, 0.008), smoothstep(1.0, 0.1, r));
    float glint = smoothstep(0.38, 0.0, length(vP - vec2(-0.28, 0.3))) * 0.5;
    col += vec3(0.4, 0.1, 0.08) * glint;
    float hot = vHeat * pow(max(1.0 - vK * 3.0, 0.0), 2.0);
    col += vec3(1.5, 0.2, 0.03) * hot * smoothstep(0.9, 0.0, r);
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * vViewZ * vViewZ);
    gl_FragColor = vec4(mix(col, uFogColor, fog) * a, a);
  }`;
const SPOT_VERT = `
  attribute vec4 aA; attribute vec4 aB; attribute vec2 aC;
  varying vec2 vP; varying float vSeed; varying float vFade; varying float vHot; varying float vViewZ;
  void main(){
    float c = cos(aA.w), s = sin(aA.w);
    vec3 p = vec3(position.x * aB.x * 2.0, 0.0, position.z * aB.y * 2.0);
    vec3 wp = vec3(aA.x + c * p.x + s * p.z, aA.y, aA.z - s * p.x + c * p.z);
    vP = position.xz * 2.0; vSeed = aB.z; vFade = aB.w; vHot = aC.x;
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    vViewZ = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const SPOT_FRAG = `
  ${FOG}
  varying vec2 vP; varying float vSeed; varying float vFade; varying float vHot; varying float vViewZ;
  void main(){
    float ang = atan(vP.y, vP.x);
    float r = length(vP);
    // a lobed blot with a couple of satellite flecks
    float lobes = 0.78 + 0.13 * sin(ang * 3.0 + vSeed * 41.0) + 0.09 * sin(ang * 7.0 + vSeed * 97.0);
    float a = smoothstep(lobes, lobes - 0.16, r);
    vec2 q = vP - 0.72 * vec2(cos(vSeed * 51.0), sin(vSeed * 51.0));
    a = max(a, smoothstep(0.13, 0.06, length(q)));
    if (a < 0.01) discard;
    a *= 0.88 * vFade;
    vec3 col = mix(vec3(0.022, 0.001, 0.001), vec3(0.085, 0.004, 0.003), smoothstep(lobes, 0.0, r) * 0.8);
    col += vec3(0.9, 0.12, 0.02) * vHot * smoothstep(lobes * 0.9, 0.0, r);
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * vViewZ * vViewZ);
    gl_FragColor = vec4(mix(col, uFogColor, fog) * a, a);
  }`;

const material = (vertexShader, fragmentShader, extra = {}) => new THREE.ShaderMaterial({
  uniforms: { uFogColor: { value: new THREE.Color(0x5f747c) }, uFogDensity: { value: 0.011 } },
  vertexShader, fragmentShader, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: true,
  ...extra,
});

export function createBlood({ puffs = null } = {}) {
  const T = BLOOD;
  // ---- droplets
  const d = new Float32Array(T.drops * DS);
  let n = 0, ov = 0;
  const quad = new THREE.PlaneGeometry(1, 1);
  const dg = new THREE.InstancedBufferGeometry();
  dg.index = quad.index; dg.setAttribute('position', quad.attributes.position);
  const dA = new THREE.InstancedBufferAttribute(new Float32Array(T.drops * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const dB = new THREE.InstancedBufferAttribute(new Float32Array(T.drops * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const dC = new THREE.InstancedBufferAttribute(new Float32Array(T.drops * 2), 2).setUsage(THREE.DynamicDrawUsage);
  dg.setAttribute('aA', dA); dg.setAttribute('aB', dB); dg.setAttribute('aC', dC);
  dg.instanceCount = 0;
  const dropMat = material(DROP_VERT, DROP_FRAG);
  const drops = new THREE.Mesh(dg, dropMat);
  drops.frustumCulled = false; drops.renderOrder = 7; drops.name = 'VfxBloodDrops'; drops.userData.noAO = true;
  // ---- floor spots
  const spots = Array.from({ length: T.spots }, () => ({ on: false, x: 0, y: 0, z: 0, rot: 0, sx: 0.1, sz: 0.1, seed: 0, t: 0, dur: 1 }));
  let nextSpot = 0;
  const fq = new THREE.PlaneGeometry(1, 1); fq.rotateX(-Math.PI / 2);
  const sg = new THREE.InstancedBufferGeometry();
  sg.index = fq.index; sg.setAttribute('position', fq.attributes.position);
  const sA = new THREE.InstancedBufferAttribute(new Float32Array(T.spots * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const sB = new THREE.InstancedBufferAttribute(new Float32Array(T.spots * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const sC = new THREE.InstancedBufferAttribute(new Float32Array(T.spots * 2), 2).setUsage(THREE.DynamicDrawUsage);
  sg.setAttribute('aA', sA); sg.setAttribute('aB', sB); sg.setAttribute('aC', sC);
  sg.instanceCount = 0;
  const spotMat = material(SPOT_VERT, SPOT_FRAG, { polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const spotMesh = new THREE.Mesh(sg, spotMat);
  spotMesh.frustumCulled = false; spotMesh.renderOrder = 3; spotMesh.name = 'VfxBloodSpots'; spotMesh.userData.noAO = true;

  function drop(x, y, z, vx, vy, vz, size, life, heat, floor = true) {
    let i;
    if (n < T.drops) i = n++;
    else i = ov++ % T.drops;
    const o = i * DS;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = vx; d[o + 4] = vy; d[o + 5] = vz;
    d[o + 6] = 0; d[o + 7] = life; d[o + 8] = size; d[o + 9] = R(); d[o + 10] = heat; d[o + 11] = floor ? 1 : 0;
  }
  function spot(x, y, z, vx, vz, size) {
    let s = null;
    for (let i = 0; i < T.spots; i++) { const c = spots[(nextSpot + i) % T.spots]; if (!c.on) { s = c; nextSpot = (nextSpot + i + 1) % T.spots; break; } }
    if (!s) { s = spots[nextSpot]; nextSpot = (nextSpot + 1) % T.spots; } // full: the oldest goes
    const sp = Math.hypot(vx, vz);
    s.on = true; s.x = x; s.y = y; s.z = z; s.t = 0; s.seed = R();
    s.dur = T.spotLife[0] + R() * (T.spotLife[1] - T.spotLife[0]);
    // a drop that lands at a slant leaves a streak along its travel
    s.rot = sp > 0.3 ? Math.atan2(vx, vz) : R() * 6.283;
    s.sx = size; s.sz = size * (1 + Math.min(sp * 0.22, 1.4));
    return s;
  }

  const api = {
    meshes: [spotMesh, drops],
    scale: 1,
    stats: { splashes: 0, drops: 0, spots: 0 },
    tuning: T,
    get active() { return { drops: n, spots: spots.reduce((k, s) => k + (s.on ? 1 : 0), 0) }; },
    /** A cut at `point`, the blade travelling along `dir`. power 0..1 (light .. charged / critical). */
    splash(point, dir, power = 0.3, { limb = false } = {}) {
      const k = api.scale, amt = limb ? 0.8 : 1;
      if (dir && dir.lengthSq() > 1e-6) _d.copy(dir).normalize(); else _d.set(0, 0.3, 1).normalize();
      // a frame around the travel direction
      _u.set(0, 1, 0); if (Math.abs(_d.y) > 0.95) _u.set(1, 0, 0);
      _v.crossVectors(_d, _u).normalize(); _w.crossVectors(_v, _d).normalize();
      const count = Math.max(4, Math.round((T.count[0] + T.count[1] * power) * k * amt));
      const tan = Math.tan(T.spread);
      for (let i = 0; i < count; i++) {
        const back = R() < T.back ? -0.45 : 1;
        const a = R() * 6.283, s = tan * Math.sqrt(R()) * (back < 0 ? 1.6 : 1);
        const sp = (T.speed[0] + (T.speed[1] - T.speed[0]) * R() * R()) * (0.75 + 0.6 * power) * back;
        const ox = _v.x * Math.cos(a) * s + _w.x * Math.sin(a) * s, oy = _v.y * Math.cos(a) * s + _w.y * Math.sin(a) * s, oz = _v.z * Math.cos(a) * s + _w.z * Math.sin(a) * s;
        const big = R() < 0.18;
        const size = (T.size[0] + (T.size[1] - T.size[0]) * R() * R()) * (big ? 1.5 : 1) * (0.9 + 0.3 * power);
        const j = 0.06;
        drop(point.x + (R() - 0.5) * j, point.y + (R() - 0.5) * j, point.z + (R() - 0.5) * j,
          (_d.x + ox) * sp, (_d.y + oy) * sp + T.up[0] + (T.up[1] - T.up[0]) * R(), (_d.z + oz) * sp,
          size, T.life * (0.7 + 0.3 * R()), 0.25 + 0.5 * R());
      }
      api.stats.splashes++; api.stats.drops += count;
      if (puffs) {
        const m = Math.max(2, Math.round((T.mist[0] + T.mist[1] * power) * Math.max(k, 0.5) * amt));
        for (let i = 0; i < m; i++) {
          const sp = 0.6 + R() * 1.8;
          const jx = (R() - 0.5) * 1.2, jy = (R() - 0.3) * 1.0, jz = (R() - 0.5) * 1.2;
          puffs.spawn(i & 1 ? MIST_B : MIST, point.x, point.y, point.z, (_d.x * 0.9 + jx * 0.5) * sp, (_d.y * 0.9 + jy * 0.5) * sp + 0.3, (_d.z * 0.9 + jz * 0.5) * sp,
            0.32 + R() * 0.3, 0.1 + R() * 0.1 + 0.06 * power, 0.34, 0.016, 0.012, 0.5 + 0.2 * power);
        }
      }
    },
    /** one of each far under the floor, so the warm-up frames compile and upload both programs */
    warm() { drop(0, -60, 0, 0, 0, 0, 0.02, 0.2, 0, false); const s = spot(0, -60, 0, 0, 0, 0.05); s.dur = 0.2; },
    clear() { n = 0; for (const s of spots) s.on = false; },
    update(dt, scene) {
      if (scene?.fog) for (const m of [dropMat, spotMat]) { m.uniforms.uFogColor.value.copy(scene.fog.color); m.uniforms.uFogDensity.value = scene.fog.density; }
      // ---- droplets
      const A = dA.array, B = dB.array, C = dC.array;
      const drag = Math.exp(-T.drag * dt), fy = T.floorY + 0.012;
      for (let i = 0; i < n; ) {
        const o = i * DS;
        const age = (d[o + 6] += dt);
        let dead = age >= d[o + 7];
        if (!dead && dt > 0) {
          d[o + 3] *= drag; d[o + 5] *= drag; d[o + 4] = d[o + 4] * drag - T.gravity * dt;
          d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
          if (d[o + 11] > 0 && d[o + 1] <= fy && d[o + 4] < 0) {
            dead = true;
            if (d[o + 9] < T.spotChance) {
              const sz = T.spotSize[0] + (T.spotSize[1] - T.spotSize[0]) * Math.min(d[o + 8] / (T.size[1] * 1.5), 1) * (0.6 + 0.8 * R());
              spot(d[o], T.floorY + 0.022, d[o + 2], d[o + 3], d[o + 5], sz).hot = d[o + 10];
              api.stats.spots++;
            }
          }
        }
        if (dead) { n--; if (i !== n) d.copyWithin(o, n * DS, n * DS + DS); continue; }
        const q = i * 4;
        A[q] = d[o]; A[q + 1] = d[o + 1]; A[q + 2] = d[o + 2]; A[q + 3] = d[o + 8];
        B[q] = d[o + 3]; B[q + 1] = d[o + 4]; B[q + 2] = d[o + 5]; B[q + 3] = age / d[o + 7];
        C[i * 2] = d[o + 9]; C[i * 2 + 1] = d[o + 10];
        i++;
      }
      if (n > 0 || dg.instanceCount > 0) { dA.needsUpdate = dB.needsUpdate = dC.needsUpdate = true; }
      dg.instanceCount = n;
      // ---- floor spots: land wet and faintly hot, cool in a second, fade over the last two
      const SA = sA.array, SB = sB.array, SC = sC.array;
      let m = 0;
      for (let i = 0; i < T.spots; i++) {
        const s = spots[i];
        if (!s.on) continue;
        s.t += dt;
        if (s.t >= s.dur) { s.on = false; continue; }
        const grow = 0.55 + 0.45 * Math.min(s.t / 0.12, 1);
        const q = m * 4;
        SA[q] = s.x; SA[q + 1] = s.y + i * 0.00012; SA[q + 2] = s.z; SA[q + 3] = s.rot;
        SB[q] = s.sx * grow; SB[q + 1] = s.sz * grow; SB[q + 2] = s.seed; SB[q + 3] = Math.min((s.dur - s.t) / 2.0, 1);
        SC[m * 2] = (s.hot || 0) * Math.max(1 - s.t / 1.1, 0) ** 2 * 0.6; SC[m * 2 + 1] = 0;
        m++;
      }
      if (m > 0 || sg.instanceCount > 0) { sA.needsUpdate = sB.needsUpdate = sC.needsUpdate = true; }
      sg.instanceCount = m;
    },
  };
  return api;
}
