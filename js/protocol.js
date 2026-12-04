// MAXM86161EVSYS#（BLE 名 OB12SH）の通信仕様。
// 評価キットの公式ソフトと同じ手順とバイト列で通信するように、公式ソフトの通信を調べて作った。
// DOM や BLE に依存しない純粋な関数だけを置き、node --test で検証する。

export const UUID = {
  service: '6e400000-b5a3-f393-e0a9-e50e24dcca9e',
  notify: '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // データの通知（20 バイト）
  config: '6e400002-b5a3-f393-e0a9-e50e24dcca9e', // コマンドの書き込みと、応答の読み出し
};
export const NAME_PREFIX = 'OB12SH';

// 送り先（1 バイト目）
export const Target = { NRF: 0, NIM: 1, SH: 2, I2C: 3, OPTICAL: 4, ACCEL: 5 };

// 応答の 1 バイト目（Message 列挙）
export const Msg = {
  NrfFirmwareVersion: 0, NrfConfigVLed: 1, NrfConfigVdd: 2, NrfRtcPrescale: 3, NrfConfigVddLdo: 4,
  NrfConfigBbst: 5, NrfBattery: 6, NrfConnectionParameters: 7, NrfConfigPmic: 8,
  NimFirmwareVersion: 9, NimEnableFlashLog: 10, NimIsBusy: 11, NimIsFull: 12, NimEnableFclk: 13,
  SHFirmwareVersion: 14, SHEnableSensors: 15, SHDirectCommand: 16, RegisterValue: 17,
};

export const NrfCmd = { FirmwareVersion: 0, ConfigVled: 1, ConfigVdd: 2, RtcPrescale: 3, ConfigVddLdo: 4, ConfigBBst: 5, Battery: 6, ConnectionParameters: 7, ConfigPmic: 8 };
export const NimCmd = { FirmwareVersion: 0, EnableFlashLog: 1, FlashLogWrite: 2, IsBusy: 3, IsFull: 4, EnableFclk: 5 };
export const ShCmd = { FirmwareVersion: 0, EnableSensors: 1, DirectCommand: 2 };

// 通知の 2 バイト目（Notify 列挙）
export const Notify = { Sensor0: 0, Sensor1: 1, Sensor2: 2, Periodic: 3, FlashLog: 4, Algorithm0: 5, Algorithm1: 6, Algorithm2: 7 };

export const FRAME_BYTES = 20;   // 通知 1 つの長さ（カウンタ 1 + 種類 1 + データ 18）
export const PAYLOAD_BYTES = 18;
export const RTC_HZ = 1024;      // 周期パケットの RTC の刻み（32.768 kHz / 32）

const u8 = (arr) => Uint8Array.from(arr.map((v) => v & 0xff));

// ---------------------------------------------------------------- コマンドの組み立て
// TargetDevice.WriteCommand: [target, cmd, 0, ...bytes]
export const writeCmd = (target, cmd, ...bytes) => u8([target, cmd, 0, ...bytes]);
// TargetDevice.ReadCommand: [target, cmd, 1]（応答の 1 バイト目が期待する Message）
export const readCmd = (target, cmd, ...extra) => u8([target, cmd, 1, ...extra]);
// TargetDevice.Command: [target, cmd]（ファームウェアの版の読み出し）
export const plainCmd = (target, cmd) => u8([target, cmd]);

// Sensor.ReadRegister: [target, 0, reg, n] → 応答 [17, v0, v1, v2, v3]
export const regRead = (target, reg, n = 1) => u8([target, 0, reg, n]);
// Sensor.ReadModifyWrite: [target, 1, reg, stop, start, value]
export const regWrite = (target, reg, value, stop = 7, start = 0) => u8([target, 1, reg, stop, start, value]);

// SensorHub.EnableSensors: enable, dacCal, streamRaw, slots（LED シーケンスの数）, pdCount
export const enableSensors = (enable, { dacCal = true, raw = true, slots = 3, pdCount = 1 } = {}) =>
  enable ? writeCmd(Target.SH, ShCmd.EnableSensors, 1, dacCal ? 1 : 0, raw ? 1 : 0, slots, pdCount)
    : writeCmd(Target.SH, ShCmd.EnableSensors, 0, 0, 0, 0, pdCount);

// SensorHub.DirectCommand: [2, 2, 0, halfDelay, len, ...data]
export function shDirect(halfDelay, data) {
  if (data.length > 16) throw new Error('DirectCommand は 16 バイトまで');
  return writeCmd(Target.SH, ShCmd.DirectCommand, halfDelay, data.length, ...data);
}
// SensorHub.ReadDirectCommand: [2, 2, 1, halfDelay, len, readLen, ...data] → 応答 [16, status, ...]
export function shDirectRead(halfDelay, readLen, data) {
  return readCmd(Target.SH, ShCmd.DirectCommand, halfDelay, data.length, readLen, ...data);
}

