// The effect library: every effect is a function of plain parameters (positions, radii, materials), so the game
// bindings (bind.js) and the review gallery (gallery.js) call the same code. Continuous effects (breath, lobbed
// chunk, fire patches, arrows, the seal, the ember storm, the death ash) are stepped by fx.update(dt).
import * as THREE from 'three';
import { CRACK, SCORCH, SHOCK, RING, TARGET, LANE, CONE, FIRE, GLOW } from './decals.js';

// ---- particle presets (puff atlas: 0 puff A, 1 puff B, 2 glow, 3 flame lick | spark atlas: 0 streak, 1 ring, 2 star, 3 dot)
const DUST = { frame: 0, mode: 0, drag: 2.4, grav: -0.12, grow: 2.6, fadeIn: 0.14, spin: 0.9 };
const DUST_B = { frame: 1, mode: 0, drag: 2.0, grav: -0.2, grow: 3.0, fadeIn: 0.16, spin: 0.7 };
const SMOKE = { frame: 1, mode: 0, drag: 0.7, grav: -1.1, grow: 3.2, fadeIn: 0.2, spin: 0.5 };
const ASH = { frame: 0, mode: 0, drag: 1.8, grav: 0.5, grow: 2.0, fadeIn: 0.1, spin: 1.2 };
const FIREP = { gain: 0.24, frame: 0, mode: 3, drag: 1.6, grav: -2.4, grow: 2.3, fadeIn: 0.04, spin: 1.6 };
const FIREP_B = { gain: 0.24, frame: 1, mode: 3, drag: 1.2, grav: -1.8, grow: 2.8, fadeIn: 0.04, spin: 1.2 };
const JETP = { gain: 0.045, frame: 0, mode: 3, drag: 1.1, grav: -1.4, grow: 3.4, fadeIn: 0.03, spin: 2.0 };
const GLOWP = { gain: 0.22, frame: 2, mode: 1, drag: 0, grav: 0, grow: 1.7, fadeIn: 0.02, spin: 0 };
const FLAME = { gain: 0.2, frame: 3, mode: 1, drag: 0.4, grav: -1.3, grow: 1.25, fadeIn: 0.18, spin: 0, rot: 0 };
const SPARK = { frame: 0, mode: 2, drag: 1.5, grav: 12, bounce: 0.3, stretch: 0.045 };
const SPARK_SLOW = { frame: 0, mode: 2, drag: 2.2, grav: 9, bounce: 0.25, stretch: 0.06 };
const EMBER = { gain: 0.8, frame: 3, mode: 2, drag: 0.7, grav: -0.55, grow: 0.5 };
const EMBER_FALL = { gain: 0.8, frame: 3, mode: 2, drag: 1.1, grav: 3.2, bounce: 0.2, grow: 0.6 };
const EMBER_FLOAT = { gain: 0.8, frame: 3, mode: 2, drag: 1.6, grav: -0.35, grow: 0.7 };
const RINGP = { gain: 0.6, frame: 1, mode: 1, grow: 5.5, rot: 0, fadeIn: 0.02 };
const STAR = { gain: 0.5, frame: 2, mode: 1, grow: 2.4, fadeIn: 0.02 };
const ARROW_FIRE = { frame: 0, mode: 2, drag: 0, grav: 0, stretch: 0.05 };
const CHIP = { frame: 3, mode: 0, drag: 0.8, grav: 11, bounce: 0.35, grow: 1 };

// what a hit looks like per surface: sparks (count, speed, colour), dust colour, solid chips, flash / light colour
const SURF = {
  iron: { sparks: 26, speed: 8.5, col: [10, 7.2, 3.6], dust: null, chips: 0, flash: [6, 4.4, 2.4], light: 0xffc27a, lightI: 34 },
  bone: { sparks: 7, speed: 5, col: [5, 4.2, 3.0], dust: [0.78, 0.74, 0.66, 0.34], chips: 7, chipCol: [0.82, 0.78, 0.68], flash: [3.2, 3.0, 2.6], light: 0xfff0d8, lightI: 16 },
  stone: { sparks: 9, speed: 5.5, col: [6, 3.2, 1.2], dust: [0.5, 0.49, 0.47, 0.4], chips: 5, chipCol: [0.36, 0.35, 0.34], flash: [3.4, 2.6, 1.6], light: 0xffb070, lightI: 18 },
  wood: { sparks: 5, speed: 4.5, col: [5, 2.4, 0.8], dust: [0.34, 0.27, 0.2, 0.4], chips: 6, chipCol: [0.3, 0.2, 0.12], flash: [3.0, 2.2, 1.2], light: 0xffa860, lightI: 14 },
};
const R = Math.random;
const LI = 0.48; // light intensity trim (lighting pass: was 0.3; impacts now read on the floor and the piers) // (the hall's braziers are 18 cd; a flash should not white out the room)
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

