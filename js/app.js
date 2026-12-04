// 画面の動作。通信は device.js、設定は settings.js、変換は converter.js、記録は recorder.js。
import * as P from './protocol.js';
import * as S from './settings.js';
import { requestDevice } from './device.js';
import { Store, download, toCsv, isMobile } from './storage.js';
import * as Sess from './session.js';
import { Ring, channelQuality, suggestLedCurrent, overallLevel, drawTraces, TUNE_TARGETS } from './signal.js';
import { PcRecorder, joinParts } from './recorder.js';
import { convertLog } from './converter.js';
import { REGISTER_MAPS, SYSTEM_ITEMS, allRegisters } from './regmap.js';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const store = new Store();
const entries = new Map(); // id → { dev, card, ppg[], acc[], recorder, quality, rate }
let settings = loadJson('ppg-settings') || { ...S.MAIN_EXPERIMENT_PRESET };
let session = loadJson('ppg-session') || null;

function loadJson(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function saveJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 容量など */ } }

function toast(msg, ms = 4000) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
async function guard(label, fn) {
  try { return await fn(); } catch (e) { console.error(e); toast(`${label}: ${e.message}`, 8000); logLine('system', `✖ ${label}: ${e.message}`); return undefined; }
}

// ======================================================================== タブ
$$('#tabs button').forEach((b) => b.addEventListener('click', () => {
  $$('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  $$('.tab').forEach((t) => t.classList.toggle('on', t.id === `tab-${b.dataset.tab}`));
  if (b.dataset.tab === 'reflection') renderReflection();
  if (['import', 'registers', 'settings', 'algorithm'].includes(b.dataset.tab)) renderDeviceSelects();
}));

// ======================================================================== 保存先
async function refreshFolderState() {
  $('#folderState').textContent = store.ready ? `保存先: ${store.name}` : '保存先: 未選択（ダウンロードに保存）';
  $('#folderState').className = `pill ${store.ready ? '' : 'warn'}`;
  // フォルダを選べないブラウザ（スマホ）では、ボタンを出さずにブラウザの中に保存する
  $('#pickFolder').hidden = !window.showDirectoryPicker || /Android/i.test(navigator.userAgent);
  renderStoredSessions();
}
$('#pickFolder').addEventListener('click', () => guard('保存先', async () => {
  if (!store.ready && await store.regrant()) { await refreshFolderState(); return; }
  await store.pickRoot(); await refreshFolderState(); saveSession();
}));
store.init().then(refreshFolderState);

// ======================================================================== デバイス
const sessionFolder = () => (session ? Sess.folderOf(session) : '未割り当て');
const labelOf = (e) => (e.card.querySelector('input.label').value.trim() || e.dev.name);

$('#addDevice').addEventListener('click', () => guard('接続', async () => {
  const dev = await requestDevice();
  if (entries.has(dev.id)) { toast('すでに一覧にある'); return; }
  const e = makeEntry(dev);
  await dev.connect();
  await guard('情報の読み出し', () => dev.readInfo());
  renderDeviceSelects();
}));

function makeEntry(dev) {
  const card = $('#deviceCard').content.firstElementChild.cloneNode(true);
  const e = { dev, card, ppg: Array.from({ length: 6 }, () => new Ring(128 * 10)), acc: Array.from({ length: 3 }, () => new Ring(128 * 10)), recorder: null, quality: [], rate: 0, sampleTimes: new Ring(1000) };
  entries.set(dev.id, e);
  const known = session?.devices.find((d) => d.id === dev.id);
  card.querySelector('input.label').value = known?.label || '';
  card.querySelector('input.label').addEventListener('change', () => { syncSessionDevices(); renderDeviceSelects(); });
  $('#deviceList').append(card);
  $('#noDevice').hidden = true;
  dev.addEventListener('state', () => renderCard(e));
  dev.addEventListener('info', () => renderCard(e));
  dev.addEventListener('log', (ev) => logLine(labelOf(e), `${ev.detail.dir} ${ev.detail.hex}  ${ev.detail.note}`));
  dev.addEventListener('disconnected', (ev) => {
    const d = ev.detail;
    logLine(labelOf(e), d.intentional ? '切断した' : '接続が切れた');
    if (!d.intentional) {
      toast(`${labelOf(e)} の接続が切れた。${dev.flashLogging ? 'フラッシュへの記録は続いている。' : ''}自動でつなぎ直す`, 8000);
      if (session) { Sess.addEvent(session, 'ble_lost', { device: labelOf(e), note: d.wasStreaming ? '計測中' : '' }); saveSession(); }
    }
    const saving = e.recorder && e.recorder.active ? guard('PC 記録の保存', () => finishRecording(e)) : Promise.resolve();
    if (!d.intentional && entries.has(dev.id)) saving.then(() => autoReconnect(e));
  });
  dev.onSamples = (samples, periodic, at) => {
    for (const s of samples) {
      s.ppg.forEach((v, c) => e.ppg[c].push(v));
      if (s.acc) s.acc.forEach((v, a) => e.acc[a].push(v));
      e.sampleTimes.push(at);
    }
  };
  card.addEventListener('click', (ev) => {
    const act = ev.target.closest('button')?.dataset.act;
    if (act) deviceAction(e, act);
  });
  renderCard(e);
  return e;
}

// 意図しない切断のあと，自動でつなぎ直す．つないだ直後に，デバイスに残っている計測を止める（device.js）．
// 波形は自動では再開しない（切れた原因が分かるまで，同じ負荷をすぐにかけない）．
async function autoReconnect(e) {
  const dev = e.dev;
  if (dev.reconnecting) return;   // つなぎ直しの途中で切れたときは，続いている方に任せる
  const ok = await dev.reconnect({ onAttempt: (i, n) => logLine(labelOf(e), `再接続 ${i}/${n} 回目`) });
  if (!entries.has(dev.id)) return;
  if (ok) {
    await guard('情報の読み出し', () => dev.readInfo());
    logLine(labelOf(e), '再接続した');
    toast(`${labelOf(e)} に再接続した。${dev.flashLogging ? 'フラッシュへの記録は続いている。' : '波形は「波形を見る」で再開する'}`, 8000);
    if (session) { Sess.addEvent(session, 'ble_reconnected', { device: labelOf(e) }); saveSession(); }
  } else if (!dev.connected && !dev._intentional) {
    toast(`${labelOf(e)} に再接続できなかった。基板の電源を入れ直してから「接続」を押す`, 10000);
  }
}

function currentSettingsFor(e) { return e.dev.settings || settings; }

async function deviceAction(e, act) {
  const dev = e.dev;
  const name = labelOf(e);
  switch (act) {
    case 'connect': return guard('接続', async () => { await dev.connect(); await dev.readInfo(); });
    case 'disconnect': return guard('切断', () => dev.disconnect());
    case 'info': return guard('情報', () => dev.readInfo());
    case 'apply': return guard('設定の書き込み', async () => { await dev.applySettings(settings); toast(`${name} に設定を書き込んだ`); });
    case 'preview': return guard('波形', async () => {
      if (!dev.settings) await dev.applySettings(settings);
      e.ppg.forEach((r) => r.clear()); e.acc.forEach((r) => r.clear());
      await dev.startStreaming(currentSettingsFor(e));
    });
    case 'stop': return guard('停止', async () => { if (e.recorder?.active) await finishRecording(e); else await dev.stopStreaming(); });
    case 'record': return guard('PC 記録', async () => {
      if (e.recorder?.active) { await finishRecording(e); return; }
      if (dev.streaming) await dev.stopStreaming();
      if (!dev.settings) await dev.applySettings(settings);
      const base = `${Sess.safeName(name)}_MAXM86161_${Sess.localStamp()}`;
      e.recorder = new PcRecorder(store, [sessionFolder(), 'devices', Sess.safeName(name)], base);
      dev.onFrame = (f) => e.recorder?.addFrame(f);
      await dev.startStreaming(currentSettingsFor(e), { header: async () => { await e.recorder.start(await dev.buildHeader()); } });
      if (session) { Sess.addEvent(session, 'pc_record_start', { device: name, note: base }); saveSession(); }
      renderCard(e);
    });
    case 'tune': return guard('LED 電流の調整', () => tuneLed(e));
    case 'flashStart': return guard('フラッシュ記録', () => startFlash(e));
    case 'flashStop': return guard('フラッシュ記録の停止', () => stopFlash(e));
    case 'remove':
      if (e.recorder?.active) { toast('PC 記録を止めてから外す'); return undefined; }
      await guard('切断', () => dev.disconnect());
      entries.delete(dev.id); e.card.remove(); $('#noDevice').hidden = entries.size > 0; renderDeviceSelects();
      return undefined;
    default: return undefined;
  }
}

async function finishRecording(e) {
  const r = e.recorder;
  if (e.dev.connected && e.dev.streaming) await e.dev.stopStreaming();
  e.dev.onFrame = null;
  const { binName, summary } = await r.stop();
  e.recorder = null;
  if (session) { Sess.addEvent(session, 'pc_record_stop', { device: labelOf(e), note: `${binName} ${summary.samples} サンプル` }); saveSession(); }
  toast(`保存した: ${binName}（${summary.samples} サンプル、抜けたフレーム ${summary.missedFrames}）`, 8000);
  renderCard(e);
}

async function startFlash(e) {
  const dev = e.dev;
  if (!dev.settings) await dev.applySettings(settings);
  const s = currentSettingsFor(e);
  const est = S.flashEstimate(s);
  if (!confirm(`${labelOf(e)} のフラッシュへの記録を始める。\n・前の BIN は消える（取り出し済みか確認）\n・満杯まで約 ${est.hours.toFixed(1)} 時間\n始めてよいか？`)) return;
  let headerEpoch = null;
  await dev.startFlashLog(s, async () => { const h = await dev.buildHeader(); headerEpoch = P.parseLogHeader(h).epochMs; return h; },
    { name: 'MAXM8616', onProgress: (m) => toast(m, 1500) });
  if (session) {
    Sess.addEvent(session, 'flash_start', { device: labelOf(e), note: `ヘッダの時刻 ${headerEpoch}`, epochMs: headerEpoch ?? Date.now() });
    Sess.setChecklist(session, 'flash_started', true);
    saveSession(); renderSession();
  }
  toast(`${labelOf(e)}: フラッシュへの記録を始めた。BLE を切断しても記録は続く`, 8000);
}

async function stopFlash(e) {
  await e.dev.stopFlashLog();
  if (session) { Sess.addEvent(session, 'flash_stop', { device: labelOf(e) }); saveSession(); renderSession(); }
  toast(`${labelOf(e)}: フラッシュへの記録を止めた。USB でつなぎ、BIN を「取り込み」で変換する`, 8000);
}

// LED 電流の自動調整: 3 秒ずつ計測し、直流の水準が目標（既定は本実験の水準）に入るよう電流を変える（最大 5 回）。
// すでに目標の範囲に入っていて、0 落ちや張り付きがなければ電流は変えない。
async function tuneLed(e) {
  const dev = e.dev;
  const tgt = TUNE_TARGETS[$('#tuneTarget').value] || TUNE_TARGETS.main;
  let s = { ...currentSettingsFor(e) };
  const n = S.ledSequenceCount(s);
  const lines = [];
  for (let it = 0; it < 5; it++) {
    await dev.applySettings(s);
    e.ppg.forEach((r) => r.clear());
    await dev.startStreaming(s);
    await sleep(3500);
    const fs = S.effectiveSampleRate(s);
    const qs = [];
    for (let c = 0; c < n; c++) qs.push(channelQuality(e.ppg[c].last(fs * 3), fs));
    await dev.stopStreaming();
    let changed = false;
    const msg = [];
    for (let c = 0; c < n; c++) {
      const led = Number(s[`ledSeq${c + 1}`]);
      if (led < 1 || led > 3 || !qs[c]) continue;
      const key = `led${led}mA`;
      const goal = tgt.pct[led];
      const inBand = qs[c].pct >= goal * tgt.band[0] && qs[c].pct <= goal * tgt.band[1] && qs[c].level !== 'bad';
      msg.push(`LED${led} ${Number(s[key]).toFixed(2)}mA → ${qs[c].pct.toFixed(1)}%（目標 ${goal}%）`);
      if (inBand) continue;
      const sug = suggestLedCurrent(Number(s[key]), Number(s.ledRange), qs[c].pct, { target: goal, min: 0.2 });
      if (Math.abs(sug.mA - Number(s[key])) >= 0.1) { s[key] = sug.mA; changed = true; }
      if (sug.saturatedAtMax) msg.push(`LED${led} はレンジの上限。レンジを上げるか装着を確認`);
    }
    lines.push(`${it + 1} 回目: ${msg.join(' / ')}`);
    if (!changed) break;
  }
  await dev.applySettings(s);
  if (session) { Sess.addEvent(session, 'led_tuned', { device: labelOf(e), note: `${$('#tuneTarget').value}: ` + ['led1mA', 'led2mA', 'led3mA'].map((k) => `${k}=${s[k]}`).join(' ') }); saveSession(); }
  toast(`LED 電流を調整した（${labelOf(e)}）\n${lines.join('\n')}`, 12000);
  logLine(labelOf(e), lines.join('\n'));
  renderCard(e);
}

function renderCard(e) {
  const { dev, card } = e;
  const st = card.querySelector('.state');
  const state = !dev.connected ? (dev.reconnecting ? '再接続中' : dev.flashLogging ? '切断中（フラッシュ記録中）' : '未接続') : e.recorder?.active ? 'PC に記録中' : dev.flashLogging ? 'フラッシュ記録中' : dev.streaming ? '計測中' : '接続済み';
  st.textContent = state;
  st.className = `badge state ${dev.connected ? (e.recorder?.active || dev.flashLogging ? 'warn' : 'good') : ''}`;
  const i = dev.info || {};
  const s = currentSettingsFor(e);
  card.querySelector('.meta').textContent =
    `${dev.name}  電池 ${i.battery ?? '-'}%  部品 ${i.partId ?? '-'}  nRF ${i.nrfFirmware ?? '-'}  NIM ${i.nimFirmware ?? '-'}  センサハブ ${i.shFirmware?.sensorHub ?? '-'}\n` +
    `フラッシュ: ${i.flashLogging === true ? '記録中' : i.flashLogging === false ? '停止' : '-'}${i.flashFull ? '（満杯）' : ''}  ` +
    `設定: ${s.sampleRate} Hz、LED ${['led1mA', 'led2mA', 'led3mA'].map((k) => Number(s[k]).toFixed(1)).join('/')} mA${dev.settings ? '' : '（未書き込み）'}`;
  const b = (act) => card.querySelector(`[data-act="${act}"]`);
  b('connect').disabled = dev.connected || dev.reconnecting;
  for (const a of ['disconnect', 'info', 'apply', 'preview', 'record', 'tune', 'flashStart', 'flashStop']) b(a).disabled = !dev.connected;
  b('apply').disabled = !dev.connected || dev.streaming;
  b('preview').disabled = !dev.connected || dev.streaming;
  b('tune').disabled = !dev.connected || dev.streaming;
  b('stop').disabled = !dev.streaming && !e.recorder?.active;
  b('record').textContent = e.recorder?.active ? 'PC 記録を止めて保存' : 'PC に記録';
  b('flashStart').disabled = !dev.connected || dev.flashLogging;
}

// 波形と品質の更新（5 Hz）
setInterval(() => {
  for (const e of entries.values()) {
    const s = currentSettingsFor(e);
    const n = S.ledSequenceCount(s);
    const fs = S.effectiveSampleRate(s);
    const names = S.channelNames(s).map((x) => x.replace('LEDC_', ''));
    drawTraces(e.card.querySelector('canvas.ppg'), e.ppg.slice(0, n).map((r) => r.last(fs * 8)), { title: 'PPG（各チャネルを縦に正規化、8 秒）', labels: names });
    drawTraces(e.card.querySelector('canvas.acc'), e.acc.map((r) => r.last(fs * 8)), { title: '加速度 [mg]', normalize: false, labels: ['X', 'Y', 'Z'] });
  }
}, 200);
setInterval(() => {
  for (const e of entries.values()) {
    const s = currentSettingsFor(e);
    const n = S.ledSequenceCount(s);
    const fs = S.effectiveSampleRate(s);
    const now = Date.now();
    const recent = e.sampleTimes.a.filter((t) => now - t < 5000).length / 5;
    const qs = [];
    for (let c = 0; c < n; c++) qs.push(e.dev.streaming ? channelQuality(e.ppg[c].last(fs * 4), fs) : null);
    e.quality = qs;
    const lv = overallLevel(qs);
    const badge = e.card.querySelector('.quality');
    badge.textContent = { good: '品質 良', warn: '品質 注意', bad: '品質 不良', none: '品質 -' }[lv];
    badge.className = `badge quality ${lv === 'none' ? '' : lv}`;
    const names = S.channelNames(s);
    const st = e.dev.assembler?.stats;
    e.card.querySelector('.quality-table').innerHTML = !e.dev.streaming ? '' : `<table><tr><th>チャネル</th><th>水準（ADC の %）</th><th>脈波の振幅</th><th>PI [%]</th><th>判定</th></tr>${
      qs.map((q, c) => (q ? `<tr><td>${names[c]}</td><td>${q.pct.toFixed(1)}</td><td>${q.p2p.toFixed(0)}</td><td>${q.pi.toFixed(2)}</td><td class="${q.level}">${q.level === 'good' ? '良' : esc(q.reason)}</td></tr>` : `<tr><td>${names[c]}</td><td colspan="4">集計中</td></tr>`)).join('')
    }</table><div class="hint">受信 ${recent.toFixed(1)} サンプル/秒（設定 ${fs} Hz）、抜けたフレーム ${st?.missedFrames ?? 0}、区切り直し ${st?.badGroups ?? 0}${e.recorder?.active ? `、記録 ${(e.recorder.bytes / 1024).toFixed(0)} KB` : ''}</div>`;
  }
}, 1000);

// ======================================================================== Settings と Algorithm（公式ソフトの 2 つのタブ）
let settingsTargetId = '*';
let lastApplied = localStorage.getItem('ppg-settings-applied');
function markDirty() {
  const dirty = JSON.stringify(settings) !== lastApplied;
  $$('.dirty').forEach((el) => { el.hidden = !dirty; });
}
function renderSettingsTargets() {
  const opts = `<option value="*">接続中のすべてのデバイス</option>` + [...entries.values()].map((e) => `<option value="${esc(e.dev.id)}">${esc(labelOf(e))}</option>`).join('');
  $$('.settingsTarget').forEach((sel) => { sel.innerHTML = opts; sel.value = [...sel.options].some((o) => o.value === settingsTargetId) ? settingsTargetId : '*'; });
}
$$('.settingsTarget').forEach((sel) => sel.addEventListener('change', () => { settingsTargetId = sel.value; renderSettingsTargets(); }));
function targetsForSettings() {
  return [...entries.values()].filter((e) => e.dev.connected && (settingsTargetId === '*' || e.dev.id === settingsTargetId));
}
// 項目の右下に出すレジスタの名前（公式のレジスタマップから引く）
function regLabelOf(f) {
  if (f.regLabel) return f.regLabel;
  if (f.kind === 'reg') {
    const map = REGISTER_MAPS.find((m) => m.target === f.target);
    for (const r of allRegisters(map)) {
      if (r.addr !== f.reg) continue;
      const hit = r.fields.find(([, hi, lo]) => lo === f.start && hi === f.start + f.width - 1);
      const bits = f.width === 8 ? '' : `[${f.start + f.width - 1}:${f.start}]`.replace(/\[(\d+):\1\]/, '[$1]');
      return `${hit ? hit[0] : r.name} 0x${f.reg.toString(16).padStart(2, '0').toUpperCase()}${bits}`;
    }
  }
  if (f.kind === 'algo') return `センサハブ ${f.algo.toUpperCase()} ${f.item}`;
  return '';
}
function ledCodeText(key) {
  const n = { led1mA: 1, led2mA: 2, led3mA: 3, pilotMa: 0 }[key];
  if (n === undefined) return '';
  const code = P.ledMaToCode(Number(settings[key]), Number(settings.ledRange));
  return `コード ${code}（${P.ledCodeToMa(code, Number(settings.ledRange)).toFixed(2)} mA）`;
}
function renderForm(tab) {
  const form = $(`#form-${tab}`);
  form.innerHTML = '';
  for (const g of S.LAYOUT[tab]) {
    const fsEl = document.createElement('fieldset');
    fsEl.innerHTML = `<legend>${esc(g.title)} <span class="en">${esc(g.en)}</span></legend>`;
    for (const f of S.FIELDS.filter((x) => x.group === g.group)) {
      const row = document.createElement('div');
      row.className = `field${f.advanced ? ' adv' : ''}`;
      const id = `f_${f.key}`;
      const input = f.options
        ? `<select id="${id}">${f.options.map((o) => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}</select>`
        : `<input id="${id}" type="number" min="${f.number.min}" max="${f.number.max}" step="${f.number.step}" placeholder="${f.kind === 'algo' ? '空欄なら書かない' : ''}">`;
      row.innerHTML = `<label for="${id}">${esc(f.label)}</label>${input}<div class="meta-line"><span class="code" data-code="${f.key}">${esc(ledCodeText(f.key))}</span><span class="reg">${esc(regLabelOf(f))}</span></div>${f.help ? `<div class="help">${esc(f.help)}</div>` : ''}`;
      fsEl.append(row);
      const el = row.querySelector(`#${id}`);
      el.value = settings[f.key] ?? '';
      el.addEventListener('change', () => {
        settings[f.key] = el.value === '' ? '' : Number(el.value);
        saveJson('ppg-settings', settings);
        $$('[data-code]').forEach((c) => { c.textContent = ledCodeText(c.dataset.code); });
        renderSettingsSummary(); markDirty();
      });
    }
    form.append(fsEl);
  }
  if (tab === 'settings') {
    const fsEl = document.createElement('fieldset');
    fsEl.className = 'wide';
    fsEl.innerHTML = '<legend>消費電流と記録時間の目安 <span class="en">Supply Current</span></legend><div id="settingsSummary"></div>';
    form.append(fsEl);
  }
}
function renderSettingsForms() { renderForm('settings'); renderForm('algorithm'); renderSettingsSummary(); markDirty(); }
function renderSettingsSummary() {
  const est = S.flashEstimate(settings);
  const issues = S.validate(settings);
  $('#flashHours').textContent = est.hours.toFixed(1);
  const el = $('#settingsSummary');
  if (!el) return;
  el.innerHTML = `<table class="kv">
    <tr><th>出力の周波数</th><td><b>${S.effectiveSampleRate(settings)} Hz</b></td></tr>
    <tr><th>チャネル</th><td>${S.channelNames(settings).map((x) => x.replace('LEDC_', '')).join(' / ')}</td></tr>
    <tr><th>LED の平均電流</th><td><b>${S.ledAverageCurrent(settings).toFixed(3)} mA</b>（ピーク電流 × 点灯時間 × 回数の目安）</td></tr>
    <tr><th>フラッシュが満杯まで</th><td><b>約 ${est.hours.toFixed(1)} 時間</b>（${(est.bytesPerSec / 1024).toFixed(2)} KB/秒。実機で要確認）</td></tr>
  </table>` + (issues.length ? `<div class="issue">${issues.map(esc).join('<br>')}</div>` : '<div class="ok">設定に問題は見つからない</div>');
}
async function settingsCommand(cmd) {
  if (cmd === 'preset') { settings = { ...S.MAIN_EXPERIMENT_PRESET }; saveJson('ppg-settings', settings); renderSettingsForms(); toast('本実験（2025年12月）と同じ設定にした'); return; }
  if (cmd === 'save') { download(`settings_${Sess.localStamp()}.json`, JSON.stringify(settings, null, 2)); return; }
  if (cmd === 'apply') return guard('書き込み', async () => {
    const ts = targetsForSettings();
    if (!ts.length) { toast('接続中のデバイスがない'); return; }
    for (const e of ts) { await e.dev.applySettings(settings); renderCard(e); }
    lastApplied = JSON.stringify(settings); localStorage.setItem('ppg-settings-applied', lastApplied); markDirty();
    if (session) { session.settings = { ...settings }; Sess.addEvent(session, 'settings_applied', { device: ts.map(labelOf).join(' ') }); saveSession(); }
    toast(`${ts.length} 台に書き込んだ`);
  });
  if (cmd === 'readBack') return guard('読み込み', async () => {
    const e = targetsForSettings()[0];
    if (!e) { toast('接続中のデバイスがない'); return; }
    const optRegs = [0x02, 0x0d, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x29, 0x2a];
    const regs = await e.dev.readAllRegisters(optRegs, [0x18, 0x1b]);
    const sys = await e.dev.readSystem();
    settings = { ...settings, ...S.settingsFromRegisters(regs) };
    for (const k of ['rtcPrescale', 'vled', 'vdd', 'vddLdo', 'bbstIset', 'bbstVset', 'connParams', 'externalFclk']) if (sys[k] !== null && sys[k] !== undefined) settings[k] = sys[k];
    saveJson('ppg-settings', settings);
    lastApplied = JSON.stringify(settings); localStorage.setItem('ppg-settings-applied', lastApplied);
    renderSettingsForms(); toast(`${labelOf(e)} の設定を読み込んだ`);
  });
  return undefined;
}
$$('.toolbar[data-form]').forEach((bar) => {
  bar.addEventListener('click', (ev) => { const c = ev.target.closest('button')?.dataset.cmd; if (c) settingsCommand(c); });
  const adv = bar.querySelector('.showAdvanced');
  if (adv) adv.addEventListener('change', () => $$('.form').forEach((f) => f.classList.toggle('show-adv', adv.checked)));
  const load = bar.querySelector('.loadSettings');
  if (load) load.addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    settings = { ...S.MAIN_EXPERIMENT_PRESET, ...JSON.parse(await f.text()) };
    saveJson('ppg-settings', settings); renderSettingsForms(); toast('設定を読み込んだ');
  });
});

