// DOM overlay. Game HUD in the genre's style (vitals top-left with a delayed-damage ghost, flask count, lock-on
// reticle, target bars, a hidden boss bar, the death banner and fade) + the developer panels (controls help, live
// state, clip table), which are collapsed by default and opened with I. All styling is injected here.
import * as THREE from 'three';
import { DEATH, VITALS } from './combat/tuning.js';
import { events } from './combat/events.js';
import { DEBUG } from './build.js';

const CONTROLS = [
  ['W A S D', 'move (camera-relative)'],
  ['Shift (hold)', 'walk (running is the default)'],
  ['Space', 'roll (with a direction) / backstep'],
  ['J / LMB', 'light attack (x3: the third is the spin)'],
  ['K (hold to charge)', 'heavy attack (in the air: plunging attack; after a block: guard counter)'],
  ['L / RMB hold', 'guard (a hit in the first 170 ms is a perfect guard)'],
  ['Q / MMB', 'lock on / off'],
  ['Tab / mouse flick', 'next lock target'],
  ['R', 'drink from the flask'],
  ['F', 'jump'],
  ['Mouse / Wheel', 'camera / zoom: click the view and the game takes the mouse (Esc frees it, drag still orbits)'],
  ['E', 'interact (kindle, read) / hold to skip a cutscene'], // [encounter hook]
  ['Controller', 'L stick move (light tilt walks) · R stick camera · RB light · RT heavy · LB/LT guard · B roll · A interact · X flask · Y jump · R3 lock · d-pad switch target'],
  ['U / Shift+U', 'volume / mute'],
  ['I', 'show / hide this help'],
];
const DEBUG_CONTROLS = [
  ['O', 'encounter debug panel (state, boss move, cooldowns)'], // [encounter hook]
  ['B / Shift+B', 'combat debug overlay / skeleton'],
  ['H / Shift+H / G', 'test hit on the knight: light / heavy / knockdown'],
  ['X', 'test: kill the knight (respawns)'],
  ['T', 'reset position to the spawn'],
  ['[ / ]', 'cycle walk animation'],
  [', / .', 'cycle run animation'],
  ['M / Shift+M', 'inspect next body part / back to normal view'],
  ['V', 'wireframe overlay'],
  ['N', 'plain white model (untextured)'],
  ['C', 'cloth colliders'],
  ['1-9 / 0', 'force-play clip / release'],
  ['P', 'toggle post FX'],
  ['`', 'hide HUD'],
];

const ALL_CONTROLS = DEBUG ? [...CONTROLS, ...DEBUG_CONTROLS] : CONTROLS;

