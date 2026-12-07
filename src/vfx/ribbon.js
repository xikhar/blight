// Trail ribbon from two sockets (base, tip): pooled sample ring, Catmull-Rom between samples on base and tip
// separately, pre-allocated DynamicDraw geometry with setDrawRange. UV.x = age (0 new .. 1 dead), UV.y = base -> tip.
// Shader: soft gradient across the blade, scrolling noise streaks, a hot core near the tip, colour = tint, with a
// heat tint (orange-white) mixed in by `heat` for heavy / charged swings. Additive or (smear) normal-blended.
import * as THREE from 'three';

const VERT = 'attribute vec2 aUv; varying vec2 vUv; void main(){ vUv = aUv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }';
const FRAG = `
  uniform sampler2D tNoise; uniform vec3 uTint; uniform vec3 uHeatCol; uniform float uHeat; uniform float uGain; uniform float uTime; uniform float uSmear;
  varying vec2 vUv;
  void main(){
    float u = vUv.x, v = vUv.y;
    float n = texture2D(tNoise, vec2(u * 1.4 - uTime * 0.9, v * 0.9)).r;
    float n2 = texture2D(tNoise, vec2(u * 3.0 - uTime * 1.7, v * 2.5 + 0.3)).g;
    float across = smoothstep(0.0, 0.22, v) * smoothstep(1.0, 0.86, v);
    float life = (1.0 - u) * (1.0 - u);
    float streak = 0.35 + 0.65 * smoothstep(0.25, 0.75, n * 0.6 + n2 * 0.5 + v * 0.25);
    float erode = smoothstep(u * 0.9 - 0.15, u * 0.9 + 0.2, n); // the tail tears into streaks before it is gone
    float edge = pow(v, 16.0) * smoothstep(1.0, 0.93, v) * (1.0 - u) * smoothstep(0.75, 0.0, u); // the bright line the tip draws
    float a = across * life * streak * erode * 0.14;
    vec3 col = mix(uTint, uHeatCol, uHeat * (0.3 + 0.7 * v)) * (a * (1.0 + 2.0 * uHeat) + edge * (0.6 + 0.7 * uHeat)) * uGain;
    if (uSmear > 0.5) { float sa = across * (1.0 - u) * (0.35 + 0.5 * n) * erode * uGain; gl_FragColor = vec4(uTint * sa, sa); }
    else gl_FragColor = vec4(col, 0.0);
  }`;

export class Ribbon {
  constructor({ noise, max = 28, sub = 4, life = 0.16, minStep = 0.02, name = 'VfxRibbon', smear = false, order = 5 }) {
    this.max = max; this.sub = sub; this.life = life; this.minStep2 = minStep * minStep;
    this.buf = new Float32Array(max * 7); // base xyz, tip xyz, age
    this.count = 0;
    this.on = false;
    const verts = ((max - 1) * sub + 1) * 2;
    this.pos = new Float32Array(verts * 3);
    this.uv = new Float32Array(verts * 2);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aUv', new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let i = 0; i < verts / 2 - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    geo.setIndex(idx);
    geo.setDrawRange(0, 0);
    this.geo = geo;
    this.uniforms = { tNoise: { value: noise }, uTint: { value: new THREE.Color(0.75, 0.84, 0.95) }, uHeatCol: { value: new THREE.Color(3.4, 1.5, 0.45) }, uHeat: { value: 0 }, uGain: { value: 1 }, uTime: { value: 0 }, uSmear: { value: smear ? 1 : 0 } };
    this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: true });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = order; this.mesh.name = name; this.mesh.userData.noAO = true;
    this._lx = 1e9; this._ly = 0; this._lz = 0;
  }
  clear() { this.count = 0; this._lx = 1e9; }
  /** Feed the newest socket pair (world space) while the trail window is open. */
  push(bx, by, bz, tx, ty, tz) {
    const dx = tx - this._lx, dy = ty - this._ly, dz = tz - this._lz;
    if (dx * dx + dy * dy + dz * dz < this.minStep2) return;
    this._lx = tx; this._ly = ty; this._lz = tz;
    const b = this.buf;
    if (this.count === this.max) { b.copyWithin(0, 7, this.max * 7); this.count--; }
    const o = this.count * 7;
    b[o] = bx; b[o + 1] = by; b[o + 2] = bz; b[o + 3] = tx; b[o + 4] = ty; b[o + 5] = tz; b[o + 6] = 0;
    this.count++;
  }
  update(dt) {
    const b = this.buf;
    this.uniforms.uTime.value = (this.uniforms.uTime.value + dt) % 100;
    let dead = 0;
    for (let i = 0; i < this.count; i++) { b[i * 7 + 6] += dt; if (b[i * 7 + 6] > this.life) dead = i + 1; }
    if (dead > 0) { b.copyWithin(0, dead * 7, this.count * 7); this.count -= dead; }
    const n = this.count;
    if (n < 2) { if (this.geo.drawRange.count) this.geo.setDrawRange(0, 0); return; }
    const P = this.pos, U = this.uv, sub = this.sub;
    let v = 0;
    for (let i = 0; i < n - 1; i++) {
      const i0 = Math.max(i - 1, 0) * 7, i1 = i * 7, i2 = (i + 1) * 7, i3 = Math.min(i + 2, n - 1) * 7;
      const last = i === n - 2;
      for (let k = 0; k < sub + (last ? 1 : 0); k++) {
        const t = k / sub, t2 = t * t, t3 = t2 * t;
        const w0 = 0.5 * (-t + 2 * t2 - t3), w1 = 0.5 * (2 - 5 * t2 + 3 * t3), w2 = 0.5 * (t + 4 * t2 - 3 * t3), w3 = 0.5 * (-t2 + t3);
        for (let c = 0; c < 6; c++) P[v * 3 + c] = w0 * b[i0 + c] + w1 * b[i1 + c] + w2 * b[i2 + c] + w3 * b[i3 + c];
        const age = (b[i1 + 6] + (b[i2 + 6] - b[i1 + 6]) * t) / this.life;
        U[v * 2] = age; U[v * 2 + 1] = 0; U[v * 2 + 2] = age; U[v * 2 + 3] = 1;
        v += 2;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aUv.needsUpdate = true;
    this.geo.setDrawRange(0, Math.max(v / 2 - 1, 0) * 6);
  }
}
