// GPU particles: camera-facing instanced quads animated entirely in the vertex shader (stateless: age is a
// function of time + a per-particle seed), so smoke, mist, embers, flames and dust cost a handful of draw calls and
// no CPU. Everything drifts with the global wind.
//   smoke / mist   large soft premultiplied sprites from a noise atlas; they grow, turn slowly, erode and fade with
//                  age, take the fog colour, and fade out against the scene depth (soft particles) when a depth
//                  texture is available (softDepth, fed from the AO pass's depth pre-pass)
//   flames         noise-driven tongues with a hot core on Y-axis billboards, HDR so the bloom picks them up
//   embers / dust  small additive / alpha points
import * as THREE from 'three';
import { FIRES, SMOKE_COLUMNS, SMOKE_PLUMES, MIST, EMBER_FIELDS } from './layout.js';
import ATMOS from './settings.js';
import wind from './wind.js';
import { fogUniformsGLSL } from './fog.js';

/** Scene depth for the soft particles (set every frame by the world: see index.js follow()). */
export const softDepth = { tDepth: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uNearFar: { value: new THREE.Vector2(0.1, 1600) }, uSoft: { value: 0 } };

// mean wind (constant): long-lived smoke is advected by this, the gusts only sway it
const W = ATMOS.wind;
const WLEN = Math.sqrt(W.dir[0] * W.dir[0] + W.dir[2] * W.dir[2]) || 1;
const windMean = new THREE.Vector3((W.dir[0] / WLEN) * (W.strength + 0.5 * W.gust), 0, (W.dir[2] / WLEN) * (W.strength + 0.5 * W.gust));

/** 2 x 2 atlas of wispy puffs: fbm noise shaped by a soft radial falloff. White RGB, coverage in alpha. */
function smokeAtlas() {
  const CELL = 256;
  const c = document.createElement('canvas');
  c.width = c.height = CELL * 2;
  const g = c.getContext('2d');
  const im = g.createImageData(CELL * 2, CELL * 2);
  const hash = (x, y, s) => {
    const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const vnoise = (x, y, s) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), cc = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
    return a + (b - a) * u + (cc - a) * v + (a - b - cc + d) * u * v;
  };
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * CELL, oy = Math.floor(cell / 2) * CELL;
    // a few lobes so every puff has its own lumpy outline
    const lobes = [];
    for (let i = 0; i < 5; i++) lobes.push([0.5 + (hash(i, cell, 1) - 0.5) * 0.36, 0.5 + (hash(i, cell, 2) - 0.5) * 0.36, 0.2 + hash(i, cell, 3) * 0.14]);
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const u = x / CELL, v = y / CELL;
        let n = 0, amp = 0.5, f = 3.2;
        for (let o = 0; o < 5; o++) {
          n += vnoise(u * f, v * f, cell * 13 + o) * amp;
          amp *= 0.5;
          f *= 2.03;
        }
        let body = 0;
        for (const [lx, ly, lr] of lobes) body = Math.max(body, 1 - Math.sqrt((u - lx) * (u - lx) + (v - ly) * (v - ly)) / lr);
        body = Math.max(body, 0);
        const edge = Math.max(0, 1 - Math.sqrt((u - 0.5) * (u - 0.5) + (v - 0.5) * (v - 0.5)) / 0.5);
        let a = (body * 0.8 + 0.45 * edge) * (0.5 + n * 1.0) - 0.1;
        a = Math.min(Math.max(a, 0), 1) * Math.min(edge * 3.2, 1);
        a = a * a * (3 - 2 * a);
        const o = ((oy + y) * CELL * 2 + ox + x) * 4;
        im.data[o] = im.data[o + 1] = im.data[o + 2] = 255;
        im.data[o + 3] = a * 255;
      }
    }
  }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.premultiplyAlpha = false;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