const CSS = `
:root { --serif: "Cormorant Garamond", "EB Garamond", "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif; }
#hud .dev-only { display: none; }
#hud.dev .dev-only { display: block; }
#hud.dev .panel.left { top: 92px; max-height: calc(100vh - 120px); overflow: hidden; }
#hud .vitals { position: absolute; left: 28px; top: 26px; transform: scale(var(--ui, 1)); transform-origin: 0 0; filter: drop-shadow(0 1px 2px rgba(0,0,0,.7)); }
#hud .vbar { position: relative; height: 12px; margin-bottom: 6px; background: rgba(10,8,8,.72); border: 1px solid rgba(212,196,160,.42); box-shadow: 0 0 0 1px rgba(0,0,0,.55); }
#hud .vbar > i { position: absolute; left: 0; top: 0; bottom: 0; display: block; }
#hud .vbar .ghost { background: #d9c58a; opacity: .85; }
#hud .vbar.hp .fill { background: linear-gradient(#b3271f, #7c1512); }
#hud .vbar.st { height: 9px; }
#hud .vbar.st .fill { background: linear-gradient(#5f9a4a, #3c6a30); }
#hud .vbar.st .debt { background: #5a0f0c; }
#hud .vbar.st.flash { border-color: #ff6a50; box-shadow: 0 0 6px rgba(255,90,60,.8); }
#hud .flasks { display: flex; align-items: center; gap: 6px; margin-top: 8px; font: 15px var(--serif); color: #e9dcc0; letter-spacing: .06em; }
#hud .flasks .pip { width: 9px; height: 13px; border: 1px solid rgba(233,220,192,.75); border-radius: 2px 2px 4px 4px; background: linear-gradient(#e7a23a, #b5601c); }
#hud .flasks .pip.empty { background: rgba(20,16,14,.6); border-color: rgba(233,220,192,.3); }
#hud .flasks .pip.shake { animation: hud-shake .25s; }
@keyframes hud-shake { 25% { transform: translateX(-2px); } 75% { transform: translateX(2px); } }
#hud #reticle { position: absolute; width: 22px; height: 22px; margin: -11px 0 0 -11px; border: 1px solid rgba(255,238,214,.7); border-radius: 50%; display: none; }
#hud #reticle::after { content: ""; position: absolute; left: 50%; top: 50%; width: 6px; height: 6px; margin: -3px 0 0 -3px; border-radius: 50%; background: rgba(255,238,214,.7); }
#hud .tbar { position: absolute; width: 74px; height: 5px; margin-left: -37px; background: rgba(10,8,8,.7); border: 1px solid rgba(212,196,160,.4); display: none; }
#hud .tbar > i { position: absolute; left: 0; top: 0; bottom: 0; }
#hud .tbar .ghost { background: #d9c58a; }
#hud .tbar .fill { background: #a8231c; }
#hud .dmg { position: absolute; font: 600 17px var(--serif); color: #f3e3bd; text-shadow: 0 1px 3px #000, 0 0 6px rgba(0,0,0,.8); transform: translate(-50%, -50%); will-change: transform, opacity; }
#hud .dmg.big { font-size: 23px; color: #ffcf7a; }
#hud #boss { position: absolute; left: 20%; width: 60%; bottom: 10%; display: none; opacity: 0; transition: opacity .7s; }
#hud #boss.on { opacity: 1; }
#hud #boss .name { font: calc(18px * var(--ui, 1)) var(--serif); font-variant: small-caps; letter-spacing: .08em; color: #ece4d2; text-shadow: 0 1px 4px rgba(0,0,0,.9); margin-bottom: 5px; display: flex; justify-content: space-between; }
#hud #boss .total { font-size: calc(14px * var(--ui, 1)); opacity: 0; transition: opacity .4s; }
#hud #boss .bar { position: relative; height: calc(8px * var(--ui, 1)); background: rgba(10,8,8,.75); border: 1px solid rgba(212,196,160,.42); }
#hud #boss .bar > i { position: absolute; left: 0; top: 0; bottom: 0; }
#hud #boss .ghost { background: #d9c58a; }
#hud #boss .fill { background: linear-gradient(#8f1d17, #5e100d); }
#hud #prompt { position: absolute; left: 0; right: 0; bottom: 5.5%; text-align: center; font: 19px var(--serif); letter-spacing: .12em; color: #e9dcc0; text-shadow: 0 1px 4px #000; opacity: 0; transition: opacity .4s; }
#hud .hint { position: absolute; right: 18px; bottom: 12px; font: 11px ui-monospace, Menlo, monospace; color: rgba(213,226,228,.5); }
#hud.dev .hint { display: none; }
#fade, #banner { position: fixed; left: 0; right: 0; pointer-events: none; }
#fade { top: 0; bottom: 0; background: #000; opacity: 0; z-index: 40; }
#banner { top: 39%; height: 22%; display: flex; align-items: center; justify-content: center; opacity: 0; z-index: 41; background: linear-gradient(rgba(0,0,0,0), rgba(0,0,0,.78) 22%, rgba(0,0,0,.78) 78%, rgba(0,0,0,0)); }
#banner span { font: 300 7.2vh var(--serif); letter-spacing: .34em; margin-right: -.34em; color: #8e1f18; text-shadow: 0 0 22px rgba(120,20,14,.55); white-space: nowrap; }
#banner.gold span { color: #d9c287; text-shadow: 0 0 22px rgba(217,194,135,.4); }
`;

