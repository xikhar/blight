// Combat event bus: the hooks the VFX and audio passes plug into. One emitter, no dependencies.
//   import { events } from './combat/events.js';   const off = events.on('hit', (e) => ...);   off();
// Every payload is a plain object; positions are THREE.Vector3 clones the listener may keep.
//
//   swingStart   { action, charged }                         an attack was accepted (wind-up begins)
//   swingActive  { action }                                  the hit window opens      swingEnd { action }  it closes
//   trail        { on }                                      the blade ribbon window
//   hit          { action, target, part, point, normal, damage, stance, critical, counter, killed, charge }   confirmed damage on a target
//   block        { point, from, staminaLeft }                the knight's guard took a hit
//   parry        { point, from }                             perfect guard
//   guardBreak   {}                                          stamina ran out behind the shield
//   playerHit    { damage, tier, from, hp }                  the knight took damage
//   dodge        { from }                                    a hit passed through i-frames
//   roll         { backstep, dir }      jump {}      land { hard }
//   footstep     { foot: 'L' | 'R', speed, sprint, pos }
//   sfx          { name, action }                            named moments of an action's table (whoosh, rollLand, ...)
//   heal         { amount, hp, flasks }      flaskEmpty {}
//   staminaEmpty {}      refused { action }                  an action was refused at stamina <= 0
//   sprint       { on }
//   lockOn       { target }      lockOff { reason }
//   death        {}      respawn {}
//   targetStagger { target }  targetStanceBreak { target }  targetDeath { target }  targetReset { target }
//   hitstop      { ms }      shake { kind }
export const HOOKS = ['swingStart', 'swingActive', 'swingEnd', 'trail', 'hit', 'block', 'parry', 'guardBreak', 'playerHit', 'dodge', 'roll', 'jump', 'land', 'footstep', 'sfx', 'heal', 'flaskEmpty', 'staminaEmpty', 'refused', 'sprint', 'lockOn', 'lockOff', 'death', 'respawn', 'targetStagger', 'targetStanceBreak', 'targetDeath', 'targetReset', 'hitstop', 'shake'];

function createEmitter() {
  const map = new Map();
  const log = []; // last events (debug overlay / tests)
  const api = {
    log,
    counts: {},
    on(name, fn) {
      if (!map.has(name)) map.set(name, new Set());
      map.get(name).add(fn);
      return () => map.get(name)?.delete(fn);
    },
    off(name, fn) {
      map.get(name)?.delete(fn);
    },
    emit(name, payload = {}) {
      api.counts[name] = (api.counts[name] || 0) + 1;
      if (name !== 'footstep') {
        log.push({ name, t: performance.now(), payload });
        if (log.length > 200) log.shift();
      }
      const set = map.get(name);
      if (set) for (const fn of set) fn(payload);
      const any = map.get('*');
      if (any) for (const fn of any) fn(name, payload);
    },
  };
  // camelCase convenience: events.onHit(fn), events.onSwingStart(fn), ...
  for (const h of HOOKS) api[`on${h[0].toUpperCase()}${h.slice(1)}`] = (fn) => api.on(h, fn);
  return api;
}

export const events = createEmitter();
export default events;
