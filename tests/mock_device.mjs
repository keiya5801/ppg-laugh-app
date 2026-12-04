// 公式ソフトから読み取ったプロトコルどおりに応答する模擬デバイス（Web Bluetooth の BluetoothDevice の代わり）。
// 実機がなくても device.js の手順（接続、設定、計測、フラッシュ記録）を確かめられる。
// ブラウザでは ?mock=1 を付けて開くと、この模擬デバイスを接続できる。
import * as P from '../js/protocol.js';
import { encodeGroup } from './fixtures.mjs';

class FakeChar extends EventTarget {
  constructor(uuid, dev) { super(); this.uuid = uuid; this.dev = dev; this.value = null; this.properties = { write: true, read: true, notify: true }; }
  async writeValueWithResponse(bytes) { this.dev._onWrite(Uint8Array.from(bytes)); }
  async writeValueWithoutResponse(bytes) { this.dev._onWrite(Uint8Array.from(bytes)); }
  async readValue() { const r = this.dev.response ?? new Uint8Array([0x80]); return new DataView(r.buffer.slice(0)); }
  async startNotifications() { this.dev.notifying = true; return this; }
  async stopNotifications() { this.dev.notifying = false; return this; }
  _notify(frame) {
    this.value = new DataView(frame.buffer.slice(0));
    const ev = new Event('characteristicvaluechanged');
    Object.defineProperty(ev, 'target', { value: this });
    this.dispatchEvent(ev);
  }
}

export class MockDevice extends EventTarget {
  constructor({ name = 'OB12SH Mock', fs = 128, speed = 20, battery = 81 } = {}) {
    super();
    this.id = `mock-${Math.random().toString(36).slice(2, 8)}`;
    this.name = name; this.fs = fs; this.speed = speed; this.batteryPct = battery;
    this.optical = { 0x0d: 0x0a, 0x10: 0, 0x11: 0x28, 0x12: 0x70, 0x13: 0xc0, 0x14: 0, 0x15: 0x11, 0x16: 0x42, 0x20: 0x21, 0x21: 0x03, 0x22: 0, 0x23: 10, 0x24: 10, 0x25: 10, 0x29: 0, 0x2a: 0x3f, 0x2b: 0, 0xfe: 0x0a, 0xff: 0x36, 0x02: 0, 0x09: 0 };
    this.accel = { 0x18: 0x10, 0x1b: 0x04 };
    this.nrf = { rtcPrescale: 31, vled: 1, vdd: 1, vddLdo: 10, bbst: [3, 12], conn: 0, fclk: 0 };
    this.writes = [];
    this.failConnects = 0;
    this.response = null;
    this.notifying = false;
    this.flash = { enabled: false, busyPolls: 0, bytes: [], full: false };
    this.timer = null;
    this.count = 0; this.sampleNum = 0; this.rtc = 0;
    this.cfg = new FakeChar(P.UUID.config, this);
    this.ntf = new FakeChar(P.UUID.notify, this);
    const self = this;
    this.gatt = {
      connected: false,
      async connect() { if (self.failConnects > 0) { self.failConnects--; throw new Error('つながらない（模擬）'); } self.gatt.connected = true; return { async getPrimaryService() { return { async getCharacteristic(u) { return u === P.UUID.config ? self.cfg : self.ntf; } }; } }; },
      disconnect() { self.gatt.connected = false; self._stop(false); self.dispatchEvent(new Event('gattserverdisconnected')); },
    };
  }

  // 電波が途切れたときのまね。デバイスは計測を続けたまま、接続だけが切れる
  dropLink() { this.gatt.connected = false; this.notifying = false; this.dispatchEvent(new Event('gattserverdisconnected')); }
  get isStreaming() { return this.timer !== null; }

