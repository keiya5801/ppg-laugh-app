// 1 台のデバイスとの BLE 通信。Web Bluetooth（Chrome / Edge）を使う。
// 公式ソフトと同じく、コマンドは設定用キャラクタリスティックに書き込み、応答は同じキャラクタリスティックを
// 読み出して受け取る。データは通知用キャラクタリスティックの通知で届く。
import * as P from './protocol.js';
import { registerWrites, ledSequenceCount, accelGainFromRange, FIELDS, FIELD_BY_KEY } from './settings.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (a) => Array.from(a).map((b) => b.toString(16).padStart(2, '0')).join(' ');

export class Device extends EventTarget {
  constructor(btDevice) {
    super();
    this.bt = btDevice;
    this.id = btDevice.id;
    this.name = btDevice.name || 'OB12SH';
    this.label = '';          // 実験での呼び名（例: P01 右耳）
    this.connected = false;
    this.streaming = false;
    this.flashLogging = false;
    this.info = {};
    this.queue = Promise.resolve();
    this.log = [];
    this.assembler = null;
    this.onFrame = null;      // (frame:Uint8Array, receivedAt:number) => void
    this.onSamples = null;    // (samples, periodic, receivedAt) => void
    this._intentional = false;
    this.reconnecting = false;
    this._notifyHandler = (e) => this._onNotify(e);
    btDevice.addEventListener('gattserverdisconnected', () => this._onDisconnected());
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  _log(dir, bytes, note = '') {
    const line = { t: Date.now(), dir, hex: bytes ? hex(bytes) : '', note };
    this.log.push(line);
    if (this.log.length > 500) this.log.shift();
    this._emit('log', line);
  }

  // 接続する。つないだら最初に、デバイスに残っている計測を止める（_settleAfterConnect）。
  // gatt.connect() は返ってこないことがあるので、timeoutMs で打ち切る。
  async connect({ timeoutMs = 15000 } = {}) {
    this._intentional = false;
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${timeoutMs / 1000} 秒でつながらない`)), timeoutMs); });
    try {
      await Promise.race([(async () => {
        const server = await this.bt.gatt.connect();
        const svc = await server.getPrimaryService(P.UUID.service);
        this.cfg = await svc.getCharacteristic(P.UUID.config);
        this.ntf = await svc.getCharacteristic(P.UUID.notify);
        this.ntf.removeEventListener('characteristicvaluechanged', this._notifyHandler);
        this.ntf.addEventListener('characteristicvaluechanged', this._notifyHandler);
        await this.ntf.startNotifications();
      })(), timeout]);
    } catch (e) {
      try { if (this.bt.gatt.connected) this.bt.gatt.disconnect(); } catch { /* 無視 */ }
      throw e;
    } finally { clearTimeout(timer); }
    this.queue = Promise.resolve();   // 切れる前の送受信の待ち行列を捨てる
    await this._settleAfterConnect();  // 終わるまでは接続済みにしない（ボタンを押せないようにする）
    if (!this.bt.gatt.connected) throw new Error('つないだ直後に切れた');
    this.connected = true;
    this._emit('state');
    return this;
  }

  // 接続が切れても、デバイスは計測を続けている。そのまま情報を読みに行くと、データが流れ続ける中で
  // 応答が取れず、つながりにくくなる。そこで、つないだら最初に計測を止める。
  // ただし、フラッシュへの記録中は止めない（止めると記録も止まる）。
  async _settleAfterConnect() {
    let logging = this.flashLogging;
    try {
      logging = (await this.request(P.readCmd(P.Target.NIM, P.NimCmd.EnableFlashLog), P.Msg.NimEnableFlashLog, 'フラッシュ記録の状態（接続の直後）'))[1] === 1;
    } catch (e) { this._log('!', null, `フラッシュ記録の状態を読めない: ${e.message}`); }
    this.flashLogging = logging;
    this.streaming = false;
    this.assembler = null;
    if (logging) { this._log('!', null, 'フラッシュへの記録中なので、計測は止めない'); return; }
    try {
      await this.write(P.enableSensors(false), '残っている計測を止める（接続の直後）');
      await sleep(300);
      // 前の計測の途中で切れたときは、公式の停止と同じく LED シーケンスと加速度のレンジを戻す
      if (this._savedSeq) for (let i = 0; i < 3; i++) await this.writeOpticalReg(0x20 + i, this._savedSeq[i]);
      if (this._savedAccelFsr !== undefined) await this.writeAccelReg(0x18, this._savedAccelFsr);
    } catch (e) { this._log('!', null, `残っている計測を止められない: ${e.message}`); }
  }

  // 意図しない切断のあと、自動でつなぎ直す。delays の間隔（ミリ秒）で試し、つながれば true。
  // 途中で「切断」や「外す」を押したとき（_intentional）はやめる。
  async reconnect({ delays = [1000, 2000, 4000, 8000, 15000], onAttempt } = {}) {
    if (this.reconnecting) return false;
    this.reconnecting = true;
    this._emit('state');
    try {
      for (let i = 0; i < delays.length; i++) {
        await sleep(delays[i]);
        if (this._intentional || this.connected) return this.connected;
        if (onAttempt) onAttempt(i + 1, delays.length);
        try { await this.connect(); return true; } catch (e) { this._log('!', null, `再接続 ${i + 1}/${delays.length} 回目: ${e.message}`); }
      }
      return false;
    } finally {
      this.reconnecting = false;
      this._emit('state');
    }
  }

  async disconnect() {
    this._intentional = true;
    try { if (this.ntf) await this.ntf.stopNotifications(); } catch { /* 切断済み */ }
    if (this.bt.gatt.connected) this.bt.gatt.disconnect();
  }

  _onDisconnected() {
    const wasStreaming = this.streaming;
    this.connected = false;
    this.streaming = false;
    this._emit('state');
    this._emit('disconnected', { intentional: this._intentional, wasStreaming });
  }

  // ------------------------------------------------------------ 送受信
  // コマンドは 1 つずつ順番に実行する（GATT の操作は同時に 1 つしかできない）
  _enqueue(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }
  write(bytes, note = '') {
    return this._enqueue(async () => {
      this._log('→', bytes, note);
      await this.cfg.writeValueWithResponse(bytes);
    });
  }
  // 書き込んでから、設定用キャラクタリスティックを読み出して応答を得る（公式の ICharacteristicStream）
  request(bytes, expectedMsg, note = '', delayMs = 20) {
    return this._enqueue(async () => {
      this._log('→', bytes, note);
      await this.cfg.writeValueWithResponse(bytes);
      for (let attempt = 0; attempt < 5; attempt++) {
        if (delayMs) await sleep(delayMs * (attempt + 1));
        const v = new Uint8Array((await this.cfg.readValue()).buffer.slice(0));
        this._log('←', v, note);
        if (expectedMsg === undefined || v[0] === expectedMsg) return v;
      }
      throw new Error(`${note || 'コマンド'}: 応答がない（期待 ${expectedMsg}）`);
    });
  }

  // ------------------------------------------------------------ 読み出し
  async readOpticalReg(reg) { return (await this.request(P.regRead(P.Target.OPTICAL, reg, 1), P.Msg.RegisterValue, `光学 0x${reg.toString(16)} 読み`))[1]; }
  async readAccelReg(reg) { return (await this.request(P.regRead(P.Target.ACCEL, reg, 1), P.Msg.RegisterValue, `加速度 0x${reg.toString(16)} 読み`))[1]; }
  writeOpticalReg(reg, value, stop = 7, start = 0) { return this.write(P.regWrite(P.Target.OPTICAL, reg, value, stop, start), `光学 0x${reg.toString(16)} ← ${value}`); }
  writeAccelReg(reg, value, stop = 7, start = 0) { return this.write(P.regWrite(P.Target.ACCEL, reg, value, stop, start), `加速度 0x${reg.toString(16)} ← ${value}`); }

  async readInfo() {
    const info = {};
    const tryGet = async (k, fn) => { try { info[k] = await fn(); } catch (e) { info[k] = `取得できない（${e.message}）`; } };
    await tryGet('nrfFirmware', async () => P.parseFirmware(await this.request(P.readCmd(P.Target.NRF, P.NrfCmd.FirmwareVersion), P.Msg.NrfFirmwareVersion, 'nRF の版')));
    await tryGet('nimFirmware', async () => P.parseFirmware(await this.request(P.plainCmd(P.Target.NIM, P.NimCmd.FirmwareVersion), P.Msg.NimFirmwareVersion, 'NIM の版')));
    await tryGet('shFirmware', async () => P.parseShFirmware(await this.request(P.readCmd(P.Target.SH, P.ShCmd.FirmwareVersion), P.Msg.SHFirmwareVersion, 'センサハブの版')));
    await tryGet('battery', async () => (await this.request(P.readCmd(P.Target.NRF, P.NrfCmd.Battery), P.Msg.NrfBattery, '電池'))[1]);
    await tryGet('partId', async () => { const v = await this.readOpticalReg(0xff); return v === 0x36 ? 'MAXM86161 (0x36)' : `0x${v.toString(16)}`; });
    await tryGet('flashLogging', async () => (await this.request(P.readCmd(P.Target.NIM, P.NimCmd.EnableFlashLog), P.Msg.NimEnableFlashLog, 'フラッシュ記録の状態'))[1] === 1);
    await tryGet('flashBusy', () => this.flashIsBusy());
    await tryGet('flashFull', () => this.flashIsFull());
    this.info = { ...this.info, ...info, readAt: new Date().toISOString() };
    this._emit('info', this.info);
    return this.info;
  }
  async battery() { const v = (await this.request(P.readCmd(P.Target.NRF, P.NrfCmd.Battery), P.Msg.NrfBattery, '電池'))[1]; this.info.battery = v; return v; }
  async flashIsBusy() { return (await this.request(P.readCmd(P.Target.NIM, P.NimCmd.IsBusy), P.Msg.NimIsBusy, 'フラッシュ準備中？'))[1] === 1; }
  async flashIsFull() { return (await this.request(P.readCmd(P.Target.NIM, P.NimCmd.IsFull), P.Msg.NimIsFull, 'フラッシュ満杯？'))[1] === 1; }

  // 全レジスタの読み出し（公式の Registers タブの Read All に当たる）
  async readAllRegisters(opticalRegs, accelRegs) {
    const out = { [P.Target.OPTICAL]: {}, [P.Target.ACCEL]: {} };
    for (const r of opticalRegs) out[P.Target.OPTICAL][r] = await this.readOpticalReg(r);
    for (const r of accelRegs) out[P.Target.ACCEL][r] = await this.readAccelReg(r);
    return out;
  }

  // ------------------------------------------------------------ 設定の書き込み
  async applySettings(s) {
    if (this.streaming) throw new Error('計測中は設定を変えられない（公式ソフトと同じ）');
    for (const w of registerWrites(s)) {
      await this.write(P.regWrite(w.target, w.reg, w.value, w.stop, w.start), `${w.key}: ${w.target === P.Target.ACCEL ? '加速度' : '光学'} 0x${w.reg.toString(16)}[${w.stop}:${w.start}] ← ${w.value}`);
    }
    // NIM の外部クロック
    await this.write(P.writeCmd(P.Target.NIM, P.NimCmd.EnableFclk, Number(s.externalFclk) ? 1 : 0), '外部クロック');
    // システム（値が入っているものだけ）
    const nrf = [['rtcPrescale', P.NrfCmd.RtcPrescale], ['vled', P.NrfCmd.ConfigVled], ['vdd', P.NrfCmd.ConfigVdd], ['vddLdo', P.NrfCmd.ConfigVddLdo], ['connParams', P.NrfCmd.ConnectionParameters]];
    for (const [k, cmd] of nrf) if (s[k] !== undefined && s[k] !== '') await this.write(P.writeCmd(P.Target.NRF, cmd, Number(s[k])), k);
    if ((s.bbstIset ?? '') !== '' && (s.bbstVset ?? '') !== '') await this.write(P.writeCmd(P.Target.NRF, P.NrfCmd.ConfigBBst, Number(s.bbstIset), Number(s.bbstVset)), 'BBst');
    // センサハブのアルゴリズムの設定（値が入っているものだけ）
    for (const f of FIELDS.filter((x) => x.kind === 'algo')) {
      if (s[f.key] === undefined || s[f.key] === '') continue;
      const item = f.algo === 'whrm' ? P.WhrmItem[f.item] : P.SpO2Item[f.item];
      const n = f.algo === 'whrm' ? P.WhrmItemBytes[f.item] : P.SpO2ItemBytes[f.item];
      await this.write(P.shAlgoWrite(f.algo, item, Number(s[f.key]), n), f.label);
    }
    this.settings = { ...s };
    this._emit('settings', this.settings);
  }

  // システムの値の読み出し（公式の Registers タブの System）
  async readSystem() {
    const r = async (cmd, msg) => (await this.request(P.readCmd(P.Target.NRF, cmd), msg, 'nRF'));
    const out = {};
    const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = null; } };
    await safe('rtcPrescale', async () => (await r(P.NrfCmd.RtcPrescale, P.Msg.NrfRtcPrescale))[1]);
    await safe('vled', async () => (await r(P.NrfCmd.ConfigVled, P.Msg.NrfConfigVLed))[1]);
    await safe('vdd', async () => (await r(P.NrfCmd.ConfigVdd, P.Msg.NrfConfigVdd))[1]);
    await safe('vddLdo', async () => (await r(P.NrfCmd.ConfigVddLdo, P.Msg.NrfConfigVddLdo))[1]);
    await safe('bbst', async () => Array.from((await r(P.NrfCmd.ConfigBBst, P.Msg.NrfConfigBbst)).slice(1, 3)));
    await safe('connParams', async () => (await r(P.NrfCmd.ConnectionParameters, P.Msg.NrfConnectionParameters))[1]);
    await safe('externalFclk', async () => (await this.request(P.readCmd(P.Target.NIM, P.NimCmd.EnableFclk), P.Msg.NimEnableFclk, 'FCLK'))[1]);
    if (out.bbst) { out.bbstIset = out.bbst[0]; out.bbstVset = out.bbst[1]; }
    return out;
  }

  // ------------------------------------------------------------ 計測の開始と停止
  // StreamPresenter.StartStreaming と同じ手順（センサハブの版が 30.2.2 以外のとき）
  async startStreaming(s, { header = null } = {}) {
    const slots = ledSequenceCount(s);
    const regs = [0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x29, 0x2a];
    const saved = [];
    for (const r of regs) saved.push(await this.readOpticalReg(r));
    this._savedSeq = saved.slice(7, 10);
    this._savedAccelFsr = await this.readAccelReg(0x18);
    const raw = Number(s.algoMode ?? 0) === 0;
    const fwDefault = raw ? false : (Number(s.algoMode) === 1 ? Number(s.aecEnable) === 1 : Number(s.agcEnable) === 1);
    await this.write(P.shMax8614xOpCfg({ dacCal: true, firmwareDefault: fwDefault, ppgCfg1: saved[1] }), 'センサハブ: MAX8614x の動作設定');
    await sleep(260);
    if (raw) {
      await this.write(P.shAlgoWrite('whrm', P.WhrmItem.AecEnable, 0), 'AEC 無効');
      await this.write(P.shAlgoWrite('wspo2', P.SpO2Item.AgcEnable, 0), 'AGC 無効');
    }
    await this.writeOpticalReg(0x0d, 2, 7, 0);   // シャットダウン
    await this.writeOpticalReg(0x09, 125, 7, 0); // FIFO の設定
    for (let i = 0; i < regs.length; i++) await this.writeOpticalReg(regs[i], saved[i], 7, 0);
    await this.writeOpticalReg(0x02, 128, 7, 0); // A_FULL_EN
    if (header) await header();                 // ログのヘッダ（ファイルやフラッシュへ）
    this.assembler = new P.FrameAssembler({ channels: slots, useAccel: true, accelGain: accelGainFromRange(Number(s.accelRange)) });
    await this.write(P.enableSensors(true, { dacCal: true, raw, slots, pdCount: 1 }), '計測の開始');
    this.streaming = true;
    this._emit('state');
  }

  async stopStreaming() {
    await this.write(P.enableSensors(false), '計測の停止');
    this.streaming = false;
    await this._waitPeriodic(2500);
    // 公式と同じく LED シーケンスと加速度のレンジを戻す
    if (this._savedSeq) for (let i = 0; i < 3; i++) await this.writeOpticalReg(0x20 + i, this._savedSeq[i]);
    if (this._savedAccelFsr !== undefined) await this.writeAccelReg(0x18, this._savedAccelFsr);
    this._emit('state');
  }

  _waitPeriodic(timeoutMs) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.removeEventListener('periodic', h); resolve(false); }, timeoutMs);
      const h = () => { clearTimeout(t); this.removeEventListener('periodic', h); resolve(true); };
      this.addEventListener('periodic', h);
    });
  }

  // ------------------------------------------------------------ フラッシュへの記録
  // OnFlashLogClicked → StartStreaming（ヘッダを 18 バイトずつ書く）と同じ手順
  async startFlashLog(s, headerBytes, { name = 'MAXM8616', onProgress } = {}) {
    await this.write(P.enableFlashLog(true, new Date(), { name }), 'フラッシュ記録を有効にする');
    const t0 = Date.now();
    while (await this.flashIsBusy()) {
      if (onProgress) onProgress(`フラッシュを準備中…（${((Date.now() - t0) / 1000).toFixed(0)} 秒。最大 30 秒ほど）`);
      if (Date.now() - t0 > 60000) throw new Error('フラッシュの準備が 60 秒で終わらない');
      await sleep(500);
    }
    if (await this.flashIsFull()) throw new Error('フラッシュが満杯');
    await this.startStreaming(s, {
      header: async () => {
        const h = await headerBytes();
        await this.write(P.flashLogWrite(h.slice(0, 18)), 'ヘッダ 1/2');
        await this.write(P.flashLogWrite(h.slice(18, 36)), 'ヘッダ 2/2');
      },
    });
    this.flashLogging = true;
    this._emit('state');
  }

  async stopFlashLog() {
    await this.write(P.enableSensors(false), '計測の停止');
    this.streaming = false;
    await this._waitPeriodic(2500);
    let full = false;
    try { full = await this.flashIsFull(); } catch { /* 無視 */ }
    if (!full) await this.write(P.flashLogWrite(P.buildLogFooter(Date.now())), 'フッタ');
    await this.write(P.enableFlashLog(false, new Date()), 'フラッシュ記録を終える');
    this.flashLogging = false;
    this._emit('state');
  }

  // ログのヘッダ（36 バイト）をデバイスのレジスタから作る（SettingModel.LogHeaderData）
  async buildHeader() {
    const opt = [];
    for (const r of P.HEADER_OPTICAL_REGS) opt.push(await this.readOpticalReg(r));
    const acc = [];
    for (const r of P.HEADER_ACCEL_REGS) acc.push(await this.readAccelReg(r));
    return P.buildLogHeader(opt, acc, Date.now(), true);
  }

  // ------------------------------------------------------------ 通知
  _onNotify(e) {
    const v = new Uint8Array(e.target.value.buffer.slice(0));
    const at = Date.now();
    if (this.onFrame) this.onFrame(v, at);
    if (!this.assembler) return;
    const r = this.assembler.push(v);
    if (r.periodic) { this.info.battery = r.periodic.battery; this._emit('periodic', r.periodic); }
    if (this.onSamples && (r.samples.length || r.periodic)) this.onSamples(r.samples, r.periodic, at);
  }
}

export async function requestDevice() {
  if (!navigator.bluetooth) throw new Error('この環境では Web Bluetooth が使えない。Chrome か Edge で http://localhost から開くこと');
  const bt = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: P.NAME_PREFIX }], optionalServices: [P.UUID.service, 'device_information'] });
  return new Device(bt);
}

export { FIELD_BY_KEY };
