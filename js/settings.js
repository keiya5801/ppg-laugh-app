// 公式ソフト（MAXM86161EVKitGui）の Settings タブ、Algorithm タブ、Registers タブの System と同じ項目。
// 各項目はレジスタのビットに対応する。DOM に依存しない。
import { Target, sampleRateToReg, regToSampleRate, LED_RANGES_MA, ledMaToCode, ledCodeToMa, groupLayout } from './protocol.js';

const opt = (labels, values) => labels.map((label, i) => ({ label: String(label), value: values ? values[i] : i }));

// kind: 'reg'（光学/加速度のレジスタのビット）, 'nrf', 'nim', 'algo'（センサハブ）, 'derived'（複数のレジスタから計算）
export const FIELDS = [
  // ---- PPG の設定 ----
  { key: 'sampleRate', regLabel: 'PPG_SR 0x12[7:3]', group: 'PPG', label: 'サンプリング周波数 [Hz]', kind: 'derived',
    options: opt([25, 50, 84, 100, 200, 400, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096], [25, 50, 84, 100, 200, 400, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096]),
    help: '本実験は 128 Hz。LED 3 つと加速度を使うとき、BLE で送れる上限は 125 Hz 前後（公式の表 1）で、128 Hz は公式ソフトでも使っていた値。' },
  { key: 'dualPulse', regLabel: 'PPG_SR 0x12[7:3]（6〜9）', group: 'PPG', label: 'デュアルパルス', kind: 'derived', options: opt(['使わない', '使う']),
    help: '1 回の測定で LED を 2 回光らせて平均する。25/50/84/100 Hz だけで使える。' },
  { key: 'sampleAverage', group: 'PPG', label: '平均するサンプル数（SMP_AVE）', kind: 'reg', target: Target.OPTICAL, reg: 0x12, start: 0, width: 3,
    options: opt([1, 2, 4, 8, 16, 32, 64, 128]), help: '出力の周波数は「サンプリング周波数 ÷ この値」になる。' },
  { key: 'integration', group: 'PPG', label: '積分時間（PPG_TINT）[µs]', kind: 'reg', target: Target.OPTICAL, reg: 0x11, start: 0, width: 2,
    options: opt([14.8, 29.4, 58.7, 117.3]), help: '長いほど SNR が上がり、消費電流が増える。' },
  { key: 'alc', group: 'PPG', label: '環境光の除去（ALC）', kind: 'reg', target: Target.OPTICAL, reg: 0x11, start: 7, width: 1,
    options: [{ label: '有効', value: 0 }, { label: '無効', value: 1 }] },
  { key: 'addOffset', group: 'PPG', label: 'オフセットの追加（ADD_OFFSET）', kind: 'reg', target: Target.OPTICAL, reg: 0x11, start: 6, width: 1, options: opt(['しない', 'する']), advanced: true },
  { key: 'burstEnable', group: 'PPG', label: 'バースト', kind: 'reg', target: Target.OPTICAL, reg: 0x13, start: 0, width: 1, options: opt(['無効', '有効']) },
  { key: 'burstRate', group: 'PPG', label: 'バーストの周波数 [Hz]', kind: 'reg', target: Target.OPTICAL, reg: 0x13, start: 1, width: 2, options: opt([8, 32, 84, 256]) },
  { key: 'digFilter', group: 'PPG', label: 'デジタルフィルタ（DIG_FILT_SEL）', kind: 'reg', target: Target.OPTICAL, reg: 0x13, start: 5, width: 1, options: opt(['CDM', 'FDM']), advanced: true },
  // ---- 受光部 ----
  { key: 'adcRange', group: '受光部', label: 'PD1 の ADC のレンジ（PPG1_ADC_RGE）[µA]', kind: 'reg', target: Target.OPTICAL, reg: 0x11, start: 2, width: 2,
    options: opt([4, 8, 16, 32]), help: '受光量が大きく、値が上限に張り付くときはレンジを上げる。' },
  { key: 'pdBias', group: '受光部', label: 'PD1 のバイアス（PDBIAS1）', kind: 'reg', target: Target.OPTICAL, reg: 0x15, start: 0, width: 3,
    options: opt(['0 - 非推奨', '1 - CPD < 65pF（MAXM86161 はこれ）', '2 - 非推奨', '3 - 非推奨', '4 - 非推奨', '5 - 65〜130pF', '6 - 130〜260pF', '7 - 260〜520pF']) },
  { key: 'pd2AdcRange', group: '受光部', label: 'PD2 の ADC のレンジ [µA]（MAXM86161 では使わないが、公式ソフトは PD1 と同じ値を書く）', kind: 'reg', target: Target.OPTICAL, reg: 0x11, start: 4, width: 2, options: opt([4, 8, 16, 32]), advanced: true },
  { key: 'pd2Bias', group: '受光部', label: 'PD2 のバイアス（MAXM86161 では使わない）', kind: 'reg', target: Target.OPTICAL, reg: 0x15, start: 4, width: 3, options: opt([0, 1, 2, 3, 4, 5, 6, 7]), advanced: true },
  // ---- LED のシーケンス ----
  ...[1, 2, 3, 4, 5, 6].map((n) => ({
    key: `ledSeq${n}`, group: 'LED のシーケンス', label: `シーケンス ${n}（LEDC${n}）`, kind: 'reg', target: Target.OPTICAL,
    reg: 0x20 + Math.floor((n - 1) / 2), start: (n - 1) % 2 === 0 ? 0 : 4, width: 4,
    options: opt(['なし', 'LED1（緑）', 'LED2（赤外）', 'LED3（赤）', '予約', '予約', '予約', '予約', '近接のパイロット（LED1）', '環境光']),
  })),
  // ---- LED の駆動 ----
  { key: 'ledRange', regLabel: 'LED1〜3_RGE 0x2A', group: 'LED の駆動', label: 'LED 電流のレンジ [mA]（3 つの LED に共通）', kind: 'derived', options: opt(LED_RANGES_MA),
    help: '公式ソフトと同じく LED1〜3 に同じレンジを書き込む。' },
  { key: 'led1mA', regLabel: 'LED1_DRV 0x23', group: 'LED の駆動', label: 'LED1（緑）のピーク電流 [mA]', kind: 'derived', number: { min: 0, max: 124, step: 0.1 } },
  { key: 'led2mA', regLabel: 'LED2_DRV 0x24', group: 'LED の駆動', label: 'LED2（赤外）のピーク電流 [mA]', kind: 'derived', number: { min: 0, max: 124, step: 0.1 } },
  { key: 'led3mA', regLabel: 'LED3_DRV 0x25', group: 'LED の駆動', label: 'LED3（赤）のピーク電流 [mA]', kind: 'derived', number: { min: 0, max: 124, step: 0.1 } },
  { key: 'settling', group: 'LED の駆動', label: 'LED の立ち上がり時間（LED_SETLNG）[µs]', kind: 'reg', target: Target.OPTICAL, reg: 0x13, start: 6, width: 2, options: opt([4, 6, 8, 12]) },
  // ---- 近接 ----
  { key: 'proxEnable', group: '近接', label: '近接モード（PROX_INT_EN）', kind: 'reg', target: Target.OPTICAL, reg: 0x02, start: 4, width: 1, options: opt(['無効', '有効']) },
  { key: 'proxThreshold', group: '近接', label: '近接のしきい値（0〜255）', kind: 'reg', target: Target.OPTICAL, reg: 0x14, start: 0, width: 8, number: { min: 0, max: 255, step: 1 } },
  { key: 'pilotMa', regLabel: 'PILOT_PA 0x29', group: '近接', label: 'パイロット電流 [mA]', kind: 'derived', number: { min: 0, max: 124, step: 0.1 } },
  // ---- ピケットフェンス ----
  { key: 'pfEnable', group: 'ピケットフェンス', label: '有効', kind: 'reg', target: Target.OPTICAL, reg: 0x16, start: 7, width: 1, options: opt(['無効', '有効']) },
  { key: 'pfOrder', group: 'ピケットフェンス', label: '置き換えの方法', kind: 'reg', target: Target.OPTICAL, reg: 0x16, start: 6, width: 1, options: opt(['直前の値', '4 点の最小二乗']) },
  { key: 'pfIirTc', group: 'ピケットフェンス', label: 'IIR の時定数', kind: 'reg', target: Target.OPTICAL, reg: 0x16, start: 4, width: 2, options: opt([64, 32, 16, 8]) },
  { key: 'pfIirInit', group: 'ピケットフェンス', label: 'IIR の初期値', kind: 'reg', target: Target.OPTICAL, reg: 0x16, start: 2, width: 2, options: opt([64, 48, 32, 24]) },
  { key: 'pfSigma', group: 'ピケットフェンス', label: 'しきい値（σ の倍数）', kind: 'reg', target: Target.OPTICAL, reg: 0x16, start: 0, width: 2, options: opt(['4x', '8x', '16x', '32x']) },
  // ---- 詳細 ----
  { key: 'gpioCtrl', group: '詳細', label: 'GPIO の制御（GPIO_CTRL）', kind: 'reg', target: Target.OPTICAL, reg: 0x10, start: 0, width: 4,
    options: opt(['0 - 内部のタイミング', '1 - 予約', '2 - GPIO1 のサンプルクロック', '3 - 予約', '4 - 予約', '5 - 予約', '6 - 設定 6', '7 - 予約', '8 - 予約', '9 - 設定 9', '10 - ワンショットの同期']),
    help: '公式ソフトで使えるのは 0、2、10。2 と 10 では加速度の出力周波数がサンプリング周波数になる。' },
  { key: 'timestampTag', group: '詳細', label: 'タイムスタンプのタグ（TIME_STAMP_EN）', kind: 'reg', target: Target.OPTICAL, reg: 0x10, start: 7, width: 1, options: opt(['無効', '有効']), advanced: true },
  { key: 'dacTag', group: '詳細', label: 'DAC の変化のタグ（DAC_CODE_CHG_TAG）', kind: 'reg', target: Target.OPTICAL, reg: 0x10, start: 6, width: 1, options: opt(['無効', '有効']), advanced: true },
  { key: 'singlePpg', group: '詳細', label: 'SINGLE_PPG（計測の開始時に公式と同じ手順で 0 に戻る）', kind: 'reg', target: Target.OPTICAL, reg: 0x0d, start: 3, width: 1, options: opt(['0', '1']), advanced: true },
  { key: 'lowPower', group: '詳細', label: '低消費電力モード（LP_MODE）', kind: 'reg', target: Target.OPTICAL, reg: 0x0d, start: 2, width: 1, options: opt(['無効', '有効']), advanced: true },
  { key: 'externalFclk', regLabel: 'NIM ENABLE_FCLK', group: '詳細', label: '外部クロック（FCLK）', kind: 'nim', options: opt(['無効', '有効']) },
  // ---- 加速度 ----
  { key: 'accelRange', group: '加速度', label: 'フルスケール（GSEL）', kind: 'reg', target: Target.ACCEL, reg: 0x18, start: 3, width: 2, options: opt(['±2 g', '±4 g', '±8 g']) },
  { key: 'accelRate', group: '加速度', label: '出力の周波数（OSA）[Hz]', kind: 'reg', target: Target.ACCEL, reg: 0x1b, start: 0, width: 4,
    options: opt([12.5, 25, 50, 100, 200, 400, 800, 1600]), help: 'GPIO の制御が 2 か 10 のときに使われる。' },
  // ---- アルゴリズム（センサハブ） ----
  { key: 'algoMode', group: 'モード', label: 'モード', kind: 'mode', options: opt(['生データ', '心拍（WHRM）', 'SpO2']),
    help: '笑いの推定では生データを使う。心拍と SpO2 はセンサハブのアルゴリズムの出力。' },
  { key: 'aecEnable', group: 'WHRM', label: '自動の露出制御（AEC）', kind: 'algo', algo: 'whrm', item: 'AecEnable', options: opt(['無効', '有効']), help: '生データでは公式ソフトと同じく無効にする。' },
  { key: 'scdEnable', group: 'WHRM', label: '皮膚の接触の検出（SCD）', kind: 'algo', algo: 'whrm', item: 'ScdEnable', options: opt(['無効', '有効']) },
  { key: 'adjPdPeriod', group: 'WHRM', label: 'PD 電流の調整の周期', kind: 'algo', algo: 'whrm', item: 'AdjPDPeriod', number: { min: 0, max: 65535, step: 1 } },
  { key: 'scdDebounce', group: 'WHRM', label: 'SCD のデバウンスの窓', kind: 'algo', algo: 'whrm', item: 'DebounceWin', number: { min: 0, max: 65535, step: 1 } },
  { key: 'whrmMotionThr', group: 'WHRM', label: '体動のしきい値（WHRM）', kind: 'algo', algo: 'whrm', item: 'MotionThreshold', number: { min: 0, max: 65535, step: 1 } },
  { key: 'minPdCurrent', group: 'WHRM', label: '最小の PD 電流', kind: 'algo', algo: 'whrm', item: 'MinPDCurrent', number: { min: 0, max: 65535, step: 1 } },
  { key: 'agcEnable', group: 'SpO2', label: '自動のゲイン制御（AGC, SpO2）', kind: 'algo', algo: 'wspo2', item: 'AgcEnable', options: opt(['無効', '有効']) },
  { key: 'spo2Mode', group: 'SpO2', label: 'SpO2 のモード', kind: 'algo', algo: 'wspo2', item: 'AlgoMode', options: opt(['連続', 'ワンショット', '較正']) },
  { key: 'motionDetect', group: 'SpO2', label: '体動の検出（SpO2）', kind: 'algo', algo: 'wspo2', item: 'MotionEnable', options: opt(['無効', '有効']) },
  { key: 'spo2MotionPeriod', group: 'SpO2', label: '体動の検出の周期（SpO2）', kind: 'algo', algo: 'wspo2', item: 'MotionPeriod', number: { min: 0, max: 65535, step: 1 } },
  { key: 'spo2MotionThr', group: 'SpO2', label: '体動のしきい値（SpO2）', kind: 'algo', algo: 'wspo2', item: 'MotionThreshold', number: { min: 0, max: 2147483647, step: 1 } },
  { key: 'agcTimeout', group: 'SpO2', label: 'AGC のタイムアウト [s]', kind: 'algo', algo: 'wspo2', item: 'AgcTimeout', number: { min: 0, max: 255, step: 1 } },
  { key: 'spo2Timeout', group: 'SpO2', label: 'SpO2 のタイムアウト [s]', kind: 'algo', algo: 'wspo2', item: 'Timeout', number: { min: 0, max: 255, step: 1 } },
  // ---- システム（nRF と NIM。公式の Registers タブの System） ----
  { key: 'rtcPrescale', group: 'システム', label: 'RTC のプリスケーラ（NRF_RTCPRESCALE）', kind: 'nrf', cmd: 'RtcPrescale', number: { min: 0, max: 255, step: 1 }, advanced: true },
  { key: 'vled', group: 'システム', label: 'LED の電源（CONFIG_VLED）', kind: 'nrf', cmd: 'ConfigVled', options: opt(['0', '1']), advanced: true },
  { key: 'vdd', group: 'システム', label: 'VDD（CONFIG_VDD）', kind: 'nrf', cmd: 'ConfigVdd', options: opt(['0', '1']), advanced: true },
  { key: 'vddLdo', group: 'システム', label: 'VDD の LDO（CONFIG_VDDLDO, 5 ビット）', kind: 'nrf', cmd: 'ConfigVddLdo', number: { min: 0, max: 31, step: 1 }, advanced: true },
  { key: 'bbstIset', group: 'システム', label: '昇降圧の電流（BBstIset, 3 ビット）', kind: 'nrf', cmd: 'ConfigBBstI', number: { min: 0, max: 7, step: 1 }, advanced: true },
  { key: 'bbstVset', group: 'システム', label: '昇降圧の電圧（BBstVset, 5 ビット）', kind: 'nrf', cmd: 'ConfigBBstV', number: { min: 0, max: 31, step: 1 }, advanced: true },
  { key: 'connParams', group: 'システム', label: 'BLE の接続パラメータ（CONNPARAMS, 5 ビット）', kind: 'nrf', cmd: 'ConnectionParameters', number: { min: 0, max: 31, step: 1 }, advanced: true },
];
export const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((f) => [f.key, f]));
export const GROUPS = [...new Set(FIELDS.map((f) => f.group))];

