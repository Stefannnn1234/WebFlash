// A simulated ESP8266/ESP32 on a Web Serial port, speaking the bootloader protocol.
// Used by test/run.py. After a reset without download mode it prints serial text.
(() => {
  const kind = window.__CHIP || 'esp32';
  const MAGIC = { esp32: 0x00f01d83, esp8266: 0xfff0c101 }[kind];
  const W0 = { esp32: 0x3ff42080, esp8266: 0x60000240 }[kind];
  const chip = window.__chip = { flash: {}, writes: [], erased: false, baud: 0, sent: '', opens: 0, stub: false };
  let ctrl, dl = false, rx = [], inPkt = false, esc = false, deflate = null, tick, dtr = false, rts = false;
  const out = (a) => { try { ctrl?.enqueue(Uint8Array.from(a)); } catch {} };
  const slip = (d) => [0xc0, ...[...d].flatMap((b) => (b === 0xc0 ? [0xdb, 0xdc] : b === 0xdb ? [0xdb, 0xdd] : [b])), 0xc0];
  const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  const reply = (op, val = 0, data = [], fail = false) => {
    const st = chip.stub || kind === 'esp8266' ? [fail ? 1 : 0, fail ? 5 : 0] : [fail ? 1 : 0, fail ? 5 : 0, 0, 0];
    const body = [...data, ...st];
    out(slip([1, op, body.length & 255, body.length >> 8, ...u32(val), ...body]));
  };
  const rd = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
  async function inflate(chunks) {
    const s = new Blob(chunks).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function packet(p) {
    if (!dl) return;
    const op = p[1], d = p.slice(8);
    if (op === 0x08) { for (let i = 0; i < 8; i++) reply(op, 0x07122012); return; }
    if (op === 0x0a) { const a = rd(d, 0); return reply(op, a === 0x40001000 ? MAGIC : a === W0 ? 0x1640ef : 0); }
    if ([0x09, 0x05, 0x07, 0x0d, 0x0b].includes(op)) return reply(op);
    if (op === 0x06) { reply(op); chip.stub = true; return out(slip([79, 72, 65, 73])); }
    if (op === 0x0f) { reply(op); chip.changed = rd(d, 0); return; }
    if (op === 0xd0) { chip.erased = true; return reply(op); }
    if (op === 0x10) { deflate = { size: rd(d, 0), addr: rd(d, 12), chunks: [] }; return reply(op); }
    if (op === 0x11) { deflate.chunks.push(p.slice(8 + 16)); return reply(op); }
    if (op === 0x13) {
      const data = await inflate(deflate.chunks);
      if (chip.writes.at(-1)?.addr !== deflate.addr) chip.writes.push({ addr: deflate.addr, data: btoa(Array.from(data, (c) => String.fromCharCode(c)).join('')), len: data.length, size: deflate.size });
      const h = await window.__md5(data);
      return reply(op, 0, h.match(/../g).map((x) => parseInt(x, 16)));
    }
    if (op === 0x12) return reply(op);
    reply(op, 0, [], true);
  }
  let queue = Promise.resolve();
  const feed = (buf) => { for (const b of buf) {
    if (b === 0xc0) { if (inPkt && rx.length) { const p = Uint8Array.from(rx); queue = queue.then(() => packet(p)); inPkt = false; } else inPkt = true; rx = []; }
    else if (inPkt) { if (esc) { rx.push(b === 0xdc ? 0xc0 : 0xdb); esc = false; } else if (b === 0xdb) esc = true; else rx.push(b); }
  } };
  const port = {
    readable: null, writable: null, getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
    async open({ baudRate }) {
      if (this.readable) throw new DOMException('already open', 'InvalidStateError');
      chip.baud = baudRate; chip.opens++;
      this.readable = new ReadableStream({ start: (c) => { ctrl = c; } });
      this.writable = new WritableStream({ write: (c) => { if (dl) feed(c); else chip.sent += new TextDecoder().decode(c); } });
      tick = setInterval(() => { if (!dl) out(new TextEncoder().encode('Hello from the browser!\r\n')); }, 100);
    },
    async close() { if (this.readable?.locked || this.writable?.locked) throw new TypeError('locked'); clearInterval(tick); ctrl = null; this.readable = this.writable = null; },
    // EN is pulled low by RTS without DTR; GPIO0 is pulled low by DTR without RTS.
    async setSignals(s) {
      const was = rts && !dtr;
      if ('dataTerminalReady' in s) dtr = s.dataTerminalReady; if ('requestToSend' in s) rts = s.requestToSend;
      if (was && !(rts && !dtr)) { dl = dtr && !rts; chip.stub = false; }
    },
    addEventListener() {},
  };
  Object.defineProperty(navigator, 'serial', { value: { granted: false, async getPorts() { return this.granted ? [port] : []; }, async requestPort() { this.granted = true; return port; }, addEventListener() {} } });
})();
