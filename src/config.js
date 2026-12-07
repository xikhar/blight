// ---------------------------------------------------------------------------
// Knight viewer configuration.
//   asset     : public/knight.glb (hero knight, UAL skeleton, 26 in-place clips) + knight.anim.json
//               (per-frame root motion + authored clip speeds exported by the rig stage).
//   bones     : logical alias -> candidate node names (UAL / mixamo / generic).
//   clips     : logical state -> candidate clip names.
//   cloth     : solver + collider set fitted to the armour.
// Everything else (cloth, colliders, state machine) keys off these tables.
// ---------------------------------------------------------------------------

// Collider set fitted to the knight's armour. Points are authored in the model's bind pose
// (metres; +X = character left, +Y up, +Z forward; T-pose arms along X) and frozen into the
// named bone's frame at load. Radii are the armour surface measured from the mesh
// (scripts/probe.mjs cross-sections); the cloth adds its own `thickness` margin on top.
const side = (list) =>
  list.flatMap((c) => {
    const flip = (v) => (v ? [-v[0], v[1], v[2]] : v);
    const r = { ...c, name: c.name.replace(/L$/, 'R'), bone: c.bone.replace(/_l$/, '_r'), atA: flip(c.atA), atB: flip(c.atB), at: flip(c.at) };
    for (const k of ['atA', 'atB', 'at']) if (!r[k]) delete r[k];
    return [c, r];
  });
