// WebFlash page: editor, compile requests, USB flashing and the serial monitor.
import { ESPLoader, Transport } from '/vendor/esptool.js';
import { requestUsb, knownUsb } from '/usb.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prefs = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('wf.' + k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('wf.' + k, JSON.stringify(v)); } catch {} } };
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

// ---------- server ----------
let codespace = '';
async function api(path, body) {
  let r;
  try {
    r = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  } catch { throw asleep(); }
  if (!(r.headers.get('content-type') || '').includes('json')) throw asleep();
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}
function asleep() {
  const e = new Error('The online machine is asleep. Open it again, wait for WebFlash to appear, then continue there.');
  e.link = codespace ? `https://${codespace}.github.dev` : 'https://github.com/codespaces';
  return e;
}
function notice(text, kind = '', action) {
  const n = $('notice');
  n.hidden = !text; n.className = kind; n.textContent = text || '';
  if (action?.href) n.append(el('a', { href: action.href, target: '_blank', rel: 'noopener', textContent: action.label }));
  else if (action) n.append(el('button', { textContent: action.label, onclick: action.run }));
}
const fail = (e) => notice(e.message || String(e), 'bad', e.link && { href: e.link, label: 'Open the online machine' });
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { console.error(e); fail(e); } };

function ask({ title, text = '', input, yes = 'OK' }) {
  return new Promise((done) => {
    const d = $('ask');
    $('askTitle').textContent = title; $('askText').textContent = text; $('askYes').textContent = yes;
    $('askInput').hidden = input === undefined; $('askInput').value = input ?? '';
    d.returnValue = 'no';
    $('askNo').onclick = () => d.close('no');
    d.onclose = () => done(d.returnValue === 'yes' ? (input === undefined ? true : $('askInput').value.trim()) : null);
    d.showModal();
    if (input !== undefined) $('askInput').select();
  });
}

// ---------- editor and sketches ----------
const cm = CodeMirror($('editor'), {
  mode: 'text/x-c++src', lineNumbers: true, indentUnit: 2, tabSize: 2, matchBrackets: true, autoCloseBrackets: true,
  extraKeys: { 'Ctrl-/': 'toggleComment', 'Cmd-/': 'toggleComment', 'Ctrl-S': () => save(), 'Cmd-S': () => save(), 'Ctrl-U': () => $('upload').click(), 'Ctrl-R': () => $('verify').click(), Tab: (c) => (c.somethingSelected() ? c.indentSelection('add') : c.replaceSelection('  ')) },
});
let sketch = null; // {name, files:[{name, doc}]}
let current = 0, dirty = false, saveTimer, savingNow = Promise.resolve();

const payload = () => ({ name: sketch.name, files: sketch.files.map((f) => ({ name: f.name, text: f.doc.getValue() })) });
function save() {
  clearTimeout(saveTimer);
  savingNow = savingNow.catch(() => {}).then(async () => {
    if (!dirty || !sketch) return;
    dirty = false;
    try { await api('sketch', payload()); $('saved').textContent = 'Saved'; }
    catch (e) { dirty = true; $('saved').textContent = 'Not saved'; throw e; }
  });
  savingNow.catch(fail);
  return savingNow;
}
function touched() { dirty = true; $('saved').textContent = 'Saving'; clearTimeout(saveTimer); saveTimer = setTimeout(save, 800); }
cm.on('change', (c, ch) => { if (ch.origin !== 'setValue') { clearMarks(); touched(); } });
addEventListener('beforeunload', (e) => { if (dirty || flashing) e.preventDefault(); });