export function createEffects({ puffs, sparks, decals, debris, arrows, jet, lights, screen, camera }) {
  const fx = {
    scale: 1, // particle-count factor of the quality tier
    distortion: true,
    time: 0,
    focus: new THREE.Vector3(), // where the player is (ember storm, light priorities)
    storm: 0, // 0..1 ember storm (phase 2)
    shake: () => {}, // (trauma, pos): set by the owner
    stats: { calls: 0 },
  };
  const Q = (n) => (n > 0 ? Math.max(1, Math.round(n * fx.scale)) : 0);
  /** unit vector in a cone of half-angle `spread` (rad) around (nx, ny, nz) -> _a */
  const cone = (nx, ny, nz, spread) => {
    _b.set(nx, ny, nz);
    _c.set(R() - 0.5, R() - 0.5, R() - 0.5).normalize();
    return _a.copy(_b).addScaledVector(_c, Math.tan(spread) * (0.35 + 0.65 * R())).normalize();
  };

  // ------------------------------------------------------------------------------------------------ hits
  /** Sword contact. surface: iron | bone | stone | wood. power 0..1 (light .. charged). normal may be null. */
  fx.hit = (p, n, surface = 'iron', power = 0.3) => {
    const s = SURF[surface] || SURF.iron, k = 0.75 + power * 0.9;
    const nx = n ? n.x : 0, ny = n ? n.y + 0.35 : 1, nz = n ? n.z : 0;
    for (let i = Q(s.sparks * k); i > 0; i--) {
      cone(nx, ny, nz, 0.62);
      const sp = s.speed * (0.4 + 0.8 * R()) * (0.85 + 0.4 * power);
      sparks.spawn(SPARK, p.x, p.y, p.z, _a.x * sp, _a.y * sp + 1.2, _a.z * sp, 0.25 + R() * 0.4, 0.012 + R() * 0.012, s.col[0], s.col[1], s.col[2], 1);
    }
    if (s.dust) for (let i = Q(4 + 4 * power); i > 0; i--) {
      cone(nx, ny, nz, 0.9);
      const sp = 0.8 + R() * 1.8;
      puffs.spawn(DUST, p.x, p.y, p.z, _a.x * sp, _a.y * sp, _a.z * sp, 0.5 + R() * 0.5, 0.16 + R() * 0.14, s.dust[0], s.dust[1], s.dust[2], s.dust[3]);
    }
    for (let i = Q(s.chips * k); i > 0; i--) {
      cone(nx, ny, nz, 0.8);
      const sp = 2 + R() * 3.5;
      sparks.spawn(CHIP, p.x, p.y, p.z, _a.x * sp, _a.y * sp + 1.5, _a.z * sp, 0.6 + R() * 0.5, 0.016 + R() * 0.02, s.chipCol[0], s.chipCol[1], s.chipCol[2], 0.95);
    }
    // flash sprite (star, random roll) + a brief light
    const fs = 0.32 + 0.4 * power;
    sparks.spawn(STAR, p.x, p.y, p.z, 0, 0, 0, 0.075 + 0.03 * power, fs, s.flash[0], s.flash[1], s.flash[2], 1);
    puffs.spawn(GLOWP, p.x, p.y, p.z, 0, 0, 0, 0.1, fs * 1.1, s.flash[0] * 0.3, s.flash[1] * 0.3, s.flash[2] * 0.3, 1);
    lights.flash(p.x, p.y, p.z, s.light, s.lightI * (0.7 + power) * LI, 5.5, 0.11);
  };
  /** Blood-less wound: a dark ash puff, hot embers thrown out, and a few embers that float up and linger. */
  fx.bossAsh = (p, n, power = 0.3) => {
    const nx = n ? n.x : 0, ny = n ? n.y + 0.2 : 1, nz = n ? n.z : 0;
    for (let i = Q(7 + 6 * power); i > 0; i--) {
      cone(nx, ny, nz, 0.7);
      const sp = 1 + R() * 2.6;
      const g = 0.1 + R() * 0.12;
      puffs.spawn(ASH, p.x, p.y, p.z, _a.x * sp, _a.y * sp + 0.4, _a.z * sp, 0.6 + R() * 0.7, 0.2 + R() * 0.2, g, g * 0.95, g * 0.9, 0.5);
    }
    for (let i = Q(12 + 16 * power); i > 0; i--) {
      cone(nx, ny, nz, 0.85);
      const sp = 1.5 + R() * 4.5;
      sparks.spawn(EMBER_FALL, p.x, p.y, p.z, _a.x * sp, _a.y * sp + 1.2, _a.z * sp, 0.6 + R() * 0.9, 0.02 + R() * 0.022, 7, 2.6, 0.5, 1);
    }
    for (let i = Q(5 + 5 * power); i > 0; i--) { // floating damage embers
      sparks.spawn(EMBER_FLOAT, p.x + (R() - 0.5) * 0.5, p.y + (R() - 0.5) * 0.4, p.z + (R() - 0.5) * 0.5, (R() - 0.5) * 0.8 + nx * 0.6, 0.5 + R() * 0.8, (R() - 0.5) * 0.8 + nz * 0.6, 1.4 + R() * 1.4, 0.03 + R() * 0.025, 8, 3.2, 0.7, 1);
    }
  };
  /** The guard took it: dull sparks off the shield. */
  fx.block = (p) => {
    for (let i = Q(14); i > 0; i--) { cone(0, 0.6, 0, 1.2); const sp = 2 + R() * 3.5; sparks.spawn(SPARK_SLOW, p.x, p.y, p.z, _a.x * sp, _a.y * sp, _a.z * sp, 0.2 + R() * 0.3, 0.011, 4.5, 2.6, 1.0, 1); }
    sparks.spawn(STAR, p.x, p.y, p.z, 0, 0, 0, 0.07, 0.3, 2.2, 1.8, 1.2, 1);
    lights.flash(p.x, p.y, p.z, 0xffc890, (10) * LI, 4, 0.1);
  };
  /** Perfect guard: a ring flash that snaps outward, a white star, a spray of white sparks. */
  fx.parry = (p) => {
    sparks.spawn(RINGP, p.x, p.y, p.z, 0, 0, 0, 0.22, 0.28, 5, 5.4, 6.5, 1);
    sparks.spawn(RINGP, p.x, p.y, p.z, 0, 0, 0, 0.34, 0.16, 2.2, 2.6, 3.4, 1);
    sparks.spawn(STAR, p.x, p.y, p.z, 0, 0, 0, 0.12, 0.55, 4, 4.2, 5, 1);
    puffs.spawn(GLOWP, p.x, p.y, p.z, 0, 0, 0, 0.14, 0.6, 1.2, 1.3, 1.7, 1);
    for (let i = Q(46); i > 0; i--) { cone(0, 0.3, 0, 1.5); const sp = 4 + R() * 7, o = 0.05 + R() * 0.2; sparks.spawn(SPARK, p.x + _a.x * o, p.y + _a.y * o, p.z + _a.z * o, _a.x * sp, _a.y * sp + 1, _a.z * sp, 0.25 + R() * 0.45, 0.01 + R() * 0.008, 5.5, 5.5, 6.5, 1); }
    lights.flash(p.x, p.y, p.z, 0xdde8ff, (30) * LI, 7, 0.16);
    screen.ca(0.006, 0.22);
    screen.flash(0.75, 0.82, 1, 0.07, 0.08);
  };
  /** The knight is hit: dark ash and ember flecks off him, red edge pulse, chromatic kick. */
  fx.playerHit = (p, heavy = 0.5) => {
    for (let i = Q(8); i > 0; i--) { const g = 0.07 + R() * 0.08; puffs.spawn(ASH, p.x + (R() - 0.5) * 0.3, p.y + (R() - 0.5) * 0.4, p.z + (R() - 0.5) * 0.3, (R() - 0.5) * 2.4, 0.5 + R() * 1.5, (R() - 0.5) * 2.4, 0.5 + R() * 0.5, 0.22 + R() * 0.2, g, g, g, 0.55); }
    for (let i = Q(14); i > 0; i--) { cone(0, 1, 0, 1.2); const sp = 1.5 + R() * 3.5; sparks.spawn(EMBER_FALL, p.x, p.y, p.z, _a.x * sp, _a.y * sp, _a.z * sp, 0.5 + R() * 0.6, 0.018 + R() * 0.016, 6, 1.8, 0.4, 1); }
    screen.damage(0.38 + 0.3 * heavy, 0.3 + 0.25 * heavy);
    screen.ca(0.003 + 0.004 * heavy, 0.2 + 0.1 * heavy);
  };
  fx.heal = (p) => {
    for (let i = Q(30); i > 0; i--) { const a = R() * 6.283, r = 0.25 + R() * 0.4; sparks.spawn(EMBER, p.x + Math.cos(a) * r, p.y + 0.2 + R() * 1.2, p.z + Math.sin(a) * r, 0, 0.6 + R() * 0.9, 0, 0.7 + R() * 0.7, 0.022 + R() * 0.018, 6, 4.2, 1.4, 1); }
    puffs.spawn(GLOWP, p.x, p.y + 1, p.z, 0, 0.3, 0, 0.45, 1.3, 0.9, 0.6, 0.22, 1);
    lights.flash(p.x, p.y + 1.1, p.z, 0xffc070, (9) * LI, 4, 0.5);
  };

  // ------------------------------------------------------------------------------------------------ dust underfoot
  const ashCol = (out, v) => { const g = 0.62 + v * 0.16; out[0] = g; out[1] = g * 0.96; out[2] = g * 0.9; }; // pale warm ash: reads against the cold floor
  const _col = [0, 0, 0];
  fx.footDust = (p, strength = 0.5) => {
    for (let i = Q(3 + 3 * strength); i > 0; i--) { ashCol(_col, R()); const a = R() * 6.283, sp = 0.3 + R() * 0.7; puffs.spawn(DUST, p.x + Math.cos(a) * 0.12, 0.06, p.z + Math.sin(a) * 0.12, Math.cos(a) * sp, 0.15 + R() * 0.35, Math.sin(a) * sp, 0.6 + R() * 0.5, 0.13 + R() * 0.1 + 0.05 * strength, _col[0], _col[1], _col[2], 0.2 + 0.1 * Math.min(strength, 1.5)); }
  };
  fx.rollDust = (p, dir) => {
    const dx = dir ? dir.x : 0, dz = dir ? dir.z : 0;
    for (let i = Q(12); i > 0; i--) { ashCol(_col, R()); const t = R() * 1.6; puffs.spawn(R() < 0.5 ? DUST : DUST_B, p.x + dx * t + (R() - 0.5) * 0.4, 0.06, p.z + dz * t + (R() - 0.5) * 0.4, dx * (0.6 + R()) + (R() - 0.5), 0.25 + R() * 0.5, dz * (0.6 + R()) + (R() - 0.5), 0.7 + R() * 0.6, 0.2 + R() * 0.16, _col[0], _col[1], _col[2], 0.24); }
  };
  fx.landDust = (p, hard = false) => {
    for (let i = Q(hard ? 16 : 9); i > 0; i--) { ashCol(_col, R()); const a = R() * 6.283, sp = (hard ? 2.4 : 1.4) * (0.5 + R()); puffs.spawn(DUST, p.x, 0.06, p.z, Math.cos(a) * sp, 0.2 + R() * 0.4, Math.sin(a) * sp, 0.6 + R() * 0.6, 0.2 + R() * 0.15, _col[0], _col[1], _col[2], 0.26); }
  };
  /** A dragged limb: dust and grit where it touches the floor (called along the arm path). */
  fx.dragDust = (x, z, vx, vz, strength = 1) => {
    ashCol(_col, R());
    puffs.spawn(R() < 0.5 ? DUST : DUST_B, x + (R() - 0.5) * 0.5, 0.1 + R() * 0.25, z + (R() - 0.5) * 0.5, vx * 0.22 + (R() - 0.5) * 1.2, 0.5 + R() * 1.3, vz * 0.22 + (R() - 0.5) * 1.2, 0.9 + R() * 0.9, (0.45 + R() * 0.4) * strength, _col[0], _col[1], _col[2], 0.3);
    if (R() < 0.6) sparks.spawn(SPARK_SLOW, x, 0.08, z, vx * 0.3 + (R() - 0.5) * 3, 1 + R() * 2.5, vz * 0.3 + (R() - 0.5) * 3, 0.25 + R() * 0.3, 0.011, 5, 2.4, 0.7, 1);
  };
  fx.clawScrape = (p, dir) => {
    const dx = dir ? dir.x : 0, dz = dir ? dir.z : 1;
    for (let i = Q(22); i > 0; i--) { const t = (R() - 0.5) * 1.6; sparks.spawn(SPARK, p.x + dx * t, 0.06, p.z + dz * t, dx * (2 + R() * 4) + (R() - 0.5) * 2, 1 + R() * 3, dz * (2 + R() * 4) + (R() - 0.5) * 2, 0.25 + R() * 0.35, 0.012, 8, 4.6, 1.6, 1); }
    for (let i = Q(6); i > 0; i--) fx.dragDust(p.x + dx * (R() - 0.5) * 1.5, p.z + dz * (R() - 0.5) * 1.5, dx * 3, dz * 3, 0.7);
  };

  // ------------------------------------------------------------------------------------------------ slams
  /** Ground shock: ring on the floor (visual edge = `radius`), refraction ring, crack, dust wall, debris, light. */
  fx.slam = (p, radius = 4.5, big = false) => {
    const y = 0;
    const ring = decals.add(SHOCK, p.x, p.z, radius * 2.15, big ? 0.7 : 0.55, 9, 5.2, 2.2, 1); ring.mode = 2; ring.fadeIn = 0.01;
    const cr = decals.add(CRACK, p.x, p.z, Math.min(radius * 1.25, 8) + (big ? 1.5 : 0), 11, 9, 3.2, 0.6, 1); cr.mode = 3; cr.user = 2.6; cr.fadeOut = 3;
    if (fx.distortion) screen.shock(_a.set(p.x, 0.3, p.z), radius * 1.15, big ? 0.55 : 0.42, big ? 0.03 : 0.02);
    if (big) screen.radialBlur(_a.set(p.x, 1, p.z), 0.07, 0.5);
    // dust wall: a ring of large soft puffs thrown outward, a second slower ring behind it
    const n = Q(big ? 40 : 28);
    for (let i = 0; i < n; i++) {
      ashCol(_col, R());
      const a = (i / n) * 6.283 + R() * 0.2, c = Math.cos(a), s = Math.sin(a), sp = (radius * 1.5) * (0.7 + 0.5 * R());
      puffs.spawn(i % 2 ? DUST : DUST_B, p.x + c * 0.5, y + 0.25 + R() * 0.3, p.z + s * 0.5, c * sp, 0.6 + R() * 1.6, s * sp, 1.3 + R() * 1.1, 0.75 + R() * 0.6, _col[0], _col[1], _col[2], 0.34);
      if (i % 3 === 0) puffs.spawn(DUST_B, p.x + c * 0.2, y + 0.2, p.z + s * 0.2, c * sp * 0.35, 1.4 + R() * 1.8, s * sp * 0.35, 1.6 + R() * 1.0, 0.9 + R() * 0.5, _col[0] * 0.8, _col[1] * 0.8, _col[2] * 0.8, 0.3);
    }
    for (let i = Q(big ? 30 : 18); i > 0; i--) { const a = R() * 6.283, sp = 2 + R() * 5.5; debris.spawn(p.x + Math.cos(a) * 0.4, 0.15, p.z + Math.sin(a) * 0.4, Math.cos(a) * sp, 4 + R() * 6, Math.sin(a) * sp, 0.07 + R() * 0.16, 2.2 + R() * 1.6); }
    for (let i = Q(26); i > 0; i--) { const a = R() * 6.283, sp = 3 + R() * 6; sparks.spawn(SPARK, p.x, 0.1, p.z, Math.cos(a) * sp, 2 + R() * 5, Math.sin(a) * sp, 0.3 + R() * 0.5, 0.013, 8, 4.2, 1.4, 1); }
    puffs.spawn(GLOWP, p.x, 0.4, p.z, 0, 0, 0, 0.14, radius * 0.9, 2.2, 1.3, 0.6, 1);
    lights.flash(p.x, 0.9, p.z, 0xffa860, (big ? 70 : 46) * LI, 6 + radius * 2.6, big ? 0.34 : 0.26);
  };
  fx.pierBreak = (p) => {
    for (let i = Q(30); i > 0; i--) { ashCol(_col, R()); const a = R() * 6.283, sp = 1 + R() * 4; puffs.spawn(DUST_B, p.x + Math.cos(a) * 0.6, 0.4 + R() * 5, p.z + Math.sin(a) * 0.6, Math.cos(a) * sp, 0.4 + R() * 1.5, Math.sin(a) * sp, 2 + R() * 1.5, 1.2 + R() * 0.9, _col[0], _col[1], _col[2], 0.4); }
    for (let i = Q(36); i > 0; i--) { const a = R() * 6.283, sp = 1.5 + R() * 5; debris.spawn(p.x + Math.cos(a) * 0.5, 0.5 + R() * 5, p.z + Math.sin(a) * 0.5, Math.cos(a) * sp, 1 + R() * 4, Math.sin(a) * sp, 0.12 + R() * 0.3, 3 + R() * 2); }
  };

  // ------------------------------------------------------------------------------------------------ telegraphs
  const HOT = [2.4, 0.62, 0.13];
  fx.telegraphRing = (follow, r, dur) => { const d = decals.add(RING, follow.x, follow.z, r * 2.07, dur + 0.12, HOT[0], HOT[1], HOT[2], 0.9); d.mode = 1; d.follow = follow; d.fadeOut = 0.12; return d; };
  fx.telegraphTarget = (p, r, dur) => { const d = decals.add(TARGET, p.x, p.z, r * 2 / 0.6, dur + 0.1, 3.0, 0.85, 0.16, 1); d.mode = 1; d.fadeOut = 0.1; return d; };
  fx.telegraphLane = (p, yaw, length, width, dur) => { const d = decals.add(LANE, p.x + Math.sin(yaw) * length / 2, p.z + Math.cos(yaw) * length / 2, 1, dur + 0.15, HOT[0], HOT[1], HOT[2], 0.9); d.sx = width; d.sz = length; d.rot = yaw; d.mode = 1; d.fadeOut = 0.15; return d; };
  fx.telegraphCone = (p, yaw, length, half, dur) => { const d = decals.add(CONE, p.x, p.z, length * 2, dur + 0.15, 2.6, 0.55, 0.1, 0.9); d.rot = yaw; d.mode = 1; d.p1 = half; d.fadeOut = 0.15; return d; };
  /** Unblockable tell: a hot red cross-flare at the weapon. */
  fx.flare = (p) => {
    sparks.spawn(STAR, p.x, p.y, p.z, 0, 0, 0, 0.32, 0.9, 10, 0.9, 0.5, 1);
    puffs.spawn(GLOWP, p.x, p.y, p.z, 0, 0, 0, 0.36, 1.6, 3, 0.25, 0.12, 1);
  };

  // ------------------------------------------------------------------------------------------------ fire: explosion, chunk, patches, arrows
  fx.explosion = (p, r = 2.2) => {
    const sc = decals.add(SCORCH, p.x, p.z, r * 2.5, 14, 7, 2.2, 0.4, 0.95); sc.mode = 4; sc.user = 5; sc.fadeOut = 4;
    const ring = decals.add(SHOCK, p.x, p.z, r * 3.2, 0.5, 10, 4.6, 1.4, 1); ring.mode = 2; ring.fadeIn = 0.01;
    if (fx.distortion) screen.shock(_a.set(p.x, 0.6, p.z), r * 1.9, 0.45, 0.024);
    puffs.spawn(GLOWP, p.x, 1, p.z, 0, 0, 0, 0.14, r * 2.0, 2.6, 1.4, 0.5, 1);
    sparks.spawn(STAR, p.x, 1, p.z, 0, 0, 0, 0.09, r * 1.1, 5, 3.2, 1.5, 1);
    for (let i = Q(34); i > 0; i--) { // fireball: hot puffs that end as smoke
      cone(0, 1, 0, 1.25);
      const sp = 2.5 + R() * 6.5;
      puffs.spawn(i % 2 ? FIREP : FIREP_B, p.x + _a.x * 0.4, 0.4 + _a.y * 0.5, p.z + _a.z * 0.4, _a.x * sp, _a.y * sp * 0.9 + 1.5, _a.z * sp, 0.7 + R() * 0.9, 0.7 + R() * 0.7, 7, 3.4, 1.1, 1);
    }
    for (let i = Q(12); i > 0; i--) { const a = R() * 6.283, sp = 1 + R() * 2.5; puffs.spawn(SMOKE, p.x + Math.cos(a) * 0.6, 0.5 + R(), p.z + Math.sin(a) * 0.6, Math.cos(a) * sp, 1.5 + R() * 2, Math.sin(a) * sp, 2.2 + R() * 1.6, 0.9 + R() * 0.8, 0.09, 0.085, 0.08, 0.5); }
    for (let i = Q(60); i > 0; i--) { cone(0, 1, 0, 1.3); const sp = 4 + R() * 9; sparks.spawn(i % 3 ? SPARK : EMBER_FALL, p.x, 0.3, p.z, _a.x * sp, _a.y * sp + 2, _a.z * sp, 0.5 + R() * 0.9, 0.014 + R() * 0.014, 9, 4.6, 1.3, 1); }
    for (let i = Q(22); i > 0; i--) { const a = R() * 6.283, sp = 2 + R() * 6; debris.spawn(p.x, 0.3, p.z, Math.cos(a) * sp, 4 + R() * 7, Math.sin(a) * sp, 0.08 + R() * 0.2, 2.4 + R() * 1.6); }
    for (let i = Q(16); i > 0; i--) { ashCol(_col, R()); const a = R() * 6.283, sp = r * 2 * (0.6 + R() * 0.6); puffs.spawn(DUST, p.x, 0.25, p.z, Math.cos(a) * sp, 0.4 + R(), Math.sin(a) * sp, 1.2 + R(), 0.7 + R() * 0.5, _col[0] * 0.7, _col[1] * 0.7, _col[2] * 0.7, 0.32); }
    lights.flash(p.x, 1.4, p.z, 0xff9040, (90) * LI, r * 6, 0.45);
    screen.flash(1, 0.7, 0.4, 0.05, 0.1);
    fx.firePatch(p, r * 0.55, 2.2, true);
  };
  // lobbed chunks in flight
  const chunks = Array.from({ length: 3 }, () => ({ on: false, t: 0, dur: 1, arc: 6, from: new THREE.Vector3(), to: new THREE.Vector3(), pos: new THREE.Vector3(), acc: 0, light: null, explode: true, r: 2.2 }));
  const chunkMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.42, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 1.6, 0.3) }), 3);
  chunkMesh.material.toneMapped = false; chunkMesh.material.fog = false;
  chunkMesh.count = 0; chunkMesh.frustumCulled = false; chunkMesh.name = 'VfxChunks'; chunkMesh.userData.noAO = true;
  fx.chunkMesh = chunkMesh;
  const _m4 = new THREE.Matrix4(), _q4 = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1), _eu = new THREE.Euler();
  /** A burning chunk from -> to on the game's arc (lerp + sin(pi k) * arc). explode: do the landing here (the gallery); in the game the hazard event does it. */
  fx.lob = (from, to, flight, arc = 6, explode = false, r = 2.2) => {
    const c = chunks.find((x) => !x.on) || chunks[0];
    c.on = true; c.t = 0; c.dur = flight; c.arc = arc; c.from.copy(from); c.to.copy(to); c.acc = 0; c.explode = explode; c.r = r;
    c.light = lights.hold(from.x, from.y, from.z, 0xff8030, (30) * LI, 9, 0.3);
    return c;
  };
  // burning ground
  const patches = Array.from({ length: 12 }, () => ({ on: false, t: 0, dur: 3, x: 0, z: 0, r: 1, acc: 0, decal: null, serial: 0, small: false }));
  let patchLight = null;
  /** Fire that burns on the floor for `dur` seconds (the hazard's radius = r). Returns the patch; fx.endPatch(x, z) puts it out early. */
  fx.firePatch = (p, r, dur, small = false) => {
    const f = patches.find((x) => !x.on) || patches[0];
    f.on = true; f.t = 0; f.dur = dur; f.x = p.x; f.z = p.z; f.r = r; f.acc = 0; f.small = small;
    f.decal = decals.add(FIRE, p.x, p.z, r * 2.5, dur + 0.6, 2.2, 0.7, 0.12, 1); f.serial = f.decal.serial; f.decal.fadeIn = 0.2; f.decal.fadeOut = 0.6;
    const sc = decals.add(SCORCH, p.x, p.z, r * 2.4, dur + 9, 6, 1.8, 0.3, 0.85); sc.mode = 4; sc.user = dur + 3; sc.fadeOut = 3;
    return f;
  };
  fx.endPatch = (x, z) => { for (const f of patches) if (f.on && Math.hypot(f.x - x, f.z - z) < 0.4) f.dur = Math.min(f.dur, f.t + 0.4); };
  /** One burning arrow from the sky onto p after `delay` s; it sticks and burns `stay` s. */
  fx.arrow = (p, delay, stay = 3.5) => {
    _a.set(p.x - 3.2 + (R() - 0.5), 13 + R() * 2, p.z - 5.5 + (R() - 0.5));
    const it = arrows.spawn(_a, _b.set(p.x, 0.02, p.z), delay, stay);
    it.acc = 0;
    return it;
  };
  /** A volley hazard: a few arrows into the disc, timed to the hazard's delay. */
  fx.arrowVolley = (p, r, delay) => {
    const n = Q(3);
    for (let i = 0; i < n; i++) { const a = R() * 6.283, d = i === 0 ? 0 : r * Math.sqrt(R()) * 0.85; fx.arrow(_c.set(p.x + Math.cos(a) * d, 0, p.z + Math.sin(a) * d), Math.max(delay - 0.02 - R() * 0.12, 0.08)); }
  };
  const arrowLand = (it) => {
    for (let i = Q(8); i > 0; i--) { cone(0, 1, 0, 1.1); const sp = 1.5 + R() * 3; sparks.spawn(EMBER_FALL, it.pos.x, 0.1, it.pos.z, _a.x * sp, _a.y * sp, _a.z * sp, 0.4 + R() * 0.5, 0.016, 8, 3.6, 0.9, 1); }
    ashCol(_col, R()); puffs.spawn(DUST, it.pos.x, 0.08, it.pos.z, 0, 0.4, 0, 0.6, 0.25, _col[0], _col[1], _col[2], 0.25);
  };

  // ------------------------------------------------------------------------------------------------ furnace breath
  const breath = { on: false, origin: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, 1), len: 9, width: 3.4, acc: 0, acc2: 0, light: null, scorch: null, amt: 0, t: 0 };
  fx.breath = breath;
  /** Start / steer the fire jet (call every frame while it burns with the live mouth position and direction). */
  fx.breathSet = (origin, dir, len = 9, halfAngle = 0.4) => {
    breath.origin.copy(origin); breath.dir.copy(dir).normalize(); breath.len = len; breath.width = Math.tan(halfAngle) * len * 2 * 0.62;
    if (!breath.on) {
      breath.on = true; breath.t = 0; jet.on = true; jet.uniforms.uSeed.value = R();
      breath.light = lights.hold(origin.x, origin.y, origin.z, 0xff7a28, (55) * LI, len * 1.5, 0.4);
      const yaw = Math.atan2(dir.x, dir.z);
      const s = decals.add(SCORCH, origin.x + dir.x * len * 0.55, origin.z + dir.z * len * 0.55, 1, 22, 7, 2.0, 0.35, 0); s.sx = breath.width * 0.9; s.sz = len * 1.05; s.rot = yaw; s.mode = 4; s.user = 9; s.fadeOut = 5; s.fadeIn = 1.2;
      breath.scorch = s; breath.scorchSerial = s.serial;
    }
  };
  fx.breathStop = () => { if (!breath.on) return; breath.on = false; jet.on = false; if (breath.light) { breath.light.hold = false; breath.light.dur = 0.5; breath.light.t = 0; breath.light = null; } };

  /** Radial cinder wave from the body: a hot ring on the floor, embers thrown low and outward, flash. */
  fx.cinderBurst = (p, r = 5) => {
    const ring = decals.add(SHOCK, p.x, p.z, r * 2.1, 0.6, 14, 4.4, 0.8, 1); ring.mode = 2; ring.fadeIn = 0.01;
    const gl = decals.add(GLOW, p.x, p.z, r * 2.2, 0.5, 1.6, 0.5, 0.08, 0.7); gl.fadeIn = 0.03; gl.fadeOut = 0.45;
    if (fx.distortion) screen.shock(_a.set(p.x, 0.8, p.z), r * 1.1, 0.4, 0.022);
    const n = Q(90);
    for (let i = 0; i < n; i++) { const a = (i / n) * 6.283 + R() * 0.1, c = Math.cos(a), s = Math.sin(a), sp = r * 2.2 * (0.6 + 0.6 * R()); sparks.spawn(i % 2 ? EMBER_FALL : SPARK, p.x + c * 0.6, 0.3 + R() * 1.2, p.z + s * 0.6, c * sp, 0.5 + R() * 3.5, s * sp, 0.5 + R() * 0.8, 0.016 + R() * 0.016, 9, 3.6, 0.8, 1); }
    const m = Q(22);
    for (let i = 0; i < m; i++) { const a = (i / m) * 6.283, c = Math.cos(a), s = Math.sin(a), sp = r * 1.7; puffs.spawn(i % 2 ? FIREP : FIREP_B, p.x + c * 0.8, 0.5, p.z + s * 0.8, c * sp, 0.6 + R(), s * sp, 0.5 + R() * 0.4, 0.7 + R() * 0.5, 6, 2.4, 0.6, 0.9); }
    puffs.spawn(GLOWP, p.x, 1.2, p.z, 0, 0, 0, 0.2, r * 1.6, 5, 2.2, 0.7, 1);
    lights.flash(p.x, 1.5, p.z, 0xff7a30, (110) * LI, r * 3.5, 0.4);
    screen.ca(0.004, 0.25);
  };
  /** Phase change: the chest gate blows open. p = the gate, dir = the way it faces. */
  fx.phaseBurst = (p, dir) => {
    const dx = dir ? dir.x : 0, dz = dir ? dir.z : -1;
    if (fx.distortion) screen.shock(p, 16, 0.9, 0.04);
    screen.radialBlur(p, 0.085, 0.6); screen.ca(0.008, 0.45); screen.flash(1, 0.62, 0.3, 0.1, 0.09);
    const ring = decals.add(SHOCK, p.x, p.z, 26, 1.0, 5, 1.5, 0.3, 1); ring.mode = 2; ring.fadeIn = 0.01;
    const sc = decals.add(SCORCH, p.x + dx * 2.2, p.z + dz * 2.2, 8, 18, 7, 2, 0.3, 0.9); sc.mode = 4; sc.user = 8; sc.fadeOut = 4;
    for (let i = Q(150); i > 0; i--) { // the ember storm out of the open chest
      cone(dx, 0.25, dz, 0.75);
      const sp = 6 + R() * 16;
      sparks.spawn(i % 3 === 0 ? SPARK : EMBER_FALL, p.x, p.y + (R() - 0.5) * 0.8, p.z, _a.x * sp, _a.y * sp + 1.5, _a.z * sp, 0.8 + R() * 1.6, 0.018 + R() * 0.02, 10, 3.6, 0.7, 1);
    }
    for (let i = Q(36); i > 0; i--) { cone(dx, 0.2, dz, 0.6); const sp = 4 + R() * 11; puffs.spawn(i % 2 ? FIREP : FIREP_B, p.x + _a.x, p.y + _a.y * 0.5, p.z + _a.z, _a.x * sp, _a.y * sp + 1, _a.z * sp, 0.8 + R() * 0.8, 0.9 + R() * 0.9, 8, 3, 0.8, 1); }
    const n = Q(36);
    for (let i = 0; i < n; i++) { ashCol(_col, R()); const a = (i / n) * 6.283, c = Math.cos(a), s = Math.sin(a), sp = 9 + R() * 6; puffs.spawn(i % 2 ? DUST : DUST_B, p.x + c, 0.3, p.z + s, c * sp, 0.5 + R() * 1.4, s * sp, 1.6 + R() * 1.2, 1.0 + R() * 0.7, _col[0] * 0.75, _col[1] * 0.7, _col[2] * 0.66, 0.34); }
    for (let i = Q(26); i > 0; i--) { cone(dx, 0.6, dz, 0.9); const sp = 4 + R() * 8; debris.spawn(p.x, Math.max(p.y - 0.5, 0.3), p.z, _a.x * sp, _a.y * sp + 2, _a.z * sp, 0.08 + R() * 0.2, 2.6 + R() * 1.6); }
    puffs.spawn(GLOWP, p.x, p.y, p.z, 0, 0, 0, 0.3, 4.5, 3.4, 1.4, 0.4, 1);
    lights.flash(p.x + dx, p.y, p.z + dz, 0xff6a20, (130) * LI, 26, 0.9);
  };
  /** Stance break: the body cracks: white flash, a fountain of sparks from the core, a slow-motion beat (owner applies fx.slowmo). */
  fx.slowmo = { t: 1e9, dur: 0.4, scale: 0.25 };
  fx.stanceBreak = (p) => {
    sparks.spawn(STAR, p.x, p.y, p.z, 0, 0, 0, 0.16, 0.9, 3.5, 3.2, 2.8, 1);
    sparks.spawn(RINGP, p.x, p.y, p.z, 0, 0, 0, 0.3, 0.5, 5, 4.4, 3.4, 1);
    puffs.spawn(GLOWP, p.x, p.y, p.z, 0, 0, 0, 0.2, 1.5, 1.5, 1.3, 1.0, 1);
    for (let i = Q(120); i > 0; i--) { cone(0, 0.5, 0, 1.45); const sp = 4 + R() * 10, o = 0.1 + R() * 0.6; sparks.spawn(SPARK, p.x + _a.x * o, p.y + _a.y * o, p.z + _a.z * o, _a.x * sp, _a.y * sp + 2, _a.z * sp, 0.4 + R() * 0.9, 0.011 + R() * 0.01, 6, 4.2, 2, 1); }
    for (let i = Q(10); i > 0; i--) { const g = 0.1 + R() * 0.1; cone(0, 0.4, 0, 1.3); puffs.spawn(ASH, p.x, p.y, p.z, _a.x * 3, _a.y * 3, _a.z * 3, 0.9 + R() * 0.6, 0.4 + R() * 0.3, g, g, g, 0.45); }
    lights.flash(p.x, p.y, p.z, 0xfff0d0, (60) * LI, 12, 0.3);
    screen.flash(1, 0.96, 0.88, 0.07, 0.1); screen.ca(0.006, 0.35);
    fx.slowmo.t = 0; fx.slowmo.dur = 0.42; fx.slowmo.scale = 0.22;
  };

  // ------------------------------------------------------------------------------------------------ seal, brazier, wake, death
  const seal = { on: false, x: 0, z: 46.6, half: 2.2, height: 5.7, acc: 0 };
  fx.sealState = seal;
  /** The ash curtain closes: a burst across the opening, then it keeps shedding ash and embers while it stands. */
  fx.sealClose = (x, z, half, height) => {
    seal.on = true; seal.x = x; seal.z = z; seal.half = half; seal.height = height;
    for (let i = Q(46); i > 0; i--) { const g = 0.3 + R() * 0.25; puffs.spawn(i % 2 ? DUST : DUST_B, x + (R() - 0.5) * 2 * half, R() * height, z + (R() - 0.5) * 0.3, (R() - 0.5) * 1.5, -0.5 - R() * 1.5, 0.6 + R() * 2.2, 1.2 + R() * 1.2, 0.6 + R() * 0.6, g, g * 0.97, g * 0.93, 0.4); }
    for (let i = Q(70); i > 0; i--) sparks.spawn(EMBER_FALL, x + (R() - 0.5) * 2 * half, R() * height, z, (R() - 0.5) * 2, -1 + R() * 2.5, 0.5 + R() * 3.5, 0.8 + R() * 1.4, 0.016 + R() * 0.016, 8, 3, 0.7, 1);
    const g = decals.add(GLOW, x, z + 0.4, half * 2.6, 1.6, 1.0, 0.35, 0.08, 0.8); g.fadeIn = 0.1; g.fadeOut = 1.2;
    lights.flash(x, 1.5, z + 0.6, 0xff8a40, (40) * LI, 10, 0.9);
  };
  fx.sealOpen = () => { seal.on = false; };
  fx.brazierIgnite = (p) => {
    for (let i = Q(14); i > 0; i--) { cone(0, 1, 0, 0.5); const sp = 1.5 + R() * 4; puffs.spawn(i % 2 ? FIREP : FIREP_B, p.x + (R() - 0.5) * 0.3, p.y, p.z + (R() - 0.5) * 0.3, _a.x * sp, _a.y * sp, _a.z * sp, 0.5 + R() * 0.6, 0.3 + R() * 0.35, 4.5, 2.0, 0.55, 1); }
    for (let i = Q(50); i > 0; i--) { cone(0, 1, 0, 0.7); const sp = 2 + R() * 6; sparks.spawn(i % 2 ? EMBER : SPARK, p.x, p.y, p.z, _a.x * sp, _a.y * sp, _a.z * sp, 0.6 + R() * 1.2, 0.014 + R() * 0.016, 9, 4.6, 1.2, 1); }
    sparks.spawn(RINGP, p.x, p.y, p.z, 0, 0, 0, 0.4, 0.35, 4, 2.2, 0.8, 1);
    puffs.spawn(GLOWP, p.x, p.y + 0.2, p.z, 0, 0, 0, 0.45, 1.4, 1.4, 0.7, 0.2, 1);
    const g = decals.add(GLOW, p.x, p.z, 6, 1.2, 0.9, 0.4, 0.1, 0.7); g.fadeIn = 0.05; g.fadeOut = 1.0;
    lights.flash(p.x, p.y + 0.4, p.z, 0xffa050, (40) * LI, 12, 0.8);
  };
  /** Ash shed off a body part (the boss waking, moving after long stillness). */
  fx.ashShed = (p, amount = 1) => {
    for (let i = Q(4 * amount); i > 0; i--) { const g = 0.42 + R() * 0.2; puffs.spawn(ASH, p.x + (R() - 0.5) * 1.2, p.y + (R() - 0.5) * 0.6, p.z + (R() - 0.5) * 1.2, (R() - 0.5) * 0.8, -0.2 - R() * 0.8, (R() - 0.5) * 0.8, 1.2 + R() * 1.2, 0.3 + R() * 0.35, g, g * 0.97, g * 0.92, 0.3); }
  };
  // death: ash and embers stream off the body and rise through the open roof
  const death = { on: false, t: 0, dur: 14, acc: 0, acc2: 0, sample: null };
  fx.deathState = death;
  /** sample(out) -> a random point on the body. */
  fx.deathStart = (sample, dur = 14) => { death.on = true; death.t = 0; death.dur = dur; death.sample = sample; death.acc = death.acc2 = 0; };
  fx.deathStop = () => { death.on = false; };

  // ------------------------------------------------------------------------------------------------ per frame
  let stormAcc = 0, sealAcc = 0, patchAcc = 0;
  fx.update = (dt) => {
    fx.time += dt;
    // ---- lobbed chunks
    let nChunk = 0;
    for (const c of chunks) {
      if (!c.on) continue;
      c.t += dt;
      const k = Math.min(c.t / c.dur, 1);
      c.pos.lerpVectors(c.from, c.to, k); c.pos.y += Math.sin(Math.PI * k) * c.arc;
      _eu.set(c.t * 5, c.t * 3.1, c.t * 4.3); _q4.setFromEuler(_eu);
      _m4.compose(c.pos, _q4, _one); chunkMesh.setMatrixAt(nChunk++, _m4);
      c.acc += dt * 70 * fx.scale;
      while (c.acc >= 1) {
        c.acc--;
        puffs.spawn(R() < 0.5 ? FIREP : FIREP_B, c.pos.x + (R() - 0.5) * 0.3, c.pos.y + (R() - 0.5) * 0.3, c.pos.z + (R() - 0.5) * 0.3, (R() - 0.5) * 1.2, 0.4 + R(), (R() - 0.5) * 1.2, 0.5 + R() * 0.7, 0.45 + R() * 0.4, 8, 3.2, 0.8, 1);
        if (R() < 0.5) sparks.spawn(EMBER_FALL, c.pos.x, c.pos.y, c.pos.z, (R() - 0.5) * 3, (R() - 0.5) * 3, (R() - 0.5) * 3, 0.5 + R() * 0.8, 0.016, 9, 3.6, 0.8, 1);
      }
      puffs.spawn(GLOWP, c.pos.x, c.pos.y, c.pos.z, 0, 0, 0, 0.06, 1.5, 3.4, 1.4, 0.4, 1);
      if (c.light) c.light.light.position.copy(c.pos);
      if (k >= 1) { c.on = false; if (c.light) { c.light.hold = false; c.light.t = c.light.dur; c.light.light.intensity = 0; c.light = null; } if (c.explode) { fx.explosion(c.to, c.r); fx.shake(0.6, c.to); } }
    }
    if (nChunk > 0 || chunkMesh.count > 0) chunkMesh.instanceMatrix.needsUpdate = true;
    chunkMesh.count = nChunk;

    // ---- arrows: a flame at the buried head while they stand, a streak while they fall
    arrows.update(dt, arrowLand);
    for (const it of arrows.items) {
      if (!it.on) continue;
      if (!it.landed && dt > 0) { // the burning head: one stretched streak per frame, moving with the arrow
        const iv = 1 / it.fly;
        sparks.spawn(ARROW_FIRE, it.pos.x, it.pos.y, it.pos.z, (it.to.x - it.from.x) * iv, (it.to.y - it.from.y) * iv, (it.to.z - it.from.z) * iv, 0.09, 0.022, 9, 3.8, 0.9, 1);
      }
      it.acc += dt * (it.landed ? 16 : 40) * fx.scale;
      while (it.acc >= 1) {
        it.acc--;
        if (it.landed) {
          if (it.t < it.fly + it.stay - 0.5) puffs.spawn(FLAME, it.pos.x + (R() - 0.5) * 0.06, 0.2, it.pos.z + (R() - 0.5) * 0.06, 0, 0.5 + R() * 0.5, 0, 0.3 + R() * 0.25, 0.26 + R() * 0.14, 6, 2.6, 0.6, 0.9);
        } else {
          if (R() < 0.3) sparks.spawn(EMBER_FALL, it.pos.x, it.pos.y, it.pos.z, (R() - 0.5), R(), (R() - 0.5), 0.4, 0.014, 8, 3.2, 0.7, 1);
        }
      }
    }

    // ---- burning ground: flame licks, embers, smoke, one shared light on the patch nearest the player
    let best = null, bd = 1e9, live = 0;
    for (const f of patches) {
      if (!f.on) continue;
      f.t += dt;
      if (f.t >= f.dur) { f.on = false; if (f.decal && f.decal.serial === f.serial) decals.kill(f.decal, 0.5); continue; }
      live++;
      const d = (f.x - fx.focus.x) ** 2 + (f.z - fx.focus.z) ** 2;
      if (d < bd) { bd = d; best = f; }
      const fade = Math.min(f.t / 0.25, 1) * Math.min((f.dur - f.t) / 0.6, 1);
      f.acc += dt * (f.small ? 22 : 27) * f.r * fade * fx.scale;
      while (f.acc >= 1) {
        f.acc--;
        const a = R() * 6.283, rr = f.r * Math.sqrt(R()) * 0.8, x = f.x + Math.cos(a) * rr, z = f.z + Math.sin(a) * rr, h = (0.55 + R() * 0.7) * (1.15 - rr / f.r * 0.5);
        puffs.spawn(FLAME, x, 0.02 + h * 0.5, z, (R() - 0.5) * 0.3, 0.5 + R() * 0.8, (R() - 0.5) * 0.3, 0.32 + R() * 0.3, h, 6.5, 2.7, 0.55, 0.85);
        if (R() < 0.35) sparks.spawn(EMBER, x, 0.2 + R() * 0.5, z, (R() - 0.5) * 0.8, 1 + R() * 1.6, (R() - 0.5) * 0.8, 0.8 + R() * 1, 0.016 + R() * 0.012, 8, 3.4, 0.8, 1);
        if (R() < 0.14) puffs.spawn(SMOKE, x, 0.9, z, (R() - 0.5) * 0.4, 0.9 + R() * 0.6, (R() - 0.5) * 0.4, 1.8 + R(), 0.4 + R() * 0.3, 0.07, 0.065, 0.06, 0.3);
      }
    }
    if (best) {
      if (!patchLight) patchLight = lights.hold(best.x, 0.9, best.z, 0xff7626, (30) * LI, 8, 0.4);
      if (patchLight) { patchLight.light.position.set(best.x, 0.9, best.z); patchLight.peak = (18 + 14 * Math.min(live, 3)) * LI * 1.6 * Math.min((best.dur - best.t) / 0.6, 1); patchLight.light.distance = 5 + best.r * 3; }
    } else if (patchLight) { patchLight.hold = false; patchLight.dur = 0.4; patchLight.t = 0; patchLight = null; }

    // ---- furnace breath
    jet.update(dt);
    if (breath.on) {
      breath.t += dt;
      const o = breath.origin, d = breath.dir, L = breath.len;
      jet.place(o, d, L * 1.08, breath.width);
      // side vectors of the jet
      _b.crossVectors(d, _up).normalize(); _c.crossVectors(_b, d);
      breath.acc += dt * 150 * fx.scale;
      while (breath.acc >= 1) {
        breath.acc--;
        const sp = 15 + R() * 9, sx = (R() - 0.5) * 0.62, sy = (R() - 0.5) * 0.5;
        const vx = (d.x + _b.x * sx + _c.x * sy) * sp, vy = (d.y + _b.y * sx + _c.y * sy) * sp, vz = (d.z + _b.z * sx + _c.z * sy) * sp;
        const s0 = R() * 0.6;
        puffs.spawn(JETP, o.x + d.x * s0, o.y + d.y * s0, o.z + d.z * s0, vx, vy, vz, 0.42 + R() * 0.3, 0.3 + R() * 0.25, 9, 3.6, 0.9, 1);
        if (R() < 0.55) sparks.spawn(R() < 0.5 ? SPARK : EMBER_FALL, o.x, o.y, o.z, vx * (0.9 + R() * 0.6), vy + 1 + R() * 3, vz * (0.9 + R() * 0.6), 0.5 + R() * 0.8, 0.014 + R() * 0.014, 10, 4.2, 1, 1);
        if (R() < 0.12) { const t = L * (0.6 + R() * 0.5); puffs.spawn(SMOKE, o.x + d.x * t, Math.max(o.y + d.y * t, 0.4) + 0.4, o.z + d.z * t, d.x * 2, 1.6 + R(), d.z * 2, 1.6 + R(), 0.9 + R() * 0.6, 0.06, 0.055, 0.05, 0.4); }
      }
      // where the jet meets the floor: licks along the scorch
      breath.acc2 += dt * 30 * fx.scale;
      while (breath.acc2 >= 1) {
        breath.acc2--;
        const t = L * (0.25 + R() * 0.8), w = (R() - 0.5) * breath.width * 0.6 * (t / L);
        puffs.spawn(FLAME, o.x + d.x * t + _b.x * w, 0.3, o.z + d.z * t + _b.z * w, d.x * 2, 0.6 + R(), d.z * 2, 0.3 + R() * 0.25, 0.5 + R() * 0.5, 7, 2.8, 0.6, 0.8);
      }
      if (breath.light) { breath.light.light.position.set(o.x + d.x * L * 0.35, Math.max(o.y + d.y * L * 0.35, 0.8), o.z + d.z * L * 0.35); breath.light.peak = 110 * LI * Math.min(breath.t / 0.2, 1); }
      if (breath.scorch && breath.scorch.serial === breath.scorchSerial && breath.scorch.on) {
        const s = breath.scorch; s.a = Math.min(s.a + dt * 1.6, 0.9); s.x = o.x + d.x * L * 0.58; s.z = o.z + d.z * L * 0.58; s.rot = Math.atan2(d.x, d.z);
      }
      if (fx.distortion) {
        screen.heat(0, _a.copy(o).addScaledVector(d, L * 0.35), 2.6, 0.0042);
        screen.heat(1, _a.copy(o).addScaledVector(d, L * 0.8), 3.2, 0.0034);
      }
    }

    // ---- the seal: ash sheds down the curtain, embers run along its rim
    if (seal.on && Math.abs(fx.focus.z - seal.z) < 30) {
      sealAcc += dt * 22 * fx.scale;
      while (sealAcc >= 1) {
        sealAcc--;
        const x = seal.x + (R() - 0.5) * 2 * seal.half, y = R() * seal.height, g = 0.4 + R() * 0.2;
        if (R() < 0.45) puffs.spawn(R() < 0.5 ? DUST : DUST_B, x, y, seal.z + 0.15, (R() - 0.5) * 0.6, -0.4 - R() * 0.8, 0.15 + R() * 0.5, 1.6 + R() * 1.2, 0.5 + R() * 0.5, g, g * 0.97, g * 0.93, 0.22);
        else sparks.spawn(EMBER_FALL, x, y, seal.z + 0.1, (R() - 0.5) * 0.8, -0.3 + R() * 1.2, 0.2 + R() * 0.8, 1 + R() * 1.4, 0.014 + R() * 0.012, 7, 2.6, 0.6, 1);
      }
    }

    // ---- ember storm (phase 2): embers on the air all around the player
    if (fx.storm > 0.01) {
      stormAcc += dt * 70 * fx.storm * fx.scale;
      while (stormAcc >= 1) {
        stormAcc--;
        const a = R() * 6.283, r = 2 + 13 * Math.sqrt(R());
        sparks.spawn(EMBER, fx.focus.x + Math.cos(a) * r, R() * 5.5, fx.focus.z + Math.sin(a) * r, -1.2 + (R() - 0.5) * 1.6, 0.4 + R() * 1.3, 0.6 + (R() - 0.5) * 1.6, 2.2 + R() * 2.4, 0.02 + R() * 0.02, 7, 2.4, 0.5, 1);
      }
    }

    // ---- death: the body sheds ash, embers climb to the open roof
    if (death.on) {
      death.t += dt;
      const k = death.t / death.dur;
      if (k >= 1) death.on = false;
      else {
        const env = Math.min(death.t / 1.5, 1) * Math.min((1 - k) * 3, 1);
        death.acc += dt * 34 * env * fx.scale; death.acc2 += dt * 60 * env * fx.scale;
        while (death.acc >= 1) { death.acc--; death.sample(_a); const g = 0.12 + R() * 0.2; puffs.spawn(R() < 0.5 ? ASH : SMOKE, _a.x, _a.y, _a.z, -0.5 + (R() - 0.5) * 0.8, 0.5 + R() * 1.2, 0.3 + (R() - 0.5) * 0.8, 2.4 + R() * 2.2, 0.5 + R() * 0.6, g, g * 0.97, g * 0.93, 0.5); }
        while (death.acc2 >= 1) { death.acc2--; death.sample(_a); sparks.spawn(EMBER, _a.x, _a.y, _a.z, -0.4 + (R() - 0.5) * 1.2, 1.2 + R() * 2.6, 0.2 + (R() - 0.5) * 1.2, 3 + R() * 3.5, 0.03 + R() * 0.035, 9, 3.6, 0.9, 1); }
      }
    }
    void patchAcc;
  };
  fx.clear = () => {
    puffs.clear(); sparks.clear(); decals.clear(); debris.clear(); arrows.clear(); lights.clear();
    for (const c of chunks) c.on = false; for (const f of patches) f.on = false; patchLight = null;
    breath.on = false; jet.on = false; jet.amt = 0; breath.light = null; death.on = false; fx.storm = 0;
  };
  fx.live = () => ({ puffs: puffs.n, sparks: sparks.n, decals: decals.geo.instanceCount, debris: debris.n, arrows: arrows.mesh.count });
  return fx;
}
