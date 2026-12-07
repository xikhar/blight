// Post-processing chain: scene -> NaN/Inf sanitiser -> GTAO -> bloom -> tone map / sRGB output + finish.
// VFX pass: the Finish shader also carries the screen effects as uniforms (no extra passes): shockwave refraction,
// heat haze, radial blur, chromatic aberration, cutscene depth of field (reads the AO depth pre-pass), damage vignette, flash.
// Cost notes (perf pass):
//   - only the scene target is multisampled; it is resolved once by the sanitiser, and every later fullscreen pass
//     works on plain (non-MSAA) half-float targets (before, each of them wrote into a 4x target and resolved it)
//   - tone mapping + sRGB (three's OutputPass) and the finish are ONE fullscreen pass
//   - setQuality({ msaa, ao, aoScale, aoSamples, bloom }) switches the tier at run time (src/quality.js)
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';

// display-space finish: vignette, a touch of teal/orange split toning, fine grain
const FinishShader = {
  uniforms: {
    tDiffuse: { value: null }, toneMappingExposure: { value: 1 }, vignette: { value: 0.4 }, grain: { value: 0.02 }, time: { value: 0 }, saturation: { value: 1 }, tint: { value: new THREE.Vector3(1, 1, 1) }, warmth: { value: 0.012 }, contrast: { value: 1 },
    // ---- screen effects (VFX pass, driven by src/vfx/screen.js; all zero = the plain finish, each one skipped by a uniform branch)
    uFxTime: { value: 0 }, uAspect: { value: 1 },
    uCA: { value: 0 }, // chromatic aberration: UV offset at the frame edge
    uBlur: { value: 0 }, uBlurC: { value: new THREE.Vector2(0.5, 0.5) }, // radial blur toward a screen point
    uShock: { value: [new THREE.Vector4(0.5, 0.5, 0, 0), new THREE.Vector4(0.5, 0.5, 0, 0)] }, uShockW: { value: 0.07 }, // refraction rings: centre uv, radius, amplitude
    uHeat: { value: [new THREE.Vector4(0.5, 0.5, 0.1, 0), new THREE.Vector4(0.5, 0.5, 0.1, 0), new THREE.Vector4(0.5, 0.5, 0.1, 0), new THREE.Vector4(0.5, 0.5, 0.1, 0)] }, // heat haze blobs: centre uv, radius, amplitude (0-1: effects, 2: the furnace, 3: the nearest fire)
    uKnee: { value: new THREE.Vector2(1.5, 1.9) }, uSoftClip: { value: 0.86 }, // fix round: HDR highlight shoulder (start, range) before the tone map; display-space soft clip (start)
    uLift: { value: 0 }, uLiftCol: { value: new THREE.Vector3(0.6, 0.8, 1.0) }, // lighting pass: a small tinted black-point lift (no crushed blacks in the hall's corners)
    uFlash: { value: new THREE.Vector4(1, 1, 1, 0) }, // rgb, amount (display space)
    uDamage: { value: 0 }, // red-black edge vignette (hit pulse + low health)
    tFxDepth: { value: null }, uDof: { value: new THREE.Vector4(10, 4, 0, 0) }, uNearFarFx: { value: new THREE.Vector2(0.1, 1600) }, uTexel: { value: new THREE.Vector2(1, 1) }, // cutscene depth of field: focus m, range m, max blur px, on
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float vignette; uniform float grain; uniform float time; uniform float saturation; uniform vec3 tint; uniform float warmth; uniform float contrast; varying vec2 vUv;
    #include <tonemapping_pars_fragment>
    uniform float uFxTime; uniform float uAspect; uniform float uCA; uniform float uBlur; uniform vec2 uBlurC; uniform vec4 uShock[2]; uniform float uShockW; uniform vec4 uHeat[4]; uniform float uLift; uniform vec3 uLiftCol; uniform vec2 uKnee; uniform float uSoftClip;
    uniform vec4 uFlash; uniform float uDamage; uniform sampler2D tFxDepth; uniform vec4 uDof; uniform vec2 uNearFarFx; uniform vec2 uTexel;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + time) * 43758.5453); }
    void main(){
      // ---- screen-space distortion of the lookup (shockwave refraction rings, heat haze), then blur / CA / DoF on the HDR scene
      vec2 uv = vUv;
      vec2 asp = vec2(uAspect, 1.0);
      for (int i = 0; i < 2; i++) {
        if (uShock[i].w > 0.0) {
          vec2 dd = (vUv - uShock[i].xy) * asp; float r = length(dd) + 1e-5;
          float b = (r - uShock[i].z) / uShockW;
          uv -= (dd / r) / asp * exp(-b * b) * uShock[i].w;
        }
      }
      for (int i = 0; i < 4; i++) {
        if (uHeat[i].w > 0.0) {
          vec2 dd = (vUv - uHeat[i].xy) * asp;
          float m = smoothstep(uHeat[i].z, 0.0, length(dd));
          float w1 = sin(vUv.y * 70.0 - uFxTime * 9.0 + sin(vUv.x * 38.0 + uFxTime * 3.1) * 2.2);
          float w2 = sin(vUv.x * 54.0 + uFxTime * 6.3 + sin(vUv.y * 44.0 - uFxTime * 4.4) * 1.9);
          uv += vec2(w1, w2 * 0.6) * m * uHeat[i].w;
        }
      }
      vec4 c = texture2D(tDiffuse, uv);
      if (uBlur > 0.0) {
        vec2 dir = (uBlurC - uv) * uBlur;
        float j = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        vec3 acc = c.rgb;
        for (int i = 1; i < 8; i++) acc += texture2D(tDiffuse, uv + dir * ((float(i) + j) / 8.0)).rgb;
        c.rgb = acc / 8.0;
      }
      if (uDof.w > 0.5) {
        float dz = texture2D(tFxDepth, uv).x;
        float z = uNearFarFx.x * uNearFarFx.y / (uNearFarFx.y - dz * (uNearFarFx.y - uNearFarFx.x));
        float coc = clamp((abs(z - uDof.x) - uDof.y * 0.5) / max(uDof.y, 0.01), 0.0, 1.0) * uDof.z;
        if (coc > 0.4) {
          vec3 acc = c.rgb;
          float j = fract(sin(dot(gl_FragCoord.xy, vec2(63.7264, 10.873))) * 43758.5453) * 6.2832;
          for (int i = 0; i < 8; i++) {
            float a = j + float(i) * 2.39996; float rr = sqrt((float(i) + 0.5) / 8.0) * coc;
            acc += texture2D(tDiffuse, uv + vec2(cos(a), sin(a)) * rr * uTexel).rgb;
          }
          c.rgb = acc / 9.0;
        }
      }
      if (uCA > 0.0) {
        vec2 o = (uv - 0.5) * uCA * (0.4 + 1.6 * dot(uv - 0.5, uv - 0.5) * 2.0);
        c.r = texture2D(tDiffuse, uv + o).r;
        c.b = texture2D(tDiffuse, uv - o).b;
      }
      // highlight shoulder (hue-preserving): the brightest channel rolls off from uKnee.x toward uKnee.x + uKnee.y, the
      // other two keep their ratio. Stacked additive fire (the breath, a brazier's core) used to reach 10+ here, which
      // ACES turns into flat white; now the core stays a hot yellow with its noise still in it. Bloom has already been
      // added from the un-compressed scene, so halos are as wide as before.
      { float hm = max(c.r, max(c.g, c.b)); if (hm > uKnee.x) c.rgb *= (uKnee.x + (hm - uKnee.x) / (1.0 + (hm - uKnee.x) / uKnee.y)) / hm; }
      // (was three's OutputPass: tone map the HDR scene, then encode to sRGB; the finish below is display-space)
      #ifdef LINEAR_TONE_MAPPING
        c.rgb = LinearToneMapping(c.rgb);
      #elif defined(REINHARD_TONE_MAPPING)
        c.rgb = ReinhardToneMapping(c.rgb);
      #elif defined(CINEON_TONE_MAPPING)
        c.rgb = CineonToneMapping(c.rgb);
      #elif defined(ACES_FILMIC_TONE_MAPPING)
        c.rgb = ACESFilmicToneMapping(c.rgb);
      #elif defined(AGX_TONE_MAPPING)
        c.rgb = AgXToneMapping(c.rgb);
      #elif defined(NEUTRAL_TONE_MAPPING)
        c.rgb = NeutralToneMapping(c.rgb);
      #endif
      #ifdef SRGB_TRANSFER
        c = sRGBTransferOETF(c);
      #endif
      float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      // grade: desaturate toward a grey-green cast, a little contrast, shadows lean cool-green, highlights lean warm
      c.rgb = mix(vec3(l), c.rgb, saturation) * tint;
      c.rgb = (c.rgb - 0.5) * contrast + 0.5;
      if (uLift > 0.0) { float ll = dot(max(c.rgb, 0.0), vec3(0.2126, 0.7152, 0.0722)); c.rgb = max(c.rgb, 0.0) + uLiftCol * uLift * (1.0 - smoothstep(0.0, 0.22, ll)); }
      c.rgb += (vec3(-1.0, 0.45, 0.6) * (1.0 - smoothstep(0.0, 0.45, l)) + vec3(1.0, 0.35, -1.0) * smoothstep(0.5, 1.0, l)) * warmth;
      vec2 d = vUv - 0.5;
      // display soft clip (after the world grade, which is spliced in above the line before this one): the last few
      // percent roll off instead of clipping flat; flashes are added after this
      { vec3 over = max(c.rgb - uSoftClip, 0.0); c.rgb = min(c.rgb, vec3(uSoftClip)) + over / (1.0 + over / (0.972 - uSoftClip)); }
      c.rgb *= 1.0 - vignette * smoothstep(0.25, 0.95, dot(d, d) * 2.2);
      if (uDamage > 0.0) { float ev = smoothstep(0.12, 0.8, dot(d, d) * 2.0); c.rgb = mix(c.rgb, c.rgb * vec3(0.85, 0.1, 0.06) + vec3(0.2, 0.0, 0.0), ev * uDamage); }
      c.rgb += uFlash.rgb * uFlash.w;
      c.rgb += (hash(gl_FragCoord.xy) - 0.5) * grain;
      gl_FragColor = vec4(max(c.rgb, 0.0), c.a);
    }`,
};

// Scene-colour sanitiser, first pass after the scene render. One non-finite texel in the HDR target (a degenerate
// tangent frame, a 0/0 in any material) would be smeared over the whole frame by the bloom mip chain and the AO blend:
// here it is replaced by the average of its finite neighbours (black if there are none) and every value is clamped
// to a finite ceiling, so a bad pixel can never cost more than itself.
const SanitizeShader = {
  uniforms: { tDiffuse: { value: null }, texel: { value: new THREE.Vector2(1, 1) }, ceiling: { value: 64 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 texel; uniform float ceiling; varying vec2 vUv;
    // (comparisons instead of isnan alone: some drivers fold isnan() away under fast-math)
    bool bad(vec3 v){ return any(isnan(v)) || any(isinf(v)) || !(v.r == v.r && v.g == v.g && v.b == v.b) || !(abs(v.r) + abs(v.g) + abs(v.b) < 1.0e30); }
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      if (bad(c.rgb)) {
        vec3 sum = vec3(0.0); float n = 0.0;
        for (int i = 0; i < 4; i++) {
          vec2 o = i == 0 ? vec2(texel.x, 0.0) : i == 1 ? vec2(-texel.x, 0.0) : i == 2 ? vec2(0.0, texel.y) : vec2(0.0, -texel.y);
          vec3 s = texture2D(tDiffuse, vUv + o).rgb;
          if (!bad(s)) { sum += s; n += 1.0; }
        }
        c.rgb = n > 0.0 ? sum / n : vec3(0.0);
      }
      if (!(c.a == c.a) || isinf(c.a)) c.a = 1.0;
      gl_FragColor = vec4(clamp(c.rgb, vec3(0.0), vec3(ceiling)), c.a);
    }`,
};