// ======================================================================== 実験
let saveTimer = null;
function saveSession() {
  if (!session) return;
  saveJson('ppg-session', session);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => guard('実験の保存', async () => {
    const dir = [Sess.folderOf(session)];
    await store.writeFile([...dir, 'session.json'], JSON.stringify(session, null, 2));
    await store.writeFile([...dir, 'events.csv'], toCsv(session.events, Sess.EVENT_COLS));
    if (session.reflection.length) await store.writeFile([...dir, 'reflection.csv'], toCsv(session.reflection, Sess.REFLECTION_COLS));
    if (session.settings) await store.writeFile([...dir, 'settings.json'], JSON.stringify(session.settings, null, 2));
    renderStoredSessions();
  }), store.ready ? 400 : 60000);
}
function syncSessionDevices() {
  if (!session) return;
  for (const e of entries.values()) {
    let d = session.devices.find((x) => x.id === e.dev.id);
    if (!d) { d = { id: e.dev.id, name: e.dev.name, label: labelOf(e), ear: '' }; session.devices.push(d); }
    d.label = labelOf(e);
  }
  saveSession(); renderSession();
}
function renderSession() {
  $('#sessionFolder').textContent = session ? `フォルダ: ${Sess.folderOf(session)}（${store.ready ? store.name : 'ダウンロード'}）` : '実験を始めていない';
  if (!session) { $('#checklist').innerHTML = ''; $('#eventTable').innerHTML = ''; $('#sessionDevices').innerHTML = ''; return; }
  $('#sParticipant').value = session.participant; $('#sExperimenter').value = session.experimenter; $('#sPlannedEnd').value = session.planned_end;
  $('#sNotes').value = session.notes; $('#sInterview').value = session.interview; $('#calibText').value = session.calibration_text;
  $('#checklist').innerHTML = Sess.CHECKLIST.map((c) => {
    const st = session.checklist[c.key];
    return `<li><span class="step">${c.step}</span><label class="inline"><input type="checkbox" data-key="${c.key}" ${st?.done ? 'checked' : ''}> ${esc(c.label)}</label><span class="when">${st?.done ? esc(st.time.slice(11, 19)) : ''}</span></li>`;
  }).join('');
  $('#sessionDevices').innerHTML = session.devices.length ? `<table><tr><th>ラベル</th><th>デバイス</th><th>耳</th></tr>${session.devices.map((d, i) =>
    `<tr><td>${esc(d.label)}</td><td>${esc(d.name)}</td><td><select data-ear="${i}"><option value="">-</option><option value="R" ${d.ear === 'R' ? 'selected' : ''}>右</option><option value="L" ${d.ear === 'L' ? 'selected' : ''}>左</option></select></td></tr>`).join('')}</table>`
    : '<p class="hint">「デバイス」で接続し、ラベル（例: P01_R）を付けると、ここに入る。</p>';
  $('#eventTable').innerHTML = `<tr><th>時刻</th><th>種類</th><th>デバイス</th><th>メモ</th></tr>` + [...session.events].reverse().map((ev) =>
    `<tr><td>${esc(ev.time.slice(11, 23))}</td><td>${esc(ev.type)}</td><td>${esc(ev.device)}</td><td>${esc(ev.note)}</td></tr>`).join('');
}
$('#checklist').addEventListener('change', (ev) => {
  const k = ev.target.dataset.key; if (!k) return;
  Sess.setChecklist(session, k, ev.target.checked); Sess.addEvent(session, `check:${k}`, { note: ev.target.checked ? '完了' : '取り消し' });
  saveSession(); renderSession();
});
$('#sessionDevices').addEventListener('change', (ev) => {
  const i = ev.target.dataset.ear; if (i === undefined) return;
  session.devices[Number(i)].ear = ev.target.value; saveSession();
});
for (const [id, key] of [['#sParticipant', 'participant'], ['#sExperimenter', 'experimenter'], ['#sPlannedEnd', 'planned_end'], ['#sNotes', 'notes'], ['#sInterview', 'interview'], ['#calibText', 'calibration_text']]) {
  $(id).addEventListener('change', () => { if (!session) return; session[key] = $(id).value; saveSession(); renderSession(); });
}
$('#newSession').addEventListener('click', () => {
  const p = $('#sParticipant').value.trim();
  if (!p) { toast('参加者 ID を入れる'); return; }
  if (session && !confirm('今の実験を閉じて、新しい実験を始める？（今の実験は保存済み）')) return;
  session = Sess.newSession({ participant: p, experimenter: $('#sExperimenter').value, plannedEnd: $('#sPlannedEnd').value });
  session.settings = { ...settings };
  Sess.addEvent(session, 'session_start');
  syncSessionDevices(); saveSession(); renderSession();
  if (!store.ready) toast('保存先のフォルダを選んでおくと、自動で保存される', 6000);
});
$('#openSession').addEventListener('click', () => {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json';
  inp.onchange = async () => { const f = inp.files[0]; if (!f) return; session = JSON.parse(await f.text()); saveJson('ppg-session', session); renderSession(); toast(`開いた: ${Sess.folderOf(session)}`); };
  inp.click();
});
// ブラウザの中（スマホ）やフォルダに保存した実験を、zip で書き出す / 開く
async function renderStoredSessions() {
  const sel = $('#storedSessions');
  if (!sel) return;
  const fs = await store.folders().catch(() => []);
  sel.innerHTML = fs.length ? fs.reverse().map((f) => `<option>${esc(f)}</option>`).join('') : '<option value="">（保存した実験はない）</option>';
}
$('#exportZip').addEventListener('click', () => guard('書き出し', async () => {
  if (!requireSession()) return;
  if (!store.ready) { toast('保存先が無いので、書き出すものがない（記録はダウンロードで保存済み）'); return; }
  clearTimeout(saveTimer);
  const dir = [Sess.folderOf(session)];
  await store.writeFile([...dir, 'session.json'], JSON.stringify(session, null, 2));
  await store.writeFile([...dir, 'events.csv'], toCsv(session.events, Sess.EVENT_COLS));
  if (session.reflection.length) await store.writeFile([...dir, 'reflection.csv'], toCsv(session.reflection, Sess.REFLECTION_COLS));
  const { blob, count } = await store.zipFolder(Sess.folderOf(session));
  download(`${Sess.folderOf(session)}.zip`, blob);
  toast(`${count} 個のファイルを ${Sess.folderOf(session)}.zip に書き出した`);
}));
$('#openStored').addEventListener('click', () => guard('開く', async () => {
  const f = $('#storedSessions').value;
  if (!f) return;
  const file = await store.readFile([f, 'session.json']);
  session = JSON.parse(await file.text());
  saveJson('ppg-session', session); renderSession(); toast(`開いた: ${f}`);
}));
$('#zipStored').addEventListener('click', () => guard('書き出し', async () => {
  const f = $('#storedSessions').value;
  if (!f) return;
  const { blob, count } = await store.zipFolder(f);
  download(`${f}.zip`, blob);
  toast(`${count} 個のファイルを ${f}.zip に書き出した`);
}));

