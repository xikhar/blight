// Game audio: wires the engine (audio.js) and the event table (events.js) to the running game.
//
//   const ga = createGameAudio({ camera, world, hall, controller, combat, events, encounter, hud, base });   // main.js, once
//   ga.update(dt, real);                                                                                    // every frame
//
// What it does (README.md in this folder has the full list):
//   unlock on the first input; staged preload (essential -> exterior -> hall: boss, voice, fight music);
//   ambience (wind, positional fire loops at the nearest fires, ember pops, hall draught) and the reverb zone;
//   knight foley from the combat bus; boss sounds from its move events, gait and furnace channel;
//   music state machine and voice lines from the encounter bus; a volume / mute panel on U.
// Nothing here throws into the game: missing manifests, files, events or a missing encounter only mean silence.
// window.__audio is the test / debug handle: stats(), selfTest(), progress, audio (the engine), loadAll(), unlock().
import { createAudio } from './audio.js';
import { DEBUG } from '../build.js';
import { bindAudio, run, cancelPending, bossRule, COMBAT_EVENTS, COMBAT_SFX, BOSS_EVENTS, BOSS_SFX, BOSS_TELLS } from './events.js';
import { FIRES } from '../world/layout.js';
import introData from '../encounter/intro.json';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sat = (v) => clamp(v, 0, 1);
const J = 0.05;
const MENU_KEY = 'KeyU';
// the intro whispers start slow and come up to speed: the first line crawls, the fourth and fifth are at normal pace
const VO_PACE = { vo_intro_1: { rate: 0.68, rateTo: 0.82, rateTime: 5 }, vo_intro_2: { rate: 0.84, rateTo: 0.9 }, vo_intro_3: { rate: 0.93, rateTo: 0.97 } };
// the cutscene bed is a slow build (its first seconds are near silent); the short intro starts it this far in so the
// part that carries is under the whispers and its swell meets the slam
const CUTSCENE_AT = 22;
const CUTSCENE_CUE = 'mus_cutscene'; // calm bed under the whole boss intro (public/audio/music/manifest.json)
// voice ids the encounter can ask for (src/encounter/encounter.js); the intro's come from intro.json at runtime
const BARK_IDS = ['vo_bark_taunt', 'vo_bark_hit', 'vo_bark_hurt', 'vo_bark_heal', 'vo_bark_grab', 'vo_bark_hum'];
const SCRIPTED_VO = ['vo_phase2', 'vo_stance_break', 'vo_player_death_1', 'vo_player_death_2', 'vo_death_1', 'vo_death_2', 'vo_death_3'];
// preload groups, in order. `hall` waits until he approaches the gatehouse (or 25 s of idle, whichever is first).
const GROUPS = {
  essential: (e) => e.kind === 'sfx' && /^sfx_(k|ui|w)_/.test(e.id),
  exterior: (e) => e.id === 'mus_exterior_bed',
  hall: () => true, // everything that is left: boss sfx, voice, hall drone, intro, fight loops, stings
};
const AMBIENT_STATES = new Set(['exploring', 'approach', 'postFight', 'disabled', undefined, null]);
const NOOP = Object.freeze({ id: null, missing: true, playing: false, stop() {}, setVolume() {}, setRate() {}, setPosition() {}, setLowpass() {}, ended: Promise.resolve() });

