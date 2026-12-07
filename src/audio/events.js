// Gameplay event -> sound mapping. One call wires an emitter:   const off = bindAudio(audio, emitter);
// Works with the combat bus (src/combat/events.js: on(name, fn(payload))), the boss (boss.on(type, fn(data)), data.type set)
// and any encounter emitter with the same on(name, fn) shape. Names are matched as given, and also without an "on" prefix
// (onSwingStart == swingStart) and in snake_case (swing_start). Unknown names are ignored; missing files warn once in audio.js.
//
// A rule is { sfx | vo | music | stinger | fn, volume, pitchJitter, gainJitterDb, at, priority, noDuck, when(payload) }.
//   sfx may be an id, a variation-group name, or (payload) => id | null.  at: payload field holding the world position.
//   A rule may also be an array of rules (layers: attacker + victim), or a plain function (audio, payload) => void.

const J = 0.05; // default pitch jitter (+-5 %, under a semitone)

// ---- knight / combat bus (src/combat/events.js) --------------------------------------------------------------------
export const COMBAT_EVENTS = {
  swingStart: { sfx: 'sfx_k_armour', volume: 0.5, pitchJitter: J },
  swingActive: { sfx: (e) => (/heavy|charged|big|jump|plunge/i.test(e.action || '') ? 'sfx_k_swing_heavy' : 'sfx_k_swing_light'), volume: 0.9, pitchJitter: J, gainJitterDb: 2, priority: 'player' },
  hit: [
    // victim layer: iron when the blade lands on the rib gate, bone/hide elsewhere
    { sfx: (e) => (/gate|rib|bar|iron|grate|furnace/i.test(e.part || '') ? 'sfx_k_hit_iron' : 'sfx_k_hit_bone'), at: 'point', volume: 1.0, pitchJitter: J, gainJitterDb: 1.5, priority: 'player', noDuck: true },
    { sfx: 'sfx_b_pain', at: 'point', volume: 0.8, pitchJitter: 0.04, when: (e) => e.critical || (e.charge ?? 0) >= 1 || e.damage >= 60 },
  ],
  block: { sfx: 'sfx_k_shield_block', at: 'point', volume: 1.0, pitchJitter: J, priority: 'player' },
  parry: { sfx: 'sfx_k_perfect_guard', at: 'point', volume: 1.0, priority: 'player', noDuck: true },
  guardBreak: [{ sfx: 'sfx_k_shield_block', volume: 1.0, rate: 0.82 }, { sfx: 'sfx_k_hurt', volume: 0.8, pitchJitter: J }],
  playerHit: [
    { sfx: 'sfx_k_hurt', volume: 0.95, pitchJitter: J, priority: 'player' },
    { sfx: 'sfx_k_armour', volume: 0.8, pitchJitter: 0.08 },
  ],
  roll: [{ sfx: 'sfx_k_roll', volume: 0.85, pitchJitter: J }],
  jump: { sfx: 'sfx_k_armour', volume: 0.6, pitchJitter: 0.08 },
  land: { sfx: 'sfx_k_step_stone', volume: (e) => (e.hard ? 1.0 : 0.7), rate: 0.85, pitchJitter: J },
  footstep: [
    { sfx: 'sfx_k_step_stone', volume: (e) => (e.sprint ? 0.6 : 0.42), pitchJitter: 0.06, gainJitterDb: 2, priority: 'foot' },
    { sfx: 'sfx_k_armour', volume: 0.16, pitchJitter: 0.1, priority: 'foot', when: (e) => e.sprint || e.foot === 'L' },
  ],
  heal: [{ sfx: 'sfx_k_flask_drink', volume: 0.85 }, { sfx: 'sfx_ui_heal_ready', volume: 0.6, delay: 1.3 }],
  flaskEmpty: { sfx: 'sfx_ui_lockon', volume: 0.6, rate: 0.8 },
  staminaEmpty: { sfx: 'sfx_ui_lockon', volume: 0.5, rate: 0.7 },
  lockOn: { sfx: 'sfx_ui_lockon', volume: 0.6 },
  lockOff: { sfx: 'sfx_ui_lockon', volume: 0.45, rate: 0.85 },
  death: [{ sfx: 'sfx_k_death', volume: 1.0, priority: 'player' }],
  targetStanceBreak: { stinger: 'mus_stance_sting' },
  // named moments from the action tables: events.emit('sfx', { name, action })
  sfx: {
    fn(audio, e) {
      const r = COMBAT_SFX[e.name];
      if (r) run(audio, r, e);
    },
  },
};
export const COMBAT_SFX = {
  whoosh: { sfx: 'sfx_k_swing_light', volume: 0.9, pitchJitter: J, gainJitterDb: 2 },
  whooshBig: { sfx: 'sfx_k_swing_heavy', volume: 1.0, pitchJitter: J, gainJitterDb: 2 },
  rollStart: { sfx: 'sfx_k_roll', volume: 0.85, pitchJitter: J },
  jump: { sfx: 'sfx_k_armour', volume: 0.6, pitchJitter: 0.08 },
  land: { sfx: 'sfx_k_step_stone', volume: 0.8, rate: 0.85 },
  bodyFall: { sfx: 'sfx_k_armour', volume: 1.0, rate: 0.8 },
  flaskOpen: { sfx: 'sfx_k_flask_drink', volume: 0.85 },
  parry: { sfx: 'sfx_k_perfect_guard', volume: 1.0, noDuck: true },
  guardBreak: { sfx: 'sfx_k_shield_block', volume: 1.0, rate: 0.82 },
};
// COMBAT_EVENTS.roll and the 'rollStart' moment (and heal / flaskOpen, parry) describe the same instant; the binder
// drops a second trigger of the same sound id inside 120 ms, so emitting both is harmless.