function requireSession() { if (!session) { toast('先に「新しい実験を始める」を押す'); return false; } return true; }
$('#syncStart').addEventListener('click', () => { if (!requireSession()) return; Sess.addEvent(session, 'sync_tap', { note: '開始' }); Sess.setChecklist(session, 'sync_start', true); saveSession(); renderSession(); toast('開始の同期タップを記録した'); });
$('#syncEnd').addEventListener('click', () => { if (!requireSession()) return; Sess.addEvent(session, 'sync_tap', { note: '終了' }); Sess.setChecklist(session, 'sync_end', true); saveSession(); renderSession(); toast('終了の同期タップを記録した'); });
$('#addEvent').addEventListener('click', () => { if (!requireSession()) return; Sess.addEvent(session, 'note', { note: $('#eventNote').value }); $('#eventNote').value = ''; saveSession(); renderSession(); });
$('#flashStartAll').addEventListener('click', () => guard('フラッシュ記録', async () => {
  if (!requireSession()) return;
  const ids = new Set(session.devices.map((d) => d.id));
  const es = [...entries.values()].filter((e) => ids.has(e.dev.id) && e.dev.connected);
  if (!es.length) { toast('割り当て済みで接続中のデバイスがない'); return; }
  for (const e of es) await startFlash(e);
}));
$('#flashStopAll').addEventListener('click', () => guard('フラッシュ記録の停止', async () => {
  if (!requireSession()) return;
  const es = [...entries.values()].filter((e) => e.dev.connected);
  for (const e of es) await stopFlash(e);
  Sess.setChecklist(session, 'flash_stopped', true); saveSession(); renderSession();
}));

