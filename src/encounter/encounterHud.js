// Encounter overlays (DOM): letterbox bars, subtitles, the name card, the skip prompt, phase pips on the boss bar,
// the reward line, the inscription panel and a small debug panel. The boss bar itself, banners, the prompt line and
// the lock-on reticle are the game HUD's (src/hud.js: hud.boss, hud.banner, hud.prompt).
const CSS = `
#enc-bars i { position: fixed; left: 0; right: 0; height: 0; background: #000; z-index: 30; pointer-events: none; }
#enc-bars i.t { top: 0; } #enc-bars i.b { bottom: 0; }
#enc-sub { position: fixed; left: 10%; right: 10%; bottom: 15%; text-align: center; font: italic 3.1vh var(--serif, Georgia, serif); letter-spacing: .03em; color: #efe6d2; text-shadow: 0 1px 5px #000, 0 0 14px rgba(0,0,0,.85); opacity: 0; transition: opacity .25s; z-index: 31; pointer-events: none; }
#enc-title { position: fixed; left: 0; right: 0; bottom: 27%; text-align: center; opacity: 0; z-index: 31; pointer-events: none; }
#enc-title .t { font: 300 4.5vh var(--serif, Georgia, serif); font-variant: small-caps; letter-spacing: .3em; margin-right: -.3em; color: #efe6d2; text-shadow: 0 2px 10px #000, 0 0 30px rgba(0,0,0,.8); }
#enc-title .r { width: 26vw; height: 1px; margin: 1.1vh auto 1vh; background: linear-gradient(90deg, rgba(217,194,135,0), rgba(217,194,135,.85), rgba(217,194,135,0)); }
#enc-title .e { font: italic 2vh var(--serif, Georgia, serif); letter-spacing: .14em; color: #cdbf9f; text-shadow: 0 1px 6px #000; }
#enc-skip { position: fixed; right: 3.2%; bottom: 3.4%; font: 15px var(--serif, Georgia, serif); letter-spacing: .12em; color: #d8ccb0; opacity: 0; transition: opacity .3s; z-index: 32; pointer-events: none; text-shadow: 0 1px 4px #000; }
#enc-skip kbd { display: inline-block; min-width: 1.5em; text-align: center; border: 1px solid rgba(216,204,176,.6); border-radius: 3px; padding: 0 5px; margin-right: 8px; font: 13px ui-monospace, Menlo, monospace; }
#enc-skip .p { display: block; height: 2px; margin-top: 5px; background: rgba(216,204,176,.25); } #enc-skip .p i { display: block; height: 100%; width: 0; background: #d8ccb0; }
#enc-reward { position: fixed; left: 0; right: 0; bottom: 21%; text-align: center; font: italic 2.3vh var(--serif, Georgia, serif); letter-spacing: .1em; color: #d9c287; text-shadow: 0 1px 5px #000; opacity: 0; transition: opacity 1s; z-index: 42; pointer-events: none; }
#enc-read { position: fixed; left: 50%; top: 30%; transform: translateX(-50%); max-width: 70vw; padding: 3vh 4vw; text-align: center; background: radial-gradient(ellipse at center, rgba(0,0,0,.78), rgba(0,0,0,0) 72%); opacity: 0; transition: opacity .5s; z-index: 33; pointer-events: none; }
#enc-read .a { font: 3.2vh var(--serif, Georgia, serif); letter-spacing: .22em; color: #e6dcc4; line-height: 1.7; text-shadow: 0 1px 6px #000; }
#enc-read .s { margin-top: 2.2vh; font: italic 2.1vh var(--serif, Georgia, serif); letter-spacing: .1em; color: #a89c84; white-space: pre-wrap; }
#hud #boss .name { justify-content: flex-start; align-items: baseline; } #hud #boss .total { margin-left: auto; }
#boss .pips { display: inline-block; margin-left: 12px; vertical-align: middle; }
#boss .pips i { display: inline-block; width: 7px; height: 7px; margin-right: 5px; transform: rotate(45deg); border: 1px solid rgba(236,228,210,.75); background: rgba(236,228,210,.85); }
#boss .pips i.off { background: transparent; border-color: rgba(236,228,210,.35); }
#boss .pips i.hot { background: #e2772e; border-color: #ffb46a; box-shadow: 0 0 6px rgba(255,140,60,.9); }
#enc-debug { position: fixed; left: 14px; top: 104px; min-width: 300px; max-width: 420px; padding: 10px 12px; background: rgba(8,12,14,.8); border: 1px solid rgba(140,200,210,.2); border-radius: 6px; font: 11px/1.5 ui-monospace, Menlo, monospace; color: #cfe0e2; white-space: pre; display: none; z-index: 45; pointer-events: none; }
`;