// ---------------------------------------------------------------- shared particle motion
const MOTION = `
  attribute vec3 aOrigin;   // emitter position
  attribute vec4 aSeed;     // 4 randoms
  attribute vec4 aParams;   // life (s), size at birth, size at death, rise speed (m/s)
  attribute vec4 aMisc;     // spread radius, wind response, turbulence amplitude, alpha
  uniform float uTime; uniform vec3 uWind; uniform vec3 uWindMean; uniform vec3 uBox; uniform float uWrap;
  vec3 particlePos(out float t, out float age) {
    float life = aParams.x;
    t = fract(uTime / life + aSeed.x);
    age = t * life;
    vec3 p = aOrigin;
    float ang = aSeed.y * 6.2832;
    p.xz += vec2(cos(ang), sin(ang)) * aMisc.x * sqrt(aSeed.z);
    // rise (slowing a little), lean with the wind more the higher it gets; gusts only sway it
    p.y += aParams.w * age * (1.0 - 0.3 * t);
    p += uWindMean * aMisc.y * age * (0.35 + 0.9 * t);
    p += (uWind - uWindMean) * aMisc.y * min(age, 5.0) * 0.6;
    float ph = aSeed.w * 37.0;
    p.x += sin(age * 1.3 + ph) * aMisc.z * (0.3 + t);
    p.z += cos(age * 1.1 + ph * 1.7) * aMisc.z * (0.3 + t);
    p.y += sin(age * 2.1 + ph * 0.6) * aMisc.z * 0.35;
    if (uWrap > 0.5) p = cameraPosition + mod(p - cameraPosition + uBox * 0.5, uBox) - uBox * 0.5; // ambient motes: a box wrapped around the camera
    return p;
  }`;

// ---------------------------------------------------------------- embers + dust
const VERT = `
  ${MOTION}
  varying vec2 vUv; varying float vT; varying float vAlpha; varying float vSeed; varying float vDist; varying vec3 vWp;
  void main(){
    float t; float age;
    vec3 p = particlePos(t, age);
    float size = mix(aParams.y, aParams.z, t);
    float rot = (aSeed.w - 0.5) * 6.0 + age * (aSeed.z - 0.5) * 0.5;
    vec2 q = position.xy;
    q = vec2(q.x * cos(rot) - q.y * sin(rot), q.x * sin(rot) + q.y * cos(rot));
    vec4 mv = viewMatrix * vec4(p, 1.0);
    mv.xy += q * size;
    gl_Position = projectionMatrix * mv;
    vUv = uv; vT = t; vSeed = aSeed.w; vDist = length(mv.xyz); vWp = p;
    vAlpha = aMisc.w * smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.55, 1.0, t)) * smoothstep(1.2, 4.0, vDist); // nothing pops right in front of the lens
  }`;