  _onWrite(b) {
    this.writes.push(Array.from(b));
    const [t, cmd, rw] = b;
    const resp = (...v) => { this.response = Uint8Array.from(v); };
    if (t === P.Target.OPTICAL || t === P.Target.ACCEL) {
      const m = t === P.Target.OPTICAL ? this.optical : this.accel;
      if (cmd === 0) { resp(P.Msg.RegisterValue, m[b[2]] ?? 0, 0, 0, 0); return; }
      if (cmd === 1) { const [reg, stop, start, val] = [b[2], b[3], b[4], b[5]]; const mask = ((1 << (stop - start + 1)) - 1) << start; m[reg] = ((m[reg] ?? 0) & ~mask) | ((val << start) & mask); return; }
    }
    if (t === P.Target.NRF) {
      if (cmd === P.NrfCmd.FirmwareVersion) { resp(P.Msg.NrfFirmwareVersion, 1, 2, 3); return; }
      if (cmd === P.NrfCmd.Battery && rw === 1) { resp(P.Msg.NrfBattery, this.batteryPct); return; }
      const map = { [P.NrfCmd.RtcPrescale]: ['rtcPrescale', P.Msg.NrfRtcPrescale], [P.NrfCmd.ConfigVled]: ['vled', P.Msg.NrfConfigVLed], [P.NrfCmd.ConfigVdd]: ['vdd', P.Msg.NrfConfigVdd], [P.NrfCmd.ConfigVddLdo]: ['vddLdo', P.Msg.NrfConfigVddLdo], [P.NrfCmd.ConnectionParameters]: ['conn', P.Msg.NrfConnectionParameters] };
      if (map[cmd]) { const [k, msg] = map[cmd]; if (rw === 1) resp(msg, this.nrf[k]); else this.nrf[k] = b[3]; return; }
      if (cmd === P.NrfCmd.ConfigBBst) { if (rw === 1) resp(P.Msg.NrfConfigBbst, ...this.nrf.bbst); else this.nrf.bbst = [b[3], b[4]]; return; }
    }
    if (t === P.Target.NIM) {
      if (cmd === P.NimCmd.FirmwareVersion && b.length === 2) { resp(P.Msg.NimFirmwareVersion, 4, 5, 6); return; }
      if (cmd === P.NimCmd.EnableFlashLog) {
        if (rw === 1) { resp(P.Msg.NimEnableFlashLog, this.flash.enabled ? 1 : 0); return; }
        const en = b[3] === 1;
        if (en) { this.flash = { enabled: true, busyPolls: 3, bytes: [], full: false, name: String.fromCharCode(...b.slice(12)) }; }
        else { this.flash.enabled = false; this.flashFile = Uint8Array.from(this.flash.bytes); }
        return;
      }
      if (cmd === P.NimCmd.FlashLogWrite) { if (this.flash.enabled) this.flash.bytes.push(...b.slice(2)); return; }
      if (cmd === P.NimCmd.IsBusy) { resp(P.Msg.NimIsBusy, this.flash.busyPolls-- > 0 ? 1 : 0); return; }
      if (cmd === P.NimCmd.IsFull) { resp(P.Msg.NimIsFull, this.flash.full ? 1 : 0); return; }
      if (cmd === P.NimCmd.EnableFclk) { if (rw === 1) resp(P.Msg.NimEnableFclk, this.nrf.fclk); else this.nrf.fclk = b[3]; return; }
    }
    if (t === P.Target.SH) {
      if (cmd === P.ShCmd.FirmwareVersion) { resp(P.Msg.SHFirmwareVersion, 30, 3, 0, 1, 2, 3, 4, 5, 6); return; }
      if (cmd === P.ShCmd.EnableSensors && rw === 0) {
        if (b[3] === 1) this._start(b[6]); else this._stop(true);
        return;
      }
      if (cmd === P.ShCmd.DirectCommand) { if (rw === 1) resp(P.Msg.SHDirectCommand, 0, 0, 0); return; }
    }
  }

  _start(slots) {
    this.slots = slots;
    this.count = 0; this.sampleNum = 0; this.rtc = 300;
    const { samples: S, frames } = P.groupLayout(slots, true);
    const gain = [1, 2, 4, 8][(this.accel[0x18] >> 3) & 3];
    const led = [this.optical[0x23], this.optical[0x24], this.optical[0x25]];
    const groupMs = (S / this.fs) * 1000 / this.speed;
    this.timer = setInterval(() => {
      const grp = [];
      for (let k = 0; k < S; k++) {
        const t = this.sampleNum / this.fs;
        // 受光量は LED の電流に比例する（電流の自動調整のテスト用）
        grp.push({ tags: Array.from({ length: slots }, (_, c) => c + 1),
          ppg: Array.from({ length: slots }, (_, c) => Math.min(524287, Math.round(led[c % 3] * (900 + 300 * c) * (1 + 0.01 * Math.sin(2 * Math.PI * 1.2 * t))))),
          acc: [-552, -108, -824].map((v) => Math.round(v / gain) * gain) });
        this.sampleNum++;
      }
      const bytes = encodeGroup(grp, slots, gain);
      for (let k = 0; k < frames; k++) this._emitFrame(k === 0 ? 0 : k, bytes.slice(k * 18, k * 18 + 18));
      if (this.sampleNum % 128 < S) this._periodic();
    }, groupMs);
  }
  _periodic() {
    const p = new Uint8Array(18);
    p[0] = this.batteryPct; p[2] = (this.rtc >>> 24) & 0xff; p[3] = (this.rtc >> 16) & 0xff; p[4] = (this.rtc >> 8) & 0xff; p[5] = this.rtc & 0xff;
    this.rtc += 1024;
    this._emitFrame(3, p);
  }
  _stop(sendPeriodic) {
    if (this.timer) { clearInterval(this.timer); this.timer = null; if (sendPeriodic) setTimeout(() => this._periodic(), 5); }
  }
  _emitFrame(type, payload) {
    const f = new Uint8Array(20);
    f[0] = this.count++ & 0xff; f[1] = type; f.set(payload, 2);
    // フラッシュには、BLE の通知と同じ 20 バイトのフレームで書く（続きのフレームの種類は 0）
    if (this.flash.enabled && this.flash.busyPolls <= 0) { const g = Uint8Array.from(f); if (g[1] <= 2) g[1] = 0; this.flash.bytes.push(...g); }
    if (this.notifying && this.gatt.connected) this.ntf._notify(f);
  }
}

// ブラウザの navigator.bluetooth の代わり
export function installMockBluetooth(win = globalThis) {
  const nav = win.navigator;
  const bt = { async requestDevice() { const d = new MockDevice(); win.__mockDevices = [...(win.__mockDevices || []), d]; return d; } };
  try { Object.defineProperty(nav, 'bluetooth', { value: bt, configurable: true }); } catch { nav.bluetooth = bt; }
  return bt;
}
