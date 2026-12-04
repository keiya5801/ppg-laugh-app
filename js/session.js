// 1 回の実験（1 人の参加者の 1 日）の記録。DOM に依存しない。
// 追加実験プロトコル（2026年11月30日）の手順 2.3 ①〜⑧ に合わせている。

export const CHECKLIST = [
  { key: 'consent', step: '①', label: 'インフォームドコンセントを行い、同意を得た' },
  { key: 'devices_handed', step: '②', label: 'デバイスとボイスレコーダーを渡し、スマホに位置情報のアプリを入れた' },
  { key: 'fit_ok', step: '②', label: 'デバイスを装着し、信号を確認した（「デバイス」の画面で品質が「良」）' },
  { key: 'recorder_on', step: '②', label: 'ボイスレコーダーの録音を始めた' },
  { key: 'gps_on', step: '②', label: '位置情報の記録を始めた' },
  { key: 'sync_start', step: '②', label: '開始の同期タップを行った（下のボタン）' },
  { key: 'calibration', step: '③', label: '必要に応じてキャリブレーションを行った' },
  { key: 'flash_started', step: '④', label: 'フラッシュへの記録を始め、BLE を切断した（自由行動の開始）' },
  { key: 'returned', step: '⑤', label: '参加者が戻った' },
  { key: 'sync_end', step: '⑤', label: '終了の同期タップを行った' },
  { key: 'flash_stopped', step: '⑤', label: 'フラッシュへの記録を止めた' },
  { key: 'bin_imported', step: '⑤', label: 'USB で BIN を取り出し、「取り込み」で変換した' },
  { key: 'audio_saved', step: '⑥', label: '録音と位置のデータを保存した（文字起こしへ）' },
  { key: 'reflection', step: '⑥', label: '振り返りシートの記入を依頼し、保存した' },
  { key: 'interview', step: '⑦', label: 'デバイスを回収し、使用感をインタビューした' },
];

// 追加実験プロトコルの ToDo「少量のデータでのアノテーション」（弱い笑い、強い笑い、真顔、頭を動かす、話す）
export const DEFAULT_CALIBRATION = `真顔（リラックス）,30
弱い笑顔（声を出さずに微笑む）,15
真顔,15
強い笑顔（声を出さずに大きく笑う）,15
真顔,15
声を出して笑う,15
真顔,15
頭を左右にゆっくり動かす,15
真顔,15
話す（自己紹介を声に出して読む）,30
真顔,15`;

export function parseCalibration(text) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.lastIndexOf(',');
    const label = l.slice(0, i).trim();
    const sec = Number(l.slice(i + 1));
    if (!label || !(sec > 0)) throw new Error(`キャリブレーションの行が読めない: ${l}`);
    return { label, sec };
  });
}

const pad = (n) => String(n).padStart(2, '0');
export const localStamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
export const localIso = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`; };
export const safeName = (s) => String(s || '').trim().replace(/[\\/:*?"<>|\s]+/g, '_') || 'unnamed';

export function newSession({ participant = '', experimenter = '', plannedEnd = '' } = {}) {
  const now = Date.now();
  return {
    schema: 1, app: 'PPG 笑い計測アプリ', created_epoch_ms: now, created: localIso(now),
    participant, experimenter, planned_end: plannedEnd, notes: '', interview: '',
    devices: [],   // { id, name, label, ear }
    checklist: {}, // key → { done, epoch_ms }
    events: [],    // { type, epoch_ms, time, device, note }
    reflection: [],
    calibration_text: DEFAULT_CALIBRATION,
    settings: null,
  };
}

export const folderOf = (s) => `${localStamp(new Date(s.created_epoch_ms)).slice(0, 8)}_${safeName(s.participant)}`;

export function addEvent(s, type, { device = '', note = '', epochMs = Date.now() } = {}) {
  const e = { type, epoch_ms: epochMs, time: localIso(epochMs), device, note };
  s.events.push(e);
  return e;
}

export function setChecklist(s, key, done) {
  s.checklist[key] = { done, epoch_ms: Date.now(), time: localIso(Date.now()) };
}

// 振り返りシートの 30 分枠。開始は 30 分単位に切り下げる。
export function makeSlots(startMs, endMs, minutes = 30) {
  const step = minutes * 60000;
  const d = new Date(startMs);
  d.setSeconds(0, 0);
  d.setMinutes(Math.floor(d.getMinutes() / minutes) * minutes);
  const out = [];
  const fmt = (ms) => { const x = new Date(ms); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`; };
  for (let t = d.getTime(); t < endMs; t += step) out.push({ slot_start: fmt(t), slot_end: fmt(t + step), content: '', score: '' });
  return out;
}

export function freeLivingRange(s) {
  const start = s.events.find((e) => e.type === 'flash_start');
  const stop = [...s.events].reverse().find((e) => e.type === 'flash_stop');
  return { start: start?.epoch_ms ?? null, end: stop?.epoch_ms ?? null };
}

export const EVENT_COLS = ['type', 'time', 'epoch_ms', 'device', 'note'];
export const REFLECTION_COLS = ['slot_start', 'slot_end', 'content', 'score'];

export function validateReflection(rows) {
  const issues = [];
  rows.forEach((r, i) => {
    if (r.score === '' || r.score === undefined) return;
    const v = Number(r.score);
    if (!Number.isFinite(v) || v < 0 || v > 10) issues.push(`${i + 1} 行目のスコアは 0〜10 で入れる`);
  });
  return issues;
}
