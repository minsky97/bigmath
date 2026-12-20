/*
 * Big Math 아이패드 앱 서비스 워커.
 * PC 의 LMS 서버(app.py)가 하던 일을 기기 안에서 대신한다. 그래서 강좌 플레이어(player.js)를 고치지 않고 쓴다.
 *   <앱>/c/<강좌>/...   강좌 파일 → Cache Storage 에서 꺼내 준다 (영상은 Range 요청 지원)
 *   /api/state, /api/progress, /api/event, /api/grade → 기기 안 저장소(IndexedDB)와 채점 API
 *   앱 화면 파일 → 처음 열 때 저장해 두고, 인터넷이 없어도 열린다
 */
importScripts("db.js", "grade.js");

var VERSION = "bm-app-2026-12-20-2";            // 앱 파일을 고치면 이 값을 바꾼다 → 아이패드가 새 버전을 받는다
var SHELL = ["./", "index.html", "app.css", "app.js", "db.js", "grade.js", "zip.js",
             "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "player.js"];
var SCOPE = self.registration.scope;              // 예: https://…/ipad/

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return /^bm-app-/.test(k) && k !== VERSION; })
                           .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

var TYPES = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
              json: "application/json; charset=utf-8", mp4: "video/mp4", jpg: "image/jpeg", jpeg: "image/jpeg",
              png: "image/png", svg: "image/svg+xml", webp: "image/webp", mp3: "audio/mpeg", wav: "audio/wav",
              m4a: "audio/mp4", vtt: "text/vtt; charset=utf-8", woff2: "font/woff2", txt: "text/plain; charset=utf-8" };
function typeOf(path) { return TYPES[(path.split(".").pop() || "").toLowerCase()] || "application/octet-stream"; }