const CopyShader = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: SanitizeShader.vertexShader,
  fragmentShader: 'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tDiffuse, vUv); }',
};

/** Scene -> its own multisampled HDR target -> (resolve) -> sanitiser -> the composer's plain buffer. */
class ScenePass extends Pass {
  constructor(scene, camera, target, sanitizeOn) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.target = target;
    this.needsSwap = true;
    this.sanitize = new THREE.ShaderMaterial({ uniforms: THREE.UniformsUtils.clone(SanitizeShader.uniforms), vertexShader: SanitizeShader.vertexShader, fragmentShader: SanitizeShader.fragmentShader, depthTest: false, depthWrite: false });
    this.copy = new THREE.ShaderMaterial({ uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms), vertexShader: CopyShader.vertexShader, fragmentShader: CopyShader.fragmentShader, depthTest: false, depthWrite: false });
    this.sanitizeEnabled = sanitizeOn;
    this.quad = new FullScreenQuad(this.sanitize);
  }
  render(renderer, writeBuffer) {
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    renderer.clear(true, true, true);
    renderer.render(this.scene, this.camera);
    const m = this.sanitizeEnabled ? this.sanitize : this.copy;
    m.uniforms.tDiffuse.value = this.target.texture;
    this.quad.material = m;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
    renderer.autoClear = auto;
  }
  setSize() {
    /* the owner sizes the scene target (it carries the pixel ratio) */
  }
  dispose() {
    this.sanitize.dispose();
    this.copy.dispose();
    this.quad.dispose();
  }
}

