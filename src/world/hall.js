// The burned great hall's own geometry and effects (everything that is not a GLB placement):
//   dais + step, the inlaid circle where the boss waits, charred roof timbers with hanging chains and smouldering
//   ends, cold light shafts through the missing roof, the ash seal across the gate passage, the checkpoint flame.
// All static pieces are merged: the hall adds 7 draw calls in the colour pass.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HALL, CHECKPOINT_FIRE } from './layout.js';
import { boxGeo, patchWorldMaterial } from './assets.js';
import { makeFlames, makeSystem, softDepth } from './particles.js';
import ATMOS from './settings.js';
import wind from './wind.js';

const strip = (g) => {
  // mergeGeometries needs identical attribute sets
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
  return g.index ? g.toNonIndexed() : g;
};
const beam = (len, w, h, x, y, z, rot = [0, 0, 0]) => {
  const g = new THREE.BoxGeometry(len, h, w);
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ')));
  g.translate(x, y, z);
  return strip(g);
};

// ---------------------------------------------------------------- dais
function buildDais(stone) {
  const d = HALL.dais;
  const w = d.x1 - d.x0;
  const depth = d.z1 - d.z0 + 0.3;
  const parts = [
    strip(boxGeo(w, d.height, depth, 3).translate(0, 0, (d.z0 + d.z1 + 0.3) / 2)),
    strip(boxGeo(w + 2 * d.stepDepth, d.height * 0.5, depth + d.stepDepth, 3).translate(0, 0, (d.z0 - d.stepDepth + d.z1 + 0.3) / 2)),
    // low plinth blocks at the front corners (the thrones' flanking stones)
    strip(boxGeo(1.1, d.height + 0.55, 1.1, 3).translate(d.x0 + 0.55, 0, d.z0 + 0.55)),
    strip(boxGeo(1.1, d.height + 0.55, 1.1, 3).translate(d.x1 - 0.55, 0, d.z0 + 0.55)),
  ];
  const mat = patchWorldMaterial(new THREE.MeshStandardMaterial({ map: stone.map, normalMap: stone.nr, normalScale: new THREE.Vector2(0.9, 0.9), color: 0x8f8a80, roughness: 0.9 }), 'stone');
  const m = new THREE.Mesh(mergeGeometries(parts), mat);
  m.name = 'Hall:dais';
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** The circle of darker inlaid stone and tarnished bronze where the boss waits. */
function buildInlay() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.translate(256, 256);
  let s = 5;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const ring = (r0, r1, col, a) => {
    g.globalAlpha = a;
    g.fillStyle = col;
    g.beginPath();
    g.arc(0, 0, r1, 0, Math.PI * 2);
    g.arc(0, 0, r0, 0, Math.PI * 2, true);
    g.fill();
  };
  ring(0, 250, '#1b1d20', 0.4); // dark slate field
  ring(232, 246, '#57492a', 0.8); // bronze band
  ring(150, 158, '#46544a', 0.7); // verdigris band
  ring(60, 66, '#57492a', 0.75);
  g.globalAlpha = 0.75;
  g.strokeStyle = '#5a4a26';
  g.lineWidth = 5;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.beginPath();
    g.moveTo(Math.cos(a) * 66, Math.sin(a) * 66);
    g.lineTo(Math.cos(a) * 150, Math.sin(a) * 150);
    g.stroke();
  }
  // wear: knock holes back out so the floor shows through
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 260; i++) {
    g.globalAlpha = 0.25 + r() * 0.6;
    g.beginPath();
    const a = r() * 6.283, d = Math.sqrt(r()) * 250;
    g.ellipse(Math.cos(a) * d, Math.sin(a) * d, 4 + r() * 22, 3 + r() * 12, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  const m = new THREE.Mesh(
    new THREE.CircleGeometry(2.6, 48).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: t, transparent: true, depthWrite: false, roughness: 0.55, metalness: 0.35, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  );
  m.position.set(HALL.bossRest[0], 0.012, HALL.bossRest[2]);
  m.receiveShadow = true;
  m.renderOrder = 1;
  m.name = 'Hall:inlay';
  m.userData.noAO = true;
  return m;
}

// ---------------------------------------------------------------- roof timbers
function buildRoof() {
  const f = HALL.floor;
  const y = HALL.trussHeight;
  const half = (f.x1 - f.x0) / 2 + 0.5;
  const char = [];
  const glow = [];
  const iron = [];
  let s = 23;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  // tie beams across the hall every 6.6 m; most burned through, their stubs still in the wall pockets
  const zs = [50.6, 57.2, 63.8, 70.4, 77.0, 83.6];
  const whole = new Set([1, 4]);
  zs.forEach((z, i) => {
    if (whole.has(i)) {
      char.push(beam(half * 2, 0.6, 0.7, 0, y + 0.35, z, [0, 0, (r() - 0.5) * 0.02]));
      // king post and what is left of the rafters
      char.push(beam(0.45, 0.45, 5.2, 0, y + 0.7 + 2.6, z));
      for (const sx of [-1, 1]) {
        const len = 9 + r() * 7;
        const ang = 0.42;
        char.push(beam(len, 0.4, 0.45, sx * (half - (len / 2) * Math.cos(ang)), y + 0.9 + (len / 2) * Math.sin(ang), z, [0, 0, sx * -ang]));
        glow.push(beam(0.16, 0.36, 0.4, sx * (half - len * Math.cos(ang)), y + 0.9 + len * Math.sin(ang), z, [0, 0, sx * -ang]));
        // strut
        char.push(beam(4.2, 0.3, 0.3, sx * 3.0, y + 2.3, z, [0, 0, sx * 0.75]));
      }
      // chains from the tie beam (nothing hangs below 12 m)
      for (const cx of [-9.5, -3.2, 4.4, 10.8]) {
        const len = 0.9 + r() * 1.3;
        iron.push(beam(0.07, 0.07, len, cx + r(), y - len / 2, z + (r() - 0.5) * 0.3));
      }
    } else {
      for (const sx of [-1, 1]) {
        const len = 2.5 + r() * 7.5;
        const droop = (r() - 0.3) * 0.16;
        char.push(beam(len, 0.6, 0.7, sx * (half - len / 2), y + 0.35 - (Math.abs(droop) * len) / 2 * Math.sign(droop), z, [0, (r() - 0.5) * 0.06, sx * droop]));
        glow.push(beam(0.14, 0.5, 0.58, sx * (half - len + 0.1), y + 0.35 - Math.abs(droop) * len * Math.sign(droop), z, [0, 0, sx * droop]));
        if (r() < 0.6) {
          const l2 = 0.8 + r() * 1.2;
          iron.push(beam(0.07, 0.07, l2, sx * (half - len * 0.6), y - l2 / 2, z));
        }
      }
    }
  });
  // wall plates along both side walls and a few purlin stubs running along the hall
  for (const sx of [-1, 1]) {
    char.push(beam(0.5, f.z1 - f.z0, 0.5, sx * (half - 0.3), y + 0.95, (f.z0 + f.z1) / 2));
    for (let i = 0; i < 3; i++) {
      const len = 5 + r() * 9;
      char.push(beam(0.35, len, 0.35, sx * (6 + r() * 9), y + 3.2 + r() * 2.4, f.z0 + 6 + r() * 26, [(r() - 0.5) * 0.3, (r() - 0.5) * 0.15, 0]));
    }
  }
  // a broken iron corona (ring chandelier) hanging askew under the second whole truss
  const ring = strip(new THREE.TorusGeometry(1.7, 0.06, 6, 28).rotateX(Math.PI / 2 + 0.18).translate(-3.0, 12.25, zs[4]));
  iron.push(ring);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    iron.push(beam(0.05, 0.05, 1.7, -3.0 + Math.cos(a) * 0.85, 13.2, zs[4] + Math.sin(a) * 0.85, [Math.sin(a) * 0.5, 0, -Math.cos(a) * 0.5]));
  }

  const group = new THREE.Group();
  group.name = 'Hall:roof';
  const charMat = patchWorldMaterial(new THREE.MeshStandardMaterial({ color: 0x141110, roughness: 0.97 }), 'char');
  const timbers = new THREE.Mesh(mergeGeometries(char), charMat);
  timbers.castShadow = true;
  timbers.receiveShadow = true;
  timbers.name = 'Hall:timbers';
  const ironMesh = new THREE.Mesh(mergeGeometries(iron), new THREE.MeshStandardMaterial({ color: 0x2a211c, roughness: 0.75, metalness: 0.6 }));
  ironMesh.castShadow = true;
  ironMesh.name = 'Hall:chains';
  // smouldering ends: HDR orange, breathing slowly (the bloom carries it)
  const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xd8380c) });
  const embers = new THREE.Mesh(mergeGeometries(glow), glowMat);
  embers.name = 'Hall:smoulder';
  embers.userData.noAO = true;
  group.add(timbers, ironMesh, embers);
  group.userData.update = (t) => {
    glowMat.color.set(0xd8380c).multiplyScalar(0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.7)) + 0.12 * Math.sin(t * 3.1));
  };
  return group;
}

