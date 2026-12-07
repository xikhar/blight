// Fake ground shadows in the hall, one instanced draw:
//   contact blobs   under the boss's hands, feet, ribcage and pelvis (they fade and spread as the limb lifts)
//   furnace shadows long soft shadows the knight and the six piers throw AWAY from the furnace: the furnace is a
//                   moving light with no shadow map of its own, this is its shadow (length from the light's
//                   height, opacity from its power and distance)
// Instances: 6 boss blobs + 1 knight streak + piers.
import * as THREE from 'three';
import { HALL } from './layout.js';

const LIMBS = ['hand_l', 'hand_r', 'foot_l', 'foot_r'];

export function createFakeShadows({ scene }) {
  const piers = HALL.piers || [];
  const COUNT = 6 + 1 + piers.length;
  const geo = new THREE.InstancedBufferGeometry();
  const base = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2); // x across, z along (uv.y = 1 at -z)
  geo.index = base.index;
  geo.setAttribute('position', base.attributes.position);
  geo.setAttribute('uv', base.attributes.uv);
  // per instance: xz centre, half sizes; direction (cos, sin), opacity, kind (0 blob, 1 streak)
  const aA = new THREE.InstancedBufferAttribute(new Float32Array(COUNT * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const aB = new THREE.InstancedBufferAttribute(new Float32Array(COUNT * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aA', aA);
  geo.setAttribute('aB', aB);
  geo.instanceCount = COUNT;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    uniforms: { uTint: { value: new THREE.Color(0.015, 0.012, 0.02) } },
    vertexShader: `attribute vec4 aA; attribute vec4 aB; varying vec2 vUv; varying vec2 vK;
      void main(){ vUv = uv; vK = aB.zw;
        vec2 l = position.xz * aA.zw * 2.0;
        vec2 w = vec2(l.x * aB.x - l.y * aB.y, l.x * aB.y + l.y * aB.x) + aA.xy;
        gl_Position = projectionMatrix * viewMatrix * vec4(w.x, 0.022, w.y, 1.0); }`,
    fragmentShader: `uniform vec3 uTint; varying vec2 vUv; varying vec2 vK;
      void main(){
        float a;
        if (vK.y < 0.5) { float r = length(vUv - 0.5) * 2.0; a = 1.0 - smoothstep(0.15, 1.0, r); a *= a; }
        else { // streak: starts at the caster (uv.y = 0), widens and fades with distance
          float y = vUv.y; float w = mix(0.42, 1.0, y);
          float x = abs(vUv.x - 0.5) * 2.0 / w;
          a = (1.0 - smoothstep(0.45 - 0.3 * y, 1.0, x)) * pow(1.0 - y, 1.35) * smoothstep(0.0, 0.05, y);
        }
        a *= vK.x;
        if (a < 0.003) discard;
        gl_FragColor = vec4(uTint, a);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'Hall:fakeShadows';
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.userData.noAO = true;
  mesh.visible = false;
  scene.add(mesh);
  const A = aA.array, B = aB.array;
  const set = (i, x, z, hx, hz, ang, op, kind) => {
    const o = i * 4;
    A[o] = x; A[o + 1] = z; A[o + 2] = hx; A[o + 3] = hz;
    B[o] = Math.cos(ang); B[o + 1] = Math.sin(ang); B[o + 2] = op; B[o + 3] = kind;
  };
  // a streak from (px, pz), pointing away from the light at (fx, fz)
  const streak = (i, px, pz, r, len, op, fx, fz) => {
    const dx = px - fx, dz = pz - fz, d = Math.hypot(dx, dz) || 1;
    // local +uv.y runs along local -z; rotate local -z onto (dx, dz)
    const ang = Math.atan2(-dx, -dz);
    const cx = px + (dx / d) * len * 0.5, cz = pz + (dz / d) * len * 0.5;
    // rotation used by the shader: w = R(ang) * l with R = [c -s; s c]; local (0, -1) -> (s, -c) ... so pass the angle whose (s, -c) = dir
    set(i, cx, cz, r, len * 0.5, Math.atan2(dx / d, -dz / d), op, 1);
    void ang;
  };
  const S = {
    mesh, boss: null, strength: 1,
    bindBoss(boss) { S.boss = boss; },
    update(dt, zone, knight, furnace) {
      const on = zone > 0.05;
      mesh.visible = on;
      if (!on) return;
      let i = 0;
      const boss = S.boss, pose = boss?.pose, vis = boss?.group?.visible !== false && pose;
      // ---- contact blobs under the boss
      for (let k = 0; k < 4; k++, i++) {
        const p = vis ? pose.limb[LIMBS[k]] : null;
        if (!p) { set(i, 0, 0, 0, 0, 0, 0, 0); continue; }
        const h = Math.max(p.y, 0), lift = Math.min(h / 3.2, 1);
        const r = (k < 2 ? 0.85 : 0.75) * (1 + 1.2 * lift);
        set(i, p.x, p.z, r, r, 0, 0.4 * (1 - lift) * (1 - lift) * zone * S.strength, 0);
      }
      if (vis) {
        const rb = pose.rib.pos, pv = pose.pelvis.pos;
        const yaw = boss.root ? boss.root.yaw : 0;
        const lr = Math.min(Math.max(rb.y, 0) / 6, 1), lp = Math.min(Math.max(pv.y, 0) / 6, 1);
        set(i++, rb.x, rb.z, 2.5 + 1.2 * lr, 2.9 + 1.2 * lr, -yaw, 0.3 * (1 - 0.75 * lr) * zone * S.strength, 0);
        set(i++, pv.x, pv.z, 1.9 + lp, 2.3 + lp, -yaw, 0.26 * (1 - 0.75 * lp) * zone * S.strength, 0);
      } else { set(i++, 0, 0, 0, 0, 0, 0, 0); set(i++, 0, 0, 0, 0, 0, 0, 0); }
      // ---- shadows thrown away from the furnace
      const pw = furnace.on ? furnace.power : 0;
      const fx = furnace.pos.x, fz = furnace.pos.z, fy = Math.max(furnace.pos.y, 0.8);
      {
        const d = Math.hypot(knight.x - fx, knight.z - fz);
        const op = pw > 0 && d > 1.2 ? Math.min(0.62, (0.03 * pw) / (1 + (d * d) / 45)) : 0;
        const len = Math.min(Math.max((d * 1.85) / Math.max(fy - 1.2, 0.35), 1.6), 9);
        streak(i++, knight.x, knight.z, 0.5 + len * 0.07, len, op * zone * S.strength, fx, fz);
      }
      for (let k = 0; k < piers.length; k++, i++) {
        const p = piers[k], d = Math.hypot(p.x - fx, p.z - fz);
        const broken = S.broken && S.broken.has(p.index ?? k);
        const op = pw > 0 && !broken ? Math.min(0.55, (0.034 * pw) / (1 + (d * d) / 60)) : 0;
        const len = 13;
        streak(i, p.x, p.z, (p.radius ?? 1.1) * (1 + len / Math.max(d, 3)) * 1.05, len, op * zone * S.strength, fx, fz);
      }
      aA.needsUpdate = true;
      aB.needsUpdate = true;
    },
  };
  return S;
}
