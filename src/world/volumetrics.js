// Volumetric light in the hall's air.
//   sun shafts      single scattering ray-marched through the hall's box against the key light's shadow map (the VSM
//                   mean depth), so the open roof, the lancet windows, the trusses, the piers, the boss and the knight
//                   all cut real shafts; forward-scattering phase, denser near the floor, drifting noise for the dust
//   firelight glow  analytic in-scattering of each brazier, the furnace and the fire breath (closed-form integral of
//                   1 / d^2 along the view ray): the haze brightens and warms round every flame
// Two steps (fix round):
//   1. MARCH at half resolution into its own target (a fullscreen pass run from update(), before the frame's scene
//      render). The ray start is jittered with interleaved-gradient noise that moves every frame. Rays stop at the scene
//      depth (the AO depth pre-pass, one frame old), taken as the nearest of 5 taps so a ray never overshoots a silhouette.
//      rgb = in-scattered light, a = the view depth the ray stopped at.
//   2. COMPOSITE: the hall's box drawn additively in the scene; each pixel takes a 3 x 3 tent of the half-res buffer
//      weighted by depth agreement (a joint-bilateral upsample: the dither is averaged out, nothing leaks across a
//      silhouette); where no tap agrees it falls back to the nearest-depth tap (the least fog) rather than a pale halo.
// Tiers: high 12 steps, medium 8 (settings.js hall.volumetric); off on low and whenever the depth pre-pass is missing
// (the card shafts of hall.js stay on there instead). Nothing here allocates per frame.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import ATMOS from './settings.js';
import { HALL } from './layout.js';

const MAX_PTS = 8;

