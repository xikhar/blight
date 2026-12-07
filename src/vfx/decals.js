// Pooled ground decals: one instanced draw call, every look procedural in one fragment shader.
//   CRACK     radial cracks with an emissive core that cools              p1 = heat 0..1
//   SCORCH    soot blotch with a fading ember glow                         p1 = glow 0..1
//   SHOCK     expanding annulus: HDR leading edge, dusty band behind       k = radius fraction
//   RING      boss-centred danger ring: edge + a fill that grows to it     k = fill fraction
//   TARGET    landing marker: an outer ring that tightens onto the edge    k = progress
//   LANE      rectangle from the origin along +Z                            k = fill fraction
//   CONE      wedge from the origin along +Z                                p1 = half angle (rad)
//   FIRE      flickering burning-ground glow                                p1 = intensity
//   GLOW      plain soft additive disc (fire pools, flashes on the floor)
// Premultiplied output: rgb = additive light + dark * alpha, so soot and glow share the draw call.
import * as THREE from 'three';

export const CRACK = 0, SCORCH = 1, SHOCK = 2, RING = 3, TARGET = 4, LANE = 5, CONE = 6, FIRE = 7, GLOW = 8;

const VERT = `
  attribute vec4 aA; attribute vec4 aB; attribute vec4 aC; attribute vec4 aD;
  varying vec2 vUv; varying vec4 vCol; varying vec4 vD; varying float vType; varying float vSeed; varying float vViewZ; varying vec2 vSize;
  void main(){
    float c = cos(aA.w), s = sin(aA.w);
    vec2 q = position.xz * aB.xy;
    vec3 wp = vec3(aA.x + c * q.x + s * q.y, aA.y, aA.z - s * q.x + c * q.y);
    vUv = position.xz * 2.0; // -1..1
    vCol = aC; vD = aD; vType = aB.z; vSeed = aB.w; vSize = aB.xy;
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    vViewZ = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = `
  uniform sampler2D tNoise; uniform sampler2D tCrack; uniform float uTime; uniform vec3 uFogColor; uniform float uFogDensity;
  varying vec2 vUv; varying vec4 vCol; varying vec4 vD; varying float vType; varying float vSeed; varying float vViewZ; varying vec2 vSize;
  void main(){
    float r = length(vUv);
    float ang = atan(vUv.x, vUv.y);
    vec2 nuv = vUv * 0.5 * max(vSize.x, vSize.y) * 0.22 + vSeed;
    vec3 n = texture2D(tNoise, nuv).rgb;
    float k = vD.x, p1 = vD.y;
    vec3 add = vec3(0.0); float a = 0.0; vec3 dark = vec3(0.012, 0.011, 0.01);
    float edge = smoothstep(1.0, 0.9, r);
    if (vType < 0.5) { // crack
      vec3 ck = texture2D(tCrack, vUv * 0.5 + 0.5).rgb;
      float line = max(ck.r, ck.g * 0.6);
      float reach = smoothstep(k * 1.25, k * 1.25 - 0.3, r); // spreads outward as k goes 0 -> 1
      a = clamp(line * 1.6 + ck.b * ck.b * 0.42 * (0.5 + n.r), 0.0, 0.95) * reach * edge * vCol.a;
      float heat = p1 * (0.55 + 0.45 * n.g) * smoothstep(1.0, 0.0, r * 1.15);
      add = vCol.rgb * line * heat * reach * edge * vCol.a + vCol.rgb * 0.12 * ck.b * ck.b * heat * vCol.a;
    } else if (vType < 1.5) { // scorch
      float m = smoothstep(1.0, 0.25, r + (n.r - 0.5) * 0.7);
      a = m * (0.55 + 0.4 * n.g) * vCol.a;
      float emb = smoothstep(0.62, 0.9, n.b * 0.6 + n.g * 0.6) * m;
      add = vCol.rgb * emb * p1 * (0.6 + 0.4 * sin(uTime * 5.0 + n.r * 20.0)) * vCol.a;
    } else if (vType < 2.5) { // shock ring
      float rr = r + (n.r - 0.5) * 0.08;
      float lead = exp(-pow((rr - k) / 0.035, 2.0));
      float trail = smoothstep(k - 0.3, k, rr) * smoothstep(k + 0.02, k, rr);
      float fade = (1.0 - k) * (1.0 - k);
      add = vCol.rgb * lead * fade * (0.6 + 0.8 * n.g) * vCol.a;
      a = trail * 0.38 * fade * (0.4 + n.r) * vCol.a;
      dark = vec3(0.35, 0.33, 0.3);
    } else if (vType < 3.5) { // danger ring
      float e = exp(-pow((r - 0.965) / 0.022, 2.0));
      float fill = smoothstep(k, k - 0.05, r) * (0.05 + 0.14 * k) * (0.5 + 0.8 * n.r);
      float front = exp(-pow((r - k) / 0.03, 2.0)) * 0.5;
      add = vCol.rgb * (e * (0.7 + 0.5 * k) + fill + front) * vCol.a * (0.85 + 0.15 * sin(uTime * 14.0));
    } else if (vType < 4.5) { // target marker
      float outer = mix(1.0, 0.62, k);
      float ring = exp(-pow((r - outer) / 0.02, 2.0));
      float inner = exp(-pow((r - 0.6) / 0.016, 2.0));
      float ticks = smoothstep(0.75, 0.95, sin(ang * 6.0 + uTime * 1.5)) * smoothstep(0.62, 0.66, r) * smoothstep(outer + 0.02, outer - 0.02, r);
      float fill = smoothstep(0.6, 0.5, r) * (0.025 + 0.13 * k * k) * (0.5 + 0.8 * n.r);
      add = vCol.rgb * (ring * 1.0 + inner * (0.35 + 0.65 * k) + ticks * 0.3 + fill) * vCol.a * (0.8 + 0.2 * sin(uTime * (8.0 + 16.0 * k)));
    } else if (vType < 5.5) { // lane
      float along = vUv.y * 0.5 + 0.5, across = abs(vUv.x);
      float side = exp(-pow((across - 0.96) / 0.03, 2.0));
      float fill = smoothstep(k, k - 0.04, along) * (0.1 + 0.22 * k) * smoothstep(1.0, 0.8, across) * (0.6 + 0.6 * n.r);
      float front = exp(-pow((along - k) / 0.015, 2.0)) * smoothstep(1.0, 0.9, across) * 0.6;
      add = vCol.rgb * (side * 0.7 + fill + front) * smoothstep(1.0, 0.97, along) * smoothstep(0.0, 0.03, along) * vCol.a;
    } else if (vType < 6.5) { // cone (apex at the centre, opening along +Z)
      float inside = smoothstep(p1, p1 - 0.05, abs(ang));
      float rim = exp(-pow((abs(ang) - p1 + 0.03) / 0.03, 2.0)) * smoothstep(0.05, 0.2, r);
      float fill = smoothstep(k, k - 0.08, r) * (0.1 + 0.25 * k) * (0.5 + 0.8 * n.r);
      add = vCol.rgb * (inside * fill + rim * 0.6 * edge + inside * exp(-pow((r - 0.96) / 0.025, 2.0)) * 0.7) * edge * vCol.a;
    } else if (vType < 7.5) { // burning ground
      vec3 n2 = texture2D(tNoise, nuv * 1.7 + vec2(0.0, -uTime * 0.25)).rgb;
      float m = smoothstep(1.0, 0.1, r + (n.r - 0.5) * 0.5);
      float fl = 0.6 + 0.4 * sin(uTime * 11.0 + vSeed * 30.0) * sin(uTime * 7.3);
      add = vCol.rgb * m * (0.35 + 1.4 * smoothstep(0.45, 0.8, n2.g)) * fl * p1 * vCol.a;
      a = m * 0.6 * vCol.a;
    } else { // glow
      add = vCol.rgb * pow(max(1.0 - r, 0.0), 2.0) * vCol.a;
    }
    float fog = 1.0 - exp(-uFogDensity * uFogDensity * vViewZ * vViewZ);
    gl_FragColor = vec4(add * (1.0 - fog) + mix(dark, uFogColor, fog) * a, a);
  }`;

export class Decals {
  constructor({ cap = 48, noise, crack }) {
    this.cap = cap;
    this.slots = Array.from({ length: cap }, () => ({ on: false, type: 0, t: 0, dur: 1, x: 0, y: 0, z: 0, rot: 0, sx: 1, sz: 1, r: 1, g: 1, b: 1, a: 1, k: 0, p1: 0, seed: 0, fadeIn: 0.05, fadeOut: 0.3, grow: 0, follow: null, hold: false, mode: 0, user: 0 }));
    this.next = 0;
    this.time = 0;
    const g = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1); quad.rotateX(-Math.PI / 2);
    g.index = quad.index; g.setAttribute('position', quad.attributes.position);
    const mk = () => new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aA = mk(); this.aB = mk(); this.aC = mk(); this.aD = mk();
    g.setAttribute('aA', this.aA); g.setAttribute('aB', this.aB); g.setAttribute('aC', this.aC); g.setAttribute('aD', this.aD);
    g.instanceCount = 0;
    this.geo = g;
    this.material = new THREE.ShaderMaterial({
      uniforms: { tNoise: { value: noise }, tCrack: { value: crack }, uTime: { value: 0 }, uFogColor: { value: new THREE.Color(0x5f747c) }, uFogDensity: { value: 0.011 } },
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: true,
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.name = 'VfxDecals'; this.mesh.userData.noAO = true;
  }
  /** Returns the slot (a plain pooled object the caller may keep steering: k, p1, x, z, rot, hold). */
  add(type, x, z, size, dur, r, g, b, a = 1) {
    let s = null;
    for (let i = 0; i < this.cap; i++) { const c = this.slots[(this.next + i) % this.cap]; if (!c.on) { s = c; this.next = (this.next + i + 1) % this.cap; break; } }
    if (!s) { s = this.slots[this.next]; this.next = (this.next + 1) % this.cap; } // full: recycle
    s.on = true; s.type = type; s.t = 0; s.dur = dur; s.x = x; s.y = 0.03; s.z = z; s.rot = Math.random() * 6.283; s.sx = s.sz = size;
    s.r = r; s.g = g; s.b = b; s.a = a; s.k = 0; s.p1 = 1; s.seed = Math.random(); s.fadeIn = 0.05; s.fadeOut = Math.min(0.4, dur * 0.3); s.follow = null; s.hold = false; s.mode = 0; s.user = 0; s.serial = (s.serial || 0) + 1;
    return s;
  }
  kill(s, fade = 0.25) { if (s && s.on) { s.hold = false; s.dur = Math.min(s.dur, s.t + fade); s.fadeOut = fade; } }
  clear() { for (const s of this.slots) s.on = false; }
  update(dt, scene) {
    this.time += dt;
    const u = this.material.uniforms;
    u.uTime.value = this.time % 1000;
    if (scene?.fog) { u.uFogColor.value.copy(scene.fog.color); u.uFogDensity.value = scene.fog.density; }
    const A = this.aA.array, B = this.aB.array, C = this.aC.array, D = this.aD.array;
    let n = 0;
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[i];
      if (!s.on) continue;
      s.t += dt;
      if (s.hold && s.t > s.dur - s.fadeOut - 0.05) s.t = s.dur - s.fadeOut - 0.05; // held open until kill()
      if (s.t >= s.dur) { s.on = false; continue; }
      if (s.follow) { s.x = s.follow.x; s.z = s.follow.z; }
      const kk = s.t / s.dur;
      // per-type progress
      if (s.mode === 1) s.k = kk; // linear 0 -> 1 over the life (telegraphs, target markers)
      else if (s.mode === 2) s.k = 1 - (1 - kk) * (1 - kk) * (1 - kk); // ease-out (shock rings)
      else if (s.mode === 3) { s.k = Math.min(s.t / 0.25, 1); s.p1 = Math.max(1 - s.t / Math.max(s.user, 0.1), 0) ** 2; } // cracks: spread fast, cool over `user` s
      else if (s.mode === 4) s.p1 = Math.max(1 - s.t / Math.max(s.user, 0.1), 0); // scorch glow dies over `user` s
      const fade = Math.min(s.t / Math.max(s.fadeIn, 1e-3), 1) * Math.min((s.dur - s.t) / Math.max(s.fadeOut, 1e-3), 1);
      const q = n * 4;
      A[q] = s.x; A[q + 1] = s.y + i * 0.0012; A[q + 2] = s.z; A[q + 3] = s.rot;
      B[q] = s.sx; B[q + 1] = s.sz; B[q + 2] = s.type; B[q + 3] = s.seed;
      C[q] = s.r; C[q + 1] = s.g; C[q + 2] = s.b; C[q + 3] = s.a * fade;
      D[q] = s.k; D[q + 1] = s.p1; D[q + 2] = 0; D[q + 3] = 0;
      n++;
    }
    if (n > 0 || this.geo.instanceCount > 0) { this.aA.needsUpdate = this.aB.needsUpdate = this.aC.needsUpdate = this.aD.needsUpdate = true; }
    this.geo.instanceCount = n;
  }
}
