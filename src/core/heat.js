// Overheat watch: turns coolant readings into ok / hot / danger with hysteresis, so the driver hears one
// clear alarm instead of chatter. Pure and synchronous: the live session feeds it every coolant reading.
//   hot     coolant at or above `warn` (default: top of the car's healthy range), or within 2 °C of it and
//           climbing ≥ 6 °C/min (a normal fan cycle or the end of a warm-up climbs slower than that up there)
//   danger  coolant at or above `danger` (default warn + 5 °C): pull over and let it idle / switch off
// A level needs two readings in a row to start (one garbled reply never sets off the alarm) and ends only
// a few degrees below its threshold. Readings outside -40…150 °C are ignored (decode errors, not coolant).

export const HEAT_DEFAULT = { warn: 105, gap: 5 };

export function heatLimits(range, settings = {}) {
  const warn = isFinite(settings.ectWarn) && settings.ectWarn > 0 ? +settings.ectWarn
    : Array.isArray(range) && isFinite(range[1]) ? range[1] : HEAT_DEFAULT.warn;
  const danger = isFinite(settings.ectDanger) && settings.ectDanger > warn ? +settings.ectDanger : warn + HEAT_DEFAULT.gap;
  return { warn, danger };
}

export function createHeatWatch(limits = heatLimits()) {
  let L = { ...limits };
  const hist = [];                 // [t, °C] over the last ~90 s, for the rise rate
  let level = 'ok', pend = null, pendN = 0, max = -Infinity, since = 0;
  const RANK = { ok: 0, hot: 1, danger: 2 };

  function rate(t) {               // °C per minute over the last ~60 s (needs ≥ 30 s of readings)
    const old = hist.find(h => t - h[0] <= 60000);
    if (!old || t - old[0] < 30000) return 0;
    return (hist[hist.length - 1][1] - old[1]) / ((t - old[0]) / 60000);
  }

  function update(t, ect) {
    if (!isFinite(ect) || ect < -40 || ect > 150) return null;
    hist.push([t, ect]); while (hist.length && t - hist[0][0] > 90000) hist.shift();
    max = Math.max(max, ect);
    const r = rate(t);
    // what the reading says on its own, with hysteresis against the current level
    let want;
    if (ect >= L.danger || (level === 'danger' && ect > L.danger - 2)) want = 'danger';
    else if (ect >= L.warn || (r >= 6 && ect >= L.warn - 2) || (RANK[level] >= 1 && ect > L.warn - 3)) want = 'hot';
    else want = 'ok';
    if (want === level) { pend = null; pendN = 0; return null; }
    // going up needs two readings in a row; going down needs two as well (no flicker at the edge)
    if (pend === want) pendN++; else { pend = want; pendN = 1; }
    if (pendN < 2) return null;
    const from = level; level = want; pend = null; pendN = 0; since = t;
    return { level, from, ect, rate: +r.toFixed(1), ...L };
  }

  return {
    update,
    setLimits(l) { L = { ...L, ...l }; },
    get limits() { return { ...L }; },
    get level() { return level; },
    get max() { return max; },
    state(t) { return { level, ect: hist.length ? hist[hist.length - 1][1] : NaN, rate: hist.length ? +rate(t).toFixed(1) : 0, since, ...L }; },
    reset() { hist.length = 0; level = 'ok'; pend = null; pendN = 0; max = -Infinity; since = 0; },
  };
}

// one line for the driver, Portuguese for the voice and English for the screen
export function heatText(h) {
  if (!h || h.level === 'ok') return null;
  const c = Math.round(h.ect);
  return h.level === 'danger'
    ? { screen: `OVERHEATING · ${c} °C · pull over`, voice: `Atenção, motor superaquecendo, ${c} graus. Encoste com segurança e desligue o ar.` }
    : { screen: `Coolant high · ${c} °C`, voice: `Temperatura do motor alta, ${c} graus.` };
}