// キャリブレーション（大きな文字で指示を出し、区間を出来事として残す）
let calibAbort = false;
function beep(freq = 880, ms = 150) {
  try { const a = new AudioContext(); const o = a.createOscillator(); o.frequency.value = freq; o.connect(a.destination); o.start(); setTimeout(() => { o.stop(); a.close(); }, ms); } catch { /* 音が出せない環境 */ }
}
$('#calibRun').addEventListener('click', () => guard('キャリブレーション', async () => {
  if (!requireSession()) return;
  const steps = Sess.parseCalibration($('#calibText').value);
  session.calibration_text = $('#calibText').value;
  calibAbort = false;
  $('#calibOverlay').hidden = false;
  Sess.addEvent(session, 'calib_begin');
  for (let i = 0; i < steps.length && !calibAbort; i++) {
    const st = steps[i];
    $('#calibStep').textContent = st.label;
    $('#calibNext').textContent = i + 1 < steps.length ? `次: ${steps[i + 1].label}` : '次: 終わり';
    beep(i % 2 ? 660 : 880);
    const start = Date.now();
    Sess.addEvent(session, 'calib_start', { note: st.label, epochMs: start });
    while (!calibAbort && Date.now() - start < st.sec * 1000) {
      $('#calibCount').textContent = Math.ceil(st.sec - (Date.now() - start) / 1000);
      await sleep(100);
    }
    Sess.addEvent(session, 'calib_end', { note: st.label });
  }
  Sess.addEvent(session, calibAbort ? 'calib_abort' : 'calib_done');
  if (!calibAbort) Sess.setChecklist(session, 'calibration', true);
  beep(440, 400);
  $('#calibOverlay').hidden = true;
  saveSession(); renderSession();
}));
$('#calibAbort').addEventListener('click', () => { calibAbort = true; });