const LEGS = ['thighL', 'thighR', 'poleynL', 'poleynR', 'greaveL', 'greaveR', 'calfL', 'calfR', 'sabatonL', 'sabatonR', 'heelL', 'heelR'];
const knightColliders = [
  // --- torso: stacked left-right capsules (the cuirass is wider than deep)
  { name: 'pelvis', type: 'capsule', bone: 'pelvis', atA: [-0.05, 0.93, -0.015], atB: [0.05, 0.93, -0.015], radius: 0.19 },
  { name: 'waist', type: 'capsule', bone: 'spine_01', atA: [-0.03, 1.05, 0.002], atB: [0.03, 1.05, 0.002], radius: 0.185 },
  { name: 'belly', type: 'capsule', bone: 'spine_02', atA: [-0.022, 1.17, 0.006], atB: [0.022, 1.17, 0.006], radius: 0.17 },
  { name: 'ribs', type: 'capsule', bone: 'spine_03', atA: [-0.048, 1.29, 0.0], atB: [0.048, 1.29, 0.0], radius: 0.174 },
  { name: 'chest', type: 'capsule', bone: 'spine_03', atA: [-0.07, 1.41, -0.012], atB: [0.07, 1.41, -0.012], radius: 0.168 },
  { name: 'collar', type: 'capsule', bone: 'spine_03', atA: [-0.07, 1.52, -0.015], atB: [0.07, 1.52, -0.015], radius: 0.148 },
  { name: 'neck', type: 'sphere', bone: 'neck_01', at: [0, 1.615, 0.0], radius: 0.135 },
  { name: 'helmet', type: 'capsule', bone: 'Head', atA: [0, 1.7, 0.025], atB: [0, 1.765, 0.03], radius: 0.118 },
  // --- fauld / tassets (follow the skirt helper bones)
  { name: 'skirtF', type: 'capsule', bone: 'skirtf', atA: [-0.09, 0.82, 0.03], atB: [0.09, 0.82, 0.03], radius: 0.146 },
  { name: 'skirtFHem', type: 'capsule', bone: 'skirtf', atA: [-0.07, 0.775, 0.1], atB: [0.07, 0.775, 0.1], radius: 0.08 }, // lower front rim of the mail skirt (stands 11 mm proud of skirtF)
  { name: 'skirtBL', type: 'capsule', a: 'skirtb_l', b: 'skirtb_l', offsetA: [-0.07, 0.1302, 0.0341], offsetB: [0.03, 0.1302, 0.0241], radius: 0.145 },
  { name: 'skirtBR', type: 'capsule', a: 'skirtb_r', b: 'skirtb_r', offsetA: [0.07, 0.1302, 0.0341], offsetB: [-0.03, 0.1302, 0.0241], radius: 0.145 },
  { name: 'tassetL', type: 'capsule', a: 'tasset_l', b: 'tasset_l', offsetA: [0.03, -0.0004, -0.06], offsetB: [0.05, 0.1495, -0.066], radius: 0.085 },
  { name: 'tassetR', type: 'capsule', a: 'tasset_r', b: 'tasset_r', offsetA: [-0.03, -0.0004, -0.06], offsetB: [-0.05, 0.1495, -0.066], radius: 0.085 },
  { name: 'fauldKnot', type: 'sphere', bone: 'pelvis', at: [-0.01, 1.035, -0.142], radius: 0.05 }, // strap end standing proud of the rear fauld
  ...side([
    // --- shoulders / arms
    { name: 'pauldronL', type: 'sphere', bone: 'pauldron_l', at: [0.215, 1.5, -0.02], radius: 0.14 },
    { name: 'rerebraceL', type: 'sphere', bone: 'upperarm_l', at: [0.235, 1.4, -0.02], radius: 0.105 },
    { name: 'upperArmL', type: 'capsule', bone: 'upperarm_l', atA: [0.26, 1.475, -0.02], atB: [0.44, 1.48, -0.025], radius: 0.078 },
    { name: 'couterL', type: 'sphere', bone: 'couter_l', at: [0.5, 1.485, -0.033], radius: 0.085 },
    { name: 'lowerArmL', type: 'capsule', bone: 'lowerarm_l', atA: [0.56, 1.487, -0.03], atB: [0.74, 1.49, -0.012], radius: 0.078 },
    // --- legs
    { name: 'thighL', type: 'capsule', bone: 'thigh_l', atA: [0.107, 0.86, -0.035], atB: [0.14, 0.62, -0.038], radius: 0.116 },
    { name: 'poleynL', type: 'sphere', bone: 'poleyn_l', at: [0.152, 0.548, -0.028], radius: 0.126 },
    { name: 'poleynWingL', type: 'capsule', bone: 'poleyn_l', atA: [0.218, 0.545, -0.09], atB: [0.218, 0.61, -0.09], radius: 0.04 }, // fan plate on the outside of the knee
    { name: 'tassetSideL', type: 'sphere', bone: 'tasset_l', at: [0.2, 0.845, -0.03], radius: 0.05 }, // outer edge of the hip tasset
    { name: 'greaveL', type: 'capsule', bone: 'calf_l', atA: [0.146, 0.44, -0.07], atB: [0.155, 0.16, -0.088], radius: 0.09, radiusB: 0.066 },
    { name: 'sabatonL', type: 'capsule', bone: 'foot_l', atA: [0.18, 0.07, -0.1], atB: [0.19, 0.05, 0.09], radius: 0.065 },
  ]),
  // --- props (fitted to the rigid meshes on their sockets)
  // shield plate: explicit boxes in the Shield mesh frame (= the old meshBoxes strips:4 fit, re-seated with the shield). Not meshBoxes any
  // more: the forearm belt and hand grip are now modelled as loops around the arm and would inflate the fitted plate by 13 cm.
  { name: 'shield0', type: 'box', bone: 'Shield', center: [0.0237, 0.051, -0.2462], half: [0.0551, 0.3566, 0.0877] },
  { name: 'shield1', type: 'box', bone: 'Shield', center: [0.0291, 0.009, -0.105], half: [0.0685, 0.399, 0.0992] },
  { name: 'shield2', type: 'box', bone: 'Shield', center: [0.0283, 0.0095, 0.0475], half: [0.0676, 0.3994, 0.099] },
  { name: 'shield3', type: 'box', bone: 'Shield', center: [0.0398, 0.0562, 0.1889], half: [0.0561, 0.3543, 0.0876] },
  { name: 'sword', type: 'meshCapsule', mesh: 'Sword', radius: 0.03, trim: [0, 0.82] },
  // cross-guard and pommel (Sword mesh frame: blade along -Z, guard along X at z = -0.14, pommel at z = +0.1)
  { name: 'swordGuard', type: 'capsule', a: 'Sword', b: 'Sword', offsetA: [-0.14, 0.015, -0.145], offsetB: [0.05, 0.015, -0.145], radius: 0.045 },
  { name: 'swordPommel', type: 'sphere', bone: 'Sword', offset: [-0.045, 0.015, 0.1], radius: 0.05 },
  // gauntlets incl. the closed fist (hand-bone frame, metres: the hand runs 0.19 m along +Y; the old wrist sphere left the knuckles outside)
  { name: 'gauntletL', type: 'capsule', a: 'hand_l', b: 'hand_l', offsetA: [0.014, 0.045, -0.005], offsetB: [0.014, 0.125, -0.005], radius: 0.075 },
  { name: 'gauntletR', type: 'capsule', a: 'hand_r', b: 'hand_r', offsetA: [-0.014, 0.045, -0.005], offsetB: [-0.014, 0.125, -0.005], radius: 0.075 },
];