// センサハブ（MAX32664）の設定コマンド。Family | Direction, Index, Item, values
const SH_FAMILY = { SensorConfig: 70, AlgoConfig: 80 };
const SH_INDEX = { Max8614x: 0, Whrm: 2, WSpO2: 5 };
export const WhrmItem = { AecEnable: 11, ScdEnable: 12, AdjPDPeriod: 13, DebounceWin: 14, MotionThreshold: 15, MinPDCurrent: 16 };
export const SpO2Item = { Cal: 0, SampleRate: 1, AlgoMode: 2, AgcEnable: 3, MotionEnable: 4, MotionPeriod: 5, MotionThreshold: 6, AgcTimeout: 7, Timeout: 8 };
// 値の長さ（ushort は 2 バイト、int は 4 バイト。SensorHub.cs の Get/Set の型に合わせる）
export const WhrmItemBytes = { AecEnable: 1, ScdEnable: 1, AdjPDPeriod: 2, DebounceWin: 2, MotionThreshold: 2, MinPDCurrent: 2 };
export const SpO2ItemBytes = { AlgoMode: 1, AgcEnable: 1, MotionEnable: 1, MotionPeriod: 2, MotionThreshold: 4, AgcTimeout: 1, Timeout: 1 };

function beBytes(value, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push((value >>> (8 * i)) & 0xff);
  return out;
}
export function shAlgoWrite(algo, item, value, nBytes = 1) {
  const idx = algo === 'whrm' ? SH_INDEX.Whrm : SH_INDEX.WSpO2;
  return shDirect(1, [SH_FAMILY.AlgoConfig | 0, idx, item, ...beBytes(value, nBytes)]);
}
export function shAlgoRead(algo, item, nBytes = 1) {
  const idx = algo === 'whrm' ? SH_INDEX.Whrm : SH_INDEX.WSpO2;
  return shDirectRead(1, nBytes + 1, [SH_FAMILY.AlgoConfig | 1, idx, item]);
}
// SetMax8614xOperatingConfig: [70, 0, 0, (dacCal<<1)|fwDefault, ppgCfg1]、halfDelay = ceil(250/2)
export function shMax8614xOpCfg({ dacCal = true, firmwareDefault = false, ppgCfg1 }) {
  return shDirect(125, [SH_FAMILY.SensorConfig | 0, SH_INDEX.Max8614x, 0, ((dacCal ? 1 : 0) << 1) | (firmwareDefault ? 1 : 0), ppgCfg1]);
}
export const SH_STATUS_TEXT = {
  0: '成功', 1: 'ERR_COMMAND（存在しないコマンド）', 2: 'ERR_UNAVAILABLE（アルゴリズムやセンサがない）',
  3: 'ERR_DATA_FORMAT（バイト数が違う）', 4: 'ERR_INPUT_VALUE（設定できない値）', 255: 'ERR_UNKNOWN',
};

// NIM.EnableFlashLog: 17 バイト。公式ソフトは「分」の位置に誤って「月」を入れているが、
// ファームウェアはこれをファイル名にだけ使うので、ここでは正しい分を入れる（minuteBug=true で公式と同じ）。
export function enableFlashLog(enable, date = new Date(), { name = 'MAXM8616', testFlash = false, minuteBug = false } = {}) {
  const b = [enable ? 1 : 0, (date.getFullYear() >> 16) & 0xff, date.getFullYear() & 0xff, date.getMonth() + 1, date.getDate(),
    date.getHours(), minuteBug ? date.getMonth() + 1 : date.getMinutes(), date.getSeconds(), testFlash ? 1 : 0];
  const nm = String(name).slice(0, 8);
  for (let i = 0; i < nm.length; i++) b.push(nm.charCodeAt(i));
  return writeCmd(Target.NIM, NimCmd.EnableFlashLog, ...b);
}
// NIM.WriteFlashLog: [1, 2, ...bytes]（書き込みフラグのバイトはない。18 バイトまで）
export function flashLogWrite(bytes) {
  if (bytes.length > 18) throw new Error('FlashLogWrite は 18 バイトまで');
  return u8([Target.NIM, NimCmd.FlashLogWrite, ...bytes]);
}

// ---------------------------------------------------------------- 応答の解釈
export function parseFirmware(resp) {
  // FirmwareVersion(byte[]): 公式は先頭の Message を除いた 3 バイト以上を major.minor.revision とみなす
  const a = Array.from(resp);
  return a.length >= 4 ? `${a[1]}.${a[2]}.${a[3]}` : a.slice(1).join('.');
}
export function parseShFirmware(resp) {
  const a = Array.from(resp);
  return { sensorHub: `${a[1]}.${a[2]}.${a[3]}`, whrm: `${a[4]}.${a[5]}.${a[6]}`, wspo2: `${a[7]}.${a[8]}.${a[9]}` };
}
export function checkMessage(resp, expected) {
  if (!resp || resp.length === 0) throw new Error('応答が空');
  if (resp[0] !== expected) throw new Error(`想定外の応答: ${resp[0]}（期待 ${expected}）`);
  return resp;
}

