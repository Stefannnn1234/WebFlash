// Serial ports over WebUSB, for Android phones and for computers without a driver.
// Each class looks like a Web Serial port, so the rest of the app does not care which one it gets.
import { WebUSBSerialPort } from '/vendor/esptool.js';

const FTDI = 0x0403, CP210X = 0x10c4, WCH = 0x1a86, ESPRESSIF = 0x303a;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class UsbPort {
  constructor(device) { this.device = device; this.readable = this.writable = null; this.dtr = this.rts = false; this.claimed = []; this.queue = Promise.resolve(); }
  getInfo() { return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId }; }
  // The bulk endpoints of the data interface (class 10 for CDC, 255 for vendor chips).
  findData(cls) {
    for (const i of this.device.configuration.interfaces) for (const a of i.alternates) {
      const ep = (d) => a.endpoints.find((e) => e.type === 'bulk' && e.direction === d);
      if (a.interfaceClass === cls && ep('in') && ep('out')) return { num: i.interfaceNumber, in: ep('in'), out: ep('out') };
    }
    throw new Error('This USB device is not a serial port WebFlash knows.');
  }
  async claim(n) { await this.device.claimInterface(n); this.claimed.push(n); }
  control(setup, data) {
    const run = this.queue.then(async () => {
      const r = await this.device.controlTransferOut(setup, data);
      if (r.status !== 'ok') throw new Error('The USB chip refused a command: ' + r.status);
    });
    this.queue = run.catch(() => {});
    return run;
  }
  async open({ baudRate = 115200 } = {}) {
    if (this.readable) throw new Error('The port is already open');
    try {
      await this.device.open();
      if (this.device.configuration?.configurationValue !== 1) await this.device.selectConfiguration(1);
      this.data = this.findData(this.dataClass);
      await this.claim(this.data.num);
      await this.start();
      await this.setBaudRate(baudRate);
      await this.setSignals({ dataTerminalReady: false, requestToSend: false });
    } catch (e) { await this.release(); throw e; }
    this.running = true;
    const { device, data } = this, size = data.in.packetSize * 16;
    this.readable = new ReadableStream({
      pull: async (c) => {
        while (this.running) {
          let r;
          try { r = await device.transferIn(data.in.endpointNumber, size); }
          catch (e) { if (!this.running) return; throw e; }
          if (r.status === 'stall') { await device.clearHalt('in', data.in.endpointNumber); continue; }
          const bytes = r.data ? this.unpack(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength)) : new Uint8Array();
          if (bytes.length) return c.enqueue(bytes);
        }
      },
      cancel: () => { this.running = false; },
    });
    this.writable = new WritableStream({ write: async (chunk) => {
      const r = await device.transferOut(data.out.endpointNumber, chunk);
      if (r.status !== 'ok') throw new Error('Writing to USB failed: ' + r.status);
    } });
  }
  unpack(b) { return b; }
  async setSignals({ dataTerminalReady, requestToSend }) {
    if (dataTerminalReady !== undefined) this.dtr = dataTerminalReady;
    if (requestToSend !== undefined) this.rts = requestToSend;
    await this.sendSignals();
  }
  async stop() {}
  async release() {
    for (const n of this.claimed.splice(0)) await this.device.releaseInterface(n).catch(() => {});
    if (this.device.opened) await this.device.close().catch(() => {});
  }
  async close() {
    this.running = false; this.readable = this.writable = null;
    if (this.device.opened) await this.stop().catch(() => {});
    await this.release();
  }
}

// Silicon Labs CP2102, CP2104 and similar
class Cp210x extends UsbPort {
  dataClass = 0xff;
  cmd(request, value, data) { return this.control({ requestType: 'vendor', recipient: 'interface', request, value, index: this.data.num }, data); }
  async start() { await this.cmd(0x00, 1); await this.cmd(0x03, 0x0800); } // enable, 8N1
  async setBaudRate(b) { await this.cmd(0x1e, 0, new Uint32Array([b])); await sleep(20); }
  sendSignals() { return this.cmd(0x07, 0x0300 | (this.dtr ? 1 : 0) | (this.rts ? 2 : 0)); }
  stop() { return this.cmd(0x00, 0); }
}

// FTDI FT232R, FT231X and similar
class Ftdi extends UsbPort {
  dataClass = 0xff;
  cmd(request, value, high = 0) { return this.control({ requestType: 'vendor', recipient: 'device', request, value, index: (high << 8) | (this.data.num + 1) }); }
  async start() { await this.cmd(0, 0); await this.cmd(4, 8); await this.cmd(9, 2); } // reset, 8N1, 2 ms latency
  async setBaudRate(b) {
    const eighths = Math.round(24e6 / b);
    let d = (eighths >> 3) | ([0, 3, 2, 4, 1, 5, 6, 7][eighths & 7] << 14);
    if (d === 1) d = 0; else if (d === 0x4001) d = 1;
    // Chips with one port take the 17th divisor bit in the low byte of index; chips with several take it in the high byte.
    const many = this.device.configuration.interfaces.length > 1;
    await this.control({ requestType: 'vendor', recipient: 'device', request: 3, value: d & 0xffff, index: many ? ((d >> 16) << 8) | (this.data.num + 1) : d >> 16 });
    await sleep(20);
  }
  sendSignals() { return this.cmd(1, 0x0300 | (this.dtr ? 1 : 0) | (this.rts ? 2 : 0)); }
  unpack(b) { // every packet starts with two status bytes
    const n = this.data.in.packetSize, out = [];
    for (let i = 0; i < b.length; i += n) out.push(...b.subarray(i + 2, i + n));
    return Uint8Array.from(out);
  }
}

// Standard USB serial: native USB on ESP32-S2, S3 and C3, and the CH343 and CH9102 chips
class Cdc extends UsbPort {
  dataClass = 0x0a;
  cmd(request, value, data) { return this.control({ requestType: 'class', recipient: 'interface', request, value, index: this.ctl }, data); }
  async start() {
    this.ctl = this.device.configuration.interfaces.find((i) => i.alternates.some((a) => a.interfaceClass === 2))?.interfaceNumber ?? this.data.num;
    if (this.ctl !== this.data.num) await this.claim(this.ctl);
  }
  async setBaudRate(b) { await this.cmd(0x20, 0, Uint8Array.of(b & 255, (b >> 8) & 255, (b >> 16) & 255, b >>> 24, 0, 0, 8)); await sleep(20); }
  sendSignals() { return this.cmd(0x22, (this.dtr ? 1 : 0) | (this.rts ? 2 : 0)); }
}

function wrap(device) {
  const cdc = device.configurations.some((c) => c.interfaces.some((i) => i.alternates.some((a) => a.interfaceClass === 0x0a)));
  if (cdc) return new Cdc(device);
  if (device.vendorId === CP210X) return new Cp210x(device);
  if (device.vendorId === FTDI) return new Ftdi(device);
  if (device.vendorId === WCH) return new WebUSBSerialPort(device);
  throw new Error('This USB device is not a serial port WebFlash knows.');
}
const known = (d) => [WCH, CP210X, FTDI, ESPRESSIF].includes(d.vendorId);
export async function requestUsb() {
  return wrap(await navigator.usb.requestDevice({ filters: [WCH, CP210X, FTDI, ESPRESSIF].map((vendorId) => ({ vendorId })) }));
}
export async function knownUsb() { return (await navigator.usb.getDevices()).filter(known).map(wrap); }
