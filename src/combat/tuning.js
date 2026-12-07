// ---------------------------------------------------------------------------
// Combat tuning: the one table for vitals, costs, damage, stance, per-action frame data and the fight camera
// (docs/soulslike_design.md, sections 1.2 - 1.8). Everything is data; the controller and src/combat/combat.js only
// interpret it. All times are MILLISECONDS of on-screen time counted from the moment the input is accepted;
// distances are metres, angles degrees. The fixed combat clock (STEP_HZ) evaluates them, so 60 / 120 / 144 Hz
// displays behave the same.
// ---------------------------------------------------------------------------

export const STEP_HZ = 60; // fixed combat step
export const MAX_STEPS = 4; // per rendered frame; anything beyond is dropped (the game slows down instead of spiralling)

export const VITALS = {
  hp: 500, // (x5: was 100)
  stamina: 100,
  staminaFloor: -20, // an action may start at any stamina > 0 and overdraw down to this
  regen: 30, // per second
  regenDelay: 800, // after any spend
  regenAfterAction: 150, // ... and never before this long after an attack / roll / jump hands control back (its moveAt)
  regenDelayGuardBreak: 1200,
  regenGuardFactor: 0.4, // while the guard is up
  sprintDrain: 8, // per second
  sprintResume: 12, // after running dry the sprint only re-engages above this
  flasks: 3,
  flaskHeal: 200, // (40 % of the bar, as before the x5 health)
  guardStaminaFactor: 0.55, // share of an attack's stamina damage a blocked hit costs
  guardArc: 140, // degrees, frontal
  guardBreakVulnerable: 1.2, // damage factor of the next hit taken during a guard break
  counterHitBonus: 1.3, // player damage when it lands during the target's own active window
  antiStunHits: 2, // after this many consecutive hits without a player action ...
  antiStunInvuln: 500, // ... the next ms are invulnerable
};

export const INPUT = {
  buffer: 350, // single slot, last press wins
  guardCounterWindow: 400, // heavy within this of a blocked hit = guard counter
  parryWindow: 170, // from a fresh guard press
  parryWindowSpam: 70, // if the guard was released less than parrySpamTime ago
  parrySpamTime: 500,
  guardStartup: 160, // until a held guard counts
  flick: { px: 250, ms: 150 }, // mouse flick that switches the lock target
};

// Locomotion (replaces the sandbox numbers in config.move at startup, see main.js).
export const MOVE = {
  walkSpeed: 1.3, // Z toggles walking (the walk clip's own speed still wins, see variants.js)
  runSpeed: 3.2, // default pace (doc 1.4: 3.1; the picked run clip is authored for 3.56 and plays at x0.9)
  sprintSpeed: 4.3, // Sprint clip (3.36 m/s authored) at x1.28
  sprintLeanIn: 170, // ms of forward lean when the sprint engages
  leanMax: 6, // degrees of spine lean from acceleration (forward on a start, back on a stop)
  accel: 6.5, // m/s^2: run speed in about 0.5 s (was 11: walk <-> run snapped)
  decel: 8,
  stopMin: 0.14,
  stopMax: 0.24,
  maxStopDecel: 18, // a stop from the sprint takes 0.24 s
  stopCoast: 0.1, // a stop waits at most this long for the matching gait pose (the sandbox waited up to 0.95 s)
  maxAnimRate: 1.75,
  turnSpeed: 14,
  turnRateWalk: 10, // rad/s
  turnRateRun: 8,
  turnRateSprint: 4.2,
  reverseSpeed: 0.25,
  // locked-on strafing: top speed by direction (the strafe / back clips slide above x1.7 of their authored speed)
  // (doc 1.7: an 8-way set at 2.4 m/s. The strafe clips are authored for 0.8 m/s and slide above x1.6, so above a slow
  // strafe the legs twist into the travel direction and run / back-pedal along it: twist.from .. full m/s is the ramp,
  // max the largest hip twist, backAt / fwdAt the hysteresis (rad off the facing) between running and back-pedalling.)
  lock: { forward: 2.4, side: 2.4, back: 2.0, accel: 12, decel: 14, turnRate: 12, twist: { from: 0.7, full: 1.25, max: 1.75, backAt: 1.92, fwdAt: 1.22, rate: 9 } },
  blockSpeed: 0.85,
};

