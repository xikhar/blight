// Runtime dressing for the Gate-Mother (three.js only, no game dependencies):
//   furnace   emissive ribcage + glowing core + flickering point light, driven by the moves' furnace and gate channels
//   embers    sparks behind the bars, a jet through the open gate; smoke off the spine
//   cloth     alpha-textured materials for the verlet skin curtains and the chain-mail veil (art keyed from magenta)
//   ground    contact-shadow blobs under the body, hands and feet; dust puffs and a crack decal on slams
//   unity     (look pass 2) one shared look patched into every part material at load: grime, soot round the furnace,
//             ember glow leaking through cracks near the chest; flames licking inside the cage; banner sway
// Usage:  const dress = new BossDressing(boss, { base: '/' });  scene.add(dress.group);  each frame after
//         boss.update(dt):  dress.update(dt).   Simple by design: a VFX pass replaces most of it later.
import * as THREE from 'three';
import { clamp, saturate, rng } from './mathx.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion();

function radialTexture(stops, size = 64) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [t, col] of stops) gr.addColorStop(t, col);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function crackTexture(seed = 3, size = 256) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); const r = rng(seed);
  g.clearRect(0, 0, size, size);
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, 'rgba(0,0,0,0.55)'); gr.addColorStop(0.35, 'rgba(0,0,0,0.18)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  g.strokeStyle = 'rgba(8,6,5,0.95)'; g.lineCap = 'round';
  const branch = (x, y, a, len, w, depth) => {
    let steps = 5 + Math.floor(r() * 4);
    for (let i = 0; i < steps; i++) {
      const nx = x + Math.cos(a) * len / steps, ny = y + Math.sin(a) * len / steps;
      g.lineWidth = Math.max(0.6, w * (1 - i / steps)); g.beginPath(); g.moveTo(x, y); g.lineTo(nx, ny); g.stroke();
      x = nx; y = ny; a += (r() - 0.5) * 0.9;
      if (depth < 2 && r() < 0.35) branch(x, y, a + (r() < 0.5 ? 0.8 : -0.8), len * 0.45, w * 0.6, depth + 1);
    }
  };
  const n = 9;
  for (let i = 0; i < n; i++) branch(size / 2, size / 2, (i / n) * Math.PI * 2 + r() * 0.5, size * (0.3 + r() * 0.18), 3.2, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// ---- a small CPU particle pool drawn as soft point sprites (per-particle size, colour, alpha) ----------------------------
class Sprites {
  constructor(n, tex, blending) {
    this.n = n; this.next = 0;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.col = new Float32Array(n * 4);
    this.size = new Float32Array(n); this.life = new Float32Array(n); this.max = new Float32Array(n).fill(1);
    this.grow = new Float32Array(n); this.drag = new Float32Array(n); this.grav = new Float32Array(n); this.a0 = new Float32Array(n); this.s0 = new Float32Array(n);
    this.life.fill(1e9);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aCol', new THREE.BufferAttribute(this.col, 4));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, scale: { value: 600 } },
      vertexShader: 'attribute vec4 aCol; attribute float aSize; varying vec4 vCol; uniform float scale;\nvoid main(){ vCol = aCol; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = aSize * scale / max(0.1, -mv.z); }',
      fragmentShader: 'uniform sampler2D map; varying vec4 vCol;\nvoid main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vCol.rgb * t.rgb, vCol.a * t.a); if (gl_FragColor.a < 0.004) discard; }',
      transparent: true, depthWrite: false, blending,
    });
    this.points = new THREE.Points(geo, this.mat); this.points.frustumCulled = false;
  }
  spawn(p, v, life, size, r, g, b, a, grow = 0, drag = 0, grav = 0) {
    const i = this.next; this.next = (i + 1) % this.n;
    this.pos[i * 3] = p.x; this.pos[i * 3 + 1] = p.y; this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = v.x; this.vel[i * 3 + 1] = v.y; this.vel[i * 3 + 2] = v.z;
    this.life[i] = 0; this.max[i] = life; this.s0[i] = size; this.grow[i] = grow; this.drag[i] = drag; this.grav[i] = grav; this.a0[i] = a;
    this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b; this.col[i * 4 + 3] = a;
  }
  update(dt, floorY) {
    const { pos, vel, col, size, life, max } = this;
    for (let i = 0; i < this.n; i++) {
      if (life[i] >= max[i]) { if (size[i] !== 0) { size[i] = 0; col[i * 4 + 3] = 0; } continue; }
      life[i] += dt;
      const u = life[i] / max[i], k = Math.exp(-this.drag[i] * dt);
      vel[i * 3] *= k; vel[i * 3 + 1] = vel[i * 3 + 1] * k + this.grav[i] * dt; vel[i * 3 + 2] *= k;
      pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
      if (pos[i * 3 + 1] < floorY + 0.02) { pos[i * 3 + 1] = floorY + 0.02; vel[i * 3 + 1] *= -0.25; }
      size[i] = this.s0[i] * (1 + this.grow[i] * u);
      col[i * 4 + 3] = this.a0[i] * (u < 0.12 ? u / 0.12 : 1 - (u - 0.12) / 0.88);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.aCol.needsUpdate = true; g.attributes.aSize.needsUpdate = true;
  }
}

export class BossDressing {
  /** opts: { base: url prefix of /boss/ assets, groundY, embers, smoke, shadows } */
  constructor(boss, opts = {}) {
    this.boss = boss; this.rig = boss.rig; this.d = boss.d;
    this.base = opts.base ?? '/'; this.groundY = opts.groundY ?? 0;
    this.group = new THREE.Group(); this.group.name = 'gate_mother_dressing';
    this.time = 0; this.furnace = 0.35; this.gate = 0; this.rand = rng(opts.seed || 21);
    this.enabled = true;
    const tl = new THREE.TextureLoader();
    const load = (f, srgb = true) => { const t = tl.load(`${this.base}boss/tex/${f}`); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };

    // ---- cloth materials -------------------------------------------------------------------------------------------
    // hanging skin: alpha-keyed art + normal map, two-sided with a darker, redder inside face
    const darkBack = (m, k) => { m.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n if (!gl_FrontFacing) diffuseColor.rgb *= vec3(${k}, ${(k * 0.86).toFixed(3)}, ${(k * 0.8).toFixed(3)});`); }; return m; };
    const skinTex = load('skin_curtain.png'), skinN = load('skin_curtain_n.jpg', false);
    this.skinMat = darkBack(new THREE.MeshStandardMaterial({ map: skinTex, normalMap: skinN, normalScale: new THREE.Vector2(1.3, 1.3), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9, metalness: 0, color: 0xffffff }), 0.5);
    const hideTex = load('hide.jpg'), hideN = load('hide_n.jpg', false);
    for (const t of [hideTex, hideN]) { t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping; }
    this.hideMat = darkBack(new THREE.MeshStandardMaterial({ map: hideTex, normalMap: hideN, normalScale: new THREE.Vector2(1.2, 1.2), side: THREE.DoubleSide, roughness: 0.88, metalness: 0 }), 0.4);
    // chain mail: real ring holes (alpha test on the ring art), dark iron
    const veilTex = load('veil.png'); veilTex.anisotropy = 8;
    this.veilMat = new THREE.MeshStandardMaterial({ map: veilTex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.42, metalness: 0.85, color: 0xb8b2ac });
    const r = this.rand;
    boss.cloths.forEach((c, n) => {
      // each sheet shows its own wide slice of the art (one ragged sheet, not a tile), some mirrored; long sheets use
      // the full height, short ones the top part, so the tatter scale stays the same everywhere
      const uv = c.mesh.geometry.attributes.uv, w = 0.62 + r() * 0.36, u0 = r() * (1 - w), flip = n % 2 === 1, vh = Math.min(1, 0.45 + c.drop / 2.4);
      for (let i = 0; i < uv.count; i++) { const u = uv.getX(i); uv.setX(i, u0 + (flip ? 1 - u : u) * w); uv.setY(i, 1 - (1 - uv.getY(i)) * vh * 0.985 - 0.005); }
      uv.needsUpdate = true;
      c.mesh.material = this.skinMat; c.mesh.receiveShadow = true;
      this._fullIndex(c);
    });
    const vd = this.d.head.veil;
    for (const st of boss.veil.strips) {
      st.mesh.material = this.veilMat; this._fullIndex(st);
      const uv = st.mesh.geometry.attributes.uv, vh = st.drop / (vd.drop * 1.05);
      for (let i = 0; i < uv.count; i++) { uv.setX(i, st.u0 + (st.u1 - st.u0) * uv.getX(i)); uv.setY(i, 0.985 - (1 - uv.getY(i)) * vh * 0.93); }
      uv.needsUpdate = true;
    }
    for (const b of boss.bridges) {
      if (b.wires) continue; // cable bundles keep their own dark iron material
      b.mesh.material = this.hideMat; b.mesh.receiveShadow = true;
      const uv = b.mesh.geometry.attributes.uv; for (let i = 0; i < uv.count; i++) { uv.setX(i, uv.getX(i) * 0.9 + 0.13 * b.cols); uv.setY(i, uv.getY(i) * 0.8); } uv.needsUpdate = true;
    }

    // ---- furnace ---------------------------------------------------------------------------------------------------------
    const rib = this.rig.seg.ribcage;
    this.light = new THREE.PointLight(0xff8a48, 0, 22, 1.7);
    this.light.position.fromArray(this.d.ribcage.furnace); rib.add(this.light);
    this.mouthLight = new THREE.PointLight(0xff8a3a, 0, 12, 1.7);
    this.mouthLight.position.fromArray(this.d.ribcage.gate.mouth || [0, -0.4, 0.9]); rib.add(this.mouthLight);
    // spill: a second warm light hung under the cage so the floor and the inner faces of the limbs catch the glow
    this.spill = new THREE.PointLight(0xff7030, 0, 12, 1.6);
    this.spill.position.set(0, -this.d.ribcage.size[1] / 2 - 0.15, 0.2); rib.add(this.spill);
    // fire breath: crossed sheets of scrolling noise along the jet (additive), fed by the cone hit shape of the move
    this.fire = this._makeFire(load('furnace_noise.jpg')); this.group.add(this.fire);
    this.breathLight = new THREE.PointLight(0xff8232, 0, 20, 1.7); this.group.add(this.breathLight);
    this.flames = this._makeFlames(this.fire.children[0].material.uniforms.map.value); rib.add(this.flames);
    this.shared = { uGmTime: { value: 0 }, uGmHeat: { value: 0 }, uGmFurnace: { value: new THREE.Vector3() } };
    this._unify(tl);
    const prev = this.rig.furnaceUpdate;
    this.rig.furnaceUpdate = (f, g) => { this.furnace = f; this.gate = g; if (prev && this.rig.partMode !== 'real') prev(f, g); else if (prev) prev(0, 0); };

    // ---- particles ---------------------------------------------------------------------------------------------------------
    const spark = radialTexture([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,220,160,0.9)'], [1, 'rgba(255,120,30,0)']], 32);
    const puff = radialTexture([[0, 'rgba(255,255,255,0.9)'], [0.5, 'rgba(255,255,255,0.45)'], [1, 'rgba(255,255,255,0)']], 64);
    this.embers = new Sprites(opts.embers ?? 360, spark, THREE.AdditiveBlending);
    this.smoke = new Sprites(opts.smoke ?? 520, puff, THREE.NormalBlending);
    this.smoke.points.renderOrder = 3; this.embers.points.renderOrder = 4;
    this.group.add(this.smoke.points, this.embers.points);
    this._emberAcc = 0; this._smokeAcc = 0;

    // ---- ground: contact shadows, cracks ---------------------------------------------------------------------------------------
    const blobTex = radialTexture([[0, 'rgba(0,0,0,1)'], [0.45, 'rgba(0,0,0,0.6)'], [1, 'rgba(0,0,0,0)']], 64);
    const blobGeo = new THREE.PlaneGeometry(1, 1); blobGeo.rotateX(-Math.PI / 2);
    const mkBlob = () => { const m = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0, color: 0x000000 })); m.renderOrder = 1; this.group.add(m); return m; };
    this.blobs = { body: mkBlob(), pelvis: mkBlob(), hand_l: mkBlob(), hand_r: mkBlob(), foot_l: mkBlob(), foot_r: mkBlob(), head: mkBlob() };
    this.glow = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: radialTexture([[0, 'rgba(255,150,60,1)'], [1, 'rgba(255,90,20,0)']], 64), transparent: true, depthWrite: false, opacity: 0, blending: THREE.AdditiveBlending }));
    this.glow.renderOrder = 2; this.group.add(this.glow);
    this.cracks = [];
    const crackTex = [crackTexture(3), crackTexture(11)];
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: crackTex[i % 2], transparent: true, depthWrite: false, opacity: 0 }));
      m.visible = false; m.renderOrder = 1; this.group.add(m); this.cracks.push({ m, t: 1e9, dur: 8 });
    }
    this._crackNext = 0;

    this._off = [
      boss.on('step', (e) => { if (e.limb.startsWith('hand')) this.dust(e.pos, 0.35 + 0.35 * Math.min(1.5, e.strength || 1)); else this.dust(e.pos, 0.25); }),
      boss.on('plant', (e) => this.dust(e.pos, 0.8)),
      boss.on('vfx', (e) => {
        const p = e.pos || boss.root.pos;
        if (e.name === 'ground_shock') { this.dust(p, 1.6 + (e.radius || 1.6) * 0.25); this.crack(p, 1.6 + (e.radius || 1.6) * 0.7); }
        else if (e.name === 'dust_puff' || e.name === 'sweep_dust') this.dust(p, 1.0);
        else if (e.name === 'cinder_burst' || e.name === 'phase_burst') this.burst(1);
      }),
    ];
  }

  // the verlet strips drop random quads for tatters; with an alpha-keyed texture the art does that job, so restore the full grid
  _fullIndex(c) {
    const idx = [];
    for (let j = 0; j < c.rows - 1; j++) for (let i = 0; i < c.cols - 1; i++) { const a = j * c.cols + i, b = a + 1, cc = a + c.cols, dd = cc + 1; idx.push(a, cc, b, b, cc, dd); }
    c.mesh.geometry.setIndex(idx);
  }

  _makeFire(noiseTex) {
    noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
    const g = new THREE.Group(); g.visible = false; g.name = 'gate_mother_fire';
    const geo = new THREE.PlaneGeometry(1, 1, 6, 16); geo.translate(0, 0.5, 0); geo.rotateX(Math.PI / 2); // along +Z, 0..1
    this.fireMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: noiseTex }, time: { value: 0 }, power: { value: 1 }, seed: { value: 0 } },
      vertexShader: `varying vec2 vUv; uniform float time; uniform float seed;
        void main(){ vUv = uv; vec3 p = position; float t = uv.y;
          p.x *= mix(0.16, 1.0, pow(t, 0.75));                                   // a jet: narrow at the gate, wide at the end
          p.y += sin(t * 9.0 - time * 7.0 + seed * 3.0) * 0.06 * t; p.x += sin(t * 6.0 - time * 5.0 + seed * 5.0) * 0.07 * t;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform sampler2D map; uniform float time; uniform float power; uniform float seed;
        float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
        float fbm(vec2 p){ return vn(p) * 0.5 + vn(p * 2.03 + 1.7) * 0.3 + vn(p * 4.1 + 5.2) * 0.2; }
        void main(){ float t = vUv.y; float x = abs(vUv.x - 0.5) * 2.0;
          // look pass 2: rolling procedural noise (the lava-crack texture read as a web of veins, not as flame)
          float n = fbm(vec2(vUv.x * 2.6 + seed * 7.1, t * 4.2 - time * 4.6)) * 0.75 + fbm(vec2(vUv.x * 6.5 - seed * 3.3, t * 9.0 - time * 8.5)) * 0.4;
          n = smoothstep(0.18, 0.95, n) * 1.05;
          float body = (1.0 - smoothstep(0.25, 1.0, x + (1.0 - n) * 0.55)) * smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.55, 1.0, t + (1.0 - n) * 0.35));
          float heat = clamp(body * (1.25 - t * 0.7) * n * 1.9, 0.0, 1.0);
          vec3 col = mix(vec3(0.55, 0.06, 0.01), vec3(1.0, 0.42, 0.06), smoothstep(0.1, 0.5, heat));
          col = mix(col, vec3(1.0, 0.82, 0.42), smoothstep(0.55, 0.95, heat));
          float a = heat * power; gl_FragColor = vec4(min(col * a * 1.15, vec3(0.92)), a * 0.3); }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    // premultiplied "over" with a capped colour: layers build up to a bright core without blowing out to flat white
    for (let i = 0; i < 7; i++) { const m = new THREE.Mesh(geo, this.fireMat.clone()); m.material.uniforms.map.value = noiseTex; m.material.uniforms.seed.value = i * 1.7; m.rotation.z = (i * Math.PI) / 7; const k = i % 2 ? 0.55 : 1.0; m.scale.set(k, k, i % 2 ? 0.8 : 1.0); m.frustumCulled = false; m.renderOrder = 5; g.add(m); }
    return g;
  }

  // flames licking up between the bars: crossed sheets of scrolling noise standing in the cage (ribcage frame)
  _makeFlames(noiseTex) {
    const g = new THREE.Group(); g.name = 'gate_mother_flames';
    const RS = this.d.ribcage.size, fz = this.d.ribcage.furnace;
    const geo = new THREE.PlaneGeometry(1, 1, 4, 10); geo.translate(0, 0.5, 0);
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: noiseTex }, time: { value: 0 }, power: { value: 0.4 }, seed: { value: 0 } },
      vertexShader: `varying vec2 vUv; uniform float time; uniform float seed;
        void main(){ vUv = uv; vec3 p = position; float t = uv.y;
          p.x += sin(t * 7.0 - time * 5.0 + seed * 4.0) * 0.09 * t; p.z += sin(t * 5.0 - time * 4.0 + seed * 2.0) * 0.07 * t;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform sampler2D map; uniform float time; uniform float power; uniform float seed;
        void main(){ float t = vUv.y; float x = abs(vUv.x - 0.5) * 2.0;
          float n1 = texture2D(map, vec2(vUv.x * 0.9 + seed * 0.31, t * 0.8 - time * 0.95)).r;
          float n2 = texture2D(map, vec2(vUv.x * 2.1 - seed * 0.17, t * 1.9 - time * 1.7)).g;
          float n = n1 * 0.6 + n2 * 0.55;
          float h = (0.35 + 0.65 * power) * (0.55 + 0.6 * n);                      // tongue height varies with the noise
          float body = (1.0 - smoothstep(0.15, 1.0, x + t * 0.6 + (1.0 - n) * 0.5)) * (1.0 - smoothstep(h * 0.45, h, t));
          float heat = clamp(body * n * 2.4, 0.0, 1.0);
          vec3 col = mix(vec3(0.6, 0.07, 0.01), vec3(1.0, 0.45, 0.07), smoothstep(0.1, 0.5, heat));
          col = mix(col, vec3(1.0, 0.85, 0.5), smoothstep(0.6, 0.98, heat));
          float a = heat * (0.35 + 0.65 * power); gl_FragColor = vec4(col * a, a * 0.25); }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const r = rng(77);
    for (let i = 0; i < 9; i++) {
      const m = new THREE.Mesh(geo, mat.clone()); m.material.uniforms.map.value = noiseTex; m.material.uniforms.seed.value = i * 2.3;
      m.position.set(fz[0] + (r() - 0.5) * RS[0] * 0.42, fz[1] - RS[1] * 0.4, fz[2] + (i / 8 - 0.5) * RS[2] * 0.72);
      m.rotation.y = r() * Math.PI; const w = RS[0] * (0.42 + 0.25 * r());
      m.scale.set(w, RS[1] * (0.78 + 0.2 * r()), w); m.frustumCulled = false; m.renderOrder = 4; g.add(m);
    }
    return g;
  }

  // one shared look on every part material of the glb (the parts were generated one by one): same roughness range,
  // surface-locked grime, soot towards the furnace, embers glowing through cracks in whatever sits near the chest
  _unify(tl) {
    const real = this.rig.real; if (!real || !real.materials) return;
    const sh = this.shared;
    const NOISE = `
      float gmHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float gmNoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(gmHash(i), gmHash(i + vec3(1,0,0)), f.x), mix(gmHash(i + vec3(0,1,0)), gmHash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(gmHash(i + vec3(0,0,1)), gmHash(i + vec3(1,0,1)), f.x), mix(gmHash(i + vec3(0,1,1)), gmHash(i + vec3(1,1,1)), f.x), f.y), f.z); }`;
    for (const [name, m] of real.materials) {
      if (/furnace|eye|voice|dark/i.test(name)) continue;
      const iron = /iron/i.test(name), wood = /timber|arrow|spear/i.test(name), banner = /banner/i.test(name), shield = /shield/i.test(name);
      const skin = !(iron || wood || banner || shield);
      const hide = /hide|claw/i.test(name);
      if (skin) {
        // quality pass: parts that ship their own roughness / metal map (regenerated limbs, hands, fingers: scorched
        // leather straps, iron bands and nails are in the map) use it as baked; the rest keep the shared range
        if (m.roughnessMap) { m.roughness = 1.0; m.metalness = m.metalnessMap ? 1.0 : 0.0; }
        else { m.roughness = Math.min(0.92, Math.max(0.8, m.roughness)); m.metalness = Math.min(m.metalness, 1); }
        if (m.normalMap) m.normalScale.setScalar(hide ? 1.5 : 1.15);
      }
      if (iron && m.roughnessMap) { m.roughness = 0.82; m.metalness = 1.0; }         // charred, pitted iron: the baked map, a touch tighter
      if (m.aoMap) m.aoMapIntensity = 1.0;
      // close-up micro relief (pores, ash crust, pitting, grain): a procedural bump in mesh space, faded out with distance
      const micro = banner ? 0.0 : hide ? 0.7 : skin ? 0.45 : iron ? 0.6 : wood ? 0.8 : 0.5;
      m.envMapIntensity = iron ? 0.55 : 0.4;
      if (banner) { const t = tl.load(`${this.base}boss/tex/banner.png`); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.anisotropy = 4; m.map = t; m.alphaTest = 0.45; m.transparent = false; m.side = THREE.DoubleSide; m.shadowSide = THREE.DoubleSide; }
      const unify = skin ? 0.3 : 0.15, grime = iron ? 0.3 : 0.36, ember = banner ? 0.0 : skin ? 1.0 : 0.6;
      if (wood) { m.roughness = 0.9; m.metalness = 0; }
      m.onBeforeCompile = (s) => {
        Object.assign(s.uniforms, sh);
        s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGmP; varying vec3 vGmW; uniform float uGmTime;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>\n vGmP = position;${banner ? ' float gmD = clamp((2.92 - position.y) / 1.75, 0.0, 1.0); transformed.z += sin(uGmTime * 2.1 + position.x * 4.0 + gmD * 5.0) * 0.1 * gmD; transformed.x += sin(uGmTime * 1.3 + gmD * 4.0) * 0.04 * gmD;' : ''}`)
          .replace('#include <project_vertex>', '#include <project_vertex>\n vGmW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vGmP; varying vec3 vGmW; uniform float uGmHeat; uniform vec3 uGmFurnace;${NOISE}`)
          .replace('#include <color_fragment>', `#include <color_fragment>
            float gmG = gmNoise(vGmP * 5.0) * 0.55 + gmNoise(vGmP * 17.0) * 0.3 + gmNoise(vGmP * 1.3) * 0.35;
            float gmD = distance(vGmW, uGmFurnace); float gmSoot = smoothstep(3.0, 1.0, gmD);
            float gmL = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(gmL) * vec3(1.05, 0.98, 0.9), ${unify.toFixed(2)});
            ${wood ? `// fix round: one charred-timber look in object space (the box-mapped texture smeared along the beams)
            vec3 gmA = abs(normalize(vGmP)); float gmGr = gmNoise(vGmP * vec3(46.0, 2.6, 46.0)) * 0.6 + gmNoise(vGmP * vec3(110.0, 7.0, 110.0)) * 0.4;
            float gmCh = smoothstep(0.35, 0.7, gmNoise(vGmP * 2.3 + 11.0));
            vec3 gmWood = mix(vec3(0.21, 0.15, 0.1), vec3(0.035, 0.03, 0.028), gmCh) * (0.45 + 1.1 * gmGr);
            diffuseColor.rgb = mix(diffuseColor.rgb, gmWood, 0.78);` : ''}
            diffuseColor.rgb *= mix(1.0 - ${grime.toFixed(2)}, 1.06, smoothstep(0.25, 0.85, gmG)) * mix(1.0, 0.72, gmSoot * 0.8);
            diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.2, 0.6, gmNoise(vGmP * 2.1 + 5.0)));   // broad soot patches shared by every part`)
          .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
            roughnessFactor = clamp(roughnessFactor * mix(0.6, 1.12, smoothstep(0.2, 0.9, gmG)), 0.05, 1.0);   // specular breakup under the fire light`)
          .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
            ${micro > 0 ? `{
              float gmH = gmNoise(vGmP * 58.0) * 0.5 + gmNoise(vGmP * 140.0) * 0.16 + gmNoise(vGmP * 21.0) * 0.5;
              vec3 gmPx = dFdx(-vViewPosition), gmPy = dFdy(-vViewPosition);
              vec3 gmR1 = cross(gmPy, normal), gmR2 = cross(normal, gmPx); float gmDet = dot(gmPx, gmR1);
              float gmFade = ${micro.toFixed(2)} * (1.0 - smoothstep(2.5, 7.0, length(vViewPosition)));   // only where a texel is bigger than the relief
              vec3 gmGrad = sign(gmDet) * (dFdx(gmH) * gmR1 + dFdy(gmH) * gmR2);
              normal = normalize(abs(gmDet) * normal - 0.0022 * gmFade * gmGrad);
            }` : ''}`)
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            float gmC = 1.0 - smoothstep(0.0, 0.055, abs(gmNoise(vGmP * 3.3 + 7.0) - 0.5)); gmC *= gmC;
            gmC *= smoothstep(0.35, 0.6, gmNoise(vGmP * 1.1 + 3.0));
            totalEmissiveRadiance += vec3(0.85, 0.2, 0.03) * 0.7 * gmC * smoothstep(2.6, 0.9, gmD) * uGmHeat * ${ember.toFixed(1)};`);
      };
      m.customProgramCacheKey = () => `gm_unify4_${skin ? 's' : iron ? 'i' : banner ? 'b' : wood ? 'w' : 'o'}${hide ? 'h' : ''}`;
      m.needsUpdate = true;
    }
  }

  dust(pos, strength = 1) {
    if (!this.enabled) return;
    const n = Math.round(5 + 7 * Math.min(2, strength)), r = this.rand;
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2, sp = (0.6 + r() * 1.6) * (0.6 + 0.5 * strength);
      _a.set(pos.x + Math.cos(a) * 0.15, this.groundY + 0.08 + r() * 0.12, pos.z + Math.sin(a) * 0.15);
      _b.set(Math.cos(a) * sp, 0.35 + r() * 0.7 * strength, Math.sin(a) * sp);
      const g = 0.52 + r() * 0.12;
      this.smoke.spawn(_a, _b, 0.9 + r() * 0.9, (0.35 + r() * 0.35) * (0.7 + 0.4 * strength), g, g * 0.93, g * 0.84, 0.32, 2.2, 2.4, 0.25);
    }
  }
  crack(pos, size = 2.5) {
    if (!this.enabled) return;
    const c = this.cracks[this._crackNext]; this._crackNext = (this._crackNext + 1) % this.cracks.length;
    c.m.position.set(pos.x, this.groundY + 0.014 + this._crackNext * 0.0015, pos.z); c.m.scale.set(size, 1, size); c.m.rotation.y = this.rand() * Math.PI * 2;
    c.m.visible = true; c.t = 0;
  }
  // a gout of sparks out of the gate (cinder burst, roar)
  burst(k = 1) { this._burst = Math.max(this._burst || 0, 0.35 * k); }

  update(dt) {
    this.time += dt;
    const t = this.time, boss = this.boss, pose = boss.pose, f = this.furnace, g = this.gate, real = this.rig.real, r = this.rand;
    const flick = 0.82 + 0.1 * Math.sin(t * 13.1) + 0.06 * Math.sin(t * 29.7 + 1.3) + 0.05 * Math.sin(t * 47.3 + 0.4);
    const heat = Math.min(f, 1.5) * flick;
    // ---- furnace -----------------------------------------------------------------------------------------------------------
    const on = this.rig.partMode === 'real' && this.enabled;
    this.light.intensity = on ? 4 + heat * (24 + 14 * g) : 0;   // fix round: the furnace lights the underside at rest (was heat * 9)
    this.mouthLight.intensity = on ? heat * g * 6 : 0;
    this.spill.intensity = on ? 3 + heat * (26 + 12 * g) : 0;
    if (real) {
      if (real.ribMaterial) real.ribMaterial.emissiveIntensity = 0.1 + heat * (0.5 + 0.4 * g);
      const voice = real.materials && real.materials.get('M_gm_voice'); if (voice) voice.emissiveIntensity = (0.5 + 1.1 * Math.min(1, f)) * (0.75 + 0.25 * Math.sin(t * 3.1 + 1.0) * Math.sin(t * 0.9));
      const eye = real.materials && real.materials.get('M_gm_eye'); if (eye) eye.emissiveIntensity = 0.4 * (0.35 + 0.6 * Math.min(1, f)) * (0.8 + 0.2 * Math.sin(t * 5.3) * Math.sin(t * 1.7));
      if (real.coreMaterial) {
        real.coreMaterial.emissiveIntensity = 1.6 + heat * (3.2 + 1.6 * g);
        const m = real.coreMaterial.emissiveMap; if (m) { m.wrapS = m.wrapT = THREE.RepeatWrapping; m.offset.set(0.013 * t, (0.021 * t) % 1); }
      }
    }
    this.shared.uGmTime.value = t; this.shared.uGmHeat.value = on ? heat * (0.9 + 0.8 * g) : 0;
    this.shared.uGmFurnace.value.fromArray(this.d.ribcage.furnace).applyQuaternion(pose.rib.quat).add(pose.rib.pos);
    this.flames.visible = on;
    if (on) for (const m of this.flames.children) { m.material.uniforms.time.value = t; m.material.uniforms.power.value = Math.min(1.4, 0.6 + heat * (0.8 + 0.5 * g)); }
    if (!this.enabled) { this.breathLight.intensity = 0; this.smoke.update(dt, this.groundY); this.embers.update(dt, this.groundY); return; }
    // ---- embers + smoke --------------------------------------------------------------------------------------------------------
    const rq = pose.rib.quat, rp = pose.rib.pos, fz = this.d.ribcage.furnace;
    this._burst = Math.max(0, (this._burst || 0) - dt);
    this._emberAcc += dt * (22 + 40 * f + 150 * g * f + (this._burst > 0 ? 260 : 0));
    while (this._emberAcc >= 1) {
      this._emberAcc -= 1;
      const jet = r() < g * 0.8 || this._burst > 0;
      if (jet) {
        _a.copy(pose.gate).addScaledVector(pose.gateDir, 0.1); _a.x += (r() - 0.5) * 0.4; _a.y += (r() - 0.5) * 0.4;
        _b.copy(pose.gateDir).multiplyScalar(2.5 + r() * 5.5); _b.x += (r() - 0.5) * 2.2; _b.y += (r() - 0.3) * 2.2; _b.z += (r() - 0.5) * 2.2;
        this.embers.spawn(_a, _b, 0.6 + r() * 0.9, 0.035 + r() * 0.05, 1, 0.55 + r() * 0.3, 0.2, 1, -0.5, 1.2, -2.5);
      } else {
        _a.set((r() - 0.5) * 0.8, (r() - 0.5) * 0.7, (r() - 0.5) * 1.5).add(_c.fromArray(fz)).applyQuaternion(rq).add(rp);
        // (fix round) half of them leave through the spine vents and climb with the smoke
        if (r() < 0.5) _a.set((r() - 0.5) * 0.5, this.d.ribcage.size[1] * 0.45, (r() - 0.5) * this.d.ribcage.size[2] * 0.7).applyQuaternion(rq).add(rp);
        _b.set((r() - 0.5) * 0.7, 0.9 + r() * 1.8, (r() - 0.5) * 0.7);
        this.embers.spawn(_a, _b, 1.2 + r() * 2.2, 0.03 + r() * 0.045, 1, 0.5 + r() * 0.3, 0.15, 0.95, -0.6, 0.35, 0.7);
      }
    }
    // smoke: dark billboards welling out between the ribs along the upper flanks and the spine, more with heat
    const RS = this.d.ribcage.size;
    // fix round: three vents along the spine feed a real column (was a few 13 % smudges); young smoke is lit orange by the
    // furnace under it and turns to soot as it climbs
    this._smokeAcc += dt * (26 + 30 * f + 40 * g * f);
    while (this._smokeAcc >= 1) {
      this._smokeAcc -= 1;
      const vent = Math.floor(r() * 3), flank = r() < 0.25, side = r() < 0.5 ? -1 : 1;
      if (flank) _a.set(side * RS[0] * (0.3 + 0.15 * r()), RS[1] * (0.25 + 0.2 * r()), (r() - 0.5) * RS[2] * 0.75);
      else _a.set((r() - 0.5) * 0.5, RS[1] * 0.5, (vent - 1) * RS[2] * 0.3 + (r() - 0.5) * 0.35);
      _a.applyQuaternion(rq).add(rp);
      _b.set((r() - 0.5) * 0.35 + (flank ? side * 0.25 : 0), 0.8 + r() * 0.9, (r() - 0.5) * 0.35);
      const k = 0.05 + r() * 0.05, hot = flank ? 0.3 : 0.9 * Math.min(1, 0.4 + f);
      this.smoke.spawn(_a, _b, 3.0 + r() * 2.6, 0.45 + r() * 0.5, k + 0.2 * hot, k + 0.07 * hot, k + 0.02 * hot, 0.3 + 0.12 * Math.min(1, f), 2.6, 0.35, 0.12);
    }
    // fire breath along the active cone
    const cone = boss.shapes.attacks.find((sh) => sh.type === 'cone');
    this._fireK = clamp((this._fireK || 0) + (cone ? dt * 7 : -dt * 4), 0, 1);
    if (cone) { this._fo = (this._fo || new THREE.Vector3()).copy(cone.o); this._fd = (this._fd || new THREE.Vector3()).copy(cone.dir); this._fl = cone.len; this._fr = Math.tan(Math.acos(cone.cosHalf)) * cone.len; }
    this.fire.visible = this._fireK > 0.01 && !!this._fo;
    this.breathLight.intensity = this.fire.visible ? 20 * this._fireK * flick : 0;
    if (this.fire.visible) {
      this.fire.position.copy(this._fo);
      this.fire.quaternion.setFromUnitVectors(_c.set(0, 0, 1), _b.copy(this._fd).setY(this._fd.y * 0.35).normalize());
      const len = this._fl * (0.25 + 0.75 * this._fireK);
      this.breathLight.position.copy(this._fo).addScaledVector(this._fd, len * 0.4); this.breathLight.position.y = Math.max(this.groundY + 0.5, this.breathLight.position.y);
      this.fire.scale.set(this._fr * 1.5, this._fr * 1.5, len);
      for (const m of this.fire.children) { m.material.uniforms.time.value = t; m.material.uniforms.power.value = this._fireK * flick; }
      // rolling flame puffs and smoke at the far end
      this._fireAcc = (this._fireAcc || 0) + dt * 110 * this._fireK;
      while (this._fireAcc >= 1) {
        this._fireAcc -= 1;
        const u = r();
        _a.copy(this._fo).addScaledVector(this.fire.getWorldDirection(_c), len * (0.15 + 0.8 * u)); _a.x += (r() - 0.5) * this._fr * u; _a.y += (r() - 0.5) * this._fr * 0.6 * u; _a.z += (r() - 0.5) * this._fr * u;
        _b.copy(_c).multiplyScalar(3 + r() * 4); _b.y += 0.6 + r();
        if (r() < 0.6) this.embers.spawn(_a, _b, 0.25 + r() * 0.3, 0.5 + r() * 0.6, 1, 0.42 + r() * 0.2, 0.08, 0.22, 1.2, 2.0, 1.5);
        else { const k = 0.05 + r() * 0.04; _b.multiplyScalar(0.4); this.smoke.spawn(_a, _b, 1.2 + r(), 0.6 + r() * 0.5, k, k, k, 0.3, 2.2, 0.8, 0.6); }
      }
    }
    this.embers.update(dt, this.groundY); this.smoke.update(dt, this.groundY);
    // ---- contact shadows ----------------------------------------------------------------------------------------------------------
    const gy = this.groundY + 0.012;
    const blob = (m, p, sx, sz, h, h0, yaw, k = 0.62) => { m.position.set(p.x, gy, p.z); m.scale.set(sx, 1, sz); m.rotation.y = yaw; m.material.opacity = k * (1 - saturate((h - 0.1) / h0)); };
    const yaw = boss.root.yaw;
    blob(this.blobs.body, rp, 3.8, 5.0, rp.y - this.groundY - RS[1] / 2, 2.6, yaw, 0.62);
    blob(this.blobs.pelvis, pose.pelvis.pos, 2.3, 2.5, pose.pelvis.pos.y - this.groundY - 0.45, 1.8, yaw, 0.5);
    const head = this.rig.seg.head.position; blob(this.blobs.head, head, 0.9, 0.9, head.y - this.groundY, 2.2, 0, 0.4);
    for (const s of ['l', 'r']) {
      const w = pose.arm[s][3]; _a.copy(w); this.rig.distal(`palm_${s}`, _b); _a.lerp(_b, 0.7);
      blob(this.blobs[`hand_${s}`], _a, 1.9, 2.4, w.y - this.groundY, 0.9, this.boss.gait.limbs[`hand_${s}`].plantYaw, 0.7);
      const an = pose.leg[s][2]; _a.set(0, 0, 0.2).applyQuaternion(this.rig.seg[`foot_${s}`].quaternion).add(an);
      blob(this.blobs[`foot_${s}`], _a, 0.6, 0.95, an.y - this.groundY - 0.3, 0.7, this.boss.gait.limbs[`foot_${s}`].plantYaw, 0.65);
    }
    // furnace glow pooled on the floor under the cage
    this.glow.position.set(rp.x, gy + 0.003, rp.z); this.glow.scale.set(5.5 + 2.5 * g, 1, 6.5 + 2.5 * g);
    this.glow.material.opacity = on ? clamp((0.12 + heat * (0.5 + 0.25 * g)) * (1 - saturate((rp.y - 2.6) / 2.5)), 0, 0.5) : 0;
    for (const c of this.cracks) { if (!c.m.visible) continue; c.t += dt; if (c.t >= c.dur) { c.m.visible = false; continue; } c.m.material.opacity = 0.85 * Math.min(1, c.t / 0.05) * (1 - Math.pow(c.t / c.dur, 3)); }
  }

  dispose() { for (const off of this._off) off(); this.group.removeFromParent(); this.flames.removeFromParent(); this.light.removeFromParent(); this.mouthLight.removeFromParent(); this.spill.removeFromParent(); }
}