// ---------------------------------------------------------------- ログのヘッダとフッタ
// SettingModel.LogHeaderData: 光学レジスタ 22 個、加速度レジスタ 2 個、0×4、31（RTCpreScale）、
// 時計の B3..B0、UseAcc、B5、B4。合計 36 バイトで、ファイルの先頭に 18 バイトずつ書く。
export const HEADER_OPTICAL_REGS = [0x0d, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b, 0xfe, 0xff];
export const HEADER_ACCEL_REGS = [0x18, 0x1b];
export function buildLogHeader(opticalValues, accelValues, epochMs, useAcc = true) {
  if (opticalValues.length !== 22 || accelValues.length !== 2) throw new Error('レジスタの数が違う');
  const ms = BigInt(Math.round(epochMs));
  const b = (shift) => Number((ms >> BigInt(shift)) & 0xffn);
  return u8([...opticalValues, ...accelValues, 0, 0, 0, 0, 31, b(24), b(16), b(8), b(0), useAcc ? 1 : 0, b(40), b(32)]);
}
export function parseLogHeader(bytes) {
  const a = Array.from(bytes.slice(0, 36));
  const big = (i) => BigInt(a[i]);
  const ms = (big(29) << 24n) | (big(30) << 16n) | (big(31) << 8n) | big(32) | (big(35) << 32n) | (big(34) << 40n);
  const optical = {}; HEADER_OPTICAL_REGS.forEach((r, i) => { optical[r] = a[i]; });
  const accel = {}; HEADER_ACCEL_REGS.forEach((r, i) => { accel[r] = a[22 + i]; });
  return { optical, accel, rtcPrescale: a[28], epochMs: Number(ms), useAcc: a[33] === 1 };
}
// SettingModel.LogFooterData: 時計の B3..B0、B5、B4、0×12（18 バイト）
export function buildLogFooter(epochMs) {
  const ms = BigInt(Math.round(epochMs));
  const b = (shift) => Number((ms >> BigInt(shift)) & 0xffn);
  return u8([b(24), b(16), b(8), b(0), b(40), b(32), ...new Array(12).fill(0)]);
}

// ---------------------------------------------------------------- サンプルの並び
// StreamPresenter.SamplesInPacket（フォトダイオード 1 個、加速度あり）
export function samplesPerGroup(channels, useAccel = true, pdCount = 1) {
  if (pdCount !== 1) throw new Error('MAXM86161 のフォトダイオードは 1 個');
  if (useAccel) return { 1: 2, 2: 3, 3: 2, 4: 1, 5: 1, 6: 1 }[channels] ?? 0;
  return { 1: 6, 2: 3, 3: 2, 4: 3, 5: 1, 6: 1 }[channels] ?? 0;
}
export function groupLayout(channels, useAccel = true) {
  const S = samplesPerGroup(channels, useAccel);
  const used = S * channels * 3 + (useAccel ? S * 3 * 2 : 0) + (channels === 5 ? 3 : 0);
  const frames = Math.ceil(used / PAYLOAD_BYTES);
  return { samples: S, usedBytes: used, frames, bytes: frames * PAYLOAD_BYTES };
}
// 1 グループ分のデータ（通知の 3 バイト目以降を連結したもの）をサンプルに分ける。
// accelGain は公式ソフトと同じく「レンジ[g] / 2」（±8g なら 4）。出力の単位は mg。
export function decodeGroup(bytes, channels, useAccel = true, accelGain = 4) {
  const { samples } = groupLayout(channels, useAccel);
  const out = [];
  let i = 0;
  for (let k = 0; k < samples; k++) {
    const s = { tags: [], ppg: [], acc: null };
    for (let c = 0; c < channels; c++) {
      s.tags.push(bytes[i] >> 3);
      s.ppg.push(((bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]) & 0x7ffff);
      i += 3;
    }
    out.push(s);
  }
  if (channels === 5) i += 3;
  if (useAccel) {
    for (let k = 0; k < samples; k++) {
      const acc = [];
      for (let a = 0; a < 3; a++) {
        let v = (bytes[i] << 6) | ((bytes[i + 1] >> 2) & 0x3f);
        if (v > 8191) v -= 16384;
        acc.push(v * accelGain);
        i += 2;
      }
      out[k].acc = acc;
    }
  }
  return out;
}