const TONE_DEFINES = { [THREE.LinearToneMapping]: 'LINEAR_TONE_MAPPING', [THREE.ReinhardToneMapping]: 'REINHARD_TONE_MAPPING', [THREE.CineonToneMapping]: 'CINEON_TONE_MAPPING', [THREE.ACESFilmicToneMapping]: 'ACES_FILMIC_TONE_MAPPING', [THREE.AgXToneMapping]: 'AGX_TONE_MAPPING', [THREE.NeutralToneMapping]: 'NEUTRAL_TONE_MAPPING' };

export function createPost({ renderer, scene, camera, config }) {
  const pc = config.render.post;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const q = { msaa: pc.msaa ?? 4, ao: true, aoScale: pc.ao?.resolutionScale ?? 1, aoSamples: 12, bloom: true };
  // the scene renders here (MSAA); everything after it runs on the composer's plain targets
  const sceneTarget = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: q.msaa });
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 0, depthBuffer: false });
  const composer = new EffectComposer(renderer, target);
  const scenePass = new ScenePass(scene, camera, sceneTarget, pc.sanitize !== false);
  const sanitize = scenePass.sanitize;
  sanitize.uniforms.texel.value.set(1 / size.x, 1 / size.y);
  composer.addPass(scenePass);

  let gtao = null;
  if (pc.ssao) {
    gtao = new GTAOPass(scene, camera, Math.round(size.x * q.aoScale), Math.round(size.y * q.aoScale));
    // AO resolution: the pass (normal / depth pre-pass, AO, denoise) runs at aoScale of the frame; its result is
    // blended over the full-resolution frame with a bilinear read
    const gSetSize = gtao.setSize.bind(gtao);
    gtao.setSize = (w, h) => gSetSize(Math.max(1, Math.round(w * q.aoScale)), Math.max(1, Math.round(h * q.aoScale)));
    // The pass draws its normal/depth pre-pass with one override MeshNormalMaterial, which knows nothing about
    // alpha-tested materials: the cut-away parts of the tattered cloth would still write depth + normals and get
    // AO blended over whatever is behind them (a pale ghost of the un-cut panel). Alpha-tested meshes therefore
    // opt out of the override for that pass and draw with a normal-writing material that honours their cutout.
    const cutouts = new WeakMap();
    const swapped = [];
    const hidden = [];
    const cutoutNormal = (src) => {
      let m = cutouts.get(src);
      if (!m) {
        m = new THREE.ShaderMaterial({
          uniforms: { map: { value: src.map }, cut: { value: src.alphaTest }, uvT: { value: src.map.matrix } },
          vertexShader: 'uniform mat3 uvT; varying vec3 vN; varying vec2 vUv; void main(){ vN = normalMatrix * normal; vUv = (uvT * vec3(uv, 1.0)).xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
          fragmentShader: 'uniform sampler2D map; uniform float cut; varying vec3 vN; varying vec2 vUv; void main(){ if (texture2D(map, vUv).a < cut) discard; vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0); gl_FragColor = vec4(n * 0.5 + 0.5, 1.0); }',
          side: src.side,
          blending: THREE.NoBlending,
        });
        m.allowOverride = false;
        cutouts.set(src, m);
      }
      return m;
    };
    const hide = gtao._overrideVisibility.bind(gtao);
    const show = gtao._restoreVisibility.bind(gtao);
    // the visitors are created once (no closures per frame)
    const hideVisitor = (o) => {
      if (!(o.isMesh || o.isSprite)) return;
      if (o.userData.noAO || (o.material && !Array.isArray(o.material) && (o.material.transparent || o.material.depthWrite === false))) hidden.push(o);
      // prop cells whose nearest surface is beyond api.aoRange: a 0.35 m AO radius is far below a pixel out there
      else if (o.userData.lod && o.userData.lod.near > api.aoRange) hidden.push(o);
    };
    const swapVisitor = (o) => {
      const m = o.material;
      if (o.isMesh && !o.isSkinnedMesh && m && !Array.isArray(m) && m.alphaTest > 0 && m.map) swapped.push(o, m);
    };
    let shadowAuto = true;
    gtao._overrideVisibility = () => {
      hide();
      // the pre-pass is a second renderer.render() of the scene: without this it re-rendered (and re-blurred) the
      // whole shadow map every frame for a pass that never samples it
      shadowAuto = renderer.shadowMap.autoUpdate;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      api.onPrePass?.(true); // LOD swaps for the pre-pass (src/perf.js)
      // world: sky, matte cards, particles and other see-through layers must not write normals / depth for the AO
      scene.traverseVisible(hideVisitor);
      for (let i = 0; i < hidden.length; i++) hidden[i].visible = false;
      scene.traverseVisible(swapVisitor);
      for (let i = 0; i < swapped.length; i += 2) swapped[i].material = cutoutNormal(swapped[i + 1]);
    };
    gtao._restoreVisibility = () => {
      for (let i = 0; i < swapped.length; i += 2) swapped[i].material = swapped[i + 1];
      swapped.length = 0;
      for (let i = 0; i < hidden.length; i++) hidden[i].visible = true;
      hidden.length = 0;
      api.onPrePass?.(false);
      renderer.shadowMap.autoUpdate = shadowAuto;
      show();
    };
    gtao.updateGtaoMaterial({ radius: pc.ao?.radius ?? 0.35, distanceExponent: 1.5, thickness: pc.ao?.thickness ?? 1.2, scale: pc.ao?.scale ?? 1.1, samples: q.aoSamples });
    gtao.blendIntensity = pc.ao?.intensity ?? 0.85;
    composer.addPass(gtao);
  }
  let bloom = null;
  if (pc.bloom) {
    bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), pc.bloomStrength, pc.bloomRadius, pc.bloomThreshold);
    // lighting pass: a soft wide tail for fire. The narrow mips keep the hot core tight, the wide ones carry a warm halo
    if (pc.bloomFactors) bloom.compositeMaterial.uniforms.bloomFactors.value = pc.bloomFactors;
    // fix round: the bloom's bright pass is hue-preservingly capped, so a wall of stacked additive fire feeds the mip
    // chain like one flame, not like twenty (the halo of the breath no longer whites out a quarter of the frame)
    {
      const hp = bloom.materialHighPassFilter, anchor = 'gl_FragColor = mix( outputColor, texel, alpha );';
      if (hp && hp.fragmentShader.includes(anchor)) {
        hp.uniforms.uBloomMax = { value: pc.bloomMax ?? 5 };
        hp.fragmentShader = 'uniform float uBloomMax;\n' + hp.fragmentShader.replace(anchor, 'float bm = max( texel.r, max( texel.g, texel.b ) ); vec4 capped = vec4( texel.rgb * min( 1.0, uBloomMax / max( bm, 1e-4 ) ), texel.a ); gl_FragColor = mix( outputColor, capped, alpha );');
        hp.needsUpdate = true;
      }
    }
    if (pc.bloomTints) pc.bloomTints.forEach((t, i) => bloom.bloomTintColors[i]?.set(t[0], t[1], t[2]));
    composer.addPass(bloom);
  }
  // tone mapping + sRGB + finish in one pass (the defines mirror three's OutputPass)
  const finish = new ShaderPass(FinishShader);
  finish.material.toneMapped = false; // the shader tone maps itself; three must not prepend its own tone-mapping block as well
  finish.uniforms.vignette.value = pc.vignette ?? 0;
  finish.uniforms.grain.value = pc.grain ?? 0;
  if (pc.saturation !== undefined) finish.uniforms.saturation.value = pc.saturation;
  if (pc.tint) finish.uniforms.tint.value.set(...pc.tint);
  if (pc.warmth !== undefined) finish.uniforms.warmth.value = pc.warmth;
  if (pc.contrast !== undefined) finish.uniforms.contrast.value = pc.contrast;
  if (pc.lift !== undefined) finish.uniforms.uLift.value = pc.lift;
  if (pc.liftColor) finish.uniforms.uLiftCol.value.set(...pc.liftColor);
  let toneKey = null;
  const syncOutput = () => {
    finish.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;
    const key = `${renderer.toneMapping}|${renderer.outputColorSpace}`;
    if (key === toneKey) return;
    toneKey = key;
    const d = {};
    if (THREE.ColorManagement.getTransfer(renderer.outputColorSpace) === THREE.SRGBTransfer) d.SRGB_TRANSFER = '';
    if (TONE_DEFINES[renderer.toneMapping]) d[TONE_DEFINES[renderer.toneMapping]] = '';
    finish.material.defines = d;
    finish.material.needsUpdate = true;
  };
  syncOutput();
  composer.addPass(finish);
  // FXAA on the display-space image: MSAA on the HDR scene target leaves stair-steps on very bright edges (embers, rims,
  // firelit metal) and on anything alpha-tested; this cleans up what the resolve cannot
  const fxaa = new FXAAPass();
  composer.addPass(fxaa);

  const api = {
    composer,
    scenePass,
    sceneTarget,
    sanitize,
    gtao,
    bloom,
    finish,
    quality: q,
    bloomBase: pc.bloomStrength,
    /** Mood multiplier on the bloom strength (src/vfx/mood.js). */
    setMoodBloom(k) { if (bloom) bloom.strength = api.bloomBase * k; },
    onPrePass: null,
    aoRange: 45, // m: prop cells further than this are left out of the AO pre-pass
    enabled: pc.enabled,
    setSize(w, h) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
      renderer.getDrawingBufferSize(size);
      sceneTarget.setSize(size.x, size.y);
      sanitize.uniforms.texel.value.set(1 / size.x, 1 / size.y);
    },
    /** Tier switches: { msaa: 0|2|4, ao: bool, aoScale: 0.5|1, aoSamples, bloom: bool }. Reallocates only what changed. */
    setQuality(n = {}) {
      if (n.msaa !== undefined && n.msaa !== q.msaa) {
        q.msaa = n.msaa;
        sceneTarget.samples = n.msaa;
        sceneTarget.dispose(); // re-created with the new sample count on the next render
      }
      if (gtao) {
        if (n.ao !== undefined) gtao.enabled = (q.ao = !!n.ao);
        if (n.aoSamples !== undefined && n.aoSamples !== q.aoSamples) gtao.updateGtaoMaterial({ samples: (q.aoSamples = n.aoSamples) });
        if (n.aoScale !== undefined && n.aoScale !== q.aoScale) {
          q.aoScale = n.aoScale;
          gtao.setSize(size.x, size.y);
        }
      }
      if (bloom && n.bloom !== undefined) bloom.enabled = (q.bloom = !!n.bloom);
    },
    /** Screen-effect uniforms of the Finish pass (src/vfx/screen.js drives them). */
    fx: finish.uniforms,
    render(dt) {
      finish.uniforms.time.value = (finish.uniforms.time.value + dt) % 10;
      finish.uniforms.uFxTime.value = (finish.uniforms.uFxTime.value + dt) % 600;
      finish.uniforms.uAspect.value = size.x / Math.max(size.y, 1);
      finish.uniforms.uTexel.value.set(1 / size.x, 1 / size.y);
      if (this.enabled) {
        syncOutput();
        composer.render(dt);
      } else renderer.render(scene, camera);
    },
  };
  return api;
}