// 公式ソフトのタブと区分（Settings タブの 10 の区分、Algorithm タブ、Registers タブの System）
export const LAYOUT = {
  settings: [
    { group: 'PPG', title: 'PPG の設定', en: 'PPG Configuration' },
    { group: '受光部', title: 'PPG の検出', en: 'PPG Detect Configuration' },
    { group: 'LED のシーケンス', title: 'LED のシーケンス', en: 'LED Sequence Control' },
    { group: 'LED の駆動', title: 'LED の駆動', en: 'LED Driver Configuration' },
    { group: '加速度', title: '加速度', en: 'Accelerometer Configuration' },
    { group: '近接', title: '近接', en: 'Proximity' },
    { group: 'ピケットフェンス', title: 'ピケットフェンス', en: 'Picket Fence' },
    { group: '詳細', title: '詳細なモード', en: 'Advanced Modes' },
  ],
  algorithm: [
    { group: 'モード', title: 'アルゴリズムのモード', en: 'Algorithm Mode' },
    { group: 'WHRM', title: '心拍（WHRM）', en: 'WHRM' },
    { group: 'SpO2', title: 'SpO2', en: 'WSpO2' },
  ],
};

// 本実験（2025年12月）の CSV の先頭に記録されていたレジスタの値と同じ設定。
// MAXM86161reg0x11=0x2a, 0x12=0x70, 0x13=0xc0, 0x15=0x11, 0x16=0x42, 0x20=0x21, 0x21=0x03,
// 0x23〜0x25=0x0a, 0x2A=0x3f, KX122reg0x18=0x10, 0x1B=0x04
export const MAIN_EXPERIMENT_PRESET = {
  sampleRate: 128, dualPulse: 0, sampleAverage: 0, integration: 2, alc: 0, addOffset: 0, burstEnable: 0, burstRate: 0, digFilter: 0,
  adcRange: 2, pdBias: 1, pd2AdcRange: 2, pd2Bias: 1,
  ledSeq1: 1, ledSeq2: 2, ledSeq3: 3, ledSeq4: 0, ledSeq5: 0, ledSeq6: 0,
  ledRange: 3, led1mA: 4.86, led2mA: 4.86, led3mA: 4.86, settling: 3, // 4.86 mA = レンジ 124 mA のコード 10
  proxEnable: 0, proxThreshold: 0, pilotMa: 0,
  pfEnable: 0, pfOrder: 1, pfIirTc: 0, pfIirInit: 0, pfSigma: 2,
  gpioCtrl: 0, timestampTag: 0, dacTag: 0, singlePpg: 0, lowPower: 0, externalFclk: 0,
  accelRange: 2, accelRate: 4,
  algoMode: 0, aecEnable: 0, scdEnable: 0, agcEnable: 0, spo2Mode: 0, motionDetect: 0,
};

