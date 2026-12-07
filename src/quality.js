import { urlParams } from './build.js';
// Quality tiers, the pixel cap and dynamic resolution (soulslike_design.md 6.2 / 6.3 steps 3 and 14).
//   ?quality=high|medium|low|auto   (also remembered in localStorage; the Y key cycles auto -> high -> medium -> low)
//   ?drs=0                          turn dynamic resolution off (screenshots, benchmarks)
// 'auto' times a few real frames of the finished scene behind the loading screen and picks the tier from that.

export const TIERS = {
  // internal pixels <= 2560x1440 worth whatever the display's DPR; the look of the scene is the reference
  high: { maxPixels: 3.7e6, maxDpr: 2, msaa: 4, ao: true, aoScale: 1, aoSamples: 12, bloom: true, shadowSize: 2048, shadowBlur: 12, grass: 1, clothSubsteps: 10, shadowReceivers: true, minScale: 0.9 }, // minScale: dynamic resolution may only drop 10% on High (was 30%: the fight looked soft)
  // integrated / laptop GPUs: 1080p - 1440p, MSAA x2, half-resolution AO, half the grass
  medium: { maxPixels: 2.6e6, maxDpr: 1.5, msaa: 2, ao: true, aoScale: 0.5, aoSamples: 12, bloom: true, shadowSize: 2048, shadowBlur: 8, grass: 0.5, clothSubsteps: 8, shadowReceivers: false, minScale: 0.6 },
  // fallback: 720p - 900p, no MSAA / AO, small shadow map
  low: { maxPixels: 1.3e6, maxDpr: 1, msaa: 0, ao: false, aoScale: 0.5, aoSamples: 8, bloom: true, shadowSize: 1024, shadowBlur: 6, grass: 0.2, clothSubsteps: 6, shadowReceivers: false, minScale: 0.6 },
};
const ORDER = ['auto', 'high', 'medium', 'low'];
const STORE = 'blight.quality.v2'; // v2: an old stored auto / medium / low no longer overrides the High default
const params = urlParams();

