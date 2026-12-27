/* BloodQ — خادم الشبكة المحلية (بدون أي مكتبات خارجية)
   التشغيل:  node server.js      ثم افتح العنوان الظاهر من أي جهاز على نفس الشبكة */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Q = require('./core.js');

const PORT = parseInt(process.env.PORT, 10) || 8080;
const DIR = __dirname;
const DATA = path.join(DIR, 'data.json');
const ARCHIVE = path.join(DIR, 'archive');

let state;
try { state = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch (e) { state = Q.freshState(Q.defaultSettings(), Date.now()); }
state = Q.reduce(state, { type: 'noop' }).state;

const clients = new Set();
let lastDisplay = 0;
let lastStation = 0;
function broadcast() {
  const msg = 'data: ' + JSON.stringify(state) + '\n\n';
  for (const c of clients) { try { c.write(msg); } catch (e) {} }
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(DATA + '.tmp', JSON.stringify(state), (e) => { if (!e) fs.rename(DATA + '.tmp', DATA, () => {}); });
  }, 250);
}
function archive(old) {
  if (!old || !old.tickets || !old.tickets.length) return;
  try {
    fs.mkdirSync(ARCHIVE, { recursive: true });
    fs.writeFileSync(path.join(ARCHIVE, old.day + '.json'), JSON.stringify({ day: old.day, stats: Q.stats(old), tickets: old.tickets }, null, 1));
  } catch (e) { console.error('archive error', e.message); }
}
function apply(action) {
  const before = state;
  const out = Q.reduce(state, action);
  if (out.error) return out;
  if (out.state.day !== before.day || action.type === 'reset') archive(before);
  state = out.state;
  broadcast(); save();
  return out;
}

setInterval(() => {
  const out = Q.reduce(state, { type: 'noop' });
  if (out.state.day !== state.day) { archive(state); state = out.state; broadcast(); save(); }
  for (const c of clients) { try { c.write(': ping\n\n'); } catch (e) {} }
}, 20000);

const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/core.js': 'core.js' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/api/presence') {
    if (req.method === 'POST') { if (req.url.indexOf('station=1') > -1) lastStation = Date.now(); else lastDisplay = Date.now(); req.resume(); return json(res, 200, { ok: true }); }
    return json(res, 200, { display: Date.now() - lastDisplay < 12000, station: [...clients].filter((c) => c.role === 'station').length || (Date.now() - lastStation < 15000 ? 1 : 0) });
  }
  if (req.method === 'GET' && url === '/api/state') return json(res, 200, state);
  if (req.method === 'GET' && url === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n');
    res.write('data: ' + JSON.stringify(state) + '\n\n');
    res.role = /[?&]role=station\b/.test(req.url) ? 'station' : 'client';
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (req.method === 'POST' && url === '/api/action') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2e5) req.destroy(); });
    req.on('end', () => {
      let action;
      try { action = JSON.parse(body || '{}'); } catch (e) { return json(res, 400, { error: 'طلب غير صالح' }); }
      const out = apply(action);
      if (out.error) return json(res, 400, { error: out.error, state });
      json(res, 200, { ok: true, result: out.result, state });
    });
    return;
  }
  if (req.method === 'GET' && STATIC[url]) {
    const f = path.join(DIR, STATIC[url]);
    return fs.readFile(f, (e, buf) => {
      if (e) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)], 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  }
  res.writeHead(404); res.end('not found');
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
  console.log('\n  BloodQ - Blood Draw Queue System is running');
  console.log('  ------------------------------------------------');
  console.log('  This PC:        http://localhost:' + PORT);
  ips.forEach((ip) => {
    const b = 'http://' + ip + ':' + PORT;
    console.log('\n  Network:        ' + b);
    console.log('    Kiosk:        ' + b + '/#kiosk');
    console.log('    Display:      ' + b + '/#display');
    console.log('    Room 1..6:    ' + b + '/#room=1');
    console.log('    Admin:        ' + b + '/#admin   (default PIN 1234)');
  });
  console.log('\n  Keep this window open. Press Ctrl+C to stop.\n');
});