const _v = new THREE.Vector3();

export function createHud() {
  const el = document.getElementById('hud');
  // HUD scale: the doc's pixel sizes (220 px health bar, 8 - 12 px boss bar, 22 - 26 px name) are for a 1080p frame at
  // x1.4; smaller windows scale down with the height but never below x1.1 (1440 x 810 gets x1.1: a 242 px health bar)
  const fit = () => el.style.setProperty('--ui', Math.min(Math.max(window.innerHeight / 770, 1.1), 2.2).toFixed(3));
  fit();
  window.addEventListener('resize', fit);
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  el.innerHTML = `
    <div class="vitals" id="vitals">
      <div class="vbar hp" id="v-hp"><i class="ghost"></i><i class="fill"></i></div>
      <div class="vbar st" id="v-st"><i class="fill"></i><i class="debt"></i></div>
      <div class="flasks" id="v-flasks"></div>
    </div>
    <div id="reticle"></div>
    <div id="tbars"></div>
    <div id="boss"><div class="name"><span class="n"></span><span class="total"></span></div><div class="bar"><i class="ghost"></i><i class="fill"></i></div></div>
    <div id="prompt"></div>
    <div class="hint"><kbd>I</kbd> controls${DEBUG ? ' &nbsp; <kbd>B</kbd> combat debug' : ''}</div>
    <div class="panel left dev-only">
      <h1>Blight <span>controls</span></h1>
      <table>${ALL_CONTROLS.map(([k, d]) => `<tr><td><kbd>${k}</kbd></td><td>${d}</td></tr>`).join('')}</table>
    </div>
    <div class="panel right dev-only"${DEBUG ? '' : ' style="display:none!important"'}>
      <div class="state" id="hud-state">-</div>
      <div class="row"><span>FPS</span><b id="hud-fps">-</b></div>
      <div class="row"><span>Frame CPU</span><b id="hud-ms">-</b></div>
      <div class="row"><span>Speed</span><b id="hud-speed">-</b></div>
      <div class="row"><span>Anim rate</span><b id="hud-rate">-</b></div>
      <div class="row"><span>Weights</span><b id="hud-weights">-</b></div>
      <div class="row"><span>Asset</span><b id="hud-asset">-</b></div>
      <div class="row"><span>Cloth</span><b id="hud-cloth">-</b></div>
      <div class="row"><span>Cloth stretch</span><b id="hud-stretch">-</b></div>
      <div class="row"><span>Debug</span><b id="hud-debug">-</b></div>
      <div class="clips" id="hud-clips"></div>
    </div>`;
  // full-screen layers live outside #hud so hiding the HUD (`) never hides a death fade
  const fade = document.createElement('div');
  fade.id = 'fade';
  const banner = document.createElement('div');
  banner.id = 'banner';
  banner.innerHTML = '<span></span>';
  document.body.append(fade, banner);
  const view = document.getElementById('view');

  const $ = (id) => document.getElementById(id);
  const refs = { ms: $('hud-ms'), stretch: $('hud-stretch'), state: $('hud-state'), fps: $('hud-fps'), speed: $('hud-speed'), rate: $('hud-rate'), weights: $('hud-weights'), asset: $('hud-asset'), cloth: $('hud-cloth'), debug: $('hud-debug'), clips: $('hud-clips') };
  const hp = $('v-hp');
  const st = $('v-st');
  const flasks = $('v-flasks');
  const reticle = $('reticle');
  const tbars = $('tbars');
  const prompt = $('prompt');
  const bossEl = $('boss');
  let frames = 0;
  let acc = 0;
  let fps = 0;
  let last = {};
  const set = (k, v) => {
    if (last[k] !== v) {
      refs[k].textContent = v;
      last[k] = v;
    }
  };
  const css = (node, prop, v) => {
    const key = `_${prop}`;
    if (node[key] !== v) {
      node.style[prop] = v;
      node[key] = v;
    }
  };
  let flaskKey = '';
  events.on('flaskEmpty', () => {
    for (const p of flasks.querySelectorAll('.pip')) {
      p.classList.remove('shake');
      void p.offsetWidth;
      p.classList.add('shake');
    }
  });

  // floating damage numbers (training dummies only; the boss bar shows a running total instead)
  const numbers = [];
  events.on('hit', (e) => {
    if (e.target?.bar !== 'world' || !(e.damage > 0)) return;
    const n = document.createElement('div');
    n.className = `dmg${e.charge > 0.5 || e.critical ? ' big' : ''}`;
    n.textContent = String(Math.round(e.damage));
    tbars.appendChild(n);
    numbers.push({ el: n, p: e.point.clone(), t: 0, dx: (Math.random() - 0.5) * 30 });
  });
  const targetBars = new Map(); // target -> { el, fill, ghost, g }

  // ---- boss bar (hidden until the boss stage shows it)
  const boss = {
    visible: false,
    hp: 1,
    max: 1,
    ghost: 1,
    lastHit: -1e9,
    total: 0,
    t: 0,
    show(name, hpNow = 1, max = 1) {
      bossEl.querySelector('.n').textContent = name;
      boss.hp = hpNow;
      boss.max = max;
      boss.ghost = hpNow;
      boss.total = 0;
      boss.visible = true;
      bossEl.style.display = 'block';
      requestAnimationFrame(() => bossEl.classList.add('on'));
    },
    hide() {
      boss.visible = false;
      bossEl.classList.remove('on');
      setTimeout(() => !boss.visible && (bossEl.style.display = 'none'), 800);
    },
    /** New HP value; the pale ghost segment holds 0.8 s after the last hit, then drains over 0.4 s. */
    set(hpNow) {
      if (hpNow < boss.hp) {
        boss.total += boss.hp - hpNow;
        boss.lastHit = boss.t;
      }
      boss.hp = Math.max(hpNow, 0);
      if (boss.ghost < boss.hp) boss.ghost = boss.hp;
    },
    update(dt) {
      boss.t += dt;
      if (!boss.visible) return;
      const since = boss.t - boss.lastHit;
      if (since > 0.8 && boss.ghost > boss.hp) boss.ghost = Math.max(boss.ghost - (boss.max / 0.4) * dt * Math.max((boss.ghost - boss.hp) / boss.max, 0.15), boss.hp);
      if (since > 2) boss.total = 0;
      css(bossEl.querySelector('.fill'), 'width', `${((boss.hp / boss.max) * 100).toFixed(2)}%`);
      css(bossEl.querySelector('.ghost'), 'width', `${((boss.ghost / boss.max) * 100).toFixed(2)}%`);
      const tot = bossEl.querySelector('.total');
      if (boss.total > 0) tot.textContent = String(Math.round(boss.total));
      css(tot, 'opacity', boss.total > 0 ? '1' : '0');
    },
  };

  return {
    el,
    boss,
    get fps() {
      return fps;
    },
    toggle() {
      el.classList.toggle('hidden');
    },
    /** I: the controls help and the developer panels. */
    toggleDev(on = !el.classList.contains('dev')) {
      el.classList.toggle('dev', on);
    },
    /** One line bottom centre ("Kindle"); null hides it. */
    prompt(text) {
      if (text) prompt.textContent = text;
      prompt.style.opacity = text ? 1 : 0;
    },
    /** Full-width banner in the death style; kind 'gold' = victory. Driven by the death flow, or by the boss stage. */
    banner(text, opacity, scale = 1, kind = '') {
      banner.className = kind;
      if (text !== null) banner.firstChild.textContent = text;
      css(banner, 'opacity', String(opacity));
      css(banner.firstChild, 'transform', `scale(${scale.toFixed(4)})`);
    },
    fade(opacity) {
      css(fade, 'opacity', String(opacity));
    },
    setStatic({ asset, cloth, clipInfo, rawClips }) {
      set('asset', asset);
      set('cloth', cloth);
      const rows = Object.entries(clipInfo)
        .map(([state, i]) => `<tr class="${i.source === 'native' ? 'ok' : i.source === 'missing' ? 'missing' : 'fb'}"><td>${state}</td><td>${i.clip ?? '— (no clip)'}</td></tr>`)
        .join('');
      refs.clips.innerHTML = `<table>${rows}</table><div class="raw">${rawClips.map((c, i) => `<span><kbd>${i + 1}</kbd> ${c}</span>`).join(' ')}</div>`;
    },
    update(dt, dbg, flags, perf = null, clothInfo = null) {
      frames++;
      acc += dt;
      if (acc >= 0.5) {
        fps = Math.round(frames / acc);
        frames = 0;
        acc = 0;
        set('fps', String(fps));
        if (perf) set('ms', `${perf.frameMs.toFixed(1)} ms (cloth ${perf.clothMs.toFixed(1)})`);
        if (clothInfo) set('stretch', clothInfo());
      }
      set('state', dbg.state + (dbg.oneShot && !dbg.oneShot.clip ? ' (no clip)' : ''));
      set('speed', `${dbg.speed.toFixed(2)} m/s`);
      set('rate', `x${dbg.playbackRate.toFixed(2)}`);
      set('weights', Object.entries(dbg.weights).map(([k, v]) => `${k} ${v}`).join('  ') || '-');
      set('debug', flags);
    },
    /** Game HUD. dt = real seconds. */
    updateGame(dt, { combat, controller, camera, targets }) {
      const w = window.innerWidth;
      const h = window.innerHeight;
      // ---- vitals: 220 px per 100 HP, 200 px per 100 stamina
      css(hp, 'width', `${Math.round(220 * Math.min(combat.maxHp / 100, 1 + Math.max(combat.maxHp - 100, 0) / 400))}px`); // [x5 health] 220 px for the first 100 HP, 55 px per 100 above it (500 HP = 440 px, not 1100)
      css(st, 'width', `${(combat.maxStamina / 100) * 200}px`);
      css(hp.children[1], 'width', `${((combat.hp / combat.maxHp) * 100).toFixed(2)}%`);
      css(hp.children[0], 'width', `${((combat.hpGhost / combat.maxHp) * 100).toFixed(2)}%`);
      css(st.children[0], 'width', `${((Math.max(combat.stamina, 0) / combat.maxStamina) * 100).toFixed(2)}%`);
      css(st.children[1], 'width', `${((Math.max(-combat.stamina, 0) / combat.maxStamina) * 100).toFixed(2)}%`);
      st.classList.toggle('flash', controller.clock - combat.refusedAt < 0.3);
      const fk = `${combat.flasks}/${combat.maxFlasks}`;
      if (fk !== flaskKey) {
        flaskKey = fk;
        flasks.innerHTML = Array.from({ length: combat.maxFlasks }, (_, i) => `<span class="pip${i < combat.flasks ? '' : ' empty'}"></span>`).join('') + `<span>${combat.flasks}</span>`;
      }
      // ---- lock-on reticle
      const project = (p) => {
        _v.copy(p).project(camera);
        return _v.z < 1 && _v.z > -1 ? [(_v.x * 0.5 + 0.5) * w, (-_v.y * 0.5 + 0.5) * h] : null;
      };
      const rp = combat.lock ? project(combat.lockPoint) : null;
      css(reticle, 'display', rp ? 'block' : 'none');
      if (rp) reticle.style.transform = `translate(${rp[0].toFixed(1)}px, ${rp[1].toFixed(1)}px)`;
      // ---- target bars (world space) with a ghost segment
      for (const t of targets.list) {
        if (t.bar !== 'world') continue;
        let b = targetBars.get(t);
        if (!b) {
          const n = document.createElement('div');
          n.className = 'tbar';
          n.innerHTML = '<i class="ghost"></i><i class="fill"></i>';
          tbars.appendChild(n);
          targetBars.set(t, (b = { el: n, ghost: n.children[0], fill: n.children[1], g: t.hp }));
        }
        const show = t.alive && (t.hp < t.maxHp || combat.lock === t);
        const sp = show ? project(_v.set(t.position.x, (t.height || 1.8) + 0.22, t.position.z)) : null;
        css(b.el, 'display', sp ? 'block' : 'none');
        if (b.g < t.hp) b.g = t.hp;
        if (b.g > t.hp && targets.time - t.lastHit > 0.8) b.g = Math.max(b.g - t.maxHp * 2.5 * dt, t.hp);
        if (sp) {
          b.el.style.transform = `translate(${sp[0].toFixed(1)}px, ${sp[1].toFixed(1)}px)`;
          css(b.fill, 'width', `${((t.hp / t.maxHp) * 100).toFixed(1)}%`);
          css(b.ghost, 'width', `${((b.g / t.maxHp) * 100).toFixed(1)}%`);
        }
      }
      for (let i = numbers.length - 1; i >= 0; i--) {
        const n = numbers[i];
        n.t += dt;
        const sp = project(n.p);
        if (n.t > 0.9 || !sp) {
          n.el.remove();
          numbers.splice(i, 1);
          continue;
        }
        n.el.style.transform = `translate(${(sp[0] + n.dx).toFixed(1)}px, ${(sp[1] - 26 - n.t * 46).toFixed(1)}px) translate(-50%, -50%)`;
        n.el.style.opacity = String(Math.min(1, (0.9 - n.t) / 0.3));
      }
      boss.update(dt);
      // ---- death flow: desaturate, banner, fade out, fade in (timings in tuning.js DEATH)
      const t = combat.deathT;
      if (t >= 0) {
        const D = DEATH;
        const k = t < D.resetAt ? Math.min(Math.max((t - 0.3) / 1.0, 0), 1) : 0;
        css(view, 'filter', k > 0 ? `saturate(${(1 - 0.75 * k).toFixed(3)}) brightness(${(1 - 0.3 * k).toFixed(3)})` : '');
        const bIn = Math.min(Math.max((t - D.bannerAt) / D.bannerIn, 0), 1);
        const bOut = t >= D.fadeAt ? 1 - Math.min((t - D.fadeAt) / D.fadeTime, 1) : 1;
        this.banner(D.text, t < D.resetAt ? bIn * bOut : 0, 1 + 0.05 * Math.min(Math.max((t - D.bannerAt) / (D.fadeAt + D.fadeTime - D.bannerAt), 0), 1));
        const f = t < D.fadeAt ? 0 : t < D.fadeInAt ? Math.min((t - D.fadeAt) / D.fadeTime, 1) : 1 - Math.min((t - D.fadeInAt) / D.fadeInTime, 1);
        this.fade(f);
        this._deathShown = true;
      } else if (this._deathShown) {
        this._deathShown = false;
        css(view, 'filter', '');
        this.banner(null, 0);
        this.fade(0);
      }
    },
  };
}

export function setLoading(text, isError = false) {
  const el = document.getElementById('loading');
  if (!el) return;
  if (text === null) {
    el.classList.add('done');
    return;
  }
  el.classList.remove('done');
  el.classList.toggle('error', isError);
  const label = el.querySelector('.label');
  if (label) label.textContent = text;
  else el.textContent = text;
}

/** Loading bar: fraction 0..1 (downloads fill the first 85 %, scene preparation the rest). */
export function setLoadingProgress(fraction) {
  const el = document.getElementById('loading');
  const bar = el?.querySelector('.bar i');
  if (!bar) return;
  const f = Math.min(Math.max(fraction, 0), 1);
  bar.style.transform = `scaleX(${f.toFixed(4)})`;
  const pct = el.querySelector('.pct');
  if (pct) pct.textContent = `${Math.round(f * 100)}%`;
}

export { VITALS };
