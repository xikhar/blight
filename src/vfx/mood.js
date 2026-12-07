// Room mood on top of the world's own zone blend: phase 2 dims the hall and turns it ember red, the shafts gutter,
// bloom opens up a little; victory lets the cold light back in and thins the haze.
// Lighting pass: the LIGHTS, fog, probes and exposure are written by the world's light director (world/lighting.js);
// this module only owns the envelopes (ember / victory / dip, handed to the director as `lighting.mood`) and the
// post-side of the mood (bloom, grade), which it restores to the zone's own values once when it ends.
import ATMOS, { POST, GRADE } from '../world/settings.js';

const lerp = (a, b, k) => a + (b - a) * k;

export function createMood({ world, post }) {
  const hc = ATMOS.hall;
  const tint0 = post.finish.uniforms.tint.value.clone();
  const gradeHall = { ...POST, ...(hc.grade || {}) };
  const M = {
    ember: 0, emberTarget: 0, victory: 0, victoryTarget: 0, dip: 0, _dipT: 1e9, _dipDur: 1, _dipAmt: 0, time: 0, dirty: false,
    setEmber(k) { M.emberTarget = k; },
    setVictory(k) { M.victoryTarget = k; },
    /** A short exposure dip (the breath before the detonation). */
    dim(amount, dur) { M._dipAmt = amount; M._dipDur = dur; M._dipT = 0; },
    reset(instant = true) { M.emberTarget = 0; M.victoryTarget = 0; M._dipT = 1e9; if (instant) { M.ember = 0; M.victory = 0; M.dirty = true; } },
    update(dt) {
      M.time += dt;
      M.ember += (M.emberTarget - M.ember) * (1 - Math.exp(-(M.emberTarget > M.ember ? 1.4 : 0.5) * dt));
      M.victory += (M.victoryTarget - M.victory) * (1 - Math.exp(-0.25 * dt));
      M._dipT += dt;
      const dipK = M._dipT < M._dipDur ? Math.sin(Math.PI * Math.min(M._dipT / M._dipDur, 1)) : 0;
      M.dip = M._dipAmt * dipK;
      const e = M.ember, v = M.victory;
      // the light director reads these next frame (lights, fog, probe, exposure, volumetric shafts, rim)
      const lm = world.lighting?.mood;
      if (lm) { lm.ember = e > 0.003 ? e : 0; lm.victory = v > 0.003 ? v : 0; lm.dip = M.dip > 0.003 ? M.dip : 0; }
      const active = e > 0.003 || v > 0.003 || M.dip > 0.003;
      if (!active && !M.dirty) return;
      const z = world.zone, ez = e * z, vz = v * z;
      // the card shafts of the low tier gutter with the room
      const flick = 0.5 + 0.5 * Math.sin(M.time * 7.3) * Math.sin(M.time * 2.9 + 1.7) * Math.sin(M.time * 13.1);
      const sh = world.hall?.shafts?.material?.uniforms?.uAmt;
      if (sh) sh.value = (1 - ez * (0.35 + 0.5 * flick)) * (1 + 0.8 * vz);
      post.setMoodBloom?.(1 + 0.3 * ez);
      const fu = post.finish.uniforms;
      fu.warmth.value = lerp(POST.warmth, gradeHall.warmth, z) + 0.03 * ez + 0.015 * vz;
      fu.saturation.value = lerp(POST.saturation, gradeHall.saturation, z) + 0.03 * ez - 0.06 * vz;
      fu.tint.value.set(tint0.x * (1 + 0.03 * ez), tint0.y * (1 - 0.02 * ez), tint0.z * (1 - 0.05 * ez));
      const st = fu.uShadowTint?.value; // the world grade's split toning: shadows lean teal normally, a deep warm brown in phase 2
      if (st) { const a = GRADE.exterior.shadowTint, b = GRADE.hall.shadowTint; st.set(lerp(lerp(a[0], b[0], z), 1.06, ez), lerp(lerp(a[1], b[1], z), 0.95, ez), lerp(lerp(a[2], b[2], z), 0.9, ez)); }
      M.dirty = active; // one more pass at exactly zero restores the zone's own values
    },
  };
  return M;
}
