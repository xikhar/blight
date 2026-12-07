// VFX gallery: every effect in sequence at the hall centre, from a fixed review camera, with a caption.
//   ?vfx=gallery (auto-starts when the game is loaded)  |  the O key toggles it  |  window.__vfx.gallery
//   gallery.list -> [{ name, peaks: [s], dur }]   gallery.play(name) plays one entry and holds on it   gallery.stop()
// The encounter is switched off while it runs (the boss is hidden; effects take explicit positions instead).
import * as THREE from 'three';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const _a = new THREE.Vector3(), _b = new THREE.Vector3();

export function createGallery({ vfx, fx, screen, mood, trail, camera, controller, world, hall, toggles }) {
  const C = V(hall.centre[0], 0, hall.centre[2]); // hall centre
  const CAM = { pos: V(C.x + 7.2, 3.4, C.z - 9.6), look: V(C.x, 1.2, C.z) };
  const mid = V(C.x, 1.3, C.z), kn = V(C.x - 2.6, 0, C.z - 1.2);
  const arc = (t, dur, heat) => { // a scripted blade arc in front of the camera
    vfx.state.heat = heat;
    const k = Math.min(t / dur, 1), a = -1.9 + 3.6 * k, r0 = 0.55, r1 = 1.75, y = 1.25 + 0.5 * Math.sin(a * 0.8);
    trail.push(mid.x + Math.sin(a) * r0, y - 0.1, mid.z - Math.cos(a) * r0, mid.x + Math.sin(a) * r1, y + 0.25 * Math.cos(a), mid.z - Math.cos(a) * r1);
  };
  const blob = (out) => out.set(C.x + (Math.random() - 0.5) * 4.5, 0.3 + Math.random() * 2.2, C.z + (Math.random() - 0.5) * 4.5);
  const near = { pos: V(C.x + 2.6, 1.8, C.z - 3.6), look: V(C.x, 1.25, C.z) };
  const L = [
    { name: 'trail_light', label: 'Blade trail: light attack', peaks: [0.2], dur: 1.2, cam: near, tick: (t) => { if (t < 0.26) arc(t, 0.26, 0); } },
    { name: 'trail_heavy', label: 'Blade trail: heavy / charged (heat tint)', peaks: [0.2], dur: 1.2, cam: near, tick: (t) => { if (t < 0.26) arc(t, 0.26, 1); } },
    { name: 'hit_iron', label: 'Impact: iron (sparks, flash, light)', peaks: [0.06, 0.25], dur: 1.4, cam: near, run: () => fx.hit(mid, _a.set(0.4, 0.2, -0.9).normalize(), 'iron', 0.8) },
    { name: 'hit_bone', label: 'Impact: bone (chips, pale dust)', peaks: [0.06, 0.25], dur: 1.4, cam: near, run: () => fx.hit(mid, _a.set(0.4, 0.2, -0.9).normalize(), 'bone', 0.8) },
    { name: 'hit_stone', label: 'Impact: stone (grit, dull sparks)', peaks: [0.06, 0.25], dur: 1.4, cam: near, run: () => fx.hit(mid, _a.set(0.4, 0.2, -0.9).normalize(), 'stone', 0.8) },
    { name: 'boss_hit', label: 'Boss hit: ash and ember burst, floating embers', peaks: [0.1, 0.6], dur: 2.4, cam: near, run: () => { _a.set(0.4, 0.2, -0.9).normalize(); fx.hit(mid, _a, 'iron', 0.7); fx.bossAsh(mid, _a, 0.8); } },
    { name: 'parry', label: 'Perfect guard: ring flash', peaks: [0.05, 0.14], dur: 1.2, cam: near, run: () => fx.parry(mid) },
    { name: 'block', label: 'Block sparks', peaks: [0.06], dur: 1, cam: near, run: () => fx.block(mid) },
    { name: 'dust', label: 'Roll dust, footsteps, landing', peaks: [0.3], dur: 1.8, cam: near, run: () => { fx.rollDust(_a.set(C.x - 1.4, 0, C.z), _b.set(1, 0, 0)); fx.landDust(_a.set(C.x + 1.4, 0, C.z + 0.6), true); for (let i = 0; i < 4; i++) fx.footDust(_a.set(C.x - 0.6 + i * 0.5, 0, C.z - 1.2), 1); } },
    { name: 'heal', label: 'Flask: rising motes', peaks: [0.35], dur: 1.6, cam: near, run: () => fx.heal(_a.set(C.x, 0, C.z)) },
    { name: 'slam', label: 'Slam: shock ring, refraction, crack, dust wall, debris', peaks: [0.12, 0.3, 1.2], dur: 4, run: () => { fx.slam(C, 4.5, false); fx.shake(0.77, C); } },
    { name: 'slam_big', label: 'Double slam: bigger ring, radial blur', peaks: [0.12, 0.35], dur: 4, run: () => { fx.slam(C, 6.5, true); fx.shake(0.9, C); } },
    { name: 'sweep', label: 'Sweep: dust arc along the arm path', peaks: [0.4, 0.8], dur: 2.6, tick: (t, dt) => { if (t < 0.5) { const n = 3; for (let i = 0; i < n; i++) { const a = -1.3 + 2.6 * ((t + (i / n) * dt) / 0.5); fx.dragDust(C.x + Math.sin(a) * 5, C.z - Math.cos(a) * 5 + 1.5, Math.cos(a) * 26, Math.sin(a) * 26, 1.2); } } } },
    { name: 'claw', label: 'Claw scrape: sparks along the rake', peaks: [0.1], dur: 1.4, run: () => fx.clawScrape(C, _a.set(1, 0, 0.2).normalize()) },
    { name: 'telegraphs', label: 'Telegraphs: ring, lane, cone, target', peaks: [0.9, 1.5], dur: 2.2, run: () => { fx.telegraphRing(V(C.x - 4, 0, C.z + 3), 3.2, 1.6); fx.telegraphLane(V(C.x + 5.5, 0, C.z - 5), -0.5, 9, 2.4, 1.6); fx.telegraphCone(V(C.x - 1, 0, C.z - 5), 0.5, 5, 0.42, 1.6); fx.telegraphTarget(V(C.x + 3, 0, C.z + 3), 2.2, 1.6); } },
    { name: 'lob', label: 'Trebuchet lob: burning chunk, target ring, explosion, scorch', peaks: [1.05, 1.68, 1.9, 4.2], dur: 6, run: () => { fx.telegraphTarget(C, 2.2, 1.6); fx.lob(V(C.x - 3, 5, C.z + 13), C, 1.6, 6, true, 2.2); } },
    { name: 'volley', label: 'Arrow volley: burning arrows, fire patches', peaks: [0.82, 1.3, 3.2], dur: 6.2, run: () => { for (const [x, z] of [[0, 0], [-3.2, 1.8], [3.0, 2.4], [-1.6, -3.0], [2.4, -2.2]]) { const p = V(C.x + x, 0, C.z + z); fx.telegraphTarget(p, 1.3, 1.0); fx.arrowVolley(p, 1.3, 1.0); } }, once: [[1.0, () => { for (const [x, z] of [[0, 0], [-3.2, 1.8], [3.0, 2.4], [-1.6, -3.0], [2.4, -2.2]]) fx.firePatch(V(C.x + x, 0, C.z + z), 1.1, 3.6); }]] },
    { name: 'breath', label: 'Furnace breath: fire jet, heat haze, light, scorch', peaks: [0.5, 1.4, 3.4], dur: 5.5, tick: (t) => { if (t < 2.5) fx.breathSet(_a.set(C.x - 5, 2.3, C.z + 1), _b.set(1, -0.2, -0.12).normalize(), 9.5, 0.4); else fx.breathStop(); } },
    { name: 'cinder', label: 'Cinder burst: radial wave', peaks: [0.1, 0.3], dur: 2.4, run: () => { fx.cinderBurst(C, 5); fx.shake(0.6, C); } },
    { name: 'stance_break', label: 'Stance break: flash, sparks, slow-motion beat', peaks: [0.05, 0.3], dur: 2.2, cam: near, run: () => fx.stanceBreak(mid) },
    { name: 'phase2', label: 'Phase change: pressure wave, ember storm, the hall turns ember red', peaks: [0.7, 0.95, 5.5], dur: 8, run: () => mood.dim(0.3, 1.2), once: [[0.62, () => { fx.phaseBurst(V(C.x, 2.2, C.z + 2), V(0, 0, -1)); fx.shake(0.9, C); mood.setEmber(1); vfx.state.phase2 = true; }]], end: () => { vfx.state.phase2 = false; mood.reset(true); } },
    { name: 'death', label: 'Boss death: ash and embers rise through the roof, the light returns', peaks: [3, 7.5], dur: 9.5, cam: { pos: V(C.x + 8, 2.2, C.z - 11), look: V(C.x, 4.2, C.z) }, run: () => { fx.deathStart(blob, 9); mood.setVictory(1); }, end: () => { fx.deathStop(); mood.reset(true); } },
    { name: 'seal', label: 'Entrance seal: churning ash and ember curtain', peaks: [0.3, 2.6], dur: 4, cam: { pos: V(1.6, 2.1, hall.seal.pos[2] + 8.5), look: V(0, 2.5, hall.seal.pos[2]) }, run: () => { world.setSealed(true); fx.sealClose(hall.seal.pos[0], hall.seal.pos[2], hall.seal.halfWidth, hall.seal.height); }, end: () => world.setSealed(false, { instant: true }) },
    { name: 'brazier', label: 'Checkpoint brazier ignites', peaks: [0.12, 0.5], dur: 2.4, cam: { pos: V(hall.checkpoint.pos[0] + 2.4, 1.8, hall.checkpoint.pos[2] + 3.4), look: V(hall.checkpoint.pos[0], 1.1, hall.checkpoint.pos[2]) }, run: () => fx.brazierIgnite(_a.set(hall.checkpoint.pos[0], 1.05, hall.checkpoint.pos[2])) },
    { name: 'post_hit', label: 'Post: player hit (red edge pulse, chromatic kick)', peaks: [0.06], dur: 1.2, run: () => fx.playerHit(_a.set(kn.x, 1.1, kn.z), 1) },
    { name: 'post_lowhealth', label: 'Post: low-health vignette', peaks: [1.0], dur: 2.2, tick: () => screen.lowHealth(1), end: () => screen.lowHealth(0) },
    { name: 'post_cutscene', label: 'Post: cutscene depth of field, grain, name-card chromatic pulse', peaks: [0.25, 1.4], dur: 2.6, cam: { pos: V(C.x - 4.4, 1.5, C.z - 3.4), look: V(kn.x, 1.2, kn.z) }, run: () => screen.ca(0.011, 1.3), tick: () => screen.cutscene(true, { enabled: true, focus: 2.4, aperture: 0.75 }), end: () => screen.cutscene(false, null) },
  ];
  let ui = null;
  const caption = (text) => {
    if (!ui) { ui = document.createElement('div'); ui.style.cssText = 'position:fixed;left:24px;bottom:22px;padding:7px 12px;background:rgba(6,10,12,0.72);border:1px solid rgba(220,170,110,0.25);border-radius:5px;font:13px/1.3 system-ui,sans-serif;color:#e8d9c2;letter-spacing:0.04em;pointer-events:none;z-index:20'; document.body.appendChild(ui); }
    ui.style.display = text ? 'block' : 'none';
    if (text) ui.textContent = text;
  };
  const G = {
    list: L.map((e) => ({ name: e.name, label: e.label, peaks: e.peaks, dur: e.dur })),
    active: false, index: -1, t: 0, hold: false, entry: null, captions: true,
    start(from = 0, hold = false) {
      if (!G.active) {
        G.active = true;
        const enc = vfx.encounter;
        G._encWas = enc ? enc.enabled !== false && enc.state !== 'disabled' : false;
        enc?.setEnabled?.(false);
        toggles()?.teleport?.(kn.x, kn.z);
        controller.yaw = 0.9;
        controller.frozen = true;
      }
      G.hold = hold;
      G._begin(from);
    },
    play(name) { const i = L.findIndex((e) => e.name === name); if (i < 0) return null; G.start(i, true); return G.list[i]; },
    stop() {
      if (!G.active) return;
      G.entry?.end?.();
      G.active = false; G.entry = null; G.index = -1;
      fx.clear(); mood.reset(true); screen.reset(); screen.cutscene(false, null); vfx.state.phase2 = false;
      controller.frozen = false;
      caption(null);
      if (G._encWas) vfx.encounter?.setEnabled?.(true);
    },
    toggle() { if (G.active) G.stop(); else G.start(0, false); },
    _begin(i) {
      G.entry?.end?.();
      fx.clear(); screen.reset();
      G.index = i; G.t = 0; G.entry = L[i]; G._fired = 0;
      if (G.captions) caption(`VFX ${i + 1}/${L.length}   ${G.entry.label}`);
      G.entry.run?.();
    },
    update(dt) {
      if (!G.active || !G.entry) return;
      const e = G.entry, t0 = G.t;
      G.t += dt;
      if (e.once) for (const [at, fn] of e.once) if (t0 < at && G.t >= at) fn();
      if (G.t <= e.dur) e.tick?.(G.t, dt);
      if (G.t > e.dur + 0.4 && !G.hold) G._begin((G.index + 1) % L.length);
    },
    applyCamera() {
      if (!G.active || !G.entry) return;
      const c = G.entry.cam || CAM;
      camera.position.copy(c.pos);
      camera.lookAt(c.look);
      if (camera.fov !== 44) { camera.fov = 44; camera.updateProjectionMatrix(); }
      camera.updateMatrixWorld(true);
    },
  };
  return G;
}
