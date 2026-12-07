// One global wind for the whole scene. Shaders share these uniform objects; JS reads `wind.vec` (m/s, world).
import * as THREE from 'three';
import ATMOS from './settings.js';

const w = ATMOS.wind;
const len = Math.hypot(w.dir[0], w.dir[2]) || 1;
export const wind = {
  dir: new THREE.Vector3(w.dir[0] / len, 0, w.dir[2] / len),
  vec: new THREE.Vector3(),
  gust: 0,
  time: 0,
  // uBanner: accumulated cloth phases (x = the slow swell, y = the hem ripple). Integrated here instead of
  // `uTime * (a + b * uGust)` in the shader: that product's rate has a `uTime * d(uGust)/dt` term which grows with the
  // session clock (after a minute the banners whipped at several Hz).
  uniforms: { uTime: { value: 0 }, uWind: { value: new THREE.Vector3() }, uGust: { value: 0 }, uBanner: { value: new THREE.Vector2() } },
  update(dt) {
    this.time += dt;
    const t = this.time * Math.PI * 2 * w.gustFreq;
    this.gust = Math.max(0, 0.5 + 0.5 * Math.sin(t) * Math.sin(t * 0.37 + 1.3) + 0.25 * Math.sin(t * 2.3 + 0.7));
    const s = w.strength + w.gust * this.gust;
    const sway = Math.sin(t * 0.61) * 0.3;
    this.vec.set((this.dir.x + this.dir.z * sway) * s, 0, (this.dir.z - this.dir.x * sway) * s);
    this.uniforms.uTime.value = this.time;
    this.uniforms.uWind.value.copy(this.vec);
    this.uniforms.uGust.value = this.gust;
    // heavy cloth: swell 0.19 - 0.29 Hz, hem 0.45 - 0.7 Hz (rad / s below), a little livelier in a gust
    this.uniforms.uBanner.value.x += dt * (1.2 + 0.42 * Math.min(this.gust, 1.5));
    this.uniforms.uBanner.value.y += dt * (2.8 + 1.1 * Math.min(this.gust, 1.5));
  },
};
wind.update(0);
export default wind;
