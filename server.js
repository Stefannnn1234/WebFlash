// WebFlash server: stores sketches, runs arduino-cli, hands the binaries to the page.
// Flashing itself happens in the browser (public/app.js), over USB.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = process.env.WEBFLASH_TOOLS || path.join(ROOT, '.arduino');
const SKETCHES = process.env.WEBFLASH_SKETCHES || path.join(ROOT, 'sketches');
const PORT = +process.env.PORT || 8080;
const CLI = path.join(TOOLS, 'arduino-cli');
const NM = path.join(ROOT, 'node_modules');
fs.mkdirSync(SKETCHES, { recursive: true });

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,60}$/;
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,60}\.(ino|h|hpp|c|cpp|S)$/;
const FQBN = /^(esp8266:esp8266|esp32:esp32):[A-Za-z0-9_.-]+$/;
class Bad extends Error {}
const need = (ok, msg) => { if (!ok) throw new Bad(msg); };

// ---------- running commands ----------
function run(cmd, args, { onLine, cwd } = {}) {
  let child;
  const p = new Promise((resolve) => {
    let out = '', err = '', rest = '';
    child = spawn(cmd, args, { cwd, detached: true });
    const feed = (d) => {
      if (!onLine) return;
      rest += d;
      const lines = rest.split(/\r?\n/);
      rest = lines.pop();
      lines.forEach(onLine);
    };
    child.stdout.on('data', (d) => { out += d; feed(d); });
    child.stderr.on('data', (d) => { err += d; feed(d); });
    child.on('error', (e) => resolve({ code: -1, out, err: String(e) }));
    child.on('close', (code) => { if (rest && onLine) onLine(rest); resolve({ code, out, err }); });
  });
  p.kill = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} };
  return p;
}
const cli = (args, opt) => run(CLI, ['--config-file', path.join(TOOLS, 'cli.yaml'), '--no-color', ...args], opt);
async function cliJson(args) {
  const r = await cli([...args, '--json']);
  let j;
  try { j = JSON.parse(r.out); } catch { throw new Bad((r.err || r.out || 'arduino-cli failed').trim()); }
  if (r.code) throw new Bad(j.error || r.err.trim() || 'arduino-cli failed');
  return j;
}

// ---------- first-run setup ----------
const setup = { running: false, error: '', log: [] };
const ready = (c) => fs.existsSync(path.join(TOOLS, c + '.ready'));
async function runSetup() {
  if (setup.running || (ready('esp8266') && ready('esp32'))) return;
  setup.running = true; setup.error = '';
  const r = await run('bash', [path.join(ROOT, 'setup.sh')], {
    onLine: (l) => { setup.log.push(l); setup.log = setup.log.slice(-200); console.log(l); },
  });
  setup.running = false;
  boardCache = null;
  if (r.code) setup.error = 'Setup stopped with an error. See the log, then press Try again.';
}

