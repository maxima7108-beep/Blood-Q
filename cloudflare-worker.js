/* BloodQ core — منطق الطابور المشترك بين الخادم والمتصفح */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var MAX_ROOMS = 12;

  function dayKey(t) {
    var d = new Date((t || Date.now()) + 108e5);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function pad(n) { return String(n).padStart(3, '0'); }
  function normPin(v) {
    return String(v == null ? '' : v)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
      .replace(/\s+/g, '');
  }

  function defaultSettings() {
    var rooms = [];
    for (var i = 0; i < MAX_ROOMS; i++) rooms.push({ open: i < 4 });
    return {
      hospital: 'مستشفى النساء والولادة والأطفال بالمدينة المنورة',
      dept: 'المختبر — قسم سحب الدم',
      roomCount: 6,
      rooms: rooms,
      startNumber: 1,
      avgServiceMin: 4,
      priorityEnabled: false,
      allowSteal: true,
      voice: true,
      autoPrint: true,
      autoReset: true,
      ticker: 'أهلاً وسهلاً بكم في قسم سحب الدم  •  يرجى الاحتفاظ بالتذكرة ومتابعة شاشة النداء  •  نرجو تجهيز طلب التحليل وبطاقة الهوية  •  الأولوية لكبار السن والحوامل وذوي الإعاقة  •  نتمنى لكم دوام الصحة والعافية',
      pin: '1234'
    };
  }

  function freshState(settings, now) {
    now = now || Date.now();
    return {
      version: 1, day: dayKey(now), settings: settings || defaultSettings(),
      counter: 0, pcounter: 0, rr: 0, tickets: [], current: {}, paused: {},
      lastCall: null, history: [], seq: 0, updatedAt: now
    };
  }

  function ensure(s) {
    var d = defaultSettings();
    s.settings = s.settings || d;
    for (var k in d) if (s.settings[k] === undefined) s.settings[k] = d[k];
    while (s.settings.rooms.length < MAX_ROOMS) s.settings.rooms.push({ open: false });
    s.settings.roomCount = Math.max(1, Math.min(MAX_ROOMS, parseInt(s.settings.roomCount, 10) || 6));
    s.tickets = s.tickets || []; s.current = s.current || {}; s.paused = s.paused || {};
    s.history = s.history || [];
  }

  function isOpen(s, r) {
    var c = s.settings.rooms[r - 1];
    return r <= s.settings.roomCount && c && c.open;
  }
  function openRooms(s, includePaused) {
    var out = [];
    for (var i = 1; i <= s.settings.roomCount; i++) if (isOpen(s, i) && (includePaused || !s.paused[i])) out.push(i);
    return out;
  }
  function sortQueue(a, b) {
    if (a.priority !== b.priority) return a.priority ? -1 : 1;
    return a.createdAt - b.createdAt;
  }
  function waitingFor(s, room) {
    return s.tickets.filter(function (t) { return t.status === 'waiting' && t.room === room; }).sort(sortQueue);
  }
  function allWaiting(s) {
    return s.tickets.filter(function (t) { return t.status === 'waiting'; }).sort(sortQueue);
  }
  function load(s, room) { return waitingFor(s, room).length + (s.current[room] ? 1 : 0); }
  function byId(s, id) { for (var i = 0; i < s.tickets.length; i++) if (s.tickets[i].id === id) return s.tickets[i]; return null; }

  function pickRoom(s) {
    var rooms = openRooms(s);
    if (!rooms.length) return null;
    var best = null, bl = 1e9, start = s.rr % rooms.length;
    for (var k = 0; k < rooms.length; k++) {
      var r = rooms[(start + k) % rooms.length], l = load(s, r);
      if (l < bl) { bl = l; best = r; }
    }
    s.rr = (rooms.indexOf(best) + 1) % rooms.length;
    return best;
  }

  function rebalance(s) {
    var rooms = openRooms(s);
    if (!rooms.length) return;
    allWaiting(s).forEach(function (t) {
      if (rooms.indexOf(t.room) < 0) { t.movedFrom = t.room; t.room = pickRoom(s); }
    });
  }

  function finish(s, room, status, now) {
    var id = s.current[room];
    if (!id) return null;
    var t = byId(s, id);
    if (t && t.status === 'serving') { t.status = status; t.doneAt = now; }
    delete s.current[room];
    return t;
  }

  function eta(s, t) {
    var a = waitingFor(s, t.room).findIndex(function (x) { return x.id === t.id; });
    a = a < 0 ? 0 : a;
    return { ahead: a, eta: Math.round((a + (s.current[t.room] ? 0.5 : 0)) * s.settings.avgServiceMin) };
  }

  function announce(s, t, room, now, recall) {
    s.seq++;
    s.lastCall = { id: t.id, label: t.label, num: t.num, priority: t.priority, room: room, at: now, seq: s.seq, recall: !!recall };
    s.history.unshift({ label: t.label, priority: t.priority, room: room, at: now, recall: !!recall });
    s.history = s.history.slice(0, 12);
  }

  function reduce(prev, action, now) {
    now = now || Date.now();
    action = action || { type: 'noop' };
    var s = JSON.parse(JSON.stringify(prev || freshState(defaultSettings(), now)));
    ensure(s);
    var res = {};
    if (s.settings.autoReset && s.day !== dayKey(now)) s = freshState(s.settings, now);

    var room = parseInt(action.room, 10);
    var secured = { settings: 1, reset: 1 };
    if (secured[action.type] && normPin(action.pin) !== normPin(s.settings.pin)) return { state: prev, error: 'الرقم السري غير صحيح' };

    switch (action.type) {
      case 'issue': {
        var r = pickRoom(s);
        if (!r) return { state: prev, error: 'لا توجد غرف سحب متاحة حالياً' };
        var pr = !!action.priority && s.settings.priorityEnabled;
        var num, label;
        if (pr) { s.pcounter++; num = s.pcounter; label = 'P' + pad(num); }
        else { num = (parseInt(s.settings.startNumber, 10) || 1) + s.counter; s.counter++; label = pad(num); }
        var t = { id: now.toString(36) + Math.random().toString(36).slice(2, 7), num: num, label: label, priority: pr, room: r, status: 'waiting', createdAt: now };
        s.tickets.push(t);
        var e = eta(s, t);
        res = { ticket: t, ahead: e.ahead, eta: e.eta, day: s.day };
        break;
      }
      case 'next': {
        if (!room) return { state: prev, error: 'رقم الغرفة غير صحيح' };
        finish(s, room, 'done', now);
        var q = waitingFor(s, room)[0];
        if (!q && s.settings.allowSteal) q = allWaiting(s)[0];
        if (!q) { res = { empty: true }; break; }
        if (q.room !== room) q.movedFrom = q.room;
        q.room = room; q.status = 'serving'; q.calledAt = now;
        s.current[room] = q.id;
        announce(s, q, room, now, false);
        res = { ticket: q };
        break;
      }
      case 'callId': {
        if (!room) return { state: prev, error: 'رقم الغرفة غير صحيح' };
        var ct = byId(s, action.id);
        if (!ct || ct.status !== 'waiting') return { state: prev, error: 'هذا الرقم لم يعد في الانتظار (تم نداؤه من غرفة أخرى)' };
        finish(s, room, 'done', now);
        if (ct.room !== room) ct.movedFrom = ct.room;
        ct.room = room; ct.status = 'serving'; ct.calledAt = now;
        s.current[room] = ct.id;
        announce(s, ct, room, now, false);
        res = { ticket: ct };
        break;
      }
      case 'recall': {
        var c = byId(s, s.current[room]);
        if (!c) return { state: prev, error: 'لا يوجد مريض حالي لإعادة ندائه' };
        c.recalls = (c.recalls || 0) + 1;
        announce(s, c, room, now, true);
        res = { ticket: c };
        break;
      }
      case 'done': res = { ticket: finish(s, room, 'done', now) }; break;
      case 'noshow': res = { ticket: finish(s, room, 'noshow', now) }; break;
      case 'pause':
        if (action.value) s.paused[room] = true; else delete s.paused[room];
        rebalance(s);
        break;
      case 'settings': {
        var ns = action.settings || {};
        for (var k in ns) if (ns[k] !== undefined) s.settings[k] = ns[k];
        ensure(s);
        rebalance(s);
        break;
      }
      case 'reset': s = freshState(s.settings, now); break;
      default: break;
    }
    s.updatedAt = now;
    return { state: s, result: res };
  }

  function stats(s) {
    var done = 0, noshow = 0, waits = [], serv = [], hourly = {}, per = {};
    for (var i = 1; i <= s.settings.roomCount; i++) per[i] = { done: 0, waiting: waitingFor(s, i).length, serv: [] };
    s.tickets.forEach(function (t) {
      var h = new Date(t.createdAt).getHours(); hourly[h] = (hourly[h] || 0) + 1;
      if (t.calledAt) waits.push(t.calledAt - t.createdAt);
      if (t.status === 'done') { done++; if (per[t.room]) per[t.room].done++; if (t.doneAt && t.calledAt) { serv.push(t.doneAt - t.calledAt); per[t.room] && per[t.room].serv.push(t.doneAt - t.calledAt); } }
      if (t.status === 'noshow') noshow++;
    });
    function avg(a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length / 60000 : 0; }
    for (var r in per) per[r].avgService = avg(per[r].serv);
    return {
      issued: s.tickets.length, done: done, noshow: noshow,
      waiting: allWaiting(s).length, serving: Object.keys(s.current).length,
      avgWait: avg(waits), avgService: avg(serv), hourly: hourly, perRoom: per,
      priority: s.tickets.filter(function (t) { return t.priority; }).length
    };
  }

  return {
    MAX_ROOMS: MAX_ROOMS, normPin: normPin, dayKey: dayKey, pad: pad, defaultSettings: defaultSettings, freshState: freshState,
    reduce: reduce, stats: stats, waitingFor: waitingFor, allWaiting: allWaiting, openRooms: openRooms,
    isOpen: isOpen, byId: byId, eta: eta
  };
});