export function ledSequenceCount(s) {
  let n = 0;
  for (let i = 1; i <= 6; i++) { if (Number(s[`ledSeq${i}`]) === 0) break; n++; }
  return n;
}
export function channelNames(s) {
  const name = { 1: 'LEDC_green', 2: 'LEDC_ir', 3: 'LEDC_red', 8: 'LEDC_pilot', 9: 'LEDC_ambient' };
  const out = [];
  for (let i = 1; i <= ledSequenceCount(s); i++) out.push(name[s[`ledSeq${i}`]] ?? `LEDC${i}`);
  return out;
}
export const accelGainFromRange = (rangeIdx) => [1, 2, 4, 8][rangeIdx] ?? 4; // ±2g→1, ±4g→2, ±8g→4（公式の AccelRangeToGraphGain）
export function effectiveSampleRate(s) {
  if ([2, 9, 10].includes(Number(s.gpioCtrl))) return [12.5, 25, 50, 100, 200, 400, 800, 1600][s.accelRate];
  return Number(s.sampleRate) / [1, 2, 4, 8, 16, 32, 64, 128][s.sampleAverage];
}

// 設定 → 書き込むレジスタの一覧（光学と加速度）。同じレジスタのビットはまとめずに、公式と同じく
// read-modify-write（[target,1,reg,stop,start,value]）で 1 項目ずつ書く。
export function registerWrites(s) {
  const w = [];
  const add = (target, reg, start, width, value, key) => w.push({ target, reg, start, stop: start + width - 1, value: value & ((1 << width) - 1), key });
  for (const f of FIELDS) {
    if (f.kind === 'reg' && s[f.key] !== undefined) add(f.target, f.reg, f.start, f.width, Number(s[f.key]), f.key);
  }
  add(Target.OPTICAL, 0x12, 3, 5, sampleRateToReg(Number(s.sampleRate), Number(s.dualPulse) === 1), 'sampleRate');
  for (const [i, reg] of [[1, 0x23], [2, 0x24], [3, 0x25]]) add(Target.OPTICAL, reg, 0, 8, ledMaToCode(Number(s[`led${i}mA`]), Number(s.ledRange)), `led${i}mA`);
  add(Target.OPTICAL, 0x29, 0, 8, ledMaToCode(Number(s.pilotMa ?? 0), Number(s.ledRange)), 'pilotMa');
  for (const start of [0, 2, 4]) add(Target.OPTICAL, 0x2a, start, 2, Number(s.ledRange), 'ledRange');
  return w;
}

