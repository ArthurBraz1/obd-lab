// Phase 0 pipeline check: platform info + Google Drive round trip shared by phone and website.
import { Capacitor } from '@capacitor/core';
import { getToken, isNative } from './auth.js';
import { rootFolder, findOne, readText, writeText } from './drive.js';

const $ = s => document.querySelector(s);
const platform = isNative() ? `Android app (${Capacitor.getPlatform()})` : 'Website';
$('#env').innerHTML = `<b>${platform}</b><div class="muted">build ${__BUILD__} · ${navigator.userAgent.match(/Android [\d.]+|Windows NT [\d.]+|Mac OS X [\d_]+|Linux/)?.[0] || ''}</div>`;

const out = m => { const o = $('#out'); o.hidden = false; o.textContent = m; };
const status = (m, cls = 'muted') => { const s = $('#driveStatus'); s.textContent = m; s.className = cls; };
const NOTE = 'pipeline-check.json';

$('#btnConnect').onclick = async () => {
  try {
    status('Connecting…');
    await getToken({ interactive: true });
    const id = await rootFolder();
    status(`Connected. Folder “OBD Lab” ready (${id.slice(0, 8)}…).`, 'ok');
    $('#btnWrite').disabled = $('#btnRead').disabled = false;
  } catch (e) { status('Could not connect: ' + e.message, 'bad'); }
};

async function readNotes() {
  const root = await rootFolder();
  const f = await findOne(NOTE, root);
  return { root, notes: f ? JSON.parse(await readText(f.id)) : [] };
}

$('#btnWrite').onclick = async () => {
  try {
    const { root, notes } = await readNotes();
    notes.push({ from: platform, at: new Date().toISOString() });
    await writeText(NOTE, root, JSON.stringify(notes, null, 1));
    out(`Written. ${notes.length} note(s) in Drive.`);
  } catch (e) { out('Error: ' + e.message); }
};

$('#btnRead').onclick = async () => {
  try {
    const { notes } = await readNotes();
    out(notes.length ? notes.map(n => `${new Date(n.at).toLocaleString()} · ${n.from}`).join('\n') : 'No notes yet.');
  } catch (e) { out('Error: ' + e.message); }
};
