// ログのバイナリ（公式ソフトの PC ログと同じ形式、またはデバイスのフラッシュの BIN）を、
// 本実験の CSV（公式のパーサ max8614x_parser の出力）と同じ形式に変換する。DOM に依存しない。
//
// バイナリの形式
//   [ヘッダ 36 バイト（無いこともある）] [フレーム 20 バイト × n] [フッタ 18 バイト（無いこともある）]
//   フレーム = カウンタ 1 + 種類 1 + データ 18。種類 0〜2 はセンサのデータ、3 は周期パケット（電池と RTC）。
// 解析側の Python 版（03_解析ツール/maxlog.py）と同じ規則で、両者が同じ CSV を出すことをテストで確かめる。
import * as P from './protocol.js';

const OPT_NAMES = P.HEADER_OPTICAL_REGS.map((r) => `MAXM86161reg0x${r.toString(16).toUpperCase().padStart(2, '0')}`);
const ACC_NAMES = P.HEADER_ACCEL_REGS.map((r) => `KX122reg0x${r.toString(16).toUpperCase().padStart(2, '0')}`);
const HEADER_NAMES = [...OPT_NAMES, ...ACC_NAMES, '0', '0', '0', '0', 'RTCpreScale', 'WallClock_B3', 'WallClock_B2', 'WallClock_B1', 'WallClock_B0', 'UseAcc', 'WallClock_B5', 'WallClock_B4'];

export function hasHeader(bytes) {
  // ヘッダの 22 番目（0xFF のレジスタ）は MAXM86161 の部品番号 0x36
  return bytes.length >= 36 && bytes[21] === 0x36 && bytes[33] <= 1;
}

export function splitLog(bytes) {
  let off = 0;
  let header = null;
  if (hasHeader(bytes)) { header = bytes.slice(0, 36); off = 36; }
  let end = bytes.length;
  let footer = null;
  if ((end - off) % 20 === 18) { footer = bytes.slice(end - 18); end -= 18; }
  // フラッシュの末尾の消去済み領域（0xFF）や、半端なバイトを除く
  const frames = [];
  for (let i = off; i + 20 <= end; i += 20) {
    const f = bytes.subarray(i, i + 20);
    if (f[1] > 7) { if (f.every((b) => b === 0xff) || f.every((b) => b === 0)) break; }
    frames.push(f);
  }
  return { header, frames, footer, trailing: end - off - frames.length * 20 };
}

// 周期パケットのうち RTC として矛盾のないものを選ぶ（サンプル数に比例して 1024 Hz で増えるもの）
export function selectRtcAnchors(periodics, fs) {
  const cand = periodics.filter((p) => p.rtc > 0 && p.rtc < 0x7fffffff);
  const perSample = P.RTC_HZ / fs;
  let best = [];
  for (let s = 0; s < Math.min(cand.length, 12); s++) {
    const chain = [cand[s]];
    for (let i = s + 1; i < cand.length; i++) {
      const last = chain[chain.length - 1];
      const ds = cand[i].sampleNum - last.sampleNum;
      const dr = cand[i].rtc - last.rtc;
      const expect = ds * perSample;
      if (dr > 0 && Math.abs(dr - expect) <= Math.max(0.06 * expect, 48)) chain.push(cand[i]);
    }
    if (chain.length > best.length) best = chain;
  }
  return best;
}

