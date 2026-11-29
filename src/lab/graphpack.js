// "Ask Claude" with every graph: renders each chart the open log supports off-screen, captures them as images and
// puts them in one PDF together with the question and the data pack, ready to attach in Claude.
import { jsPDF } from 'jspdf';

const wait = ms => new Promise(r => setTimeout(r, ms));
// charts have a transparent background: paint them onto the page's own background (light or dark theme), then JPEG
async function flatten(png, w, h) {
  const img = new Image(); img.src = png; await img.decode();
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  let bg = getComputedStyle(document.body).backgroundColor; if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') bg = '#ffffff';
  g.fillStyle = bg; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.85);
}

/** steps: [{title, tab, run}] — run() draws into the tab's panel; every Plotly chart in that panel is captured. */
export async function captureGraphs(steps, { onProgress } = {}) {
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i], panel = document.getElementById('p-' + st.tab);
    if (!panel) continue;
    onProgress?.(i + 1, steps.length, st.title);
    const was = { hidden: panel.hidden, style: panel.getAttribute('style') };
    // lay the panel out at full width but out of sight, so the charts render at a readable size
    panel.hidden = false; panel.setAttribute('style', 'position:absolute;left:-12000px;top:0;width:1200px;display:block');
    try {
      await st.run(); await wait(350);
      const plots = [...panel.querySelectorAll('.js-plotly-plot')].filter(el => el.offsetWidth > 0 && el.data?.length);
      for (const el of plots) {
        const h = Math.max(320, Math.min(el.offsetHeight || 500, 1400));
        try {
          const url = await flatten(await window.Plotly.toImage(el, { format: 'png', width: 1100, height: h, scale: 1 }), 1100, h);
          out.push({ title: st.title + (plots.length > 1 ? ` (${plots.indexOf(el) + 1}/${plots.length})` : ''), url, w: 1100, h });
        } catch (e) { console.warn('capture', st.title, e); }
      }
    } catch (e) { console.warn('render', st.title, e); }
    panel.hidden = was.hidden; if (was.style == null) panel.removeAttribute('style'); else panel.setAttribute('style', was.style);
  }
  return out;
}

export function buildPdf({ title, question, pack, images }) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' }), W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40;
  const clean = s => String(s).replace(/[^\x09\x0A\x0D\x20-\x7E -ÿ·•–—…’‘“”€]/g, '?');   // standard PDF fonts: Latin-1
  let y = M;
  const para = (txt, size = 10, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size);
    for (const line of doc.splitTextToSize(clean(txt), W - 2 * M)) { if (y > H - M) { doc.addPage(); y = M; } doc.text(line, M, y); y += size * 1.35; }
  };
  para(title, 16, true); y += 6;
  if (question) { para('Question', 12, true); para(question, 11); y += 8; }
  para(`Graphs in this file (${images.length})`, 12, true);
  images.forEach((im, i) => para(`${i + 1}. ${im.title}`, 10));
  y += 8; para('Data pack', 12, true); para(pack, 8);
  for (const [i, im] of images.entries()) {
    doc.addPage(); y = M;
    para(`${i + 1}. ${im.title}`, 12, true);
    const w = W - 2 * M, h = Math.min(im.h * w / im.w, H - y - M);
    doc.addImage(im.url, 'JPEG', M, y, h < im.h * w / im.w ? im.w * h / im.h : w, h);
  }
  return doc.output('blob');
}
