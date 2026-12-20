/*
 * 강의 플레이어: 슬라이드 1장 = 1페이지(영상 + 나레이션), 마지막에 확인 퀴즈(객관식)와 서술형 문제.
 * 서술형 답안은 채점 서버(settings.gradeUrl, serve.py)로 보내 A/B/C 등급과 도움말을 받는다.
 * window.LECTURE (data.js) 를 읽는다. 페이지별·강의 전체 학습 시간을 재서 화면에 보여 준다.
 * 진도와 학습 시간은 브라우저(localStorage)에 저장하고,
 *  - Big Math LMS(lms/app.py)에서 열리면 서버(/api/state)에 저장해 부모 화면에서 볼 수 있게 하고,
 *  - SCORM 1.2 LMS 안에서 열리면(API 가 있으면) 진도·점수를 그 LMS 에 보고한다.
 */
(function () {
  "use strict";
  var L = window.LECTURE;
  var KEY = "bigmath:" + L.courseId + ":" + L.id;
  var PREF = "bigmath:prefs";
  var stage = document.getElementById("stage");
  var list = document.getElementById("page-list");
  var hasQuiz = L.quiz && L.quiz.length > 0;
  var hasEssay = L.essay && L.essay.length > 0;
  var passScore = (L.settings && L.settings.passScore) || 70;
  var P = L.pages.length;
  var QUIZ = hasQuiz ? P : -1;                       // 화면 번호: 0..P-1 = 페이지, 그 뒤에 퀴즈, 서술형
  var ESSAY = hasEssay ? P + (hasQuiz ? 1 : 0) : -1;
  var LAST = P - 1 + (hasQuiz ? 1 : 0) + (hasEssay ? 1 : 0);

  /* ---------------------------------------------------------------- 저장 */
  function load(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; }
  }
  function store(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 저장 불가: 무시 */ }
  }
  var state = load(KEY, { seen: {}, page: 0, best: -1, tries: 0 });
  var remote = false, csrf = "";                     // Big Math LMS 에 연결됐는지
  function normalize() {
    if (!state || typeof state !== "object") state = {};
    if (!state.seen) state.seen = {};
    if (!state.essay) state.essay = {};
    if (!state.time) state.time = {};                // 화면별 학습 시간(초): 페이지 id, "quiz", "essay"
    if (typeof state.best !== "number") state.best = -1;
  }
  normalize();
  function send(path, body) {
    return fetch(path, {
      method: "POST", credentials: "same-origin", keepalive: true,
      headers: { "Content-Type": "application/json", "X-CSRF": csrf },
      body: JSON.stringify(body)
    });
  }
  function studied(key) { return state.time[key] || 0; }
  function studiedTotal() {
    var n = 0;
    Object.keys(state.time).forEach(function (k) { n += state.time[k] || 0; });
    return n;
  }
  function essayCount() {
    var n = 0;
    (L.essay || []).forEach(function (_, i) { if (state.essay[i] && state.essay[i].grade) n++; });
    return n;
  }
  var prefs = load(PREF, { auto: !(L.settings && L.settings.autoAdvance === false), rate: 1, script: false });

  /* ---------------------------------------------------------------- SCORM 1.2 (있을 때만) */
  var api = (function () {
    function find(w) {
      var n = 0;
      try {
        while (w && !w.API && w.parent && w.parent !== w && n++ < 50) w = w.parent;
        return w && w.API ? w.API : null;
      } catch (e) { return null; }
    }
    var a = find(window);
    try { if (!a && window.opener) a = find(window.opener); } catch (e) { /* 다른 출처 */ }
    return a;
  })();
  var started = Date.now();
  if (api) {
    api.LMSInitialize("");
    var saved = api.LMSGetValue("cmi.suspend_data");
    if (saved) { try { state = JSON.parse(saved); } catch (e) { /* 새로 시작 */ } }
    document.getElementById("back").hidden = true;      // LMS 안에서는 LMS 의 목차를 쓴다
  }
  function seenCount() {
    var n = 0;
    L.pages.forEach(function (p) { if (state.seen[p.id]) n++; });
    return n;
  }
  function finished() {
    return seenCount() === L.pages.length && (!hasQuiz || state.best >= passScore);
  }
  function save() {
    state.done = finished();
    store(KEY, state);
    if (remote) send("/api/state", { course: L.courseId, lecture: L.id, state: state }).catch(function () { /* 다음 저장 때 다시 보냄 */ });
    if (!api) return;
    api.LMSSetValue("cmi.suspend_data", JSON.stringify(state));
    api.LMSSetValue("cmi.core.lesson_location", String(state.page));
    if (state.best >= 0) {
      api.LMSSetValue("cmi.core.score.min", "0");
      api.LMSSetValue("cmi.core.score.max", "100");
      api.LMSSetValue("cmi.core.score.raw", String(state.best));
    }
    api.LMSSetValue("cmi.core.lesson_status", state.done ? (hasQuiz ? "passed" : "completed") : "incomplete");
    api.LMSCommit("");
  }
  window.addEventListener("pagehide", function () {
    if (!api) return;
    var s = Math.round((Date.now() - started) / 1000);
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    api.LMSSetValue("cmi.core.session_time", "00" + pad(Math.floor(s / 3600)) + ":" + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60));
    api.LMSSetValue("cmi.core.exit", state.done ? "" : "suspend");
    api.LMSCommit("");
    api.LMSFinish("");
    api = null;
  });

  /* ---------------------------------------------------------------- 도우미 */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) setText(e, text);
    return e;
  }
  /* 순환소수의 점 표기: 퀴즈 파일에는 숫자 뒤에 윗점 문자(U+0307)로 적혀 있다.
     글꼴마다 윗점 위치가 어긋나므로, 숫자를 감싸서 CSS 로 점을 숫자 한가운데 위에 찍는다. */
  function setText(e, text) {
    text = String(text);
    if (text.indexOf("̇") < 0) { e.textContent = text; return; }
    e.textContent = "";
    var parts = text.split(/([^̇]̇)/);
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (parts[i].length === 2 && parts[i].charAt(1) === "̇") {
        var d = document.createElement("span");
        d.className = "rdot";
        d.textContent = parts[i].charAt(0);
        e.appendChild(d);
      } else {
        e.appendChild(document.createTextNode(parts[i]));
      }
    }
  }
  function button(cls, text, onClick) {
    var b = el("button", cls, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }
  function clock(sec) {
    sec = Math.round(sec);
    return Math.floor(sec / 60) + ":" + (sec % 60 < 10 ? "0" : "") + (sec % 60);
  }
  function shuffled(a) {
    a = a.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ---------------------------------------------------------------- 목차 + 진도 */
  var current = -1;          // 페이지 번호, L.pages.length = 퀴즈
  var sideTimes = {};
  function sideTime(p) {                             // "학습 시간 / 영상 길이"
    return (studied(p.id) ? clock(studied(p.id)) + " / " : "") + clock(p.seconds);
  }
  function renderSide() {
    list.innerHTML = "";
    L.pages.forEach(function (p, i) {
      var li = el("li", "side__item" + (i === current ? " is-current" : "") + (state.seen[p.id] ? " is-seen" : ""));
      var b = button("side__btn", null, function () { go(i, true); });
      b.appendChild(el("span", "side__num", state.seen[p.id] ? "✓" : String(i + 1)));
      b.appendChild(el("span", "side__name", p.title));
      sideTimes[p.id] = el("span", "side__time", sideTime(p));
      b.appendChild(sideTimes[p.id]);
      li.appendChild(b);
      list.appendChild(li);
    });
    if (hasQuiz) {
      var passed = state.best >= passScore;
      var li = el("li", "side__item side__item--quiz" + (current === QUIZ ? " is-current" : "") + (passed ? " is-seen" : ""));
      var b = button("side__btn", null, function () { go(QUIZ, true); });
      b.appendChild(el("span", "side__num", passed ? "✓" : "Q"));
      b.appendChild(el("span", "side__name", "확인 퀴즈 (" + L.quiz.length + "문제)"));
      b.appendChild(el("span", "side__time", state.best >= 0 ? state.best + "점" : ""));
      li.appendChild(b);
      list.appendChild(li);
    }
    if (hasEssay) {
      var all = essayCount() === L.essay.length;
      var grades = L.essay.map(function (_, i) { return (state.essay[i] && state.essay[i].grade) || "·"; }).join(" ");
      var li2 = el("li", "side__item" + (hasQuiz ? "" : " side__item--quiz") + (current === ESSAY ? " is-current" : "") + (all ? " is-seen" : ""));
      var b2 = button("side__btn", null, function () { go(ESSAY, true); });
      b2.appendChild(el("span", "side__num", all ? "✓" : "✎"));
      b2.appendChild(el("span", "side__name", "서술형 문제 (" + L.essay.length + "문제)"));
      b2.appendChild(el("span", "side__time", essayCount() ? grades : ""));
      li2.appendChild(b2);
      list.appendChild(li2);
    }
    var total = P + (hasQuiz ? 1 : 0) + (hasEssay ? 1 : 0);
    var done = seenCount() + (hasQuiz && state.best >= passScore ? 1 : 0) + (hasEssay && essayCount() === L.essay.length ? 1 : 0);
    document.getElementById("progress-fill").style.width = Math.round(100 * done / total) + "%";
    document.getElementById("progress-label").textContent = Math.round(100 * done / total) + "%";
    var cur = list.querySelector(".is-current");
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
  }

  /* ---------------------------------------------------------------- 페이지(영상) */
  var video = null, playOnLoad = false, pageClock = null;
  function go(i, userAction) {
    i = Math.max(0, Math.min(i, LAST));
    playOnLoad = !!userAction;
    current = i;
    if (i < P) { state.page = i; save(); showPage(i); }
    else {
      if (video) { video.pause(); video = null; }
      if (i === QUIZ) showQuizIntro(); else showEssay();
    }
    renderSide();
    try { history.replaceState(null, "", "#" + (i < P ? i + 1 : i === QUIZ ? "quiz" : "essay")); } catch (e) { /* file:// */ }
  }

  function showPage(i) {
    var p = L.pages[i];
    stage.innerHTML = "";
    var head = el("div", "page-head");
    head.appendChild(el("span", "page-head__count", (i + 1) + " / " + L.pages.length));
    head.appendChild(el("h2", "page-head__title", p.title));
    pageClock = el("span", "page-head__time", "");
    head.appendChild(pageClock);
    stage.appendChild(head);

    var frame = el("div", "frame");
    video = el("video", "frame__video");
    video.controls = true;
    video.playsInline = true;
    video.preload = "auto";
    video.poster = p.poster;
    video.src = p.video;
    video.playbackRate = prefs.rate;
    frame.appendChild(video);
    var over = el("div", "frame__over");
    over.hidden = true;
    frame.appendChild(over);
    stage.appendChild(frame);

    var isLast = i === L.pages.length - 1;
    var more = hasQuiz || hasEssay;
    var nextLabel = isLast ? (hasQuiz ? "확인 퀴즈 풀기 ▶" : hasEssay ? "서술형 문제 풀기 ▶" : "강의 끝") : "다음 ▶";
    var bar = el("div", "controls");
    var prev = button("btn", "◀ 이전", function () { go(i - 1, true); });
    prev.disabled = i === 0;
    var next = button("btn btn--primary", nextLabel, function () { go(i + 1, true); });
    next.disabled = isLast && !more;
    bar.appendChild(prev);
    bar.appendChild(next);
    bar.appendChild(el("span", "controls__gap"));

    var auto = el("label", "toggle");
    var autoBox = el("input");
    autoBox.type = "checkbox";
    autoBox.checked = !!prefs.auto;
    autoBox.addEventListener("change", function () { prefs.auto = autoBox.checked; store(PREF, prefs); });
    auto.appendChild(autoBox);
    auto.appendChild(el("span", null, "자동 넘김"));
    bar.appendChild(auto);

    var rate = el("select", "select");
    rate.setAttribute("aria-label", "재생 속도");
    [0.75, 1, 1.25, 1.5, 2].forEach(function (r) {
      var o = el("option", null, r + "배속");
      o.value = r;
      if (r === prefs.rate) o.selected = true;
      rate.appendChild(o);
    });
    rate.addEventListener("change", function () {
      prefs.rate = parseFloat(rate.value); store(PREF, prefs); video.playbackRate = prefs.rate;
    });
    bar.appendChild(rate);

    var script = el("div", "script");
    p.script.forEach(function (t) { script.appendChild(el("p", null, t)); });
    script.hidden = !prefs.script;
    var scriptBtn = button("btn btn--ghost", "대본", function () {
      prefs.script = !prefs.script; store(PREF, prefs); script.hidden = !prefs.script;
      scriptBtn.classList.toggle("is-on", prefs.script);
    });
    scriptBtn.classList.toggle("is-on", !!prefs.script);
    if (p.script.length) bar.appendChild(scriptBtn);
    stage.appendChild(bar);
    stage.appendChild(script);

    var timer = null;
    video.addEventListener("play", function () { over.hidden = true; clearTimeout(timer); });
    video.addEventListener("ended", function () {
      state.seen[p.id] = 1; save(); renderSide();
      if (isLast && !more) { showEnd(over); return; }
      if (prefs.auto) {
        timer = setTimeout(function () { if (current === i) go(i + 1, true); }, 900);
      } else {
        over.innerHTML = "";
        over.appendChild(button("btn btn--primary btn--big", nextLabel, function () { go(i + 1, true); }));
        over.appendChild(button("btn btn--big", "↺ 다시 보기", function () { video.currentTime = 0; video.play(); }));
        over.hidden = false;
      }
    });
    video.addEventListener("error", function () {
      over.innerHTML = "";
      over.appendChild(el("p", "frame__msg", "영상을 불러올 수 없습니다: " + p.video));
      over.hidden = false;
    });
    if (playOnLoad) {
      var pr = video.play();
      // 아이패드·아이폰 사파리는 화면을 누르지 않고 소리 있는 영상을 시작하지 못하게 막는다: 큰 재생 버튼을 보여 준다
      if (pr && pr.catch) pr.catch(function () {
        if (current !== i || !video.paused) return;
        over.innerHTML = "";
        over.appendChild(button("btn btn--primary btn--big", "▶ 재생", function () { video.play(); }));
        over.hidden = false;
      });
    }
    if (!isLast) { var pre = new Image(); pre.src = L.pages[i + 1].poster; }
  }

  function showEnd(over) {
    over.innerHTML = "";
    over.appendChild(el("p", "frame__msg", "강의를 모두 들었어요. 수고했어요!"));
    if (L.next && !api) {
      var a = el("a", "btn btn--primary btn--big", "다음 강의: " + L.next.title);
      a.href = "../" + L.next.id + "/index.html";
      over.appendChild(a);
    }
    over.hidden = false;
  }

  /* ---------------------------------------------------------------- 퀴즈 */
  function showQuizIntro() {
    stage.innerHTML = "";
    var box = el("div", "quiz quiz--intro");
    box.appendChild(el("p", "quiz__tag", "확인 퀴즈"));
    box.appendChild(el("h2", "quiz__title", L.num + "강 · " + L.title));
    box.appendChild(el("p", "quiz__lead", "오늘 배운 내용을 " + L.quiz.length + "문제로 확인해요. " +
      passScore + "점 이상이면 통과이고, 몇 번이든 다시 풀 수 있어요."));
    if (state.best >= 0) box.appendChild(el("p", "quiz__best", "지금까지 최고 점수: " + state.best + "점"));
    if (seenCount() < L.pages.length) {
      box.appendChild(el("p", "quiz__warn", "아직 보지 않은 페이지가 " + (L.pages.length - seenCount()) + "개 있어요. 강의를 먼저 보고 푸는 것이 좋아요."));
    }
    box.appendChild(button("btn btn--primary btn--big", state.best >= 0 ? "다시 풀기" : "퀴즈 시작", startQuiz));
    stage.appendChild(box);
  }

  function startQuiz() {
    var questions = shuffled(L.quiz.map(function (q) {
      var opts = shuffled(q.options.map(function (t, i) { return { text: t, right: i + 1 === q.answer }; }));
      return { question: q.question, options: opts, explanation: q.explanation };
    }));
    var marks = [], picks = [];
    ask(0);

    function ask(n) {
      var q = questions[n];
      stage.innerHTML = "";
      var box = el("div", "quiz");
      var dots = el("div", "quiz__dots");
      questions.forEach(function (_, i) {
        dots.appendChild(el("span", "dot" + (i < n ? (marks[i] ? " dot--ok" : " dot--no") : i === n ? " dot--now" : "")));
      });
      box.appendChild(dots);
      box.appendChild(el("p", "quiz__tag", "문제 " + (n + 1) + " / " + questions.length));
      box.appendChild(el("h2", "quiz__question", q.question));
      var opts = el("div", "quiz__options");
      var feedback = el("div", "quiz__feedback");
      feedback.hidden = true;
      q.options.forEach(function (o, i) {
        var b = button("option", null, function () {
          marks[n] = o.right;
          picks[n] = o.text;
          Array.prototype.forEach.call(opts.children, function (c, j) {
            c.disabled = true;
            if (q.options[j].right) c.classList.add("option--right");
          });
          if (!o.right) b.classList.add("option--wrong");
          feedback.className = "quiz__feedback " + (o.right ? "is-ok" : "is-no");
          feedback.appendChild(el("strong", null, o.right ? "정답이에요!" : "아쉬워요."));
          if (q.explanation) feedback.appendChild(el("p", null, q.explanation));
          var last = n === questions.length - 1;
          var nb = button("btn btn--primary", last ? "결과 보기" : "다음 문제 ▶", function () { last ? result() : ask(n + 1); });
          feedback.appendChild(nb);
          feedback.hidden = false;
          nb.focus();
        });
        b.appendChild(el("span", "option__mark", "①②③④⑤⑥".charAt(i)));
        b.appendChild(el("span", "option__text", o.text));
        opts.appendChild(b);
      });
      box.appendChild(opts);
      box.appendChild(feedback);
      stage.appendChild(box);
    }

    function result() {
      var right = marks.filter(Boolean).length;
      var score = Math.round(100 * right / questions.length);
      state.tries = (state.tries || 0) + 1;
      state.best = Math.max(state.best, score);
      save();
      renderSide();
      if (remote) {
        send("/api/event", {
          course: L.courseId, lecture: L.id, kind: "quiz", score: score,
          items: questions.map(function (q, i) {
            return { q: q.question, chosen: picks[i] || "", ok: !!marks[i],
                     answer: q.options.filter(function (o) { return o.right; })[0].text };
          })
        }).catch(function () { /* 기록 실패: 점수는 상태에 남아 있음 */ });
      }
      var passed = score >= passScore;
      stage.innerHTML = "";
      var box = el("div", "quiz quiz--result");
      box.appendChild(el("p", "quiz__tag", "퀴즈 결과"));
      box.appendChild(el("p", "quiz__score" + (passed ? " is-ok" : ""), score + "점"));
      box.appendChild(el("p", "quiz__lead", questions.length + "문제 중 " + right + "문제를 맞혔어요. " +
        (passed ? "통과했어요. 정말 잘했어요!" : passScore + "점 이상이면 통과예요. 틀린 문제를 확인하고 다시 도전해 보세요.")));
      var wrong = questions.filter(function (_, i) { return !marks[i]; });
      if (wrong.length) {
        var review = el("div", "quiz__review");
        review.appendChild(el("h3", null, "틀린 문제 다시 보기"));
        wrong.forEach(function (q) {
          var item = el("div", "review");
          item.appendChild(el("p", "review__q", q.question));
          item.appendChild(el("p", "review__a", "정답: " + q.options.filter(function (o) { return o.right; })[0].text));
          if (q.explanation) item.appendChild(el("p", "review__e", q.explanation));
          review.appendChild(item);
        });
        box.appendChild(review);
      }
      var row = el("div", "quiz__row");
      row.appendChild(button("btn" + (passed ? "" : " btn--primary"), "다시 풀기", startQuiz));
      row.appendChild(button("btn", "강의 다시 보기", function () { go(0, true); }));
      if (hasEssay) {
        row.appendChild(button("btn" + (passed ? " btn--primary" : ""), "서술형 문제 풀기 ▶", function () { go(ESSAY, true); }));
      } else if (!api) {
        var a = el("a", "btn" + (passed ? " btn--primary" : ""), L.next ? "다음 강의 ▶" : "강의 목록");
        a.href = L.next ? "../" + L.next.id + "/index.html" : "../index.html";
        row.appendChild(a);
      }
      box.appendChild(row);
      stage.appendChild(box);
    }
  }

  /* ---------------------------------------------------------------- 서술형 문제 */
  var GRADE_TEXT = { A: "아주 잘 설명했어요", B: "조금만 더 보완해 봐요", C: "다시 한번 생각해 봐요" };
  var MAX_CHARS = 1000;

  function showEssay() {
    stage.innerHTML = "";
    var box = el("div", "quiz essay");
    box.appendChild(el("p", "quiz__tag", "서술형 문제"));
    box.appendChild(el("h2", "quiz__title", "배운 개념을 내 말로 설명해 보세요"));
    box.appendChild(el("p", "quiz__lead", "답을 쓰고 전송을 누르면 선생님(AI)이 읽고 A, B, C 등급과 도움말을 알려 줘요. " +
      "정해진 정답 문장은 없어요. 2~4문장으로 자기 생각을 써 보세요. 고쳐서 다시 낼 수도 있어요."));
    L.essay.forEach(function (q, i) { box.appendChild(essayCard(q, i)); });
    if (!api) {
      var row = el("div", "quiz__row");
      var a = el("a", "btn", L.next ? "다음 강의 ▶" : "강의 목록");
      a.href = L.next ? "../" + L.next.id + "/index.html" : "../index.html";
      row.appendChild(a);
      box.appendChild(row);
    }
    stage.appendChild(box);
  }

  function essayCard(q, i) {
    var saved = state.essay[i] || {};
    var card = el("section", "essay__card");
    card.appendChild(el("p", "essay__num", "서술형 " + (i + 1)));
    card.appendChild(el("h3", "essay__question", q.question));
    if (navigator.maxTouchPoints > 0) {               // 아이패드 등 터치 기기: 키보드 받아쓰기 안내 (스타일은 player.css 없이도 보이게 직접 준다)
      var tip = el("p", "essay__tip", "🎤 답 칸을 누른 뒤 키보드의 마이크 버튼을 누르면 말로 답할 수 있어요. 글자로 바뀐 답을 확인하고 고친 다음 전송하세요.");
      tip.style.cssText = "margin:0 0 8px;padding:8px 12px;border-radius:8px;background:#eef4ff;color:#2f5aa8;font-size:.9rem;line-height:1.45";
      card.appendChild(tip);
    }
    var input = el("textarea", "essay__input");
    input.rows = 5;
    input.maxLength = MAX_CHARS;
    input.placeholder = "여기에 답을 써 보세요.";
    input.value = saved.answer || "";
    input.setAttribute("aria-label", "서술형 " + (i + 1) + " 답");
    card.appendChild(input);
    var row = el("div", "essay__row");
    var count = el("span", "essay__count");
    var send = button("btn btn--primary", "전송", submit);
    row.appendChild(count);
    row.appendChild(send);
    card.appendChild(row);
    var result = el("div", "essay__result");
    result.setAttribute("aria-live", "polite");
    card.appendChild(result);

    function refresh() {
      count.textContent = input.value.length + " / " + MAX_CHARS + "자";
      send.textContent = state.essay[i] && state.essay[i].grade ? "다시 전송" : "전송";
    }
    function show(r) {
      result.innerHTML = "";
      if (!r || !r.grade) return;
      var head = el("div", "essay__grade essay__grade--" + r.grade);
      head.appendChild(el("span", "essay__letter", r.grade));
      head.appendChild(el("strong", null, GRADE_TEXT[r.grade] || ""));
      result.appendChild(head);
      if (r.feedback) result.appendChild(el("p", "essay__feedback", r.feedback));
      if (r.model) {
        var d = el("details", "essay__model");
        d.appendChild(el("summary", null, "모범 답안 보기"));
        d.appendChild(el("p", null, r.model));
        result.appendChild(d);
      }
    }
    function fail(msg) {
      result.innerHTML = "";
      result.appendChild(el("p", "essay__error", msg));
    }
    function submit() {
      var answer = input.value.trim();
      if (answer.length < 5) { fail("답을 조금 더 자세히 써 주세요."); input.focus(); return; }
      send.disabled = true;
      input.readOnly = true;
      result.innerHTML = "";
      result.appendChild(el("p", "essay__wait", "답을 읽고 있어요…"));
      var url = (L.settings && L.settings.gradeUrl) || "/api/grade";
      fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-CSRF": csrf },
        body: JSON.stringify({ course: L.courseId, lecture: L.id, question: i, answer: answer })
      }).then(function (res) {
        return res.json().then(function (data) { return { ok: res.ok, data: data }; });
      }).then(function (r) {
        if (!r.ok || !r.data.grade) { fail(r.data.error || "채점하지 못했어요. 잠시 뒤에 다시 전송해 주세요."); return; }
        state.essay[i] = { answer: answer, grade: r.data.grade, feedback: r.data.feedback, model: r.data.model_answer };
        save();
        renderSide();
        show(state.essay[i]);
      }).catch(function () {
        fail("채점 서버에 연결할 수 없어요. 쓴 답은 그대로 있으니 잠시 뒤에 다시 전송해 주세요.");
      }).then(function () {
        send.disabled = false;
        input.readOnly = false;
        refresh();
      });
    }
    input.addEventListener("input", refresh);
    refresh();
    show(saved);
    return card;
  }

  /* ---------------------------------------------------------------- 학습 시간 */
  // 화면이 보이는 동안 1초씩 센다. 영상이 멈춘 채 2분 넘게 아무 조작이 없으면 자리를 비운 것으로 보고 멈춘다.
  var lastActive = Date.now(), unsaved = 0;
  ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"].forEach(function (name) {
    document.addEventListener(name, function () { lastActive = Date.now(); }, { passive: true, capture: true });
  });
  function viewKey() { return current < P ? L.pages[current].id : current === QUIZ ? "quiz" : "essay"; }
  function showClock() {
    document.getElementById("study-time").textContent = "학습 시간 " + clock(studiedTotal());
    if (current < P && current >= 0) {
      var p = L.pages[current];
      if (pageClock) pageClock.textContent = "이 페이지 " + clock(studied(p.id));
      if (sideTimes[p.id]) sideTimes[p.id].textContent = sideTime(p);
    }
  }
  setInterval(function () {
    if (current < 0 || document.visibilityState === "hidden") return;
    var playing = video && !video.paused && !video.ended;
    if (!playing && Date.now() - lastActive > 120000) return;
    var k = viewKey();
    state.time[k] = (state.time[k] || 0) + 1;
    showClock();
    if (++unsaved >= 15) { unsaved = 0; save(); }
  }, 1000);
  function flush() { if (unsaved) { unsaved = 0; save(); } }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") flush(); });
  window.addEventListener("pagehide", flush);

  /* ---------------------------------------------------------------- 시작 */
  document.getElementById("course-title").textContent = L.courseTitle + (L.unit ? "  ·  " + L.unit : "");
  document.getElementById("lecture-title").textContent = L.num + "강 · " + L.title;
  document.addEventListener("keydown", function (e) {
    if (current >= P || /INPUT|SELECT|BUTTON|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === "ArrowRight" && e.shiftKey) go(current + 1, true);
    if (e.key === "ArrowLeft" && e.shiftKey) go(current - 1, true);
  });
  function start() {
    var hash = location.hash.replace("#", "");
    var first = hash === "quiz" && hasQuiz ? QUIZ : hash === "essay" && hasEssay ? ESSAY : parseInt(hash, 10) - 1;
    if (isNaN(first)) first = Math.min(state.page || 0, L.pages.length - 1);
    go(first, true);                                  // 강의를 열면 바로 영상을 시작한다
    showClock();
  }
  // Big Math LMS 에서 열렸으면 서버에 저장된 기록을 불러온다. 아니면(파일로 열었거나 다른 서버) 브라우저 기록을 쓴다.
  if (!api && /^http/.test(location.protocol) && window.fetch) {
    fetch("/api/state?course=" + encodeURIComponent(L.courseId) + "&lecture=" + encodeURIComponent(L.id),
          { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && d.ok) {
          remote = true;
          csrf = d.csrf || "";
          if (d.state) { state = d.state; normalize(); }
        }
      })
      .catch(function () { /* LMS 아님 */ })
      .then(start);
  } else {
    start();
  }
})();