// ---- Gate-Mother (src/boss: boss.on(type, fn); move events carry {move, name | sfx, at, pos}) ----------------------
// Wind-up cues (type 'tell', field sfx): one distinct sound per move so the fight is learnable by ear; never ducked.
const tell = (sfx, extra = {}) => ({ sfx, volume: 1.0, priority: 'tell', noDuck: true, ...extra });
export const BOSS_TELLS = {
  gm_slam_windup: tell('sfx_b_vox_breath', { rate: 1.15 }),
  gm_double_windup: tell('sfx_b_vox_breath', { rate: 1.3 }),
  gm_sweep_windup: tell('sfx_b_crawl_drag_loop', { loop: false, volume: 0.9, rate: 1.1, maxSeconds: 1.0 }),
  gm_backhand_windup: tell('sfx_b_arrows_rattle', { rate: 0.9 }),
  gm_grab_windup: tell('sfx_b_grab_windup'),
  gm_pounce_rear: tell('sfx_b_wake_unfold', { rate: 1.6, maxSeconds: 1.4 }),
  gm_rear_up: tell('sfx_b_wake_unfold', { rate: 1.3, maxSeconds: 1.8 }),
  gm_breath_windup: tell('sfx_b_breath_start'),
  gm_cinder_build: tell('sfx_b_gate_open', { rate: 1.2 }),
  gm_shake_windup: tell('sfx_b_arrows_rattle', { rate: 1.15 }),
  gm_whirl_coil: tell('sfx_b_veil_chain', { rate: 0.8, volume: 1.2 }),
  gm_ram_windup: tell('sfx_b_grab_windup', { rate: 0.8 }),
  gm_treb_scoop: tell('sfx_b_gate_open', { rate: 1.45, maxSeconds: 1.6 }),
  gm_ladder_raise: tell('sfx_b_wake_unfold', { rate: 1.9, maxSeconds: 1.2 }),
  gm_claw_bite: tell('sfx_b_veil_chain', { rate: 1.15 }),
  gm_wall_raise: tell('sfx_b_wake_unfold', { rate: 1.1, maxSeconds: 2.0 }),
  gm_wall_brace: tell('sfx_b_gate_shut', { rate: 1.3, volume: 0.8 }),
};
const body = (sfx, extra = {}) => ({ sfx, at: 'pos', volume: 1.0, pitchJitter: 0.04, gainJitterDb: 1.5, refDistance: 6, distanceLowpass: true, ...extra });
export const BOSS_SFX = {
  gm_hand_plant: body('sfx_b_handfall'),
  gm_hand_snap: body('sfx_b_handfall', { rate: 1.25, volume: 0.9 }),
  gm_finger_drum: body('sfx_b_handfall', { rate: 1.6, volume: 0.45 }),
  gm_arm_whoosh: body('sfx_b_sweep_whoosh', { rate: 1.15, volume: 0.9 }),
  gm_arm_whoosh_heavy: body('sfx_b_sweep_whoosh', { rate: 0.9 }),
  gm_sweep_whoosh: body('sfx_b_sweep_whoosh'),
  gm_lunge: body('sfx_b_sweep_whoosh', { rate: 1.25 }),
  gm_leap: body('sfx_b_sweep_whoosh', { rate: 0.8 }),
  gm_heave: body('sfx_b_vox_breath', { rate: 1.2, volume: 0.8 }),
  gm_sniff: body('sfx_b_vox_breath', { rate: 1.5, volume: 0.5 }),
  gm_hiss: body('sfx_b_breath_end', { volume: 0.6 }),
  gm_breath_in: body('sfx_b_breath_start'),
  gm_breath_out: body('sfx_b_breath_end'),
  gm_joint_snap: body('sfx_b_arrows_rattle', { rate: 1.3, volume: 0.6 }),
  gm_joint_creak: body('sfx_b_arrows_rattle', { rate: 0.75, volume: 0.5 }),
  gm_neck_crack: body('sfx_b_arrows_rattle', { rate: 1.5, volume: 0.5 }),
  gm_rattle: body('sfx_b_arrows_rattle'),
  gm_scuttle: body('sfx_b_handfall', { rate: 1.4, volume: 0.6 }),
  gm_scrape: body('sfx_b_crawl_drag_loop', { loop: false, maxSeconds: 1.0, volume: 0.7 }),
  gm_scrape_long: body('sfx_b_crawl_drag_loop', { loop: false, maxSeconds: 2.2, volume: 0.8 }),
  gm_slam_impact: body('sfx_b_slam', { priority: 'impact', duck: 0.5 }),
  gm_slam_impact_heavy: body('sfx_b_slam', { rate: 0.88, volume: 1.15, priority: 'impact', duck: 0.4 }),
  gm_body_crash: body('sfx_b_slam', { rate: 0.8, volume: 1.1, priority: 'impact', duck: 0.4 }),
  gm_body_land: body('sfx_b_slam', { rate: 0.92, priority: 'impact' }),
  gm_gate_open: body('sfx_b_gate_open', { pitchJitter: 0 }),
  gm_gate_slam: body('sfx_b_gate_shut', { pitchJitter: 0, priority: 'impact' }),
  gm_gate_fall: body('sfx_b_gate_shut', { rate: 0.85, pitchJitter: 0 }),
  gm_roar: body('sfx_b_roar', { volume: 1.1, priority: 'tell', noDuck: true, duck: 0.45 }),
  gm_furnace_vent: body('sfx_b_cinder_burst', { rate: 0.85 }),
  gm_cinder_blast: body('sfx_b_cinder_burst', { volume: 1.1, priority: 'impact' }),
  gm_ember_catch: body('sfx_w_brazier_ignite', { volume: 0.8 }),
  gm_stagger: body('sfx_b_pain'),
  gm_stance_break: [body('sfx_b_pain', { rate: 0.9, volume: 1.1 }), body('sfx_b_gate_shut', { rate: 1.1, volume: 0.8 })],
  gm_death_cry: body('sfx_b_roar', { rate: 0.85 }),
  gm_furnace_gutter: body('sfx_b_breath_end', { rate: 0.7 }),
  gm_body_fall: body('sfx_b_slam', { rate: 0.75, volume: 1.1, priority: 'impact', duck: 0.4 }),
  gm_ram_charge: [body('sfx_b_crawl_drag_loop', { loop: false, maxSeconds: 1.6, rate: 1.3, volume: 0.9 }), body('sfx_b_sweep_whoosh', { rate: 0.7 })],
  gm_ram_crash: [body('sfx_b_slam', { rate: 0.85, volume: 1.15, priority: 'impact', duck: 0.4 }), body('sfx_b_gate_shut', { rate: 0.9, volume: 0.8 })],
  gm_treb_creak: body('sfx_b_gate_open', { rate: 1.6, volume: 0.7, maxSeconds: 1.4 }),
  gm_wall_advance: body('sfx_b_crawl_drag_loop', { loop: false, maxSeconds: 1.8, volume: 0.8, rate: 0.9 }),
};
// A move library that grows faster than this table still makes a sound: unknown gm_* names are matched by keyword.
const BOSS_FALLBACK = [
  [/slam|crash|pound|smash|stomp|impact|land|fall/, 'gm_slam_impact'], [/whoosh|swing|sweep|swipe|lunge|leap|throw|lob/, 'gm_arm_whoosh'],
  [/gate.*(open|lift|raise)/, 'gm_gate_open'], [/gate|portcullis/, 'gm_gate_slam'], [/roar|shout|bellow|cry/, 'gm_roar'],
  [/breath|vent|furnace|fire|flame/, 'gm_furnace_vent'], [/cinder|ember|burst|blast/, 'gm_cinder_blast'], [/pain|stagger|hurt/, 'gm_stagger'],
  [/drag|scrape|crawl|advance|charge/, 'gm_scrape'], [/rattle|arrow|creak|joint|snap|crack/, 'gm_rattle'], [/hand|plant|step|scuttle|drum/, 'gm_hand_plant'],
  [/sniff|heave|hiss|sigh/, 'gm_heave'], [/chain|veil/, 'gm_claw_bite'],
];
/** rule for a boss sfx / tell name: {rule, how: 'table' | 'fallback' | null} */
export function bossRule(name, kind = 'sfx') {
  const t = kind === 'tell' ? BOSS_TELLS : BOSS_SFX;
  if (t[name]) return { rule: t[name], how: 'table' };
  const n = String(name || '');
  if (kind === 'tell') return n ? { rule: tell('sfx_b_vox_breath', { rate: 1.2 }), how: 'fallback' } : { rule: null, how: null };
  for (const [re, to] of BOSS_FALLBACK) if (re.test(n)) return { rule: BOSS_SFX[to] || BOSS_TELLS[to], how: 'fallback' };
  return { rule: null, how: null };
}
export const BOSS_EVENTS = {
  tell: { fn(audio, e, ctl) { const r = bossRule(e.sfx || e.name, 'tell').rule; if (r) run(audio, { at: 'pos', refDistance: 8, ...r }, e, ctl); } },
  sfx: { fn(audio, e, ctl) { const r = bossRule(e.name).rule; if (r) run(audio, r, e, ctl); else if (e.name && audio.sfx.has(e.name)) audio.sfx.play(e.name, { position: e.pos }); } },
  step: body('sfx_b_handfall', { volume: (e) => 0.55 + 0.35 * Math.min(1, e.strength ?? 0.5), priority: 'impact' }),
  plant: body('sfx_b_handfall', { volume: 0.9, priority: 'impact' }),
  phase_change: { fn(audio) { audio.music.setPhase(2); } },
  stance_break: [{ stinger: 'mus_stance_sting' }, { vo: 'vo_stance_break' }],
  death_start: [{ fn(audio) { audio.music.cut(); } }, body('sfx_b_death_collapse', { pitchJitter: 0, volume: 1.1 })],
  // plain cue names, for a move player that emits them directly (tell, slam, gate_open, furnace_start, furnace_end, roar)
  slam: body('sfx_b_slam', { priority: 'impact', duck: 0.5 }),
  gate_open: body('sfx_b_gate_open', { pitchJitter: 0 }),
  gate_shut: body('sfx_b_gate_shut', { pitchJitter: 0 }),
  roar: body('sfx_b_roar', { volume: 1.1, priority: 'tell', noDuck: true, duck: 0.45 }),
  furnace_start: [body('sfx_b_breath_start', { pitchJitter: 0 }), { loopStart: 'sfx_b_breath_loop', key: 'breath', at: 'pos', volume: 1.0, fade: 0.25, delay: 0.9 }],
  furnace_end: [{ loopStop: 'breath', fade: 0.25 }, body('sfx_b_breath_end', { pitchJitter: 0 })],
  crawl_start: { loopStart: 'sfx_b_crawl_drag_loop', key: 'crawl', at: 'pos', volume: 0.6, fade: 0.3 },
  crawl_end: { loopStop: 'crawl', fade: 0.4 },
};

