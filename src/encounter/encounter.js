// The boss encounter: one state machine from the walk up to the door to the aftermath (docs/soulslike_design.md 3,
// docs/encounter_script.md 2 - 4).
//
//   exploring -> approach (prompts at the brazier and the lintel) -> triggered (the knight crosses HALL.triggerZ; the
//   ash seal closes) -> intro (first visit: the scripted cutscene) | shortIntro (retries: 2.5 s, gameplay camera)
//   -> fight1 -> transition (at strings.phase2Threshold of its health) -> fight2 -> victory -> postFight
//   fight1 / transition / fight2 -> playerDeath -> (banner, fade: combat's death flow) -> exploring with `retry` set
//
// "Seen the intro", "defeated" and "kindled" persist in localStorage. window.__encounter is the test / debug handle:
//   state, snapshot(), skip(), forcePhase(2), killBoss(), reset({ forget }), setEnabled(bool), bus, actor, boss, ai,
//   damage, cutscene, difficulty.   URL: ?encounter=0 (off), ?fresh=1 (forget the save), ?difficulty=0.5..2
// Everything other systems need is announced on the bus (src/encounter/bus.js lists the events).
import * as THREE from 'three';
import { DEBUG, urlParams } from '../build.js';
import { bus } from './bus.js';
import { Cutscene } from './cutscene.js';
import { createEncounterHud } from './encounterHud.js';
import { createBossActor, findMove, BOSS_TUNING } from './bossActor.js';
import { BossAI, AI_TUNING } from './bossAI.js';
import { createDamage } from './damage.js';
import introData from './intro.json';
import retryData from './retry.json';
import strings from './strings.json';
import { events as combatEvents } from '../combat/events.js';
import { DEATH } from '../combat/tuning.js';

const SAVE_KEY = 'blight.encounter.v1';
const VICTORY = { slowmo: { scale: 0.35, from: 0.3, time: 1.2 }, firstLine: 6.6, lineGap: 1.2, barOff: 1.0, bannerIn: 1.2, bannerHold: 3.0, bannerOut: 1.0, sealAfter: 1.0, rewardHold: 4.0, bannerMin: 5.5 };
const BARK = { gap: 12, max: 2, tauntDist: 14, tauntAfter: 4, quiet: 6 };
const _v = new THREE.Vector3();

// seenIntro and defeated last for the page session only: every fresh load plays the full intro and brings the boss back
function loadSave() { try { return { kindled: false, deaths: 0, ...(JSON.parse(localStorage.getItem(SAVE_KEY) || '{}')), seenIntro: false, defeated: false }; } catch { return { seenIntro: false, defeated: false, kindled: false, deaths: 0 }; } }
function storeSave(s) { try { localStorage.setItem(SAVE_KEY, JSON.stringify(s)); } catch { /* private mode: the session still works */ } }

