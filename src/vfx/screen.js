// Screen effects: envelopes for the Finish pass's uniforms (src/post.js). Nothing here adds a pass.
//   shock(pos, radiusM, dur, amp)    refraction ring that expands from a world point
//   heat(slot, pos, radiusM, amp)    heat-haze blob at a world point (set every frame while it burns; decays by itself)
//   radialBlur(pos | null, amt, dur) 8-tap blur toward a world point (screen centre when null)
//   ca(amt, dur)  flash(r, g, b, amt, dur)  damage(amt, dur)  lowHealth(frac)
//   cutscene(active, dof)            grain + a trace of CA, depth of field from the AO depth pre-pass
import * as THREE from 'three';

const _v = new THREE.Vector3();

export function createScreen({ post, camera }) {
  const U = post.fx;
  const base = { grain: U.grain.value };
  const S = {
    enabled: true, distortion: true, dof: true,
    _ca: 0, _caDur: 0.2, _caPeak: 0, _caT: 1e9, caHold: 0,
    _blur: 0, _blurDur: 0.3, _blurT: 1e9, _blurPos: new THREE.Vector3(), _blurWorld: false,
    shocks: [0, 1].map(() => ({ t: 1e9, dur: 0.4, amp: 0, r: 4, pos: new THREE.Vector3() })),
    heats: [0, 1, 2, 3].map(() => ({ amp: 0, r: 1, pos: new THREE.Vector3() })), // 0-1: effects; 2: the furnace; 3: the nearest fire (lighting pass)
    _flash: 0, _flashDur: 0.1, _flashT: 1e9,
    _dmg: 0, _dmgDur: 0.3, _dmgT: 1e9, low: 0, time: 0,
    cut: false, cutAmt: 0, dofState: null,
    ca(amt, dur = 0.2) { if (amt >= S._caPeak * Math.max(1 - S._caT / S._caDur, 0)) { S._caPeak = amt; S._caDur = dur; S._caT = 0; } },
    radialBlur(pos, amt, dur = 0.4) { S._blur = amt; S._blurDur = dur; S._blurT = 0; S._blurWorld = !!pos; if (pos) S._blurPos.copy(pos); },
    shock(pos, radius, dur = 0.4, amp = 0.02) {
      const s = S.shocks[0].t / S.shocks[0].dur >= S.shocks[1].t / S.shocks[1].dur ? S.shocks[0] : S.shocks[1];
      s.t = 0; s.dur = dur; s.amp = amp; s.r = radius; s.pos.copy(pos);
    },
    heat(slot, pos, radius, amp) { const h = S.heats[slot]; h.pos.copy(pos); h.r = radius; h.amp = Math.max(h.amp, amp); },
    flash(r, g, b, amt, dur = 0.09) { U.uFlash.value.set(r, g, b, 0); S._flash = amt; S._flashDur = dur; S._flashT = 0; },
    damage(amt, dur = 0.35) { S._dmg = amt; S._dmgDur = dur; S._dmgT = 0; },
    lowHealth(frac) { S.low = frac; },
    cutscene(active, dof) { S.cut = active; S.dofState = dof || null; },
    reset() { S._caT = S._blurT = S._flashT = S._dmgT = 1e9; for (const s of S.shocks) s.t = 1e9; for (const h of S.heats) h.amp = 0; S.low = 0; },
    update(dt, realDt = dt) {
      S.time += realDt;
      const rd = realDt;
      S.cutAmt += ((S.cut ? 1 : 0) - S.cutAmt) * (1 - Math.exp(-4 * rd));
      // chromatic aberration
      S._caT += rd;
      U.uCA.value = S.enabled ? S._caPeak * Math.max(1 - S._caT / S._caDur, 0) ** 2 + S.caHold + 0.0012 * S.cutAmt : 0;
      // radial blur
      S._blurT += rd;
      const bk = Math.max(1 - S._blurT / S._blurDur, 0);
      U.uBlur.value = S.enabled ? S._blur * bk * bk : 0;
      if (U.uBlur.value > 0) {
        if (S._blurWorld) { _v.copy(S._blurPos).project(camera); U.uBlurC.value.set(THREE.MathUtils.clamp(_v.x * 0.5 + 0.5, -0.3, 1.3), THREE.MathUtils.clamp(_v.y * 0.5 + 0.5, -0.3, 1.3)); }
        else U.uBlurC.value.set(0.5, 0.5);
      }
      const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) * 2;
      for (let i = 0; i < 2; i++) {
        // shock rings
        const s = S.shocks[i], u = U.uShock.value[i];
        s.t += dt;
        const k = s.t / s.dur;
        if (k < 1 && S.enabled && S.distortion) {
          _v.copy(s.pos).applyMatrix4(camera.matrixWorldInverse);
          const z = -_v.z;
          if (z > 0.3) {
            const scr = 1 / (z * tanH);
            _v.copy(s.pos).project(camera);
            u.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5, s.r * (1 - (1 - k) ** 3) * scr, s.amp * (1 - k) * (1 - k) * Math.min(1, 6 * scr * s.r));
          } else u.w = 0;
        } else u.w = 0;
      }
      for (let i = 0; i < 4; i++) {
        // heat haze
        const h = S.heats[i], hu = U.uHeat.value[i];
        if (h.amp > 1e-4 && S.enabled && S.distortion) {
          _v.copy(h.pos).applyMatrix4(camera.matrixWorldInverse);
          const z = -_v.z;
          if (z > 0.3) { const scr = 1 / (z * tanH); _v.copy(h.pos).project(camera); hu.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5, Math.min(h.r * scr, 0.8), h.amp); }
          else hu.w = 0;
          h.amp *= Math.exp(-6 * dt); // must be fed every frame to persist
        } else { hu.w = 0; h.amp = 0; }
      }
      // flash
      S._flashT += rd;
      U.uFlash.value.w = S.enabled ? S._flash * Math.max(1 - S._flashT / S._flashDur, 0) : 0;
      // damage pulse + low-health throb
      S._dmgT += rd;
      const pulse = S._dmg * Math.max(1 - S._dmgT / S._dmgDur, 0);
      const low = S.low > 0 ? S.low * (0.44 + 0.18 * Math.sin(S.time * 4.2)) : 0;
      U.uDamage.value = S.enabled ? Math.min(pulse + low, 0.9) : 0;
      // cutscene: finer grain is the film stock; depth of field from the AO depth pre-pass (absent on the low tier)
      U.grain.value = base.grain + 0.022 * S.cutAmt;
      const d = S.dofState, g = post.gtao;
      const depth = g && g.enabled !== false && post.enabled ? g.depthTexture : null;
      if (S.enabled && S.dof && d && d.enabled && depth && S.cut) {
        U.tFxDepth.value = depth;
        U.uNearFarFx.value.set(camera.near, camera.far);
        const ap = d.aperture ?? 0.5;
        U.uDof.value.set(d.focus, Math.max(1.5, 5 - 3 * ap), (3 + 9 * ap) * (post.sceneTarget.height / 810), 1);
      } else U.uDof.value.w = 0;
    },
  };
  return S;
}