/* ===== BloodQ on Cloudflare: Worker + Durable Object ===== */
const Q = globalThis.QCore;
const ROOM_ACTIONS = { next: 1, recall: 1, done: 1, noshow: 1, pause: 1, callId: 1 };
const ADMIN_ACTIONS = { settings: 1, reset: 1 };

// رمز كل غرفة = رقمها (غرفة 1 = 1 ... غرفة 6 = 6)
function validRoom(s, room, key) {
  const r = parseInt(room, 10);
  return r >= 1 && r <= s.settings.roomCount && Q.normPin(key) === String(r);
}
function pub(s) {
  const c = JSON.parse(JSON.stringify(s));
  delete c.settings.pin; delete c.settings.roomKey; delete c.settings._pv;
  c.secure = true; c.transport = 'ws';
  return c;
}
const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export class Queue {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.state = null; this.lastIssue = 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  async load() {
    if (this.state) return this.state;
    let s = await this.ctx.storage.get('state');
    if (!s) {
      s = Q.freshState(Q.defaultSettings(), Date.now());
      s.settings.pin = String(this.env.ADMIN_PIN || '1234');
      s.settings.roomKey = String(this.env.ROOM_KEY || '0000');
    }
    const out = Q.reduce(s, { type: 'noop' });
    this.state = out.state;
    const pv = String(this.env.PIN_VERSION || '1');
    if (this.state.settings._pv !== pv) { if (this.env.ADMIN_PIN) this.state.settings.pin = String(this.env.ADMIN_PIN); this.state.settings.priorityEnabled = false; this.state.settings._pv = pv; await this.save(); }
    return this.state;
  }
  async save() { await this.ctx.storage.put('state', this.state); }
  // تصفير تلقائي مع بداية اليوم بتوقيت السعودية + تحديث كل الشاشات
  async ensureDay() {
    const out = Q.reduce(this.state, { type: 'noop' });
    if (out.state.day !== this.state.day) { this.state = out.state; await this.save(); this.broadcast(); }
  }
  async scheduleMidnight() {
    const off = 108e5, now = Date.now();
    const next = (Math.floor((now + off) / 864e5) + 1) * 864e5 - off + 5000;
    const cur = await this.ctx.storage.getAlarm();
    if (!cur || cur > next || cur < now) await this.ctx.storage.setAlarm(next);
  }
  async alarm() {
    await this.load(); await this.ensureDay();
    this.alarmSet = false; await this.scheduleMidnight(); this.alarmSet = true;
  }
  broadcast() {
    const msg = JSON.stringify(pub(this.state));
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(msg); } catch (e) {} }
  }
  async fetch(req) {
    const url = new URL(req.url); const p = url.pathname;
    await this.load(); await this.ensureDay();
    if (!this.alarmSet) { this.alarmSet = true; await this.scheduleMidnight(); }
    const s = this.state;
    if (p === '/api/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const pair = new WebSocketPair();
      const role = url.searchParams.get('role') === 'display' ? 'display' : 'client';
      this.ctx.acceptWebSocket(pair[1], [role]);
      pair[1].send(JSON.stringify(pub(s)));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (p === '/api/state') return J(pub(s));
    if (p === '/api/presence') return J({ display: this.ctx.getWebSockets('display').length > 0 });
    if (p === '/api/auth' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      return J({
        admin: b.pin != null && Q.normPin(b.pin) === Q.normPin(s.settings.pin),
        room: b.roomKey != null && validRoom(s, b.room, b.roomKey)
      });
    }
    if (p === '/api/action' && req.method === 'POST') {
      const a = await req.json().catch(() => null);
      if (!a || typeof a.type !== 'string') return J({ error: 'طلب غير صالح' }, 400);
      if (ROOM_ACTIONS[a.type] && !validRoom(s, a.room, a.key)) return J({ error: 'رمز الغرفة غير صحيح', auth: 'room', state: pub(s) }, 401);
      if (ADMIN_ACTIONS[a.type] && Q.normPin(a.pin) !== Q.normPin(s.settings.pin)) return J({ error: 'الرقم السري غير صحيح', auth: 'admin', state: pub(s) }, 401);
      if (a.type === 'issue') { const now = Date.now(); if (now - this.lastIssue < 250) return J({ error: 'لحظة من فضلك… حاول مرة ثانية', state: pub(s) }, 429); this.lastIssue = now; }
      if (a.type === 'settings' && a.settings) {
        const ns = a.settings;
        if (!ns.pin) delete ns.pin; else ns.pin = Q.normPin(ns.pin);
        if (!ns.roomKey) delete ns.roomKey; else ns.roomKey = Q.normPin(ns.roomKey);
      }
      const out = Q.reduce(s, a);
      if (out.error) return J({ error: out.error, state: pub(s) }, 400);
      this.state = out.state; await this.save(); this.broadcast();
      return J({ ok: true, result: out.result, state: pub(this.state) });
    }
    return new Response('not found', { status: 404 });
  }
  webSocketMessage(ws, msg) { if (msg === 'ping') ws.send('pong'); }
  webSocketClose(ws, code) { try { ws.close(code, 'bye'); } catch (e) {} }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      const stub = env.QUEUE.get(env.QUEUE.idFromName('main'));
      return stub.fetch(req);
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const cache = caches.default;
      const key = new Request(url.origin + '/__asset_index_' + (env.ASSET_VERSION || '1'));
      let res = await cache.match(key);
      if (!res) {
        const r = await fetch(env.ASSET_URL + '?v=' + (env.ASSET_VERSION || '1'), { cf: { cacheTtl: 60 } });
        if (!r.ok) return new Response('تعذر تحميل البرنامج مؤقتاً، حدّث الصفحة بعد لحظات', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        res = new Response(await r.text(), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' } });
        await cache.put(key, res.clone());
      }
      return res;
    }
    return new Response('not found', { status: 404 });
  }
};