export function createGameAudio({ camera, world = null, hall = null, controller = null, combat = null, events = null, encounter = null, hud = null, base = '/' } = {}) {
  const audio = createAudio({ camera });
  const boss = encounter?.boss || null, actor = encounter?.actor || null, bus = encounter?.bus || null;
  const G = { dry: false, time: 0, outside: true, zone: null, musicKey: undefined, lastBark: -1e9, lastStance: -1e9, lastPain: -1e9, lastImpact: -1e9, inFight: false };
  const stats = { requested: {}, missing: {}, seen: {}, unmapped: {}, bossNames: {}, gated: 0, peak: 0, rmsMax: 0, framesRunning: 0 };
  const progress = { essential: { done: 0, total: 0, state: 'pending' }, exterior: { done: 0, total: 0, state: 'pending' }, hall: { done: 0, total: 0, state: 'pending' }, manifests: 'pending', missing: [] };
  const listeners = new Set();
  const tell = () => { for (const fn of listeners) { try { fn(progress); } catch { /* ignore */ } } };

  // ---- instrumentation + gate: nothing is scheduled before the context runs (it would all burst out on unlock) ------
  const note = (kind, id, ok) => { if (id == null) return; const k = String(id); stats.requested[k] = (stats.requested[k] || 0) + 1; if (!ok) stats.missing[k] = kind; };
  const live = () => audio.unlocked && audio.context?.state === 'running';
  const wrap = (obj, name, kind, has, blocked) => {
    const f = obj[name].bind(obj);
    obj[name] = (id, ...rest) => { note(kind, id, has(id)); if (!live()) { stats.gated++; return blocked; } return f(id, ...rest); };
  };
  wrap(audio.sfx, 'play', 'sfx', audio.sfx.has, NOOP);
  wrap(audio.sfx, 'loop', 'sfx', audio.sfx.has, NOOP);
  wrap(audio.music, 'play', 'music', audio.music.has, null);
  wrap(audio.music, 'stinger', 'music', audio.music.has, null);
  wrap(audio.music, 'crossfadeTo', 'music', audio.music.has, 0);
  wrap(audio.vo, 'say', 'vo', audio.vo.has, Promise.resolve({ played: false }));
  for (const name of ['setPhase', 'setLowpass', 'layer']) { const f = audio.music[name].bind(audio.music); audio.music[name] = (...a) => (live() ? f(...a) : 0); }

  // ---- loading ----------------------------------------------------------------------------------------------------
  const url = (p) => `${base}${p}`.replace(/([^:])\/\//g, '$1/');
  let manifestsReady = null;
  async function loadGroup(name) {
    const g = progress[name];
    if (g.state !== 'pending') return g.promise;
    g.state = 'loading';
    g.promise = (async () => {
      await manifestsReady;
      const r = await audio.preload(GROUPS[name], { onProgress: (done, total) => { g.done = done; g.total = total; tell(); } });
      g.done = r.loaded; g.total = r.total; g.state = 'done';
      progress.missing.push(...r.missing);
      console.info(`[audio] ${name}: ${r.loaded}/${r.total} sounds${r.missing.length ? ` (missing: ${r.missing.join(', ')})` : ''}`);
      tell();
      return r;
    })().catch((err) => { g.state = 'failed'; console.warn(`[audio] group ${name} failed`, err); });
    return g.promise;
  }
  manifestsReady = audio.load({ sfx: url('audio/sfx/manifest.json'), music: url('audio/music/manifest.json'), vo: url('audio/vo/manifest.json') }, { decode: false })
    .then((r) => { progress.manifests = r.manifestsMissing.length ? `missing: ${r.manifestsMissing.join(', ')}` : 'ok'; tell(); return r; })
    .catch((err) => { progress.manifests = 'failed'; console.warn('[audio] manifests failed', err); });
  const idleT0 = performance.now();
  loadGroup('essential').then(() => loadGroup('exterior'));
  const loadAll = () => loadGroup('essential').then(() => loadGroup('exterior')).then(() => loadGroup('hall'));

  // ---- unlock -----------------------------------------------------------------------------------------------------
  const gestures = ['pointerdown', 'keydown', 'touchstart', 'mousedown'];
  const onGesture = () => { unlock(); };
  async function unlock() {
    const ok = await audio.unlock();
    if (ok) { for (const g of gestures) window.removeEventListener(g, onGesture, true); G.musicKey = undefined; resync(); }
    return ok;
  }
  for (const g of gestures) window.addEventListener(g, onGesture, true);
  /** after an unlock that arrives mid-encounter: put the music where the state machine says it should be */
  function resync() {
    const s = encounter?.state;
    if (s === 'fight1' || s === 'fight2' || s === 'transition') fightMusic(audio, encounter.phase || 1);
    else if (s === 'intro' && audio.music.has(CUTSCENE_CUE) && audio.music.current !== CUTSCENE_CUE) {
      // unlocked in the middle of the intro: pick the bed up where the cutscene is, unless the slam has passed
      let t = -1, slam = Infinity;
      try { t = encounter.snapshot?.().cutscene?.time ?? -1; slam = (introData.tracks || []).find((x) => x.name === 'intro_slam')?.t ?? Infinity; } catch { /* no snapshot: leave it silent */ }
      if (t >= 0 && t < slam - 1) { audio.music.play(CUTSCENE_CUE, { fade: 0.8, loop: false, offset: CUTSCENE_AT + t }); G.musicKey = 'scripted'; }
    }
  }

  // ---- helpers ----------------------------------------------------------------------------------------------------
  // a loop whose level follows a value: starts when it is wanted and loaded, fades and stops when it is not
  function follower(id, opts = {}) {
    let h = null, quiet = 0;
    return {
      get playing() { return !!h?.playing; },
      set(vol, pos = null, rate = null, dt = 0.016) {
        if (vol > 0.012) {
          quiet = 0;
          if (!h?.playing) { if (live() && audio.sfx.has(id)) { h = audio.sfx.loop(id, { fade: 0.6, ...opts, volume: vol, position: pos || undefined, rate: rate ?? opts.rate, offset: Math.random() * 3 }); } return; }
          h.setVolume(vol, 0.2);
          if (pos) h.setPosition(pos);
          if (rate != null) h.setRate(rate, 0.2);
        } else if (h?.playing) {
          h.setVolume(0, 0.3); quiet += dt;
          if (quiet > 1.2) { h.stop(0.3); h = null; }
        }
      },
      stop(fade = 0.3) { h?.stop(fade); h = null; },
    };
  }
  const lineOf = (id) => encounter?.lines?.[id] || null;
  function say(a, id, { interrupt = false, subtitle = false, overlap = false } = {}) {
    if (!id) return;
    if (subtitle && !G.dry) { const l = lineOf(id); if (l?.text) encounter?.hudX?.subtitle?.(l.text, (l.speechEnd ?? 2.5) + 0.3); }
    a.vo.say(id, { queue: !interrupt, overlap, ...(VO_PACE[id] || {}) });
  }
  function fightMusic(a, phase, opts = {}) {
    const cue = phase === 2 ? 'mus_fight_p2' : 'mus_fight_p1';
    if (!G.dry && a.music.current === cue) return;
    a.unduck('death'); a.music.setLowpass(20000, 0.1);
    if (G.dry) { a.music.play(cue); return; }
    // entering a fight already in phase 2 (reload, retry below the threshold): no phase stinger, just the loop
    if (phase === 2 && a.music.current !== 'mus_fight_p1') a.music.play(cue, { fade: opts.fade ?? 0.4 }); else a.music.setPhase(phase, { fade: opts.fade ?? 0.4 });
    G.musicKey = 'fight';
  }
  const every = (key, seconds) => { if (G.dry) return true; if (G.time - G[key] < seconds) return false; G[key] = G.time; return true; };
  const bossPos = { get x() { return boss?.pose?.gate?.x ?? boss?.root?.pos?.x ?? 0; }, get y() { return boss?.pose?.gate?.y ?? 1.5; }, get z() { return boss?.pose?.gate?.z ?? boss?.root?.pos?.z ?? 80; } };
  const outside = () => G.outside;

  // ---- knight: overrides on top of COMBAT_EVENTS ----------------------------------------------------------------------
  // surface: only stone footsteps were recorded; outside the hall they are pitched down and low-passed into packed earth
  const COMBAT_MAP = {
    footstep: [
      { sfx: 'sfx_k_step_stone', volume: (e) => (e.sprint ? 0.62 : 0.44) * (outside() ? 0.85 : 1), rate: (e) => (outside() ? 0.82 : 1) * (e.foot === 'L' ? 0.97 : 1.03), lowpass: () => (outside() ? 1900 : 0), pitchJitter: 0.06, gainJitterDb: 2, priority: 'foot', minGapMs: 60 },
      { sfx: 'sfx_k_armour', volume: (e) => (e.sprint ? 0.2 : 0.13), pitchJitter: 0.1, gainJitterDb: 3, priority: 'foot', when: (e) => e.sprint || e.foot === 'L' },
    ],
    land: { sfx: 'sfx_k_step_stone', volume: (e) => (e.hard ? 1.0 : 0.7), rate: () => (outside() ? 0.7 : 0.85), lowpass: () => (outside() ? 1900 : 0), pitchJitter: J },
    hit: [{
      // material from what the blade met: iron on the portcullis chest, bone / timber on the limbs, a duller knock on the stands
      sfx: (e) => (actor && e.target === actor.target ? (/torso|gate|rib|core|chest|grate|iron|port|furnace/i.test(e.part || '') ? 'sfx_k_hit_iron' : 'sfx_k_hit_bone') : 'sfx_k_hit_bone'),
      rate: (e) => (actor && e.target === actor.target ? 1 : 1.18), at: 'point', volume: (e) => 0.9 + 0.2 * sat((e.damage || 0) / 60), pitchJitter: J, gainJitterDb: 1.5, priority: 'player', noDuck: true,
    }],
    dodge: { sfx: 'sfx_k_swing_light', volume: 0.3, rate: 1.5, pitchJitter: J },
    targetStanceBreak: {}, // the encounter announces the boss's own stance break (sting + line)
    respawn: { fn(a) { a.unduck('death'); a.music.setLowpass(20000, 0.3); } },
  };
  const combatTable = { ...COMBAT_EVENTS, ...COMBAT_MAP };

  // ---- boss: overrides on top of BOSS_EVENTS (tell / sfx / death_start come from the table) -----------------------------
  const BOSS_MAP = {
    step: { sfx: 'sfx_b_handfall', at: 'pos', volume: (e) => 0.5 + 0.4 * sat(e.strength ?? 0.5), pitchJitter: 0.06, gainJitterDb: 2, refDistance: 6, distanceLowpass: true, priority: 'impact', when: () => G.dry || actor?.mode === 'awake' },
    plant: { sfx: 'sfx_b_handfall', at: 'pos', volume: 0.9, rate: 0.92, pitchJitter: 0.05, refDistance: 6, distanceLowpass: true, priority: 'impact' },
    phase_change: {}, // music and line follow the encounter's phase2
    stance_break: {},
    death_start: [{ fn(a) { a.music.cut(); } }, { sfx: 'sfx_b_death_collapse', at: 'pos', volume: 1.1, refDistance: 8, priority: 'impact' }],
  };
  const bossTable = { ...BOSS_EVENTS, ...BOSS_MAP };

  // ---- encounter: music state machine, voice, world one-shots ---------------------------------------------------------------
  const SHOT_SWEETENERS = { // by shot id (unknown ids are simply silent); the boss's own wake / slam sounds come from its move events
    1: [{ sfx: 'sfx_k_armour', delay: 0.4, volume: 0.5 }, { sfx: 'sfx_w_ember_pop', delay: 3.2, volume: 0.5 }],
    5: [{ sfx: 'sfx_k_armour', delay: 0.9, volume: 0.5 }],
  };
  const ENC_MAP = {
    seal_close: { sfx: 'sfx_w_ash_seal_close', at: 'pos', volume: 1.0, refDistance: 8 },
    seal_pass: { sfx: 'sfx_w_ash_seal_close', volume: 0.5, rate: 1.25 },
    brazier: { sfx: 'sfx_w_brazier_ignite', at: 'pos', volume: 0.9 },
    inscription: { sfx: 'sfx_ui_lockon', volume: 0.35, rate: 0.6 },
    // the cutscene bed runs from the first shot to the slam; the whispers duck it through the vo duck (music x0.85, a light dip).
    // If its file is missing or not decoded yet, the old path stands: silence, then the timeline's underscore at 4.5 s.
    intro_start: { fn(a) { G.musicKey = 'scripted'; if (!a.music.has(CUTSCENE_CUE) || !a.music.play(CUTSCENE_CUE, { fade: 0.8, loop: false, offset: CUTSCENE_AT })) a.music.stop({ fade: 2 }); } },
    intro_music: { fn(a, e) { if (!G.dry && a.music.current === CUTSCENE_CUE) return; a.music.play(e.id || 'mus_intro_underscore', { fade: 1.5, loop: false }); } },
    intro_shot: { fn(a, e, ctl) { const r = SHOT_SWEETENERS[String(e.shot ?? e.id)]; if (r) run(a, r, e, ctl); } },
    // the reveal: the bed cross-fades out under the sting on the slam (the short underscore, if it was used, stops dead)
    intro_slam: [{ fn(a) { a.music.stop({ fade: a.music.current === CUTSCENE_CUE ? 0.4 : 0.08 }); } }, { stinger: 'mus_intro_sting', duck: 0.2 }, { sfx: 'sfx_b_cinder_burst', at: 'pos', volume: 0.8 }],
    title_card: { sfx: 'sfx_ui_banner_whoosh', volume: 0.7 },
    intro_skip: { fn(a, e, ctl) { cancelPending(ctl); a.vo.stop(); a.music.stop({ fade: 0.15 }); } },
    retry_intro: [{ fn() { G.musicKey = 'scripted'; } }, { sfx: 'sfx_b_veil_chain', at: 'pos', delay: 0.3 }, { sfx: 'sfx_b_vox_breath', at: 'pos', delay: 0.9, volume: 0.8 }, { fn(a) { fightMusic(a, 1); }, delay: 0.8 }],
    fight_start: { fn(a, e) { G.inFight = true; fightMusic(a, e.phase || 1); } },
    phase2: [{ fn(a) { say(a, 'vo_phase2', { interrupt: true }); } }, { fn(a) { G.dry ? (a.music.play('mus_fight_p2'), a.music.stinger('mus_stance_sting')) : a.music.setPhase(2); } }],
    stance_break: [
      { stinger: 'mus_stance_sting', duck: 0.45, when: () => every('lastStance', 8) },
      { fn(a) { if (G.dry || !a.vo.speaking) say(a, 'vo_stance_break', { subtitle: true }); } },
    ],
    // player death: the loop sinks under a low-pass, the sting lands with the banner; the line itself arrives as cutscene:line
    death: [
      { fn(a) { G.inFight = false; G.musicKey = 'scripted'; a.music.setLowpass(400, 1.5); a.duck('death', { music: 0.35, ambience: 0.5, sfx: 0.6 }); } },
      { stinger: 'mus_death_sting', delay: 1.2, duck: 0.3 },
      { sfx: 'sfx_ui_banner_whoosh', delay: 1.2, volume: 0.7 },
    ],
    reset: { fn(a, e, ctl) { cancelPending(ctl); a.stopAll({ fade: 0.4 }); a.unduck('death'); G.inFight = false; G.musicKey = undefined; } },
    boss_death: { fn(a) { G.inFight = false; G.musicKey = 'scripted'; a.music.cut(); } },
    victory: [{ stinger: 'mus_victory', duck: 0.2 }, { sfx: 'sfx_ui_banner_whoosh', volume: 0.7 }],
    'victory:reward': { sfx: 'sfx_ui_heal_ready', volume: 0.7 },
    aftermath: { fn(a) { a.music.stop({ fade: 3 }); G.musicKey = undefined; } }, // silence after: the hall keeps only its room tone
    // voice: the encounter owns the timing and the subtitles of these
    'cutscene:line': { fn(a, e) { say(a, e.id, { interrupt: true, overlap: /^vo_intro_/.test(e.id) }); } },
    bark: { fn(a, e) { if (G.dry || (!a.vo.speaking && every('lastBark', 6))) say(a, e.id); } },
    // fight one-shots
    'hazard:impact': { sfx: 'sfx_b_cinder_burst', at: 'pos', volume: 0.8, rate: 1.2, pitchJitter: 0.08, distanceLowpass: true, when: () => every('lastImpact', 0.12) },
    projectile: { sfx: 'sfx_b_sweep_whoosh', at: 'from', volume: 0.9, rate: 0.7 },
    'pier:break': [{ sfx: 'sfx_b_slam', at: 'pos', rate: 0.7, volume: 1.2, priority: 'impact', distanceLowpass: true }, { sfx: 'sfx_b_death_collapse', at: 'pos', rate: 1.5, volume: 0.6 }],
    'boss:deflect': { sfx: 'sfx_k_hit_iron', at: 'point', rate: 0.8, volume: 1.0, priority: 'player' },
    'boss:hurt': { sfx: 'sfx_b_pain', at: 'point', volume: 0.85, pitchJitter: 0.05, refDistance: 6, when: (e) => (e.critical || (e.charge ?? 0) >= 1 || (e.damage ?? 0) >= 30) && every('lastPain', 2.5) },
    'boss:grab': { sfx: 'sfx_b_veil_chain', at: 'pos', volume: 1.0 },
  };
  // events the buses emit that deliberately make no sound of their own (covered by another event, or visual only)
  const SILENT = new Set([
    'encounter:state', 'encounter:trigger', 'cutscene:start', 'cutscene:shot', 'cutscene:title', 'cutscene:skip', 'cutscene:end', 'boss:spawn', 'boss:wake', 'boss:fight', 'boss:move',
    'boss:tell', 'boss:hit', 'boss:stagger', 'boss:stance', 'boss:stancebreak', 'boss:recover', 'boss:phase2', 'boss:phase2:start', 'boss:death', 'boss:read', 'telegraph', 'hazard:spawn',
    'hazard:end', 'player:death', 'retry', 'checkpoint', 'enter_hall', 'enter_exterior',
    'combat:hitstop', 'combat:shake', 'combat:trail', 'combat:swingEnd', 'combat:sprint', 'combat:refused', 'combat:targetDeath', 'combat:targetStagger', 'combat:targetReset', 'combat:targetStanceBreak', 'combat:respawn',
    'boss:vfx', 'boss:shake', 'boss:phase', 'boss:lift', 'boss:move_start', 'boss:move_end', 'boss:active_start', 'boss:active_end', 'boss:ai_pick', 'boss:hazard', 'boss:mark', 'boss:projectile',
    'boss:deflect', 'boss:ring', 'boss:lane', 'boss:critical_window', 'boss:intro_done', 'boss:fire_out', 'boss:dead', 'boss:phase_change', 'boss:stance_break',
  ]);

  const seen = (source, table) => (name, payload) => {
    const k = `${source}:${name}`;
    stats.seen[k] = (stats.seen[k] || 0) + 1;
    if (source === 'boss' && (name === 'sfx' || name === 'tell')) { const n = payload?.sfx || payload?.name; const how = bossRule(n, name).how; stats.bossNames[`${name}:${n}`] = how || 'unmapped'; return; }
    if (!table[name] && !SILENT.has(k) && !SILENT.has(name)) stats.unmapped[k] = (stats.unmapped[k] || 0) + 1;
  };
  const unbinds = [];
  if (events?.on) { unbinds.push(bindAudio(audio, events, { source: 'combat', map: COMBAT_MAP })); events.on('*', seen('combat', combatTable)); }
  if (boss?.on) { unbinds.push(bindAudio(audio, boss, { source: 'boss', map: BOSS_MAP, object: bossPos })); boss.on('*', (d) => seen('boss', bossTable)(d.type, d)); }
  let encBinding = null;
  if (bus?.on) { encBinding = bindAudio(audio, bus, { map: ENC_MAP, names: Object.keys(ENC_MAP), object: bossPos }); unbinds.push(encBinding); bus.on('*', seen('encounter', ENC_MAP)); }

  // ---- ambience + boss loops (per frame) -----------------------------------------------------------------------------------
  const wind = follower('sfx_w_wind_loop', { bus: 'ambience', fade: 2 });
  const draught = follower('sfx_w_wind_loop', { bus: 'ambience', fade: 2, rate: 0.6, lowpass: 480 });
  const fireLoops = new Map(); // fire -> follower
  const furnace = follower('sfx_b_furnace_loop', { refDistance: 5, fade: 1.2 });
  const breath = follower('sfx_b_breath_loop', { refDistance: 7, fade: 0.25 });
  const drag = follower('sfx_b_crawl_drag_loop', { refDistance: 6, fade: 0.3 });
  let fireT = 0, popT = 3, breathT = 6, nearFire = null, bx = null, bz = 0, speed = 0, hallAsked = false;
  const P = () => controller?.root?.position || camera.position;
  const fireLit = (f) => (f.checkpoint ? !!(encounter?.save?.kindled ?? true) : true);

  function ambientMusic() {
    if (!live()) return;
    const s = encounter?.state;
    if (!AMBIENT_STATES.has(s)) return;
    const want = G.outside ? 'mus_exterior_bed' : (s === 'postFight' || encounter?.save?.defeated ? null : 'mus_hall_drone');
    if (want === null) { if (G.musicKey !== null) { audio.music.stop({ fade: 2.5 }); G.musicKey = null; } return; }
    if (audio.music.current === want) { G.musicKey = want; return; }
    // the cue for this place is not decoded yet: let whatever plays fade rather than follow him through the gate
    if (!audio.music.has(want)) { if (audio.music.current && G.musicKey !== 'pending') { audio.music.stop({ fade: 2.5 }); G.musicKey = 'pending'; } return; }
    audio.music.play(want, { fade: 2.5 });
    G.musicKey = want;
  }

  function update(dt = 0, real = dt) {
    const d = Math.min(real || dt || 0, 0.1);
    G.time += d;
    const p = P();
    // preload the hall group when he nears the gatehouse (or has been idle long enough that it costs nothing)
    if (!hallAsked && progress.exterior.state !== 'pending' && progress.exterior.state !== 'loading') {
      const near = hall ? p.z > (hall.triggerZ ?? 50) - 45 : true;
      if (near || encounter?.retry || encounter?.save?.seenIntro || performance.now() - idleT0 > 25000) { hallAsked = true; loadGroup('hall'); }
    }
    // reverb zone, with hysteresis around the gate
    const z = world?.zone ?? 0;
    if (G.zone === null || (G.outside && z > 0.6) || (!G.outside && z < 0.4)) { G.outside = !(z > 0.6); const name = G.outside ? 'outside' : 'hall'; if (name !== G.zone) { G.zone = name; audio.setZone(name, { fade: 1.5 }); } }
    audio.update();
    if (!live()) return;
    stats.framesRunning++;
    if ((stats.framesRunning & 3) === 0) { const m = audio.meter(); if (m.peak > stats.peak) stats.peak = m.peak; if (m.rms > stats.rmsMax) stats.rmsMax = m.rms; }
    ambientMusic();

    // wind outside, a low draught in the hall
    const gust = 1 + 0.22 * Math.sin(G.time * 0.37) + 0.12 * Math.sin(G.time * 1.13 + 1.7);
    wind.set((0.7 * (1 - z) + 0.1 * z) * gust, null, null, d);
    draught.set(0.38 * z, null, null, d);

    // fires: loops on the three nearest lit ones, ember pops at the nearest
    fireT -= d;
    if (fireT <= 0) {
      fireT = 0.4;
      const near = [];
      for (const f of FIRES) { if (!fireLit(f)) continue; const dist = Math.hypot(f.pos[0] - p.x, f.pos[2] - p.z); if (dist < 32) near.push([dist, f]); }
      near.sort((a, b) => a[0] - b[0]);
      const keep = new Set(near.slice(0, 3).map((n) => n[1]));
      nearFire = near[0] || null;
      for (const f of keep) if (!fireLoops.has(f)) fireLoops.set(f, follower('sfx_w_fire_loop', { bus: 'ambience', refDistance: 2.2, rolloff: 1.6, fade: 1.0 }));
      for (const [f, l] of fireLoops) { if (keep.has(f)) l.set(0.9 * clamp(f.size || 1, 0.5, 1.4), f.pos, null, 0.4); else { l.set(0, null, null, 0.4); if (!l.playing) fireLoops.delete(f); } }
    }
    popT -= d;
    if (popT <= 0) { popT = 1.5 + Math.random() * 4; if (nearFire && nearFire[0] < 14) audio.sfx.play('sfx_w_ember_pop', { position: nearFire[1].pos, bus: 'ambience', volume: 0.5, pitchJitter: 0.12, gainJitterDb: 3, refDistance: 2.5, priority: 'ambience' }); }

    // boss: furnace at the chest follows the furnace channel, the breath loop follows an open gate at full burn,
    // the drag loop follows how fast the body is hauled across the floor
    if (boss && actor) {
      const present = actor.enabled !== false && actor.mode !== 'hidden' && actor.mode !== 'dead';
      const dist = Math.hypot(bossPos.x - p.x, bossPos.z - p.z);
      const f = clamp(boss.furnace ?? 0, 0, 1.6), open = boss.gateOpen ?? 0;
      const audible = present && dist < 60;
      furnace.set(audible ? (actor.mode === 'dormant' ? 0.3 : 1) * (0.07 + 0.4 * f) : 0, bossPos, 0.85 + 0.22 * Math.min(f, 1.4), d);
      breath.set(audible && actor.mode === 'awake' && f > 1.0 && open > 0.45 ? 0.9 * sat((f - 1.0) / 0.4) : 0, bossPos, null, d);
      const rp = boss.root?.pos;
      if (rp && dt > 0) { if (bx !== null) { const v = Math.hypot(rp.x - bx, rp.z - bz) / dt; speed += (Math.min(v, 12) - speed) * Math.min(1, dt * 6); } bx = rp.x; bz = rp.z; }
      drag.set(audible && actor.mode === 'awake' ? 0.55 * sat((speed - 0.2) / 2.2) : 0, rp || bossPos, 0.85 + 0.3 * sat(speed / 3), d);
      // a breath through the grate now and then while it is only watching him
      breathT -= d;
      if (breathT <= 0) {
        breathT = 7 + Math.random() * 6;
        const st = boss.state;
        if (audible && actor.mode === 'awake' && !audio.vo.speaking && (st?.kind !== 'move' || st.category === 'idle' || st.category === 'locomotion')) audio.sfx.play('sfx_b_vox_breath', { position: bossPos, volume: 0.45, pitchJitter: 0.06, refDistance: 6, distanceLowpass: true });
      }
    }
  }

  // ---- static check: every mapped event against the manifests ---------------------------------------------------------
  function selfTest() {
    const used = {}; // id -> [events]
    let cur = '';
    const rec = (id) => { if (id == null) return NOOP; (used[id] ||= new Set()).add(cur); return NOOP; };
    const dry = {
      time: 0, unlocked: true,
      sfx: { play: rec, loop: rec, has: () => true, stopAll() {} },
      music: { play: (id) => { rec(id); return null; }, stinger: (id) => { rec(id); return null; }, crossfadeTo: (id) => { rec(id); return 0; }, setPhase: (n) => { rec(n === 2 ? 'mus_fight_p2' : 'mus_fight_p1'); if (n === 2) rec('mus_stance_sting'); return 0; }, stop() {}, cut() {}, setLowpass() {}, has: () => true, current: null },
      vo: { say: (id) => { rec(id); return Promise.resolve({}); }, sequence: (ids) => { ids.forEach(rec); return Promise.resolve([]); }, stop() {}, speaking: false },
      duck() {}, unduck() {}, setZone() {}, stopAll() {},
    };
    const ctl = () => ({ timers: new Set(), loops: new Map(), last: new Map(), source: { x: 0, y: 1, z: 80 }, immediate: true });
    const point = { x: 0, y: 1, z: 70 };
    const eventsChecked = [], noSound = [];
    const fire = (label, rule, payloads) => {
      cur = label; eventsChecked.push(label);
      const before = Object.values(used).filter((s) => s.has(label)).length;
      for (const e of payloads) { try { run(dry, rule, e, ctl()); } catch (err) { noSound.push(`${label} (threw: ${err.message})`); } }
      return Object.values(used).filter((s) => s.has(label)).length - before;
    };
    G.dry = true;
    try {
      const bossTarget = actor?.target || {};
      const combatSamples = {
        swingActive: [{ action: 'light1' }, { action: 'heavy' }], footstep: [{ foot: 'L' }, { foot: 'R', sprint: true }], land: [{}, { hard: true }],
        hit: [{ part: 'gate', target: bossTarget, damage: 20, point }, { part: 'hand_l', target: bossTarget, damage: 80, point }, { part: 'body', target: {}, point }],
      };
      for (const [name, rule] of Object.entries(combatTable)) { if (name === 'sfx') continue; fire(`combat:${name}`, rule, combatSamples[name] || [{ point, pos: point }]); }
      for (const [name, rule] of Object.entries(COMBAT_SFX)) fire(`combat:sfx:${name}`, rule, [{ name }]);
      // boss: the names its move library really emits, plus the gait events
      const bossNames = {};
      for (const m of Object.values(boss?.moves || {})) for (const e of m.events || []) if (e.type === 'sfx' || e.type === 'tell') bossNames[`${e.type}:${e.sfx || e.name}`] = e.type;
      const bossMoveNames = Object.keys(bossNames).sort();
      const bossUnmapped = [], bossFallback = [];
      for (const k of bossMoveNames) {
        const [type, name] = k.split(/:(.*)/);
        const { rule, how } = bossRule(name, type);
        if (!rule) { bossUnmapped.push(k); continue; }
        if (how === 'fallback') bossFallback.push(k);
        fire(`boss:${k}`, type === 'tell' ? { at: 'pos', ...rule } : rule, [{ name, sfx: name, pos: point }]);
      }
      for (const [name, rule] of Object.entries(bossTable)) { if (name === 'sfx' || name === 'tell') continue; fire(`boss:${name}`, rule, [{ pos: point, strength: 0.6 }]); }
      // encounter
      const introLines = (introData.tracks || []).filter((t) => t.type === 'line').map((t) => t.id);
      const introShots = (introData.shots || []).map((s) => s.id);
      const encSamples = {
        intro_shot: introShots.map((shot) => ({ shot })), intro_music: (introData.tracks || []).filter((t) => t.name === 'intro_music').map((t) => ({ id: t.id })).concat([{}]),
        'cutscene:line': [...introLines, ...SCRIPTED_VO.filter((i) => i !== 'vo_phase2' && i !== 'vo_stance_break')].map((id) => ({ id })),
        bark: BARK_IDS.map((id) => ({ id })), fight_start: [{ phase: 1 }, { phase: 2 }], 'boss:hurt': [{ critical: true, point }], death: [{ count: 1 }],
      };
      for (const [name, rule] of Object.entries(ENC_MAP)) { const n = fire(`encounter:${name}`, rule, encSamples[name] || [{ pos: point, point, from: point }]); if (!n && !['reset', 'intro_start', 'intro_skip', 'boss_death', 'aftermath'].includes(name)) noSound.push(`encounter:${name}`); }
      // ids this module plays directly
      cur = 'ambience / boss loops';
      for (const id of ['sfx_w_wind_loop', 'sfx_w_fire_loop', 'sfx_w_ember_pop', 'sfx_b_furnace_loop', 'sfx_b_breath_loop', 'sfx_b_crawl_drag_loop', 'sfx_b_vox_breath', 'mus_exterior_bed', 'mus_hall_drone']) rec(id);
      // resolve against the manifests
      const all = audio.list(), ids = new Set(all.map((e) => e.id)), groupNames = new Set(audio.groups().keys());
      const unknown = Object.keys(used).filter((id) => !ids.has(id) && !groupNames.has(id)).map((id) => ({ id, events: [...used[id]] }));
      const unused = all.filter((e) => !used[e.id] && !used[e.group]).map((e) => e.id);
      const notDecoded = all.filter((e) => !e.buffer).map((e) => e.id);
      const shotsWithoutSweetener = introShots.filter((s) => !SHOT_SWEETENERS[s]);
      return {
        manifestSounds: all.length, referencedIds: Object.keys(used).length, eventsChecked: eventsChecked.length, unknown, unused, notDecoded, noSound,
        bossMoveNames: bossMoveNames.length, bossUnmapped, bossFallback, introLines, introShots, shotsWithoutSweetener,
        tablesUnusedByBoss: { sfx: Object.keys(BOSS_SFX).filter((n) => !bossNames[`sfx:${n}`]), tell: Object.keys(BOSS_TELLS).filter((n) => !bossNames[`tell:${n}`]) },
        used: Object.fromEntries(Object.entries(used).map(([k, v]) => [k, [...v]])),
      };
    } finally { G.dry = false; }
  }

  // ---- volume / mute panel (U; Shift+U mutes) ----------------------------------------------------------------------------------
  let panel = null, statusEl = null;
  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'audio-menu';
    panel.style.cssText = 'position:fixed;right:18px;top:18px;width:250px;padding:14px 16px 12px;background:rgba(10,12,14,0.88);border:1px solid rgba(220,200,160,0.28);border-radius:6px;color:#e9dcc0;font:13px/1.5 Georgia,serif;letter-spacing:0.05em;z-index:40;display:none';
    const row = (name, label) => `<label style="display:flex;align-items:center;gap:8px;margin:5px 0"><span style="width:70px">${label}</span><input type="range" min="0" max="150" step="1" data-bus="${name}" style="flex:1;accent-color:#c9a25a"><span data-val="${name}" style="width:30px;text-align:right;opacity:.75"></span></label>`;
    panel.innerHTML = `<div style="font-size:15px;letter-spacing:.14em;margin-bottom:6px">SOUND</div>${row('master', 'Master')}${row('music', 'Music')}${row('sfx', 'Effects')}${row('vo', 'Voice')}${row('ambience', 'Ambience')}
      <label style="display:flex;align-items:center;gap:8px;margin:8px 0 4px"><input type="checkbox" data-mute style="accent-color:#c9a25a"> Mute all <span style="opacity:.55;margin-left:auto">Shift+U</span></label>
      <div data-status style="opacity:.6;font-size:11px;margin-top:6px;white-space:pre-line"></div><div style="opacity:.5;font-size:11px;margin-top:4px">U to close</div>`;
    document.body.appendChild(panel);
    statusEl = panel.querySelector('[data-status]');
    for (const input of panel.querySelectorAll('input[type=range]')) {
      input.addEventListener('input', () => { audio.setVolume(input.dataset.bus, input.value / 100); panel.querySelector(`[data-val="${input.dataset.bus}"]`).textContent = input.value; });
      input.addEventListener('keydown', (e) => e.stopPropagation()); // arrow keys move the slider, not the knight
    }
    panel.querySelector('[data-mute]').addEventListener('change', (e) => audio.setMuted(e.target.checked));
    listeners.add(refreshPanel);
  }
  function refreshPanel() {
    if (!panel || panel.style.display === 'none') return;
    for (const input of panel.querySelectorAll('input[type=range]')) { const v = Math.round(audio.getVolume(input.dataset.bus) * 100); input.value = v; panel.querySelector(`[data-val="${input.dataset.bus}"]`).textContent = v; }
    panel.querySelector('[data-mute]').checked = audio.muted;
    const g = (n) => `${n} ${progress[n].state === 'done' ? `${progress[n].done}/${progress[n].total}` : progress[n].state}`;
    statusEl.textContent = `${live() ? 'running' : 'waiting for a key or a click'}\nloaded: ${g('essential')} · ${g('exterior')} · ${g('hall')}${progress.missing.length ? `\nmissing: ${progress.missing.length}` : ''}`;
  }
  function toggleMenu(on) {
    if (!panel) buildPanel();
    const show = on ?? panel.style.display === 'none';
    panel.style.display = show ? 'block' : 'none';
    if (show) { try { document.exitPointerLock?.(); } catch { /* not locked */ } refreshPanel(); }
    return show;
  }
  const onKey = (e) => {
    if (e.code !== MENU_KEY || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.shiftKey) { audio.setMuted(!audio.muted); refreshPanel(); } else toggleMenu();
  };
  window.addEventListener('keydown', onKey);

  const api = {
    audio, progress, update, unlock, loadAll, loadGroup, selfTest, toggleMenu, resync,
    fires: () => FIRES.filter(fireLit),
    get menuOpen() { return !!panel && panel.style.display !== 'none'; },
    get running() { return live(); },
    onProgress(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    stats() { return { ...stats, running: live(), zone: G.zone, musicKey: G.musicKey ?? null, debug: audio.debug(), voices: audio.voiceIds(), progress: JSON.parse(JSON.stringify({ ...progress, essential: { ...progress.essential, promise: undefined }, exterior: { ...progress.exterior, promise: undefined }, hall: { ...progress.hall, promise: undefined } })) }; },
    dispose() { for (const u of unbinds) u(); for (const g of gestures) window.removeEventListener(g, onGesture, true); window.removeEventListener('keydown', onKey); panel?.remove(); audio.dispose(); },
    tables: { combat: combatTable, boss: bossTable, encounter: ENC_MAP, silent: SILENT },
  };
  if (DEBUG) window.__audio = api;
  return api;
}
