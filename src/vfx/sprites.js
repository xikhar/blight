// Pooled, event-spawned billboard particles: one instanced draw call per system, CPU-integrated in one Float32Array
// (no per-frame allocations), premultiplied blending so normal-blended smoke and additive fire share the draw call.
//   modes   0 smoke (normal blend)   1 additive   2 additive, cooling white -> yellow -> orange -> red (sparks)
//           3 fire puff: additive and hot at birth, ends as dark smoke
//   preset  { frame, mode, drag, grav, bounce, stretch, grow, fadeIn, spin }   (stretch: seconds of velocity the quad
//           is stretched along in view space; bounce: restitution on the floor, 0 = no floor)
import * as THREE from 'three';

const S = 24; // floats per particle
const PX = 0, PY = 1, PZ = 2, VX = 3, VY = 4, VZ = 5, AGE = 6, LIFE = 7, S0 = 8, S1 = 9, ROT = 10, RV = 11, CR = 12, CG = 13, CB = 14, CA = 15, DRAG = 16, GRAV = 17, BNC = 18, FRAME = 19, STR = 20, MODE = 21, FI = 22, FLOOR = 23;

const VERT = `
  attribute vec4 aA; attribute vec4 aB; attribute vec4 aC; attribute vec4 aD;
  varying vec2 vUv; varying vec4 vCol; varying float vViewZ; varying float vK; varying float vMode;
  void main(){
    vec4 mv = viewMatrix * vec4(aA.xyz, 1.0);
    vec2 corner = position.xy;
    float size = aA.w;
    vec2 off;
    if (aD.y > 0.0) {
      vec3 vv = (viewMatrix * vec4(aB.xyz, 0.0)).xyz;
      float sp = length(vv.xy);
      vec2 dir = sp > 1e-4 ? vv.xy / sp : vec2(0.0, 1.0);
      float len = max(size, sp * aD.y);
      off = dir * corner.y * len + vec2(-dir.y, dir.x) * corner.x * size;
    } else {
      float c = cos(aB.w), s = sin(aB.w);
      off = vec2(c * corner.x - s * corner.y, s * corner.x + c * corner.y) * size;
    }
    mv.xy += off;
    vViewZ = -mv.z;
    vUv = (uv + vec2(mod(aD.x, 2.0), 1.0 - floor(aD.x * 0.5))) * 0.5;
    vCol = aC;
    vMode = floor(aD.w + 0.001);
    float fi = aD.w - vMode;
    vK = aD.z;
    float fin = smoothstep(0.0, max(fi, 0.001), aD.z);
    vCol.a *= fin;
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = `
  uniform sampler2D map; uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uNearFar; uniform float uSoft; uniform float uFade;
  uniform vec3 uFogColor; uniform float uFogDensity;
  varying vec2 vUv; varying vec4 vCol; varying float vViewZ; varying float vK; varying float vMode;
  void main(){
    float t = texture2D(map, vUv).a;
    float soft = 1.0;
    if (uSoft > 0.5) {
      float d = texture2D(tDepth, gl_FragCoord.xy / uRes).x;
      float sceneZ = uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
      soft = clamp((sceneZ - vViewZ) / uFade, 0.0, 1.0);
    }
    soft *= clamp((vViewZ - 0.25) * 2.0, 0.0, 1.0); // never a hard card in the lens
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * vViewZ * vViewZ);
    float k = vK, inv = 1.0 - k;
    vec3 rgb; float a;
    if (vMode < 0.5) { a = t * vCol.a * pow(inv, 1.3) * soft; rgb = mix(vCol.rgb, uFogColor, fog) * a; }
    else if (vMode < 1.5) { a = 0.0; rgb = vCol.rgb * (vCol.a * t * pow(inv, 1.5) * soft * (1.0 - fog)); }
    else if (vMode < 2.5) { float h = 1.0 - k * k; a = 0.0; rgb = vCol.rgb * vec3(h, h * h, h * h * h) * (vCol.a * t * soft * (1.0 - fog)); }
    else {
      float hot = pow(inv, 2.2);
      vec3 fire = vCol.rgb * vec3(1.0, 0.35 + 0.65 * hot, hot * hot) * hot;
      a = t * vCol.a * smoothstep(0.15, 0.7, k) * inv * 0.55 * soft;
      rgb = fire * (t * vCol.a * soft * (1.0 - fog)) + mix(vec3(0.035, 0.032, 0.03), uFogColor, fog) * a;
    }
    gl_FragColor = vec4(rgb, a);
  }`;

export class Sprites {
  constructor({ cap = 800, map, softDepth, fade = 0.4, order = 6, name = 'VfxSprites', fog }) {
    this.cap = cap;
    this.n = 0;
    this.d = new Float32Array(cap * S);
    this._ov = 0;
    this.floorY = 0.02;
    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.attributes.position);
    geo.setAttribute('uv', quad.attributes.uv);
    this.aA = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aB = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aC = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aD = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aA', this.aA); geo.setAttribute('aB', this.aB); geo.setAttribute('aC', this.aC); geo.setAttribute('aD', this.aD);
    geo.instanceCount = 0;
    this._attrs = [this.aA, this.aB, this.aC, this.aD];
    this.fog = fog;
    this.material = new THREE.ShaderMaterial({
      uniforms: { map: { value: map }, uFade: { value: fade }, uFogColor: { value: new THREE.Color(0x5f747c) }, uFogDensity: { value: 0.011 }, ...softDepth },
      vertexShader: VERT, fragmentShader: FRAG,
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: true, side: THREE.DoubleSide,
    });
    this.material.toneMapped = false;
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.name = name;
    this.mesh.userData.noAO = true;
    this.geo = geo;
  }
  /** One particle. Returns nothing; when the pool is full the oldest-allocated slots are recycled. */
  spawn(P, x, y, z, vx, vy, vz, life, size, r, g, b, a) {
    let i;
    if (this.n < this.cap) i = this.n++;
    else i = this._ov++ % this.cap;
    const d = this.d, o = i * S;
    d[o + PX] = x; d[o + PY] = y; d[o + PZ] = z; d[o + VX] = vx; d[o + VY] = vy; d[o + VZ] = vz;
    d[o + AGE] = 0; d[o + LIFE] = life; d[o + S0] = size; d[o + S1] = size * (P.grow ?? 1);
    d[o + ROT] = P.rot ?? Math.random() * 6.283; d[o + RV] = (Math.random() - 0.5) * 2 * (P.spin ?? 0);
    const gn = P.gain ?? 1;
    d[o + CR] = r * gn; d[o + CG] = g * gn; d[o + CB] = b * gn; d[o + CA] = a;
    d[o + DRAG] = P.drag ?? 0; d[o + GRAV] = P.grav ?? 0; d[o + BNC] = P.bounce ?? 0; d[o + FRAME] = P.frame ?? 0; d[o + STR] = P.stretch ?? 0;
    d[o + MODE] = P.mode ?? 0; d[o + FI] = Math.min(P.fadeIn ?? 0, 0.9); d[o + FLOOR] = this.floorY;
  }
  clear() { this.n = 0; }
  update(dt, scene) {
    const d = this.d, A = this.aA.array, B = this.aB.array, C = this.aC.array, D = this.aD.array;
    if (scene?.fog) { this.material.uniforms.uFogColor.value.copy(scene.fog.color); this.material.uniforms.uFogDensity.value = scene.fog.density; }
    let n = this.n;
    for (let i = 0; i < n; ) {
      const o = i * S;
      const age = (d[o + AGE] += dt);
      if (age >= d[o + LIFE]) { // swap-remove
        n--;
        if (i !== n) d.copyWithin(o, n * S, n * S + S);
        continue;
      }
      if (dt > 0) {
        const drag = Math.exp(-d[o + DRAG] * dt);
        d[o + VX] *= drag; d[o + VZ] *= drag;
        d[o + VY] = d[o + VY] * drag - d[o + GRAV] * dt;
        d[o + PX] += d[o + VX] * dt; d[o + PY] += d[o + VY] * dt; d[o + PZ] += d[o + VZ] * dt;
        const bn = d[o + BNC];
        if (bn > 0 && d[o + PY] < d[o + FLOOR] && d[o + VY] < 0) {
          d[o + PY] = d[o + FLOOR];
          if (d[o + VY] > -0.6) { d[o + VY] = 0; d[o + VX] *= 0.5; d[o + VZ] *= 0.5; d[o + GRAV] = 0; }
          else { d[o + VY] *= -bn; d[o + VX] *= 0.62; d[o + VZ] *= 0.62; }
        }
        d[o + ROT] += d[o + RV] * dt;
      }
      const k = age / d[o + LIFE], e = 1 - (1 - k) * (1 - k), q = i * 4;
      A[q] = d[o + PX]; A[q + 1] = d[o + PY]; A[q + 2] = d[o + PZ]; A[q + 3] = d[o + S0] + (d[o + S1] - d[o + S0]) * e;
      B[q] = d[o + VX]; B[q + 1] = d[o + VY]; B[q + 2] = d[o + VZ]; B[q + 3] = d[o + ROT];
      C[q] = d[o + CR]; C[q + 1] = d[o + CG]; C[q + 2] = d[o + CB]; C[q + 3] = d[o + CA];
      D[q] = d[o + FRAME]; D[q + 1] = d[o + STR]; D[q + 2] = k; D[q + 3] = d[o + MODE] + d[o + FI];
      i++;
    }
    this.n = n;
    if (n > 0 || this.geo.instanceCount > 0) {
      for (let j = 0; j < 4; j++) { const at = this._attrs[j]; at.clearUpdateRanges(); at.addUpdateRange(0, n * 4); at.needsUpdate = true; }
    }
    this.geo.instanceCount = n;
  }
}