export function convertLog(bytes, { channels = 3, useAccel = true, accelRange = 2, sampleRate = 128, startDelayMs = 20 } = {}) {
  const { header, frames, footer, trailing } = splitLog(bytes);
  const hdr = header ? P.parseLogHeader(header) : null;
  if (hdr) {
    // ヘッダのレジスタから設定を読む（本体の値を優先する）
    const seq = [hdr.optical[0x20] & 15, hdr.optical[0x20] >> 4, hdr.optical[0x21] & 15, hdr.optical[0x21] >> 4, hdr.optical[0x22] & 15, hdr.optical[0x22] >> 4];
    let n = 0; for (const v of seq) { if (v === 0) break; n++; }
    channels = n || channels;
    sampleRate = P.regToSampleRate(hdr.optical[0x12] >> 3).hz / [1, 2, 4, 8, 16, 32, 64, 128][hdr.optical[0x12] & 7];
    accelRange = (hdr.accel[0x18] >> 3) & 3;
  }
  const asm = new P.FrameAssembler({ channels, useAccel, accelGain: [1, 2, 4, 8][accelRange] ?? 4 });
  const samples = [];
  const periodics = [];
  for (const f of frames) {
    const r = asm.push(f);
    for (const s of r.samples) samples.push(s);
    if (r.periodic) periodics.push({ ...r.periodic, sampleNum: asm.sampleNum });
  }
  const anchors = selectRtcAnchors(periodics, sampleRate);
  const rtcAt = new Map(anchors.map((a) => [a.sampleNum, a.rtc]));
  const startMs = hdr ? hdr.epochMs : 0;
  const lines = [];
  if (hdr) {
    const vals = Array.from(header).map((b) => `0x${b.toString(16).padStart(2, '0')}`);
    lines.push(HEADER_NAMES.slice(0, 18).join(',') + ',');
    lines.push(HEADER_NAMES.slice(18).join(',') + ',');
    lines.push(vals.slice(0, 18).join(',') + ',');
    lines.push(vals.slice(18).join(',') + ',');
  } else {
    for (let i = 0; i < 4; i++) lines.push('no header,');
  }
  lines.push(`start time,${startMs}`);
  lines.push('expected tags,' + Array.from({ length: channels }, (_, i) => i + 1).join(',') + ',');
  const tagCols = Array.from({ length: channels }, (_, i) => `tagLEDC${i + 1}`);
  const ledCols = Array.from({ length: channels }, (_, i) => `LEDC${i + 1}`);
  lines.push(['timestamp', 'sampleNum', ...tagCols, ...ledCols, ...(useAccel ? ['ACCX', 'ACCY', 'ACCZ'] : []), 'temperature', 'RTC', 'sensor', 'regAddr', 'val', 'I2Caddr'].join(',') + ',');
  const dt = 1000 / sampleRate;
  for (const s of samples) {
    const ts = startMs + startDelayMs + (s.sampleNum - 1) * dt;
    const rtc = rtcAt.get(s.sampleNum);
    const row = [ts.toFixed(6), s.sampleNum, ...s.tags, ...s.ppg.map((v) => v.toFixed(6)), ...(useAccel ? s.acc.map((v) => v.toFixed(6)) : []),
      rtc !== undefined ? '0.000000' : '', rtc !== undefined ? rtc : '', '', '', '', ''];
    lines.push(row.join(','));
  }
  const tagErrors = asm.stats.tagErrors;
  if (footer) {
    const a = Array.from(footer);
    const big = (i) => BigInt(a[i]);
    const stopMs = Number((big(0) << 24n) | (big(1) << 16n) | (big(2) << 8n) | big(3) | (big(5) << 32n) | (big(4) << 40n));
    lines.push(`stop time,${stopMs}`);
    lines.push(`elapsed capture time: ${hdr ? ((stopMs - startMs) / 1000).toFixed(1) + 's' : 'unknown'}`);
  } else {
    lines.push('stop time,');
    lines.push('log prematurely ended');
  }
  lines.push(`missed packet count: ${asm.stats.missedFrames}`);
  lines.push(`incorrect tag count: ${tagErrors}`);
  const summary = {
    hasHeader: !!hdr, hasFooter: !!footer, header: hdr, channels, sampleRate, accelRange,
    frames: frames.length, trailingBytes: trailing, samples: samples.length, periodic: periodics.length,
    rtcAnchors: anchors.length, missedFrames: asm.stats.missedFrames, badGroups: asm.stats.badGroups, tagErrors,
    durationSecNominal: samples.length / sampleRate,
    rtcSpanSec: anchors.length > 1 ? (anchors[anchors.length - 1].rtc - anchors[0].rtc) / P.RTC_HZ : null,
    effectiveRateFromRtc: anchors.length > 1 ? (anchors[anchors.length - 1].sampleNum - anchors[0].sampleNum) / ((anchors[anchors.length - 1].rtc - anchors[0].rtc) / P.RTC_HZ) : null,
    batteryFirst: periodics.length ? periodics[0].battery : null, batteryLast: periodics.length ? periodics[periodics.length - 1].battery : null,
  };
  return { csv: lines.join('\n') + '\n', summary, samples, periodics, anchors };
}
