// ---------------------------------------------------------------------------
// Atmosphere / look settings for the siege gatehouse world. Everything a look pass would tune lives here
// (post-processing numbers are in src/config.js -> render.post, set from POST below at startup).
// ---------------------------------------------------------------------------
export const ATMOS = {
  // global wind: unit direction (xz) + base strength (m/s) + gusts. Drives banners, grass, smoke, embers, dust
  // and is copied into the knight's cloth wind (config.cloth.wind) at startup.
  wind: { dir: [-0.82, 0, 0.42], strength: 1.6, gust: 1.4, gustFreq: 0.17 },

  fog: {
    color: 0x8a97a0, // cool blue-grey haze (colour script: exterior); also what the matte layers grade into
    density: 0.0075, // exp2 distance fog: ~10 % at the gatehouse from the spawn, ~55 % at the keep
    // height fog: extra extinction that decays with altitude, so the moat fills with mist
    heightDensity: 0.02,
    heightBase: -9, // m: altitude at which the height fog reaches full density
    heightFalloff: 5.5, // m: e-folding height above the base
    // fog COLOUR by depth / height / direction (fog.js): near and low it is a darker teal, high and far it is the
    // pale haze above, and toward the key light it picks up warm in-scattering
    lowTint: [0.62, 0.74, 0.78], // multiplies the colour at and below lowY ...
    lowY: -8,
    highY: 16, // ... fading to x1 by here
    nearTint: [0.82, 0.9, 0.94], // multiplies the colour of thin (near) fog; 1 by `nearFar` of optical depth
    sunColor: 0xd9b48c, // in-scattering toward the key light
    sunAmount: 0.38,
    sunPower: 5,
  },

  sky: { texture: 'tex/sky2.png', tint: 0xdfe6ee, brightness: 1.0, gain: 2.5, lift: 0.05, horizonBlend: 0.16, horizonGlow: 0xffb27a, horizonGlowAmount: 0.3 },

  light: {
    exposure: 1.1,
    // lighting pass: the key is a LOW sun break in the overcast, ahead-RIGHT of the knight (fix round: 30 deg up, raking across the causeway): long
    // shadows down the causeway, a rim on his left shoulder and on the towers, the gatehouse front in sky-lit shade.
    // The same sun enters the hall over the north and east walls: the entrance half of the floor is lit in shafts that
    // come down toward the player over the boss; the dais end is in shade, lit by the braziers and the furnace.
    keyDir: [0.78, 0.5, 0.36], // exterior: 30 deg up, from ahead-right: the light rakes ACROSS the causeway (long shadows of the parapet, the props and the knight)
    keyColor: 0xffe3c2, // warm break ...
    keyIntensity: 3.2,
    hemiSky: 0xa4bcd2, // ... against a cool sky fill and a warm-brown ground bounce: coloured shadows, never neutral grey
    hemiGround: 0x5e4a38,
    hemiIntensity: 1.05,
    envIntensity: 0.7,
    rimColor: 0xffe2c4, // Fresnel rim on the knight (lighting.js), toward the key
    rimAmount: 0.8,
    rimPow: 1.8, // wide enough to read at chase-camera distance
    heroFill: 0.12, // camera-side fill on the knight only (lighting.js RIM_GLSL); small outside, where the sky fill does the work
    adaptUp: 1.8, // s: eye adaptation when the target exposure rises (walking into the dark) ...
    adaptDown: 1.4, // ... and when it falls (the hall settling after the passage, coming back out)
    shadowExtent: 36, // m half-size of the shadow frustum that follows the knight outside
    shadowMapSize: 2048,
    shadowRadius: 4,
    fireColor: 0xff7a2e, // deeper orange than the old 0xff9552: reads as fire against the blue-grey
    fireIntensity: 17,
    fireDistance: 13,
    brazierIntensity: 18, // the hall's great braziers
    brazierDistance: 19,
    maxFireLights: 7, // pooled: handed to the fires nearest the knight (particles.js createFireLights)
    poolRadius: 4.2, // m: additive warm pool on the ground under each fire
    poolIntensity: 0.26,
  },

  // the hall's own atmosphere: blended in as the knight walks through the gate (index.js zone blend, z 43 -> 50)
  hall: {
    fogColor: 0x5f747c, // deep teal-grey haze
    fogDensity: 0.011,
    keyDir: [0.5, 0.55, 0.67], // same bearing, lower (33 deg): the director tilts the key as he walks through the gate passage
    keyColor: 0xd8e4f2, // the same sun, cold through the cloud and the smoke: the hall's key is its shafts
    keyIntensity: 2.3,
    hemiIntensity: 0.9, // cool fill from the open roof; the walls shade the rest (deep but readable shadows)
    hemiSky: 0x8ea6c0,
    hemiGround: 0x4e382a, // warm bounce off the fire-lit floor
    envIntensity: 0.9, // the hall's own reflection probe (lighting.js buildHallEnv)
    exposure: 1.0, // the hall's lit floor is the reference; the eye closes down to it over ~1.5 s after the passage
    passageExposure: 1.5, // target in the middle of the dark gate passage (the lag never quite reaches it at a run)
    rimColor: 0xbcd6f2, // cold rim on the knight, warm-cold on the boss
    rimAmount: 1.4,
    heroFill: 0.7, // the key is ahead of him in here: without this the chase camera sees a black cut-out
    heroColor: 0xc4d6ee,
    bossRimAmount: 1.1,
    bossFill: 0.55, // camera-side fill on the boss (lighting.js), like the knight's heroFill
    shadowExtent: 30, // m half-size of the fixed shadow frustum over the hall
    shaftColor: 0xbcd2e6, // cold light through the missing roof
    shaftGain: 0.1, // (the card shafts of the low tier)
    // ray-marched air (volumetrics.js): gains are per metre of path
    // sunCeiling: the most the shafts can add along one ray (HDR units); fadeZ0..1: the air's gain comes in over this stretch of the walk in
    volumetric: { sunGain: 0.0095, sunCeiling: 0.2, fireGain: 0.014, furnaceGain: 0.04, breathGain: 0.04, emberAmbient: 0.004, stepsHigh: 12, stepsMedium: 8, fadeZ0: 44, fadeZ1: 58 },
    grade: { saturation: 1.1, contrast: 1.24, vignette: 0.5, warmth: 0.05 },
  },

  particles: {
    smokePerFire: 30,
    smokePerPlume: 42,
    smokePerColumn: 36,
    embersPerFire: 60,
    embersPerField: 34,
    driftEmbers: 260,
    dust: 420,
    smokeColor: 0xa0aab2, // pale blue-grey, a touch lighter than the fog
    smokeDark: 0x4a4b4e, // at the source
    emberColor: 0xff621a,
    emberGain: 15, // HDR multiplier: what makes the bloom catch them
  },

  grass: { count: 30000, color: 0x26381a, dry: 0x5a4f26, height: 0.62 },

  // albedo trims and contact darkening for the GLB assets (assets.js)
  // per-kind tints are RGB now: stone a touch warm (the cool half comes from the macro variation and the sky fill)
  look: { tint: { stone: [0.72, 0.7, 0.66], rock: [0.74, 0.75, 0.74], wood: [0.9, 0.8, 0.7], iron: [0.82, 0.8, 0.78], char: [1, 1, 1] }, baseDarken: 0.46 },

  // fake distance: radius (m) of each curved matte card, its height, how far it is graded into the fog colour
  matte: [
    // full rings need an EVEN repeat (the texture is mirror-repeated, which is what makes it seamless)
    { texture: 'tex/matte_hills.png', radius: 420, height: 150, y: -14, haze: 0.8, arc: [0, 360], repeat: 8, offset: 0.13 },
    { texture: 'tex/matte_castle.png', radius: 300, height: 122, y: -6, haze: 0.64, arc: [58, 122], repeat: 1, offset: 0 }, // behind the gatehouse (+Z is 90 deg)
    { texture: 'tex/matte_hills.png', radius: 250, height: 78, y: -4, haze: 0.56, arc: [0, 360], repeat: 6, offset: 0.41 },
  ],

};

