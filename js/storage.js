// データの保存。3 つの保存先を同じ形で扱う。
//   folder: PC の Chrome / Edge で、選んだフォルダに直接書く（File System Access API）
//   opfs  : Android の Chrome などで、ブラウザの中の保存領域（Origin Private File System）に書く
//   idb   : OPFS に書けないブラウザで、IndexedDB に書く
// スマホでは自動で opfs か idb を使い、実験 1 回分を zip にして書き出す（「実験」の画面）。
import { makeZip } from './zip.js';

const DB = 'ppg-field-app';
const HANDLES = 'handles';
const FILES = 'files';

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(HANDLES)) r.result.createObjectStore(HANDLES);
      if (!r.result.objectStoreNames.contains(FILES)) r.result.createObjectStore(FILES);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbOp(store, mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}
const idbGet = (store, key) => idbOp(store, 'readonly', (s) => s.get(key)).catch(() => undefined);
const idbSet = (store, key, v) => idbOp(store, 'readwrite', (s) => s.put(v, key));
const idbDel = (store, key) => idbOp(store, 'readwrite', (s) => s.delete(key));
const idbKeys = (store) => idbOp(store, 'readonly', (s) => s.getAllKeys());

export const isMobile = () => /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || !window.showDirectoryPicker;

export class Store {
  constructor() { this.root = null; this.kind = null; }
  get ready() { return !!this.kind; }
  get name() {
    return { folder: this.root?.name, opfs: 'このブラウザの中（スマホ）', idb: 'このブラウザの中（スマホ）' }[this.kind] || '';
  }

  // フォルダを選べない環境では、ブラウザの中の保存領域を自動で使う
  async init() {
    if (await this.restoreRoot()) return true;
    if (window.showDirectoryPicker && !/Android/i.test(navigator.userAgent)) return false;
    try {
      const root = await navigator.storage.getDirectory();
      const probe = await root.getFileHandle('.probe', { create: true });
      const w = await probe.createWritable();
      await w.write('ok'); await w.close();
      await root.removeEntry('.probe');
      this.root = root; this.kind = 'opfs';
    } catch {
      this.kind = 'idb';
    }
    try { await navigator.storage.persist?.(); } catch { /* 許可されなくても動く */ }
    return true;
  }

  async pickRoot() {
    if (!window.showDirectoryPicker) throw new Error('このブラウザはフォルダを選べない。データはブラウザの中に保存され、「実験」の画面から zip で書き出せる');
    this.root = await window.showDirectoryPicker({ mode: 'readwrite', id: 'ppg-field-data' });
    this.kind = 'folder';
    await idbSet(HANDLES, 'root', this.root);
    return this.root;
  }
  async restoreRoot() {
    try {
      const h = await idbGet(HANDLES, 'root');
      if (!h || !h.queryPermission) return false;
      const perm = await h.queryPermission({ mode: 'readwrite' });
      if (perm === 'granted') { this.root = h; this.kind = 'folder'; return true; }
      this._pending = h;
      return false;
    } catch { return false; }
  }
  async regrant() {
    if (!this._pending) return false;
    if ((await this._pending.requestPermission({ mode: 'readwrite' })) === 'granted') { this.root = this._pending; this.kind = 'folder'; return true; }
    return false;
  }

  async dir(parts) {
    let d = this.root;
    for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
    return d;
  }
  // 書き込みは 1 つずつ順番に行う（ブラウザの中の保存領域では、同じファイルへの書き込みが重なると待ちが解けないことがある）
  writeFile(parts, data) {
    const run = (this._q || Promise.resolve()).then(() => this._writeFile(parts, data));
    this._q = run.catch(() => {});
    return run;
  }
  async _writeFile(parts, data) {
    const name = parts[parts.length - 1];
    if (!this.kind) { download(name, data); return `ダウンロード: ${name}`; }
    if (this.kind === 'idb') {
      const blob = data instanceof Blob ? data : new Blob([data]);
      await idbSet(FILES, parts.join('/'), blob);
      return parts.join('/');
    }
    const d = await this.dir(parts.slice(0, -1));
    const fh = await d.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(data);
    await w.close();
    return parts.join('/');
  }
  async readFile(parts) {
    if (this.kind === 'idb') {
      const b = await idbGet(FILES, parts.join('/'));
      if (!b) throw new Error(`見つからない: ${parts.join('/')}`);
      return new File([b], parts[parts.length - 1]);
    }
    const d = await this.dir(parts.slice(0, -1));
    const fh = await d.getFileHandle(parts[parts.length - 1]);
    return fh.getFile();
  }
  async removeFile(parts) {
    try {
      if (this.kind === 'idb') { await idbDel(FILES, parts.join('/')); return; }
      const d = await this.dir(parts.slice(0, -1));
      await d.removeEntry(parts[parts.length - 1]);
    } catch { /* 無い */ }
  }
  async list(parts) {
    if (this.kind === 'idb') {
      const pre = parts.length ? parts.join('/') + '/' : '';
      const seen = new Map();
      for (const k of await idbKeys(FILES)) {
        if (!k.startsWith(pre)) continue;
        const rest = k.slice(pre.length).split('/');
        seen.set(rest[0], rest.length > 1 ? 'directory' : 'file');
      }
      return [...seen].map(([name, kind]) => ({ name, kind })).sort((a, b) => a.name.localeCompare(b.name));
    }
    const d = await this.dir(parts);
    const out = [];
    for await (const [name, h] of d.entries()) if (!name.endsWith('.crswap')) out.push({ name, kind: h.kind });
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  // フォルダの中のファイルをすべて（下のフォルダも）返す: [{ path, file }]
  async walk(parts, prefix = '') {
    const out = [];
    for (const e of await this.list(parts)) {
      if (e.kind === 'directory') out.push(...await this.walk([...parts, e.name], `${prefix}${e.name}/`));
      else if (!e.name.startsWith('.') && !e.name.endsWith('.crswap')) {
        // 書き込み中の一時ファイル（.crswap）は除く。一覧のあとに消えたファイルも飛ばす
        try { out.push({ path: `${prefix}${e.name}`, file: await this.readFile([...parts, e.name]) }); } catch { /* 消えた */ }
      }
    }
    return out;
  }
  // 実験のフォルダを zip にまとめる
  async zipFolder(folder) {
    const files = await this.walk([folder]);
    const entries = [];
    for (const f of files) entries.push({ name: `${folder}/${f.path}`, data: new Uint8Array(await f.file.arrayBuffer()), date: new Date(f.file.lastModified || Date.now()) });
    return { blob: makeZip(entries), count: files.length };
  }
  // ブラウザの中に保存した実験のフォルダの一覧
  async folders() {
    if (!this.kind) return [];
    return (await this.list([])).filter((e) => e.kind === 'directory').map((e) => e.name);
  }
}

export function download(name, data) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: typeof data === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export function toCsv(rows, cols) {
  const esc = (v) => { const s = v === undefined || v === null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
}