function show(i) {
  current = i;
  cm.swapDoc(sketch.files[i].doc);
  $('tabs').replaceChildren(...sketch.files.map((f, n) => {
    const b = el('button', { textContent: f.name, onclick: () => show(n) });
    b.setAttribute('aria-pressed', n === i);
    return b;
  }));
  if (i > 0) $('tabs').append(el('button', { textContent: 'Remove ' + sketch.files[i].name, onclick: guard(async () => {
    if (!await ask({ title: `Remove ${sketch.files[i].name}?`, text: 'The file is deleted from this sketch.', yes: 'Remove' })) return;
    sketch.files.splice(i, 1); touched(); show(0);
  }) }));
}
const makeDoc = (t) => new CodeMirror.Doc(t, 'text/x-c++src');
async function loadList(select) {
  const names = await api('sketches');
  $('sketch').replaceChildren(...names.map((n) => el('option', { textContent: n })));
  const n = names.includes(select) ? select : names[0];
  if (!n) return create('Untitled', STARTER);
  await openSketch(n);
}
async function openSketch(name) {
  await save();
  const s = await api('sketch?name=' + encodeURIComponent(name));
  sketch = { name: s.name, files: s.files.map((f) => ({ name: f.name, doc: makeDoc(f.text) })) };
  $('sketch').value = name; prefs.set('sketch', name); $('saved').textContent = '';
  show(0);
}
const STARTER = 'void setup() {\n  Serial.begin(115200);\n}\n\nvoid loop() {\n}\n';
const clean = (s) => s.trim().replace(/\.ino$/i, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[_-]+/, '').slice(0, 60) || 'Untitled';
async function freeName(base) {
  const names = await api('sketches'); let n = base, i = 2;
  while (names.includes(n)) n = `${base.slice(0, 55)}_${i++}`;
  return n;
}
async function create(base, text) {
  await save();
  const name = await freeName(clean(base));
  await api('sketch', { name, files: [{ name: name + '.ino', text }] });
  await loadList(name);
}
$('sketch').onchange = guard(() => openSketch($('sketch').value));