let boardCache = null;
async function boards() {
  if (boardCache) return boardCache;
  const j = await cliJson(['board', 'listall']);
  const list = j.boards.filter((b) => FQBN.test(b.fqbn)).map((b) => ({ fqbn: b.fqbn, name: b.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (ready('esp8266') && ready('esp32')) boardCache = list;
  return list;
}
const detailCache = new Map();
async function details(fqbn) {
  need(FQBN.test(fqbn), 'Unknown board');
  if (detailCache.has(fqbn)) return detailCache.get(fqbn);
  const j = await cliJson(['board', 'details', '-b', fqbn]);
  const mcu = (j.build_properties || []).find((p) => p.startsWith('build.mcu='))?.slice(10) || '';
  const d = {
    mcu,
    options: (j.config_options || [])
      .filter((o) => !['baud', 'UploadSpeed', 'UploadMode', 'EraseFlash', 'wipe', 'JTAGAdapter', 'ResetMethod'].includes(o.option))
      .map((o) => ({ id: o.option, label: o.option_label, values: o.values.map((v) => ({ id: v.value, label: v.value_label, on: !!v.selected })) })),
  };
  detailCache.set(fqbn, d);
  return d;
}

// ---------- sketches ----------
const dirOf = (name) => { need(NAME.test(name || ''), 'Use letters, numbers, - and _ in the sketch name'); return path.join(SKETCHES, name); };
function listSketches() {
  return fs.readdirSync(SKETCHES, { withFileTypes: true })
    .filter((e) => e.isDirectory() && NAME.test(e.name) && fs.existsSync(path.join(SKETCHES, e.name, e.name + '.ino')))
    .map((e) => e.name).sort((a, b) => a.localeCompare(b));
}
function readSketch(name) {
  const dir = dirOf(name), main = name + '.ino';
  need(fs.existsSync(path.join(dir, main)), 'That sketch does not exist');
  const names = fs.readdirSync(dir).filter((f) => FILE.test(f)).sort((a, b) => (b === main) - (a === main) || a.localeCompare(b));
  return { name, files: names.map((f) => ({ name: f, text: fs.readFileSync(path.join(dir, f), 'utf8') })) };
}
function writeSketch({ name, files }) {
  const dir = dirOf(name);
  need(Array.isArray(files) && files.length && files.every((f) => FILE.test(f.name) && typeof f.text === 'string'), 'A file has an unsupported name');
  need(files.some((f) => f.name === name + '.ino'), 'The main file is missing');
  fs.mkdirSync(dir, { recursive: true });
  const keep = new Set(files.map((f) => f.name));
  for (const f of fs.readdirSync(dir)) if (FILE.test(f) && !keep.has(f)) fs.rmSync(path.join(dir, f));
  for (const f of files) fs.writeFileSync(path.join(dir, f.name), f.text);
}

// ---------- compile ----------
const num = (s) => parseInt(s, 16);
function findBootApp0() {
  const base = path.join(TOOLS, 'data/packages/esp32/hardware/esp32');
  for (const v of fs.readdirSync(base)) {
    const f = path.join(base, v, 'tools/partitions/boot_app0.bin');
    if (fs.existsSync(f)) return f;
  }
  throw new Bad('boot_app0.bin is missing from the ESP32 package');
}
function collect(fqbn, name, build) {
  const part = (address, file) => ({ address, name: path.basename(file), data: fs.readFileSync(file).toString('base64') });
  if (fqbn.startsWith('esp8266')) return [part(0, path.join(build, name + '.ino.bin'))];
  // The ESP32 core writes the exact address of every piece to flash_args.
  const args = fs.readFileSync(path.join(build, 'flash_args'), 'utf8').split('\n');
  return args.map((l) => l.match(/^(0x[0-9a-f]+)\s+(\S+)$/i)).filter(Boolean).map(([, addr, f]) => {
    const local = path.join(build, path.basename(f));
    return part(num(addr), fs.existsSync(local) ? local : f === 'boot_app0.bin' ? findBootApp0() : local);
  });
}
let busy = false;
async function compile(body, res) {
  const { name, fqbn, options = {} } = body;
  const core = String(fqbn).split(':')[0];
  need(FQBN.test(fqbn), 'Pick a board first');
  need(ready(core), `${core.toUpperCase()} support is still being installed`);
  need(!busy, 'Another build is already running');
  const known = (await details(fqbn)).options;
  const opts = Object.entries(options).filter(([k, v]) => known.some((o) => o.id === k && o.values.some((x) => x.id === v)));
  const dir = dirOf(name);
  need(!busy, 'Another build is already running');
  busy = true;
  try {
    writeSketch(body);
    const build = path.join(TOOLS, 'build', fqbn.replace(/:/g, '_'));
    fs.mkdirSync(build, { recursive: true });
    fs.rmSync(path.join(build, name + '.ino.bin'), { force: true });
    fs.rmSync(path.join(build, 'flash_args'), { force: true });
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const send = (o) => res.write(JSON.stringify(o) + '\n');
    const full = fqbn + (opts.length ? ':' + opts.map(([k, v]) => `${k}=${v}`).join(',') : '');
    const job = cli(['compile', '-b', full, '--build-path', build, '--warnings', 'default', dir], {
      onLine: (l) => send({ log: l.replaceAll(dir + '/', '').replaceAll(path.join(build, 'sketch') + '/', '') }),
    });
    res.on('close', () => { if (!res.writableEnded) job.kill(); });
    const r = await job;
    if (r.code === 0) {
      try { send({ ok: true, mcu: (await details(fqbn)).mcu, parts: collect(fqbn, name, build) }); }
      catch (e) { send({ ok: false, log: String(e.message || e) }); }
    } else send({ ok: false });
    res.end();
  } finally { busy = false; }
}

// ---------- backup to GitHub ----------
async function backup() {
  const git = (...a) => run('git', a, { cwd: ROOT });
  await git('add', '-A', '--', 'sketches');
  if ((await git('diff', '--cached', '--quiet', '--', 'sketches')).code !== 0) {
    const c = await git('commit', '-m', 'Save sketches', '--', 'sketches');
    need(c.code === 0, (c.err || c.out).trim());
  }
  const p = await git('push');
  need(p.code === 0, 'Saved on the online machine, but GitHub refused the push: ' + p.err.trim());
}

// ---------- http ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const STATIC = {
  '/': 'public/index.html', '/app.js': 'public/app.js', '/style.css': 'public/style.css', '/icon.svg': 'public/icon.svg',
};
const VENDOR = {
  '/vendor/esptool.js': 'esptool-js/bundle.js',
  '/vendor/cm.js': 'codemirror/lib/codemirror.js', '/vendor/cm.css': 'codemirror/lib/codemirror.css',
  '/vendor/clike.js': 'codemirror/mode/clike/clike.js',
  '/vendor/matchbrackets.js': 'codemirror/addon/edit/matchbrackets.js',
  '/vendor/closebrackets.js': 'codemirror/addon/edit/closebrackets.js',
  '/vendor/comment.js': 'codemirror/addon/comment/comment.js',
  '/vendor/dialog.js': 'codemirror/addon/dialog/dialog.js', '/vendor/dialog.css': 'codemirror/addon/dialog/dialog.css',
  '/vendor/searchcursor.js': 'codemirror/addon/search/searchcursor.js', '/vendor/search.js': 'codemirror/addon/search/search.js',
};
async function readBody(req) {
  // Requiring JSON makes browsers block these calls from other websites.
  need((req.headers['content-type'] || '').startsWith('application/json'), 'Expected JSON');
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; need(n < 8e6, 'That is too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Bad('Broken request'); }
}
const LIB = /^[A-Za-z0-9_][\w .()+&-]*(@[\w.-]+)?$/;
const GITURL = /^https:\/\/(github|gitlab)\.com\/[\w.-]+\/[\w.-]+$/;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    if (req.method === 'GET') {
      const f = STATIC[p] ? path.join(ROOT, STATIC[p]) : VENDOR[p] ? path.join(NM, VENDOR[p]) : null;
      if (f) { res.writeHead(200, { 'content-type': TYPES[path.extname(f)], 'cache-control': 'no-cache' }); return fs.createReadStream(f).pipe(res); }
      if (p === '/api/status') return json({ esp8266: ready('esp8266'), esp32: ready('esp32'), running: setup.running, error: setup.error, log: setup.log.slice(-60), codespace: process.env.CODESPACE_NAME || '' });
      if (p === '/api/boards') return json(await boards());
      if (p === '/api/board') return json(await details(url.searchParams.get('fqbn') || ''));
      if (p === '/api/sketches') return json(listSketches());
      if (p === '/api/sketch') return json(readSketch(url.searchParams.get('name')));
      if (p === '/api/libs') {
        const j = await cliJson(['lib', 'list']);
        return json((j.installed_libraries || []).map((l) => ({ name: l.library.name, version: l.library.version })));
      }
      if (p === '/api/libs/search') {
        const q = url.searchParams.get('q') || '';
        need(q.trim() && !q.startsWith('-'), 'Type a library name');
        const j = await cliJson(['lib', 'search', q, '--omit-releases-details']);
        const rows = (j.libraries || []).map((l) => ({
          name: l.name, version: l.latest?.version, about: l.latest?.sentence || '', author: (l.latest?.author || '').replace(/<.*?>/g, '').trim(),
          exact: (l.latest?.provides_includes || []).includes(q) || l.name.toLowerCase() === q.replace(/\.h$/i, '').toLowerCase(),
        }));
        return json(rows.sort((a, b) => b.exact - a.exact).slice(0, 40));
      }
    } else if (req.method === 'POST') {
      const b = await readBody(req);
      if (p === '/api/compile') return await compile(b, res);
      if (p === '/api/sketch') { writeSketch(b); return json({ ok: true }); }
      if (p === '/api/sketch/delete') { fs.rmSync(dirOf(b.name), { recursive: true, force: true }); return json({ ok: true }); }
      if (p === '/api/setup') { runSetup(); return json({ ok: true }); }
      if (p === '/api/backup') { await backup(); return json({ ok: true }); }
      if (p === '/api/libs/install') {
        const isUrl = GITURL.test(b.name);
        need(isUrl || LIB.test(b.name || ''), 'Use a library name or a github.com link');
        const r = await cli(['lib', 'install', ...(isUrl ? ['--git-url'] : []), b.name]);
        need(r.code === 0, (r.err || r.out).trim());
        return json({ ok: true });
      }
      if (p === '/api/libs/remove') {
        need(LIB.test(b.name || ''), 'Unknown library');
        const r = await cli(['lib', 'uninstall', b.name]);
        need(r.code === 0, (r.err || r.out).trim());
        return json({ ok: true });
      }
    }
    json({ error: 'Not found' }, 404);
  } catch (e) {
    if (!(e instanceof Bad)) console.error(e);
    if (res.headersSent) res.end(); else json({ error: e.message || String(e) }, e instanceof Bad ? 400 : 500);
  }
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log('WebFlash is already running'); process.exit(0); }
  throw e;
});
server.listen(PORT, () => { console.log(`WebFlash is on port ${PORT}`); runSetup(); });
