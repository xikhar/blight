// Audio engine for the Gate-Mother encounter. Plain Web Audio, no dependencies (three is only duck-typed: anything
// with a matrixWorld works as a camera or an emitter). See README.md in this folder for the API and manifest format.
//
//   const audio = createAudio({ camera });
//   await audio.load({ sfx: 'audio/sfx/manifest.json', music: 'audio/music/manifest.json', vo: 'audio/vo/manifest.json' });
//   addEventListener('pointerdown', () => audio.unlock(), { once: true });
//   audio.update();   // once per frame: listener pose + attached emitters + subtitle clock
//
// Graph:  source -> [panner] -> voice gain -> bus.in -> bus.duck -> bus.out (user volume) -> master -> limiter -> out
//                                                        \-> bus.send -> hall reverb (convolver) -> master
// Everything is scheduled on ctx.currentTime; suspending the context (tab hidden, pause()) freezes all of it in sync.

const BUSES = ['music', 'sfx', 'vo', 'ambience'];
const DEFAULT_VOLUMES = { master: 0.9, music: 0.8, sfx: 0.9, vo: 0.5, ambience: 0.6 };
const STORE_KEY = 'blight.audio.volumes.v2';
const MAX_VOICES = 24;
// reverb send per bus, per zone (linear). Music is generated wet already, so it gets almost none.
const DEFAULT_ZONES = {
  outside: { sfx: 0.04, vo: 0.06, ambience: 0.0, music: 0.0 },
  hall: { sfx: 0.3, vo: 0.38, ambience: 0.08, music: 0.0 },
};
const PRIORITY = { vo: 100, tell: 90, player: 70, impact: 60, normal: 50, foot: 20, ambience: 10 };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const dbToGain = (db) => 10 ** (db / 20);
const NOOP_HANDLE = Object.freeze({ id: null, missing: true, playing: false, stop() {}, setVolume() {}, setRate() {}, setPosition() {}, setLowpass() {}, ended: Promise.resolve() });

function posOf(p, out) {
  // {x,y,z} | [x,y,z] | Object3D-like (matrixWorld) -> out[0..2]; returns false when there is nothing usable
  if (!p) return false;
  if (p.matrixWorld?.elements) { const e = p.matrixWorld.elements; out[0] = e[12]; out[1] = e[13]; out[2] = e[14]; return true; }
  if (Array.isArray(p)) { out[0] = p[0]; out[1] = p[1]; out[2] = p[2]; return true; }
  if (typeof p.x === 'number') { out[0] = p.x; out[1] = p.y ?? 0; out[2] = p.z ?? 0; return true; }
  return false;
}

