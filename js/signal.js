// 信号の品質の判定、LED 電流の提案、波形の描画。品質の判定と提案は DOM に依存しない。
import { ADC_FULL_SCALE, LED_RANGES_MA, ledMaToCode, ledCodeToMa } from './protocol.js';

export class Ring {
  constructor(n) { this.n = n; this.a = []; }
  push(...v) { this.a.push(...v); if (this.a.length > this.n) this.a.splice(0, this.a.length - this.n); }
  get length() { return this.a.length; }
  last(k) { return this.a.slice(Math.max(0, this.a.length - k)); }
  clear() { this.a = []; }
}

// 直近 sec 秒の各チャネルについて、直流の水準（ADC のフルスケールに対する %）、脈波の振幅（1 秒の移動平均を
// 引いた残りの p2p）、灌流指標 PI（振幅 ÷ 直流 × 100）を求める。
export function channelQuality(values, fs) {
  const n = values.length;
  if (n < fs) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const w = Math.max(3, Math.round(fs));
  const resid = [];
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += values[i];
    if (i >= w) acc -= values[i - w];
    if (i >= w - 1) resid.push(values[i - Math.floor(w / 2)] - acc / w);
  }
  const sorted = [...resid].sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
  const p2p = q(0.98) - q(0.02);
  const max = Math.max(...values), min = Math.min(...values);
  const pct = (mean / ADC_FULL_SCALE) * 100;
  const pi = mean > 0 ? (p2p / mean) * 100 : 0;
  let level = 'good', reason = '';
  if (max >= ADC_FULL_SCALE * 0.98) { level = 'bad'; reason = '上限に張り付いている（電流を下げるか ADC のレンジを上げる）'; }
  else if (min <= 0) { level = 'bad'; reason = '0 に落ちている（センサが浮いているか、電流が小さすぎる）'; }
  else if (pct > 85) { level = 'warn'; reason = '上限に近い。笑いで受光量が増えると張り付くおそれがある'; }
  else if (pct < 0.8) { level = 'warn'; reason = '受光量が小さい（本実験の中央値は緑 2.7%、赤外 5.0%、赤 7.3%）'; }
  else if (pi < 0.02) { level = 'warn'; reason = '脈波がほとんど見えない（装着を確認）'; }
  return { mean, pct, p2p, pi, min, max, level, reason };
}

// 目標の水準（ADC の %）になるように LED の電流を提案する。受光量は電流にほぼ比例するとみなす。
// 既定の目標は本実験（2025年12月、17 ファイル）の水準の中央値。全体モデルはこの水準で学習しているので、
// 水準を大きく変えると入力の性質が変わる。SNR を優先したいときだけ 40% を選ぶ。
export const TUNE_TARGETS = {
  main: { label: '本実験の水準に合わせる（推奨。緑 2.7%、赤外 5.0%、赤 7.3%）', pct: { 1: 2.7, 2: 5.0, 3: 7.3 }, band: [0.6, 1.7] },
  snr: { label: 'ADC の 40% に合わせる（SNR を優先。本実験と条件が変わる）', pct: { 1: 40, 2: 40, 3: 40 }, band: [0.62, 1.5] },
};
export function suggestLedCurrent(currentMa, rangeIdx, pct, { target = 40, min = 0.5 } = {}) {
  const maxMa = LED_RANGES_MA[rangeIdx];
  let next;
  if (pct >= 97) next = currentMa / 2;
  else if (pct <= 0.2) next = currentMa * 4 || 2;
  else next = currentMa * (target / pct);
  next = Math.max(min, Math.min(maxMa, next));
  const code = ledMaToCode(next, rangeIdx);
  return { mA: +ledCodeToMa(code, rangeIdx).toFixed(2), code, saturatedAtMax: next >= maxMa && pct < target * 0.8 };
}

export function overallLevel(qs) {
  const ls = qs.filter(Boolean).map((q) => q.level);
  if (!ls.length) return 'none';
  if (ls.includes('bad')) return 'bad';
  if (ls.includes('warn')) return 'warn';
  return 'good';
}

// ---------------------------------------------------------------- 描画
const COLORS = ['#1E8C3A', '#5B3A99', '#D1342A', '#888', '#444', '#bbb'];
export function drawTraces(canvas, series, { title = '', normalize = true, labels = [] } = {}) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (canvas.width !== W * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const css = getComputedStyle(document.documentElement);
  g.fillStyle = css.getPropertyValue('--plot-bg') || '#fff';
  g.fillRect(0, 0, W, H);
  g.strokeStyle = css.getPropertyValue('--plot-grid') || '#eee';
  g.lineWidth = 1;
  for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(0, (H * i) / 4); g.lineTo(W, (H * i) / 4); g.stroke(); }
  const n = Math.max(...series.map((s) => s.length), 2);
  let gmin = Infinity, gmax = -Infinity;
  if (!normalize) for (const s of series) for (const v of s) { if (v < gmin) gmin = v; if (v > gmax) gmax = v; }
  series.forEach((s, k) => {
    if (s.length < 2) return;
    let mn = gmin, mx = gmax;
    if (normalize) { mn = Math.min(...s); mx = Math.max(...s); }
    const span = mx - mn || 1;
    g.strokeStyle = COLORS[k % COLORS.length];
    g.lineWidth = 1.4;
    g.beginPath();
    s.forEach((v, i) => {
      const x = (i / (n - 1)) * W;
      const y = H - 6 - ((v - mn) / span) * (H - 12);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    });
    g.stroke();
  });
  g.fillStyle = css.getPropertyValue('--text-2') || '#555';
  g.font = '12px system-ui, sans-serif';
  if (title) g.fillText(title, 6, 14);
  labels.forEach((l, k) => { g.fillStyle = COLORS[k % COLORS.length]; g.fillText(l, W - 60 * (labels.length - k), 14); });
}
