// Fuel maths shared by the Lab (log analysis) and the phone coach (live economy and trip totals).
//
// Fuel flow, best source first:
//   1. fuel rate reported by the ECU (PID 5E)
//   2. air mass from the MAF sensor (PID 10)
//   3. air mass from absolute load (PID 43): the ECU's own air estimate, built from its real VE table
//   4. speed-density from MAP, IAT and rpm with an assumed volumetric efficiency (VE)
// then fuel = air × (1 + fuel trims) ÷ (stoichiometric AFR of the blend × commanded lambda), zero during fuel cut.
/* eslint-disable */
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// Brazilian pump fuels. Gasolina C is pure gasoline plus anhydrous ethanol (30 % by law since Aug 2025; the owner can
// set what their station sells, e.g. 32 %). Etanol hidratado is ~95 % ethanol.
export const GAS_C_ETH = 30, HYD_ETH = 95;
const AFR_PURE = 14.7, DENS_PURE = 745, AFR_ANH = 9.0, DENS_ANH = 791, AFR_E = 8.4, DENS_E = 809;   // stoichiometric AFR, density g/L

/** Gasolina C with gasEth % anhydrous ethanol by volume. */
export function gasolinaC(gasEth = GAS_C_ETH) {
  const v = clamp((+gasEth || 0) / 100, 0, 0.5), d = (1 - v) * DENS_PURE + v * DENS_ANH, m = v * DENS_ANH / d;
  return { afr: (1 - m) * AFR_PURE + m * AFR_ANH, dens: d };
}
/** eth: share of etanol hidratado in the tank by volume, 0 = only gasolina C, 100 = only etanol. */
export function blend(eth = 0, gasEth = GAS_C_ETH) {
  const G = gasolinaC(gasEth), x = clamp((+eth || 0) / 100, 0, 1), d = (1 - x) * G.dens + x * DENS_E, m = x * DENS_E / d;
  return { afr: (1 - m) * G.afr + m * AFR_E, dens: d, x, eth: x * 100 };
}
/** ECU ethanol reading (PID 52, % of alcohol in the fuel) → tank share of etanol hidratado, in steps of 5. */
export const ethFromEcu = (pct, gasEth = GAS_C_ETH) => Math.round(clamp((pct - gasEth) / (HYD_ETH - gasEth), 0, 1) * 20) * 5;
/** The ECU ethanol reading expected for a tank share (for the "doesn't match" check). */
export const ecuForEth = (eth, gasEth = GAS_C_ETH) => gasEth + (HYD_ETH - gasEth) * (eth || 0) / 100;

/** What's in the tank at time `at`, from the fill-up log: share of etanol (0–100, steps of 5) or null if no fill-up before.
 *  Each fill mixes with what was left: a full-tank fill of L litres found (tank − L) litres of the previous blend;
 *  a partial fill is treated the same way (the level before it isn't known). */
export function tankBlend(fillups, at, tankL) {
  const T = tankL > 10 ? tankL : 50;
  const f = (fillups || []).filter(x => !x.deleted && (x.fuel === 'gasolina' || x.fuel === 'etanol') && x.litres > 0 && (x.at || 0) <= at).sort((a, b) => a.at - b.at);
  if (!f.length) return null;
  let b = f[0].fuel === 'etanol' ? 1 : 0;
  for (const x of f.slice(1)) { const add = Math.min(x.litres, T), left = T - add; b = (left * b + add * (x.fuel === 'etanol' ? 1 : 0)) / T; }
  return Math.round(b * 20) * 5;
}

/** Short + long-term trims (%) → multiplier on the fuel. Missing trims count as 0; capped at ±25 %. */
export function trimFactor(stft, ltft) {
  const s = (isFinite(stft) ? stft : 0) + (isFinite(ltft) ? ltft : 0);
  return 1 + clamp(s, -25, 25) / 100;
}
/** Commanded lambda, or 1 when missing or implausible. */
export const lambdaOr1 = l => (isFinite(l) && l > 0.6 && l < 1.4 ? l : 1);

/** SAE J1979 absolute load: air mass per intake stroke ÷ (1.184 g/L × cylinder volume). → engine air flow in g/s. */
export const airFromAbsLoad = (loadAbs, rpm, cc) => loadAbs / 100 * 1.184 * (cc / 1000) * rpm / 120;
/** Ideal gas law with an assumed volumetric efficiency. MAP in kPa, IAT in °C. → g/s. */
export const airSpeedDensity = (map, iat, rpm, cc, ve) => map * 1000 / (287.05 * ((isFinite(iat) ? iat : 35) + 273.15)) * (cc / 1e6) * (ve || 0.8) * rpm / 120 * 1000;

/** Litres per hour from air (g/s) with trims, lambda and the blend. */
export const litresPerHour = (air, { stft, ltft, lambda, fuel }) => air * trimFactor(stft, ltft) / (fuel.afr * lambdaOr1(lambda)) * 3600 / fuel.dens;

// ---------- prices ----------
// Shared by both cars (road/prices.json): { gasolina:{price, at}, etanol:{price, at} }.
// The newest of the price typed in and the prices of logged fill-ups wins, per fuel.
export function currentPrices(doc, fillups = []) {
  const out = {};
  for (const k of ['gasolina', 'etanol']) {
    let best = doc?.[k]?.price > 0 ? { price: +doc[k].price, at: doc[k].at || 0, src: 'typed' } : null;
    for (const f of fillups) if (!f.deleted && f.fuel === k && f.price > 0 && (!best || (f.at || 0) > best.at)) best = { price: +f.price, at: f.at || 0, src: 'fill-up' };
    out[k] = best;
  }
  return out;
}
/** R$ per litre of the blend in the tank (eth = share of etanol hidratado, 0–100). NaN when a needed price is missing. */
export function blendPrice(prices, eth = 0) {
  const x = clamp((+eth || 0) / 100, 0, 1), g = prices?.gasolina?.price, e = prices?.etanol?.price;
  if (x === 0) return g > 0 ? g : NaN;
  if (x === 1) return e > 0 ? e : NaN;
  return g > 0 && e > 0 ? (1 - x) * g + x * e : NaN;
}