// ---- manifest normalisation ---------------------------------------------------------------------------------------
// Tolerant on purpose (the manifests are written by a separate generation pass):
//   { "sounds" | "cues" | "lines" | "items" | "entries" | "files": [ {id, file, ...} ] | { id: {file, ...} | "file.ogg" } }  or a bare array.
function normaliseManifest(json, url, kindHint, { voDry = false } = {}) {
  const base = url.slice(0, url.lastIndexOf('/') + 1);
  const kind = json?.kind || kindHint || (/\/music\//.test(url) ? 'music' : /\/vo\//.test(url) ? 'vo' : 'sfx');
  let list = Array.isArray(json) ? json : json?.sounds ?? json?.cues ?? json?.lines ?? json?.items ?? json?.entries ?? json?.files ?? [];
  if (!Array.isArray(list)) list = Object.entries(list).map(([id, v]) => (typeof v === 'string' ? { id, file: v } : { id, ...v }));
  const root = json?.basePath ? new URL(json.basePath, new URL(base, location.href)).href : new URL(base, location.href).href;
  const out = [];
  for (const raw of list) {
    const e = typeof raw === 'string' ? { id: raw.replace(/\.[a-z0-9]+$/i, ''), file: raw } : { ...raw };
    if (!e.id) { if (!e.file) continue; e.id = String(e.file).split('/').pop().replace(/\.[a-z0-9]+$/i, ''); }
    let files = (voDry && e.file_dry) || (e.files ?? e.file ?? e.url ?? e.src ?? e.path ?? `${e.id}.ogg`);
    if (!Array.isArray(files)) files = [files];
    // paths are relative to the manifest; a path that repeats the manifest's own folder ("audio/vo/x.ogg" inside
    // audio/vo/manifest.json, as the generation pass writes them) is taken as relative to the site root instead
    e.urls = files.map((f) => {
      const cut = f.lastIndexOf('/');
      if (cut > 0 && !/^([a-z]+:)?\/\//i.test(f) && f[0] !== '/' && f[0] !== '.') {
        const dir = f.slice(0, cut + 1), first = dir.split('/')[0];
        if (root.endsWith(`/${dir}`)) return new URL(f.slice(cut + 1), root).href;
        const i = root.lastIndexOf(`/${first}/`);
        if (i >= 0) return new URL(f, root.slice(0, i + 1)).href;
      }
      return new URL(f, root).href;
    });
    e.kind = kind;
    e.wet = kind === 'vo' && !!e.file_dry && !(voDry && e.file_dry); // processed file with its own tail: less engine reverb
    const db = e.gainDb ?? e.gain_db ?? e.suggested_gain_db;
    e.volume = e.volume ?? (typeof db === 'number' ? dbToGain(db) : typeof e.gain === 'number' ? e.gain : 1);
    e.loop = !!e.loop;
    e.duration = e.duration ?? e.duration_s ?? e.dur ?? undefined;
    if (e.loopStart == null && typeof e.loop_start_s === 'number') e.loopStart = e.loop_start_s;
    if (e.loopEnd == null && typeof e.loop_end_s === 'number') e.loopEnd = e.loop_end_s;
    if (Array.isArray(e.variants) && !e.file && !e.files) { // {id: group, variants: ["a_01.ogg", ...]} expands to one entry per file
      for (const vf of e.variants) { const vfile = typeof vf === 'string' ? vf : vf.file; const sub = normaliseManifest([{ ...e, ...(typeof vf === 'object' ? vf : {}), variants: undefined, id: (typeof vf === 'object' && vf.id) || vfile.split('/').pop().replace(/\.[a-z0-9]+$/i, ''), file: vfile, group: e.group ?? e.id }], url, kind); out.push(...sub.entries); }
      continue;
    }
    e.group = e.group ?? e.variationGroup ?? e.id.replace(/_\d{1,2}$/, '');
    if (kind === 'music') {
      const sig = String(e.timeSig ?? e.time_signature ?? e.meter ?? '').split('/').map(Number);
      // 6/8, 9/8, 12/8: the bpm counts dotted quarters (80 BPM 6/8 -> 1.5 s bars, as in the design doc)
      e.beatsPerBar = e.beatsPerBar ?? (sig.length === 2 && sig[0] ? (sig[1] === 8 && sig[0] % 3 === 0 ? sig[0] / 3 : sig[0]) : 4);
      e.barSeconds = e.barSeconds ?? e.bar_s ?? (e.bpm ? (60 / e.bpm) * e.beatsPerBar : 0);
    }
    if (kind === 'vo') { e.text = e.text ?? e.subtitle ?? ''; e.speechSeconds = e.speechSeconds ?? e.duration_dry_s ?? undefined; }
    out.push(e);
  }
  return { kind, entries: out, meta: Array.isArray(json) ? {} : json || {} };
}

// Impulse response for the hall: decaying filtered noise with a few early reflections. Deterministic (seeded).
function makeImpulse(ctx, { seconds = 3.2, decay = 2.4, damp = 0.55, predelay = 0.018 } = {}) {
  const sr = ctx.sampleRate, n = Math.floor(sr * seconds), buf = ctx.createBuffer(2, n, sr);
  let s = 0x9e3779b9;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296) * 2 - 1; };
  const pre = Math.floor(predelay * sr);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr, env = Math.exp((-6.9 * t) / decay) * Math.min(1, t / 0.004);
      const a = clamp(damp + t * 0.12, 0, 0.93); // highs die first: one-pole low-pass that closes over time
      lp = lp * a + rnd() * (1 - a);
      d[i] = lp * env;
    }
    for (const [ms, g] of c === 0 ? [[23, 0.5], [41, 0.35], [67, 0.25]] : [[29, 0.5], [47, 0.35], [73, 0.25]]) d[Math.floor((ms / 1000) * sr)] += g;
    let sum = 0; for (let i = 0; i < n; i++) sum += d[i] * d[i];
    const k = 1 / Math.sqrt(sum || 1); for (let i = 0; i < n; i++) d[i] *= k;
  }
  return buf;
}

