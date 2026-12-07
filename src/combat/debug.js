// Combat debug overlay (key B): state and frame data of the running action as text + a timeline, the swept blade
// capsule, the knight's hurt capsule (cyan inside i-frames, blue behind a counting guard) and every target capsule.
import * as THREE from 'three';
import { ACTIONS, WEAPON, INPUT } from './tuning.js';
import { events } from './events.js';

const UP = new THREE.Vector3(0, 1, 0);
const _d = new THREE.Vector3();
const _q = new THREE.Quaternion();

function wireCapsule(scene) {
  const mat = new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9, fog: false, toneMapped: false });
  const g = new THREE.Group();
  const cyl = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CylinderGeometry(1, 1, 1, 10, 1, true)), mat);
  const s0 = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.SphereGeometry(1, 8, 4)), mat);
  const s1 = s0.clone();
  g.add(cyl, s0, s1);
  g.renderOrder = 999;
  g.traverse((o) => {
    o.frustumCulled = false;
    o.userData.noAO = true;
    o.renderOrder = 999;
  });
  scene.add(g);
  return {
    g,
    set(a, b, r, color) {
      g.visible = true;
      mat.color.setHex(color);
      _d.subVectors(b, a);
      const len = _d.length();
      g.position.copy(a).addScaledVector(_d, 0.5);
      if (len > 1e-5) g.quaternion.copy(_q.setFromUnitVectors(UP, _d.divideScalar(len)));
      cyl.scale.set(r, Math.max(len, 1e-4), r);
      s0.scale.setScalar(r);
      s1.scale.setScalar(r);
      s0.position.set(0, len / 2, 0);
      s1.position.set(0, -len / 2, 0);
    },
  };
}