function noiseTexture() {
  // iq's layout: R(x, y) = G(x + 37, y + 17), so one bilinear read gives two z-slices of a 3D value noise
  const n = 256, g = new Float32Array(n * n), data = new Uint8Array(n * n * 4);
  let s = 1234567;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n * n; i++) g[i] = r();
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const o = (y * n + x) * 4;
    data[o + 1] = g[y * n + x] * 255;
    data[o] = g[((y + 17) % n) * n + ((x + 37) % n)] * 255;
    data[o + 2] = g[((y + 91) % n) * n + ((x + 53) % n)] * 255;
    data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export function createVolumetrics({ scene, camera, renderer, key, keyDir, fires, hallFires, softDepth, wind }) {
  void key; void wind;
  const hc = ATMOS.hall, vc = hc.volumetric ?? {};
  const f = HALL.floor;
  const min = new THREE.Vector3(f.x0 - 0.4, 0.0, f.z0 - 0.6), max = new THREE.Vector3(f.x1 + 0.4, (HALL.wallTop ?? 16) + 4, f.z1 + 0.4);
  const sunCol = new THREE.Color(hc.shaftColor ?? 0xbcd2e6), emberCol = new THREE.Color(0xff8a50), fireCol = new THREE.Color(ATMOS.light.fireColor), furnaceCol = new THREE.Color(0xff5a1c), _c = new THREE.Color();
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  target.texture.name = 'Hall:volumetricsHalf';
  const uniforms = {
    tDepth: softDepth.tDepth, uNearFar: softDepth.uNearFar,
    uHalfTexel: { value: new THREE.Vector2(1, 1) },
    uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
    tShadow: { value: null }, uShadowMat: { value: new THREE.Matrix4() }, uHasShadow: { value: 0 },
    tVNoise: { value: noiseTexture() },
    uBoxMin: { value: min }, uBoxMax: { value: max },
    uSunDir: { value: keyDir.clone() }, uSunCol: { value: new THREE.Color() }, uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
    uTime: { value: 0 }, uFrame: { value: 0 }, uCeil: { value: 1 / (vc.sunCeiling ?? 0.2) }, uWindV: { value: new THREE.Vector3(...ATMOS.wind.dir).multiplyScalar(0.22) },
    uPts: { value: Array.from({ length: MAX_PTS }, () => new THREE.Vector4(0, -50, 0, 0)) },
    uPtCol: { value: Array.from({ length: MAX_PTS }, () => new THREE.Vector3()) },
    uAmbient: { value: new THREE.Color() },
  };
  const march = new THREE.ShaderMaterial({
    uniforms,
    defines: { STEPS: 12, MAX_PTS },
    depthWrite: false, depthTest: false, fog: false, blending: THREE.NoBlending, toneMapped: false,
    vertexShader: `uniform mat4 uInvProj; uniform mat4 uCamWorld; varying vec3 vDir; varying vec2 vUv;
      void main(){ vUv = uv; vec4 v = uInvProj * vec4(position.xy, 1.0, 1.0); vDir = (uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tDepth; uniform vec2 uNearFar; uniform vec2 uHalfTexel; uniform vec3 uCamPos;
      uniform sampler2D tShadow; uniform mat4 uShadowMat; uniform float uHasShadow; uniform sampler2D tVNoise;
      uniform vec3 uBoxMin; uniform vec3 uBoxMax; uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec3 uCamFwd; uniform float uTime; uniform float uFrame; uniform float uCeil; uniform vec3 uWindV;
      uniform vec4 uPts[MAX_PTS]; uniform vec3 uPtCol[MAX_PTS]; uniform vec3 uAmbient;
      varying vec3 vDir; varying vec2 vUv;
      float n3(vec3 x){ vec3 p = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        vec2 uv = (p.xy + vec2(37.0, 17.0) * p.z) + f.xy; vec2 rg = texture2D(tVNoise, (uv + 0.5) / 256.0).yx; return mix(rg.x, rg.y, f.z); }
      void main(){
        vec3 ro = uCamPos; vec3 rd = normalize(vDir);
        // nearest of 5 depth taps: the ray never runs past a silhouette that crosses this (2 x 2 pixel) texel
        float dz = texture2D(tDepth, vUv).x;
        dz = min(dz, min(min(texture2D(tDepth, vUv + uHalfTexel * vec2(0.6, 0.6)).x, texture2D(tDepth, vUv + uHalfTexel * vec2(-0.6, 0.6)).x), min(texture2D(tDepth, vUv + uHalfTexel * vec2(0.6, -0.6)).x, texture2D(tDepth, vUv + uHalfTexel * vec2(-0.6, -0.6)).x)));
        float viewZ = uNearFar.x * uNearFar.y / (uNearFar.y - dz * (uNearFar.y - uNearFar.x));
        vec3 inv = 1.0 / (abs(rd) + 1e-5) * sign(rd + 1e-6);
        vec3 tA = (uBoxMin - ro) * inv, tB = (uBoxMax - ro) * inv;
        vec3 tmn = min(tA, tB), tmx = max(tA, tB);
        float t0 = max(max(tmn.x, tmn.y), max(tmn.z, 0.05));
        float t1 = min(min(tmx.x, tmx.y), tmx.z);
        t1 = min(t1, viewZ / max(dot(rd, uCamFwd), 0.05));
        float zOut = min(viewZ, 400.0);
        if (t1 <= t0) { gl_FragColor = vec4(0.0, 0.0, 0.0, zOut); return; }
        // interleaved gradient noise, shifted every frame (5.588238 px: the offset that decorrelates successive frames)
        float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * uFrame, vec2(0.06711056, 0.00583715))));
        float dt = (t1 - t0) / float(STEPS);
        float t = t0 + dt * j;
        float sun = 0.0, amb = 0.0;
        vec3 drift = uWindV * uTime + vec3(0.0, -uTime * 0.03, 0.0);
        for (int i = 0; i < STEPS; i++) {
          vec3 p = ro + rd * t;
          vec4 sc = uShadowMat * vec4(p, 1.0);
          float lit = 1.0;
          if (uHasShadow > 0.5 && sc.x > 0.0 && sc.x < 1.0 && sc.y > 0.0 && sc.y < 1.0 && sc.z < 1.0) lit = smoothstep(sc.z - 0.004, sc.z - 0.0008, texture2D(tShadow, sc.xy).r);
          float h = exp(-max(p.y, 0.0) * 0.085);
          float n = n3(p * 0.2 + drift);
          float dens = h * (0.5 + 1.0 * n);
          sun += lit * dens;
          amb += dens;
          t += dt;
        }
        float cosT = dot(rd, uSunDir);
        // two-lobe phase: a low base (unlit-looking air stays dark) + a narrow forward peak (looking up a beam)
        float fwd = max(cosT, 0.0); fwd *= fwd; fwd *= fwd * fwd;
        float phase = 0.16 + 0.2 * cosT * cosT + 1.7 * fwd;
        vec3 sv = uSunCol * (sun * dt * phase);
        sv /= 1.0 + uCeil * max(sv.r, max(sv.g, sv.b)); // capped per ray: the far wall keeps its contrast behind the shafts
        vec3 acc = sv + uAmbient * (amb * dt);
        // firelight in the haze (analytic point-light in-scattering)
        for (int k = 0; k < MAX_PTS; k++) {
          if (uPts[k].w <= 0.0) continue;
          vec3 q = uPts[k].xyz - ro; float tc = dot(q, rd);
          float hh = sqrt(max(dot(q, q) - tc * tc, 0.0) + uPts[k].w * uPts[k].w);
          float g = (atan((t1 - tc) / hh) - atan((t0 - tc) / hh)) / hh;
          acc += uPtCol[k] * g;
        }
        acc *= smoothstep(0.0, 0.6, t1 - t0);
        gl_FragColor = vec4(acc, zOut);
      }`,
  });
  const quad = new FullScreenQuad(march);
  // ---- composite: the hall's box, additive, in the scene
  const cu = { tVol: { value: target.texture }, tDepth: softDepth.tDepth, uRes: softDepth.uRes, uNearFar: softDepth.uNearFar, uVolSize: { value: new THREE.Vector2(4, 4) } };
  const mat = new THREE.ShaderMaterial({
    uniforms: cu,
    transparent: true, depthWrite: false, depthTest: false, fog: false, side: THREE.BackSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    vertexShader: 'void main(){ gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D tVol; uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uNearFar; uniform vec2 uVolSize;
      float lin(float d){ return min(uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x)), 400.0); }
      void main(){
        vec2 uv = gl_FragCoord.xy / uRes;
        // this pixel's depth: the nearest of 5 taps 1.5 px apart (the pre-pass is a frame old; a silhouette that moved
        // by a pixel or two must still be treated as foreground, or it would wear the far wall's fog as a pale fringe)
        vec2 px = 1.5 / uRes;
        float d = texture2D(tDepth, uv).x;
        d = min(d, min(min(texture2D(tDepth, uv + vec2(px.x, 0.0)).x, texture2D(tDepth, uv - vec2(px.x, 0.0)).x), min(texture2D(tDepth, uv + vec2(0.0, px.y)).x, texture2D(tDepth, uv - vec2(0.0, px.y)).x)));
        float z0 = lin(d);
        float tol = 0.06 * z0 + 0.12;
        vec2 hp = uv * uVolSize - 0.5;           // position in half-res texel space
        vec2 base = floor(hp + 0.5);             // the nearest texel
        vec3 acc = vec3(0.0); float wsum = 0.0;
        vec3 nearC = vec3(0.0); float nearZ = 1.0e9;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 tc = base + vec2(float(x), float(y));
          vec4 s = texture2D(tVol, (tc + 0.5) / uVolSize);
          vec2 dd = abs(tc - hp);
          float w = max(1.0 - dd.x / 1.75, 0.0) * max(1.0 - dd.y / 1.75, 0.0);
          w *= max(1.0 - abs(s.a - z0) / tol, 0.0);
          acc += s.rgb * w; wsum += w;
          if (s.a < nearZ) { nearZ = s.a; nearC = s.rgb; }
        }
        vec3 c = wsum > 0.02 ? acc / wsum : nearC;
        gl_FragColor = vec4(c, 0.0);
      }`,
  });
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  box.scale.subVectors(max, min);
  box.position.addVectors(max, min).multiplyScalar(0.5);
  box.name = 'Hall:volumetrics';
  box.renderOrder = 5; // after the opaque scene and the floor decals, under the particles
  box.frustumCulled = false;
  box.userData.noAO = true;
  box.visible = false;
  scene.add(box);
  // fire entries that belong to the hall (the pool keeps their gain)
  const slots = hallFires.map((ff) => fires.fires.find((s) => s.f === ff)).filter(Boolean).slice(0, MAX_PTS - 2);
  const _size = new THREE.Vector2();
  let warmed = false;
  const renderMarch = () => {
    const prevRT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    quad.render(renderer);
    renderer.setRenderTarget(prevRT);
    renderer.autoClear = prevAuto;
  };
  const V = {
    mesh: box, target, enabled: true, steps: 12, active: false, gain: 1,
    setTier(tier) {
      const steps = tier === 'high' ? (vc.stepsHigh ?? 12) : tier === 'medium' ? (vc.stepsMedium ?? 8) : 0;
      V.enabled = steps > 0;
      if (steps > 0 && steps !== march.defines.STEPS) { march.defines.STEPS = steps; march.needsUpdate = true; warmed = false; }
    },
    update(dt, zone, keyLight, furnace, dress, mood, post, pulse = 0, fade = 1) {
      // compile the march program behind the loading screen / at the tier switch, not on the first step into the hall
      if (!warmed && V.enabled) { warmed = true; try { renderMarch(); } catch (e) { console.warn('[volumetrics] warm-up failed:', e); } }
      const depthOk = softDepth.uSoft.value > 0.5 && softDepth.tDepth.value;
      const on = V.enabled && zone > 0.02 && !!depthOk;
      V.active = on;
      box.visible = on;
      if (!on) return;
      const e = mood.ember * zone, v = mood.victory * zone;
      uniforms.uTime.value = (uniforms.uTime.value + dt) % 3600;
      uniforms.uFrame.value = (uniforms.uFrame.value + 1) % 64;
      const map = keyLight.shadow.map;
      uniforms.tShadow.value = map ? map.texture : null;
      uniforms.uHasShadow.value = map ? 1 : 0;
      uniforms.uShadowMat.value.copy(keyLight.shadow.matrix);
      camera.getWorldDirection(uniforms.uCamFwd.value);
      uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
      uniforms.uCamWorld.value.copy(camera.matrixWorld);
      uniforms.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
      // half-resolution target (follows the drawing buffer: tiers, dynamic resolution)
      renderer.getDrawingBufferSize(_size);
      const w = Math.max(2, Math.ceil(_size.x / 2)), h = Math.max(2, Math.ceil(_size.y / 2));
      if (target.width !== w || target.height !== h) { target.setSize(w, h); cu.uVolSize.value.set(w, h); uniforms.uHalfTexel.value.set(1 / w, 1 / h); }
      const t = uniforms.uTime.value;
      const flick = 0.75 + 0.25 * Math.sin(t * 7.3) * Math.sin(t * 2.9 + 1.7);
      const g = (vc.sunGain ?? 0.008) * zone * fade * V.gain;
      uniforms.uSunCol.value.copy(sunCol).lerp(emberCol, 0.55 * e).multiplyScalar(g * keyLight.intensity * (1 - e * (0.45 + 0.25 * (1 - flick))) * (1 + 0.5 * v));
      uniforms.uAmbient.value.copy(_c.setRGB(0.5, 0.2, 0.1)).multiplyScalar((vc.emberAmbient ?? 0.004) * e + 0.0012 * pulse);
      // braziers
      const pg = (vc.fireGain ?? 0.05) * zone * Math.max(fade, 0.35) * V.gain;
      let k = 0;
      for (let i = 0; i < slots.length; i++, k++) {
        const s = slots[i], p = s.f.pos;
        const n = 0.8 + 0.12 * Math.sin(t * 11.3 + s.ph) + 0.08 * Math.sin(t * 23.7 + s.ph * 1.7);
        uniforms.uPts.value[k].set(p[0], p[1] + 0.5, p[2], s.gain > 0.02 ? 0.8 : 0);
        uniforms.uPtCol.value[k].set(fireCol.r, fireCol.g, fireCol.b).multiplyScalar(pg * s.f.size * n * s.gain);
      }
      // the furnace and the fire breath
      if (furnace.on) {
        uniforms.uPts.value[k].set(furnace.pos.x, furnace.pos.y, furnace.pos.z, 0.9);
        uniforms.uPtCol.value[k].set(furnaceCol.r, furnaceCol.g, furnaceCol.b).multiplyScalar(pg * (vc.furnaceGain ?? 0.05) * furnace.power);
      } else uniforms.uPts.value[k].w = 0;
      k++;
      const bl = dress && dress.enabled ? dress.breathLight : null;
      if (bl && bl.intensity > 0.05) {
        uniforms.uPts.value[k].set(bl.position.x, bl.position.y, bl.position.z, 1.6);
        uniforms.uPtCol.value[k].set(1, 0.5, 0.18).multiplyScalar(pg * (vc.breathGain ?? 0.04) * bl.intensity);
      } else uniforms.uPts.value[k].w = 0;
      k++;
      for (; k < MAX_PTS; k++) uniforms.uPts.value[k].w = 0;
      renderMarch();
    },
  };
  return V;
}