export function createQuality({ renderer, camera, post, world, config, onChange }) {
  const fromUrl = params.get('quality');
  let stored = null;
  try {
    stored = window.localStorage.getItem(STORE);
  } catch {
    /* private mode */
  }
  const wanted = ORDER.includes(fromUrl) ? fromUrl : ORDER.includes(stored) ? stored : 'high'; // default is High (was auto, which could pick medium / low)
  const baseShadowRadius = world.key.shadow.radius;
  const q = {
    mode: wanted, // what the player chose ('auto' or a tier)
    tier: wanted === 'auto' ? 'high' : wanted, // what is applied
    autoPicked: null,
    benchMs: null,
    scale: 1, // dynamic resolution factor on top of the capped pixel ratio
    drs: params.get('drs') !== '0',
    pixelRatio: 1,
    get settings() {
      return TIERS[q.tier];
    },
    /** Pixel ratio for a CSS size: display DPR, capped by the tier's DPR and pixel count, times the dynamic scale. */
    ratioFor(w, h) {
      const t = TIERS[q.tier];
      const cap = Math.sqrt(t.maxPixels / Math.max(w * h, 1));
      return Math.max(0.5, Math.min(window.devicePixelRatio || 1, t.maxDpr, cap) * q.scale);
    },
    /** Apply the pixel ratio (and the size) to the renderer and the post chain. */
    resize() {
      const w = window.innerWidth, h = window.innerHeight;
      q.pixelRatio = q.ratioFor(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(q.pixelRatio);
      renderer.setSize(w, h);
      post.setSize(w, h);
    },
    apply(name) {
      const t = TIERS[name];
      if (!t) return;
      q.tier = name;
      post.setQuality({ msaa: t.msaa, ao: t.ao, aoScale: t.aoScale, aoSamples: t.aoSamples, bloom: t.bloom });
      const sh = world.key.shadow;
      if (sh.mapSize.x !== t.shadowSize) {
        sh.mapSize.set(t.shadowSize, t.shadowSize);
        sh.map?.dispose();
        sh.map = null;
        sh.mapPass?.dispose();
        sh.mapPass = null;
      }
      sh.blurSamples = t.shadowBlur;
      sh.radius = (baseShadowRadius * t.shadowSize) / 2048; // same penumbra in metres
      world.ground?.grass?.userData.setDensity?.(t.grass);
      // (baseSubsteps is set by main.js once the asset's cloth settings are in: the asset's count is the High tier's)
      if (config.cloth?.baseSubsteps) config.cloth.substeps = Math.max(4, Math.round(config.cloth.baseSubsteps * (t.clothSubsteps / 10)));
      q.scale = Math.max(q.scale, t.minScale);
      q.resize();
      onChange?.(q);
    },
    /** Player choice: 'auto' or a tier name. */
    set(mode) {
      if (!ORDER.includes(mode)) return;
      q.mode = mode;
      try {
        window.localStorage.setItem(STORE, mode);
      } catch {
        /* ignore */
      }
      q.scale = 1;
      q.apply(mode === 'auto' ? q.autoPicked || 'high' : mode);
    },
    cycle() {
      q.set(ORDER[(ORDER.indexOf(q.mode) + 1) % ORDER.length]);
      return q.mode;
    },
    /**
     * Quick GPU timing behind the loading screen: a few whole frames at the High settings, each forced to finish
     * with a 1-pixel read-back. <= 15 ms -> high (dynamic resolution covers the rest), <= 28 ms -> medium, else low. Only decides when mode is 'auto'.
     */
    benchmark(frames = 8) {
      const gl = renderer.getContext();
      const px = new Uint8Array(4);
      const times = [];
      for (let i = 0; i < frames; i++) {
        const t0 = performance.now();
        post.render(0);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        times.push(performance.now() - t0);
      }
      times.splice(0, 3); // first frames still upload / compile
      times.sort((a, b) => a - b);
      q.benchMs = times[Math.floor(times.length / 2)];
      q.autoPicked = q.benchMs <= 15 ? 'high' : q.benchMs <= 28 ? 'medium' : 'low';
      if (q.mode === 'auto' && q.autoPicked !== q.tier) q.apply(q.autoPicked);
      return q.benchMs;
    },
    // ---- dynamic resolution: steps of 0.1 between the tier's floor and 1, from the smoothed frame interval.
    // rAF only shows frame intervals (vsync hides the headroom), so going up is a probe: after 4 s at the target it
    // tries one step up, and if that step cannot hold the target it comes back and waits longer before the next try.
    _ema: 16.7,
    _over: 0,
    _under: 0,
    _wait: 4,
    _probe: 0,
    frame(realDt, frozen) {
      if (!q.drs || frozen || document.hidden || !(realDt > 0) || realDt > 0.1) return;
      const ms = realDt * 1000;
      q._ema += (ms - q._ema) * 0.1;
      const t = TIERS[q.tier];
      if (q._ema > 18.5) {
        q._over += realDt;
        q._under = 0;
        if (q._over > 0.75 && q.scale > t.minScale + 1e-3) {
          if (q._probe > 0) q._wait = Math.min(q._wait * 2, 60); // the last step up did not hold
          q._probe = 0;
          q.scale = Math.max(t.minScale, +(q.scale - 0.1).toFixed(2));
          q._over = 0;
          q._ema = 16.7;
          q.resize();
          onChange?.(q);
        }
      } else {
        q._over = 0;
        q._probe = Math.max(0, q._probe - realDt);
        if (q._ema < 17.4) q._under += realDt;
        else q._under = 0;
        if (q._under > q._wait && q.scale < 1) {
          q.scale = Math.min(1, +(q.scale + 0.1).toFixed(2));
          q._under = 0;
          q._probe = 3;
          q.resize();
          onChange?.(q);
        }
      }
    },
  };
  return q;
}