// レジスタの値（{target: {reg: value}}）→ 設定。デバイスから読み戻したときに使う。
export function settingsFromRegisters(regs) {
  const s = {};
  const get = (t, r) => regs?.[t]?.[r];
  for (const f of FIELDS) {
    if (f.kind !== 'reg') continue;
    const v = get(f.target, f.reg);
    if (v === undefined) continue;
    s[f.key] = (v >> f.start) & ((1 << f.width) - 1);
  }
  const sr = get(Target.OPTICAL, 0x12);
  if (sr !== undefined) { const r = regToSampleRate(sr >> 3); s.sampleRate = r.hz; s.dualPulse = r.dualPulse ? 1 : 0; }
  const rge = get(Target.OPTICAL, 0x2a);
  if (rge !== undefined) {
    s.ledRange = rge & 3;
    for (const [i, reg] of [[1, 0x23], [2, 0x24], [3, 0x25]]) { const c = get(Target.OPTICAL, reg); if (c !== undefined) s[`led${i}mA`] = +ledCodeToMa(c, s.ledRange).toFixed(2); }
    const p = get(Target.OPTICAL, 0x29); if (p !== undefined) s.pilotMa = +ledCodeToMa(p, s.ledRange).toFixed(2);
  }
  return s;
}

// フラッシュに記録できる時間の見積もり。BIN は 20 バイトのフレームの並びで、周期パケットが毎秒 1〜2 個入る。
export const FLASH_BYTES = 32 * 1024 * 1024;
export function flashEstimate(s) {
  const ch = ledSequenceCount(s);
  const { samples, frames } = groupLayout(ch, true);
  const fs = effectiveSampleRate(s);
  const framesPerSec = (fs / samples) * frames + 2;
  const bytesPerSec = framesPerSec * 20;
  return { channels: ch, samplesPerGroup: samples, framesPerGroup: frames, bytesPerSec, hours: FLASH_BYTES / bytesPerSec / 3600 };
}