// 周期パケット（種類 3）。フラッシュのログから読み取った範囲では、データの 1 バイト目が電池残量 [%]、
// 3〜6 バイト目が RTC（ビッグエンディアン）。この解釈は実機の BIN で確認すること（README を参照）。
export function decodePeriodic(payload) {
  const p = Array.from(payload);
  const rtc = ((p[2] << 24) >>> 0) + (p[3] << 16) + (p[4] << 8) + p[5];
  return { battery: p[0], rtc, raw: p };
}

// 通知のストリームを受け取り、サンプルと周期パケットに分ける状態機械。
// BLE の通知にもフラッシュの BIN にも使う。
export class FrameAssembler {
  constructor({ channels = 3, useAccel = true, accelGain = 4 } = {}) {
    this.channels = channels; this.useAccel = useAccel; this.accelGain = accelGain;
    this.layout = groupLayout(channels, useAccel);
    this.buf = [];            // 組み立て中のグループ
    this.sawContinuation = false;
    this.lastCount = null;
    this.stats = { frames: 0, dataFrames: 0, periodic: 0, other: 0, missedFrames: 0, groups: 0, badGroups: 0, tagErrors: 0 };
    this.sampleNum = 0;
  }
  // frame: 20 バイト。戻り値は { samples:[...], periodic: {...}|null, kind }
  push(frame) {
    const f = frame instanceof Uint8Array ? frame : Uint8Array.from(frame);
    const st = this.stats;
    st.frames++;
    const count = f[0], kind = f[1];
    if (this.lastCount !== null) {
      const gap = (count - this.lastCount - 1 + 256) % 256;
      st.missedFrames += gap;
    }
    this.lastCount = count;
    const out = { samples: [], periodic: null, kind };
    if (kind <= Notify.Sensor2) {
      st.dataFrames++;
      // BLE では、グループの続きのフレームは種類 1, 2 で届き、Sensor0 が新しいグループの始まりになる
      // （公式の StreamModel と同じ）。フラッシュの BIN では続きのフレームも種類 0 で記録されることが
      // あるので、種類 1, 2 を一度でも見たときだけ、Sensor0 で途中のグループを捨てて区切り直す。
      if (kind !== Notify.Sensor0) this.sawContinuation = true;
      if (kind === Notify.Sensor0 && this.sawContinuation && this.buf.length > 0) {
        st.badGroups++;
        this.buf = [];
      }
      for (let i = 2; i < f.length; i++) this.buf.push(f[i]);
      if (this.buf.length >= this.layout.bytes) out.samples.push(...this._flush());
    } else if (kind === Notify.Periodic) {
      st.periodic++;
      out.periodic = decodePeriodic(f.slice(2));
    } else {
      st.other++;
    }
    return out;
  }
  _flush() {
    const bytes = this.buf.slice(0, this.layout.bytes);
    this.buf = this.buf.slice(this.layout.bytes);
    this.stats.groups++;
    const samples = decodeGroup(bytes, this.channels, this.useAccel, this.accelGain);
    for (const s of samples) {
      this.sampleNum++;
      s.sampleNum = this.sampleNum;
      // 公式の「expected tags」は LED チャネルの番号（1, 2, 3…）。0 はタグなしの設定。
      s.tags.forEach((t, c) => { if (t !== 0 && t !== c + 1) this.stats.tagErrors++; });
    }
    return samples;
  }
}

// ---------------------------------------------------------------- レジスタの値と表示値
export const SAMPLE_RATES = [25, 50, 84, 100, 200, 400, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096];
// GUI の選択肢の番号 → PPG_SR レジスタ（StreamPresenter.OnBitFieldWrite）
export function sampleRateToReg(hz, dualPulse = false) {
  if (dualPulse) {
    const i = [25, 50, 84, 100].indexOf(hz);
    if (i < 0) throw new Error('デュアルパルスで使えるのは 25/50/84/100 Hz');
    return i + 6;
  }
  const i = SAMPLE_RATES.indexOf(hz);
  if (i < 0) throw new Error(`サンプリング周波数 ${hz} Hz は選べない`);
  return i < 6 ? i : i + 4;
}
export function regToSampleRate(reg) {
  if (reg >= 6 && reg <= 9) return { hz: [25, 50, 84, 100][reg - 6], dualPulse: true };
  if (reg < 6) return { hz: SAMPLE_RATES[reg], dualPulse: false };
  return { hz: SAMPLE_RATES[reg - 4], dualPulse: false };
}
export const LED_RANGES_MA = [31, 62, 93, 124];
export const ledCodeToMa = (code, rangeIdx) => (LED_RANGES_MA[rangeIdx] * code) / 255;
export const ledMaToCode = (ma, rangeIdx) => Math.max(0, Math.min(255, Math.round((ma / LED_RANGES_MA[rangeIdx]) * 255)));
export const ADC_FULL_SCALE = 524287; // 19 ビット