// Piecewise time warp: [on-screen ms, clip seconds] knots, interpolated with a monotone cubic (flat segments = holds).
// Impact times come from scripts/measure_attacks.mjs (peak blade-tip speed toward the front):
// (Attack1 / Attack2 / AttackHeavy / Roll are the clips keyed from the video references, assembly/anim_ref/*/NOTES.md)
// (diagonal re-key: Attack1 cuts from high over the right shoulder to the lower left, Attack2 from high left to the lower right, on a ~45 degree plane;
//  peak tip speed now at clip 0.40 - 0.43 s / 0.57 - 0.60 s, still inside the hit windows below, so the warps are unchanged)
//   Attack1     wind-up top 0.23 s, strike 0.27 - 0.50 s (blade straight ahead 0.40 s), drifting follow-through to 0.70 s, return 0.75 - 1.20 s
//   Attack2     opens on Attack1's follow-through; chamber 0.33 - 0.40 s, strike 0.43 - 0.70 s (ahead 0.58 s), drift to 0.90 s, return 0.95 - 1.50 s
//   AttackSpin  rising cut 0.10 - 0.30 s, coil 0.50 s, spin strike 0.58 - 0.74 s, planted 0.85 - 1.10 s
//   AttackHeavy raise 0.05 - 0.35 s, top 0.40 - 0.50 s, slam 0.53 - 0.73 s (blade level 0.67 s), planted 0.75 - 0.97 s, return 1.00 - 1.40 s
//   Roll        dive 0.03 - 0.27 s, feet leave 0.27 - 0.30 s, inverted 0.40 s, on the back 0.67 s, feet down 0.73 / 0.83 s,
//               crouch 0.87 - 1.00 s, standing 1.20 s
// Attack1 and AttackHeavy open and close on Idle frame 0, so their warps start at 0; Attack2 opens on Attack1's follow-through. AttackSpin still opens and closes
// on a copy of the old idle pose (the sword arm snaps 1 m in the first 0.1 s), so its warp enters at 0.05 s and leaves
// before the tail; the cross-fades cover the rest.
//
// Per action:
//   clip            logical clip state (config.clips), or null for a procedural action
//   stamina         cost on start            startup / active   ms: the hit window is [startup, startup + active]
//   rollAt / attackAt / moveAt               earliest ms a buffered roll / attack, or held movement or guard, takes over
//   end             ms at which the action leaves by itself (fade-out starts)
//   iframes         [from, to] ms of invulnerability
//   damage / stance / hitstop (ms) / shake ('light' | 'heavy' | ...)   payload of the hit
//   fadeIn / fadeOut  seconds of cross-fade into / out of the action's clip (visual only: no gameplay time reads them)
//   next            action a buffered light attack chains into once attackAt opens
//   then            action entered automatically at `end`
//   move            { dist, window: [ms, ms], curve }   scripted travel along the facing (or away from the attacker)
//   rootScale       factor on the clip's authored root motion
//   track           { until, angle, rate }  the lunge follows the lock target during startup, by at most `angle` degrees
//   trail           [from, to] ms the blade ribbon is on        sfx: [[ms, name]] named moments for audio
//   hold            { at, max, while }  the clock stalls at `at` while a condition holds ('charge' = heavy key down,
//                   'air' = airborne), at most `max` ms
//   mobile          locomotion keeps running under it (no full-body clip), capped at `speed`
export const ACTIONS = {
  light1: {
    arc: true, clip: 'Attack1', kind: 'attack', stamina: 12, startup: 270, active: 100, rollAt: 640, attackAt: 570, moveAt: 760, end: 1000, next: 'light2',
    damage: 10, stance: 6, hitstop: 50, shake: 'light', fadeIn: 0.11, fadeOut: 0.38,
    warp: [[0, 0.0], [60, 0.07], [200, 0.26], [270, 0.35], [320, 0.4], [370, 0.45], [450, 0.52], [570, 0.62], [700, 0.74], [1000, 1.12]],
    track: { until: 270, angle: 30, rate: 7 }, trail: [220, 420], sfx: [[230, 'whoosh']],
  },
  light2: {
    arc: true, clip: 'Attack2', kind: 'attack', stamina: 12, startup: 300, active: 100, rollAt: 670, attackAt: 620, moveAt: 800, end: 1180, next: 'light3',
    damage: 10, stance: 6, hitstop: 50, shake: 'light', fadeIn: 0.14, fadeOut: 0.38,
    // Attack2 opens on Attack1's follow-through stance (clip 0.62 s of Attack1 = light1's attackAt), so the chain does not slide the feet
    warp: [[0, 0.04], [60, 0.12], [200, 0.36], [250, 0.44], [300, 0.51], [350, 0.58], [400, 0.65], [450, 0.71], [620, 0.86], [800, 1.02], [1180, 1.45]],
    track: { until: 300, angle: 30, rate: 7 }, trail: [250, 450], sfx: [[260, 'whoosh']],
  },
  // the spin finisher: the clip's opening rising cut is the wind-up, the spin is the hit; the clip is left after the strike
  light3: {
    arc: true, clip: 'Attack3', kind: 'attack', stamina: 14, startup: 370, active: 130, rollAt: 800, attackAt: 870, moveAt: 950, end: 980, next: 'light1',
    damage: 13, stance: 10, hitstop: 90, shake: 'heavy', fadeIn: 0.14, fadeOut: 0.52,
    warp: [[0, 0.05], [60, 0.08], [220, 0.33], [310, 0.5], [370, 0.6], [430, 0.655], [500, 0.74], [600, 0.85], [760, 1.0], [980, 1.3]],
    track: { until: 330, angle: 30, rate: 7 }, trail: [300, 560], sfx: [[330, 'whooshBig']],
  },
  heavy: {
    arc: true, clip: 'AttackHeavy', kind: 'attack', stamina: 26, startup: 500, active: 150, rollAt: 1000, attackAt: 1000, moveAt: 1150, end: 1420,
    damage: 22, stance: 16, hitstop: 90, shake: 'heavy', fadeIn: 0.14, fadeOut: 0.4,
    warp: [[0, 0.0], [80, 0.08], [300, 0.33], [430, 0.46], [500, 0.53], [560, 0.62], [610, 0.69], [640, 0.73], [740, 0.79], [900, 0.92], [1150, 1.18], [1420, 1.42]],
    // charged: holding the key stalls the clock at the top of the wind-up for up to 900 ms
    hold: { at: 430, max: 900, while: 'charge' },
    charge: { after: 200, stamina: 8, damage: 32, stance: 28, hitstop: 140, rootScale: 1.4, shake: 'charged' }, // values at full charge (extra stamina once the hold passes `after`)
    track: { until: 500, angle: 35, rate: 6 }, trail: [450, 700], sfx: [[470, 'whooshBig'], [650, 'thud']],
  },
  runAttack: {
    clip: 'Attack2', kind: 'attack', stamina: 14, startup: 300, active: 100, rollAt: 600, attackAt: 650, moveAt: 780, end: 1150, next: 'light1',
    damage: 12, stance: 8, hitstop: 50, shake: 'light', fadeIn: 0.14, fadeOut: 0.38,
    warp: [[0, 0.3], [200, 0.44], [300, 0.51], [350, 0.58], [400, 0.65], [450, 0.71], [650, 0.9], [1150, 1.45]],
    move: { dist: 0.9, window: [0, 420], curve: 'out' }, // + the clip's own 0.45 m
    track: { until: 300, angle: 25, rate: 6 }, trail: [250, 450], sfx: [[260, 'whoosh']],
  },
  // K in the air: the slam waits at the top of the wind-up and comes down as the feet touch
  jumpAttack: {
    clip: 'AttackHeavy', kind: 'attack', stamina: 22, startup: 200, active: 130, rollAt: 830, attackAt: 830, moveAt: 980, end: 1250,
    damage: 20, stance: 18, hitstop: 90, shake: 'heavy', fadeIn: 0.16, fadeOut: 0.4,
    warp: [[0, 0.3], [150, 0.48], [200, 0.53], [310, 0.67], [350, 0.73], [830, 0.97], [1250, 1.4]],
    hold: { at: 150, max: 1200, while: 'air' }, rootScale: 0, trail: [150, 400], sfx: [[180, 'whooshBig'], [340, 'thud']],
  },
  guardCounter: {
    clip: 'AttackHeavy', kind: 'attack', stamina: 20, startup: 300, active: 130, rollAt: 700, attackAt: 750, moveAt: 900, end: 1200,
    damage: 20, stance: 24, hitstop: 90, shake: 'heavy', fadeIn: 0.14, fadeOut: 0.4,
    warp: [[0, 0.24], [230, 0.48], [300, 0.53], [410, 0.67], [450, 0.73], [750, 0.97], [1200, 1.4]],
    track: { until: 300, angle: 35, rate: 7 }, trail: [250, 500], sfx: [[270, 'whooshBig']],
  },
  // riposte on a stance-broken target (J in front of it, within crit.range / crit.angle): invulnerable throughout
  critical: {
    clip: 'Attack1', kind: 'attack', stamina: 0, startup: 500, active: 120, rollAt: 1400, attackAt: 1400, moveAt: 1400, end: 1500,
    damage: 30, stance: 0, hitstop: 140, shake: 'charged', fadeIn: 0.16, fadeOut: 0.4, iframes: [0, 1400], critical: true,
    warp: [[0, 0.05], [350, 0.26], [500, 0.35], [560, 0.4], [620, 0.45], [700, 0.5], [1150, 0.72], [1500, 1.12]],
    track: { until: 500, angle: 60, rate: 10 }, trail: [450, 680], sfx: [[460, 'whooshBig']],
  },
  // 1.47 s clip on screen for 0.72 s: dive and tumble at x1.6 - 2, a short held crouch, a quick rise (doc 1.4.4).
  // Roll is the forward tumble keyed from the video reference: a 190 ms tuck, feet leave at 190 ms, land at 500 / 540 ms.
  roll: {
    clip: 'Roll', kind: 'roll', stamina: 14, rollAt: 720, attackAt: 650, moveAt: 720, end: 820, iframes: [30, 430], fadeIn: 0.12, fadeOut: 0.45,
    // (the rise out of the crouch takes 600 -> 820 ms, eased; the cancel windows still open at 650 / 720)
    warp: [[0, 0.03], [190, 0.27], [500, 0.73], [540, 0.83], [565, 0.9], [600, 1.0], [680, 1.07], [760, 1.14], [820, 1.2]],
    move: { dist: 3.4, window: [0, 620], curve: 'roll' }, turn: { until: 200, rate: 26 }, sfx: [[20, 'rollStart'], [480, 'rollLand']],
  },
  // no direction held: a short hop back out of JumpStart into JumpLand
  backstep: {
    clip: 'JumpStart', kind: 'roll', stamina: 8, rollAt: 450, attackAt: 400, moveAt: 450, end: 150, then: 'backstepLand', iframes: [30, 230], fadeIn: 0.1, fadeOut: 0.22,
    warp: [[0, 0.0], [150, 0.34]],
    move: { dist: -1.0, window: [20, 150], curve: 'linear' }, hop: 1.1, sfx: [[20, 'rollStart']],
  },
  backstepLand: {
    clip: 'JumpLand', kind: 'roll', stamina: 0, rollAt: 300, attackAt: 250, moveAt: 300, end: 330, iframes: [0, 80], fadeIn: 0.16, fadeOut: 0.38, chained: true,
    warp: [[0, 0.0], [120, 0.12], [330, 0.6]],
    move: { dist: -0.6, window: [0, 200], curve: 'out' }, sfx: [[90, 'land']],
  },
  jump: {
    clip: 'Jump', kind: 'jump', stamina: 10, rollAt: 850, attackAt: 850, moveAt: 850, end: 1080, fadeIn: 0.11, fadeOut: 0.34,
    warp: [[0, 0], [1333, 1.333]], takeoff: 100, airAttack: 'jumpAttack', sfx: [[100, 'jump']],
  },
  // perfect guard: plays only on success; any attack may answer at once
  parry: {
    clip: 'Parry', kind: 'guard', stamina: 0, rollAt: 250, attackAt: 0, moveAt: 380, end: 620, iframes: [0, 250], fadeIn: 0.06, fadeOut: 0.34,
    warp: [[0, 0.04], [80, 0.16], [330, 0.5], [620, 0.95]], sfx: [[0, 'parry']],
  },
  guardBreak: {
    clip: 'BlockBreak', kind: 'stagger', stamina: 0, rollAt: 1200, attackAt: 1200, moveAt: 1200, end: 1200, fadeIn: 0.08, fadeOut: 0.34, vulnerable: true,
    warp: [[0, 0], [250, 0.25], [1200, 0.6]], move: { dist: -0.5, window: [0, 500], curve: 'out', away: true }, sfx: [[0, 'guardBreak']],
  },
  hitShort: {
    clip: 'Hit', altClip: 'Hit2', kind: 'stagger', stamina: 0, rollAt: 330, attackAt: 330, moveAt: 330, end: 420, fadeIn: 0.06, fadeOut: 0.28,
    warp: [[0, 0.03], [120, 0.2], [420, 0.52]], move: { dist: -0.3, window: [0, 220], curve: 'out', away: true },
  },
  // the same clip at about x0.55 with a 0.9 m back-slide
  hitModerate: {
    clip: 'Hit', kind: 'stagger', stamina: 0, rollAt: 830, attackAt: 830, moveAt: 830, end: 950, fadeIn: 0.06, fadeOut: 0.34,
    warp: [[0, 0.03], [150, 0.2], [600, 0.42], [950, 0.64]], move: { dist: -0.9, window: [0, 520], curve: 'out', away: true },
  },
  knockdown: {
    clip: 'Knockdown', kind: 'stagger', stamina: 0, rollAt: 99999, attackAt: 99999, moveAt: 99999, end: 900, then: 'getUp', fadeIn: 0.08, fadeOut: 0.4,
    warp: [[0, 0.02], [520, 0.8], [900, 0.83]], move: { dist: -1.4, window: [0, 520], curve: 'out', away: true }, sfx: [[430, 'bodyFall']],
  },
  // the Death clip's fall played backwards: 1.8 s to control in all, roll from 1.2 s
  getUp: {
    clip: 'Death', kind: 'stagger', stamina: 0, rollAt: 300, attackAt: 900, moveAt: 900, end: 900, iframes: [0, 300], fadeIn: 0.3, fadeOut: 0.4, chained: true,
    warp: [[0, 1.5], [900, 0.12]],
    move: { dist: 0.69, window: [0, 300], curve: 'linear' }, // the Death pose lies 0.69 m further back than Knockdown ends: the root steps under it during the cross-fade
  },
  death: { clip: 'Death', kind: 'death', stamina: 0, rollAt: 99999, attackAt: 99999, moveAt: 99999, end: 99999, holdEnd: true, fadeIn: 0.16, fadeOut: 0.6, warp: [[0, 0], [2400, 2.39]], sfx: [[900, 'bodyFall']] },
  // flask: a procedural arm raise over the locomotion layer (no clip); walking pace while drinking
  heal: {
    clip: null, kind: 'heal', stamina: 0, rollAt: 1500, attackAt: 1500, moveAt: 1500, end: 1500, mobile: true, speed: 1.3,
    heal: { from: 750, over: 400 }, pose: [120, 1320], sip: [600, 1250], chainAt: 1100, sfx: [[100, 'flaskOpen'], [750, 'flaskDrink']],
  },
};