export function createCombatDebug({ scene, controller, combat, targets }) {
  const el = document.createElement('div');
  el.id = 'combat-debug';
  el.style.cssText = 'position:fixed;left:14px;bottom:14px;min-width:430px;padding:10px 12px;background:rgba(6,10,12,.78);border:1px solid rgba(160,200,210,.25);border-radius:6px;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#cfe0e4;pointer-events:none;z-index:30;display:none;white-space:pre';
  el.innerHTML = '<div id="cd-text"></div><div id="cd-bar" style="position:relative;height:14px;margin-top:6px;background:#1c262b;border-radius:2px;overflow:hidden"></div><div id="cd-legend" style="margin-top:4px;color:#7fa3ab">startup <span style="color:#d9b34a">■</span> active <span style="color:#e2573f">■</span> recovery <span style="color:#3d5964">■</span> i-frames <span style="color:#49c6d8">■</span> | marks: A attack R roll M move</div><div id="cd-log" style="margin-top:6px;color:#93aab0"></div>';
  document.body.appendChild(el);
  const text = el.querySelector('#cd-text');
  const bar = el.querySelector('#cd-bar');
  const logEl = el.querySelector('#cd-log');
  let enabled = false;
  let barFor = null;
  let cursor = null;
  const pool = [];
  let used = 0;
  const cap = (a, b, r, color) => {
    if (used >= pool.length) pool.push(wireCapsule(scene));
    pool[used++].set(a, b, r, color);
  };
  const buildBar = (def) => {
    const total = Math.min(def.end, 2400);
    const seg = (from, to, color, top = 0, h = 14) => `<div style="position:absolute;left:${(from / total) * 100}%;width:${(Math.max(to - from, 2) / total) * 100}%;top:${top}px;height:${h}px;background:${color}"></div>`;
    const mark = (at, label) => (at <= total ? `<div style="position:absolute;left:${(at / total) * 100}%;top:0;height:14px;border-left:1px solid #fff;color:#fff;font-size:8px;line-height:9px;padding-left:1px">${label}</div>` : '');
    let html = seg(0, total, '#3d5964');
    if (def.kind === 'attack') html += seg(0, def.startup, '#d9b34a') + seg(def.startup, def.startup + def.active, '#e2573f');
    if (def.iframes) html += seg(def.iframes[0], def.iframes[1], '#49c6d8', 10, 4);
    html += mark(def.attackAt, 'A') + mark(def.rollAt, 'R') + mark(def.moveAt, 'M');
    bar.innerHTML = `${html}<div id="cd-cur" style="position:absolute;top:0;width:2px;height:14px;background:#fff"></div>`;
    cursor = bar.querySelector('#cd-cur');
    bar.dataset.total = total;
  };
  const caps = [];
  return {
    get enabled() {
      return enabled;
    },
    toggle(on = !enabled) {
      enabled = on;
      el.style.display = on ? 'block' : 'none';
      if (!on) for (const p of pool) p.g.visible = false;
    },
    update() {
      if (!enabled) return;
      const c = controller;
      const os = c.oneShot;
      const snap = combat.snapshot();
      const def = os?.def;
      const ms = os ? os.t * 1000 : 0;
      let phase = '-';
      if (os) {
        if (def.kind === 'attack') phase = os.holding ? `HOLD ${(os.held * 1000) | 0}` : ms < def.startup ? 'startup' : ms < def.startup + def.active ? 'ACTIVE' : 'recovery';
        else phase = def.kind;
      }
      const open = os ? `${ms >= def.attackAt ? 'A' : '-'}${ms >= def.rollAt ? 'R' : '-'}${ms >= def.moveAt ? 'M' : '-'}` : 'ARM';
      text.textContent =
        `state  ${c.state.padEnd(14)} action ${(os ? os.id : '-').padEnd(13)} t ${String(ms | 0).padStart(4)} ms  ${phase}\n` +
        `open   ${open}   buffer ${(c.buffer ? `${c.buffer.type} ${Math.max(((c.buffer.until - c.clock) * 1000) | 0, 0)}ms` : '-').padEnd(12)} hitstop ${c.hitstop > 0 ? 'ON ' : 'off'}  steps/frame ${c.steps}\n` +
        `hp ${snap.hp.toFixed(0).padStart(3)}  stamina ${snap.stamina.toFixed(0).padStart(4)}  flasks ${snap.flasks}  i-frames ${snap.invuln ? 'YES' : 'no '}  guard ${c.blocking ? `${snap.guardAge}ms ${snap.guardAge <= (c.guardSpam ? INPUT.parryWindowSpam : INPUT.parryWindow) ? 'PARRY' : snap.guardAge >= INPUT.guardStartup ? 'counts' : 'open'}` : '-'}\n` +
        `lock ${(snap.lock || '-').padEnd(9)} speed ${c.speed.toFixed(2)}  sprint ${c.sprinting ? 'yes' : 'no '}  last hit ${snap.lastHit ? `${snap.lastHit.action} -> ${snap.lastHit.target} ${snap.lastHit.damage} at ${snap.lastHit.ms}ms` : '-'}`;
      if (os && barFor !== os.id) {
        barFor = os.id;
        buildBar(def);
      }
      if (cursor) {
        cursor.style.left = `${os ? Math.min((ms / +bar.dataset.total) * 100, 100) : 0}%`;
        bar.style.opacity = os ? 1 : 0.35;
      }
      logEl.textContent = events.log.slice(-5).map((e) => `${e.name}${e.payload?.action ? ` ${e.payload.action}` : ''}${e.payload?.damage ? ` ${e.payload.damage}` : ''}`).join('  ·  ');
      // capsules
      used = 0;
      const B = combat.blade;
      if (B.valid) cap(B.base, B.tip, WEAPON.radius, B.active ? 0xff4030 : os?.def.kind === 'attack' && ms < os.def.startup ? 0xe0b040 : 0x7a8a90);
      cap(combat.hurt.a, combat.hurt.b, combat.hurt.r, snap.invuln ? 0x40d0e8 : c.blocking && snap.guardAge >= INPUT.guardStartup ? 0x5080ff : 0xffffff);
      for (const t of targets.list) for (const k of t.capsules(caps)) cap(k.a, k.b, k.r, t.stanceBroken > 0 ? 0xffe060 : 0xff9040);
      for (let i = used; i < pool.length; i++) pool[i].g.visible = false;
    },
  };
}

export { ACTIONS };