function json(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
function notFound(msg) {
  return new Response("<meta charset=utf-8><p style='font:16px sans-serif;padding:2rem'>" + (msg || "없는 파일입니다.") +
                      " <a href='" + SCOPE + "'>앱 처음 화면으로</a></p>", { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

self.addEventListener("fetch", function (e) {
  var url = new URL(e.request.url);
  if (url.origin !== location.origin) return;                         // 채점 API 등 바깥 요청은 그대로
  if (/^\/api\/(state|progress|event|grade)$/.test(url.pathname)) { e.respondWith(api(e.request, url)); return; }
  if (url.href.indexOf(SCOPE + "c/") === 0) { e.respondWith(content(e.request, url)); return; }
  if (e.request.method !== "GET" || url.href.indexOf(SCOPE) !== 0) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
    return hit || fetch(e.request).catch(function () { return caches.match(SCOPE + "index.html"); });
  }));
});

// ------------------------------------------------------------------ 강좌 파일
function content(request, url) {
  var rest = decodeURIComponent(url.href.slice((SCOPE + "c/").length).split(/[?#]/)[0]);
  var parts = rest.split("/"), course = parts.shift(), path = parts.join("/");
  if (!course || parts.some(function (p) { return p.charAt(0) === "_" || p.charAt(0) === "." || p === ".."; }))
    return Promise.resolve(notFound());
  if (!path || path.slice(-1) === "/") {
    if (!path && url.pathname.slice(-1) !== "/") return Promise.resolve(Response.redirect(url.href.split(/[?#]/)[0] + "/", 302));
    path += "index.html";
  }
  if (path === "course-data.js") return courseData(course);
  // 강의 플레이어는 앱에 들어 있는 최신판을 쓴다: 앱만 업데이트하면 강좌 zip 을 다시 넣지 않아도 고친 플레이어가 적용된다
  if (/^L\d{1,3}\/assets\/player\.js$/.test(path))
    return caches.match(SCOPE + "player.js").then(function (hit) {
      return hit ? withType(hit, path) : caches.open(BMDB.COURSE_CACHE).then(function (c) { return c.match(BMDB.fileKey(SCOPE, course, path)); })
        .then(function (own) { return own ? withType(own, path) : notFound(); });
    });           // 강의를 더 넣으면 목록이 저절로 늘도록 저장소에서 만든다
  var key = BMDB.fileKey(SCOPE, course, path);
  return caches.open(BMDB.COURSE_CACHE).then(function (c) { return c.match(key); }).then(function (hit) {
    if (!hit) {
      if (!/\.[a-z0-9]+$/i.test(path)) return Response.redirect(url.href.split(/[?#]/)[0] + "/", 302);   // 폴더 이름만 쓴 경우
      return notFound("강좌 파일이 없습니다: " + course + "/" + path);
    }
    var range = request.headers.get("Range");
    return range ? partial(hit, range, path) : withType(hit, path);
  });
}
function withType(resp, path) {
  return resp.blob().then(function (b) {
    return new Response(b, { status: 200, headers: { "Content-Type": typeOf(path), "Content-Length": String(b.size),
                                                      "Accept-Ranges": "bytes", "Cache-Control": "no-cache" } });
  });
}
function partial(resp, range, path) {        // 동영상: 사파리는 Range 요청에 206 응답을 받아야 재생한다
  return resp.blob().then(function (b) {
    var m = /bytes=(\d*)-(\d*)/.exec(range), size = b.size, start, end;
    if (!m) return withType(new Response(b), path);
    if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
    if (start >= size || start > end)
      return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
    return new Response(b.slice(start, end + 1, typeOf(path)), { status: 206, headers: {
      "Content-Type": typeOf(path), "Content-Length": String(end - start + 1),
      "Content-Range": "bytes " + start + "-" + end + "/" + size, "Accept-Ranges": "bytes" } });
  });
}
function courseData(course) {
  return BMDB.get("courses", course).then(function (c) {
    if (!c) return notFound();
    return new Response("window.COURSE = " + JSON.stringify(c.data, null, 1) + ";\n",
                        { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" } });
  });
}

// ------------------------------------------------------------------ /api (app.py 와 같은 응답)
function body(request) { return request.json().catch(function () { return {}; }); }
function lectureOk(course, lecture) {
  if (typeof course !== "string" || !/^L\d{1,3}$/.test(String(lecture))) return Promise.resolve(false);
  return BMDB.get("courses", course).then(function (c) {
    return !!c && BMDB.builtLectures(c).some(function (l) { return l.id === lecture; });
  });
}
function api(request, url) {
  var name = url.pathname.split("/").pop();
  return BMDB.kvGet("current", null).then(function (uid) {
    if (!uid) return json({ ok: false, error: "학습자를 먼저 고르세요." }, 401);
    return BMDB.get("users", uid).then(function (u) {
      if (!u) return json({ ok: false, error: "학습자를 먼저 고르세요." }, 401);
      if (name === "progress") return progress(u, url);
      if (name === "state" && request.method === "GET") return stateGet(u, url);
      if (request.method !== "POST") return json({ ok: false }, 405);
      return body(request).then(function (b) {
        if (name === "state") return statePost(u, b);
        if (name === "event") return eventPost(u, b);
        return gradePost(u, b);
      });
    });
  }).catch(function (e) { return json({ ok: false, error: String(e && e.message || e) }, 500); });
}
function stateGet(u, url) {
  var course = url.searchParams.get("course"), lecture = url.searchParams.get("lecture");
  return lectureOk(course, lecture).then(function (ok) {
    if (!ok) return json({ ok: false, error: "없는 강의입니다." }, 404);
    return BMDB.get("progress", [u.id, course, lecture]).then(function (row) {
      var st = row && row.state && Object.keys(row.state).length ? row.state : null;
      return json({ ok: true, state: st, csrf: "ipad", name: u.name });
    });
  });
}
function statePost(u, b) {
  return lectureOk(b.course, b.lecture).then(function (ok) {
    if (!ok) return json({ ok: false, error: "없는 강의입니다." }, 404);
    if (!b.state || typeof b.state !== "object" || JSON.stringify(b.state).length > 200000)
      return json({ ok: false, error: "잘못된 요청입니다." }, 400);
    return BMDB.saveState(u.id, b.course, b.lecture, b.state).then(function (r) {
      return r.ok ? json({ ok: true }) : json({ ok: false, reset: true, error: "기록이 초기화되었습니다. 페이지를 새로고침해 주세요." }, 409);
    });
  });
}
function progress(u, url) {
  var course = url.searchParams.get("course");
  return BMDB.get("courses", course).then(function (c) {
    if (!c) return json({ ok: false }, 404);
    return BMDB.tx("progress", "readonly", function (s) {
      return BMDB.req(s.getAll(IDBKeyRange.bound([u.id, course, ""], [u.id, course, "\uffff"])));
    }).then(function (rows) {
      var lectures = {};
      rows.forEach(function (r) { lectures[r.lecture] = r.state || {}; });
      return json({ ok: true, name: u.name, home: SCOPE, lectures: lectures });
    });
  });
}
function eventPost(u, b) {
  return lectureOk(b.course, b.lecture).then(function (ok) {
    if (!ok || b.kind !== "quiz") return json({ ok: false }, 400);
    var items = (Array.isArray(b.items) ? b.items : []).slice(0, 50).filter(function (i) { return i && typeof i === "object"; })
      .map(function (i) { return { q: String(i.q || "").slice(0, 600), chosen: String(i.chosen || "").slice(0, 300),
                                   answer: String(i.answer || "").slice(0, 300), ok: !!i.ok }; });
    var score = typeof b.score === "number" ? Math.max(0, Math.min(100, Math.round(b.score))) : 0;
    return BMDB.addEvent({ user: u.id, course: b.course, lecture: b.lecture, kind: "quiz", data: { score: score, items: items } })
      .then(function () { return json({ ok: true }); });
  });
}
function gradePost(u, b) {
  var answer = String(b.answer || "").trim(), index = b.question;
  return lectureOk(b.course, b.lecture).then(function (ok) {
    if (!ok || typeof index !== "number") return json({ error: "이 강의의 채점 자료가 없습니다." }, 404);
    if (!answer) return json({ error: "답을 입력해 주세요." }, 400);
    if (answer.length > 1500) return json({ error: "답이 너무 깁니다. 1500자 이내로 써 주세요." }, 400);
    var key = BMDB.fileKey(SCOPE, b.course, "_grading/" + b.lecture + ".json");
    return caches.open(BMDB.COURSE_CACHE).then(function (c) { return c.match(key); }).then(function (hit) {
      if (!hit) return json({ error: "이 강의의 채점 자료가 없습니다." }, 404);
      return hit.json().then(function (data) {
        var item = (data.questions || [])[index];
        if (!item) return json({ error: "없는 문제입니다." }, 400);
        return BMDB.kvGet("settings", {}).then(function (settings) {
          return BMGrade.grade(settings, item, answer).then(function (r) {
            return BMDB.addEvent({ user: u.id, course: b.course, lecture: b.lecture, kind: "essay",
                                   data: { index: index, question: item.question, answer: answer, grade: r.grade, feedback: r.feedback, by: r.by } })
              .then(function () { return json({ grade: r.grade, feedback: r.feedback, model_answer: item.model_answer }); });
          }, function (e) {
            return BMDB.kvSet("lastGradeError", { at: Date.now(), msg: String(e.message || e).slice(0, 300) }).then(function () {
              var offline = /인터넷/.test(e.message);
              return json({ error: offline ? "인터넷에 연결되면 다시 전송해 주세요. 쓴 답은 그대로 있어요." : "지금은 채점할 수 없어요. 잠시 뒤에 다시 시도해 주세요." }, 502);
            });
          });
        });
      });
    });
  });
}