export async function createEncounter({ scene, camera, world, hall, controller, combat, targets, cameraRig, hud, post, knight, toggles, base = '/' }) {
  const params = urlParams();
  if (params.get('fresh') === '1') { try { localStorage.removeItem(SAVE_KEY); } catch { /* ignore */ } }
  const save = loadSave();
  const deathText0 = DEATH.text;
  const hudX = createEncounterHud({ hud });
  // recorded line lengths: the manifest wins over what was baked into strings.json at build time
  const lines = { ...strings.lines };
  fetch(`${base}audio/vo/manifest.json`).then((r) => (r.ok ? r.json() : null)).then((m) => {
    for (const l of Array.isArray(m) ? m : m?.lines || []) lines[l.id] = { text: l.text, duration: l.duration_s, speechEnd: l.speech_end_s ?? l.duration_s, shoutAt: l.shout_at_s ?? null };
  }).catch(() => {});

  const actor = await createBossActor({ scene, base, world, hall, targets, combat, controller, bus, name: strings.barName });
  const boss = actor.boss;
  const E = {
    state: 'exploring', enabled: params.get('encounter') !== '0', ready: true, retry: false, timeScale: 1,
    difficulty: Math.min(Math.max(parseFloat(params.get('difficulty') || '1') || 1, 0.25), 2),
    deaths: 0, attempt: 0, fightTime: 0, stateTime: 0, phase: 1, save, strings, bus, actor, boss, hudX, lines,
    history: [], // state changes (tests)
  };
  const ai = new BossAI({ actor, world, hall, bus, controller, combat, difficulty: E.difficulty });
  const damage = createDamage({ scene, actor, combat, controller, cameraRig, world, hall, bus, getDifficulty: () => E.difficulty });
  E.ai = ai; E.damage = damage;
  Object.defineProperty(E, 'difficulty', { get: () => ai.difficulty, set: (v) => { ai.difficulty = v; } });

  const setState = (to) => { if (to === E.state) return; const from = E.state; E.state = to; E.stateTime = 0; E.history.push({ to, t: +(performance.now() / 1000).toFixed(2) }); if (E.history.length > 60) E.history.shift(); bus.emit('encounter:state', { from, to }); };
  const P = () => controller.root.position;
  const inFight = () => E.state === 'fight1' || E.state === 'fight2' || E.state === 'transition';

  // ---- knight autopilot (the walk-in) ------------------------------------------------------------------------------
  let walk = null, walkToggle0 = false;
  const walkTo = (x, z, speed = 'walk') => { if (!walk) walkToggle0 = controller.walkToggle; walk = { x, z, t: 0 }; controller.walkToggle = speed !== 'run'; };
  const stopWalk = () => { if (walk) controller.walkToggle = walkToggle0; walk = null; controller.autoDir = null; };
  const updateWalk = (dt) => {
    if (!walk) return;
    walk.t += dt;
    const p = P(), dx = walk.x - p.x, dz = walk.z - p.z, d = Math.hypot(dx, dz);
    if (d < 0.18 || walk.t > 6 || controller.dead) { stopWalk(); return; }
    controller.autoDir = (controller.autoDir || new THREE.Vector3()).set(dx / d, 0, dz / d);
  };

  // ---- named points for the cutscene camera ------------------------------------------------------------------------------
  const point = (name, out) => {
    switch (name) {
      case 'boss_head': return boss.rig.seg.head ? out.copy(boss.rig.seg.head.position) : out.copy(boss.pose.rib.pos);
      case 'boss_gate': return out.copy(boss.pose.gate);
      case 'boss_core': return out.copy(boss.pose.rib.pos);
      case 'boss_hand_l': return out.copy(boss.pose.limb.hand_l);
      case 'boss_hand_r': return out.copy(boss.pose.limb.hand_r);
      case 'boss_root': return out.copy(boss.root.pos);
      case 'knight': return out.copy(P()).setY(P().y + 1.0);
      default: {
        if (name.startsWith('graft:')) { // a part grafted on the body (rig.json "grafts"), e.g. graft:helm_a_70
          const g = (boss.rig.data?.grafts || boss.data?.grafts || graftList || []).find((x) => x.id === name.slice(6));
          const seg = g && boss.rig.seg[g.seg];
          if (seg) { seg.updateWorldMatrix(true, false); return seg.localToWorld(out.set((g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2, (g.a[2] + g.b[2]) / 2)); }
          return out.copy(boss.pose.rib.pos);
        }
        return out.copy(actor.rest);
      }
    }
  };
  let graftList = null;
  fetch(`${import.meta.env.BASE_URL}boss/rig.json`).then((r) => r.json()).then((d) => { graftList = d.grafts || []; }).catch(() => {});

  // ---- the fight ---------------------------------------------------------------------------------------------------------
  const vig0 = post?.finish?.uniforms?.vignette ? post.finish.uniforms.vignette.value : null;
  let barShown = false;
  const showBar = () => { if (barShown) return; barShown = true; hud.boss.show(strings.barName, actor.target.hp, actor.target.maxHp); hudX.phase(E.phase); };
  const hideBar = () => { if (!barShown) return; barShown = false; hud.boss.hide(); };
  const lockOn = () => {
    if (!actor.target.alive || controller.dead) return;
    if (combat.lock !== actor.target) combat._setLock(actor.target);
    cameraRig.lockPoint = combat.lockPoint; cameraRig.lockPos = actor.target.position; cameraRig.lockScale = 1;
    cameraRig.update(0, P(), true);
  };
  function startFight({ opener = true } = {}) {
    if (inFight()) return;
    stopWalk();
    controller.frozen = false;
    E.attempt++; E.fightTime = 0; E.phase = actor.target.hp / actor.target.maxHp <= strings.phase2Threshold ? 2 : 1;
    if (actor.mode !== 'awake') actor.setAwake();
    actor.mode = 'awake';
    world.setSealed(true); world.collision?.setSeal?.(true);
    DEATH.text = strings.deathBanner;
    damage.enabled = true;
    showBar();
    ai.start({ phase: E.phase, opener });
    bark.reset();
    setState(E.phase === 2 ? 'fight2' : 'fight1');
    hudX.phase(E.phase);
    knight.checkpoint = checkpoint();
    bus.emit('boss:fight', { phase: E.phase, attempt: E.attempt });
    bus.emit('fight_start', { phase: E.phase });
  }
  const checkpoint = () => ({ pos: [...hall.checkpoint.spawn], yaw: hall.checkpoint.yaw || 0, cameraYaw: Math.PI, cameraPitch: 0.1 });

  // ---- cutscenes ---------------------------------------------------------------------------------------------------------
  const cutscene = new Cutscene({
    camera, hudX, bus, lines,
    hooks: {
      origin: (out) => out.copy(actor.rest),
      point,
      seal: (on) => { world.setSealed(on); world.collision?.setSeal?.(on); bus.emit('seal_close', { pos: new THREE.Vector3(hall.seal.pos[0], 1.5, hall.seal.pos[2]) }); },
      knight: (tr) => { if (tr.walkTo) walkTo(tr.walkTo[0], Math.max(tr.walkTo[1], P().z), tr.speed); },
      leadOf: (tr) => {
        if (tr.role === 'slam') { const m = findMove(boss, 'slam', { side: 'r' }); return m ? (m.windup ?? 1000) / 1000 : 0; }
        if (tr.role === 'wake') { const m = findMove(boss, 'wake'); return m && tr.endAt != null ? -Math.max(0, tr.endAt - m.total / 1000 - tr.t) : 0; }
        return 0;
      },
      boss: (tr, t) => {
        if (tr.role === 'wake') {
          const m = findMove(boss, 'wake');
          actor.mode = 'awake';
          if (m) { const start = tr.endAt != null ? tr.endAt - m.total / 1000 : t; boss.playMove(m.name, { startMs: Math.max(0, (t - start) * 1000) }); } else actor.setAwake();
          bus.emit('boss:wake', {});
        } else if (tr.role === 'slam') { const m = findMove(boss, 'slam', { side: 'r' }); if (m && boss.state.kind !== 'move') boss.playMove(m.name); }
        else if (tr.role === 'notice') { const m = findMove(boss, 'notice'); if (m && boss.state.kind !== 'move') boss.playMove(m.name); }
      },
      shake: () => {},
      bossBar: showBar,
      title: () => hudX.titleCard(strings.title, strings.epithet, 0),
      titleOpacity: (o) => hudX.titleCard(null, null, o),
      event: (name, payload) => { if (name === 'fight_start') startFight(); else bus.emit(name, payload); },
      handback: () => lockOn(),
      vignette: (v) => { if (vig0 != null) post.finish.uniforms.vignette.value = v == null ? vig0 : v; },
      endState: (snap, skipped) => {
        if (snap.sealed) { world.setSealed(true, { instant: skipped }); world.collision?.setSeal?.(true); }
        if (skipped) {
          stopWalk();
          if (snap.knight) { toggles.teleport(snap.knight[0], snap.knight[2]); controller.yaw = 0; }
          boss.stopMove?.();
          actor.setAwake();
        }
        save.seenIntro = true; storeSave(save);
        if (!inFight()) startFight();
        lockOn();
      },
    },
  });
  E.cutscene = cutscene;

  function trigger() {
    setState('triggered');
    controller.frozen = true;
    if (!save.kindled) kindle(true);
    knight.checkpoint = checkpoint();
    bus.emit('encounter:trigger', { retry: E.retry || save.seenIntro });
    if (combat.lock && combat.lock !== actor.target) combat.unlock('encounter');
    if (save.seenIntro || E.retry) {
      bus.emit('seal_pass', {});
      actor.resetVitals();
      if (actor.mode !== 'awake' || boss.state.kind === 'move') actor.setAwake();
      setState('shortIntro');
      cutscene.play(retryData);
    } else {
      setState('intro');
      cutscene.play(introData);
    }
  }

  // ---- barks (script 3: one per 12 s, never over a wind-up, each at most twice per attempt) ---------------------------------
  const bark = {
    last: -1e9, counts: {}, quiet: 0, hummed: false,
    reset() { bark.last = E.fightTime; bark.counts = {}; bark.quiet = 0; bark.hummed = false; },
    say(id) {
      if (!inFight() || E.fightTime - bark.last < BARK.gap || (bark.counts[id] || 0) >= BARK.max) return false;
      const st = boss.state; const m = st.kind === 'move' ? boss.moves[st.move] : null;
      if (m && m.windup != null && st.t < m.windup) return false;
      bark.last = E.fightTime; bark.counts[id] = (bark.counts[id] || 0) + 1;
      const l = lines[id] || {};
      if (l.text) hudX.subtitle(l.text, (l.speechEnd ?? 2.5) + 0.3);
      bus.emit('bark', { id, text: l.text || '' });
      return true;
    },
  };
  E.bark = bark;
  bus.on('boss:hit', (e) => { bark.quiet = 0; if ((e.result === 'hit') && e.damage >= 28) bark.say('vo_bark_hit'); });
  bus.on('boss:hurt', (e) => { bark.quiet = 0; if (e.critical || e.charge >= 1) bark.say('vo_bark_hurt'); });
  bus.on('boss:read', (e) => { if (e.kind === 'heal') bark.say('vo_bark_heal'); });
  bus.on('boss:grab', () => bark.say('vo_bark_grab'));

  // ---- combat bus ------------------------------------------------------------------------------------------------------------
  combatEvents.on('roll', () => ai.onRoll());
  combatEvents.on('death', () => {
    if (!inFight()) return;
    E.deaths++; save.deaths = (save.deaths || 0) + 1; storeSave(save);
    ai.stop();
    setState('playerDeath');
    bus.emit('player:death', { count: E.deaths, by: damage.lastHitBy });
    bus.emit('death', { count: E.deaths });
    const id = E.deaths % 2 ? 'vo_player_death_1' : 'vo_player_death_2';
    const l = lines[id]; deathLine = l?.text ? { at: 1.6, id, text: l.text, dur: (l.speechEnd ?? 2.5) + 0.3 } : null;
  });
  let deathLine = null;
  combatEvents.on('respawn', () => {
    if (E.state !== 'playerDeath') return;
    resetFight();
    E.retry = true;
    bus.emit('reset', {});
    bus.emit('retry', { count: E.deaths });
  });
  function resetFight() {
    ai.stop(); ai.suspended = false;
    damage.enabled = false; damage.clear();
    actor.resetVitals();
    if (save.seenIntro || E.retry || E.state === 'playerDeath') actor.setAwake(); else actor.setDormant();
    world.resetPiers?.();
    // the seal stays as a curtain he can walk back through (design 3.1.5)
    world.setSealed(true, { instant: true }); world.collision?.setSeal?.(false);
    hideBar(); hudX.subtitle(null); hudX.phase(1);
    E.phase = 1; E.timeScale = 1; transition = null; victory = null;
    DEATH.text = deathText0;
    controller.frozen = false;
    setState('exploring');
  }
  actor.onDeath = () => {
    if (E.state === 'victory' || E.state === 'postFight') return;
    ai.stop(); ai.suspended = true;
    damage.enabled = false; damage.clear();
    boss.stopMove?.();
    const m = findMove(boss, 'death');
    if (m) boss.playMove(m.name);
    actor.mode = 'dead';
    hud.boss.set(0);
    if (combat.lock === actor.target) combat.unlock('targetDeath');
    // the three dying lines, in order, then the banner
    let t = Math.max(VICTORY.firstLine, m ? 0 : 2);
    const q = [];
    for (const id of ['vo_death_1', 'vo_death_2', 'vo_death_3']) { const l = lines[id]; if (!l) continue; q.push({ at: t, id, text: l.text, dur: (l.speechEnd ?? l.duration) + 0.3 }); t += (l.duration ?? 5) + VICTORY.lineGap; }
    victory = { t: 0, lines: q, bannerAt: Math.max(VICTORY.bannerMin, q.length ? q[q.length - 1].at + q[q.length - 1].dur + 0.8 : VICTORY.bannerMin), stage: 0 };
    setState('victory');
    bus.emit('boss:death', {});
    bus.emit('boss_death', { pos: boss.root.pos.clone(), linesAt: VICTORY.firstLine });
  };

  let transition = null, victory = null;
  function updateFight(dt, real) {
    E.fightTime += dt;
    const t = actor.target;
    hud.boss.set(t.hp);
    // barks that depend on time
    bark.quiet += dt;
    if (ai.farT > BARK.tauntAfter && boss.targetDist > BARK.tauntDist) bark.say('vo_bark_taunt');
    else if (bark.quiet > BARK.quiet && !bark.hummed && E.fightTime > 20) { if (bark.say('vo_bark_hum')) bark.hummed = true; }
    // ---- phase change ---------------------------------------------------------------------------------------------------
    if (E.state === 'fight1' && t.alive && t.hp / t.maxHp <= strings.phase2Threshold) {
      setState('transition');
      transition = { stage: 0, t: 0 };
      ai.suspended = true; ai.queue.length = 0;
    }
    if (E.state === 'transition' && transition) {
      const T = transition, st = boss.state;
      T.t += dt;
      const busy = st.kind === 'move' && st.category !== 'idle' && st.category !== 'locomotion';
      if (T.stage === 0 && (!busy || T.t > 8) && !actor.kneeling) {
        // the move in progress has finished: stagger, then the roar
        boss.setBehaviour('hold');
        const s = findMove(boss, 'stagger');
        if (s) boss.playMove(s.name);
        T.stage = 1; T.until = T.t + (s ? s.total / 1000 : 0.8);
        actor.armour = BOSS_TUNING.transitionArmour;
        bus.emit('boss:stagger', { kind: 'phase' });
      } else if (T.stage === 1 && T.t >= T.until) {
        const m = findMove(boss, 'phase');
        T.move = m ? m.name : null;
        if (m) boss.playMove(m.name);
        T.stage = 2; T.until = T.t + (m ? m.total / 1000 : 2);
        E.phase = 2; hudX.phase(2); ai.setPhase(2);
        const l = lines.vo_phase2; if (l?.text) hudX.subtitle(l.text, (l.speechEnd ?? 3) + 0.3);
        bus.emit('boss:phase2', { hp: t.hp });
        bus.emit('phase2', { pos: boss.root.pos.clone() });
      } else if (T.stage === 2 && (T.t >= T.until || (T.move && boss.state.move !== T.move && T.t > T.until - 3))) {
        actor.armour = 1;
        transition = null;
        ai.suspended = false; ai.idleUntil = ai.time + 0.3;
        setState('fight2');
        bus.emit('boss:phase2:start', {});
      }
    }
  }
  boss.on('phase_change', () => { actor.armour = 1; });
  boss.on('active_start', (e) => { if (transition && e.move === transition.move) actor.armour = 1; });

  function updateVictory(real) {
    const V = victory; if (!V) return;
    const t0 = V.t; V.t += real; const t = V.t;
    const S = VICTORY.slowmo;
    E.timeScale = t < S.from ? 1 : t < S.from + S.time ? S.scale : 1;
    if (t0 < VICTORY.barOff && t >= VICTORY.barOff) hideBar();
    for (const l of V.lines) if (t0 < l.at && t >= l.at) { hudX.subtitle(l.text, l.dur); bus.emit('cutscene:line', { id: l.id, text: l.text, start: l.at, end: l.at + l.dur }); }
    const b = t - V.bannerAt;
    if (t0 < V.bannerAt && t >= V.bannerAt) { bus.emit('victory', {}); }
    if (b >= 0) {
      const o = b < VICTORY.bannerIn ? b / VICTORY.bannerIn : b < VICTORY.bannerIn + VICTORY.bannerHold ? 1 : Math.max(0, 1 - (b - VICTORY.bannerIn - VICTORY.bannerHold) / VICTORY.bannerOut);
      hud.banner(strings.victoryBanner, o, 1 + 0.05 * Math.min(b / (VICTORY.bannerIn + VICTORY.bannerHold + VICTORY.bannerOut), 1), 'gold');
      if (V.stage < 1 && b >= VICTORY.sealAfter) { V.stage = 1; world.setSealed(false); world.collision?.setSeal?.(false); hudX.reward(strings.reward, true); bus.emit('victory:reward', { text: strings.reward }); }
      if (V.stage < 2 && b >= VICTORY.sealAfter + VICTORY.rewardHold) { V.stage = 2; hudX.reward(null, false); }
      if (b >= VICTORY.bannerIn + VICTORY.bannerHold + VICTORY.bannerOut + 0.5 && V.stage >= 2) {
        hud.banner(null, 0);
        victory = null; E.timeScale = 1;
        save.defeated = true; storeSave(save);
        DEATH.text = deathText0;
        setState('postFight');
        bus.emit('aftermath', {});
      }
    }
  }

  // ---- checkpoint + prompts ----------------------------------------------------------------------------------------------
  function kindle(silent = false) {
    save.kindled = true; storeSave(save);
    world.setCheckpointLit?.(true);
    knight.checkpoint = checkpoint();
    bus.emit('checkpoint', { pos: new THREE.Vector3(...hall.checkpoint.pos) });
    if (!silent) bus.emit('brazier', { pos: new THREE.Vector3(hall.checkpoint.pos[0], 1, hall.checkpoint.pos[2]) });
  }
  let promptNow = null, readUntil = -1, clock = 0, zoneIn = null;
  const setPrompt = (text) => { if (text === promptNow) return; promptNow = text; hud.prompt(text ? `E   ${text}` : null); };
  function interact() {
    if (promptNow === strings.promptKindle) kindle();
    else if (promptNow === strings.promptPass && !save.defeated && actor.target.alive && !controller.dead) {
      // E at the ash curtain on a retry: step through it and start the fight
      const kp = knight.root.position;
      toggles.teleport?.(kp.x, hall.triggerZ + 0.3);
      setPrompt(null); trigger();
    }
    else if (promptNow === strings.promptRead) { hudX.inscription(strings.inscription, strings.inscriptionScratch, true); readUntil = clock + 7; bus.emit('inscription', {}); }
  }
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.code === 'KeyE') { if (cutscene.active) cutscene.setSkipHeld(true); else interact(); }
    else if (DEBUG && e.code === 'KeyO') hudX.toggleDebug();
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'KeyE') cutscene.setSkipHeld(false); });
  window.addEventListener('blur', () => cutscene.setSkipHeld(false));

  // body collision: the knight cannot walk through the ribcage or the haunch
  const collide0 = controller.collide;
  controller.collide = (p) => { const a = collide0 ? collide0(p) : false; const b = actor.resolveBody(p, world.collision?.radius ?? 0.38); return a || b; };

  // ---- initial placement ------------------------------------------------------------------------------------------------------
  if (!save.kindled) world.setCheckpointLit?.(false); else knight.checkpoint = checkpoint();
  if (save.defeated) { actor.setDead(); setState('postFight'); }
  else if (save.seenIntro) { actor.setAwake(); E.retry = true; world.setSealed(true, { instant: true }); world.collision?.setSeal?.(false); }
  else actor.setDormant();
  if (!E.enabled) { actor.setEnabled(false); setState('disabled'); }

  let prevZ = P().z;
  E.update = (dt, real) => {
    clock += real; E.stateTime += real;
    const p = P();
    hudX.update(real);
    updateWalk(dt);
    if (E.state === 'disabled') { prevZ = p.z; return; }
    cutscene.update(real);
    actor.update(dt, p);
    ai.update(dt);
    damage.update(dt);
    switch (E.state) {
      case 'exploring':
      case 'approach': {
        // zone events for the audio pass
        const zin = world.zone > 0.5; if (zin !== zoneIn) { zoneIn = zin; bus.emit(zin ? 'enter_hall' : 'enter_exterior', {}); }
        const cp = hall.checkpoint, nearCp = Math.hypot(p.x - cp.pos[0], p.z - cp.pos[2]) < cp.radius;
        const atDoor = Math.abs(p.x) < 2.4 && p.z > 44.6 && p.z < hall.triggerZ - 0.6;
        if (atDoor && E.state === 'exploring') setState('approach'); else if (!atDoor && E.state === 'approach') setState('exploring');
        setPrompt(controller.dead ? null : nearCp && !save.kindled ? strings.promptKindle : atDoor ? (E.retry && !save.defeated ? strings.promptPass : strings.promptRead) : null);
        if (readUntil >= 0 && (clock > readUntil || !atDoor)) { readUntil = -1; hudX.inscription(null, null, false); }
        // the trigger line: crossed on foot (a teleport across it does not count), boss alive
        if (!save.defeated && actor.target.alive && !controller.dead && prevZ < hall.triggerZ && p.z >= hall.triggerZ && p.z - prevZ < 0.6 && Math.abs(p.x) < hall.seal.halfWidth + 2) { setPrompt(null); hudX.inscription(null, null, false); readUntil = -1; trigger(); }
        break;
      }
      case 'fight1': case 'fight2': case 'transition': updateFight(dt, real); break;
      case 'playerDeath':
        hud.boss.set(actor.target.hp);
        if (deathLine && E.stateTime >= deathLine.at) { hudX.subtitle(deathLine.text, deathLine.dur); bus.emit('cutscene:line', { id: deathLine.id, text: deathLine.text, start: deathLine.at, end: deathLine.at + deathLine.dur }); deathLine = null; }
        break;
      case 'victory': updateVictory(real); break;
      default: break;
    }
    prevZ = p.z;
    if (hudX.debugVisible) {
      const t = actor.target, st = boss.state, d = ai.describe();
      hudX.debugText([
        `encounter  ${E.state}  ${E.stateTime.toFixed(1)} s   attempt ${E.attempt}  deaths ${E.deaths}  x${ai.difficulty}`,
        `boss  hp ${t.hp.toFixed(0)}/${t.maxHp}  stance ${t.stance.toFixed(0)}/${t.maxStance}${actor.kneeling ? '  KNEELING' : ''}  phase ${E.phase}  armour ${actor.armour}`,
        `move  ${st.kind === 'move' ? `${st.move} [${st.phase}] ${(st.t / 1000).toFixed(2)}/${(st.total / 1000).toFixed(2)}` : `${st.kind} (${boss.behaviour}/${boss.tierName})`}`,
        `band  ${boss.band}  dist ${boss.targetDist.toFixed(1)} m   next in ${d.idleIn.toFixed(1)} s${d.suspended ? '  (suspended)' : ''}`,
        `cd    ${d.cooldowns || '-'}`,
        `last  ${d.last || '-'}`,
        `hits  taken ${damage.stats.hits} (${damage.stats.damage.toFixed(0)} hp)  blocked ${damage.stats.blocked}  parried ${damage.stats.parried}  dodged ${damage.stats.dodged}`,
        `last hit by ${damage.lastHitBy ? `${damage.lastHitBy.move}/${damage.lastHitBy.hit}` : '-'}   cutscene ${cutscene.active ? `${cutscene.shot?.id} ${cutscene.time.toFixed(1)}` : 'off'}`,
      ].join('\n'));
    }
  };
  /** after the gameplay camera rig has updated: the cutscene camera, or the hand-back blend */
  E.applyCamera = (dt) => cutscene.apply(dt);

  // ---- test / debug handle ---------------------------------------------------------------------------------------------------
  E.skip = () => cutscene.skip(true);
  E.forcePhase = (n = 2) => {
    const t = actor.target;
    if (n >= 2 && inFight() && E.phase < 2) { t.hp = Math.min(t.hp, Math.floor(t.maxHp * strings.phase2Threshold)); t.lastHit = targets.time; return true; }
    return false;
  };
  E.killBoss = () => { const t = actor.target; if (!t.alive || !inFight()) return false; targets.damage(t, { damage: t.hp + 1, stance: 0, action: 'debug', point: boss.pose.rib.pos.clone(), dir: new THREE.Vector3(0, 0, 1) }); return true; };
  E.reset = ({ forget = false } = {}) => {
    if (cutscene.active) { cutscene.active = false; cutscene.ownsCamera = false; cutscene._title = null; }
    hudX.reset(); stopWalk(); hud.banner(null, 0);
    if (post?.finish?.uniforms?.vignette && vig0 != null) post.finish.uniforms.vignette.value = vig0;
    if (forget) { save.seenIntro = false; save.defeated = false; save.kindled = false; save.deaths = 0; storeSave(save); E.retry = false; E.deaths = 0; }
    const st = E.state; E.state = 'reset';
    actor.setEnabled(true); E.enabled = true;
    resetFight();
    if (forget) { actor.setDormant(); world.setSealed(false, { instant: true }); world.collision?.setSeal?.(false); }
    damage.stats = Object.assign(damage.stats, { hits: 0, blocked: 0, parried: 0, dodged: 0, damage: 0, hazardHits: 0 });
    prevZ = P().z;
    return st;
  };
  E.setEnabled = (on) => {
    if (on === E.enabled) return;
    if (!on) { E.reset(); world.setSealed(false, { instant: true }); world.collision?.setSeal?.(false); actor.setEnabled(false); E.enabled = false; setState('disabled'); setPrompt(null); }
    else { E.enabled = true; actor.setEnabled(true); setState('exploring'); }
  };
  E.snapshot = () => {
    const t = actor.target, st = boss.state;
    const fin = (v) => Number.isFinite(v);
    return {
      state: E.state, stateTime: +E.stateTime.toFixed(2), phase: E.phase, retry: E.retry, deaths: E.deaths, attempt: E.attempt, fightTime: +E.fightTime.toFixed(1),
      boss: { hp: +t.hp.toFixed(1), maxHp: t.maxHp, stance: +t.stance.toFixed(1), alive: t.alive, mode: actor.mode, kneeling: actor.kneeling, move: st.move, movePhase: st.phase, kind: st.kind, band: boss.band, dist: +boss.targetDist.toFixed(2), pos: [+boss.root.pos.x.toFixed(2), +boss.root.pos.z.toFixed(2)], yaw: +boss.root.yaw.toFixed(2), attacks: boss.shapes.attacks.length },
      finite: fin(boss.root.pos.x) && fin(boss.root.pos.z) && fin(boss.root.yaw) && fin(t.hp) && fin(boss.pose.rib.pos.y) && fin(camera.position.x + camera.position.y + camera.position.z) && fin(P().x + P().z),
      cutscene: { active: cutscene.active, time: +cutscene.time.toFixed(2), shot: cutscene.shot?.id ?? null, owns: cutscene.ownsCamera, canSkip: cutscene.canSkip },
      sealed: !!world.sealed, bar: barShown, timeScale: E.timeScale, save: { ...save }, damage: { ...damage.stats, lastHitBy: damage.lastHitBy }, ai: ai.describe(), piersBroken: world.brokenPiers ? [...world.brokenPiers] : [],
      metrics: actor.metrics, violations: ai.violations.length,
    };
  };
  if (DEBUG) window.__encounter = E;
  return E;
}
