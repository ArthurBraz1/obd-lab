// Language switch (English / Português). The interface is written in English; this layer swaps every text the page
// shows for its Portuguese version as it appears (including text generated later), and restores it when switched back.
//  · Hand-written dictionary (pt-BR.tsv): exact phrases and patterns where {n} is any number and {*} any text.
//  · Anything not in the dictionary (mostly long explanations) goes to Chrome's on-device translator when the
//    browser has one; results are cached. Without it, those texts stay in English.
import TSV from './pt-BR.tsv?raw';

const NUM = /[-+−]?\d+(?:[.,]\d+)*/g;
const exact = new Map(), patterns = [];
for (const line of TSV.split('\n')) {
  const i = line.indexOf('\t'); if (i < 1) continue;
  const en = line.slice(0, i).trim(), pt = line.slice(i + 1).trim(); if (!en || !pt) continue;
  if (en.includes('{*}')) {
    const re = new RegExp('^' + en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{\\\*\\\}/g, '([A-Za-zÀ-ÿ][^]*?)').replace(/\\\{n\\\}/g, '([-+−]?\\d+(?:[.,]\\d+)*)') + '$');
    patterns.push({ re, en, pt });
  } else exact.set(en, pt);
}

const KEY = 'obdlab.lang', MT = 'obdlab.mt.pt';
export let LANG = (() => { try { return localStorage.getItem(KEY) || (navigator.language?.startsWith('pt') ? 'pt' : 'en'); } catch { return 'en'; } })();
const orig = new WeakMap(), origAttr = new WeakMap();
let mtCache = {}; try { mtCache = JSON.parse(localStorage.getItem(MT) || '{}'); } catch {}

/** Portuguese for one English string, or null if unknown. */
export function tr(s) {
  const t = s.replace(/\s+/g, ' ').trim(); if (!t) return null;
  if (exact.has(t)) return exact.get(t);
  const nums = t.match(NUM) || [], k = t.replace(NUM, '{n}');
  if (exact.has(k)) { let j = 0; return exact.get(k).replace(/\{n\}/g, () => nums[j++] ?? ''); }
  for (const p of patterns) {
    const m = t.match(p.re); if (!m) continue;
    const caps = m.slice(1); let j = 0;
    // {*} parts are translated too when they are known phrases (e.g. sensor names)
    return p.pt.replace(/\{\*\}|\{n\}/g, tok => { const v = caps[j++] ?? ''; return tok === '{*}' ? (tr(v) || v) : v; });
  }
  if (mtCache[t]) return mtCache[t];
  return null;
}

// ---- on-device machine translation for the leftovers (Chrome's Translator API) ----
let mt = null, mtReady = null; const pending = new Map();
// Chrome downloads the language pack once; that first download must start from a click (the language button)
function prepareMT() {
  if (mt || !('Translator' in self)) return mtReady || Promise.resolve(null);
  mtReady = (async () => { try { const a = await Translator.availability({ sourceLanguage: 'en', targetLanguage: 'pt' }); if (a === 'unavailable') return null; mt = await Translator.create({ sourceLanguage: 'en', targetLanguage: 'pt' }); return mt; } catch { mtReady = null; return null; } })();
  return mtReady;
}
async function machine(t) {
  await prepareMT();
  if (!mt) return null;
  if (!pending.has(t)) pending.set(t, mt.translate(t).then(r => { mtCache[t] = r; try { localStorage.setItem(MT, JSON.stringify(mtCache)); } catch {} return r; }).catch(() => null));
  return pending.get(t);
}

const SKIP = 'script,style,textarea,code,pre,[data-no-tr],.modebar';
function doText(n) {
  const p = n.parentElement; if (!p || p.closest(SKIP)) return;
  if (!orig.has(n)) orig.set(n, n.nodeValue);
  const en = orig.get(n);
  if (LANG === 'en') { if (n.nodeValue !== en) n.nodeValue = en; return; }
  if (!/[A-Za-z]{2}/.test(en)) return;
  const t = tr(en), lead = en.match(/^\s*/)[0], trail = en.match(/\s*$/)[0];
  if (t) { const v = lead + t + trail; if (n.nodeValue !== v) n.nodeValue = v; return; }
  if (en.trim().split(/\s+/).length >= 3) machine(en.replace(/\s+/g, ' ').trim()).then(r => { if (r && LANG === 'pt' && orig.get(n) === en) n.nodeValue = lead + r + trail; });
}
const ATTRS = ['title', 'placeholder', 'aria-label'];
function doAttrs(el) {
  if (el.closest(SKIP)) return;
  let o = origAttr.get(el); if (!o) { o = {}; origAttr.set(el, o); }
  for (const a of ATTRS) {
    if (!el.hasAttribute(a)) continue;
    const cur = el.getAttribute(a);
    if (!(a in o) || (cur !== o[a] && cur !== tr(o[a]))) o[a] = cur;   // the page changed it: new original
    const v = LANG === 'pt' ? (tr(o[a]) || o[a]) : o[a];
    if (cur !== v) el.setAttribute(a, v);
  }
}
function walk(root) {
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1) return;
  doAttrs(root);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n; while ((n = w.nextNode())) n.nodeType === 3 ? doText(n) : doAttrs(n);
}

let busy = false;
const mo = new MutationObserver(list => {
  if (busy) return; busy = true;
  try {
    for (const m of list) {
      if (m.type === 'characterData') { const n = m.target, v = n.nodeValue.trim(); if (orig.has(n) && v !== orig.get(n).trim() && v !== (tr(orig.get(n)) || '').trim()) orig.set(n, n.nodeValue); doText(n); }
      else if (m.type === 'attributes') doAttrs(m.target);
      else m.addedNodes.forEach(walk);
    }
  } finally { busy = false; }
});

export function setLang(l) {
  LANG = l; try { localStorage.setItem(KEY, l); } catch {}
  document.documentElement.lang = l === 'pt' ? 'pt-BR' : 'en';
  busy = true; try { walk(document.body); } finally { busy = false; }
  document.dispatchEvent(new CustomEvent('langchange', { detail: l }));
}

/** Starts translating and adds the language button (into `slot`, or the top-right corner). */
export function initI18n(slot) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'btn'; b.dataset.noTr = '';
  const label = () => { b.textContent = LANG === 'pt' ? 'English' : 'Português'; b.title = LANG === 'pt' ? 'Switch to English' : 'Mudar para português'; };
  b.onclick = () => { const to = LANG === 'pt' ? 'en' : 'pt'; if (to === 'pt') prepareMT().then(() => { if (LANG === 'pt') setLang('pt'); }); setLang(to); label(); };
  label();
  (slot || document.body).appendChild(b);
  mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  if (LANG !== 'en') setLang(LANG); else document.documentElement.lang = 'en';
  return b;
}