export function createEncounterHud({ hud }) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const mk = (id, html = '') => { const d = document.createElement('div'); d.id = id; d.innerHTML = html; document.body.appendChild(d); return d; };
  const bars = mk('enc-bars', '<i class="t"></i><i class="b"></i>');
  const sub = mk('enc-sub');
  const title = mk('enc-title', '<div class="t"></div><div class="r"></div><div class="e"></div>');
  const skip = mk('enc-skip', '<kbd>E</kbd>hold to skip<span class="p"><i></i></span>');
  const reward = mk('enc-reward');
  const read = mk('enc-read', '<div class="a"></div><div class="s"></div>');
  const debug = mk('enc-debug');
  const bossName = document.querySelector('#boss .name .n');
  let pips = null;
  if (bossName) { pips = document.createElement('span'); pips.className = 'pips'; bossName.after(pips); }
  let barAmt = 0, barWant = 0, barRate = 2, barScale = 1, ratio = 2.39;
  let subUntil = -1, clock = 0, hudHidden = false;
  const api = {
    el: { bars, sub, title, skip, reward, read, debug },
    /** letterbox: on / off, eased over `time` seconds; scale 0.5 = half-height bars (retry intro) */
    letterbox(on, { time = 0.5, ratio: r = 2.39, scale = 1, instant = false } = {}) {
      barWant = on ? 1 : 0; barRate = 1 / Math.max(time, 0.01); if (on) { ratio = r; barScale = scale; }
      if (instant) barAmt = barWant;
    },
    get letterboxAmount() { return barAmt; },
    /** the picture area's bar height in px at full letterbox */
    barHeight() { return Math.max(0, (window.innerHeight - window.innerWidth / ratio) / 2) * barScale; },
    subtitle(text, seconds = 3) {
      if (!text) { sub.style.opacity = 0; subUntil = -1; return; }
      sub.textContent = text; sub.style.opacity = 1; subUntil = clock + seconds;
    },
    titleCard(t, e, opacity) { if (t != null) { title.children[0].textContent = t; title.children[2].textContent = e || ''; } title.style.opacity = String(opacity); },
    skipPrompt(visible, progress = 0) { skip.style.opacity = visible ? 0.85 : 0; skip.querySelector('.p i').style.width = `${Math.round(progress * 100)}%`; },
    reward(text, on) { if (text) reward.textContent = text; reward.style.opacity = on ? 1 : 0; },
    inscription(lines, scratch, on) {
      if (lines) { read.children[0].innerHTML = lines.map((l) => l.replace(/</g, '&lt;')).join('<br>'); read.children[1].textContent = (scratch || []).join('\n'); }
      read.style.opacity = on ? 1 : 0;
    },
    /** phase pips beside the boss name: n pips, `phase` of them spent/lit (phase 2 = the second pip burns) */
    phase(phase, count = 2) {
      if (!pips) return;
      pips.innerHTML = Array.from({ length: count }, (_, i) => `<i class="${i < phase ? (i === phase - 1 && phase > 1 ? 'hot' : '') : 'off'}"></i>`).join('');
    },
    /** hide the game HUD (vitals, bar, reticle) during cutscenes */
    hideGameHud(on) { if (on === hudHidden) return; hudHidden = on; hud.el.style.visibility = on ? 'hidden' : ''; },
    debugVisible: false,
    toggleDebug(on = !api.debugVisible) { api.debugVisible = on; debug.style.display = on ? 'block' : 'none'; },
    debugText(t) { if (api.debugVisible) debug.textContent = t; },
    update(dt) {
      clock += dt;
      if (barAmt !== barWant) barAmt = barWant > barAmt ? Math.min(barAmt + dt * barRate, 1) : Math.max(barAmt - dt * barRate, 0);
      const e = barAmt * barAmt * (3 - 2 * barAmt);
      const h = `${(api.barHeight() * e).toFixed(1)}px`;
      if (bars._h !== h) { bars._h = h; bars.children[0].style.height = h; bars.children[1].style.height = h; }
      if (subUntil >= 0 && clock > subUntil) { sub.style.opacity = 0; subUntil = -1; }
      // subtitles sit inside the picture, just above the lower bar
      const sb = `${(api.barHeight() * e + window.innerHeight * 0.045).toFixed(0)}px`;
      if (sub._b !== sb) { sub._b = sb; sub.style.bottom = sb; }
    },
    reset() { api.subtitle(null); api.titleCard(null, null, 0); api.skipPrompt(false); api.reward(null, false); api.inscription(null, null, false); api.letterbox(false, { instant: true }); api.hideGameHud(false); },
  };
  return api;
}