// ---------------------------------------------------------------- light shafts
function buildShafts() {
  const k = new THREE.Vector3(...(ATMOS.hall?.keyDir ?? ATMOS.light.keyDir)).normalize();
  // where each shaft lands on the floor (all in the part of the hall the key light reaches) and how wide it is
  const lands = [[-8.5, 54.5, 3.2], [-1.5, 60.0, 4.4], [-13.0, 63.5, 3.6], [-5.5, 65.0, 5.0], [-16.0, 55.0, 3.0], [2.5, 56.0, 3.8]];
  const top = HALL.wallTop + 1.5;
  const pos = [], uv = [], side = [], idx = [];
  const u = new THREE.Vector3(), v = new THREE.Vector3(), T = new THREE.Vector3(), B = new THREE.Vector3();
  lands.forEach(([x, z, w], n) => {
    B.set(x, -0.3, z);
    T.copy(B).addScaledVector(k, (top + 0.3) / k.y);
    u.set(k.z, 0, -k.x).normalize();
    v.crossVectors(k, u).normalize();
    for (const [axis, sgn] of [[u, 0], [v, 1]]) {
      const b = pos.length / 3;
      for (const [e, t] of [[-0.5, 0], [0.5, 0], [-0.5, 1], [0.5, 1]]) {
        const p = (t ? T : B).clone().addScaledVector(axis, e * w * (t ? 0.75 : 1.15));
        pos.push(p.x, p.y, p.z);
        uv.push(e + 0.5, t);
        side.push(n + sgn * 0.37, w);
      }
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aShaft', new THREE.Float32BufferAttribute(side, 2));
  g.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: wind.uniforms.uTime, col: { value: new THREE.Color(ATMOS.hall?.shaftColor ?? 0xbcd2e6).multiplyScalar(ATMOS.hall?.shaftGain ?? 0.2) }, uAmt: { value: 1 }, ...softDepth },
    vertexShader: `attribute vec2 aShaft; varying vec2 vUv; varying vec2 vShaft; varying float vViewZ; varying vec3 vWp;
      void main(){ vUv = uv; vShaft = aShaft; vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewZ = -mv.z; vWp = position; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float uTime; uniform vec3 col; uniform float uAmt; uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uNearFar; uniform float uSoft;
      varying vec2 vUv; varying vec2 vShaft; varying float vViewZ; varying vec3 vWp;
      float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y); }
      void main(){
        float x = vUv.x;
        float edge = pow(sin(3.14159 * x), 1.6);
        // streaks run the length of the shaft and drift slowly across it; dust thickens it lower down
        float n = vn(vec2(x * 7.0 + vShaft.x * 13.0 + uTime * 0.03, vUv.y * 0.7)) * 0.6 + vn(vec2(x * 19.0 - uTime * 0.02, vUv.y * 2.0 + vShaft.x)) * 0.4;
        float dust = vn(vec2(vWp.x * 0.35 + uTime * 0.05, vWp.y * 0.3 - uTime * 0.04) + vWp.z * 0.2);
        float a = edge * (0.35 + 0.65 * n) * (0.6 + 0.7 * dust);
        a *= (1.0 - smoothstep(0.72, 1.0, vUv.y)) * smoothstep(-0.01, 0.1, vUv.y) * (0.55 + 0.45 * (1.0 - vUv.y));
        a *= smoothstep(0.6, 3.5, vViewZ);
        if (uSoft > 0.5) {
          float d = texture2D(tDepth, gl_FragCoord.xy / uRes).x;
          float sceneZ = uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
          a *= clamp((sceneZ - vViewZ) / 1.2, 0.0, 1.0);
        }
        gl_FragColor = vec4(col * a * uAmt, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(g, mat);
  m.name = 'Hall:shafts';
  m.renderOrder = 6;
  m.frustumCulled = false;
  m.userData.noAO = true;
  return m;
}

// ---------------------------------------------------------------- the ash seal
function buildSeal() {
  const S = HALL.seal;
  const w = S.halfWidth * 2 + 0.5;
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { uTime: wind.uniforms.uTime, uAmt: { value: 0 }, uSize: { value: new THREE.Vector2(w, S.height) }, ash: { value: new THREE.Color(0xc6c8c4) }, dark: { value: new THREE.Color(0x5c5d5a) }, ember: { value: new THREE.Color(0xff5a16) }, ...softDepth },
    vertexShader: 'varying vec2 vUv; varying float vViewZ; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewZ = -mv.z; gl_Position = projectionMatrix * mv; }',
    fragmentShader: `uniform float uTime; uniform float uAmt; uniform vec2 uSize; uniform vec3 ash; uniform vec3 dark; uniform vec3 ember;
      uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uNearFar; uniform float uSoft;
      varying vec2 vUv; varying float vViewZ;
      float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y); }
      float fbm(vec2 p){ return vn(p) * 0.5 + vn(p * 2.03 + 3.1) * 0.27 + vn(p * 4.1 + 7.7) * 0.15 + vn(p * 8.3 + 1.3) * 0.08; }
      void main(){
        vec2 m = vUv * uSize;                       // metres
        // two layers of ash pouring down at different speeds, the fast one in thin veils
        float slow = fbm(vec2(m.x * 0.9, m.y * 0.55 + uTime * 0.2));   // slow drift: a standing milky wall, not a waterfall
        float fast = fbm(vec2(m.x * 2.3 + 5.0, m.y * 0.8 + uTime * 0.5));
        float veil = smoothstep(0.25, 0.75, slow) * 0.75 + smoothstep(0.45, 0.8, fast) * 0.5;
        // it forms from the top down and from the jambs in as uAmt goes 0 -> 1
        float form = smoothstep(1.0 - uAmt * 1.25, 1.0 - uAmt * 1.25 + 0.25, vUv.y + (slow - 0.5) * 0.3);
        float a = clamp(0.86 + veil * 0.2, 0.0, 0.985) * form * uAmt;
        a *= smoothstep(0.0, 0.05, vUv.y + 0.02);
        if (uSoft > 0.5) {
          float d = texture2D(tDepth, gl_FragCoord.xy / uRes).x;
          float sceneZ = uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
          a *= clamp((sceneZ - vViewZ) / 0.35, 0.0, 1.0);
        }
        a *= smoothstep(0.25, 1.0, vViewZ);
        vec3 c = mix(dark, ash, smoothstep(0.2, 0.9, slow * 0.6 + fast * 0.5)) * (0.55 + 0.45 * vUv.y);
        // embers: a hot rim where the curtain meets stone and floor, and sparks carried down in the fast veil
        float edge = max(1.0 - smoothstep(0.0, 0.22, min(m.x, uSize.x - m.x)), 1.0 - smoothstep(0.0, 0.3, m.y));
        float rim = edge * (0.4 + 0.6 * fbm(vec2(m.x * 3.0, m.y * 1.5 + uTime * 0.4)));
        vec2 sp = vec2(m.x * 26.0, m.y * 14.0 + uTime * 7.0);
        float spark = step(0.985, h2(floor(sp))) * (1.0 - smoothstep(0.1, 0.5, length(fract(sp) - 0.5))) * (0.4 + fast);
        vec3 e = ember * (rim * rim * 0.5 + spark * 2.4) * form * uAmt;
        gl_FragColor = vec4(c * a + e, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, S.height), mat);
  plane.position.set(S.pos[0], S.height / 2 - 0.02, S.pos[2]);
  plane.name = 'Hall:seal';
  plane.renderOrder = 9;
  plane.visible = false;
  plane.userData.noAO = true;
  // ash falling out of the curtain on both sides
  const R = Math.random;
  const list = [];
  for (let i = 0; i < 150; i++) list.push({ origin: [S.pos[0] + (R() - 0.5) * w * 0.92, S.height * (0.55 + R() * 0.45), S.pos[2] + (R() - 0.5) * 0.9], life: 2.6 + R() * 2.4, size0: 0.02 + R() * 0.035, size1: 0.02, rise: -(0.7 + R() * 0.8), spread: 0.1, wind: 0.02, turb: 0.12, alpha: 0.5 + R() * 0.4 });
  const ashFall = makeSystem(list, { mode: 'dust', colA: new THREE.Color(0xb9b6ae), colB: new THREE.Color(0xb9b6ae), order: 9 });
  ashFall.name = 'Hall:sealAsh';
  ashFall.visible = false;
  const group = new THREE.Group();
  group.name = 'Hall:sealGroup';
  group.add(plane, ashFall);
  let target = 0;
  group.userData = {
    set(on, instant = false) {
      target = on ? 1 : 0;
      if (instant) mat.uniforms.uAmt.value = target;
    },
    get amount() {
      return mat.uniforms.uAmt.value;
    },
    update(dt) {
      const u = mat.uniforms.uAmt;
      // forms in ~1.1 s, falls apart in ~1.6 s
      u.value = target > u.value ? Math.min(target, u.value + dt / 1.1) : Math.max(target, u.value - dt / 1.6);
      plane.visible = u.value > 0.004;
      ashFall.visible = u.value > 0.5;
    },
  };
  return group;
}

export function createHall({ scene, stone }) {
  const group = new THREE.Group();
  group.name = 'Hall';
  const roof = buildRoof();
  const shafts = buildShafts();
  const seal = buildSeal();
  const checkpointFlame = makeFlames([CHECKPOINT_FIRE]);
  checkpointFlame.name = 'Hall:checkpointFlame';
  group.add(buildDais(stone), buildInlay(), roof, shafts, seal, checkpointFlame);
  scene.add(group);
  return {
    group,
    roof,
    shafts,
    seal,
    checkpointFlame,
    update(dt, t) {
      roof.userData.update(t);
      seal.userData.update(dt);
    },
  };
}
