// Minimal Google Drive v3 REST helpers used by the sync layer.
import { getToken } from './auth.js';
import { ROOT_FOLDER } from './config.js';

const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';

async function call(url, opt = {}) {
  const t = await getToken();
  const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${t}`, ...(opt.headers || {}) } });
  if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r;
}
const q = s => encodeURIComponent(s);
const esc = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export async function findOne(name, parent, mime) {
  let query = `name='${esc(name)}' and trashed=false`;
  if (parent) query += ` and '${parent}' in parents`;
  if (mime) query += ` and mimeType='${mime}'`;
  const r = await (await call(`${API}/files?q=${q(query)}&fields=files(id,name,modifiedTime)&spaces=drive`)).json();
  return r.files?.[0] || null;
}

export async function ensureFolder(name, parent) {
  const f = await findOne(name, parent, FOLDER);
  if (f) return f.id;
  const r = await (await call(`${API}/files?fields=id`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER, parents: parent ? [parent] : undefined }),
  })).json();
  return r.id;
}

export const rootFolder = () => ensureFolder(ROOT_FOLDER);

export async function readText(id) { return (await call(`${API}/files/${id}?alt=media`)).text(); }

export async function writeText(name, parent, text, mime = 'application/json') {
  const existing = await findOne(name, parent);
  if (existing) {
    await call(`${UP}/files/${existing.id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': mime }, body: text });
    return existing.id;
  }
  const boundary = 'obdlab' + Math.random().toString(36).slice(2);
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name, parents: [parent] }) +
    `\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n${text}\r\n--${boundary}--`;
  const r = await (await call(`${UP}/files?uploadType=multipart&fields=id`, {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  })).json();
  return r.id;
}

// Remote adapter for the sync engine (src/core/store.js): folders by path, paged listing.
export function driveRemote() {
  const cache = new Map();
  return {
    async folder(path) {
      const key = path.join('/');
      if (cache.has(key)) return cache.get(key);
      let parent;
      for (let i = 0; i < path.length; i++) {
        const k = path.slice(0, i + 1).join('/');
        parent = cache.get(k) || await ensureFolder(path[i], parent);
        cache.set(k, parent);
      }
      return parent;
    },
    async list(folderId) {
      const out = []; let page = '';
      do {
        const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
        const r = await (await call(`${API}/files?q=${q}&fields=nextPageToken,files(id,name,modifiedTime,mimeType)&pageSize=1000${page ? '&pageToken=' + page : ''}`)).json();
        out.push(...(r.files || [])); page = r.nextPageToken || '';
      } while (page);
      return out;
    },
    read: id => readText(id),
    async write(name, folderId, text, mime, existingId) {
      if (existingId) { await call(`${UP}/files/${existingId}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': mime }, body: text }); return existingId; }
      return writeText(name, folderId, text, mime);
    },
  };
}
