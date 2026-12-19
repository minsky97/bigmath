/*
 * Big Math 아이패드 앱: 기기 안 저장소 (IndexedDB). 화면(app.js)과 서비스 워커(sw.js)가 함께 쓴다.
 *
 *  kv        설정·현재 학습자·관리자 PIN 등 (key → value)
 *  users     학습자 {id, name}
 *  courses   강좌 {id, data(COURSE), files, bytes, importedAt}
 *  progress  [user, course, lecture] → {state, seconds, started_at, updated_at}
 *  daily     [user, day, course, lecture] → {seconds}
 *  events    자동 번호 → {user, course, lecture, at, kind, data}
 *  snaps     리셋 직전 기록 (되돌리기용)
 *
 * 강좌 파일(영상·화면)은 Cache Storage "bm-courses" 에 넣는다.
 */
(function (root) {
  "use strict";
  var NAME = "bigmath-ipad", VERSION = 1, COURSE_CACHE = "bm-courses";
  var _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise(function (resolve, reject) {
      var rq = indexedDB.open(NAME, VERSION);
      rq.onupgradeneeded = function () {
        var d = rq.result;
        d.createObjectStore("kv");
        d.createObjectStore("users", { keyPath: "id" });
        d.createObjectStore("courses", { keyPath: "id" });
        d.createObjectStore("progress", { keyPath: ["user", "course", "lecture"] });
        d.createObjectStore("daily", { keyPath: ["user", "day", "course", "lecture"] });
        d.createObjectStore("events", { keyPath: "id", autoIncrement: true });
        d.createObjectStore("snaps", { keyPath: "id", autoIncrement: true });
      };
      rq.onsuccess = function () {
        _db = rq.result;
        _db.onversionchange = function () { _db.close(); _db = null; };
        resolve(_db);
      };
      rq.onerror = function () { reject(rq.error); };
    });
  }
  function req(r) {
    return new Promise(function (resolve, reject) {
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  // 한 트랜잭션 안에서 fn(stores...) 실행. fn 이 돌려준 값(또는 Promise)이 결과.
  function tx(names, mode, fn) {
    return open().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction(names, mode), out;
        var stores = [].concat(names).map(function (n) { return t.objectStore(n); });
        try { out = fn.apply(null, stores); } catch (e) { reject(e); try { t.abort(); } catch (x) { /* */ } return; }
        t.oncomplete = function () { Promise.resolve(out).then(resolve, reject); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error || new Error("저장 취소")); };
      });
    });
  }
  function get(store, key) { return tx(store, "readonly", function (s) { return req(s.get(key)); }); }
  function put(store, value, key) {
    return tx(store, "readwrite", function (s) { s.put(value, key); });
  }
  function del(store, key) { return tx(store, "readwrite", function (s) { s.delete(key); }); }
  function all(store) { return tx(store, "readonly", function (s) { return req(s.getAll()); }); }

  function kvGet(key, fallback) {
    return get("kv", key).then(function (v) { return v === undefined ? fallback : v; });
  }
  function kvSet(key, value) { return put("kv", value, key); }

  // ------------------------------------------------------------- 기록 계산 (app.py 와 같은 규칙)
  function totalSeconds(st) {
    var n = 0, t = (st && st.time) || {};
    Object.keys(t).forEach(function (k) { if (typeof t[k] === "number") n += t[k]; });
    return Math.round(n);
  }
  function mergeState(old, nw) {
    var out = Object.assign({}, old, nw);
    var t = Object.assign({}, old.time || {});
    Object.keys(nw.time || {}).forEach(function (k) {
      var v = nw.time[k];
      if (typeof v === "number" && v >= 0 && v < 1e7) t[String(k).slice(0, 20)] = Math.max(Math.round(v), Math.round(t[k] || 0));
    });
    out.time = t;
    out.seen = Object.assign({}, old.seen || {}, nw.seen || {});
    ["best", "tries"].forEach(function (k) {
      var vals = [old[k], nw[k]].filter(function (x) { return typeof x === "number"; });
      if (vals.length) out[k] = Math.max.apply(null, vals);
    });
    out.essay = Object.assign({}, old.essay || {}, nw.essay || {});
    return out;
  }
  function lectureSummary(lec, st, passScore) {
    st = st || {};
    var pages = lec.pages || 0, seen = Math.min(Object.keys(st.seen || {}).length, pages);
    var hasQuiz = !!lec.quiz, nEssay = lec.essay || 0;
    var best = typeof st.best === "number" ? st.best : -1, essay = st.essay || {}, grades = [];
    for (var i = 0; i < nEssay; i++) grades.push((essay[i] || essay[String(i)] || {}).grade || "");
    var units = pages + (hasQuiz ? 1 : 0) + (nEssay ? 1 : 0);
    var done = seen + (hasQuiz && best >= passScore ? 1 : 0) + (nEssay && grades.every(Boolean) ? 1 : 0);
    return {
      pages: pages, seen: seen, percent: units ? Math.round(done * 100 / units) : 0,
      best: best >= 0 ? best : null, tries: st.tries || 0, grades: grades,
      seconds: totalSeconds(st), complete: !!st.done,
      started: !!(Object.keys(st.seen || {}).length || Object.keys(st.time || {}).length || st.tries || Object.keys(st.essay || {}).length)
    };
  }
  function builtLectures(c) {
    var out = [];
    ((c.data && c.data.units) || []).forEach(function (u) {
      (u.lectures || []).forEach(function (l) { if (l.built) out.push(Object.assign({ unit: u.title || "" }, l)); });
    });
    return out;
  }
  function courseProgress(userId, c) {
    return tx("progress", "readonly", function (s) {
      return req(s.getAll(IDBKeyRange.bound([userId, c.id, ""], [userId, c.id, "\uffff"])));
    }).then(function (rows) {
      var by = {};
      rows.forEach(function (r) { by[r.lecture] = r; });
      var pass = (c.data && c.data.passScore) || 70;
      var lectures = builtLectures(c).map(function (lec) {
        var r = by[lec.id], s = lectureSummary(lec, r && r.state, pass);
        return Object.assign(s, { id: lec.id, num: lec.num, title: lec.title || "", unit: lec.unit || "",
                                  videoSeconds: lec.seconds || 0, updated: r ? r.updated_at : null });
      });
      var n = lectures.length;
      return {
        lectures: lectures, total: n,
        complete: lectures.filter(function (l) { return l.complete; }).length,
        percent: n ? Math.round(lectures.reduce(function (a, l) { return a + l.percent; }, 0) / n) : 0,
        seconds: lectures.reduce(function (a, l) { return a + l.seconds; }, 0),
        updated: Math.max.apply(null, lectures.map(function (l) { return l.updated || 0; }).concat([0])) || null
      };
    });
  }
  function today(offsetDays) {
    var d = new Date(Date.now() - (offsetDays || 0) * 86400000);
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }
  function dailyFor(userId, fromDay, course) {
    return tx("daily", "readonly", function (s) {
      return req(s.getAll(IDBKeyRange.bound([userId, fromDay], [userId, "\uffff"])));
    }).then(function (rows) {
      return rows.filter(function (r) { return !course || r.course === course; });
    });
  }

  // 플레이어가 보낸 기록 저장 (app.py 의 api_state POST). 결과: {ok} 또는 {ok:false, reset:true}
  function saveState(userId, course, lecture, nw) {
    var t = Math.floor(Date.now() / 1000);
    return tx(["progress", "daily"], "readwrite", function (ps, ds) {
      return req(ps.get([userId, course, lecture])).then(function (row) {
        var old = (row && row.state) || {};
        if (old._gen && nw._gen !== old._gen) return { ok: false, reset: true };
        var st = mergeState(old, nw), total = totalSeconds(st);
        var gained = Math.max(0, total - (row ? row.seconds : 0));
        gained = Math.min(gained, row ? (t - row.updated_at + 5) : 120);
        ps.put({ user: userId, course: course, lecture: lecture, state: st, seconds: total,
                 started_at: row && row.started_at ? row.started_at : t, updated_at: t });
        if (gained > 0) {
          var key = [userId, today(), course, lecture];
          return req(ds.get(key)).then(function (d) {
            ds.put({ user: userId, day: key[1], course: course, lecture: lecture, seconds: (d ? d.seconds : 0) + gained });
            return { ok: true };
          });
        }
        return { ok: true };
      });
    });
  }
  function addEvent(ev) {
    ev.at = Math.floor(Date.now() / 1000);
    return tx("events", "readwrite", function (s) { s.add(ev); });
  }

  // ------------------------------------------------------------- 리셋 (app.py reset_records 와 같은 규칙)
  var EVAL_KEYS = ["best", "tries", "essay", "done"];
  function snapshot(tag) {
    return tx(["progress", "daily", "events", "snaps"], "readwrite", function (p, d, e, sn) {
      return Promise.all([req(p.getAll()), req(d.getAll()), req(e.getAll())]).then(function (r) {
        sn.add({ at: Date.now(), tag: tag, progress: r[0], daily: r[1], events: r[2] });
        return req(sn.getAllKeys()).then(function (keys) {
          keys.slice(0, Math.max(0, keys.length - 10)).forEach(function (k) { sn.delete(k); });   // 10개만 남긴다
        });
      });
    });
  }
  // userIds: 배열, course/lecture: 없으면 전체, what: "time"(학습 시간 + 평가) | "all"(진도까지)
  function resetRecords(userIds, course, lecture, what, tag) {
    function match(r) {
      return userIds.indexOf(r.user) >= 0 && (!course || r.course === course) && (!lecture || r.lecture === lecture);
    }
    return snapshot(tag || "리셋").then(function () {
      return tx(["progress", "daily", "events"], "readwrite", function (p, d, e) {
        return Promise.all([req(p.getAll()), req(d.getAll()), req(e.getAll())]).then(function (r) {
          r[0].filter(match).forEach(function (row) {
            var st = row.state || {}, nw;
            if (what === "time") {
              nw = {};
              Object.keys(st).forEach(function (k) { if (EVAL_KEYS.indexOf(k) < 0) nw[k] = st[k]; });
              Object.assign(nw, { time: {}, best: -1, tries: 0, essay: {}, done: false });
            } else nw = { page: 0 };
            nw._gen = (st._gen || 0) + 1;
            row.state = nw; row.seconds = 0;
            if (what !== "time") { row.started_at = 0; row.updated_at = 0; }
            p.put(row);
          });
          r[1].filter(match).forEach(function (row) { d.delete([row.user, row.day, row.course, row.lecture]); });
          r[2].filter(match).forEach(function (row) { e.delete(row.id); });
        });
      });
    });
  }
  function restoreSnap(id) {
    return get("snaps", id).then(function (snap) {
      if (!snap) throw new Error("되돌릴 기록이 없습니다.");
      return snapshot("되돌리기 직전").then(function () {
        return tx(["progress", "daily", "events"], "readwrite", function (p, d, e) {
          p.clear(); d.clear(); e.clear();
          snap.progress.forEach(function (r) { p.put(r); });
          snap.daily.forEach(function (r) { d.put(r); });
          snap.events.forEach(function (r) { e.put(r); });
        });
      });
    });
  }

  // ------------------------------------------------------------- 백업 파일 (JSON)
  var BACKUP_STORES = ["kv", "users", "progress", "daily", "events"];
  function exportAll() {
    return tx(BACKUP_STORES, "readonly", function () {
      var stores = [].slice.call(arguments);
      return Promise.all(stores.map(function (s, i) {
        if (BACKUP_STORES[i] === "kv") {
          return Promise.all([req(s.getAllKeys()), req(s.getAll())]).then(function (r) {
            return r[0].map(function (k, j) { return [k, r[1][j]]; });
          });
        }
        return req(s.getAll());
      }));
    }).then(function (vals) {
      var out = { app: "bigmath-ipad", version: 1, at: new Date().toISOString() };
      BACKUP_STORES.forEach(function (n, i) { out[n] = vals[i]; });
      return out;
    });
  }
  function importAll(data) {
    if (!data || data.app !== "bigmath-ipad") return Promise.reject(new Error("Big Math 아이패드 백업 파일이 아닙니다."));
    return snapshot("백업 불러오기 직전").then(function () {
      return tx(BACKUP_STORES, "readwrite", function () {
        var stores = [].slice.call(arguments);
        stores.forEach(function (s, i) {
          var n = BACKUP_STORES[i];
          s.clear();
          (data[n] || []).forEach(function (v) { if (n === "kv") s.put(v[1], v[0]); else s.put(v); });
        });
      });
    });
  }

  // 강좌 파일의 Cache Storage 주소 (sw.js 와 app.js 가 같은 규칙을 써야 한다)
  function fileKey(scope, course, path) {
    return scope + "c/" + encodeURIComponent(course) + "/" + path.split("/").map(encodeURIComponent).join("/");
  }

  root.BMDB = {
    fileKey: fileKey,
    COURSE_CACHE: COURSE_CACHE, open: open, tx: tx, req: req, get: get, put: put, del: del, all: all,
    kvGet: kvGet, kvSet: kvSet, totalSeconds: totalSeconds, lectureSummary: lectureSummary,
    builtLectures: builtLectures, courseProgress: courseProgress, today: today, dailyFor: dailyFor,
    saveState: saveState, addEvent: addEvent, resetRecords: resetRecords, snapshot: snapshot,
    restoreSnap: restoreSnap, exportAll: exportAll, importAll: importAll
  };
})(typeof self !== "undefined" ? self : this);
