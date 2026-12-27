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
        var t = { id: now.toString(36) + Math.random().toString(36).slice(2, 7), num: num, label: label, priority: pr, room: r, status: 'waiting', createdAt: now, remote: !!action.remote };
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


/* ===== BloodQ on Cloudflare: Worker + Durable Object (v3: Telegram alerts) ===== */
const Q = globalThis.QCore;
const ROOM_ACTIONS = { next: 1, recall: 1, done: 1, noshow: 1, pause: 1, callId: 1 };
const ADMIN_ACTIONS = { settings: 1, reset: 1 };
const OFF = 108e5; // UTC+3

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
function rnd(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, (x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join(''); }
function saTime(t) {
  const d = new Date(t + OFF); let h = d.getUTCHours(); const m = String(d.getUTCMinutes()).padStart(2, '0');
  const ap = h < 12 ? 'ص' : 'م'; h = h % 12 || 12; return h + ':' + m + ' ' + ap;
}
function esc(x) { return String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function evalQueue(s, now) {
  const st = s.settings;
  const waiting = Q.allWaiting(s); const n = waiting.length;
  const rooms = Q.openRooms(s).length;
  let serv = [];
  s.tickets.forEach(function (t) { if (t.status === 'done' && t.doneAt && t.calledAt) { const d = (t.doneAt - t.calledAt) / 60000; if (d > 0.3 && d < 60) serv.push(d); } });
  serv = serv.slice(-30);
  const avg = serv.length >= 5 ? serv.reduce(function (a, b) { return a + b; }, 0) / serv.length : (+st.avgServiceMin || 4);
  const eta = n === 0 ? 0 : rooms === 0 ? 999 : Math.ceil(n / rooms) * avg;
  const longest = n ? Math.round((now - Math.min.apply(null, waiting.map(function (t) { return t.createdAt; }))) / 60000) : 0;
  const warn = +st.alertWarn || 30, crit = +st.alertCrit || 60;
  const level = eta >= crit ? 2 : eta >= warn ? 1 : 0;
  const need = n ? Math.ceil((n * avg) / warn) : 0;
  const suggest = Math.max(0, Math.min(st.roomCount, need) - rooms);
  const closed = st.roomCount - Q.openRooms(s, true).length;
  return { n: n, rooms: rooms, total: st.roomCount, avg: avg, eta: eta, longest: longest, level: level, suggest: suggest, closed: closed, warn: warn, crit: crit };
}
function statusText(s, e, now, kind) {
  const head = {
    up2: '🔴 <b>تنبيه حرج — صالة انتظار سحب الدم</b>',
    up1: '🟠 <b>تنبيه — ازدحام في صالة انتظار سحب الدم</b>',
    upd2: '🔴 <b>تحديث (حرج) — صالة انتظار سحب الدم</b>',
    upd1: '🟠 <b>تحديث — صالة انتظار سحب الدم</b>',
    down1: '🟠 <b>تحسّن الوضع — ما زال يحتاج متابعة</b>',
    ok: '✅ <b>تم تدارك الوضع — صالة انتظار سحب الدم</b>',
    status: '📊 <b>حالة صالة انتظار سحب الدم</b>',
    test: '🧪 <b>رسالة تجريبية — نظام تنبيهات سحب الدم</b>'
  }[kind];
  const lv = e.level === 2 ? '🔴 حرج' : e.level === 1 ? '🟠 مرتفع' : '🟢 طبيعي';
  let t = head + '\n\n';
  t += '👥 المنتظرون في الصالة: <b>' + e.n + '</b>\n';
  t += '🚪 الغرف العاملة: <b>' + e.rooms + '</b> من ' + e.total + '\n';
  t += '⏱️ الانتظار المتوقع: <b>' + (e.eta >= 999 ? 'لا توجد غرف عاملة!' : 'حوالي ' + Math.round(e.eta) + ' دقيقة') + '</b>\n';
  if (e.n) t += '⌛ أطول انتظار حالي: <b>' + e.longest + ' دقيقة</b>\n';
  t += '🩸 متوسط مدة السحب اليوم: ' + e.avg.toFixed(1) + ' دقيقة\n';
  t += '📍 المستوى: ' + lv + '\n';
  if (e.level > 0 && e.suggest > 0) t += '\n💡 <b>المقترح:</b> فتح ' + (e.suggest === 1 ? 'غرفة إضافية' : e.suggest === 2 ? 'غرفتين إضافيتين' : e.suggest + ' غرف إضافية') + (e.closed ? ' (المغلقة حالياً: ' + e.closed + ')' : '') + '\n';
  if (e.level > 0 && e.suggest > 0 && e.closed === 0) t += '⚠️ كل الغرف مفتوحة — يُقترح دعم الكادر أو تسريع الخدمة\n';
  t += '\n🕒 ' + saTime(now) + ' • ' + esc(s.settings.dept);
  return t;
}

export class Queue {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.state = null; this.sec = null; this.lastIssue = 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  async load() {
    if (this.state) return this.state;
    let s = await this.ctx.storage.get('state');
    if (!s) { s = Q.freshState(Q.defaultSettings(), Date.now()); s.settings.pin = String(this.env.ADMIN_PIN || '1234'); }
    const out = Q.reduce(s, { type: 'noop' });
    this.state = out.state;
    const pv = String(this.env.PIN_VERSION || '1');
    if (this.state.settings._pv !== pv) { if (this.env.ADMIN_PIN) this.state.settings.pin = String(this.env.ADMIN_PIN); this.state.settings.priorityEnabled = false; this.state.settings._pv = pv; await this.save(); }
    const st = this.state.settings;
    if (st.alertEnabled === undefined) { st.alertEnabled = true; st.alertWarn = 30; st.alertCrit = 60; st.alertEvery = 15; st.alertEveryCrit = 10; }
    this.sec = (await this.ctx.storage.get('sec')) || { token: '', bot: '', hookSecret: '', recipients: [], codes: {}, alert: { level: 0 } };
    return this.state;
  }
  async save() { await this.ctx.storage.put('state', this.state); }
  async saveSec() { await this.ctx.storage.put('sec', this.sec); }
  broadcast() {
    const msg = JSON.stringify(pub(this.state));
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(msg); } catch (e) {} }
  }
  async ensureDay() {
    const out = Q.reduce(this.state, { type: 'noop' });
    if (out.state.day !== this.state.day) { this.state = out.state; await this.save(); this.broadcast(); this.sec.alert = { level: 0 }; await this.saveSec(); }
  }
  async scheduleNext() {
    const now = Date.now();
    let next = (Math.floor((now + OFF) / 864e5) + 1) * 864e5 - OFF + 5000;
    if (Q.allWaiting(this.state).length || (this.sec.alert && this.sec.alert.level > 0)) next = Math.min(next, now + 60000);
    const cur = await this.ctx.storage.getAlarm();
    if (!cur || cur > next || cur <= now) await this.ctx.storage.setAlarm(next);
  }
  async alarm() {
    await this.load(); await this.ensureDay();
    try { await this.checkAlert(Date.now()); } catch (e) {}
    await this.scheduleNext();
  }
  /* ---------- Telegram ---------- */
  tgApi() { return (this.env.TG_API || 'https://api.telegram.org') + '/bot' + this.sec.token + '/'; }
  async tg(method, body) {
    const r = await fetch(this.tgApi() + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return r.json().catch(function () { return { ok: false }; });
  }
  async sendAll(text) {
    if (!this.sec.token) return 0;
    const res = await Promise.all(this.sec.recipients.map((r) => this.tg('sendMessage', { chat_id: r.chatId, text: text, parse_mode: 'HTML', disable_web_page_preview: true }).catch(function () { return { ok: false }; })));
    return res.filter(function (x) { return x && x.ok; }).length;
  }
  async checkAlert(now) {
    const s = this.state, st = s.settings, sec = this.sec;
    if (!st.alertEnabled || !sec.token || !sec.recipients.length) return;
    const a = sec.alert || { level: 0 };
    const e = evalQueue(s, now);
    let lvl = e.level;
    if (a.level > 0 && lvl === 0 && e.n > 0 && e.eta >= e.warn * 0.85) lvl = 1;
    let kind = null;
    if (lvl !== a.level) {
      kind = lvl > a.level ? 'up' + lvl : lvl === 0 ? 'ok' : 'down1';
      sec.alert = { level: lvl, since: now, lastSent: now };
    } else if (lvl > 0) {
      const every = (lvl === 2 ? +st.alertEveryCrit || 10 : +st.alertEvery || 15) * 60000;
      if (now - (a.lastSent || 0) >= every) { kind = 'upd' + lvl; a.lastSent = now; sec.alert = a; }
    }
    if (kind) { e.level = lvl; await this.sendAll(statusText(s, e, now, kind)); await this.saveSec(); }
  }
  async tgHook(req) {
    if (!this.sec.hookSecret || req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== this.sec.hookSecret) return new Response('no', { status: 403 });
    const u = await req.json().catch(function () { return {}; });
    const m = u.message || {}; const chat = m.chat && m.chat.id; const text = String(m.text || '').trim();
    if (!chat || !this.sec.token) return J({ ok: true });
    const sec = this.sec; const isRec = sec.recipients.some(function (r) { return r.chatId === chat; });
    const reply = (t) => this.tg('sendMessage', { chat_id: chat, text: t, parse_mode: 'HTML' });
    const PRIV = 'هذا البوت خاص بقسم سحب الدم، ويتطلب رابط دعوة من مشرف النظام.';
    if (text.indexOf('/start') === 0) {
      const code = text.split(/\s+/)[1] || '';
      const c = sec.codes[code];
      if (c && c.exp > Date.now()) {
        delete sec.codes[code];
        if (!isRec) sec.recipients.push({ chatId: chat, name: c.name, tg: (m.from && (m.from.first_name || m.from.username)) || '', at: Date.now() });
        await this.saveSec();
        await reply('✅ أهلاً <b>' + esc(c.name) + '</b>\nتم تسجيلك في تنبيهات صالة انتظار سحب الدم.\nسيصلك إشعار تلقائي عند ارتفاع الانتظار، مع تحديثات حتى يتم تدارك الوضع.\n\nللاستعلام عن الوضع في أي وقت أرسل: /status');
        await reply(statusText(this.state, evalQueue(this.state, Date.now()), Date.now(), 'status'));
      } else if (isRec) await reply('أنت مسجّل مسبقاً ✅ — أرسل /status لمعرفة الوضع.');
      else await reply(PRIV);
      return J({ ok: true });
    }
    if (!isRec) { await reply(PRIV); return J({ ok: true }); }
    if (text === '/status' || text.indexOf('الحالة') > -1 || text.indexOf('الوضع') > -1) { await reply(statusText(this.state, evalQueue(this.state, Date.now()), Date.now(), 'status')); return J({ ok: true }); }
    if (text === '/stop') { sec.recipients = sec.recipients.filter(function (r) { return r.chatId !== chat; }); await this.saveSec(); await reply('تم إيقاف التنبيهات لك. للعودة اطلب رابط دعوة جديد من المشرف.'); return J({ ok: true }); }
    await reply('الأوامر المتاحة:\n/status — حالة صالة الانتظار الآن\n/stop — إيقاف التنبيهات');
    return J({ ok: true });
  }
  async tgAdmin(p, b, origin) {
    const sec = this.sec;
    const info = () => ({ ok: true, bot: sec.bot, connected: !!sec.token, recipients: sec.recipients.map(function (r) { return { chatId: r.chatId, name: r.name, tg: r.tg, at: r.at }; }), invites: Object.keys(sec.codes).filter(function (k) { return sec.codes[k].exp > Date.now(); }).map(function (k) { return { name: sec.codes[k].name, link: 'https://t.me/' + sec.bot + '?start=' + k, exp: sec.codes[k].exp }; }), level: (sec.alert || {}).level || 0, eval: evalQueue(this.state, Date.now()) });
    if (p === '/api/tg/info') return J(info());
    if (p === '/api/tg/config') {
      const token = String(b.token || '').trim();
      if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) return J({ error: 'صيغة رمز البوت غير صحيحة' }, 400);
      const old = sec.token; sec.token = token;
      const me = await this.tg('getMe', {}).catch(function () { return {}; });
      if (!me || !me.ok) { sec.token = old; return J({ error: 'رمز البوت غير صحيح أو تعذر الاتصال بتيليجرام' }, 400); }
      sec.bot = me.result.username; sec.hookSecret = rnd(32);
      const wh = await this.tg('setWebhook', { url: origin + '/api/tg/hook', secret_token: sec.hookSecret, allowed_updates: ['message'], drop_pending_updates: true });
      if (!wh || !wh.ok) { await this.saveSec(); return J({ error: 'تم التحقق من البوت لكن تعذر ربطه بالنظام' }, 400); }
      await this.saveSec(); return J(info());
    }
    if (!sec.token) return J({ error: 'اربط البوت أولاً' }, 400);
    if (p === '/api/tg/invite') {
      const name = String(b.name || '').trim().slice(0, 60);
      if (!name) return J({ error: 'اكتب اسم المسؤول' }, 400);
      const code = rnd(12); sec.codes[code] = { name: name, exp: Date.now() + 72 * 3600e3 };
      await this.saveSec(); return J(Object.assign(info(), { link: 'https://t.me/' + sec.bot + '?start=' + code }));
    }
    if (p === '/api/tg/remove') { sec.recipients = sec.recipients.filter(function (r) { return String(r.chatId) !== String(b.chatId); }); await this.saveSec(); return J(info()); }
    if (p === '/api/tg/cancel') { Object.keys(sec.codes).forEach(function (k) { if (sec.codes[k].name === b.name) delete sec.codes[k]; }); await this.saveSec(); return J(info()); }
    if (p === '/api/tg/test') { const n = await this.sendAll(statusText(this.state, evalQueue(this.state, Date.now()), Date.now(), 'test')); return J(Object.assign(info(), { sent: n })); }
    if (p === '/api/tg/status') { const n = await this.sendAll(statusText(this.state, evalQueue(this.state, Date.now()), Date.now(), 'status')); return J(Object.assign(info(), { sent: n })); }
    return J({ error: 'not found' }, 404);
  }
  async fetch(req) {
    const url = new URL(req.url); const p = url.pathname;
    await this.load(); await this.ensureDay();
    if (!this.alarmSet) { this.alarmSet = true; await this.scheduleNext(); }
    const s = this.state;
    if (p === '/api/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const pair = new WebSocketPair();
      const q = url.searchParams.get('role'); const role = q === 'display' || q === 'station' ? q : 'client';
      this.ctx.acceptWebSocket(pair[1], [role]);
      pair[1].send(JSON.stringify(pub(s)));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (p === '/api/state') return J(pub(s));
    if (p === '/api/presence') { if (req.method === 'POST' && url.searchParams.has('station')) this.stBeat = Date.now(); return J({ display: this.ctx.getWebSockets('display').length > 0, station: this.ctx.getWebSockets('station').length || (Date.now() - (this.stBeat || 0) < 15000 ? 1 : 0) }); }
    if (p === '/api/tg/hook' && req.method === 'POST') return this.tgHook(req);
    if (p.indexOf('/api/tg/') === 0 && req.method === 'POST') {
      const b = await req.json().catch(function () { return {}; });
      if (Q.normPin(b.pin) !== Q.normPin(s.settings.pin)) return J({ error: 'الرقم السري غير صحيح', auth: 'admin' }, 401);
      return this.tgAdmin(p, b, url.origin);
    }
    if (p === '/api/auth' && req.method === 'POST') {
      const b = await req.json().catch(function () { return {}; });
      return J({ admin: b.pin != null && Q.normPin(b.pin) === Q.normPin(s.settings.pin), room: b.roomKey != null && validRoom(s, b.room, b.roomKey) });
    }
    if (p === '/api/action' && req.method === 'POST') {
      const a = await req.json().catch(function () { return null; });
      if (!a || typeof a.type !== 'string') return J({ error: 'طلب غير صالح' }, 400);
      if (ROOM_ACTIONS[a.type] && !validRoom(s, a.room, a.key)) return J({ error: 'رمز الغرفة غير صحيح', auth: 'room', state: pub(s) }, 401);
      if (ADMIN_ACTIONS[a.type] && Q.normPin(a.pin) !== Q.normPin(s.settings.pin)) return J({ error: 'الرقم السري غير صحيح', auth: 'admin', state: pub(s) }, 401);
      if (a.type === 'issue') { const now = Date.now(); if (now - this.lastIssue < 250) return J({ error: 'لحظة من فضلك… حاول مرة ثانية', state: pub(s) }, 429); this.lastIssue = now; a.priority = false; }
      if (a.type === 'settings' && a.settings) { const ns = a.settings; if (!ns.pin) delete ns.pin; else ns.pin = Q.normPin(ns.pin); delete ns.roomKey; ns.priorityEnabled = false; }
      const out = Q.reduce(s, a);
      if (out.error) return J({ error: out.error, state: pub(s) }, 400);
      this.state = out.state; await this.save(); this.broadcast();
      if (a.type === 'reset') { this.sec.alert = { level: 0 }; await this.saveSec(); }
      try { await this.checkAlert(Date.now()); } catch (e) {}
      await this.scheduleNext();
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
    if (url.pathname.startsWith('/api/')) return env.QUEUE.get(env.QUEUE.idFromName('main')).fetch(req);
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