export const config = {
  // Primary asset. If the URL 404s (or is not a GLB) the placeholder is used.
  asset: {
    url: 'knight.glb',
    animDataUrl: 'knight.anim.json', // optional sidecar: root motion per frame, clip speeds
    yawOffset: 0, // radians; the knight faces glTF +Z
    scale: 1,
    stripRootMotion: false, // clips are authored in place (pelvis travel in Death / Roll is body motion, keep it)
    cloth: { colliders: knightColliders, colliderScale: 1.0 },
  },
  placeholder: {
    url: 'placeholder.glb', // three.js example Soldier.glb (mixamo rig)
    yawOffset: Math.PI, // Soldier faces -Z
    scale: 1,
    stripRootMotion: true,
    cloth: { colliderScale: 1.15 }, // Soldier is bulkier than the default collider set
  },

  // Logical state -> candidate clip names (first match wins; matching is
  // case-insensitive and ignores non-alphanumerics, so "Attack_1" == "attack1").
  clips: {
    Idle: ['Idle', 'Idle_Loop', 'Stand'],
    Walk: ['Walk', 'WalkForward', 'Walk_Fwd', 'Walk_Loop'],
    Run: ['Run', 'RunForward', 'Run_Fwd', 'Run_Loop', 'Jog'],
    WalkBack: ['WalkBack', 'WalkBackward', 'Walk_Bwd'],
    RunBack: ['RunBack', 'RunBackward', 'Run_Bwd'], // not in the library: the built-in Run reversed (clipFallback)
    StrafeL: ['StrafeL', 'StrafeLeft', 'Strafe_L', 'WalkLeft'],
    StrafeR: ['StrafeR', 'StrafeRight', 'Strafe_R', 'WalkRight'],
    Attack1: ['Attack1', 'Attack_Light1', 'Slash1', 'Attack'],
    Attack2: ['Attack2', 'Attack_Light2', 'Slash2'],
    Attack3: ['AttackSpin', 'Attack3', 'Attack_Light3'],
    AttackHeavy: ['AttackHeavy', 'Attack_Heavy', 'HeavyAttack'],
    Block: ['Block', 'Block_Loop', 'ShieldBlock', 'Guard'],
    Roll: ['Roll', 'Dodge', 'DodgeRoll'],
    Hit: ['Hit', 'HitReact', 'Hit_React', 'Hurt', 'Stagger'],
    Hit2: ['HitHead', 'Hit_Head'],
    Death: ['Death', 'Die', 'Dying'],
    Jump: ['Jump', 'Jump_Full'],
    // combat set (docs/soulslike_design.md 1.3 / 1.4)
    Sprint: ['Sprint'],
    Parry: ['Parry'],
    BlockEnter: ['BlockEnter'],
    BlockBreak: ['BlockBreak'],
    Knockdown: ['Knockdown'],
    JumpStart: ['JumpStart'],
    JumpLoop: ['JumpLoop'],
    JumpLand: ['JumpLand'],
  },

  // When a state has no clip, borrow another state's clip (optionally reversed
  // / retimed). One-shots with no clip and no fallback still run their state
  // for `oneShot[state].fallbackDuration` seconds so gameplay logic is testable.
  clipFallback: {
    Run: { from: 'Walk', timeScale: 1.6 },
    WalkBack: { from: 'Walk', timeScale: -1 },
    RunBack: { from: 'Run', timeScale: -1 },
    StrafeL: { from: 'Walk', timeScale: 1 },
    StrafeR: { from: 'Walk', timeScale: 1 },
    Attack3: { from: 'AttackHeavy', timeScale: 1 },
    Hit2: { from: 'Hit', timeScale: 1 },
  },

  // Ground speed (m/s) each in-place locomotion clip was authored for at timeScale 1
  // (measured: stance-foot travel, scripts/measure.mjs; the knight.anim.json sidecar
  // overrides these when present). Playback rate = controller speed / blended clip
  // speed, which is what keeps the feet from sliding.
  clipSpeed: {
    Walk: 1.22, // mocap set (Walk_hunyuan_1)
    Run: 2.75, // Run_hunyuan_1
    WalkBack: 0.72, // WalkBack_cmu_1
    StrafeL: 0.77, // StrafeL_hunyuan_1
    StrafeR: 0.89, // StrafeR_hunyuan_1
  },

  move: {
    walkSpeed: 1.3, // slightly brisker than the authored 1.22 m/s walk (anim rate x1.065)
    runSpeed: 2.85, // the Run clip is a heavy 2.75 m/s jog in plate (anim rate x1.035)
    runBlendSpeed: 2.75, // speed at which the blend reaches the pure Run clip
    blockSpeed: 0.85, // between the authored strafe speeds (L 0.77, R 0.89 m/s); the guard walk (1.22) and back-step (0.72) are rate-matched to it
    accel: 5.5, // m/s^2 along the facing: walk speed in 0.24 s, run speed in 0.57 s
    decel: 7, // m/s^2 when easing to a lower speed with the stick still held (run -> walk, reversal braking)
    blockAccel: 9,
    blockDecel: 11,
    stopMin: 0.25, // s: shortest stop (from a walk); the idle blend is as long as the speed ramp
    stopMax: 0.5,
    maxStopDecel: 9, // m/s^2: a stop from a run takes at least speed / this (0.32 s)
    startPhase: 0.04, // gait phase a start begins on (re-swept on the mocap set with scripts/sweep_phase.mjs: least planted-foot travel out of the idle stance, 7 / 11 cm L / R)
    stopPhase: 0.0, // gait phase a stop ends on: right foot planted just behind, left landing in front = the idle stance
    stopEarly: 0.65, // a stop may begin up to 35 % late (it is then that much shorter) ...
    stopCoast: 0.95, // ... otherwise the knight walks on for at most this long until the cycle gets there (0.95 s covers a whole walk cycle: at 0.8 a release just past the window ended in an unsynced stop that dragged a foot 17 - 21 cm)
    maxAnimRate: 1.6, // cap on the gait playback rate while the walk weight is still fading in
    turnSpeed: 10, // 1/s exponential approach to the move direction, capped by the rates below
    turnRateWalk: 6.5, // rad/s at a walk or standing
    turnRateRun: 4.5, // rad/s at a run
    reverseSpeed: 0.3, // share of the top speed kept while the body is still turned > 125 deg away from the stick (180 deg reversals brake first)
    gravity: 9.81, // with jumpSpeed this gives the 0.6 s air time the Jump clip was authored for
    jumpSpeed: 2.943,
    jumpTakeoff: 0.1, // s into the Jump clip at which the feet leave the ground
    arenaRadius: 12.5, // soft wall: the courtyard's colonnade stands just beyond it (see environment.js)
    arenaBand: 1.2, // m before the wall over which outward motion fades to zero
  },

  // Floor-contact heights (m above the root) of the ball and ankle joints with the sole flat on the ground. The
  // controller lifts the model by the deficit whenever a blended pose pushes a foot joint below them.
  ground: { ball: 0.016, ankle: 0.09, release: 0.6 },
  // Foot lock (controller._footLock): a foot within `ankle` / `ball` m of its contact height counts as planted and is
  // pinned in the world; `max` m is the furthest the pin may sit from the animated spot, `creep` / `creepIdle` s the
  // time constants with which it drifts back (moving / standing), `release` s the blend-out once the foot lifts.
  footLock: { ankle: 0.012, ball: 0.035, max: 0.3, creep: 2.5, creepIdle: 0.45, release: 0.09 },
  // Flask pose (controller._additive): wrist goal [forward, left, up] m from the head joint, elbow pole [forward, left, up]
  healPose: { wrist: [0.13, 0.17, -0.03], elbow: [-0.2, 0.5, -1], sipLift: 0.04, wristRoll: 0, wristTip: 0 },
  // Posture limiter (controller._limitCrouch): below `height` (pelvis above the root, m) only `keep` of the dip survives,
  // feet may be drawn in by `maxPull` m to allow it, and hip flexion past `flex.from` degrees keeps only `flex.keep` of the excess.
  // `skip`: one-shot states the limiter leaves alone (the attacks keyed from the video references: their lunges are authored
  // for this knight, and limiting them drags the front foot back and lets it slide home in the recovery).
  posture: { height: 0.7, keep: 0.3, maxPull: 0.4, flex: { from: 50, keep: 0.25 }, skip: ['Attack1', 'Attack2', 'AttackHeavy'] },

  // procedural layers (controller._additive): idle arm adduction (degrees), hit recoil (degrees of lean-back / twist at the
  // peak, split over spine..head; attack / decay in seconds)
  idlePose: { armsIn: 7 },
  hitRecoil: { pitch: 24, twist: 10, attack: 0.07, decay: 0.2 },

  // locomotion: the gait weights ramp over 0.6 x this (0.15 s); locomotionStop: the same while slowing into Idle (see controller); block: guard stance in / out; guardWalk: standing <-> walking guard share;
  // overlayIn / overlayOut / overlayCut: the BlockEnter clip over the guard (in, out after it finished, out when cut short)
  fade: { locomotion: 0.5, locomotionStop: 0.22, oneShotIn: 0.2, oneShotOut: 0.5, block: 0.22, guardWalk: 0.24, overlayIn: 0.07, overlayOut: 0.16, overlayCut: 0.09 },

  // One-shot tuning. SUPERSEDED for gameplay by src/combat/tuning.js ACTIONS (frame data + per-phase time warps);
  // only `lowerArc` (Roll) is still read from here. The rest documents the sandbox viewer's values.
  //   timeScale : playback rate of the clip
  //   move      : distance (m) along facing when no root-motion curve exists; moveWindow = normalised [start,end]
  //   window    : normalised time range in which the next light-attack press chains the combo
  //   chainAt   : normalised time at which the chained attack starts (end of the hit, before recovery)
  //   cancelAt  : normalised time after which movement / roll / other actions may interrupt the recovery
  //   fadeIn/fadeOut : seconds (default fade.oneShotIn / oneShotOut)
  oneShot: {
    Attack1: { fallbackDuration: 0.7, move: 0.9, window: [0, 0.8], chainAt: 0.45, next: 'Attack2', cancelAt: 0.5, timeScale: 1.1 },
    Attack2: { fallbackDuration: 0.8, move: 0.4, window: [0, 0.8], chainAt: 0.5, next: 'Attack3', cancelAt: 0.62, timeScale: 1.1, fadeIn: 0.12 },
    // endAt: the spin's tail is a 0.3 m sidestep out of an arms-wide crouch; the clip is left after the strike and blended to idle instead
    Attack3: { fallbackDuration: 1.0, move: 0.7, cancelAt: 0.5, endAt: 0.6, timeScale: 1.05, fadeIn: 0.2, fadeOut: 0.42 },
    AttackHeavy: { fallbackDuration: 1.2, move: 1.0, cancelAt: 0.72 },
    // lowerArc: the clip's head-high dive is flown lower (the figure skims the floor: only `keep` of its clearance above `floor` m survives)
    Roll: { fallbackDuration: 0.9, move: 2.6, moveWindow: [0.04, 0.7], cancelAt: 0.78, timeScale: 1.15, fadeIn: 0.08, fadeOut: 0.22, lowerArc: { floor: 0.1, keep: 0.15 } },
    Hit: { fallbackDuration: 0.5, move: -0.3, moveWindow: [0, 0.6], timeScale: 0.7, fadeIn: 0.05, fadeOut: 0.22 },
    Hit2: { fallbackDuration: 0.5, move: -0.35, moveWindow: [0, 0.6], timeScale: 0.75, fadeIn: 0.05, fadeOut: 0.22 },
    Jump: { fallbackDuration: 1.3, move: 0, cancelAt: 0.64, fadeIn: 0.08 },
    // reviveRate: X on the dead knight plays the clip backwards at this rate (he gets up); reviveEnd = clip fraction at which locomotion takes over
    Death: { fallbackDuration: 2.4, move: 0, hold: true, fadeIn: 0.15, fadeOut: 0.6, reviveRate: 1.3, reviveEnd: 0.1, reviveFade: 0.3 },
  },

  // Block overlay mask: per-bone influence of the Block pose while moving (feathered up the spine;
  // unlisted bones = 0 = pure locomotion). Later entries override earlier ones for their subtree.
  blockMask: [
    { bone: 'spine', weight: 0.4 },
    { bone: 'spine2', weight: 0.75 },
    { bone: 'chest', weight: 1 },
  ],

  camera: { fov: 36, distance: 4.4, minDistance: 1.4, maxDistance: 12, height: 1.12, deadHeight: 0.45, yaw: Math.PI * 0.8, pitch: 0.12 },

  // Logical bone alias -> candidate node names. Matching ignores case,
  // punctuation and a leading "mixamorig"/"def"/"bip01" prefix.
  bones: {
    root: ['pelvis', 'Hips', 'Root', 'hip'], // the bone that carries the translation track
    hips: ['pelvis', 'Hips', 'hip'],
    spine: ['spine_01', 'Spine', 'Spine01'],
    spine2: ['spine_02', 'Spine1', 'Spine02'],
    chest: ['spine_03', 'Spine2', 'Chest', 'UpperChest', 'Spine03', 'Spine1'],
    neck: ['neck_01', 'Neck'],
    head: ['Head'],
    shoulderL: ['clavicle_l', 'LeftShoulder', 'Shoulder.L'],
    shoulderR: ['clavicle_r', 'RightShoulder', 'Shoulder.R'],
    upperArmL: ['upperarm_l', 'LeftArm', 'UpperArm.L', 'LeftUpperArm'],
    upperArmR: ['upperarm_r', 'RightArm', 'UpperArm.R', 'RightUpperArm'],
    lowerArmL: ['lowerarm_l', 'LeftForeArm', 'LowerArm.L', 'Forearm.L', 'LeftLowerArm'],
    lowerArmR: ['lowerarm_r', 'RightForeArm', 'LowerArm.R', 'Forearm.R', 'RightLowerArm'],
    handL: ['hand_l', 'LeftHand', 'Hand.L'],
    handR: ['hand_r', 'RightHand', 'Hand.R'],
    upperLegL: ['thigh_l', 'LeftUpLeg', 'UpperLeg.L', 'Thigh.L', 'LeftUpperLeg'],
    upperLegR: ['thigh_r', 'RightUpLeg', 'UpperLeg.R', 'Thigh.R', 'RightUpperLeg'],
    lowerLegL: ['calf_l', 'LeftLeg', 'LowerLeg.L', 'Shin.L', 'LeftLowerLeg'],
    lowerLegR: ['calf_r', 'RightLeg', 'LowerLeg.R', 'Shin.R', 'RightLowerLeg'],
    footL: ['foot_l', 'LeftFoot', 'Foot.L'],
    footR: ['foot_r', 'RightFoot', 'Foot.R'],
    toeL: ['ball_l', 'LeftToeBase', 'Toe.L'],
    toeR: ['ball_r', 'RightToeBase', 'Toe.R'],
  },

  cloth: {
    enabled: true,
    // Meshes in the GLB whose name starts with one of these become cloth.
    meshPrefixes: ['Cape', 'Tabard'],
    // Pin weight source on GLB cloth meshes: `_PIN` custom attribute (float,
    // 1 = pinned) or COLOR_0 red channel. Vertices >= threshold are pinned.
    pinThreshold: 0.5,
    // If a GLB cloth mesh is not skinned, pin it to this bone alias instead
    // (per name prefix).
    rigidPinBone: { Cape: 'chest', Tabard: 'hips' },

    substeps: 10, // small steps, one constraint sweep each
    iterations: 1,
    gravity: -9.81,
    damping: 0.9, // 1/s
    stretchCompliance: 0,
    bendCompliance: 2e-5, // XPBD compliance; per-substep correction share = 2 / (2 + compliance / h^2)
    maxStrain: 0.03, // hard per-edge cap (strain limiter); reported max stays under 8 %
    tetherSlack: 0.02,
    thickness: 0.015, // collision margin added to every collider radius
    sideCore: 0.6, // one-sided colliders act as such only within sqrt(0.6) R of the limb's centre line; the flanks are plain (radial)
    pinCollisionRamp: 0.12, // m below the pinned rows over which collision response fades in (the pins end outside the armour)
    friction: 0.15, // low: folds an action leaves on the armour must be able to slide open again
    worldInertia: 0.85, // 1 = full world-space inertia, 0 = cloth glued to character frame
    maxSpeed: 9, // m/s clamp per particle, relative to the moving drape (integrator + whole-frame clamp)
    maxWorldSpeed: 15, // m/s absolute cap per free particle
    floorFriction: 0.6, // flagstones grip: cloth lying on the ground stays where it fell
    gravityScale: 1.35, // heavy wool: more gravity per unit inertia - swings less, lags, settles
    actionDamping: { Roll: 4, Death: 2.5 }, // velocity damping multiplier while these one-shots play
    actionBend: { Death: 80 }, // bend-compliance multiplier: the cloth goes limp on the dead body, so a panel half on a raised knee droops off it instead of standing as a board
    // shading: sheen lobe + a low self-lit floor in the cloth's own colour, so the shadow side reads as deep wine red
    look: { sheen: 1, sheenRoughness: 0.5, sheenColor: 0x9a2d32, shade: 0x5a0d14, shadeIntensity: 0.34, envMapIntensity: 1.7 },
    groundY: 0.012,
    // heavy tattered wool: weak linear + quadratic drag so it hangs dead in still air and only flares at speed / in gusts
    wind: { direction: [-0.75, 0.0, -0.66], strength: 0.9, gustStrength: 1.9, gustFrequency: 0.21, drag: 0.42, linearDrag: 0.22 },

    // Per-panel overrides, keyed by mesh-name prefix.
    //   leash       : max distance from the skinned drape, base + gain * (distance from pin)^pow  (metres).
    //                 A loose safety volume (keeps cloth from wrapping over the head in a roll); the skinned
    //                 drape is not strain-free, so the leash must stay wider than its skinning error.
    //   layerOffset : extra collision margin (the cape rides outside the tabards on shared colliders)
    //   leash.calm  : leash scale while the character is calm (idle / walk / block), so the panels stay near their drape
    //   lateral     : { bone, axis } across-the-panel axis (model space, bind pose) for the restoring drift + spread monitor
    //   sided       : one-sided collider groups { bone, dir, reach, colliders } - the cloth is always pushed to the `dir`
    //                 side of these colliders (bind-pose model-space dir riding on `bone`; 'self' = each collider's own
    //                 bone, i.e. the anatomical front / back of that limb segment), so a leg that swings through a
    //                 panel ends up under it again instead of cutting it; `reach` = how far behind the surface it acts
    perCloth: {
      // pinTo: the cape's pinned edge is skinned across both pauldrons and the chest and would tear when the
      // arms move, so it is pinned rigidly to the chest instead (the tabards' pins are skinned and stay intact)
      Cape: {
        pinTo: 'chest',
        layerOffset: 0.022,
        bendCompliance: 8e-5,
        leash: { base: 0.12, gain: 0.85, pow: 1.2, calm: 0.6, lat: { base: 0.03, gain: 0.08, action: 4 } },
        lateral: { bone: 'chest', axis: [1, 0, 0] },
        gravityScale: 1.2,
        cone: { bone: 'chest', maxAngle: 100, cap: 100 }, // never above the shoulder line by more than a hand
        gather: { compress: 0.12, pleats: 5, depth: 0.006, out: [0, 0, -1] }, // pinned edge drawn together 12 % in five pleats
        sided: [
          { bone: 'chest', dir: [0, 0, -1], colliders: ['waist', 'belly', 'ribs', 'chest', 'collar', 'neck'] },
          { bone: 'hips', dir: [0, 0, -1], colliders: ['pelvis', 'skirtBL', 'skirtBR', 'fauldKnot'] },
          { bone: 'self', dir: [0, 0, -1], reach: 0.5, colliders: LEGS },
        ],
      },
      Tabard_Front: {
        layerOffset: 0,
        bendCompliance: 6e-5,
        leash: { base: 0.1, gain: 0.8, pow: 1.2, lat: { base: 0.008, gain: 0.014, action: 8 } }, // gain: the skinned drape follows the thighs, so in a lunge (legs split fore-aft) a tighter leash drags the hem into the forward thigh
        lateral: { bone: 'hips', axis: [1, 0, 0] },
        gravityScale: 1.5,
        cone: { bone: 'hips', out: [0, 0, 1], maxAngle: 58, legs: true, margin: 12, cap: 120 }, // hangs within 58 deg of the pelvis' down axis; a raised thigh opens it (cap 120: in the roll's tuck the thighs pass 100 deg and a tighter cap pressed the panel into them)
        sided: [
          { bone: 'hips', dir: [0, 0, 1], colliders: ['pelvis', 'waist', 'belly', 'ribs', 'skirtF', 'skirtFHem'] },
          { bone: 'self', dir: [0, 0, 1], reach: 0.5, colliders: [...LEGS, 'tassetL', 'tassetR'] },
        ],
      },
      Tabard_Back: {
        layerOffset: 0.01,
        bendCompliance: 6e-5,
        leash: { base: 0.1, gain: 0.8, pow: 1.2, lat: { base: 0.008, gain: 0.014, action: 8 } }, // gain: the skinned drape follows the thighs, so in a lunge (legs split fore-aft) a tighter leash drags the hem into the forward thigh
        lateral: { bone: 'hips', axis: [1, 0, 0] },
        gravityScale: 1.5,
        cone: { bone: 'hips', out: [0, 0, -1], maxAngle: 55, legs: true, margin: 12, cap: 95 },
        sided: [
          { bone: 'hips', dir: [0, 0, -1], colliders: ['pelvis', 'waist', 'belly', 'ribs', 'skirtBL', 'skirtBR', 'fauldKnot'] },
          { bone: 'self', dir: [0, 0, -1], reach: 0.5, colliders: LEGS },
        ],
      },
    },
    // restoring behaviour toward the skinned drape (see Cloth._restore): lateral relaxation time constants, how fast
    // `calm` recovers after an action, and the untangle fallback (panel collapsed / off-centre for `after` s while calm)
    restore: { tauCalm: 0.4, tauAction: 2.5, untangleTau: 0.12, calmRise: 0.3, untangle: { minRatio: 0.6, maxOffset: 0.1, after: 0.75, duration: 0.5 } },
    // outer cloth -> inner cloth (name prefixes): the outer one is kept `margin` outside the inner one (body-outward
    // from the `ref` collider)
    layers: [{ outer: 'Cape', inner: 'Tabard_Back', margin: 0.014, ref: 'pelvis' }],

    // Colliders (see cloth.js createColliders). The asset overrides this list.
    colliderScale: 1.0,
    colliders: [
      { name: 'pelvis', type: 'sphere', bone: 'hips', radius: 0.165 },
      { name: 'torso', type: 'capsule', a: 'hips', b: 'chest', radius: 0.155 },
      { name: 'chest', type: 'capsule', a: 'chest', b: 'neck', radius: 0.17 },
      { name: 'shoulders', type: 'capsule', a: 'upperArmL', b: 'upperArmR', radius: 0.11 },
      { name: 'head', type: 'sphere', bone: 'head', radius: 0.13, offset: [0, 0.08, 0] },
      { name: 'upperArmL', type: 'capsule', a: 'upperArmL', b: 'lowerArmL', radius: 0.07 },
      { name: 'upperArmR', type: 'capsule', a: 'upperArmR', b: 'lowerArmR', radius: 0.07 },
      { name: 'upperLegL', type: 'capsule', a: 'upperLegL', b: 'lowerLegL', radius: 0.095 },
      { name: 'upperLegR', type: 'capsule', a: 'upperLegR', b: 'lowerLegR', radius: 0.095 },
      { name: 'lowerLegL', type: 'capsule', a: 'lowerLegL', b: 'footL', radius: 0.07 },
      { name: 'lowerLegR', type: 'capsule', a: 'lowerLegR', b: 'footR', radius: 0.07 },
    ],

    // Procedural panels, used only when the GLB has no Cape*/Tabard* meshes.
    procedural: {
      color: 0x5a1016, // oxblood
      cape: { cols: 15, rows: 22, topWidth: 0.44, bottomWidth: 0.95, length: 1.18, backOffset: 0.17, drop: 0.02 },
      tabardFront: { cols: 7, rows: 11, topWidth: 0.26, bottomWidth: 0.3, length: 0.62, offset: 0.16 },
      tabardBack: { cols: 7, rows: 11, topWidth: 0.26, bottomWidth: 0.3, length: 0.62, offset: 0.17 },
    },
  },

  render: {
    exposure: 1.12,
    envUrl: 'env_dusk_1k.hdr', // Poly Haven "Kloppenheim 02" (CC0)
    envIntensity: 1.0,
    envSky: 0.55, // brightness of the HDRI inside the prefiltered environment
    envTint: 0xb4d2dc, // cool the sky a little toward the fog colour
    // light cards added to the environment so the steel picks up a warm key reflection and a cool edge
    envCards: [
      { dir: [0.92, 0.3, -0.22], color: 0xffa262, intensity: 7, size: [9, 6] },
      { dir: [-0.7, 0.55, 0.5], color: 0x9ccbe0, intensity: 7, size: [10, 6] },
      { dir: [0.1, 1, -0.2], color: 0xa9bfca, intensity: 3.4, size: [18, 18] },
      { dir: [-0.2, 0.15, 1], color: 0x6f9aa8, intensity: 2.5, size: [14, 3] },
    ],
    fogColor: 0x304a52,
    zenithColor: 0x182c34,
    glowColor: 0x3a2c22,
    fogDensity: 0.032,
    arenaRadius: 12.5,
    keyDir: [0.92, 0.36, -0.22], // low warm sun from the knight's left and a little behind at spawn: rakes across the back, cape and helm in the default over-the-shoulder view and still lights the left side from the front
    keyColor: 0xffbe90,
    keyIntensity: 2.5,
    coolDir: [-0.7, 0.6, 0.5], // cool counter light from the opposite side (right-front)
    coolColor: 0x8fc0d8,
    coolIntensity: 2.3,
    fillSky: 0x7fa7b6,
    fillGround: 0x241f1a,
    fillIntensity: 1.0,
    // per-material look tweaks applied at load (name -> { color: multiplier, envMapIntensity })
    materialTweaks: { M_undersuit: { color: 0.5 }, M_sword: { envMapIntensity: 0.8 }, M_Cape: { color: 1.25 }, M_Tabard_Back: { color: 1.15 }, M_Tabard_Front: { color: 1.15 } },
    shadowMapSize: 2048,
    post: { enabled: true, ssao: true, bloom: true, bloomStrength: 0.1, bloomRadius: 0.5, bloomThreshold: 1.6, vignette: 0.42, grain: 0.022 },
  },
};

export default config;
