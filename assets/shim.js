// Inlocuieste API-urile chrome.* folosite de extensie. __ROLE__ = "ui" | "bg"
var chrome = (function () {
  var N = window.GrgNative, K = "__KEY__", ROLE = "__ROLE__";
  var seq = 0, pending = {}, listeners = [], alarmListeners = [], clickListeners = [], installed = [], alarms = {};
  function event(list) { return { addListener: function (f) { list.push(f); } }; }
  function send(msg) {
    return new Promise(function (resolve, reject) {
      var id = ++seq; pending[id] = { resolve: resolve, reject: reject };
      N.send(K, ROLE, id, JSON.stringify(msg));
    });
  }
  window.__grgResolve = function (id, json, error) {
    var p = pending[id]; if (!p) return; delete pending[id];
    if (error) p.reject(new Error(error)); else p.resolve(json === null ? undefined : JSON.parse(json));
  };
  window.__grgDeliver = function (id, json, url) {
    var done = false, async_ = false;
    function reply(r) { if (done) return; done = true; N.reply(K, ROLE, id, r === undefined ? "null" : JSON.stringify(r)); }
    var msg = JSON.parse(json);
    listeners.forEach(function (f) {
      try { if (f(msg, { url: url, tab: { id: 1, url: url } }, reply) === true) async_ = true; }
      catch (e) { console.error(e); }
    });
    if (!async_) reply();
  };
  function clearAlarm(name) { var a = alarms[name]; if (a) { clearTimeout(a.timer); delete alarms[name]; } }
  var api = {
    runtime: {
      id: "grg-android",
      getManifest: function () { return { version: "__VERSION__" }; },
      sendMessage: send,
      onMessage: event(listeners), onInstalled: event(installed), onStartup: event([])
    },
    storage: { local: {
      get: function (keys) {
        var out = {}, names, defs = {};
        if (typeof keys === "string") names = [keys];
        else if (Array.isArray(keys)) names = keys;
        else { defs = keys || {}; names = Object.keys(defs); }
        names.forEach(function (n) {
          var raw = N.load(K, n);
          if (typeof raw === "string" && raw !== "") out[n] = JSON.parse(raw);
          else if (n in defs) out[n] = defs[n];
        });
        return Promise.resolve(out);
      },
      set: function (obj) {
        Object.keys(obj).forEach(function (n) { if (obj[n] !== undefined) N.save(K, n, JSON.stringify(obj[n])); });
        return Promise.resolve();
      }
    } },
    alarms: {
      create: function (name, info) {
        clearAlarm(name);
        var when = info.when || Date.now() + (info.delayInMinutes || 0) * 60000;
        alarms[name] = { scheduledTime: when, timer: setTimeout(function () {
          delete alarms[name];
          alarmListeners.forEach(function (f) { f({ name: name, scheduledTime: when }); });
        }, Math.max(0, when - Date.now())) };
      },
      clear: function (name) { clearAlarm(name); return Promise.resolve(true); },
      get: function (name, cb) {
        var a = alarms[name] ? { name: name, scheduledTime: alarms[name].scheduledTime } : undefined;
        if (cb) cb(a); return Promise.resolve(a);
      },
      onAlarm: event(alarmListeners)
    },
    tabs: {
      query: function () { var u = N.pageUrl(K); return Promise.resolve(u ? [{ id: 1, url: u }] : []); },
      sendMessage: function (tabId, msg) { return send(msg); }
    },
    action: { onClicked: event(clickListeners) },
    // User-Agent-ul pentru API-ul mobil este setat nativ, in MainActivity.
    declarativeNetRequest: { updateDynamicRules: function () { return Promise.resolve(); } }
  };
  window.__grgClick = function () { clickListeners.forEach(function (f) { f({ id: 1, url: N.pageUrl(K) }); }); };
  window.__grgStart = function () { installed.forEach(function (f) { f(); }); };
  if (ROLE === "bg") {
    var tseq = 0, tfns = {};
    window.setTimeout = function (f, d) {
      var id = ++tseq, args = [].slice.call(arguments, 2);
      tfns[id] = function () { f.apply(null, args); }; N.timer(K, id, Number(d) || 0); return id;
    };
    window.clearTimeout = function (id) { delete tfns[id]; N.cancel(K, id); };
    window.__grgTimer = function (id) { var f = tfns[id]; delete tfns[id]; if (f) f(); };
    var fseq = 0, fpending = {};
    window.fetch = function (url, o) {
      o = o || {};
      return new Promise(function (resolve, reject) {
        var id = ++fseq; fpending[id] = { resolve: resolve, reject: reject };
        N.fetch(K, id, String(url), o.method || "GET", JSON.stringify(o.headers || {}), String(o.body == null ? "" : o.body));
      });
    };
    window.__grgFetched = function (id, status, body, error) {
      var p = fpending[id]; if (!p) return; delete fpending[id];
      if (error) return p.reject(new Error(error));
      p.resolve({ status: status, ok: status >= 200 && status < 300,
        text: function () { return Promise.resolve(body); },
        json: function () { return new Promise(function (r) { r(JSON.parse(body)); }); } });
    };
  }
  return api;
})();
