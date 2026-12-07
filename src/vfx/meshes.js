// Solid / volumetric VFX primitives: instanced debris chunks and arrows (ballistic, pooled), the furnace jet
// (crossed noise sheets), the pooled point lights that stay in the scene at intensity 0.
import * as THREE from 'three';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _e = new THREE.Euler(), _z = new THREE.Vector3(0, 0, 1), _d = new THREE.Vector3();

/** Ballistic rubble: gravity, one or two bounces, then it lies still and shrinks away. */
export class Debris {
  constructor({ cap = 72 }) {
    this.cap = cap;
    const geo = new THREE.IcosahedronGeometry(0.5, 0);
    // knock the vertices about so it is a shard, not a ball
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) { const h = Math.sin(p.getX(i) * 12.9 + p.getY(i) * 78.2 + p.getZ(i) * 37.7) * 43758.5; const k = 0.7 + 0.5 * (h - Math.floor(h)); p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.7, p.getZ(i) * k); }
    geo.computeVertexNormals();
    this.material = new THREE.MeshStandardMaterial({ color: 0x4a4744, roughness: 0.95, metalness: 0, flatShading: true });
    this.mesh = new THREE.InstancedMesh(geo, this.material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; this.mesh.name = 'VfxDebris'; this.mesh.userData.noAO = true; this.mesh.castShadow = false; this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.d = new Float32Array(cap * 14); // pos3 vel3 rot3 rotV3 size life  (age kept in `a`)
    this.a = new Float32Array(cap);
    this.n = 0; this._ov = 0;
  }
  spawn(x, y, z, vx, vy, vz, size, life) {
    const i = this.n < this.cap ? this.n++ : this._ov++ % this.cap, o = i * 14, d = this.d;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = vx; d[o + 4] = vy; d[o + 5] = vz;
    d[o + 6] = Math.random() * 6; d[o + 7] = Math.random() * 6; d[o + 8] = Math.random() * 6;
    d[o + 9] = (Math.random() - 0.5) * 14; d[o + 10] = (Math.random() - 0.5) * 14; d[o + 11] = (Math.random() - 0.5) * 14;
    d[o + 12] = size; d[o + 13] = life; this.a[i] = 0;
  }
  clear() { this.n = 0; this.mesh.count = 0; }
  update(dt) {
    const d = this.d, a = this.a;
    let n = this.n;
    for (let i = 0; i < n; ) {
      const o = i * 14;
      a[i] += dt;
      if (a[i] >= d[o + 13]) { n--; if (i !== n) { d.copyWithin(o, n * 14, n * 14 + 14); a[i] = a[n]; } continue; }
      const floor = d[o + 12] * 0.3;
      if (dt > 0 && !(d[o + 1] <= floor && d[o + 4] === 0)) {
        d[o + 4] -= 16 * dt;
        d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
        d[o + 6] += d[o + 9] * dt; d[o + 7] += d[o + 10] * dt; d[o + 8] += d[o + 11] * dt;
        if (d[o + 1] < floor && d[o + 4] < 0) {
          d[o + 1] = floor;
          if (d[o + 4] > -2.2) { d[o + 3] = d[o + 4] = d[o + 5] = 0; d[o + 9] = d[o + 10] = d[o + 11] = 0; }
          else { d[o + 4] *= -0.32; d[o + 3] *= 0.55; d[o + 5] *= 0.55; d[o + 9] *= 0.5; d[o + 10] *= 0.5; d[o + 11] *= 0.5; }
        }
      }
      const left = d[o + 13] - a[i], s = d[o + 12] * Math.min(left / 0.5, 1);
      _e.set(d[o + 6], d[o + 7], d[o + 8]); _q.setFromEuler(_e);
      _m.compose(_p.set(d[o], d[o + 1], d[o + 2]), _q, _s.set(s, s, s));
      _m.toArray(this.mesh.instanceMatrix.array, i * 16);
      i++;
    }
    this.n = n;
    if (n > 0 || this.mesh.count > 0) this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.count = n;
  }
}