// ======================================================================== 振り返りシート
const toLocalInput = (ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
function renderReflection() {
  if (!session) { $('#reflectionTable').innerHTML = '<tr><td>先に「実験」で実験を始める</td></tr>'; return; }
  const r = Sess.freeLivingRange(session);
  if (!$('#rStart').value && r.start) $('#rStart').value = toLocalInput(r.start);
  if (!$('#rEnd').value && r.end) $('#rEnd').value = toLocalInput(r.end);
  $('#reflectionTable').innerHTML = `<tr><th>時刻</th><th>終わり</th><th>内容</th><th>スコア（0〜10）</th></tr>` + session.reflection.map((x, i) =>
    `<tr><td>${esc(x.slot_start.slice(11))}</td><td>${esc(x.slot_end.slice(11))}</td><td><textarea data-i="${i}" data-k="content" rows="2">${esc(x.content)}</textarea></td>` +
    `<td><input class="score" type="number" min="0" max="10" step="1" data-i="${i}" data-k="score" value="${esc(x.score)}"></td></tr>`).join('');
}
$('#makeSlots').addEventListener('click', () => {
  if (!requireSession()) return;
  const a = new Date($('#rStart').value).getTime();
  let b = new Date($('#rEnd').value).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) { toast('開始と終了を入れる（終了は開始より後）'); return; }
  if (b === a) b = a + 60000; // 同じ分のときも 1 枠は作る
  if (session.reflection.some((x) => x.content || x.score !== '') && !confirm('入力済みの枠を作り直す？')) return;
  session.reflection = Sess.makeSlots(a, b, 30); saveSession(); renderReflection();
});
$('#reflectionTable').addEventListener('change', (ev) => {
  const i = ev.target.dataset.i, k = ev.target.dataset.k; if (i === undefined) return;
  session.reflection[Number(i)][k] = ev.target.value; saveSession();
});
$('#saveReflection').addEventListener('click', () => {
  if (!requireSession()) return;
  const issues = Sess.validateReflection(session.reflection);
  if (issues.length) { toast(issues.join(' / '), 8000); return; }
  Sess.setChecklist(session, 'reflection', true); saveSession(); toast('振り返りシートを保存した');
});

