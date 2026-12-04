// テスト用に、既知のサンプルから公式形式のログ（ヘッダ + フレーム + フッタ）を組み立てる。
import * as P from '../js/protocol.js';

export function encodeGroup(samples, channels, accelGain = 4) {
  const { bytes } = P.groupLayout(channels, true);
  const out = new Uint8Array(bytes);
  let i = 0;
  for (const s of samples) {
    for (let c = 0; c < channels; c++) {
      const v = s.ppg[c] & 0x7ffff;
      out[i++] = ((s.tags[c] & 31) << 3) | (v >> 16);
      out[i++] = (v >> 8) & 0xff;
      out[i++] = v & 0xff;
    }
  }
  if (channels === 5) i += 3;
  for (const s of samples) {
    for (let a = 0; a < 3; a++) {
      let raw = Math.round(s.acc[a] / accelGain);
      if (raw < 0) raw += 16384;
      out[i++] = (raw >> 6) & 0xff;
      out[i++] = (raw & 0x3f) << 2;
    }
  }
  return out;
}

// n サンプル分の滑らかな信号（PPG は脈波らしい波形、加速度は重力 + 小さな揺れ）
export function makeSamples(n, channels = 3, fs = 128, tags = true) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const t = k / fs;
    const ppg = Array.from({ length: channels }, (_, c) => Math.round(20000 + 5000 * c + 800 * Math.sin(2 * Math.PI * 1.2 * t + c) + 300 * Math.sin(2 * Math.PI * 0.2 * t)));
    const acc = [Math.round(-550 + 20 * Math.sin(t)) * 4 / 4, -110, -824].map((v) => Math.round(v / 4) * 4);
    out.push({ ppg, acc, tags: tags ? Array.from({ length: channels }, (_, c) => c + 1) : new Array(channels).fill(0) });
  }
  return out;
}

// continuationType: BLE では続きのフレームの種類は 1, 2。フラッシュでは 0 のことがある。
export function buildLog(samples, { channels = 3, fs = 128, header = true, footer = true, epochMs = 1764480000000,
  continuationType = 'ble', periodicEvery = 128, extraPeriodic = false, battery = 81, dropFrameAt = -1, accelGain = 4 } = {}) {
  const parts = [];
  if (header) {
    const opt = P.HEADER_OPTICAL_REGS.map((r) => ({ 0x0d: 0x02, 0x10: 0, 0x11: 0x2a, 0x12: (P.sampleRateToReg(fs) << 3), 0x13: 0xc0, 0x14: 0, 0x15: 0x11, 0x16: 0x42,
      0x20: channels >= 2 ? 0x21 : 0x01, 0x21: channels >= 3 ? (channels >= 4 ? 0x13 : 0x03) : 0, 0x22: 0, 0x23: 10, 0x24: 10, 0x25: 10, 0x26: 0, 0x27: 0, 0x28: 0, 0x29: 0, 0x2a: 0x3f, 0x2b: 0, 0xfe: 0x0a, 0xff: 0x36 })[r] ?? 0);
    parts.push(P.buildLogHeader(opt, [0x10, 0x04], epochMs, true));
  }
  const { samples: S, frames } = P.groupLayout(channels, true);
  let count = 0;
  let rtc = 489;
  let frameIdx = 0;
  const pushFrame = (type, payload) => {
    const f = new Uint8Array(20);
    f[0] = count & 0xff; f[1] = type; f.set(payload.slice(0, 18), 2);
    count++;
    if (frameIdx++ !== dropFrameAt) parts.push(f);
  };
  for (let g = 0; g * S < samples.length; g++) {
    const grp = samples.slice(g * S, g * S + S);
    if (grp.length < S) break;
    const bytes = encodeGroup(grp, channels, accelGain);
    for (let k = 0; k < frames; k++) {
      const type = k === 0 ? 0 : (continuationType === 'ble' ? k : 0);
      pushFrame(type, bytes.slice(k * 18, k * 18 + 18));
    }
    const done = (g + 1) * S;
    if (Math.floor(done / periodicEvery) > Math.floor((done - S) / periodicEvery)) {
      const p = new Uint8Array(18);
      p[0] = battery; p[2] = (rtc >>> 24) & 0xff; p[3] = (rtc >> 16) & 0xff; p[4] = (rtc >> 8) & 0xff; p[5] = rtc & 0xff;
      pushFrame(3, p);
      if (extraPeriodic) { const q = new Uint8Array(18); q[0] = battery; q[5] = 29; pushFrame(3, q); }
      rtc += Math.round(periodicEvery * 1024 / fs);
    }
  }
  if (footer) parts.push(P.buildLogFooter(epochMs + samples.length / fs * 1000));
  const len = parts.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(len);
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