const FRAG = (mode, fog) => `
  uniform vec3 colA; uniform vec3 colB; uniform vec3 fogCol; uniform float fogDensity; uniform float uTime;
  varying vec2 vUv; varying float vT; varying float vAlpha; varying float vSeed; varying float vDist; varying vec3 vWp;
  ${fogUniformsGLSL(fog)}
  void main(){
    float f = worldFogFactor(fogDensity, vDist, cameraPosition, vWp);
    vec2 d = vUv - 0.5; float r = dot(d, d) * 4.0;
    ${
      mode === 'glow'
        ? `float a = pow(max(1.0 - r, 0.0), 2.0) * vAlpha;
           float flick = 0.7 + 0.3 * sin(uTime * (9.0 + vSeed * 14.0) + vSeed * 60.0);
           vec3 c = mix(colA, colB, vT) * flick;
           gl_FragColor = vec4(c * a * (1.0 - f), 1.0);`
        : `float a = max(1.0 - r, 0.0) * vAlpha;
           gl_FragColor = vec4(mix(colA, fogCol, f), a * (1.0 - f));`
    }
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// ---------------------------------------------------------------- smoke + mist
const SMOKE_VERT = `
  ${MOTION}
  varying vec2 vUv; varying vec2 vCell; varying float vT; varying float vAlpha; varying float vSeed; varying float vDist; varying vec3 vWp; varying float vViewZ; varying float vSize; varying float vUp;
  void main(){
    float t; float age;
    vec3 p = particlePos(t, age);
    float size = mix(aParams.y, aParams.z, pow(t, 0.7));
    float rot = (aSeed.w - 0.5) * 6.2832 + age * (aSeed.z - 0.5) * 0.22;
    vec2 q = position.xy;
    q = vec2(q.x * cos(rot) - q.y * sin(rot), q.x * sin(rot) + q.y * cos(rot));
    vec4 mv = viewMatrix * vec4(p, 1.0);
    mv.xy += q * size;
    gl_Position = projectionMatrix * mv;
    vUv = uv; vT = t; vSeed = aSeed.w; vDist = length(mv.xyz); vWp = p + vec3(0.0, q.y * size, 0.0);
    vCell = vec2(step(0.5, aSeed.y), step(0.5, fract(aSeed.w * 7.31)));
    vViewZ = -mv.z; vSize = size; vUp = q.y + 0.5;
    // big sprites dissolve before they reach the lens, so the camera never flies through a wall of grey
    float nearFade = smoothstep(0.25, 1.1, vViewZ / max(size, 0.3));
    vAlpha = aMisc.w * smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.55, 1.0, t)) * nearFade;
  }`;

const SMOKE_FRAG = (fog) => `
  uniform sampler2D map; uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uNearFar; uniform float uSoft;
  uniform vec3 colA; uniform vec3 colB; uniform vec3 fogCol; uniform float fogDensity; uniform float uFogMix; uniform float uFogScale;
  varying vec2 vUv; varying vec2 vCell; varying float vT; varying float vAlpha; varying float vSeed; varying float vDist; varying vec3 vWp; varying float vViewZ; varying float vSize; varying float vUp;
  ${fogUniformsGLSL(fog)}
  void main(){
    float a = texture2D(map, (vUv * 0.96 + 0.02 + vCell) * 0.5).a;
    // erode with age: the puff thins from its edges instead of just dimming
    a = smoothstep(vT * 0.22, 1.15, a) * vAlpha;
    if (uSoft > 0.5) {
      float d = texture2D(tDepth, gl_FragCoord.xy / uRes).x;
      float sceneZ = uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
      a *= clamp((sceneZ - vViewZ) / max(vSize * 0.28, 0.25), 0.0, 1.0);
    }
    if (a < 0.003) discard;
    float f = worldFogFactor(fogDensity, vDist, cameraPosition, vWp);
    // dense and darker at the source, pale as it thins; the sky side of every puff is a little lighter
    vec3 c = mix(colA, colB, smoothstep(0.0, 0.3, vT) * (0.75 + 0.25 * vSeed));
    c *= mix(0.84, 1.1, clamp(vUp, 0.0, 1.0));
    c = mix(c, fogCol * 1.03, clamp(f * uFogScale + uFogMix, 0.0, 1.0));
    a *= 1.0 - f * 0.4 * uFogScale;
    gl_FragColor = vec4(c * a, a); // premultiplied: no dark fringes where puffs overlap
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

function instancedQuads(list) {
  const n = list.length;
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index;
  geo.setAttribute('position', quad.attributes.position);
  geo.setAttribute('uv', quad.attributes.uv);
  const origin = new Float32Array(n * 3), seed = new Float32Array(n * 4), params = new Float32Array(n * 4), misc = new Float32Array(n * 4);
  list.forEach((p, i) => {
    origin.set(p.origin, i * 3);
    seed.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4);
    params.set([p.life, p.size0, p.size1, p.rise], i * 4);
    misc.set([p.spread, p.wind, p.turb, p.alpha], i * 4);
  });
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origin, 3));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  geo.setAttribute('aMisc', new THREE.InstancedBufferAttribute(misc, 4));
  geo.instanceCount = n;
  return geo;
}

const motionUniforms = (wrap) => ({
  uTime: wind.uniforms.uTime,
  uWind: wind.uniforms.uWind,
  uWindMean: { value: windMean },
  uBox: { value: wrap ? new THREE.Vector3(...wrap) : new THREE.Vector3(1, 1, 1) },
  uWrap: { value: wrap ? 1 : 0 },
});

export function makeSystem(list, { mode, colA, colB, wrap = null, order = 5 }) {
  const additive = mode === 'glow';
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG(mode, ATMOS.fog),
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { colA: { value: colA }, colB: { value: colB }, fogCol: { value: new THREE.Color(ATMOS.fog.color) }, fogDensity: { value: ATMOS.fog.density }, ...motionUniforms(wrap) },
  });
  const mesh = new THREE.Mesh(instancedQuads(list), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  mesh.userData.noAO = true;
  mesh.name = `Particles:${mode}`;
  return mesh;
}