// displacement curves for `move` (fraction of the distance by fraction of the window)
export const CURVES = {
  linear: [[0, 0], [1, 1]],
  out: [[0, 0], [0.3, 0.55], [0.6, 0.85], [1, 1]],
  // roll: 0.7 m while the feet still push (to 190 ms), an even 8.5 - 9 m/s through the tumble, 97 % of the distance
  // by 490 ms, just before the first foot lands (500 ms of the 620 ms window)
  roll: [[0, 0], [0.15, 0.04], [0.31, 0.2], [0.55, 0.6], [0.79, 0.97], [0.85, 1], [1, 1]],
};

export const HURT = {
  short: { action: 'hitShort', hitstop: 70, shake: 'light' },
  moderate: { action: 'hitModerate', hitstop: 70, shake: 'heavy' },
  knockdown: { action: 'knockdown', hitstop: 90, shake: 'slam' },
  blockRecoil: 150, // ms of guard recoil on a blocked hit
  parryHitstop: 120,
  parryStance: 20, // stance damage a perfect guard deals to the attacker
  capsule: { radius: 0.38, height: 1.75 }, // the knight's hurt capsule (upright; follows the pelvis in a roll)
};

export const WEAPON = {
  radius: 0.22, // swept blade capsule (the blade is 0.08 m wide)
  substep: 0.15, // m of tip travel per sub-sample of the sweep (doc: sub-step above 0.5 m per step)
  base: -0.145, // along the Sword mesh's -Z blade axis: the guard ...
  tipInset: 0.0, // ... to the tip of the mesh
};