export function createAudio({ camera = null, zones = DEFAULT_ZONES, voDry = false, maxVoices = MAX_VOICES, storageKey = STORE_KEY, context = null } = {}) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  const warned = new Set();
  const warnOnce = (key, msg) => { if (!warned.has(key)) { warned.add(key); console.warn(`[audio] ${msg}`); } };
  const listeners = new Map();
  const emit = (name, data) => { for (const fn of listeners.get(name) || []) { try { fn(data); } catch (err) { console.warn('[audio] listener threw', err); } } };

  // ---- persisted volumes ----
  const volumes = { ...DEFAULT_VOLUMES };
  let muted = false;
  try { const s = JSON.parse(localStorage.getItem(storageKey) || 'null'); if (s) { for (const k of Object.keys(volumes)) if (typeof s[k] === 'number') volumes[k] = clamp(s[k], 0, 1.5); muted = !!s.muted; } } catch { /* private mode */ }
  const persist = () => { try { localStorage.setItem(storageKey, JSON.stringify({ ...volumes, muted })); } catch { /* ignore */ } };

  // ---- graph (built lazily: creating a context before a gesture is legal but pointless) ----
  let ctx = null, analyser = null, meterBuf = null, master = null, limiter = null, reverb = null, reverbReturn = null, musicFx = null, voWet = null, voWetOut = null;
  const bus = {};
  let zone = 'outside', unlocked = false, userPaused = false, disposed = false, tickTimer = 0;
  const sounds = new Map(); // id -> entry (+ .buffer when decoded)
  const groups = new Map(); // group -> [ids]
  const lastPick = new Map();
  const manifests = { sfx: null, music: null, vo: null };
  const voices = new Set(); // every live source (one-shots, loops, music, vo)
  const attached = new Set(); // voices following an object
  const tmp = [0, 0, 0];

  function ensure() {
    if (ctx || disposed) return ctx;
    if (!AC && !context) { warnOnce('noctx', 'Web Audio is not available; audio disabled'); return null; }
    ctx = context || new AC({ latencyHint: 'interactive' });
    master = ctx.createGain(); master.gain.value = muted ? 0 : volumes.master;
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 4; limiter.ratio.value = 12; limiter.attack.value = 0.003; limiter.release.value = 0.25;
    master.connect(limiter).connect(ctx.destination);
    analyser = ctx.createAnalyser(); analyser.fftSize = 2048; limiter.connect(analyser); // output meter (tests, the volume menu)
    reverb = ctx.createConvolver(); reverb.normalize = false; reverb.buffer = makeImpulse(ctx);
    reverbReturn = ctx.createGain(); reverbReturn.gain.value = 0.9;
    reverb.connect(reverbReturn).connect(master);
    for (const name of BUSES) {
      const b = { in: ctx.createGain(), duck: ctx.createGain(), out: ctx.createGain(), send: ctx.createGain(), duckDepth: 1 };
      b.out.gain.value = volumes[name];
      b.send.gain.value = zones[zone]?.[name] ?? 0;
      b.in.connect(b.duck).connect(b.out).connect(master);
      b.out.connect(b.send).connect(reverb);
      bus[name] = b;
    }
    // music: high-pass at 40 Hz, -3 dB at 3 kHz so tells and VO cut through, and a low-pass used on player death
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 40;
    const dip = ctx.createBiquadFilter(); dip.type = 'peaking'; dip.frequency.value = 3000; dip.Q.value = 0.9; dip.gain.value = -3;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.5;
    const loops = ctx.createGain(); // every looping cue goes through this, so stingers can duck the loop only
    const stingers = ctx.createGain();
    loops.connect(hp).connect(dip).connect(lp).connect(bus.music.in);
    stingers.connect(bus.music.in);
    musicFx = { hp, dip, lp, loops, stingers };
    // processed VO files carry their own hall tail: same bus volume and ducking, but past the reverb send
    voWet = ctx.createGain(); voWetOut = ctx.createGain(); voWetOut.gain.value = volumes.vo;
    voWet.connect(voWetOut).connect(master);
    const wetSend = ctx.createGain(); wetSend.gain.value = 0.08; voWetOut.connect(wetSend).connect(reverb);
    tickTimer = setInterval(tick, 40);
    document.addEventListener('visibilitychange', onVisibility);
    emit('graph', api.debug());
    return ctx;
  }

  const now = () => (ctx ? ctx.currentTime : 0);
  function ramp(param, to, t = 0.05, at = now()) {
    // click-free move from whatever the value is now
    try { if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(at); else { param.cancelScheduledValues(at); param.setValueAtTime(param.value, at); } } catch { param.cancelScheduledValues(at); }
    if (t <= 0) param.setValueAtTime(to, at); else param.setTargetAtTime(to, at, t / 3);
  }
  function powerFade(param, from, to, at, dur) {
    // true constant-power curve (cos/sin), as the design doc asks for crossfades
    const N = 33, curve = new Float32Array(N), up = to > from;
    for (let i = 0; i < N; i++) {
      const x = (i / (N - 1)) * Math.PI * 0.5;
      curve[i] = up ? from + (to - from) * Math.sin(x) : to + (from - to) * Math.cos(x);
    }
    try {
      if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(at); else param.cancelScheduledValues(at);
      param.setValueCurveAtTime(curve, Math.max(at, now()), Math.max(0.005, dur));
    } catch { param.cancelScheduledValues(at); param.setValueAtTime(from, at); param.linearRampToValueAtTime(to, at + dur); }
  }

  // ---- loading ----
  // Before the first gesture there is no live context (creating one early only earns a browser warning): an
  // OfflineAudioContext decodes instead. AudioBuffers are not tied to the context that decoded them.
  let offline = null;
  function decoder() {
    if (ctx) return ctx;
    const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!OAC) return ensure();
    return (offline ||= new OAC(2, 1, 48000));
  }
  async function fetchBuffer(entry) {
    let lastErr = null;
    for (const url of entry.urls) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const type = res.headers.get('content-type') || '';
        if (/text\/html/.test(type)) throw new Error('not audio (html fallback)');
        const data = await res.arrayBuffer();
        return await decoder().decodeAudioData(data);
      } catch (err) { lastErr = err; }
    }
    throw lastErr || new Error('no url');
  }
  function register(entry) {
    sounds.set(entry.id, entry);
    if (!groups.has(entry.group)) groups.set(entry.group, []);
    const g = groups.get(entry.group); if (!g.includes(entry.id)) g.push(entry.id);
  }
  /** load({sfx, music, vo} | [urls], {onProgress(done,total,id), concurrency}) -> {total, loaded, missing:[ids], manifestsMissing:[urls]} */
  async function load(manifestUrls, { onProgress = null, concurrency = 6, decode = true } = {}) {
    const pairs = Array.isArray(manifestUrls) ? manifestUrls.map((u) => [null, u]) : Object.entries(manifestUrls || {});
    const report = { total: 0, loaded: 0, missing: [], manifestsMissing: [] };
    const queue = [];
    await Promise.all(pairs.map(async ([kind, url]) => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const m = normaliseManifest(await res.json(), new URL(url, location.href).href, kind, { voDry });
        manifests[m.kind] = m;
        for (const e of m.entries) { register(e); queue.push(e); }
      } catch (err) { report.manifestsMissing.push(url); warnOnce(`m:${url}`, `manifest ${url} not loaded (${err.message}); continuing without it`); }
    }));
    report.total = queue.length;
    emit('manifests', manifests);
    if (!decode) return report;
    return decodeQueue(queue, report, { onProgress, concurrency });
  }
  /** decode registered sounds that match filter(entry) and are not decoded yet (group preloading; call load(..., {decode: false}) first).
   *  -> {total, loaded, missing} */
  function preload(filter = null, { onProgress = null, concurrency = 6 } = {}) {
    const queue = [...sounds.values()].filter((e) => !e.buffer && !e.failed && !e.loading && (!filter || filter(e)));
    return decodeQueue(queue, { total: queue.length, loaded: 0, missing: [], manifestsMissing: [] }, { onProgress, concurrency });
  }
  async function decodeQueue(queue, report, { onProgress = null, concurrency = 6 } = {}) {
    if (!AC && !context) return report;
    for (const e of queue) e.loading = true;
    let done = 0, next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const e = queue[next++];
        if (!e.buffer && !e.failed) {
          try { e.buffer = await fetchBuffer(e); e.duration = e.buffer.duration; report.loaded++; } catch (err) { e.failed = true; report.missing.push(e.id); }
        } else if (e.buffer) report.loaded++;
        e.loading = false;
        done++;
        onProgress?.(done, queue.length, e.id);
        emit('progress', { done, total: queue.length, id: e.id });
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length || 1) }, worker));
    if (report.missing.length) warnOnce(`miss:${report.missing.length}:${report.missing[0]}`, `${report.missing.length} of ${report.total} files missing or undecodable (${report.missing.slice(0, 6).join(', ')}${report.missing.length > 6 ? ', ...' : ''}); those ids are silent`);
    emit('loaded', report);
    return report;
  }
  /** register a decoded AudioBuffer by hand (tests, procedural placeholders) */
  function addBuffer(id, buffer, props = {}) {
    const e = { id, kind: 'sfx', volume: 1, loop: false, group: id.replace(/_\d{1,2}$/, ''), urls: [], ...props, buffer, duration: buffer.duration };
    if (e.kind === 'music' && e.bpm && !e.barSeconds) e.barSeconds = (60 / e.bpm) * (e.beatsPerBar || 4);
    register(e); return e;
  }

  function resolve(id, variationGroup) {
    // exact id wins unless a group is asked for; a group name picks a random member, never the previous one
    const gname = variationGroup ?? (sounds.has(id) ? null : id);
    if (gname && groups.has(gname)) {
      const ids = groups.get(gname).filter((i) => sounds.get(i)?.buffer);
      if (!ids.length) return sounds.get(groups.get(gname)[0]) || null;
      let pick = ids[Math.floor(Math.random() * ids.length)];
      if (ids.length > 1 && pick === lastPick.get(gname)) pick = ids[(ids.indexOf(pick) + 1 + Math.floor(Math.random() * (ids.length - 1))) % ids.length];
      lastPick.set(gname, pick);
      return sounds.get(pick);
    }
    return sounds.get(id) || null;
  }

  // ---- voices ----
  function makePanner(o) {
    const p = ctx.createPanner();
    p.panningModel = o.hrtf ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse'; p.refDistance = o.refDistance ?? 3; p.rolloffFactor = o.rolloff ?? 1.2; p.maxDistance = o.maxDistance ?? 200;
    return p;
  }
  function setPannerPos(p, v, t = now()) {
    if (p.positionX) { p.positionX.setTargetAtTime(v[0], t, 0.02); p.positionY.setTargetAtTime(v[1], t, 0.02); p.positionZ.setTargetAtTime(v[2], t, 0.02); } else p.setPosition(v[0], v[1], v[2]);
  }
  function steal(priority, force = false) {
    if (voices.size < maxVoices) return true;
    let victim = null;
    // force: loops, music and vo always get a voice (they take the least important one-shot)
    for (const v of voices) if (!v.protected && (force || v.priority <= priority) && (!victim || v.priority < victim.priority || (v.priority === victim.priority && v.startedAt < victim.startedAt))) victim = v;
    if (!victim) return false;
    victim.stop(0.02); voices.delete(victim); return true;
  }
  /** the one place sources are created. Returns a handle, or NOOP_HANDLE when the id cannot play. */
  function startVoice(entry, o = {}) {
    if (!ensure() || !entry?.buffer) return NOOP_HANDLE;
    const priority = typeof o.priority === 'number' ? o.priority : PRIORITY[o.priority] ?? PRIORITY.normal;
    if (!steal(priority, !!o.protected)) return NOOP_HANDLE;
    const b = bus[o.bus || 'sfx'];
    const src = ctx.createBufferSource();
    src.buffer = entry.buffer;
    const jitter = o.pitchJitter ?? 0;
    const rate = (o.rate ?? entry.rate ?? 1) * (jitter ? 1 + (Math.random() * 2 - 1) * jitter : 1);
    src.playbackRate.value = rate;
    const loop = o.loop ?? entry.loop;
    if (loop) {
      src.loop = true;
      src.loopStart = entry.loopStart ?? 0;
      src.loopEnd = entry.loopEnd && entry.loopEnd <= entry.buffer.duration + 1e-3 ? Math.min(entry.loopEnd, entry.buffer.duration) : entry.buffer.duration;
    }
    const gain = ctx.createGain();
    const level = (o.volume ?? 1) * entry.volume * (o.gainJitterDb ? dbToGain((Math.random() * 2 - 1) * o.gainJitterDb) : 1);
    const at = Math.max(o.at ?? 0, now());
    const fadeIn = o.fade ?? 0;
    if (fadeIn > 0) { gain.gain.setValueAtTime(0.0001, at); powerFade(gain.gain, 0, level, at, fadeIn); } else gain.gain.setValueAtTime(level, at);
    let panner = null;
    const follow = o.object ?? (o.position?.matrixWorld ? o.position : null);
    // optional low-pass in front of the panner: lowpass: hz, or distanceLowpass: true (far impacts lose their top end:
    // open inside 8 m, about 5 kHz at 20 m, 2 kHz at 40 m)
    let head = src, filter = null, lpHz = o.lowpass ?? 0;
    const positional = posOf(o.object ?? o.position, tmp);
    if (positional && o.distanceLowpass) {
      const c = camera?.matrixWorld?.elements;
      if (c) { const d = Math.hypot(tmp[0] - c[12], tmp[1] - c[13], tmp[2] - c[14]); if (d > 8) lpHz = Math.min(lpHz || 20000, clamp(16000 * (8 / d) ** 1.3, 700, 16000)); }
    }
    if (lpHz > 0 && lpHz < 19000) { filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = lpHz; filter.Q.value = 0.6; src.connect(filter); head = filter; }
    if (positional) { panner = makePanner(o); setPannerPos(panner, tmp, at); head.connect(panner).connect(gain); } else head.connect(gain);
    // noDuck: skip the bus duck stage (wind-up cues must never be ducked)
    gain.connect(o.dest || (o.noDuck ? b.out : b.in));
    let resolveEnded; const ended = new Promise((r) => { resolveEnded = r; });
    const v = {
      id: entry.id, entry, src, gain, panner, filter, priority, level, loop: !!loop, startedAt: at, rate, protected: !!o.protected, playing: true, missing: false, ended, object: follow,
      stop(fade = 0.05, when = now()) {
        if (!v.playing) return;
        v.playing = false;
        const t = Math.max(when, now());
        try {
          if (fade > 0.03) powerFade(gain.gain, v.level, 0, t, fade); else ramp(gain.gain, 0, fade, t);
          src.stop(t + fade + 0.03);
        } catch { /* already stopped */ }
      },
      setVolume(vol, t = 0.1) { v.level = vol * entry.volume; ramp(gain.gain, v.level, t); },
      setRate(r, t = 0.1) { v.rate = r; ramp(src.playbackRate, r, t); },
      setPosition(p) { if (panner && posOf(p, tmp)) setPannerPos(panner, tmp); },
      setLowpass(hz, t = 0.1) { if (filter) ramp(filter.frequency, hz, t); },
    };
    src.onended = () => { v.playing = false; voices.delete(v); attached.delete(v); try { gain.disconnect(); panner?.disconnect(); filter?.disconnect(); } catch { /* gone */ } resolveEnded(v); };
    try { src.start(at, o.offset ?? 0); } catch (err) { warnOnce(`start:${entry.id}`, `could not start ${entry.id}: ${err.message}`); return NOOP_HANDLE; }
    voices.add(v);
    if (follow && panner) attached.add(v);
    return v;
  }
  function missing(id) { warnOnce(`play:${id}`, `sound "${id}" is not loaded; skipping (this warning is shown once)`); return NOOP_HANDLE; }

  // ---- sfx ----
  const sfx = {
    /** one-shot. opts: position|object, volume, pitchJitter (0.05 = +-5 %), gainJitterDb, variationGroup, bus, priority, noDuck, at, rate */
    play(id, opts = {}) {
      const e = resolve(id, opts.variationGroup);
      if (!e?.buffer) return missing(id);
      return startVoice(e, { ...opts, loop: false, bus: opts.bus || e.bus || "sfx" });
    },
    /** loop (optionally attached to an object: boss furnace, fires). Returns a handle with stop(fade), setVolume(v, t). */
    loop(id, opts = {}) {
      const e = resolve(id, opts.variationGroup);
      if (!e?.buffer) return missing(id);
      return startVoice(e, { fade: 0.4, priority: 'ambience', protected: true, ...opts, loop: true, bus: opts.bus || e.bus || 'sfx' });
    },
    attach(id, object, opts = {}) { return sfx.loop(id, { ...opts, object }); },
    stopAll(fade = 0.1) { for (const v of [...voices]) if (v.entry.kind === 'sfx') v.stop(fade); },
    has: (id) => !!resolve(id)?.buffer,
  };

  // ---- ducking ----
  const ducks = new Map(); // key -> {buses:{name:gain}}
  function applyDucks(attack = 0.1, release = 0.6) {
    if (!ctx) return;
    for (const name of BUSES) {
      let g = 1;
      for (const d of ducks.values()) if (d[name] != null) g = Math.min(g, d[name]);
      const b = bus[name];
      if (g !== b.duckDepth) { ramp(b.duck.gain, g, g < b.duckDepth ? attack : release); b.duckDepth = g; }
    }
  }
  /** duck('key', {music:0.35, ambience:0.35}) ... unduck('key'). Keys stack; the deepest duck wins. */
  function duck(key, levels, { attack = 0.1 } = {}) { ducks.set(key, levels); applyDucks(attack); }
  function unduck(key, { release = 0.6 } = {}) { if (ducks.delete(key)) applyDucks(0.1, release); }

  // ---- music ----
  const M = { current: null, layers: new Map(), phase: 0, pending: null };
  function cuePosition(v, t = now()) {
    // playback position inside the buffer at context time t (sample-accurate: derived from the start time)
    const e = (t - v.startedAt) * v.rate;
    if (e < 0) return 0;
    if (!v.loop) return Math.min(e, v.entry.buffer.duration);
    const ls = v.src.loopStart, le = v.src.loopEnd;
    return e < le ? e : ls + ((e - le) % (le - ls));
  }
  function nextBarTime(v, t = now(), minLead = 0.05) {
    const bar = v?.entry.barSeconds;
    if (!v || !bar) return t + minLead;
    const pos = cuePosition(v, t) - (v.entry.downbeat ?? v.entry.loopStart ?? 0);
    let wait = bar - (((pos % bar) + bar) % bar);
    if (wait < minLead) wait += bar;
    // a bar line that falls past the loop end is the loop start: same instant, nothing to correct
    return t + wait / v.rate;
  }
  function startCue(id, { at = now(), fade = 0, volume = 1, loop, offset = 0 } = {}) {
    const e = sounds.get(id);
    if (!e?.buffer) { missing(id); return null; }
    const looping = loop ?? e.loop;
    const v = startVoice(e, { bus: 'music', dest: looping ? musicFx.loops : musicFx.stingers, loop: looping, at, fade, volume, offset, priority: 80, protected: true });
    return v === NOOP_HANDLE ? null : v;
  }
  const music = {
    get current() { return M.current?.id ?? null; },
    get phase() { return M.phase; },
    /** start a cue now (or at opts.at), fading the previous one out over opts.fade seconds (constant power). */
    play(cueId, { fade = 1.0, at, volume = 1, loop, offset } = {}) {
      if (!ensure()) return null;
      const t = Math.max(at ?? 0, now());
      if (M.current?.id === cueId && M.current.playing) return M.current;
      const v = startCue(cueId, { at: t, fade: M.current ? fade : Math.min(fade, 0.05), volume, loop, offset });
      const prev = M.current;
      if (prev) prev.stop(fade, t);
      for (const [lid, lv] of M.layers) { lv.stop(fade, t); M.layers.delete(lid); }
      M.current = v;
      if (v) { emit('music', { cue: cueId, at: t, from: prev?.id ?? null }); v.ended.then(() => { if (M.current === v) M.current = null; }); }
      return v;
    },
    /** crossfade to another cue; onBar waits for the next bar line of the playing cue (from its bpm and loop points).
     *  opts: fade (default 0.75 on a bar, 2 otherwise), stinger (id played on the same bar line, ducking the loops). Returns the switch time. */
    crossfadeTo(cueId, { onBar = true, fade, stinger = null, volume = 1, stingerDuck = 0.4 } = {}) {
      if (!ensure()) return 0;
      const t = onBar && M.current?.playing ? nextBarTime(M.current) : now() + 0.03;
      const f = fade ?? (onBar ? 0.75 : 2);
      if (stinger) music.stinger(stinger, { at: t, duck: stingerDuck });
      music.play(cueId, { at: t, fade: f, volume });
      return t;
    },
    /** one-shot over the top (phase change, stance break, victory): ducks the loops while it sounds, then releases. */
    stinger(id, { at, onBar = false, duck: depth = 0.4, volume = 1, release = 1.2 } = {}) {
      if (!ensure()) return null;
      const t = Math.max(at ?? (onBar && M.current?.playing ? nextBarTime(M.current) : 0), now());
      const v = startCue(id, { at: t, volume, loop: false });
      if (!v) return null;
      const g = musicFx.loops.gain, end = t + v.entry.buffer.duration;
      try { g.cancelScheduledValues(t); } catch { /* fine */ }
      g.setTargetAtTime(depth, t, 0.03);
      g.setTargetAtTime(1, Math.max(t + 0.2, end - Math.min(release, v.entry.buffer.duration * 0.5)), release / 3);
      emit('stinger', { id, at: t });
      return v;
    },
    /** add / remove a synchronised layer on top of the current loop (starts on the next bar, same loop length assumed). */
    layer(id, on = true, { fade = 1.5, volume = 1, onBar = true } = {}) {
      if (!ensure()) return null;
      const have = M.layers.get(id);
      if (!on) { if (have) { have.stop(fade); M.layers.delete(id); } return null; }
      if (have?.playing) return have;
      const t = onBar && M.current?.playing ? nextBarTime(M.current) : now() + 0.03;
      const cur = M.current;
      // keep the layer phase-locked to the loop: start it at the offset the loop will be at
      const offset = cur?.playing && cur.loop ? cuePosition(cur, t) % (sounds.get(id)?.buffer?.duration || 1) : 0;
      const v = startCue(id, { at: t, fade, volume, loop: true, offset });
      if (v) M.layers.set(id, v);
      return v;
    },
    /** phase switch for the fight. Cue ids come from the music manifest ("phases": {"1": {cue, stinger}, ...}) or the defaults. */
    setPhase(n, opts = {}) {
      const table = manifests.music?.meta?.phases || { 1: { cue: 'mus_fight_p1' }, 2: { cue: 'mus_fight_p2', stinger: 'mus_stance_sting' } };
      const p = table[n]; if (!p) { warnOnce(`phase:${n}`, `no music phase ${n}`); return 0; }
      const spec = typeof p === 'string' ? { cue: p } : p;
      M.phase = Number(n);
      emit('phase', { phase: M.phase, cue: spec.cue });
      if (!M.current?.playing) { music.play(spec.cue, { fade: opts.fade ?? 0.05 }); return now(); }
      return music.crossfadeTo(spec.cue, { onBar: true, stinger: sounds.get(spec.stinger)?.buffer ? spec.stinger : null, ...opts });
    },
    stop({ fade = 1.5, at } = {}) {
      const t = Math.max(at ?? 0, now());
      M.current?.stop(fade, t); M.current = null; M.phase = 0;
      for (const [id, v] of M.layers) { v.stop(fade, t); M.layers.delete(id); }
    },
    /** hard cut to silence (victory blow) */
    cut() { music.stop({ fade: 0.03 }); },
    /** low-pass the loops (player death: 400 Hz over 1.5 s). Pass 20000 to open it again. */
    setLowpass(hz = 20000, t = 1.5) { if (ensure()) ramp(musicFx.lp.frequency, hz, t); },
    /** seconds until the next bar line of the playing cue (0 when nothing tempo-mapped plays) */
    timeToNextBar() { return M.current?.playing && M.current.entry.barSeconds ? nextBarTime(M.current) - now() : 0; },
    position() { return M.current?.playing ? cuePosition(M.current) : 0; },
    has: (id) => !!sounds.get(id)?.buffer,
  };

  // ---- vo ----
  const V = { queue: Promise.resolve(), active: null, subs: [], token: 0 };
  function estimateDuration(text) { return clamp(0.6 + (text || '').split(/\s+/).filter(Boolean).length * 0.38, 1.2, 9); }
  function segmentsOf(e, dur) {
    // manifest may time the line in pieces: "segments": [{t0, t1, text}] (seconds from the start of the file)
    if (Array.isArray(e.segments) && e.segments.length) return e.segments.map((s) => ({ text: s.text, t0: s.t0 ?? s.start ?? 0, t1: s.t1 ?? s.end ?? dur }));
    return e.text ? [{ text: e.text, t0: 0, t1: (e.speechSeconds ? Math.min(dur, e.speechSeconds) : dur) + (e.hold ?? 0.3) }] : [];
  }
  const vo = {
    /** speak a line. Resolves {id, played, start, end} when it finishes (also when the file is missing: the subtitle
     *  still runs for the estimated duration, so cutscene timing holds). opts: position|object (positional bark),
     *  at (context time), queue (default true: wait for the line in progress; false interrupts), duck (default true), volume. */
    say(id, opts = {}) {
      const run = () => new Promise((done) => {
        const e = sounds.get(id) || { id, text: opts.text || '', volume: 1 };
        if (!ensure()) { done({ id, played: false }); return; }
        const has = !!e.buffer;
        if (!has) warnOnce(`play:${id}`, `vo line "${id}" is not loaded; showing its subtitle only`);
        const start = Math.max(opts.at ?? 0, now() + 0.02);
        const rate0 = opts.rate ?? 1, rate1 = opts.rateTo ?? rate0; // a line may start slow and ease to another speed
        const dur = (has ? e.buffer.duration : e.duration || estimateDuration(e.text)) / ((rate0 + rate1) / 2);
        const end = start + dur;
        const token = ++V.token;
        const key = `vo:${token}`;
        const wantDuck = opts.duck !== false;
        const v = has ? startVoice(e, { bus: 'vo', dest: e.wet ? voWet : undefined, at: start, volume: opts.volume ?? 1, position: opts.position, object: opts.object, priority: 'vo', protected: true, refDistance: opts.refDistance ?? 6, rolloff: 0.8, rate: rate0 }) : null;
        if (v && rate1 !== rate0) v.setRate?.(rate1, opts.rateTime ?? dur * 0.8);
        const line = { id, token, voice: v, start, end, done: false, finish(played) {
          if (line.done) return; line.done = true;
          V.subs = V.subs.filter((s) => { if (s.token !== token) return true; if (s.shown && !s.hidden) emit('subtitleEnd', s.event); return false; });
          if (wantDuck) unduck(key);
          if (V.active === line) V.active = null;
          emit('voEnd', { id, played });
          done({ id, played, start, end });
        } };
        V.active = line;
        segmentsOf(e, dur).forEach((s, index) => V.subs.push({ token, shown: false, hidden: false, event: { id, index, text: s.text, start: start + s.t0, end: start + s.t1 } }));
        if (wantDuck) V.subs.push({ token, duckAt: start - 0.08, key });
        line.timeoutAt = end + (e.hold ?? 0.25);
        emit('voStart', { id, start, end, text: e.text || '' });
        if (v && v !== NOOP_HANDLE) v.ended.then(() => { line.voiceEnded = true; });
      });
      if (opts.overlap) { const prev = V.active; if (prev) prev.finish(true); V.queue = run(); return V.queue; } // the earlier line keeps sounding underneath
      if (opts.queue === false) { vo.stop(); V.queue = run(); return V.queue; }
      const p = V.queue.then(run); V.queue = p.catch(() => {}); return p;
    },
    /** say several lines back to back; resolves with the list of results */
    async sequence(ids, opts = {}) { const out = []; for (const id of ids) out.push(await vo.say(id, opts)); return out; },
    stop() { const a = V.active; if (a) { a.voice?.stop?.(0.08); a.finish(false); } },
    get speaking() { return !!V.active; },
    text: (id) => sounds.get(id)?.text ?? '',
    has: (id) => !!sounds.get(id)?.buffer,
  };

  // subtitle / duck clock: runs on the audio clock so it cannot drift from the VO (and freezes with it when suspended)
  function tick() {
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    for (const s of V.subs) {
      if (s.key) { if (!s.fired && t >= s.duckAt) { s.fired = true; duck(s.key, { music: 0.85, ambience: 0.6, sfx: 0.8 }); } continue; }
      if (!s.shown && t >= s.event.start) { s.shown = true; emit('subtitle', s.event); }
      if (s.shown && !s.hidden && t >= s.event.end) { s.hidden = true; emit('subtitleEnd', s.event); }
    }
    const a = V.active;
    if (a && t >= a.timeoutAt) a.finish(!!a.voice && a.voice !== NOOP_HANDLE);
  }

  // ---- listener + attached emitters ----
  function update() {
    if (!ctx) return;
    tick();
    const l = ctx.listener, e = camera?.matrixWorld?.elements;
    if (e) {
      let fx = -e[8], fy = -e[9], fz = -e[10]; const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
      let ux = e[4], uy = e[5], uz = e[6]; const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
      if (l.positionX) {
        const t = ctx.currentTime, k = 0.02;
        l.positionX.setTargetAtTime(e[12], t, k); l.positionY.setTargetAtTime(e[13], t, k); l.positionZ.setTargetAtTime(e[14], t, k);
        l.forwardX.setTargetAtTime(fx, t, k); l.forwardY.setTargetAtTime(fy, t, k); l.forwardZ.setTargetAtTime(fz, t, k);
        l.upX.setTargetAtTime(ux, t, k); l.upY.setTargetAtTime(uy, t, k); l.upZ.setTargetAtTime(uz, t, k);
      } else { l.setPosition(e[12], e[13], e[14]); l.setOrientation(fx, fy, fz, ux, uy, uz); }
    }
    for (const v of attached) if (posOf(v.object, tmp)) setPannerPos(v.panner, tmp);
  }

  // ---- zones, volumes, lifecycle ----
  function setZone(name, { fade = 1.2 } = {}) {
    if (!zones[name]) { warnOnce(`zone:${name}`, `unknown reverb zone "${name}"`); return; }
    zone = name;
    if (ctx) for (const b of BUSES) ramp(bus[b].send.gain, zones[name][b] ?? 0, fade);
    emit('zone', { zone: name });
  }
  function setVolume(name, v) {
    if (!(name in volumes)) return;
    volumes[name] = clamp(v, 0, 1.5); persist();
    if (!ctx) return;
    if (name === 'master') ramp(master.gain, muted ? 0 : volumes.master, 0.05); else { ramp(bus[name].out.gain, volumes[name], 0.05); if (name === 'vo') ramp(voWetOut.gain, volumes.vo, 0.05); }
  }
  function setMuted(m) { muted = !!m; persist(); if (ctx) ramp(master.gain, muted ? 0 : volumes.master, 0.05); }
  /** call inside the first user gesture (click / keydown). Safe to call again. */
  async function unlock() {
    if (!ensure()) return false;
    try { if (ctx.state !== 'running' && !userPaused && !document.hidden) await ctx.resume(); } catch (err) { warnOnce('resume', `could not resume the audio context: ${err.message}`); }
    unlocked = ctx.state === 'running' || unlocked;
    if (unlocked) emit('unlock', {});
    return unlocked;
  }
  function onVisibility() {
    if (!ctx || !unlocked || userPaused) return;
    if (document.hidden) ctx.suspend().catch(() => {}); else ctx.resume().catch(() => {});
  }
  function pause() { userPaused = true; return ctx?.suspend().catch(() => {}); }
  function resume() { userPaused = false; return ctx && unlocked && !document.hidden ? ctx.resume().catch(() => {}) : undefined; }
  /** full reset of everything that sounds (respawn): music, loops, vo, ducks. Buffers stay loaded. */
  function stopAll({ fade = 0.3 } = {}) {
    vo.stop(); music.stop({ fade });
    for (const v of [...voices]) v.stop(fade);
    ducks.clear(); applyDucks();
    if (ctx) { music.setLowpass(20000, 0.2); ramp(musicFx.loops.gain, 1, 0.2); }
  }
  function dispose() {
    if (disposed) return;
    stopAll({ fade: 0 });
    disposed = true;
    clearInterval(tickTimer);
    document.removeEventListener('visibilitychange', onVisibility);
    for (const v of [...voices]) { try { v.src.onended = null; v.src.stop(); v.src.disconnect(); } catch { /* gone */ } }
    voices.clear(); attached.clear(); V.subs = []; listeners.clear();
    for (const e of sounds.values()) e.buffer = null;
    sounds.clear(); groups.clear();
    if (ctx && !context) ctx.close().catch(() => {});
    ctx = null;
  }

  const api = {
    sfx, music, vo,
    load, preload, addBuffer, unlock,
    /** output level after the limiter: {rms, peak} of the last ~40 ms (0 when nothing sounds or the context is suspended) */
    meter() {
      if (!analyser) return { rms: 0, peak: 0 };
      meterBuf ||= new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(meterBuf);
      let sum = 0, peak = 0;
      for (let i = 0; i < meterBuf.length; i++) { const a = Math.abs(meterBuf[i]); sum += a * a; if (a > peak) peak = a; }
      return { rms: Math.sqrt(sum / meterBuf.length), peak };
    },
    voiceIds: () => [...voices].map((v) => v.id), update, pause, resume, stopAll, dispose,
    setZone, get zone() { return zone; },
    setVolume, getVolume: (name) => volumes[name], setMuted, get muted() { return muted; }, volumes: () => ({ ...volumes }),
    duck, unduck,
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); return () => listeners.get(name)?.delete(fn); },
    get context() { return ctx; },
    get time() { return now(); },
    get unlocked() { return unlocked; },
    get manifests() { return manifests; },
    setCamera(c) { camera = c; },
    list(kind) { return [...sounds.values()].filter((e) => !kind || e.kind === kind); },
    get(id) { return sounds.get(id) || null; },
    groups: () => new Map(groups),
    /** graph summary for tests and the lab */
    debug() {
      return {
        built: !!ctx, state: ctx?.state ?? 'none', sampleRate: ctx?.sampleRate ?? 0, unlocked, zone, muted,
        buses: Object.fromEntries(BUSES.map((b) => [b, ctx ? { volume: bus[b].out.gain.value, duck: bus[b].duckDepth, send: zones[zone]?.[b] ?? 0 } : null])),
        master: ctx ? master.gain.value : 0, limiter: !!limiter, limiterReduction: limiter?.reduction ?? 0, reverbSeconds: reverb?.buffer?.duration ?? 0,
        voices: voices.size, attached: attached.size, sounds: sounds.size, decoded: [...sounds.values()].filter((e) => e.buffer).length,
        music: { cue: M.current?.id ?? null, phase: M.phase, position: music.position(), layers: [...M.layers.keys()] }, speaking: !!V.active,
      };
    },
  };
  return api;
}

export { BUSES, DEFAULT_VOLUMES, DEFAULT_ZONES, PRIORITY, normaliseManifest };