function makeSmoke(list, { name, map, colA, colB, order, fogMix = 0, fogScale = 0.75 }) {
  const mat = new THREE.ShaderMaterial({
    vertexShader: SMOKE_VERT,
    fragmentShader: SMOKE_FRAG(ATMOS.fog),
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    fog: false,
    blending: THREE.NormalBlending,
    uniforms: {
      map: { value: map },
      colA: { value: colA },
      colB: { value: colB },
      fogCol: { value: new THREE.Color(ATMOS.fog.color) },
      fogDensity: { value: ATMOS.fog.density },
      uFogMix: { value: fogMix },
      uFogScale: { value: fogScale },
      ...softDepth,
      ...motionUniforms(null),
    },
  });
  const mesh = new THREE.Mesh(instancedQuads(list), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  mesh.userData.noAO = true;
  mesh.name = `Particles:${name}`;
  return mesh;
}

// ---------------------------------------------------------------- flames
const FLAME_VERT = `
  attribute vec3 aOrigin; attribute vec4 aFlame; // width, height, seed, lean
  uniform vec3 uWind;
  varying vec2 vUv; varying float vSeed; varying float vDist; varying vec3 vWp;
  void main(){
    // billboard about the Y axis; the tip leans with the wind
    vec3 toCam = cameraPosition - aOrigin; toCam.y = 0.0; toCam = normalize(toCam);
    vec3 right = vec3(toCam.z, 0.0, -toCam.x);
    float y = position.y + 0.5;
    vec3 p = aOrigin + right * position.x * aFlame.x + vec3(0.0, y * aFlame.y, 0.0);
    p.xz += uWind.xz * 0.07 * aFlame.w * y * y * aFlame.y;
    vec4 mv = viewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    vUv = uv; vSeed = aFlame.z; vDist = length(mv.xyz); vWp = p;
  }`;
const FLAME_FRAG = (fog) => `
  uniform float uTime; uniform float fogDensity;
  varying vec2 vUv; varying float vSeed; varying float vDist; varying vec3 vWp;
  ${fogUniformsGLSL(fog)}
  float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y); }
  float fbm(vec2 p){ return vn(p) * 0.55 + vn(p * 2.1 + 3.7) * 0.3 + vn(p * 4.3 + 9.1) * 0.15; }
  void main(){
    float y = vUv.y;
    float x = (vUv.x - 0.5) * 2.0;
    float t = uTime * 1.9 + vSeed * 31.0;
    // the tongues: sideways wobble that grows with height, a body that tapers, noise that licks upward
    x += (fbm(vec2(vSeed * 9.0 + y * 2.2, t * 0.9)) - 0.5) * 0.9 * y;
    float n = fbm(vec2(x * 2.6 + vSeed * 5.0, y * 2.4 - t * 1.25));
    float n2 = vn(vec2(x * 6.0 - vSeed * 3.0, y * 5.0 - t * 2.3));
    float width = 0.62 * pow(1.0 - y, 0.75) + 0.05;
    float body = 1.0 - smoothstep(0.0, 1.0, abs(x) / width);
    float v = body * (1.25 - y * 0.9) + (n - 0.5) * 1.25 * (0.25 + y) + (n2 - 0.5) * 0.3 * y - y * 0.25;
    v *= smoothstep(0.0, 0.07, y) * (1.0 - smoothstep(0.82, 1.0, y));
    float edge = smoothstep(0.16, 0.36, v);
    float mid = smoothstep(0.36, 0.62, v);
    float core = smoothstep(0.62, 0.95, v);
    vec3 c = vec3(0.7, 0.09, 0.012) * 0.7 * edge;
    // lighting pass: three additive sheets overlap, so the core is kept under ~5 in total: orange-yellow, not flat white
    c = mix(c, vec3(1.0, 0.34, 0.045) * 0.8, mid);
    c = mix(c, vec3(1.0, 0.6, 0.18) * 0.85, core); // fix round: three sheets add up to ~2.5 at the core (was ~4: a flat white-yellow tongue)
    float f = worldFogFactor(fogDensity, vDist, cameraPosition, vWp);
    // a sheet the camera stands in (or looks down along) would smear across the frame: fade it out up close
    gl_FragColor = vec4(c * (1.0 - f) * (0.85 + 0.15 * sin(t * 6.0)) * smoothstep(1.3, 3.2, vDist), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export function makeFlames(fires) {
  // three sheets per fire: the main body and two smaller side tongues
  const sheets = [];
  for (const f of fires) {
    const s = f.size;
    sheets.push([f.pos[0], f.pos[1] - 0.1, f.pos[2], 1.1 * s, 1.45 * s, Math.random(), 1]);
    sheets.push([f.pos[0] + 0.2 * s, f.pos[1] - 0.1, f.pos[2] - 0.12 * s, 0.7 * s, 0.95 * s, Math.random(), 1.4]);
    sheets.push([f.pos[0] - 0.22 * s, f.pos[1] - 0.1, f.pos[2] + 0.14 * s, 0.65 * s, 0.8 * s, Math.random(), 1.2]);
  }
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1, 1, 4);
  geo.index = quad.index;
  geo.setAttribute('position', quad.attributes.position);
  geo.setAttribute('uv', quad.attributes.uv);
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(new Float32Array(sheets.flatMap((s) => s.slice(0, 3))), 3));
  geo.setAttribute('aFlame', new THREE.InstancedBufferAttribute(new Float32Array(sheets.flatMap((s) => s.slice(3))), 4));
  geo.instanceCount = sheets.length;
  const mat = new THREE.ShaderMaterial({
    vertexShader: FLAME_VERT,
    fragmentShader: FLAME_FRAG(ATMOS.fog),
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: wind.uniforms.uTime, uWind: wind.uniforms.uWind, fogDensity: { value: ATMOS.fog.density } },
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 7;
  mesh.userData.noAO = true;
  mesh.name = 'Particles:flames';
  return mesh;
}

/** Warm pools on the ground under the fires (additive decals; the point lights do the props). */
function makeFirePools(fires, uFlicker) {
  const lc = ATMOS.light;
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  geo.index = quad.index;
  geo.setAttribute('position', quad.attributes.position);
  geo.setAttribute('uv', quad.attributes.uv);
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(new Float32Array(fires.flatMap((f) => [f.pos[0], 0.04, f.pos[2], (lc.poolRadius ?? 4.2) * 2 * f.size])), 4));
  geo.instanceCount = fires.length;
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: { col: { value: new THREE.Color(lc.fireColor).multiplyScalar(lc.poolIntensity ?? 0.5) }, uTime: wind.uniforms.uTime, uFlicker },
    vertexShader: `attribute vec4 aOrigin; varying vec2 vUv; varying float vPh;
      void main(){ vUv = uv; vPh = aOrigin.x * 1.7 + aOrigin.z; gl_Position = projectionMatrix * viewMatrix * vec4(aOrigin.xyz + position * aOrigin.w, 1.0); }`,
    fragmentShader: `uniform vec3 col; uniform float uTime; varying vec2 vUv; varying float vPh;
      void main(){
        float r = length(vUv - 0.5) * 2.0;
        float a = pow(max(1.0 - r, 0.0), 2.4);
        float fl = 0.78 + 0.14 * sin(uTime * 11.3 + vPh) + 0.08 * sin(uTime * 23.7 + vPh * 1.7);
        gl_FragColor = vec4(col * a * fl, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.userData.noAO = true;
  mesh.name = 'Particles:firePools';
  return mesh;
}

export function createParticles(scene) {
  const pc = ATMOS.particles;
  const R = Math.random;
  const group = new THREE.Group();
  group.name = 'Particles';
  const atlas = smokeAtlas();
  const pale = new THREE.Color(pc.smokeColor);
  const dark = new THREE.Color(pc.smokeDark);

  // ---- tall columns in the distance (drawn first: they sit behind everything else that is see-through)
  const columns = [];
  for (const c of SMOKE_COLUMNS) {
    for (let i = 0; i < pc.smokePerColumn; i++) {
      const life = 55 + R() * 30;
      columns.push({ origin: c.pos, life, size0: c.size * 0.7, size1: c.size * (2.0 + R() * 1.2), rise: (c.height / life) * (0.8 + R() * 0.4), spread: c.size * 0.22, wind: 0.15, turb: c.size * 0.06, alpha: 0.75 + R() * 0.2 });
    }
  }
  group.add(makeSmoke(columns, { name: 'smokeColumns', map: atlas, colA: dark.clone().multiplyScalar(0.7), colB: pale.clone().multiplyScalar(0.55), order: 3, fogMix: 0.0, fogScale: 0.5 }));

  // ---- big soft plumes behind the gatehouse and the walls
  const plumes = [];
  for (const c of SMOKE_PLUMES) {
    for (let i = 0; i < pc.smokePerPlume; i++) {
      const life = 24 + R() * 16;
      plumes.push({ origin: c.pos, life, size0: c.size * 0.6, size1: c.size * (1.9 + R() * 1.1), rise: (c.height / life) * (0.75 + R() * 0.5), spread: c.size * 0.2, wind: 0.24, turb: c.size * 0.08, alpha: (0.6 + R() * 0.25) * c.alpha });
    }
  }
  group.add(makeSmoke(plumes, { name: 'smokePlumes', map: atlas, colA: dark.clone().multiplyScalar(0.5), colB: pale.clone().multiplyScalar(0.52), order: 4, fogScale: 0.4 }));

  // ---- low drifting ground smoke / mist
  const mist = [];
  for (const m of MIST) {
    const [x0, x1, y, z0, z1] = m.box;
    for (let i = 0; i < m.count; i++) {
      mist.push({ origin: [x0 + R() * (x1 - x0), y + (R() - 0.5) * m.size * 0.25, z0 + R() * (z1 - z0)], life: 22 + R() * 16, size0: m.size * (0.7 + R() * 0.3), size1: m.size * (1.4 + R() * 0.8), rise: 0.02 + R() * 0.05, spread: 0, wind: 0.2, turb: 0.3, alpha: m.alpha * (0.22 + R() * 0.14) });
    }
  }
  group.add(makeSmoke(mist, { name: 'mist', map: atlas, colA: pale.clone().multiplyScalar(1.02), colB: pale.clone().multiplyScalar(1.06), order: 4, fogMix: 0.3 }));

  // ---- thin smoke from every campfire
  const fireSmoke = [];
  for (const f of FIRES) {
    for (let i = 0; i < pc.smokePerFire; i++) fireSmoke.push({ origin: [f.pos[0], f.pos[1] + 0.7 * f.size, f.pos[2]], life: 9 + R() * 6, size0: 0.45 * f.size, size1: (3.4 + R() * 2.2) * f.size, rise: 1.1 + R() * 0.6, spread: 0.15, wind: 0.36, turb: 0.22, alpha: 0.13 + R() * 0.08 });
  }
  group.add(makeSmoke(fireSmoke, { name: 'fireSmoke', map: atlas, colA: dark.clone().multiplyScalar(0.7), colB: pale.clone().multiplyScalar(0.72), order: 5 }));

  // ---- fires: flame sheets, ground pools, embers (HDR: the bloom picks them up), glowing coal beds
  const flameFires = FIRES.filter((f) => f.flame);
  group.add(makeFirePools(flameFires, wind.uniforms.uGust));
  group.add(makeFlames(flameFires.filter((f) => !f.checkpoint))); // the checkpoint brazier's flame is its own mesh (hall.js): it can be put out
  const glow = [];
  const ember = new THREE.Color(pc.emberColor);
  for (const f of FIRES) {
    for (let i = 0; i < pc.embersPerFire; i++) glow.push({ origin: [f.pos[0], f.pos[1] + 0.2, f.pos[2]], life: 2.6 + R() * 3.6, size0: 0.022 + R() * 0.026, size1: 0.008, rise: 1.0 + R() * 1.5, spread: 0.4 * f.size, wind: 0.7, turb: 0.22 + R() * 0.3, alpha: 1 });
    for (let i = 0; i < 7; i++) glow.push({ origin: [f.pos[0], f.pos[1] - 0.05, f.pos[2]], life: 1.2 + R() * 1.5, size0: 0.3 * f.size, size1: 0.3 * f.size, rise: 0, spread: 0.3 * f.size, wind: 0, turb: 0.0, alpha: 0.07 });
  }
  for (const e of EMBER_FIELDS) {
    for (let i = 0; i < pc.embersPerField; i++) glow.push({ origin: e.pos, life: 4 + R() * 5, size0: 0.02 + R() * 0.022, size1: 0.008, rise: 0.5 + R() * 0.9, spread: e.radius, wind: 0.8, turb: 0.3 + R() * 0.3, alpha: 1 });
  }
  group.add(makeSystem(glow, { mode: 'glow', colA: ember.clone().multiplyScalar(pc.emberGain ?? 14), colB: new THREE.Color(0xff2a08).multiplyScalar(5), order: 8 }));

  // ---- wind-borne embers and ash across the whole view, and pale dust motes: boxes wrapped around the camera
  const drift = [];
  for (let i = 0; i < (pc.driftEmbers ?? 240); i++) drift.push({ origin: [R() * 46, R() * 13, R() * 46], life: 9 + R() * 8, size0: 0.018 + R() * 0.02, size1: 0.01, rise: 0.25 + R() * 0.5, spread: 0, wind: 1.0, turb: 0.5, alpha: 1 });
  group.add(makeSystem(drift, { mode: 'glow', colA: ember.clone().multiplyScalar((pc.emberGain ?? 14) * 0.8), colB: new THREE.Color(0xff3a10).multiplyScalar(3.5), wrap: [46, 13, 46], order: 8 }));
  const dust = [];
  for (let i = 0; i < pc.dust; i++) dust.push({ origin: [R() * 24, R() * 9, R() * 24], life: 14 + R() * 10, size0: 0.012 + R() * 0.02, size1: 0.02, rise: 0.02, spread: 0, wind: 0.5, turb: 0.25, alpha: 0.3 + R() * 0.3 });
  group.add(makeSystem(dust, { mode: 'dust', colA: new THREE.Color(0xc9cdc4), colB: new THREE.Color(0xc9cdc4), wrap: [24, 9, 24], order: 6 }));

  scene.add(group);
  return group;
}

/**
 * Warm flickering point lights at the fires: a POOL of `max` lights handed to the fires nearest the knight, so the
 * hall's braziers cost nothing while he is on the causeway and the camp fires cost nothing in the hall (every extra
 * light is paid for by every lit pixel). A light fades out with distance before it can be re-assigned, so nothing pops.
 */
export function createFireLights(scene, max = 7) {
  const lc = ATMOS.light;
  const fires = FIRES.filter((f) => f.light).map((f, i) => ({ f, ph: i * 2.3, on: 1, gain: 1, light: null, d: 0 }));
  const lights = Array.from({ length: Math.min(max, fires.length) }, () => {
    const l = new THREE.PointLight(lc.fireColor, 0, lc.fireDistance, 2);
    l.userData.fire = null;
    scene.add(l);
    return l;
  });
  let next = 0;
  const assign = (focus) => {
    for (const s of fires) s.d = Math.sqrt((s.f.pos[0] - focus.x) * (s.f.pos[0] - focus.x) + (s.f.pos[2] - focus.z) * (s.f.pos[2] - focus.z));
    const want = [...fires].sort((a, b) => a.d - b.d).slice(0, lights.length);
    for (const l of lights) if (l.userData.fire && !want.includes(l.userData.fire)) (l.userData.fire.light = null), (l.userData.fire = null);
    for (const s of want) {
      if (s.light) continue;
      const l = lights.find((x) => !x.userData.fire);
      if (!l) break;
      l.userData.fire = s;
      s.light = l;
      l.position.set(s.f.pos[0], s.f.pos[1] + (s.f.brazier ? 0.55 : 0.9), s.f.pos[2]);
      l.distance = s.f.brazier ? lc.brazierDistance ?? 17 : lc.fireDistance;
    }
  };
  return {
    lights,
    fires,
    /** Switch one fire's light (and soot) on or off, e.g. the checkpoint brazier. */
    setOn(fire, on) {
      const s = fires.find((x) => x.f === fire);
      if (s) s.on = on ? 1 : 0;
    },
    update(t, focus, dt = 0) {
      if (focus && (t >= next || t < next - 1)) {
        assign(focus);
        next = t + 0.35;
      }
      for (const l of lights) {
        const s = l.userData.fire;
        if (!s) {
          l.intensity = 0;
          continue;
        }
        s.gain += (s.on - s.gain) * Math.min(1, dt * 2.5 || 1);
        const p = s.ph;
        const n = 0.74 + 0.15 * Math.sin(t * 11.3 + p) + 0.09 * Math.sin(t * 23.7 + p * 1.7) + 0.07 * Math.sin(t * 5.1 + p * 0.3);
        const d = focus ? Math.sqrt((s.f.pos[0] - focus.x) * (s.f.pos[0] - focus.x) + (s.f.pos[2] - focus.z) * (s.f.pos[2] - focus.z)) : 0;
        const fade = 1 - Math.min(Math.max((d - 26) / 8, 0), 1);
        l.intensity = (s.f.brazier ? lc.brazierIntensity ?? lc.fireIntensity : lc.fireIntensity) * s.f.size * n * fade * s.gain;
        l.position.y = s.f.pos[1] + (s.f.brazier ? 0.55 : 0.9) + 0.05 * Math.sin(t * 17 + p);
      }
    },
  };
}
