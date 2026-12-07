// Parametric colour grade for the world, added to the post chain's Finish pass without replacing it: the extra
// uniforms and a few lines of GLSL are spliced into whatever fragment shader the pass has (other systems add their
// own screen effects to the same pass). If the anchor line is not found the grade is skipped and the look falls
// back to the pass's own saturation / tint / warmth / contrast.
//   split toning          shadows lean teal, highlights lean warm (separate tints, one amount)
//   selective saturation  warm hues (oxblood cape, banners, fire, rust) are pushed harder than the cool stone
//   toe                   a soft S-curve so the dark stone keeps weight without crushing
// setZone(k): 0 = exterior look, 1 = hall look (crossfaded as the knight walks through the gate).
import * as THREE from 'three';
import ATMOS, { GRADE, POST } from './settings.js';

const ANCHOR = 'vec2 d = vUv - 0.5;';
const lerp = (a, b, k) => a + (b - a) * k;

export function installGrade(post) {
  const finish = post?.finish;
  const mat = finish?.material;
  if (!mat || !mat.fragmentShader.includes(ANCHOR) || mat.userData.worldGrade) return { ok: false, setZone() {} };
  const u = {
    uShadowTint: { value: new THREE.Vector3(1, 1, 1) },
    uHighTint: { value: new THREE.Vector3(1, 1, 1) },
    uSplit: { value: 0 },
    uWarmSat: { value: 0 },
    uCoolSat: { value: 0 },
    uToe: { value: 0 },
  };
  Object.assign(mat.uniforms, u);
  if (finish.uniforms !== mat.uniforms) Object.assign(finish.uniforms, u);
  mat.fragmentShader =
    'uniform vec3 uShadowTint; uniform vec3 uHighTint; uniform float uSplit; uniform float uWarmSat; uniform float uCoolSat; uniform float uToe;\n' +
    mat.fragmentShader.replace(
      ANCHOR,
      `{
        vec3 g = clamp(c.rgb, 0.0, 1.0);
        g = mix(g, g * g * (3.0 - 2.0 * g), uToe);
        float gl = dot(g, vec3(0.2126, 0.7152, 0.0722));
        g *= mix(vec3(1.0), mix(uShadowTint, uHighTint, smoothstep(0.12, 0.7, gl)), uSplit);
        gl = dot(g, vec3(0.2126, 0.7152, 0.0722));
        float warm = clamp((g.r - max(g.g, g.b)) * 4.0, 0.0, 1.0);
        float cool = clamp((min(g.g, g.b) - g.r) * 4.0, 0.0, 1.0);
        c.rgb = mix(vec3(gl), g, 1.0 + uWarmSat * warm + uCoolSat * cool);
      }
      ${ANCHOR}`,
    );
  mat.userData.worldGrade = true;
  mat.needsUpdate = true;
  const base = { saturation: POST.saturation, contrast: POST.contrast, vignette: POST.vignette, warmth: POST.warmth };
  const hall = { ...base, ...(ATMOS.hall?.grade ?? {}) };
  const fu = mat.uniforms;
  const api = {
    ok: true,
    uniforms: u,
    zone: -1,
    setZone(k) {
      if (Math.abs(k - api.zone) < 1e-3) return;
      api.zone = k;
      const a = GRADE.exterior, b = GRADE.hall;
      u.uShadowTint.value.set(lerp(a.shadowTint[0], b.shadowTint[0], k), lerp(a.shadowTint[1], b.shadowTint[1], k), lerp(a.shadowTint[2], b.shadowTint[2], k));
      u.uHighTint.value.set(lerp(a.highTint[0], b.highTint[0], k), lerp(a.highTint[1], b.highTint[1], k), lerp(a.highTint[2], b.highTint[2], k));
      u.uSplit.value = lerp(a.split, b.split, k);
      u.uWarmSat.value = lerp(a.warmSat, b.warmSat, k);
      u.uCoolSat.value = lerp(a.coolSat, b.coolSat, k);
      u.uToe.value = lerp(a.toe, b.toe, k);
      for (const key of ['saturation', 'contrast', 'vignette', 'warmth']) if (fu[key]) fu[key].value = lerp(base[key], hall[key], k);
    },
  };
  api.setZone(0);
  return api;
}