const menu = (open) => { $('menu').hidden = !open; $('menuBtn').setAttribute('aria-expanded', open); if (open) $('menu').style.left = $('menuBtn').offsetLeft + 'px'; };
$('menuBtn').onclick = (e) => { e.stopPropagation(); menu($('menu').hidden); };
document.addEventListener('click', () => menu(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu(false); });
const saveAs = (name, data) => { const a = el('a', { download: name, href: URL.createObjectURL(new Blob([data])) }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
let lastBuild = null;
const actions = {
  async new() { const n = await ask({ title: 'New sketch', input: 'MySketch', yes: 'Create' }); if (n) await create(n, STARTER); },
  open() { $('file').click(); },
  async addfile() {
    const n = await ask({ title: 'Add a file', text: 'Name ending in .h or .cpp', input: 'config.h', yes: 'Add' });
    if (!n) return;
    if (!/^[A-Za-z0-9_][\w-]*\.(h|hpp|c|cpp|ino|S)$/.test(n)) throw new Error('Use a name such as config.h');
    if (sketch.files.some((f) => f.name === n)) throw new Error('That file already exists');
    sketch.files.push({ name: n, doc: makeDoc(n.endsWith('.h') ? '#pragma once\n' : '') });
    touched(); show(sketch.files.length - 1);
  },
  async rename() {
    const n = await ask({ title: 'Rename sketch', input: sketch.name, yes: 'Rename' });
    if (!n || clean(n) === sketch.name) return;
    const old = sketch.name, name = clean(n);
    if ((await api('sketches')).includes(name)) throw new Error('A sketch with that name already exists');
    await save();
    const p = payload(); p.name = name; p.files.find((f) => f.name === old + '.ino').name = name + '.ino';
    await api('sketch', p); await api('sketch/delete', { name: old }); await loadList(name);
  },
  download() { const f = sketch.files[current]; saveAs(f.name, f.doc.getValue()); },
  bin() { if (!lastBuild) throw new Error('Nothing has been built yet. Press Check code first.'); const p = lastBuild.parts.at(-1); saveAs(p.name.replace('.ino', ''), p.data); },
  async zip() { await save(); const r = await fetch('/api/sketches.zip'); if (!r.ok || r.headers.get('content-type') !== 'application/zip') throw asleep(); saveAs('webflash-sketches.zip', await r.blob()); },
  async backup() { await save(); notice('Backing up…'); await api('backup', {}); notice('Your sketches are saved in the GitHub repository.', 'good'); },
  async delete() {
    if (!await ask({ title: `Delete ${sketch.name}?`, text: 'This removes the sketch from the online machine.', yes: 'Delete' })) return;
    await save(); await api('sketch/delete', { name: sketch.name }); sketch = null; dirty = false; await loadList();
  },
};
$('menu').onclick = (e) => { const a = e.target.dataset.do; if (a) guard(actions[a])(); };
$('file').onchange = guard(async () => {
  const files = [...$('file').files]; $('file').value = '';
  const main = files.find((f) => /\.ino$/i.test(f.name));
  if (main) await create(main.name, await main.text());
  for (const f of files.filter((x) => x !== main)) {
    const text = await f.text(), old = sketch.files.find((x) => x.name === f.name);
    if (old) old.doc.setValue(text); else sketch.files.push({ name: f.name, doc: makeDoc(text) });
    touched();
  }
  show(0);
});

// ---------- board ----------
let boards = [], info = null, chosen = prefs.get('opts', {});
const COMMON = ['esp8266:esp8266:nodemcuv2', 'esp8266:esp8266:d1_mini', 'esp8266:esp8266:generic', 'esp32:esp32:esp32', 'esp32:esp32:esp32s3', 'esp32:esp32:esp32c3', 'esp32:esp32:esp32s2', 'esp32:esp32:esp32c6', 'esp32:esp32:esp32cam'];
const label = (b) => `${b.name} (${b.fqbn.split(':').pop()})`;
const board = () => boards.find((b) => label(b) === $('board').value);
async function loadBoards() {
  const list = await api('boards');
  const top = COMMON.map((f) => list.find((b) => b.fqbn === f)).filter(Boolean);
  boards = [...top, ...list.filter((b) => !top.includes(b))];
  $('board').placeholder = `Search ${boards.length} boards`;
  $('boardlist').replaceChildren(...boards.map((b) => el('option', { value: label(b) })));
  const want = prefs.get('board', COMMON[0]);
  if (!board()) { const b = boards.find((x) => x.fqbn === want); if (b) { $('board').value = label(b); await loadOptions(); } }
}
async function setBoard(fqbn) { const b = boards.find((x) => x.fqbn === fqbn); if (!b) return false; $('board').value = label(b); await loadOptions(); return true; }
async function loadOptions() {
  const b = board(); if (!b) return;
  prefs.set('board', b.fqbn);
  const d = await api('board?fqbn=' + encodeURIComponent(b.fqbn));
  if (board() !== b) return;
  info = { ...d, fqbn: b.fqbn };
  const mine = chosen[b.fqbn] ||= {};
  $('opts').replaceChildren(...d.options.map((o) => {
    const s = el('select', { onchange: () => { mine[o.id] = s.value; prefs.set('opts', chosen); } }, ...o.values.map((v) => el('option', { value: v.id, textContent: v.label, selected: mine[o.id] ? mine[o.id] === v.id : v.on })));
    return el('label', {}, o.label, s);
  }));
}
$('board').onfocus = () => $('board').select();
$('board').onchange = guard(async () => { if (!board()) throw new Error('Pick a board from the list'); notice(''); await loadOptions(); });
$('optBtn').onclick = () => { $('opts').hidden = !$('opts').hidden; $('optBtn').setAttribute('aria-expanded', !$('opts').hidden); };

// ---------- output ----------
const pane = (mon) => { $('paneOut').hidden = mon; $('paneMon').hidden = !mon; $('tabOut').setAttribute('aria-pressed', !mon); $('tabMon').setAttribute('aria-pressed', mon); };
$('tabOut').onclick = () => pane(false); $('tabMon').onclick = () => pane(true);
$('clear').onclick = () => { if ($('paneMon').hidden) { $('out').textContent = ''; $('hint').textContent = ''; } else { $('mon').textContent = ''; } };
let marks = [];
function clearMarks() { marks.forEach(([d, l]) => d.removeLineClass(l, 'wrap', 'bad')); marks = []; }
const missing = new Set();
function log(line) {
  const out = $('out'), m = line.match(/^([\w-]+\.(?:ino|h|hpp|c|cpp|S)):(\d+):(?:(\d+):)?.*error/);
  const stick = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
  const f = m && sketch.files.findIndex((x) => x.name === m[1]);
  if (m && f >= 0) {
    const go = () => { show(f); cm.setCursor(m[2] - 1, (m[3] || 1) - 1); cm.focus(); };
    const doc = sketch.files[f].doc, h = doc.getLineHandle(m[2] - 1);
    if (h) { doc.addLineClass(h, 'wrap', 'bad'); marks.push([doc, h]); }
    out.append(el('button', { textContent: line, onclick: go }), '\n');
  } else out.append(/error/i.test(line) ? el('span', { className: 'err', textContent: line }) : line, '\n');
  const lib = line.match(/fatal error: ([\w./-]+\.h): No such file/);
  if (lib && !missing.has(lib[1])) {
    missing.add(lib[1]);
    $('hint').append(el('span', { textContent: `${lib[1]} is missing.` }), el('button', { textContent: 'Find its library', className: 'go', onclick: guard(() => openLibs(lib[1])) }));
  }
  if (stick) out.scrollTop = out.scrollHeight;
}
function progress(text, frac) { $('progress').hidden = text === null; if (text !== null) { $('ptext').textContent = text; $('fill').style.width = Math.round((frac || 0) * 100) + '%'; } }

// ---------- compile ----------
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function build() {
  const b = board();
  if (!b) throw new Error('Pick a board from the list first');
  if (info?.fqbn !== b.fqbn) await loadOptions();
  await save();
  pane(false); clearMarks(); missing.clear(); $('out').textContent = ''; $('hint').textContent = '';
  progress('Compiling. The first build for a board takes longest.', 0);
  let r;
  try { r = await fetch('/api/compile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...payload(), fqbn: b.fqbn, options: chosen[b.fqbn] || {} }) }); } catch { throw asleep(); }
  const type = r.headers.get('content-type') || '';
  if (!type.includes('ndjson')) { if (type.includes('json')) throw new Error((await r.json()).error); throw asleep(); }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '', result = null;
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    rest += value; const lines = rest.split('\n'); rest = lines.pop();
    for (const l of lines) { const m = JSON.parse(l); if (m.log !== undefined) log(m.log); if ('ok' in m) result = m; }
  }
  if (!result) throw asleep();
  if (!result.ok) throw new Error('The code did not compile. Click a red line in the output to jump to it.');
  lastBuild = { mcu: result.mcu, parts: result.parts.map((p) => ({ ...p, data: unb64(p.data) })) };
  return lastBuild;
}

// ---------- USB ----------
let port = null, direct = false, flashing = false;
const android = /Android/i.test(navigator.userAgent);
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
const phone = android || apple; // uploading works from computers only for now
const useDirect = !!navigator.usb && !navigator.serial;
const noUsb = () => apple
  ? 'iPhones and iPads don’t let any browser reach a USB board, Chrome included. You can write and check code here, then upload from a computer.'
  : android ? 'Uploading from Android is coming soon. For now you can write and check code here, then upload from Chrome or Edge on a computer.'
  : 'This browser can’t reach USB, so it can only check code. Open this page in Chrome or Edge to upload.';
const usbName = (p) => {
  const i = p.getInfo?.() || {}, v = i.usbVendorId;
  const n = { 0x1a86: 'CH340 / WCH', 0x10c4: 'CP210x', 0x0403: 'FTDI', 0x303a: 'Espressif native USB', 0x067b: 'Prolific' }[v];
  return n || (v ? 'USB ' + v.toString(16) : 'serial port');
};
function setPort(p, d = false) { port = p; direct = d; $('portState').textContent = p ? `Connected through ${usbName(p)}${d ? ', no driver' : ''}` : 'No board connected yet'; }
const cancelled = (e) => e.name === 'NotFoundError' ? new Error('No port was chosen. If the list was empty: use a USB cable that carries data, try another socket, or try “USB without a driver” at the bottom.') : e;
async function pickPort() {
  if (phone) throw new Error(noUsb());
  if (useDirect) return pickDirect();
  if (!navigator.serial) throw new Error(noUsb());
  try { const p = await navigator.serial.requestPort(); await stopMonitor(); setPort(p); } catch (e) { throw cancelled(e); }
}
async function pickDirect() {
  if (!navigator.usb) throw new Error('This browser cannot reach USB without a driver. Use Chrome or Edge.');
  try { const p = await requestUsb(); await stopMonitor(); setPort(p, true); } catch (e) { throw cancelled(e); }
}
async function havePort() {
  if (phone) throw new Error(noUsb());
  if (port) return;
  const known = useDirect ? await knownUsb() : navigator.serial ? await navigator.serial.getPorts() : [];
  if (known.length === 1) setPort(known[0], useDirect); else await pickPort();
}
navigator.usb?.addEventListener('disconnect', (e) => { const d = port?.device || port?.usbDevice; if (direct && d === e.device && !flashing) { stopMonitor(); setPort(null); } });
navigator.serial?.addEventListener('disconnect', (e) => { if (!direct && e.target === port && !flashing) { stopMonitor(); setPort(null); } });
$('pick').onclick = guard(async () => { await pickPort(); notice(''); });
$('pickUsb').onclick = guard(async () => { await pickDirect(); notice(''); });

const family = (n) => n.toLowerCase().replace(/[^a-z0-9]/g, '').match(/^(esp8266|esp8285|esp32(?:c61|c\d|s31|s\d|h\d+|p\d))?/)?.[0].replace('esp8285', 'esp8266') || 'esp32';
async function withLoader(job) {
  await stopMonitor();
  flashing = true;
  const awake = await navigator.wakeLock?.request('screen').catch(() => null); // a sleeping computer would cut the upload
  const transport = new Transport(port, false);
  let partial = '';
  const terminal = {
    clean() {}, writeLine: (s) => { log((partial + s).trimEnd()); partial = ''; },
    write: (s) => { partial += s; const l = partial.split(/\r?\n/); partial = l.pop(); l.forEach((x) => x.trim() && log(x)); },
  };
  try {
    const loader = new ESPLoader({ transport, baudrate: +$('speed').value, romBaudrate: 115200, terminal });
    progress('Connecting to the chip', 0);
    try { await loader.main(); }
    catch (e) {
      if (/open serial port|already open|claim|lost|access denied/i.test(e.message)) throw new Error('The USB port could not be opened. Close other programs or tabs that use it, replug the board and try again.\n' + e.message);
      throw new Error('The chip did not answer. Hold the BOOT (or FLASH) button on the board, press Upload again, and let go once writing starts.\n' + e.message);
    }
    // Always restart the board, also when the job refused to write, so it is not left waiting in the bootloader.
    try { return await job(loader); }
    finally { await loader.after('hard_reset').catch(() => {}); }
  } finally {
    await transport.disconnect().catch(() => {});
    awake?.release().catch(() => {});
    flashing = false;
  }
}
async function flash(b) {
  await withLoader(async (loader) => {
    const chip = family(loader.chip.CHIP_NAME), want = family(b.mcu);
    if (chip !== want) throw new Error(`This is an ${loader.chip.CHIP_NAME}, but the selected board uses ${b.mcu.toUpperCase()}. Nothing was written. Press Detect chip or pick another board.`);
    const total = b.parts.reduce((n, p) => n + p.data.length, 0);
    const before = b.parts.map((_, i) => b.parts.slice(0, i).reduce((n, p) => n + p.data.length, 0));
    if ($('erase').checked) progress('Erasing the chip. This can take a minute.', 0);
    await loader.writeFlash({
      fileArray: b.parts.map((p) => ({ data: p.data, address: p.address })),
      flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: $('erase').checked, compress: true,
      reportProgress: (i, done, all) => { const f = (before[i] + (done / all) * b.parts[i].data.length) / total; progress(`Uploading ${Math.round(f * 100)}%`, f); },
    });
  });
}

const working = (on) => { for (const id of ['upload', 'verify', 'detect', 'pick', 'pickUsb', 'monBtn', 'reset']) $(id).disabled = on; };
const task = (fn) => guard(async () => { working(true); notice(''); try { await fn(); } finally { progress(null); working(false); } });
$('verify').onclick = task(async () => { await build(); notice('The code compiles.', 'good'); });
$('upload').onclick = task(async () => {
  if (!board()) throw new Error('Pick a board from the list first');
  await havePort(); // first: the browser only shows its port list right after a click
  const b = await build();
  await flash(b);
  progress(null);
  notice('Uploaded and running.', 'good');
  const m = sketch.files[0].doc.getValue().match(/Serial\.begin\s*\(\s*(\d+)/);
  if (m && [...$('baud').options].some((o) => o.value === m[1])) $('baud').value = m[1];
  await startMonitor(true).catch((e) => log('Serial monitor: ' + e.message));
});
$('detect').onclick = task(async () => {
  await havePort(); pane(false);
  const { chip, size } = await withLoader(async (l) => ({ chip: l.chip.CHIP_NAME, size: await l.detectFlashSize().catch(() => null) }));
  const f = family(chip), same = info && family(info.mcu) === f;
  if (!same) await setBoard(f === 'esp8266' ? 'esp8266:esp8266:nodemcuv2' : 'esp32:esp32:' + f);
  notice(`Found an ${chip}${size ? ` with ${size} of flash` : ''}. ` + (same ? 'It matches the selected board.' : board() && family(info.mcu) === f ? 'I selected a matching board. Pick your exact model if it is in the list.' : 'No matching board is installed.'), 'good');
});

// ---------- serial monitor ----------
let mon = null;
for (const b of [300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 250000, 460800, 500000, 921600, 1000000, 2000000]) $('baud').append(el('option', { value: b, textContent: b }));
$('baud').value = prefs.get('baud', 115200);
$('stamp').checked = prefs.get('stamp', false); $('stamp').onchange = () => prefs.set('stamp', $('stamp').checked);
let lineStart = true;
function monWrite(t) {
  const m = $('mon');
  t = t.replace(/\r\n?/g, '\n');
  if ($('stamp').checked) { const s = new Date().toTimeString().slice(0, 8) + ' '; t = (lineStart ? s : '') + t.replace(/\n(?!$)/g, '\n' + s); }
  lineStart = t.endsWith('\n');
  if (m.lastChild?.nodeType === 3 && m.lastChild.length < 4000) m.lastChild.appendData(t); else m.append(document.createTextNode(t));
  while (m.childNodes.length > 60) m.firstChild.remove();
  if ($('follow').checked) m.scrollTop = m.scrollHeight;
}
async function startMonitor(afterUpload = false) {
  if (mon) return;
  await havePort();
  const baudRate = +$('baud').value;
  for (let i = 0; ; i++) {
    try { await port.open({ baudRate, bufferSize: 65536 }); break; }
    catch (e) {
      if (!afterUpload || i > 11) throw new Error('The serial port could not be opened. Unplug the board, plug it back in and try again.');
      await sleep(400); // boards with native USB drop off the bus while they restart
      const same = (direct ? await knownUsb() : await navigator.serial.getPorts()).filter((p) => p.getInfo().usbVendorId === port.getInfo().usbVendorId);
      if (same.length === 1) port = same[0];
    }
  }
  const i = port.getInfo?.() || {}, native = i.usbVendorId === 0x303a && i.usbProductId !== 0x1001;
  await port.setSignals({ dataTerminalReady: native, requestToSend: false }).catch(() => {});
  const me = mon = { stop: false, reader: null };
  $('monBtn').textContent = 'Stop'; pane(true);
  me.done = (async () => {
    const dec = new TextDecoder();
    while (!me.stop && port?.readable) {
      const reader = me.reader = port.readable.getReader();
      try { for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) monWrite(dec.decode(value, { stream: true })); } if (direct) break; }
      catch (e) { if (/lost|disconnect/i.test(e.message)) break; }
      finally { reader.releaseLock(); }
    }
  })();
  me.done.then(() => { if (mon === me && !me.stop) { stopMonitor(); monWrite('\n[disconnected]\n'); } });
}
async function stopMonitor() {
  const m = mon; if (!m) return; mon = null; m.stop = true;
  $('monBtn').textContent = 'Start';
  await m.reader?.cancel().catch(() => {});
  await m.done;
  await port?.close().catch(() => {});
}
$('monBtn').onclick = guard(async () => { notice(''); if (mon) await stopMonitor(); else await startMonitor(); });
$('baud').onchange = guard(async () => { prefs.set('baud', +$('baud').value); if (mon) { await stopMonitor(); await startMonitor(); } });
$('reset').onclick = guard(async () => {
  if (!mon) await startMonitor();
  await port.setSignals({ dataTerminalReady: false, requestToSend: true }); await sleep(120);
  await port.setSignals({ dataTerminalReady: false, requestToSend: false });
});
$('sendForm').onsubmit = (e) => { e.preventDefault(); guard(async () => {
  if (!mon) throw new Error('Press Start first');
  const w = port.writable.getWriter();
  try { await w.write(new TextEncoder().encode($('sendText').value + $('eol').value)); } finally { w.releaseLock(); }
  $('sendText').value = '';
})(); };

// ---------- libraries ----------
function libRows(rows, act, word) {
  $('libList').replaceChildren(...rows.map((l) => el('article', {}, el('div', {}, el('strong', { textContent: `${l.name} ${l.version || ''}` }), el('p', { textContent: [l.about, l.author && 'By ' + l.author].filter(Boolean).join(' ') })),
    el('button', { textContent: word, onclick: async (e) => { e.target.disabled = true; try { await act(l); } catch (x) { $('libMsg').textContent = x.message; e.target.disabled = false; } } }))));
}
async function installed() {
  const rows = await api('libs');
  $('libMsg').textContent = rows.length ? 'Installed libraries' : 'No extra libraries yet. Those built into the ESP8266 and ESP32 packages, such as WiFi, are always available.';
  libRows(rows, async (l) => { await api('libs/remove', { name: l.name }); await installed(); }, 'Remove');
}
async function install(name) { $('libMsg').textContent = `Installing ${name}…`; await api('libs/install', { name }); $('hint').textContent = ''; await installed(); $('libMsg').textContent = `${name} is installed.`; }
async function searchLibs(q) {
  if (/^https:/.test(q)) return install(q);
  $('libMsg').textContent = 'Searching…';
  const rows = await api('libs/search?q=' + encodeURIComponent(q));
  $('libMsg').textContent = rows.length ? 'Best matches first' : 'Nothing found. Try another word or paste the library’s GitHub link.';
  libRows(rows, (l) => install(l.name), 'Install');
}
async function openLibs(q) { $('libs').showModal(); $('libQ').value = q || ''; try { await (q ? searchLibs(q) : installed()); } catch (e) { $('libMsg').textContent = e.message; } }
$('libsBtn').onclick = () => openLibs();
$('libsClose').onclick = () => $('libs').close();
$('libForm').onsubmit = (e) => { e.preventDefault(); const q = $('libQ').value.trim(); (q ? searchLibs(q) : installed()).catch((x) => { $('libMsg').textContent = x.message; }); };

// ---------- start ----------
async function watchSetup() {
  let had = '';
  for (;;) {
    const s = await api('status'); codespace = s.codespace;
    const now = `${s.esp8266}${s.esp32}`;
    if (now !== had && (s.esp8266 || s.esp32)) { had = now; await loadBoards(); }
    if (s.esp8266 && s.esp32) { if ($('notice').dataset.setup) { notice('Everything is installed. You can upload to both chips now.', 'good'); delete $('notice').dataset.setup; } return; }
    $('notice').dataset.setup = '1';
    if (s.error) { $('out').textContent = s.log.join('\n'); return notice(s.error, 'bad', { label: 'Try again', run: guard(async () => { await api('setup', {}); await watchSetup(); }) }); }
    notice((s.esp8266 ? 'ESP8266 is ready. ESP32 support is still installing on the online machine.' : 'First start: installing the compilers on the online machine. This takes a few minutes and happens once.') + '\n' + (s.log.filter((l) => l.trim()).at(-1) || ''));
    await sleep(3000);
  }
}
$('browser').hidden = !phone && !!(navigator.serial || navigator.usb);
$('browser').textContent = noUsb();
$('pickUsb').hidden = phone || useDirect || !navigator.usb;
guard(() => loadList(prefs.get('sketch')))();
guard(watchSetup)();