// ---- encounter (cutscene / state machine). Times and ids follow docs/encounter_script.md ---------------------------
export const ENCOUNTER_EVENTS = {
  zone: { fn(audio, e) { audio.setZone(e.zone || e.name || 'hall'); } },
  enter_exterior: [{ fn(audio) { audio.setZone('outside'); } }, { music: 'mus_exterior_bed', fade: 2 }],
  enter_hall: [{ fn(audio) { audio.setZone('hall'); } }, { music: 'mus_hall_drone', fade: 2 }],
  seal_close: { sfx: 'sfx_w_ash_seal_close', at: 'pos', volume: 1.0 },
  seal_pass: { sfx: 'sfx_w_ash_seal_close', volume: 0.5, rate: 1.2 },
  brazier: { sfx: 'sfx_w_brazier_ignite', at: 'pos', volume: 0.9 },
  intro_start: [{ fn(audio) { audio.setZone('hall'); audio.music.stop({ fade: 2 }); } }, { sfx: 'sfx_w_ash_seal_close', delay: 1.2 }],
  // intro_shot {shot: 1 | 2 | '3a' | '3b' | 4 | 5 | 6 | 7}: the audio column of the shot list
  intro_shot: { fn(audio, e, ctl) { const r = INTRO_SHOTS[String(e.shot ?? e.id ?? e.index)]; if (r) run(audio, r, e, ctl); } },
  intro_skip: { fn(audio, e, ctl) { cancelPending(ctl); audio.vo.stop(); audio.sfx.stopAll(0.2); audio.music.play('mus_fight_p1', { fade: 0.05 }); } },
  title_card: { sfx: 'sfx_ui_banner_whoosh', volume: 0.7 },
  fight_start: { fn(audio) { audio.music.setLowpass(20000, 0.1); audio.music.setPhase(1, { fade: 0.05 }); } },
  retry_intro: [{ sfx: 'sfx_b_veil_chain', delay: 0.4 }, { sfx: 'sfx_b_vox_breath', delay: 1.0, volume: 0.8 }, { sfx: 'sfx_b_gate_shut', delay: 1.5, volume: 0.5 }, { music: 'mus_fight_p1', fade: 0.05, delay: 1.5 }],
  phase2: [{ sfx: 'sfx_b_gate_open', at: 'pos' }, { vo: 'vo_phase2' }, { fn(audio) { audio.music.setPhase(2); } }],
  stance_break: [{ stinger: 'mus_stance_sting' }, { vo: 'vo_stance_break' }],
  // player death: low-pass and pull the music down, sting on the banner, her line
  death: [
    { fn(audio) { audio.music.setLowpass(400, 1.5); audio.duck('death', { music: 0.35, ambience: 0.5, sfx: 0.6 }); } },
    { stinger: 'mus_death_sting', delay: 1.2, duck: 0.3 },
    { sfx: 'sfx_ui_banner_whoosh', delay: 1.2, volume: 0.7 },
    { vo: (e) => ((e.count ?? e.deaths ?? 1) % 2 ? 'vo_player_death_1' : 'vo_player_death_2'), delay: 1.6 },
  ],
  player_death: { alias: 'death' },
  reset: { fn(audio, e, ctl) { cancelPending(ctl); audio.stopAll({ fade: 0.4 }); audio.unduck('death'); audio.setZone('outside', { fade: 0.2 }); } },
  respawn: { alias: 'reset' },
  // victory: music cuts to silence on the blow, the collapse, her three lines, then the sting on the banner
  boss_death: [{ fn(audio) { audio.music.cut(); } }, { sfx: 'sfx_b_death_collapse', at: 'pos', volume: 1.1 }, { fn(audio) { setTimeout(() => audio.vo.sequence(['vo_death_1', 'vo_death_2', 'vo_death_3']), 2200); } }],
  victory: [{ stinger: 'mus_victory', duck: 0.2 }, { sfx: 'sfx_ui_banner_whoosh', volume: 0.7 }],
  aftermath: { music: 'mus_hall_drone', fade: 4 },
};
// shot -> rules; delays are seconds from the start of the shot (encounter_script.md 2.1)
export const INTRO_SHOTS = {
  1: [{ sfx: 'sfx_k_armour', delay: 0.4, volume: 0.6 }, { sfx: 'sfx_w_ember_pop', delay: 3.4, volume: 0.5 }],
  2: [{ music: 'mus_intro_underscore', delay: 0.5, fade: 1.5 }, { sfx: 'sfx_b_vox_breath', delay: 4.1, volume: 0.25 }],
  '3a': [{ loopStart: 'sfx_b_furnace_loop', key: 'furnace', at: 'pos', volume: 0.13, fade: 1.2 }],
  '3b': [{ sfx: 'sfx_b_arrows_rattle', volume: 0.8 }, { vo: 'vo_intro_1' }],
  3: [{ loopStart: 'sfx_b_furnace_loop', key: 'furnace', at: 'pos', volume: 0.13, fade: 1.2 }, { sfx: 'sfx_b_arrows_rattle', delay: 1.5, volume: 0.8 }, { vo: 'vo_intro_1', delay: 1.5 }],
  4: [
    { sfx: 'sfx_b_wake_unfold', at: 'pos' }, { sfx: 'sfx_b_handfall', at: 'pos', delay: 1.7 }, { sfx: 'sfx_b_handfall', at: 'pos', delay: 2.5 },
    { loopVolume: 'furnace', volume: 0.4, fade: 3, delay: 1.5 }, { sfx: 'sfx_b_veil_chain', at: 'pos', delay: 5.7 },
    { vo: 'vo_intro_2', delay: 1.9 }, { vo: 'vo_intro_3', delay: 5.4 },
  ],
  5: [{ sfx: 'sfx_b_vox_breath', at: 'pos' }, { sfx: 'sfx_k_armour', delay: 0.9 }, { vo: 'vo_intro_4', delay: 0.3 }],
  6: [
    { vo: 'vo_intro_5', delay: 0.3 },
    { sfx: 'sfx_b_slam', at: 'pos', delay: 2.9, priority: 'impact' }, { sfx: 'sfx_b_gate_shut', at: 'pos', delay: 2.9 }, { sfx: 'sfx_b_cinder_burst', at: 'pos', delay: 2.9 },
    { fn(audio) { audio.music.stop({ fade: 0.08 }); }, delay: 2.9 }, { stinger: 'mus_intro_sting', delay: 2.9, duck: 0.2 },
  ],
  7: [{ fn(audio) { audio.music.setPhase(1, { fade: 0.05 }); } }],
};