// LED の平均電流の目安 [mA]（CurrentCalculator.LedSupply の簡易版: ピーク電流 × 点灯時間 × 回数）
export function ledAverageCurrent(s) {
  const tint = [14.8, 29.4, 58.7, 117.3][s.integration] * 1e-6;
  const settle = [4, 6, 8, 12][s.settling] * 1e-6;
  const pulses = Number(s.dualPulse) === 1 ? 2 : 1;
  const fs = Number(s.sampleRate);
  let total = 0;
  for (let i = 1; i <= ledSequenceCount(s); i++) {
    const led = Number(s[`ledSeq${i}`]);
    if (led >= 1 && led <= 3) total += Number(s[`led${led}mA`]) * (tint + settle) * fs * pulses;
  }
  return total;
}

export function validate(s) {
  const issues = [];
  const ch = ledSequenceCount(s);
  if (ch === 0) issues.push('LED のシーケンスが 1 つもない');
  const fs = effectiveSampleRate(s);
  const maxRate = { 1: 500, 2: 250, 3: 125, 4: 125, 5: 125, 6: 62.5 }[ch];
  if (maxRate && fs > maxRate * 1.05) issues.push(`シーケンス ${ch} 個と加速度では ${maxRate} Hz を超えると BLE で送りきれない（公式の表 1）。フラッシュに記録する場合は問題ないことがある`);
  if (Number(s.dualPulse) === 1 && ![25, 50, 84, 100].includes(Number(s.sampleRate))) issues.push('デュアルパルスは 25/50/84/100 Hz だけ');
  for (const i of [1, 2, 3]) if (Number(s[`led${i}mA`]) > LED_RANGES_MA[s.ledRange]) issues.push(`LED${i} の電流がレンジ（${LED_RANGES_MA[s.ledRange]} mA）を超えている`);
  if (Number(s.pdBias) !== 1) issues.push('MAXM86161 の PD バイアスは 1 が推奨');
  if (Number(s.algoMode) === 0 && (Number(s.aecEnable) === 1 || Number(s.agcEnable) === 1)) issues.push('生データでは公式ソフトも AEC と AGC を無効にする');
  return issues;
}