// ======================================================================== 取り込み
function renderDeviceSelects() {
  renderSettingsTargets();
  const labels = new Set([...entries.values()].map(labelOf));
  for (const d of session?.devices ?? []) labels.add(d.label);
  const il = $('#importLabel'); const v = il.value;
  il.innerHTML = [...labels].map((l) => `<option>${esc(l)}</option>`).join('') + '<option value="__other">（その他）</option>';
  if ([...il.options].some((o) => o.value === v)) il.value = v;
  const rd = $('#regDevice'); const rv = rd.value;
  rd.innerHTML = [...entries.values()].map((e) => `<option value="${esc(e.dev.id)}">${esc(labelOf(e))}</option>`).join('');
  if ([...rd.options].some((o) => o.value === rv)) rd.value = rv;
}
const drop = $('#drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); importFiles([...e.dataTransfer.files]); });
$('#importFile').addEventListener('change', (e) => importFiles([...e.target.files]));
async function importFiles(files) {
  await guard('取り込み', async () => {
    if (!files.length) return;
    let label = $('#importLabel').value;
    if (label === '__other' || !label) label = prompt('デバイスのラベル', 'P01_R') || 'unknown';
    const parts = files.filter((f) => /\.part_\d+\.bin$/i.test(f.name));
    const groups = parts.length ? [{ name: parts[0].name.replace(/\.part_\d+\.bin$/i, '.bin'), files: parts }] : [];
    for (const f of files.filter((x) => !parts.includes(x))) groups.push({ name: f.name, files: [f] });
    const out = [];
    for (const g of groups) {
      const bytes = await joinParts(g.files);
      const { csv, summary } = convertLog(bytes, { channels: Number($('#impCh').value), sampleRate: Number($('#impFs').value), accelRange: Number($('#impAcc').value) });
      const start = summary.header ? new Date(summary.header.epochMs) : new Date(g.files[0].lastModified);
      const base = `${Sess.safeName(label)}_MAXM86161_${Sess.localStamp(start)}${/\.BIN$/.test(g.name) ? '_flash' : ''}`;
      const dir = [sessionFolder(), 'devices', Sess.safeName(label)];
      await store.writeFile([...dir, `${base}.bin`], bytes);
      const p = await store.writeFile([...dir, `${base}.csv`], csv);
      await store.writeFile([...dir, `${base}_summary.json`], JSON.stringify(summary, null, 2));
      const warn = [];
      if (!summary.hasHeader) warn.push('ヘッダがない（開始時刻が分からない。チャネル数と周波数は入力の値で読んだ）');
      if (summary.samples === 0) warn.push('サンプルが 0。チャネル数などが違う可能性');
      if (summary.tagErrors > summary.samples * 0.01) warn.push('タグの誤りが多い。グループの区切りがずれている可能性');
      if (summary.rtcAnchors < 2) warn.push('RTC が読めない（時刻は公称の周波数で計算した）');
      if (summary.effectiveRateFromRtc && Math.abs(summary.effectiveRateFromRtc - summary.sampleRate) > summary.sampleRate * 0.02) warn.push(`RTC から求めた周波数が ${summary.effectiveRateFromRtc.toFixed(2)} Hz で、設定と 2% 以上違う`);
      out.push({ name: g.name, path: p, summary, warn });
      if (session) Sess.addEvent(session, 'bin_imported', { device: label, note: `${g.name} → ${base}.csv（${summary.samples} サンプル）` });
    }
    if (session) { Sess.setChecklist(session, 'bin_imported', true); saveSession(); renderSession(); }
    $('#importResult').innerHTML = out.map((o) => `<div class="panel"><b>${esc(o.name)}</b> → ${esc(o.path)}<br>` +
      `サンプル ${o.summary.samples}（${(o.summary.durationSecNominal / 3600).toFixed(2)} 時間）、チャネル ${o.summary.channels}、${o.summary.sampleRate} Hz、` +
      `抜けたフレーム ${o.summary.missedFrames}、RTC の点 ${o.summary.rtcAnchors}、電池 ${o.summary.batteryFirst ?? '-'}% → ${o.summary.batteryLast ?? '-'}%` +
      (o.warn.length ? `<div class="issue">${o.warn.map(esc).join('<br>')}</div>` : '') + '</div>').join('');
  });
}

// ======================================================================== Registers（公式ソフトのレジスタマップ）
const regEntry = () => entries.get($('#regDevice').value);
const regValues = {}; // `${target}:${addr}` → 値。System は `sys:${key}`
const hex2 = (v) => (v === undefined ? '--' : v.toString(16).padStart(2, '0').toUpperCase());
function bitRows(r, v) {
  // 1 行目: ビットの欄の名前（幅に合わせて結合）、2 行目: 各ビットの値
  const owner = new Array(8).fill(null);
  r.fields.forEach(([n, hi, lo]) => { for (let b = lo; b <= hi; b++) owner[b] = n; });
  let names = '';
  for (let b = 7; b >= 0;) {
    const n = owner[b];
    let span = 1;
    while (b - span >= 0 && owner[b - span] === n && n !== null) span++;
    names += `<td colspan="${span}" class="fname${n ? '' : ' unused'}" title="${esc(n || '未使用')}">${esc(n || '')}</td>`;
    b -= span;
  }
  let bits = '';
  for (let b = 7; b >= 0; b--) {
    const on = v !== undefined && ((v >> b) & 1) === 1;
    bits += `<td class="bit${on ? ' on' : ''}${owner[b] ? '' : ' unused'}" data-bit="${b}">${v === undefined ? '·' : on ? 1 : 0}</td>`;
  }
  return { names, bits };
}
function fieldValues(r, v) {
  if (v === undefined) return '';
  return r.fields.map(([n, hi, lo]) => `${n}=${(v >> lo) & ((1 << (hi - lo + 1)) - 1)}`).join('  ');
}
function renderRegisters() {
  const which = $('#regMap').value;
  const view = $('#regView');
  if (which === 'sys') {
    view.innerHTML = `<section class="regsec"><h3>System <span class="en">nRF / NIM</span></h3><table class="regtable">
      <tr><th>名前</th><th>項目</th><th>値（10 進）</th><th>ビット数</th><th></th></tr>${SYSTEM_ITEMS.map((it) => `
      <tr data-sys="${it.key}"><td>${it.name}</td><td>${it.field}</td><td><input class="num sysval" value="${regValues[`sys:${it.key}`] ?? ''}"></td><td>${it.bits}</td>
      <td><button data-act="sysWrite">書く</button></td></tr>`).join('')}</table>
      <p class="hint">「すべて読む」で現在の値を読む。BBstIset と BBstVset は 2 つ一緒に書く。</p></section>`;
    return;
  }
  const map = REGISTER_MAPS[Number(which)];
  view.innerHTML = map.sections.map((sec) => `<section class="regsec"><h3>${esc(sec.name)}</h3><table class="regtable">
    <tr><th>レジスタ</th><th>アドレス</th><th>値</th><th colspan="8">ビット（7 → 0）</th><th>欄の値</th><th></th></tr>
    ${sec.regs.map((r) => {
      const key = `${map.target}:${r.addr}`;
      const v = regValues[key];
      const { names, bits } = bitRows(r, v);
      return `<tr class="names${r.ro ? ' ro' : ''}"><td rowspan="2">${esc(r.name)}${r.ro ? '<br><small>読み出し専用</small>' : ''}</td><td rowspan="2">0x${hex2(r.addr)}</td>
        <td rowspan="2"><input class="num regval" data-key="${key}" value="${v === undefined ? '' : hex2(v)}" ${r.ro ? 'disabled' : ''} placeholder="--"></td>${names}
        <td rowspan="2" class="fvals">${esc(fieldValues(r, v))}</td>
        <td rowspan="2" class="acts"><button data-act="regRead" data-key="${key}">読む</button>${r.ro ? '' : `<button data-act="regWrite" data-key="${key}" class="primary">書く</button>`}</td></tr>
        <tr class="bits${r.ro ? ' ro' : ''}" data-key="${key}">${bits}</tr>`;
    }).join('')}</table></section>`).join('');
}
function regByKey(key) {
  const [t, a] = key.split(':').map(Number);
  const map = REGISTER_MAPS.find((m) => m.target === t);
  return { t, a, r: allRegisters(map).find((x) => x.addr === a) };
}
$('#regMap').addEventListener('change', renderRegisters);
$('#regView').addEventListener('click', (ev) => {
  const cell = ev.target.closest('td.bit');
  if (cell) {
    const tr = cell.closest('tr'); const key = tr.dataset.key;
    if (tr.classList.contains('ro')) return;
    regValues[key] = (regValues[key] ?? 0) ^ (1 << Number(cell.dataset.bit));
    renderRegisters(); return;
  }
  const btn = ev.target.closest('button'); if (!btn) return;
  const e = regEntry(); if (!e) { toast('対象のデバイスがない'); return; }
  if (btn.dataset.act === 'regRead') guard('読む', async () => {
    const { t, a } = regByKey(btn.dataset.key);
    regValues[btn.dataset.key] = t === P.Target.OPTICAL ? await e.dev.readOpticalReg(a) : await e.dev.readAccelReg(a);
    renderRegisters();
  });
  if (btn.dataset.act === 'regWrite') guard('書く', async () => {
    const { t, a, r } = regByKey(btn.dataset.key);
    const v = regValues[btn.dataset.key];
    if (v === undefined) { toast('値が空'); return; }
    if (t === P.Target.OPTICAL) await e.dev.writeOpticalReg(a, v); else await e.dev.writeAccelReg(a, v);
    toast(`${r.name}（0x${hex2(a)}）に 0x${hex2(v)} を書いた`);
  });
  if (btn.dataset.act === 'sysWrite') guard('書く', async () => {
    const key = btn.closest('tr').dataset.sys;
    const val = Number(btn.closest('tr').querySelector('.sysval').value);
    regValues[`sys:${key}`] = val;
    const nrf = { rtcPrescale: P.NrfCmd.RtcPrescale, vled: P.NrfCmd.ConfigVled, vdd: P.NrfCmd.ConfigVdd, vddLdo: P.NrfCmd.ConfigVddLdo, connParams: P.NrfCmd.ConnectionParameters };
    if (nrf[key] !== undefined) await e.dev.write(P.writeCmd(P.Target.NRF, nrf[key], val), key);
    else if (key === 'externalFclk') await e.dev.write(P.writeCmd(P.Target.NIM, P.NimCmd.EnableFclk, val ? 1 : 0), key);
    else await e.dev.write(P.writeCmd(P.Target.NRF, P.NrfCmd.ConfigBBst, Number(regValues['sys:bbstIset'] ?? 0), Number(regValues['sys:bbstVset'] ?? 0)), 'BBst');
    toast(`${key} = ${val} を書いた`);
  });
});
$('#regView').addEventListener('change', (ev) => {
  const inp = ev.target.closest('.regval');
  if (inp) { const v = parseInt(inp.value, 16); if (Number.isFinite(v) && v >= 0 && v <= 255) regValues[inp.dataset.key] = v; renderRegisters(); }
  const sv = ev.target.closest('.sysval');
  if (sv) regValues[`sys:${sv.closest('tr').dataset.sys}`] = Number(sv.value);
});
$('#regReadAll').addEventListener('click', () => guard('すべて読む', async () => {
  const e = regEntry(); if (!e) { toast('対象のデバイスがない'); return; }
  for (const map of REGISTER_MAPS) for (const r of allRegisters(map)) {
    regValues[`${map.target}:${r.addr}`] = map.target === P.Target.OPTICAL ? await e.dev.readOpticalReg(r.addr) : await e.dev.readAccelReg(r.addr);
  }
  const sys = await e.dev.readSystem();
  for (const it of SYSTEM_ITEMS) if (sys[it.key] !== null && sys[it.key] !== undefined) regValues[`sys:${it.key}`] = sys[it.key];
  renderRegisters(); toast('すべて読んだ');
}));
$('#regSave').addEventListener('click', () => {
  const e = regEntry();
  const out = { device: e ? labelOf(e) : '', saved_at: new Date().toISOString(), registers: {} };
  for (const map of REGISTER_MAPS) for (const r of allRegisters(map)) {
    const v = regValues[`${map.target}:${r.addr}`];
    if (v !== undefined) out.registers[`${map.chip} 0x${hex2(r.addr)} ${r.name}`] = `0x${hex2(v)}`;
  }
  for (const it of SYSTEM_ITEMS) if (regValues[`sys:${it.key}`] !== undefined) out.registers[it.name] = regValues[`sys:${it.key}`];
  download(`registers_${Sess.safeName(out.device)}_${Sess.localStamp()}.json`, JSON.stringify(out, null, 2));
});
$('#rawSend').addEventListener('click', () => guard('送る', async () => {
  const e = regEntry(); if (!e) return;
  const bytes = Uint8Array.from($('#rawCmd').value.trim().split(/[\s,]+/).map((h) => parseInt(h, 16)));
  if ($('#rawRead').checked) { const v = await e.dev.request(bytes, undefined, '手動'); toast(`応答: ${Array.from(v).map((b) => b.toString(16).padStart(2, '0')).join(' ')}`, 8000); }
  else await e.dev.write(bytes, '手動');
}));

// ======================================================================== 通信ログ
const logBuf = [];
function logLine(who, text) {
  const line = `${Sess.localIso(Date.now()).slice(11)} [${who}] ${text}`;
  logBuf.push(line);
  if (logBuf.length > 3000) logBuf.shift();
  const v = $('#logView');
  if (v.offsetParent) { v.textContent = logBuf.slice(-800).join('\n'); v.scrollTop = v.scrollHeight; }
}
$('#clearLog').addEventListener('click', () => { logBuf.length = 0; $('#logView').textContent = ''; });
$('#saveLog').addEventListener('click', () => download(`comm_log_${Sess.localStamp()}.txt`, logBuf.join('\n')));

// ======================================================================== 起動
window.addEventListener('beforeunload', (ev) => {
  if ([...entries.values()].some((e) => e.recorder?.active)) { ev.preventDefault(); ev.returnValue = ''; }
});
$('#tuneTarget').innerHTML = Object.entries(TUNE_TARGETS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
const params = new URLSearchParams(location.search);
if (params.has('mock')) {
  const m = await import('../tests/mock_device.mjs');
  m.installMockBluetooth(window);
  document.title += '（模擬デバイス）';
  $('.brand').textContent += '（模擬デバイス）';
}
renderSettingsForms();
renderRegisters();
renderSession();
renderDeviceSelects();
if (!navigator.bluetooth) toast('このブラウザでは Web Bluetooth が使えない。Chrome か Edge で開く', 10000);
if (params.get('tab')) $(`#tabs button[data-tab="${params.get('tab')}"]`)?.click();
if (params.has('selftest')) import('./selftest.js').then((m) => m.run({ entries, getSession: () => session, store }));