export const EVENT_MAP = { ...COMBAT_EVENTS, ...BOSS_EVENTS, ...ENCOUNTER_EVENTS };
// 'sfx', 'death' and 'stance_break' exist in more than one table; which one applies is decided from the payload below.
const SHARED = {
  sfx: (e) => (typeof e?.name === 'string' && e.name.startsWith('gm_') ? BOSS_EVENTS.sfx : COMBAT_EVENTS.sfx),
  death: (e, source) => (source === 'combat' ? COMBAT_EVENTS.death : source === 'encounter' ? ENCOUNTER_EVENTS.death : [...COMBAT_EVENTS.death, ...ENCOUNTER_EVENTS.death]),
};

// drop delayed rules and loops a binding still has queued (respawn, cutscene skip)
export function cancelPending(ctl) {
  if (!ctl) return;
  for (const id of ctl.timers) clearTimeout(id);
  ctl.timers.clear();
  for (const l of ctl.loops.values()) l.stop(0.2);
  ctl.loops.clear();
}
const val = (v, e) => (typeof v === 'function' ? v(e) : v);
export function run(audio, rule, e = {}, ctl = null) {
  if (!rule) return;
  if (Array.isArray(rule)) { for (const r of rule) run(audio, r, e, ctl); return; }
  if (typeof rule === 'function') { rule(audio, e, ctl); return; }
  if (rule.alias) { run(audio, EVENT_MAP[rule.alias], e, ctl); return; }
  if (rule.when && !rule.when(e)) return;
  if (rule.delay && !rule._now && !ctl?.immediate) {
    const id = setTimeout(() => { ctl?.timers.delete(id); run(audio, { ...rule, _now: true }, e, ctl); }, rule.delay * 1000);
    ctl?.timers.add(id); return;
  }
  const position = rule.at ? e[rule.at] ?? e.pos ?? e.point ?? e.position ?? ctl?.source ?? null : null;
  if (rule.fn) rule.fn(audio, e, ctl);
  if (rule.sfx) {
    const id = val(rule.sfx, e);
    if (id) {
      const t = performance.now(), key = `${id}`;
      if (ctl && t - (ctl.last.get(key) ?? -1e9) < (rule.minGapMs ?? 120) && !rule.at) return; // same sound twice in one instant
      ctl?.last.set(key, t);
      const h = audio.sfx.play(id, { position, volume: val(rule.volume, e) ?? 1, pitchJitter: rule.pitchJitter, gainJitterDb: rule.gainJitterDb, rate: val(rule.rate, e), priority: rule.priority, noDuck: rule.noDuck, refDistance: rule.refDistance, loop: rule.loop, lowpass: val(rule.lowpass, e), distanceLowpass: rule.distanceLowpass });
      if (rule.maxSeconds) h.stop(0.15, audio.time + rule.maxSeconds);
      if (rule.duck && !ctl?.immediate) { const k = `impact:${id}`; audio.duck(k, { music: rule.duck }, { attack: 0.08 }); setTimeout(() => audio.unduck(k, { release: 0.6 }), 250); }
    }
  }
  if (rule.loopStart && ctl) {
    ctl.loops.get(rule.key)?.stop(0.2);
    ctl.loops.set(rule.key, audio.sfx.loop(rule.loopStart, { position, object: position?.matrixWorld ? position : undefined, volume: val(rule.volume, e) ?? 1, fade: rule.fade ?? 0.4, refDistance: rule.refDistance ?? 6 }));
  }
  if (rule.loopVolume && ctl) ctl.loops.get(rule.loopVolume)?.setVolume(val(rule.volume, e) ?? 1, rule.fade ?? 0.5);
  if (rule.loopStop && ctl) { ctl.loops.get(rule.loopStop)?.stop(rule.fade ?? 0.3); ctl.loops.delete(rule.loopStop); }
  if (rule.vo) { const id = val(rule.vo, e); if (id) audio.vo.say(id, { position: rule.positional ? position : undefined }); }
  if (rule.stinger) audio.music.stinger(val(rule.stinger, e), { duck: rule.duck ?? 0.4, onBar: !!rule.onBar, volume: val(rule.volume, e) ?? 1 });
  if (rule.music) audio.music.play(val(rule.music, e), { fade: rule.fade ?? 1 });
}