export const CRIT = { range: 2.2, angle: 60, snap: 1.6, stanceBrokenTime: 3500 };

export const LOCK = {
  acquire: 24, // m
  cone: 60, // degrees off camera forward
  breakDistance: 32,
  lostSight: 2000, // ms without line of sight before the lock drops
};

// Camera (doc 1.8 / 2.8). Exploration keeps the look main.js sets up; the others are offsets / absolute values.
export const CAMERA = {
  sprint: { fov: +3, distance: +0.3, ease: 0.4 },
  lock: {
    fov: 46,
    distFar: 7.0, // boom at s >= sFar ...
    distNear: 8.5, // ... rising to this at s <= sNear (big targets; multiplied by the target's `camera.scale`)
    sFar: 8,
    sNear: 3,
    pivot: 1.5,
    lookLerp: 0.4, // look-at = lerp(pivot, lock point, this) ...
    lookAhead: 0.5, // ... but no further ahead of the pivot than this x the boom in use (+ 2.2 m)
    pitchBase: 8,
    pitchGain: 0.6,
    pitchMin: -10,
    pitchMax: 40,
    lambda: 10, // 1/s yaw + pitch damping
    lambdaDist: 6,
    minS: 1.5, // minimum player-target distance used for the yaw solve
    shoulder: 0.35, // m to the right
    wide: 1.5, // extra boom while the target is airborne / winding up its hall-wide move ...
    distCap: 10, // ... capped here
    fovUnder: 4, // extra degrees of lens while the knight stands under the target (s <= underBand)
    underBand: 2.6, // m from the target's centre
    closeBand: 4.2, // inside this the camera frames the target's `low` lock point instead of the selected one
    airborneLift: 1.3, // the `low` point this far above its resting height counts as airborne
  },
  // boss up, not locked on (doc 1.8): lens, boom and pivot of the unlocked fight camera; wall handling of both fight modes
  fight: { fov: 44, distance: 6.5, wallMin: 3.5, wallPitchMax: 22, clipIn: 14, clipOut: 2.5 },
  // trauma shake, rotation only: amplitude = maxAngle * trauma^2, 25 Hz noise
  shake: {
    maxAngle: 1.5, // degrees at trauma 1
    hz: 25,
    scale: 1, // option slider 0..1
    light: { angle: 0.6, time: 0.15 },
    heavy: { angle: 1.0, time: 0.2 },
    charged: { angle: 1.2, time: 0.28 },
    slam: { angle: 1.5, time: 0.5 },
    block: { angle: 0.5, time: 0.12 },
    parry: { angle: 0.8, time: 0.18 },
  },
  hitstopScale: 0.05, // the struck / striking mixers run at this rate during hitstop
};

export const DEATH = {
  slowmo: { scale: 0.5, time: 0.8 },
  bannerAt: 1.2,
  bannerIn: 1.0,
  bannerHold: 2.0,
  fadeAt: 4.2,
  fadeTime: 0.8,
  resetAt: 5.0,
  fadeInAt: 5.6,
  fadeInTime: 0.6,
  controlAt: 6.2,
  text: 'ASH TAKES YOU',
};

// Training dummies on the causeway just outside the gate (moved to the nearest free spot if the layout changes).
export const DUMMIES = [
  { id: 'dummy_a', name: 'Training stand', pos: [2.2, 34.0], yaw: Math.PI, hp: 120, stance: 40 },
  { id: 'dummy_b', name: 'Training stand', pos: [-2.1, 37.2], yaw: Math.PI * 0.9, hp: 120, stance: 40 },
];
export const DUMMY = { resetAfter: 6, respawnAfter: 3, radius: 0.4, height: 1.9 };

export default { STEP_HZ, MAX_STEPS, VITALS, INPUT, MOVE, ACTIONS, CURVES, HURT, WEAPON, CRIT, LOCK, CAMERA, DEATH, DUMMIES, DUMMY };
