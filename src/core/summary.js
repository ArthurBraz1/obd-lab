// Drive summary shared by the phone's summary screen and the background service's notification:
// a 0–100 score, cost, the most useful tips, and a cold-engine (thermostat) check across recent drives.
/* eslint-disable */
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const f1 = x => (isFinite(x) ? (+x).toFixed(1) : '–');

export function driveScore(T) {
  if (!T || !(T.inGearT > 30)) return null;
  const green = clamp((T.greenT || 0) / T.inGearT, 0, 1);
  const pr = (T.prompts?.up || 0) + (T.prompts?.down || 0), fo = (T.followed?.up || 0) + (T.followed?.down || 0);
  const follow = pr >= 2 ? clamp(fo / pr, 0, 1) : 1;
  const total = Math.max(1, (T.inGearT || 0) + (T.idleT || 0) + (T.neutralT || 0));
  const idle = clamp(1 - ((T.idleT || 0) / total) * 2.5, 0, 1), neutral = clamp(1 - ((T.neutralT || 0) / total) * 6, 0, 1), lug = clamp(1 - ((T.lugT || 0) / total) * 6, 0, 1);
  return Math.round(100 * (0.45 * green + 0.2 * follow + 0.15 * idle + 0.1 * neutral + 0.1 * lug));
}

/** history: [{at, maxEct, mins}] of this car's previous drives (newest last); ect: [low, high] healthy range */
export function coldStreak(history, ect = [88, 105]) {
  const long = history.filter(h => h.mins >= 12 && isFinite(h.maxEct));
  let n = 0; for (let i = long.length - 1; i >= 0 && long[i].maxEct < ect[0] - 8; i--) n++;
  return n;
}

export function summarize(T, mins, { lug = 1300, ect = [88, 105], price = 0, history = [] } = {}) {
  const km = T?.km || 0, L = T?.L || 0, kml = L > 0.01 && km > 0.1 ? km / L : NaN;
  const score = driveScore(T), cost = price > 0 && L > 0 ? L * price : NaN;
  const pr = T?.prompts || { up: 0, down: 0 }, fo = T?.followed || { up: 0, down: 0 };
  const tips = [];
  if (pr.up >= 3 && fo.up / pr.up < 0.5) tips.push('Most upshift prompts were not followed. Try changing up as soon as the ▲ appears: small engines are cheapest at low rpm with firm throttle.');
  if (T?.neutralT > 20) tips.push(`You rolled ${f1(T.neutralT)} s in neutral or with the clutch down. Stay in gear when slowing: above ~1,200 rpm the fuel is cut completely.`);
  if (T?.idleT > 180) tips.push(`${f1(T.idleT / 60)} min of idling burned about ${Math.round((T.idleL || 0) * 1000)} mL for 0 km.`);
  if (T?.lugT > 15) tips.push(`${Math.round(T.lugT)} s lugging below ${lug} rpm with the pedal down. Change down one gear instead.`);
  const cold = mins > 12 && T?.maxEct > -99 && T.maxEct < ect[0] - 5;
  const streak = coldStreak([...history, { mins, maxEct: T?.maxEct }], ect);
  if (streak >= 3) tips.unshift(`The engine stayed cold on your last ${streak} longer drives (max ${Math.round(T.maxEct)} °C, normal ${ect[0]}+). That usually means a thermostat stuck open: it raises consumption, so have it checked.`);
  else if (cold) tips.push(`Coolant never reached ${ect[0]} °C (max ${Math.round(T.maxEct)} °C). The engine stays in warm-up mode and uses more fuel: check the thermostat / coolant sensor.`);
  if (!tips.length) tips.push('Nice drive: nothing stood out.');
  return { km, L, kml, score, cost, mins, tips, coldStreak: streak, maxEct: T?.maxEct };
}