const canon = (name) => {
  let n = String(name);
  if (/^on[A-Z]/.test(n)) n = n[2].toLowerCase() + n.slice(3);
  return n;
};
const snake = (n) => n.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Wire an emitter to the audio engine. Returns an unbind function (also stops loops this binding started).
 *   bindAudio(audio, combatEvents, { source: 'combat' })
 *   bindAudio(audio, boss, { source: 'boss', object: boss.furnaceBone })   // object: fallback emitter position
 *   bindAudio(audio, encounter, { source: 'encounter' })
 * opts.map overrides or extends the table; opts.names limits which events are bound.
 */
export function bindAudio(audio, emitter, { map = null, source = null, object = null, names = null } = {}) {
  const table = { ...(source === 'combat' ? COMBAT_EVENTS : source === 'boss' ? BOSS_EVENTS : source === 'encounter' ? ENCOUNTER_EVENTS : EVENT_MAP), ...(map || {}) };
  const ctl = { timers: new Set(), loops: new Map(), last: new Map(), source: object };
  const offs = [];
  const handle = (name, payload) => {
    const n = canon(name);
    const rule = (!source && !map?.[n] && SHARED[n] ? SHARED[n](payload, source) : null) || table[n];
    if (rule) { try { run(audio, rule, payload || {}, ctl); } catch (err) { console.warn(`[audio] event "${name}" failed`, err); } }
  };
  if (!emitter || typeof emitter.on !== 'function') { console.warn('[audio] bindAudio: emitter has no on(name, fn); nothing bound'); return () => {}; }
  for (const n of names || Object.keys(table)) {
    const variants = new Set([n, snake(n)]);
    for (const v of variants) {
      const fn = (payload) => handle(n, payload);
      const off = emitter.on(v, fn);
      offs.push(typeof off === 'function' ? off : () => emitter.off?.(v, fn));
    }
  }
  const unbind = () => {
    for (const off of offs) { try { off(); } catch { /* emitter gone */ } }
    for (const id of ctl.timers) clearTimeout(id);
    for (const l of ctl.loops.values()) l.stop(0.2);
    ctl.timers.clear(); ctl.loops.clear();
  };
  unbind.emit = handle; // drive the table by hand: bindAudio(...).emit('phase2', {})
  unbind.loops = ctl.loops;
  return unbind;
}

/** fire a rule from the table without an emitter (cutscene timeline tracks: playEvent(audio, 'intro_shot', {shot: 4})) */
export function playEvent(audio, name, payload = {}, ctl = { timers: new Set(), loops: new Map(), last: new Map(), source: null }) {
  const n = canon(name);
  run(audio, (SHARED[n] ? SHARED[n](payload, null) : null) || EVENT_MAP[n], payload, ctl);
  return ctl;
}
