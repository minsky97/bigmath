/*
 * Big Math 아이패드 앱 화면.
 * 학습자: 강좌 보기, 학습 시간 보기. 관리자(PIN): 학습 현황, 강좌 추가, 기록 리셋, 채점 설정, 백업.
 * 강좌는 zip 으로 넣는다: 강좌 폴더 전체, 또는 새 강의 폴더만 넣어도 같은 강좌에 합쳐진다.
 */
(function () {
  "use strict";
  var SCOPE = new URL("./", location.href).href;
  var view = document.getElementById("view");
  var state = { admin: sessionStorage.getItem("bm-admin") === "1" };

  /* ------------------------------------------------------------ 도우미 */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function dur(sec) {
    sec = Math.round(sec || 0);
    var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60;
    return h ? h + "시간 " + m + "분" : m ? m + "분" : sec ? sec + "초" : "0분";
  }
  function dt(ts) {
    if (!ts) return "-";
    var d = new Date(ts * 1000);
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + d.getHours() + ":" + ("0" + d.getMinutes()).slice(-2);
  }
  function mb(n) { return n >= 1e9 ? (n / 1e9).toFixed(1) + "GB" : (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + "MB"; }
  function $(sel) { return view.querySelector(sel); }
  function flash(msg, kind) {
    var f = document.createElement("div");
    f.className = "flash flash--" + (kind || "ok");
    f.textContent = msg;
    view.insertBefore(f, view.firstChild);
    window.scrollTo(0, 0);
  }
  function sha(text) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function (b) {
      return Array.from(new Uint8Array(b)).map(function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    });
  }
  function uid() { return "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function courseUrl(id, rest) { return SCOPE + "c/" + encodeURIComponent(id) + "/" + (rest || ""); }
  function users() { return BMDB.all("users").then(function (u) { return u.sort(function (a, b) { return a.created - b.created; }); }); }
  function courses() { return BMDB.all("courses").then(function (c) { return c.sort(function (a, b) { return a.importedAt - b.importedAt; }); }); }
  function currentUser() {
    return BMDB.kvGet("current", null).then(function (id) { return id ? BMDB.get("users", id) : null; });
  }
  function bar(p) { return '<div class="bar ' + (p === 100 ? "bar--ok" : "") + '"><i style="width:' + p + '%"></i></div>'; }

  /* ------------------------------------------------------------ 서비스 워커 */
  var swReady = ("serviceWorker" in navigator)
    ? navigator.serviceWorker.register("sw.js").then(function () { return navigator.serviceWorker.ready; })
    : Promise.reject(new Error("no sw"));
  // 새 버전을 받으면 알려 준다 (처음 설치 때는 알리지 않는다)
  if ("serviceWorker" in navigator) {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (!hadController) { hadController = true; return; }
      var bar = document.createElement("div");
      bar.className = "flash flash--ok update-bar";
      bar.innerHTML = '새 버전을 받았습니다. <button class="btn btn--sm">지금 적용</button>';
      bar.querySelector("button").onclick = function () { location.reload(); };
      document.body.insertBefore(bar, document.body.firstChild);
    });
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () { /* */ });

  /* ------------------------------------------------------------ 머리글 */
  function header(u, first) {
    var nav = document.getElementById("nav"), who = document.getElementById("who");
    var here = location.hash || "#/";
    function a(h, t) { return '<a href="' + h + '"' + (here.indexOf(h) === 0 && (h !== "#/" || here === "#/") ? ' class="on"' : "") + ">" + t + "</a>"; }
    nav.innerHTML = u ? a("#/", "내 강좌") : "";
    if (state.admin) nav.innerHTML += a("#/admin", "관리자");
    if (first) { who.innerHTML = ""; return; }
    who.innerHTML = (u ? "<span>" + esc(u.name) + "님</span>" : "") +
      '<a class="btn btn--ghost btn--sm" href="#/who">학습자 바꾸기</a>' +
      (state.admin ? '<button class="btn btn--ghost btn--sm" id="lock">관리자 잠금</button>'
                   : '<a class="btn btn--ghost btn--sm" href="#/admin">관리자</a>');
    var lock = document.getElementById("lock");
    if (lock) lock.onclick = function () { state.admin = false; sessionStorage.removeItem("bm-admin"); location.hash = "#/"; };
  }

  /* ------------------------------------------------------------ 라우터 */
  function route() {
    var h = (location.hash || "#/").slice(1), parts = h.split("/").filter(Boolean).map(decodeURIComponent);
    Promise.all([users(), currentUser(), BMDB.kvGet("pin", null)]).then(function (r) {
      var us = r[0], u = r[1], pin = r[2];
      header(u, !pin || !us.length);
      if (!pin || !us.length) return firstRun(us, pin);
      if (parts[0] === "admin") return state.admin ? admin(parts[1] || "overview", us) : unlock();
      if (parts[0] === "who" || !u) return pickUser(us, u);
      if (parts[0] === "my" && parts[1]) return myCourse(u, parts[1]);
      return home(u);
    }).catch(function (e) {
      view.innerHTML = '<div class="card bad-box">앱 저장소를 열 수 없습니다: ' + esc(e.message || e) +
        '<br>사파리 "개인정보 보호 브라우징"에서는 쓸 수 없습니다.</div>';
    });
  }
  window.addEventListener("hashchange", route);

  /* ------------------------------------------------------------ 처음 설정 */
  function firstRun(us, pin) {
    var standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
    view.innerHTML =
      "<h1>처음 설정</h1>" +
      (standalone ? "" : '<div class="card hint"><b>먼저 홈 화면에 추가하세요.</b> 사파리 주소창 옆 <b>공유(□↑) → 홈 화면에 추가</b>를 누른 뒤, ' +
        '홈 화면의 <b>Big Math</b> 아이콘으로 열어 설정하세요. 사파리 탭에서 쓰면 기록이 따로 저장되고, 오래 안 쓰면 지워질 수 있습니다.</div>') +
      '<form class="card field" id="f">' +
      "<p>이 아이패드에서 공부할 학생 이름과, 관리자(부모) 화면을 여는 PIN 을 정합니다.</p>" +
      '<label>학생 이름</label><input type="text" name="name" required maxlength="20" placeholder="예: 민준">' +
      '<label>관리자 PIN (숫자 4~8자리)</label><input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4,8}" required autocomplete="new-password">' +
      '<label>PIN 한 번 더</label><input type="password" name="pin2" inputmode="numeric" pattern="[0-9]{4,8}" required autocomplete="new-password">' +
      '<p><button class="btn" type="submit">시작하기</button></p></form>';
    $("#f").onsubmit = function (e) {
      e.preventDefault();
      var f = e.target;
      if (f.pin.value !== f.pin2.value) { flash("PIN 이 서로 다릅니다.", "error"); return; }
      var id = uid();
      sha("bigmath:" + f.pin.value).then(function (h) {
        return Promise.all([BMDB.kvSet("pin", h), BMDB.put("users", { id: id, name: f.name.value.trim(), created: Date.now() }),
                            BMDB.kvSet("current", id)]);
      }).then(function () {
        state.admin = true; sessionStorage.setItem("bm-admin", "1");
        location.hash = "#/admin/courses";
        route();
      });
    };
  }

  /* ------------------------------------------------------------ 학습자 고르기 */
  function pickUser(us, cur) {
    view.innerHTML = "<h1>누가 공부하나요?</h1><div class=people>" + us.map(function (u) {
      return '<button class="person" data-id="' + esc(u.id) + '"><i>' + esc(u.name.charAt(0)) + "</i>" + esc(u.name) +
             (cur && cur.id === u.id ? '<span class="badge badge--live">지금 학습자</span>' : "") + "</button>";
    }).join("") + "</div>" +
    '<p class="small muted">학생을 더 추가하려면 관리자 → 설정에서 추가합니다.</p>';
    [].forEach.call(view.querySelectorAll(".person"), function (b) {
      b.onclick = function () { BMDB.kvSet("current", b.dataset.id).then(function () { location.hash = "#/"; route(); }); };
    });
  }

  /* ------------------------------------------------------------ 관리자 PIN */
  function unlock() {
    view.innerHTML = '<div class="login card"><h1>관리자</h1><form id="f"><label>PIN</label>' +
      '<div class="pin"><input type="password" name="pin" inputmode="numeric" autocomplete="off" required autofocus>' +
      '<button class="btn" type="submit">열기</button></div></form></div>';
    $("#f").onsubmit = function (e) {
      e.preventDefault();
      Promise.all([sha("bigmath:" + e.target.pin.value), BMDB.kvGet("pin")]).then(function (r) {
        if (r[0] !== r[1]) { flash("PIN 이 맞지 않습니다.", "error"); e.target.pin.value = ""; return; }
        state.admin = true; sessionStorage.setItem("bm-admin", "1");
        route();
      });
    };
  }

  /* ------------------------------------------------------------ 학습자 홈 */
  function home(u) {
    Promise.all([courses(), BMDB.dailyFor(u.id, BMDB.today(6))]).then(function (r) {
      var cs = r[0], days = r[1], td = BMDB.today();
      var todaySec = days.filter(function (d) { return d.day === td; }).reduce(function (a, d) { return a + d.seconds; }, 0);
      var weekSec = days.reduce(function (a, d) { return a + d.seconds; }, 0);
      return Promise.all(cs.map(function (c) { return BMDB.courseProgress(u.id, c); })).then(function (ps) {
        var total = ps.reduce(function (a, p) { return a + p.seconds; }, 0);
        view.innerHTML = "<h1>" + esc(u.name) + "님의 강좌</h1>" +
          '<div class="stats"><div class="stat"><b>' + dur(todaySec) + "</b><span>오늘 학습 시간</span></div>" +
          '<div class="stat"><b>' + dur(weekSec) + "</b><span>최근 7일 학습 시간</span></div>" +
          '<div class="stat"><b>' + dur(total) + "</b><span>전체 학습 시간</span></div></div>" +
          (cs.length ? "" : '<div class="card muted">아직 강좌가 없습니다. 관리자 → 강좌에서 강좌 zip 파일을 추가하세요.</div>') +
          '<div class="grid">' + cs.map(function (c, i) {
            var p = ps[i];
            var badge = p.total && p.complete === p.total ? '<span class="badge badge--ok">모두 완료</span>'
                      : p.updated ? '<span class="badge badge--warn">학습 중</span>' : '<span class="badge">시작 전</span>';
            return '<div class="card course"><div>' + badge + "</div><h3>" + esc(c.data.title || c.id) + "</h3>" + bar(p.percent) +
              '<div class="small muted">진행률 ' + p.percent + "% · " + p.complete + " / " + p.total + "강 완료 · 학습 시간 " + dur(p.seconds) + "</div>" +
              (p.updated ? '<div class="small muted">최근 학습: ' + dt(p.updated) + "</div>" : "") +
              '<div class="actions"><a class="btn go" href="' + courseUrl(c.id) + '">' + (p.updated ? "이어서 학습" : "학습 시작") + "</a>" +
              '<a class="btn btn--ghost" href="#/my/' + encodeURIComponent(c.id) + '">강의별 학습 시간</a></div></div>';
          }).join("") + "</div>";
        guardLinks();
      });
    });
  }
  // 서비스 워커가 아직 준비되지 않았으면 강좌 파일을 열 수 없다
  function guardLinks() {
    [].forEach.call(view.querySelectorAll("a.go"), function (a) {
      a.onclick = function (e) {
        if (navigator.serviceWorker && navigator.serviceWorker.controller) return;
        e.preventDefault();
        swReady.then(function () { location.reload(); }, function () {
          flash("이 브라우저에서는 강좌를 열 수 없습니다 (https 주소에서 열어야 합니다).", "error");
        });
      };
    });
  }

  function myCourse(u, id) {
    BMDB.get("courses", id).then(function (c) {
      if (!c) { location.hash = "#/"; return; }
      return Promise.all([BMDB.courseProgress(u.id, c), BMDB.dailyFor(u.id, BMDB.today(13), id)]).then(function (r) {
        var p = r[0], per = {};
        r[1].forEach(function (d) { per[d.day] = (per[d.day] || 0) + d.seconds; });
        var days = [], wd = "일월화수목금토";
        for (var i = 13; i >= 0; i--) {
          var d = new Date(Date.now() - i * 86400000);
          days.push({ label: d.getDate(), wd: wd.charAt(d.getDay()), sec: per[BMDB.today(i)] || 0 });
        }
        var peak = Math.max.apply(null, days.map(function (d) { return d.sec; }).concat([1]));
        var unit = null;
        view.innerHTML = '<p class="small"><a href="#/">← 내 강좌</a></p><div class="head-row"><h1>' + esc(c.data.title) +
          ' <span class="muted small">내 학습 기록</span></h1><a class="btn go" href="' + courseUrl(id) + '">강좌로 가기</a></div>' +
          '<div class="stats"><div class="stat"><b>' + p.percent + "%</b><span>진행률 (" + p.complete + " / " + p.total + "강 완료)</span></div>" +
          '<div class="stat"><b>' + dur(p.seconds) + "</b><span>이 강좌 학습 시간</span></div>" +
          '<div class="stat"><b>' + dur(days[13].sec) + "</b><span>오늘 학습 시간</span></div>" +
          '<div class="stat"><b>' + dt(p.updated) + "</b><span>최근 학습</span></div></div>" +
          '<div class="card"><strong>최근 14일 학습 시간</strong><div class="chart">' + days.map(function (d) {
            return '<div class="chart__col"><div class="chart__val">' + (d.sec >= 60 ? Math.floor(d.sec / 60) + "분" : d.sec ? "1분 미만" : "") + "</div>" +
              '<div class="chart__bar' + (d.sec ? "" : " chart__bar--zero") + '" style="height:' + (d.sec ? Math.ceil(d.sec * 100 / peak) : 2) + '%"></div>' +
              '<div class="chart__lab">' + d.label + "<br>" + d.wd + "</div></div>";
          }).join("") + "</div></div>" +
          '<div class="tablewrap"><table class="lec"><tr><th>강의</th><th>상태</th><th>진도</th><th class="num">학습 시간</th><th class="num">영상 길이</th><th>최근 학습</th><th></th></tr>' +
          p.lectures.map(function (l) {
            var head = "";
            if (l.unit !== unit) { unit = l.unit; if (unit) head = '<tr class="unit"><td colspan="7">' + esc(unit) + "</td></tr>"; }
            return head + "<tr><td>" + l.num + "강 · " + esc(l.title) + "</td><td>" +
              (l.complete ? '<span class="badge badge--ok">완료</span>' : l.started ? '<span class="badge badge--warn">진행 중</span>' : '<span class="badge">시작 전</span>') +
              '</td><td><span class="bar mini' + (l.percent === 100 ? " bar--ok" : "") + '"><i style="width:' + l.percent + '%"></i></span>' + l.seen + "/" + l.pages + "쪽</td>" +
              '<td class="num">' + (l.seconds ? dur(l.seconds) : "-") + '</td><td class="num muted">' + dur(l.videoSeconds) + "</td>" +
              '<td class="small">' + dt(l.updated) + '</td><td><a class="small go" href="' + courseUrl(id, l.id + "/") + '">학습하기</a></td></tr>';
          }).join("") + (p.lectures.length ? "" : '<tr><td colspan="7" class="muted">아직 강의가 없습니다.</td></tr>') + "</table></div>";
        guardLinks();
      });
    });
  }

  /* ------------------------------------------------------------ 관리자 */
  var TABS = [["overview", "학습 현황"], ["courses", "강좌"], ["reset", "기록 리셋"], ["settings", "설정"], ["backup", "백업"]];
  function admin(tab, us) {
    view.innerHTML = '<div class="tabs">' + TABS.map(function (t) {
      return '<a href="#/admin/' + t[0] + '"' + (t[0] === tab ? ' class="on"' : "") + ">" + t[1] + "</a>";
    }).join("") + '</div><div id="pane"></div>';
    var pane = $("#pane");
    ({ overview: overview, courses: coursesTab, reset: resetTab, settings: settingsTab, backup: backupTab }[tab] || overview)(pane, us);
  }

  // ---- 학습 현황
  function overview(pane, us) {
    Promise.all([courses(), BMDB.all("events")]).then(function (r) {
      var cs = r[0], evs = r[1].sort(function (a, b) { return b.at - a.at; });
      if (!pane.isConnected) return;
      if (!cs.length) { pane.innerHTML = '<div class="card muted">강좌가 없습니다. <a href="#/admin/courses">강좌 탭</a>에서 추가하세요.</div>'; return; }
      var jobs = [];
      us.forEach(function (u) { cs.forEach(function (c) { jobs.push(BMDB.courseProgress(u.id, c).then(function (p) { return { u: u, c: c, p: p }; })); }); });
      return Promise.all(jobs).then(function (rows) {
        if (!pane.isConnected) return;
        var html = "<h1>학습 현황</h1>";
        us.forEach(function (u) {
          html += "<h2>" + esc(u.name) + "</h2>";
          rows.filter(function (x) { return x.u.id === u.id; }).forEach(function (x) {
            var p = x.p, unit = null;
            html += '<details class="card quiz"><summary><b>' + esc(x.c.data.title) + "</b>" +
              '<span class="small muted">진행률 ' + p.percent + "% · " + p.complete + "/" + p.total + "강 완료 · 학습 시간 " + dur(p.seconds) +
              " · 최근 " + dt(p.updated) + '</span><span class="strip">' + p.lectures.map(function (l) {
                return '<i class="' + (l.complete ? "s-ok" : l.started ? "s-go" : "") + '" title="' + l.num + '강"></i>';
              }).join("") + "</span></summary>" +
              '<div class="tablewrap" style="margin-top:.8rem"><table class="lec"><tr><th>강의</th><th>진도</th><th class="num">학습 시간</th><th>퀴즈 최고(횟수)</th><th>서술형</th><th>최근</th></tr>' +
              p.lectures.map(function (l) {
                var head = "";
                if (l.unit !== unit) { unit = l.unit; if (unit) head = '<tr class="unit"><td colspan="6">' + esc(unit) + "</td></tr>"; }
                return head + "<tr><td>" + l.num + "강 · " + esc(l.title) + '</td><td><span class="bar mini' + (l.percent === 100 ? " bar--ok" : "") +
                  '"><i style="width:' + l.percent + '%"></i></span>' + l.percent + '%</td><td class="num">' + (l.seconds ? dur(l.seconds) : "-") +
                  "</td><td>" + (l.best == null ? "-" : l.best + "점 (" + l.tries + "회)") + "</td><td>" +
                  l.grades.map(function (g) { return '<span class="grade' + (g ? " grade--" + g : "") + '">' + (g || "·") + "</span>"; }).join(" ") +
                  '</td><td class="small">' + dt(l.updated) + "</td></tr>";
              }).join("") + "</table></div></details>";
          });
          var mine = evs.filter(function (e) { return e.user === u.id; }).slice(0, 20);
          if (mine.length) {
            html += '<div class="card"><strong>최근 평가 기록</strong>' + mine.map(function (e) {
              var c = cs.filter(function (c) { return c.id === e.course; })[0], d = e.data || {};
              var where = (c ? c.data.title + " · " : "") + e.lecture + " · " + dt(e.at);
              if (e.kind === "quiz") return '<div class="qitem">퀴즈 <b>' + d.score + '점</b> <span class="muted small">' + esc(where) + "</span></div>";
              return '<div class="qitem">서술형 ' + (d.index + 1) + ' <span class="grade grade--' + esc(d.grade) + '">' + esc(d.grade) + '</span> <span class="muted small">' + esc(where) + "</span>" +
                '<details><summary class="small">답안과 도움말</summary><div class="small">' + esc(d.question) + '</div><div class="essay-a">' + esc(d.answer) +
                '</div><div class="small muted">' + esc(d.feedback) + "</div></details></div>";
            }).join("") + "</div>";
          }
        });
        pane.innerHTML = html;
      });
    });
  }

  // ---- 강좌 (zip 추가)
  function coursesTab(pane) {
    Promise.all([courses(), navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : null]).then(function (r) {
      var cs = r[0], est = r[1];
      if (!pane.isConnected) return;
      pane.innerHTML = "<h1>강좌</h1>" +
        '<div class="card drop"><b>강좌 zip 파일 추가</b><p class="small muted">강좌 폴더(예: 중2-1_수학)를 zip 으로 묶어 아이패드 "파일" 앱에 넣은 뒤 여기서 고릅니다. ' +
        "새 강의만 넣을 때는 강의 폴더(예: L13)와 _grading 폴더만 담은 zip 도 됩니다. 같은 강좌에 저절로 합쳐집니다. 여러 개를 한 번에 골라도 됩니다.</p>" +
        '<input type="file" id="zip" accept=".zip,application/zip" multiple><div class="bar" id="pb" hidden><i style="width:0"></i></div><div class="log" id="log" hidden></div></div>' +
        '<div class="tablewrap"><table><tr><th>강좌</th><th class="num">강의</th><th class="num">용량</th><th>추가한 날</th><th></th></tr>' +
        cs.map(function (c) {
          var lec = BMDB.builtLectures(c).length, bytes = Object.keys(c.sizes || {}).reduce(function (a, k) { return a + c.sizes[k]; }, 0);
          return "<tr><td><b>" + esc(c.data.title) + '</b><div class="small muted">' + esc(c.id) + '</div></td><td class="num">' + lec + '강</td><td class="num">' + mb(bytes) +
            '</td><td class="small">' + dt(Math.floor(c.importedAt / 1000)) + '</td><td><button class="btn btn--ghost btn--sm" data-del="' + esc(c.id) + '">삭제</button></td></tr>';
        }).join("") + (cs.length ? "" : '<tr><td colspan="5" class="muted">아직 강좌가 없습니다.</td></tr>') + "</table></div>" +
        (est ? '<p class="small muted">이 앱이 쓰는 저장 공간: ' + mb(est.usage || 0) + (est.quota ? " / 쓸 수 있는 공간 약 " + mb(est.quota) : "") + "</p>" : "");
      $("#zip").onchange = function (e) { importFiles([].slice.call(e.target.files)); };
      [].forEach.call(pane.querySelectorAll("[data-del]"), function (b) {
        b.onclick = function () {
          if (!confirm(b.dataset.del + " 강좌 파일을 이 아이패드에서 지울까요?\n학습 기록은 남아 있어서, 같은 강좌를 다시 넣으면 이어집니다.")) return;
          deleteCourse(b.dataset.del).then(function () { coursesTab(pane); });
        };
      });
    });
  }
  function deleteCourse(id) {
    var prefix = courseUrl(id);
    return caches.open(BMDB.COURSE_CACHE).then(function (cache) {
      return cache.keys().then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k.url.indexOf(prefix) === 0; }).map(function (k) { return cache.delete(k); }));
      });
    }).then(function () { return BMDB.del("courses", id); });
  }

  var SKIP = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\._/i;
  function parseJsData(text) {          // "window.COURSE = {...};" → 객체
    var i = text.indexOf("{"), j = text.lastIndexOf("}");
    return JSON.parse(text.slice(i, j + 1));
  }
  function importFiles(files) {
    var log = $("#log"), pb = $("#pb");
    log.hidden = false; pb.hidden = false; log.textContent = "";
    function say(t) { log.textContent += t + "\n"; log.scrollTop = log.scrollHeight; }
    var chain = Promise.resolve(), ok = 0;
    files.forEach(function (f) {
      chain = chain.then(function () {
        say("■ " + f.name + " 읽는 중…");
        return importZip(f, function (done, all) { pb.firstChild.style.width = Math.round(done * 100 / all) + "%"; }, say)
          .then(function () { ok++; }, function (e) { say("  ✗ " + (e.message || e)); });
      });
    });
    chain.then(function () {
      say(ok ? "완료. 학생 화면에서 바로 볼 수 있습니다." : "추가된 강좌가 없습니다.");
      setTimeout(function () { if ($("#zip")) coursesTab($("#pane")); }, ok ? 1500 : 60000);
    });
  }
  function importZip(file, progress, say) {
    return BMZip.list(file).then(function (entries) {
      entries = entries.filter(function (e) { return !SKIP.test(e.name); });
      // 강좌 단위로 나눈다: course-data.js 가 있는 폴더, 없으면 L숫자 폴더의 바로 위 폴더가 강좌 폴더
      var roots = {};
      entries.forEach(function (e) {
        var m = /^(.*?)course-data\.js$/.exec(e.name);
        if (m && (m[1] === "" || m[1].slice(-1) === "/")) roots[m[1]] = true;
      });
      entries.forEach(function (e) {
        var m = /^(.*?)(L\d{1,3})\/data\.js$/.exec(e.name);
        if (m && !Object.keys(roots).some(function (r) { return e.name.indexOf(r) === 0; })) roots[m[1]] = true;
      });
      var list = Object.keys(roots).sort(function (a, b) { return b.length - a.length; });
      if (!list.length) throw new Error("강좌 파일을 찾지 못했습니다. 강좌 폴더(course-data.js 가 있는 폴더)나 강의 폴더(L01 처럼 data.js 가 있는 폴더)를 zip 으로 묶어 주세요.");
      var groups = list.map(function (r) { return { root: r, files: [] }; });
      entries.forEach(function (e) {
        var g = groups.filter(function (g) { return e.name.indexOf(g.root) === 0; })[0];
        if (g) g.files.push(e);
      });
      var total = groups.reduce(function (a, g) { return a + g.files.reduce(function (b, e) { return b + e.size; }, 0); }, 0), done = 0;
      return groups.reduce(function (p, g) {
        return p.then(function () { return importGroup(g, function (n) { done += n; progress(done, total || 1); }, say); });
      }, Promise.resolve());
    });
  }
  function readText(e) { return e.blob().then(function (b) { return b.text(); }); }
  function importGroup(g, tick, say) {
    var rel = function (e) { return e.name.slice(g.root.length); };
    var cdEntry = g.files.filter(function (e) { return rel(e) === "course-data.js"; })[0];
    var lecEntries = g.files.filter(function (e) { return /^L\d{1,3}\/data\.js$/.test(rel(e)); });
    var metaEntries = {};
    g.files.forEach(function (e) { var m = /^(L\d{1,3})\/lecture\.json$/.exec(rel(e)); if (m) metaEntries[m[1]] = e; });
    var COURSE = null, lectures = [];
    return (cdEntry ? readText(cdEntry).then(function (t) { COURSE = parseJsData(t); }) : Promise.resolve()).then(function () {
      return Promise.all(lecEntries.map(function (e) {
        var id = rel(e).split("/")[0];
        return Promise.all([readText(e).then(parseJsData), metaEntries[id] ? readText(metaEntries[id]).then(JSON.parse).catch(function () { return null; }) : null])
          .then(function (r) { lectures.push({ id: id, L: r[0], meta: r[1] }); });
      }));
    }).then(function () {
      var id = (COURSE && COURSE.id) || (lectures[0] && lectures[0].L.courseId);
      if (!id) throw new Error("강좌 이름(id)을 알 수 없습니다.");
      if (lectures.some(function (l) { return l.L.courseId && l.L.courseId !== id; })) throw new Error("서로 다른 강좌의 강의가 한 폴더에 섞여 있습니다.");
      say("  강좌: " + ((COURSE && COURSE.title) || (lectures[0] && lectures[0].L.courseTitle) || id) + (lectures.length ? " · 강의 " + lectures.length + "개" : ""));
      return BMDB.get("courses", id).then(function (old) {
        if (!old && !COURSE && !lectures.length) throw new Error("처음 넣는 강좌에는 course-data.js 나 강의 폴더가 있어야 합니다.");
        return caches.open(BMDB.COURSE_CACHE).then(function (cache) {
          var sizes = Object.assign({}, old && old.sizes), n = 0;
          var files = g.files.filter(function (e) { return rel(e) !== "course-data.js"; });
          // 파일을 하나씩 넣는다 (영상이 커서 한꺼번에 읽지 않는다)
          return files.reduce(function (p, e) {
            return p.then(function () {
              var path = rel(e);
              return e.blob().then(function (b) {
                return cache.put(BMDB.fileKey(SCOPE, id, path), new Response(b, { headers: { "Content-Length": String(b.size) } }));
              }).then(function () {
                sizes[path] = e.size; tick(e.size);
                if (++n % 50 === 0) say("  " + n + " / " + files.length + " 파일");
              });
            });
          }, Promise.resolve()).then(function () {
            return mergeCourse(id, old, COURSE, lectures, cache).then(function (data) {
              return BMDB.put("courses", { id: id, data: data, sizes: sizes, importedAt: old ? old.importedAt : Date.now(), updatedAt: Date.now() });
            }).then(function () {
              say("  ✓ " + files.length + "개 파일을 넣었습니다.");
              return cache.match(BMDB.fileKey(SCOPE, id, "index.html")).then(function (hit) {
                if (!hit) say("  ! 강좌 첫 화면 파일(index.html, assets 폴더)이 아직 없습니다. 강좌 폴더 전체를 묶은 zip 을 한 번 넣어 주세요.");
              });
            });
          });
        });
      });
    });
  }
  // 강의 목록을 합친다: 새 course-data.js 가 있으면 그것을 기준으로, 새 강의는 단원에 끼워 넣고, 파일이 있는 강의만 '만들어짐'으로 표시
  function mergeCourse(id, old, COURSE, lectures, cache) {
    var first = lectures[0] && lectures[0].L;
    var data = JSON.parse(JSON.stringify(COURSE || (old && old.data) || {
      id: id, title: (first && first.courseTitle) || id, programName: (first && first.programName) || "", passScore: 70, units: []
    }));
    data.id = id;
    data.units = data.units || [];
    lectures.forEach(function (x) {
      var L = x.L, m = x.meta || {};
      var item = {
        id: x.id, num: m.num || L.num, title: m.title || L.title, unit: m.unit || L.unit || "",
        pages: m.pages || (L.pages || []).length, seconds: m.seconds || 0,
        quiz: m.quiz != null ? m.quiz : (L.quiz || []).length, essay: m.essay != null ? m.essay : (L.essay || []).length, built: true
      };
      var found = null;
      data.units.forEach(function (u) { (u.lectures || []).forEach(function (l) { if (l.id === x.id) found = l; }); });
      if (found) { Object.assign(found, item); return; }
      var unit = data.units.filter(function (u) { return u.title === item.unit; })[0];
      if (!unit) { unit = { title: item.unit, lectures: [] }; data.units.push(unit); }
      unit.lectures.push(item);
      unit.lectures.sort(function (a, b) { return (a.num || 0) - (b.num || 0); });
    });
    var checks = [];
    data.units.forEach(function (u) {
      (u.lectures || []).forEach(function (l) {
        checks.push(cache.match(BMDB.fileKey(SCOPE, id, l.id + "/data.js")).then(function (hit) { l.built = !!hit; }));
      });
    });
    return Promise.all(checks).then(function () { return data; });
  }

  // ---- 기록 리셋
  function resetTab(pane, us) {
    Promise.all([courses(), BMDB.all("snaps")]).then(function (r) {
      var cs = r[0], snaps = r[1].sort(function (a, b) { return b.at - a.at; });
      if (!pane.isConnected) return;
      var lecOpts = cs.map(function (c) {
        return BMDB.builtLectures(c).map(function (l) {
          return '<option value="' + esc(c.id + "|" + l.id) + '">' + esc(c.data.title + " · " + l.num + "강 " + l.title) + "</option>";
        }).join("");
      }).join("");
      pane.innerHTML = "<h1>기록 리셋</h1><form class=\"card field\" id=\"f\" style=\"max-width:640px\">" +
        '<label>학습자</label><select name="user"><option value="all">모든 학습자</option>' +
        us.map(function (u) { return '<option value="' + esc(u.id) + '">' + esc(u.name) + "</option>"; }).join("") + "</select>" +
        '<label>범위</label><div class="radios"><label><input type="radio" name="scope" value="lecture" checked> 강의 하나</label>' +
        '<label><input type="radio" name="scope" value="course"> 강좌 전체</label><label><input type="radio" name="scope" value="everything"> 모든 강좌</label></div>' +
        '<div data-scope="lecture"><select name="lecture">' + lecOpts + "</select></div>" +
        '<div data-scope="course" hidden><select name="course">' + cs.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.data.title) + "</option>"; }).join("") + "</select></div>" +
        '<label>지울 것</label><div class="radios"><label><input type="radio" name="what" value="time" checked> 학습 시간 + 평가 결과 (객관식·서술형), 진도는 남김</label>' +
        '<label><input type="radio" name="what" value="all"> 기록 전체 (학습 시간 + 평가 결과 + 진도)</label></div>' +
        '<div data-scope="everything" hidden><label>확인을 위해 <b>전체 리셋</b> 이라고 쓰세요</label><input type="text" name="confirm_text"></div>' +
        '<p><button class="btn btn--danger" type="submit">리셋</button></p><p class="small muted">리셋 직전 기록은 아래 목록에 남아서 되돌릴 수 있습니다 (최근 10개).</p></form>' +
        '<h2>되돌리기</h2><div class="tablewrap"><table><tr><th>시각</th><th>내용</th><th></th></tr>' + snaps.map(function (s) {
          return "<tr><td>" + new Date(s.at).toLocaleString("ko-KR") + "</td><td>" + esc(s.tag) + '</td><td><button class="btn btn--ghost btn--sm" data-snap="' + s.id + '">이 시점으로 되돌리기</button></td></tr>';
        }).join("") + (snaps.length ? "" : '<tr><td colspan="3" class="muted">아직 없습니다.</td></tr>') + "</table></div>";
      var f = $("#f");
      function sync() {
        var sc = f.querySelector("[name=scope]:checked").value;
        [].forEach.call(f.querySelectorAll("[data-scope]"), function (d) { d.hidden = d.dataset.scope !== sc; });
      }
      [].forEach.call(f.querySelectorAll("[name=scope]"), function (x) { x.onchange = sync; });
      f.onsubmit = function (e) {
        e.preventDefault();
        var sc = f.querySelector("[name=scope]:checked").value, what = f.querySelector("[name=what]:checked").value;
        var ids = f.user.value === "all" ? us.map(function (u) { return u.id; }) : [f.user.value];
        var who = f.user.value === "all" ? "모든 학습자" : f.user.options[f.user.selectedIndex].text;
        var course = null, lecture = null, label;
        if (sc === "lecture") { if (!f.lecture.value) return; var p = f.lecture.value.split("|"); course = p[0]; lecture = p[1]; label = f.lecture.options[f.lecture.selectedIndex].text; }
        else if (sc === "course") { course = f.course.value; label = f.course.options[f.course.selectedIndex].text; }
        else { if (f.confirm_text.value.trim() !== "전체 리셋") { flash("확인 글자가 맞지 않습니다.", "error"); return; } label = "모든 강좌"; }
        var whatText = what === "time" ? "학습 시간 + 평가 결과" : "기록 전체";
        if (!confirm(who + " · " + label + "\n" + whatText + "을(를) 리셋할까요?")) return;
        BMDB.resetRecords(ids, course, lecture, what, who + " · " + label + " · " + whatText).then(function () {
          resetTab(pane, us);
          setTimeout(function () { flash("리셋했습니다: " + who + " · " + label + " · " + whatText); }, 50);
        });
      };
      [].forEach.call(pane.querySelectorAll("[data-snap]"), function (b) {
        b.onclick = function () {
          if (!confirm("이 시점의 기록으로 되돌릴까요? 지금 기록도 목록에 남습니다.")) return;
          BMDB.restoreSnap(Number(b.dataset.snap)).then(function () { resetTab(pane, us); setTimeout(function () { flash("되돌렸습니다."); }, 50); });
        };
      });
    });
  }

  // ---- 설정: 채점, 학습자, PIN
  function settingsTab(pane, us) {
    Promise.all([BMDB.kvGet("settings", {}), BMDB.kvGet("lastGradeError", null)]).then(function (r) {
      var s = Object.assign({}, { claude_model: "claude-opus-5-5" }, r[0]), err = r[1];
      if (!pane.isConnected) return;
      function keyInfo(k) { return k ? "저장됨 (…" + esc(k.slice(-4)) + ")" : "없음"; }
      pane.innerHTML = "<h1>설정</h1>" +
        '<form class="card" id="g"><h2 style="margin-top:0">서술형 채점</h2>' +
        '<p class="small muted">서술형 답안은 인터넷으로 Claude API(Anthropic)에 보내 채점합니다. 키는 이 아이패드 안에만 저장됩니다. 인터넷이 없으면 강의와 객관식은 되고 서술형만 나중에 다시 전송하면 됩니다.</p>' +
        '<div class="field"><label>Claude API 키 · 현재: ' + keyInfo(s.claude_key) + '</label><input type="password" name="claude_key" placeholder="sk-ant-… (바꿀 때만 입력)" autocomplete="off">' +
        '<label>Claude 모델</label><input type="text" name="claude_model" value="' + esc(s.claude_model) + '">' +
        '<label class="inline" style="margin-top:.6rem"><input type="checkbox" name="clear"> 저장된 키 지우기</label></div>' +
        '<p class="row"><button class="btn" type="submit">저장</button><button class="btn btn--ghost" type="button" id="test">연결 테스트</button></p>' +
        '<div id="tres"></div>' + (err ? '<p class="small muted">최근 채점 실패 (' + new Date(err.at).toLocaleString("ko-KR") + "): " + esc(err.msg) + "</p>" : "") + "</form>" +
        '<div class="card"><h2 style="margin-top:0">학습자</h2><div class="tablewrap"><table>' + us.map(function (u) {
          return '<tr><td><input type="text" value="' + esc(u.name) + '" data-name="' + esc(u.id) + '" maxlength="20"></td><td class="nowrap">' +
            '<button class="btn btn--ghost btn--sm" data-save="' + esc(u.id) + '">이름 저장</button> ' +
            (us.length > 1 ? '<button class="btn btn--ghost btn--sm" data-rm="' + esc(u.id) + '">삭제</button>' : "") + "</td></tr>";
        }).join("") + '</table></div><form class="row" id="add" style="margin-top:.8rem"><input type="text" name="name" placeholder="새 학생 이름" maxlength="20" required style="max-width:260px"><button class="btn" type="submit">추가</button></form></div>' +
        '<form class="card field" id="p"><h2 style="margin-top:0">관리자 PIN 바꾸기</h2><label>새 PIN (숫자 4~8자리)</label>' +
        '<input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4,8}" required autocomplete="new-password"><p><button class="btn" type="submit">바꾸기</button></p></form>';

      $("#g").onsubmit = function (e) {
        e.preventDefault();
        var f = e.target, n = { claude_key: s.claude_key, claude_model: f.claude_model.value.trim() || "claude-opus-5-5" };
        if (f.clear.checked) delete n.claude_key;
        if (f.claude_key.value.trim()) n.claude_key = f.claude_key.value.trim();
        BMDB.kvSet("settings", n).then(function () { settingsTab(pane, us); setTimeout(function () { flash("저장했습니다."); }, 50); });
      };
      $("#test").onclick = function () {
        var out = $("#tres");
        out.innerHTML = '<p class="muted">채점 서버에 물어보는 중…</p>';
        loadGrader().then(function () {
          return BMGrade.grade(s, { question: "3 + 4 는 얼마인지 쓰고, 이유를 설명하세요.", model_answer: "7 입니다. 3 에 4 를 더하면 7 이기 때문입니다.", key_points: ["답이 7", "더하기로 구함"] },
                               "답은 7이에요. 3에 4를 더했어요.");
        }).then(function (g) {
          out.innerHTML = '<div class="card ok-box">연결 성공 (Claude): 등급 <b>' + esc(g.grade) + "</b> · " + esc(g.feedback) + "</div>";
        }, function (e) { out.innerHTML = '<div class="card bad-box">' + esc(e.message || e) + "</div>"; });
      };
      [].forEach.call(pane.querySelectorAll("[data-save]"), function (b) {
        b.onclick = function () {
          var name = pane.querySelector('[data-name="' + b.dataset.save + '"]').value.trim();
          if (!name) return;
          BMDB.get("users", b.dataset.save).then(function (u) { u.name = name; return BMDB.put("users", u); }).then(function () { route(); });
        };
      });
      [].forEach.call(pane.querySelectorAll("[data-rm]"), function (b) {
        b.onclick = function () {
          if (!confirm("이 학생을 지울까요? 학습 기록도 함께 지워집니다.")) return;
          var id = b.dataset.rm;
          BMDB.resetRecords([id], null, null, "all", "학생 삭제 직전").then(function () { return BMDB.del("users", id); })
            .then(function () { return BMDB.kvGet("current"); })
            .then(function (c) { return c === id ? BMDB.kvSet("current", null) : null; })
            .then(function () { route(); });
        };
      });
      $("#add").onsubmit = function (e) {
        e.preventDefault();
        BMDB.put("users", { id: uid(), name: e.target.name.value.trim(), created: Date.now() }).then(function () { route(); });
      };
      $("#p").onsubmit = function (e) {
        e.preventDefault();
        sha("bigmath:" + e.target.pin.value).then(function (h) { return BMDB.kvSet("pin", h); })
          .then(function () { e.target.reset(); flash("PIN 을 바꿨습니다."); });
      };
    });
  }
  var graderLoaded = null;
  function loadGrader() {
    if (window.BMGrade) return Promise.resolve();
    return graderLoaded || (graderLoaded = new Promise(function (ok, bad) {
      var sc = document.createElement("script");
      sc.src = "grade.js"; sc.onload = ok; sc.onerror = function () { bad(new Error("채점 모듈을 불러오지 못했습니다.")); };
      document.head.appendChild(sc);
    }));
  }

  // ---- 백업
  function backupTab(pane) {
    pane.innerHTML = "<h1>백업</h1>" +
      '<div class="card"><b>기록 내보내기</b><p class="small muted">학습자, 학습 기록, 평가 기록, 설정(API 키 포함)을 파일 하나로 저장합니다. 앱을 지우거나 아이패드를 바꿀 때 쓰세요. 강좌 영상은 들어가지 않으니 강좌 zip 은 따로 보관하세요.</p>' +
      '<button class="btn" id="exp">백업 파일 만들기</button> <span id="expout"></span></div>' +
      '<div class="card"><b>기록 불러오기</b><p class="small muted">백업 파일의 기록으로 바꿉니다. 지금 기록은 "기록 리셋 → 되돌리기" 목록에 남습니다.</p>' +
      '<input type="file" id="imp" accept=".json,application/json" style="max-width:420px"></div>';
    $("#exp").onclick = function () {
      BMDB.exportAll().then(function (data) {
        var blob = new Blob([JSON.stringify(data)], { type: "application/json" });
        var a = document.createElement("a"), name = "bigmath-backup-" + BMDB.today() + ".json";
        a.href = URL.createObjectURL(blob); a.download = name; a.textContent = name + " 내려받기";
        a.className = "btn btn--ghost";
        var out = $("#expout"); out.innerHTML = ""; out.appendChild(a);
        a.click();
      });
    };
    $("#imp").onchange = function (e) {
      var f = e.target.files[0];
      if (!f || !confirm(f.name + " 의 기록으로 바꿀까요?")) return;
      f.text().then(JSON.parse).then(BMDB.importAll).then(function () {
        state.admin = true; route();
        setTimeout(function () { flash("백업을 불러왔습니다."); }, 50);
      }, function (err) { flash("불러오지 못했습니다: " + (err.message || err), "error"); });
    };
  }

  route();
})();