/** Burning arrows: fall on a steep line, stick in the floor at an angle, stay a few seconds. */
export class Arrows {
  constructor({ cap = 48 }) {
    this.cap = cap;
    const shaft = new THREE.CylinderGeometry(0.014, 0.014, 0.82, 5); shaft.rotateX(Math.PI / 2); // along Z, head at +Z
    this.material = new THREE.MeshStandardMaterial({ color: 0x2a211a, roughness: 0.9, emissive: new THREE.Color(0xff5a14), emissiveIntensity: 0.6 });
    this.mesh = new THREE.InstancedMesh(shaft, this.material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; this.mesh.name = 'VfxArrows'; this.mesh.userData.noAO = true; this.mesh.count = 0;
    this.items = Array.from({ length: cap }, () => ({ on: false, t: 0, fly: 1, stay: 3, from: new THREE.Vector3(), to: new THREE.Vector3(), pos: new THREE.Vector3(), q: new THREE.Quaternion(), landed: false }));
    this.next = 0;
  }
  /** from -> to over `fly` seconds, then stuck for `stay`. Returns the item (pos is live: the flame follows it). */
  spawn(from, to, fly, stay) {
    const it = this.items[this.next]; this.next = (this.next + 1) % this.cap;
    it.on = true; it.t = 0; it.fly = Math.max(fly, 0.05); it.stay = stay; it.from.copy(from); it.to.copy(to); it.landed = false;
    _d.subVectors(to, from).normalize(); it.q.setFromUnitVectors(_z, _d);
    it.pos.copy(from);
    return it;
  }
  clear() { for (const it of this.items) it.on = false; this.mesh.count = 0; }
  update(dt, onLand) {
    let n = 0;
    for (let i = 0; i < this.cap; i++) {
      const it = this.items[i];
      if (!it.on) continue;
      it.t += dt;
      if (it.t >= it.fly + it.stay) { it.on = false; continue; }
      const k = Math.min(it.t / it.fly, 1);
      it.pos.lerpVectors(it.from, it.to, k);
      if (k >= 1 && !it.landed) { it.landed = true; onLand?.(it); }
      // the fletched end stands 0.3 m proud of the floor once stuck; it sinks away at the end
      const sink = Math.max(1 - (it.fly + it.stay - it.t) / 0.4, 0) * 0.5;
      _d.set(0, 0, 1).applyQuaternion(it.q);
      _p.copy(it.pos).addScaledVector(_d, -0.32 + sink);
      _m.compose(_p, it.q, _s.set(1, 1, 1)); _m.toArray(this.mesh.instanceMatrix.array, n * 16);
      n++;
    }
    if (n > 0 || this.mesh.count > 0) this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.count = n;
  }
}

const JET_VERT = 'varying vec2 vUv; varying float vViewZ; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewZ = -mv.z; gl_Position = projectionMatrix * mv; }';
const JET_FRAG = `
  uniform sampler2D tNoise; uniform float uTime; uniform float uAmt; uniform float uSeed; uniform vec3 uCore; uniform vec3 uMid; uniform vec3 uEdge;
  uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uNearFar; uniform float uSoft;
  varying vec2 vUv; varying float vViewZ;
  void main(){
    float l = vUv.y;                    // 0 at the mouth .. 1 at the tip
    float x = abs(vUv.x - 0.5) * 2.0;   // 0 on the axis .. 1 at the sheet edge
    float width = mix(0.24, 1.0, pow(l, 0.8));
    float xn = x / width;
    vec2 flow = vec2(vUv.x * 1.3 + uSeed, l * 1.6 - uTime * 2.6);
    float n1 = texture2D(tNoise, flow).r;
    float n2 = texture2D(tNoise, flow * 2.3 + vec2(0.37, -uTime * 1.9)).g;
    float n3 = texture2D(tNoise, flow * 0.6 + vec2(-uTime * 0.31, -uTime * 0.9)).r;
    float body = smoothstep(1.0, 0.15, xn + (n1 - 0.5) * 0.9 + (n2 - 0.5) * 0.45);
    float reach = smoothstep(uAmt, uAmt - 0.35, l + (n3 - 0.5) * 0.35) * smoothstep(0.0, 0.03, l);
    float erode = smoothstep(l * 0.85 - 0.2, l * 0.85 + 0.25, n1 * 0.6 + n2 * 0.55);
    float f = body * reach * erode;
    float hot = f * (1.0 - l * 0.8) * smoothstep(0.9, 0.0, xn);
    vec3 col = mix(uEdge, uMid, smoothstep(0.1, 0.55, f)) ;
    col = mix(col, uCore, smoothstep(0.45, 0.95, hot));
    float soft = 1.0;
    if (uSoft > 0.5) {
      float d = texture2D(tDepth, gl_FragCoord.xy / uRes).x;
      float sceneZ = uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
      soft = clamp((sceneZ - vViewZ) / 0.6, 0.0, 1.0);
    }
    gl_FragColor = vec4(col * f * soft, 0.0);
  }`;

/** The furnace breath: three crossed noise sheets along local +Z (unit length, unit width; scale it). */
export class FireJet {
  constructor({ noise, softDepth }) {
    const geos = [];
    const pos = [], uv = [], idx = [];
    const SEG = 10;
    for (let s = 0; s < 3; s++) {
      const a = (s / 3) * Math.PI, cx = Math.cos(a), cy = Math.sin(a), base = pos.length / 3;
      for (let i = 0; i <= SEG; i++) {
        const l = i / SEG;
        for (const side of [-0.5, 0.5]) { pos.push(cx * side, cy * side, l); uv.push(side + 0.5, l); }
      }
      for (let i = 0; i < SEG; i++) { const o = base + i * 2; idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
    }
    void geos;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    this.uniforms = { tNoise: { value: noise }, uTime: { value: 0 }, uAmt: { value: 0 }, uSeed: { value: 0 }, uCore: { value: new THREE.Color(1.25, 0.72, 0.2) }, uMid: { value: new THREE.Color(0.8, 0.26, 0.04) }, uEdge: { value: new THREE.Color(0.42, 0.055, 0.008) }, ...softDepth };
    this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: JET_VERT, fragmentShader: JET_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 7; this.mesh.name = 'VfxFireJet'; this.mesh.userData.noAO = true;
    this.mesh.scale.set(0.001, 0.001, 0.001); // never hidden (its program compiles behind the loading screen); collapsed when off
    this.amt = 0; this.on = false;
  }
  /** origin, unit dir, length, mouth-to-tip width */
  place(origin, dir, length, width) {
    this.mesh.position.copy(origin);
    this.mesh.quaternion.setFromUnitVectors(_z, dir);
    this.mesh.scale.set(width, width, length);
  }
  update(dt) {
    this.uniforms.uTime.value = (this.uniforms.uTime.value + dt) % 200;
    this.amt += ((this.on ? 1.35 : 0) - this.amt) * (1 - Math.exp(-(this.on ? 7 : 5) * dt));
    this.uniforms.uAmt.value = this.amt;
    if (!this.on && this.amt < 0.02) this.mesh.scale.set(0.001, 0.001, 0.001);
  }
}

/** Unshadowed point lights that stay in the scene at intensity 0 (changing the light count recompiles every material). */
export class LightPool {
  constructor(scene, n = 3) {
    this.items = [];
    for (let i = 0; i < n; i++) {
      const l = new THREE.PointLight(0xffa050, 0, 6, 2);
      l.name = `VfxLight${i}`;
      scene.add(l);
      this.items.push({ light: l, t: 1e9, dur: 0.1, peak: 0, hold: false, flicker: 0 });
    }
    this.time = 0;
  }
  /** A flash that decays over `dur` seconds. Takes the weakest light. */
  flash(x, y, z, color, intensity, distance, dur) {
    let best = null, low = Infinity;
    for (const it of this.items) { if (it.hold) continue; if (it.light.intensity < low) { low = it.light.intensity; best = it; } }
    if (!best || low > intensity) return null;
    best.light.position.set(x, y, z); best.light.color.setHex(color); best.light.distance = distance;
    best.t = 0; best.dur = dur; best.peak = intensity; best.flicker = 0;
    best.light.intensity = intensity;
    return best;
  }
  /** A sustained, flickering light the caller steers (position / peak) and releases with `it.hold = false`. */
  hold(x, y, z, color, intensity, distance, flicker = 0.35) {
    const it = this.flash(x, y, z, color, intensity, distance, 0.5);
    if (it) { it.hold = true; it.flicker = flicker; }
    return it;
  }
  update(dt) {
    this.time += dt;
    for (const it of this.items) {
      if (it.hold) { it.t = 0; it.light.intensity = it.peak * (1 - it.flicker + it.flicker * (0.5 + 0.5 * Math.sin(this.time * 31) * Math.sin(this.time * 13.7 + 1.3))); continue; }
      if (it.light.intensity <= 0) continue;
      it.t += dt;
      const k = Math.max(1 - it.t / it.dur, 0);
      it.light.intensity = it.peak * k * k;
    }
  }
  clear() { for (const it of this.items) { it.hold = false; it.light.intensity = 0; it.peak = 0; } }
}
