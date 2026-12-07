// Encounter event bus: the hooks the audio, VFX and polish passes plug into. Same shape as the combat bus
// (on(name, fn) -> off, emit(name, payload)), so src/audio/events.js bindAudio(audio, bus, { source: 'encounter' }) works.
//
// Namespaced events (new code should listen to these):
//   encounter:state   { from, to }                         every state change
//   encounter:trigger { retry }                            the knight crossed the trigger line; the seal closes
//   cutscene:start    { id, duration }      cutscene:shot { id, index, t0, t1, gameplay }
//   cutscene:line     { id, text, start, end }             a subtitle / VO cue (start / end in cutscene seconds)
//   cutscene:title    { title, epithet }    cutscene:skip {}    cutscene:end { id, skipped }
//   boss:spawn        { dormant }           boss:wake {}        boss:fight { phase }
//   boss:move         { move, tags, band }  boss:tell { move, sfx, unblockable, pos }
//   boss:hit          { move, hit, result, damage, tier }  one of its attacks touched the knight (result = combat.receiveHit's)
//   boss:hurt         { damage, part, mult, hp, critical } boss:deflect { point }
//   boss:stagger      {}      boss:stance { stance }       boss:stancebreak {}      boss:recover {}
//   boss:phase2       { hp }  boss:phase2:start {} (roar done)    boss:grab {}      boss:death {}
//   telegraph         { kind: 'ring' | 'disc' | 'lane' | 'cone', pos, r, length, width, duration, move }
//   hazard:spawn      { name, pos, r, delay, move }        hazard:impact { name, pos, r, hit }   hazard:end { pos }
//   projectile        { name, from, to, flight, arc }      pier:break { index, pos }
//   bark              { id, text }                         a combat bark was chosen (rate-limited per the script)
//   player:death      { count, by }         retry { count }          checkpoint { pos }
//   victory           {}                    victory:reward { text }  aftermath {}
// Audio-table names (src/audio/events.js ENCOUNTER_EVENTS) are emitted alongside: intro_start, intro_shot {shot},
// intro_skip, title_card, fight_start, retry_intro, phase2, stance_break, death {count}, reset, boss_death, victory,
// aftermath, seal_close, seal_pass, brazier, enter_hall, enter_exterior.
export function createBus() {
  const map = new Map();
  const log = [];
  const api = {
    log,
    counts: {},
    on(name, fn) {
      if (!map.has(name)) map.set(name, new Set());
      map.get(name).add(fn);
      return () => map.get(name)?.delete(fn);
    },
    off(name, fn) { map.get(name)?.delete(fn); },
    emit(name, payload = {}) {
      api.counts[name] = (api.counts[name] || 0) + 1;
      log.push({ name, t: performance.now(), payload });
      if (log.length > 300) log.shift();
      const set = map.get(name);
      if (set) for (const fn of [...set]) { try { fn(payload); } catch (e) { console.warn(`[encounter] listener for "${name}" failed`, e); } }
      const any = map.get('*');
      if (any) for (const fn of [...any]) { try { fn(name, payload); } catch (e) { console.warn('[encounter] listener failed', e); } }
    },
  };
  return api;
}
export const bus = createBus();
export default bus;
