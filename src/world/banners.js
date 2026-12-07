// Torn heraldic banners: subdivided cloth planes hung from a pole, waved in the vertex shader by the global wind.
import * as THREE from 'three';
import { loadImageEl } from '../opt.js';
import { BANNERS } from './layout.js';
import wind from './wind.js';

function bannerTexture(img, seed = 11, burn = 1) {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 1024;
  const g = c.getContext('2d');
  // crop the generated image's frayed margin away
  const mx = img.width * 0.07, my = img.height * 0.045;
  g.drawImage(img, mx, my, img.width - 2 * mx, img.height - 2 * my, 0, 0, c.width, c.height);
  // tear the lower edge: jagged strips cut out of the bottom third, plus a few burn holes
  g.globalCompositeOperation = 'destination-out';
  let s = seed;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  g.beginPath();
  g.moveTo(0, c.height);
  let x = 0;
  while (x < c.width) {
    const w = 14 + r() * 46;
    const depth = (r() < 0.3 ? 260 + r() * 240 : 30 + r() * 150) * Math.min(burn, 1.6);
    g.lineTo(x + w * 0.3, c.height - depth * (0.6 + r() * 0.4));
    g.lineTo(x + w * 0.5, c.height - depth);
    g.lineTo(x + w, c.height - depth * r() * 0.5);
    x += w;
  }
  g.lineTo(c.width, c.height);
  g.closePath();
  g.fill();
  for (let i = 0; i < 7 * burn; i++) {
    g.beginPath();
    g.ellipse(r() * c.width, 200 + r() * 700, (5 + r() * 16) * burn, (8 + r() * 26) * burn, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  if (burn > 1) {
    // scorched: soot rising from the torn hem
    g.globalCompositeOperation = 'source-atop';
    const gr = g.createLinearGradient(0, c.height * 0.25, 0, c.height);
    gr.addColorStop(0, 'rgba(12,10,9,0)');
    gr.addColorStop(1, 'rgba(12,10,9,0.62)');
    g.fillStyle = gr;
    g.fillRect(0, 0, c.width, c.height);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const loadImg = (src) =>
  new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error(`banner texture ${src} failed to load`));
    i.src = src;
  });

function bannerMaterial(map, color) {
  const mat = new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.5, roughness: 0.95, metalness: 0, color });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = wind.uniforms.uTime;
    sh.uniforms.uWind = wind.uniforms.uWind;
    sh.uniforms.uGust = wind.uniforms.uGust;
    sh.uniforms.uBanner = wind.uniforms.uBanner;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uWind; uniform float uGust; uniform vec2 uBanner;')
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        float bPh = modelMatrix[3].x * 0.7 + modelMatrix[3].z * 0.3;
        float bHang = 1.0 - uv.y;                       // 0 at the pole, 1 at the torn hem
        float bAmp = (0.19 + 0.30 * uGust) * pow(bHang, 1.2);   // larger, slower swells
        float bArg = position.y * 1.6 + uBanner.x + bPh + position.x * 0.9;
        // the torn strips of the hem flutter on their own
        float bFl = sin(position.x * 7.0 + uBanner.y + bPh * 3.0 + position.y * 2.4) * (0.02 + 0.045 * uGust) * pow(bHang, 3.0);
        objectNormal = normalize(objectNormal + vec3(-cos(bArg) * bAmp * 1.3, -cos(bArg) * bAmp * 2.2, 0.0));`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.z += sin(bArg) * bAmp + bFl + (0.4 + 0.85 * uGust) * bHang * bHang * 0.6;   // ripple + billow away from the wall
        transformed.x += sin(bArg * 0.5 + 1.0) * bAmp * 0.5 + dot(uWind.xz, vec2(modelMatrix[0].x, modelMatrix[0].z)) * 0.09 * bHang * bHang + bFl * 0.6;
        transformed.y += (1.0 - cos(bArg)) * bAmp * 0.2;`,
      );
  };
  return mat;
}

/**
 * Banners: 'red' = the castle's house (oxblood, tarnished gold lion), 'blue' = the besiegers (faded blue, gold tower).
 * One material per cloth (+ a scorched variant of the red for the hall), so all banners are 3 programs at most.
 */
export async function createBanners(scene) {
  const [red, blue] = await Promise.all([loadImageEl('tex/banner_red.png'), loadImageEl('tex/banner_blue.png')]);
  const maps = { red: bannerTexture(red, 11), blue: bannerTexture(blue, 29), burnt: bannerTexture(red, 47, 2.2) };
  const mats = { red: bannerMaterial(maps.red, 0xc4bcb8), blue: bannerMaterial(maps.blue, 0xb8bcc4), burnt: bannerMaterial(maps.burnt, 0xa8a09c) };
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x3a2c20, roughness: 0.9 });
  const group = new THREE.Group();
  group.name = 'Banners';
  for (const b of BANNERS) {
    const [w, len] = b.size;
    const g = new THREE.PlaneGeometry(w, len, 14, 30);
    g.translate(0, -len / 2, 0.12);
    const m = new THREE.Mesh(g, b.burnt ? mats.burnt : mats[b.tex ?? 'red']);
    m.position.set(...b.pos);
    m.rotation.y = b.rotY;
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.userData.hallBanner = b.pos[2] > 47; // not drawn from the camp / causeway (index.js)
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, w + 0.3, 6).rotateZ(Math.PI / 2), poleMat);
    pole.position.set(0, 0.02, 0.12);
    m.add(pole);
    if (b.standard) {
      // a standard planted in the ground: the staff runs down one side of the cloth
      const staff = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, b.pos[1] + 0.5, 6), poleMat);
      staff.position.set(-w / 2 - 0.1, -b.pos[1] / 2 + 0.2, 0.12);
      staff.castShadow = true;
      m.add(staff);
    }
    group.add(m);
  }
  scene.add(group);
  return group;
}
