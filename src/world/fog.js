// Height + distance fog for every fogged material: patches three's fog shader chunks (must run before any
// material is compiled). Distance term = FogExp2; height term = analytic integral of an exponentially
// decaying density along the view ray, so the moat fills with mist while the battlements stay clear.
import * as THREE from 'three';

export const fogUniformsGLSL = (f) => `
  const float HF_DENSITY = ${f.heightDensity.toFixed(5)};
  const float HF_BASE = ${f.heightBase.toFixed(3)};
  const float HF_FALLOFF = ${f.heightFalloff.toFixed(3)};
  float worldFogFactor(float density, float dist, vec3 camPos, vec3 wp) {
    float od = density * density * dist * dist;
    // integral of exp(-(y - base) / falloff) along the ray from the camera to the fragment
    float y0 = max(camPos.y, HF_BASE) - HF_BASE;
    float y1 = max(wp.y, HF_BASE) - HF_BASE;
    float dy = y1 - y0;
    float e0 = exp(-y0 / HF_FALLOFF);
    float e1 = exp(-y1 / HF_FALLOFF);
    float avg = abs(dy) > 0.01 ? HF_FALLOFF * (e0 - e1) / dy : e0;
    od += HF_DENSITY * min(dist, 400.0) * avg;
    return 1.0 - exp(-od);
  }`;

const v3 = (a) => `vec3(${a.map((x) => x.toFixed(4)).join(', ')})`;
/** Fog colour by height, depth and direction (mesh materials only; particles keep the flat colour). */
export const fogColorGLSL = (f, sunDir) => {
  const sun = new THREE.Color(f.sunColor ?? 0xffffff);
  return `
  vec3 worldFogColor(vec3 base, float factor, vec3 camPos, vec3 wp) {
    vec3 c = base * mix(${v3(f.lowTint ?? [1, 1, 1])}, vec3(1.0), smoothstep(${(f.lowY ?? -8).toFixed(2)}, ${(f.highY ?? 16).toFixed(2)}, wp.y));
    c *= mix(${v3(f.nearTint ?? [1, 1, 1])}, vec3(1.0), smoothstep(0.05, 0.6, factor));
    float s = pow(max(dot(normalize(wp - camPos), ${v3(sunDir)}), 0.0), ${(f.sunPower ?? 6).toFixed(2)});
    return mix(c, ${v3([sun.r, sun.g, sun.b])} * (0.6 + 0.6 * dot(base, vec3(0.333))) * 1.6, s * ${(f.sunAmount ?? 0).toFixed(3)} * smoothstep(0.1, 0.7, factor));
  }`;
};

export function installWorldFog(fog, keyDir = [0, 1, 0]) {
  const l = Math.hypot(...keyDir) || 1;
  const sunDir = keyDir.map((x) => x / l);
  THREE.ShaderChunk.fog_pars_vertex = `#ifdef USE_FOG
    varying float vFogDepth;
    varying vec3 vFogWorld;
  #endif`;
  THREE.ShaderChunk.fog_vertex = `#ifdef USE_FOG
    vFogDepth = length(mvPosition.xyz);
    vFogWorld = (inverse(viewMatrix) * vec4(mvPosition.xyz, 1.0)).xyz;
  #endif`;
  THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG
    uniform vec3 fogColor;
    varying float vFogDepth;
    varying vec3 vFogWorld;
    #ifdef FOG_EXP2
      uniform float fogDensity;
    #else
      uniform float fogNear;
      uniform float fogFar;
    #endif
    ${fogUniformsGLSL(fog)}
    ${fogColorGLSL(fog, sunDir)}
  #endif`;
  THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogFactor = worldFogFactor(fogDensity, vFogDepth, cameraPosition, vFogWorld);
    #else
      float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
    gl_FragColor.rgb = mix(gl_FragColor.rgb, worldFogColor(fogColor, fogFactor, cameraPosition, vFogWorld), fogFactor);
  #endif`;
}
