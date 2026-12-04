// PC への記録。公式ソフトの「File」ログと同じ形式（ヘッダ 36 バイト + 届いた通知 20 バイトずつ + フッタ 18 バイト）で、
// 30 秒ごとに分割ファイル（part_0001.bin …）としてフォルダに書き、停止時に 1 つの .bin と CSV にまとめる。
// ブラウザが途中で落ちても、それまでの分割ファイルは残る（取り込みの画面で結合できる）。
import { buildLogFooter } from './protocol.js';
import { convertLog } from './converter.js';

export class PcRecorder {
  constructor(store, folderParts, baseName) {
    this.store = store; this.folder = folderParts; this.base = baseName;
    this.chunks = []; this.part = 0; this.bytes = 0; this.frames = 0; this.parts = [];
    this.timer = null; this.active = false; this.startedAt = null;
  }
  async start(headerBytes) {
    this.active = true;
    this.startedAt = Date.now();
    this._push(headerBytes);
    this.timer = setInterval(() => this.flush().catch((e) => console.error(e)), 30000);
  }
  addFrame(frame) {
    if (!this.active) return;
    this._push(frame);
    this.frames++;
  }
  _push(b) { this.chunks.push(b); this.bytes += b.length; }
  async flush() {
    if (!this.chunks.length || !this.store.ready) return;
    const blob = new Blob(this.chunks);
    this.chunks = [];
    this.part++;
    const name = `${this.base}.part_${String(this.part).padStart(4, '0')}.bin`;
    await this.store.writeFile([...this.folder, name], blob);
    this.parts.push(name);
  }
  async stop() {
    this.active = false;
    clearInterval(this.timer);
    this._push(buildLogFooter(Date.now()));
    let all;
    if (this.store.ready) {
      await this.flush();
      const blobs = [];
      for (const p of this.parts) blobs.push(await this.store.readFile([...this.folder, p]));
      all = new Uint8Array(await new Blob(blobs).arrayBuffer());
    } else {
      all = new Uint8Array(await new Blob(this.chunks).arrayBuffer());
      this.chunks = [];
    }
    const binName = `${this.base}.bin`;
    await this.store.writeFile([...this.folder, binName], all);
    const { csv, summary } = convertLog(all);
    await this.store.writeFile([...this.folder, `${this.base}.csv`], csv);
    await this.store.writeFile([...this.folder, `${this.base}_summary.json`], JSON.stringify(summary, null, 2));
    // 1 つにまとめられたら分割ファイルは消す
    if (this.store.ready) for (const p of this.parts) await this.store.removeFile([...this.folder, p]);
    return { binName, summary };
  }
}

// 取り込みの画面で、残った分割ファイルを結合する
export async function joinParts(files) {
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
  return new Uint8Array(await new Blob(sorted).arrayBuffer());
}