// post chain tuning (copied over config.render.post)
export const POST = {
  enabled: true,
  ssao: true,
  bloom: true,
  bloomStrength: 0.4,
  bloomRadius: 0.8, // (UnrealBloom mirrors the mip weights with the radius: 0.8 = tight core 0.36 .. wide tail 0.84)
  bloomThreshold: 1.05, // HDR: only embers, flames and hot highlights bloom
  bloomMax: 5, // the bright pass is capped here (hue kept): stacked fire blooms like one flame, not twenty
  bloomTints: [[1, 1, 1], [1, 0.97, 0.93], [1, 0.92, 0.84], [1, 0.86, 0.74], [1, 0.8, 0.66]], // the wide tail leans warm
  lift: 0.02, // black-point lift (tinted cool): the hall's corners stay readable
  liftColor: [0.62, 0.8, 1.0],
  vignette: 0.42,
  grain: 0.03,
  saturation: 1.05, // colour script: richer, not greyer (was 0.9) ...
  tint: [0.985, 1.0, 1.015], // ... no green cast; the split toning below does the work
  warmth: 0.035,
  contrast: 1.14,
  ao: { radius: 0.75, scale: 1.35, thickness: 1.4, intensity: 1.0 },
};

// parametric grade added to the Finish pass by world/grade.js (no LUT file): split toning, selective saturation of
// the warm hues (the oxblood cape, banners, fire), a filmic toe. `exterior` and `hall` are crossfaded by zone.
export const GRADE = {
  exterior: { shadowTint: [0.9, 1.0, 1.08], highTint: [1.06, 1.0, 0.92], split: 0.5, warmSat: 0.5, coolSat: 0.08, toe: 0.06 },
  hall: { shadowTint: [0.86, 1.0, 1.1], highTint: [1.08, 1.0, 0.9], split: 0.62, warmSat: 0.4, coolSat: 0.12, toe: 0.09 },
};

export default ATMOS;
