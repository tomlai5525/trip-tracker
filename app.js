(function () {
  "use strict";
  var DATA_URL = "trip.json";
  var POLL_MS = 2 * 60 * 1000;
  var CACHE_KEY = "trip-data-cache", CFG_KEY = "trip-gh-config", DRAFT_KEY = "trip-draft-v1", TIPKEY = "trip-tip-hidden";
  var LABEL = { booked: "已book", planned: "已計劃", tbd: "未定" };
  var WD = ["日", "一", "二", "三", "四", "五", "六"];

  var data = null, draft = null, editing = false, filter = "all";
  var undo = null, saving = false, saveAgain = false, canRetry = true, conflicts = 0, flashTimer = 0, barMsg = "", offline = false, justUpdated = false;
  var heroBox = null, lastToday = "", installEvt = null;
  var FX_KEY = "trip-fx-cache", FX_URL = "https://api.frankfurter.dev/v1/latest?base=JPY&symbols=HKD";
  var fx = null;
  try { fx = JSON.parse(localStorage.getItem(FX_KEY) || "null"); } catch (e) { fx = null; }

  /* ---------- money ---------- */
  function toCents(a) { return Math.round(Number(a) * 100); }
  function fmtMoney(amount, cur) {
    if (cur === "JPY") return "¥" + Math.round(amount).toLocaleString("en-HK");
    var v = Math.round(amount * 100) / 100;
    return "HK$" + (Number.isInteger(v) ? v.toLocaleString("en-HK")
      : v.toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  }
  function hasAmount(c) { return !!c && c.amount != null && !c.includedIn; }
  function isUnpaid(c) { return !!c && !c.includedIn && !c.paid; }
  var APP_VERSION = "v26";
  var CATS = [["food", "飲食"], ["shop", "購物"], ["transport", "交通"], ["other", "其他"]];
  function catOf(f) { return f && f.cat ? f.cat : "food"; }
  function catLabel(k) { for (var i = 0; i < CATS.length; i++) if (CATS[i][0] === k) return CATS[i][1]; return "飲食"; }
  function isCat(k) { return CATS.some(function (c) { return c[0] === k; }); }
  // 代購：proxy = { amount: 代購佔幾多, who: 幫邊個 }。x 係消費記錄或者 cost，貨幣同佢一樣。
  function proxyAmt(x) { return x && x.proxy && x.amount != null ? Math.min(x.proxy.amount, x.amount) : 0; }
  function ownAmt(x) { return x.currency === "HKD" ? (toCents(x.amount) - toCents(proxyAmt(x))) / 100 : x.amount - proxyAmt(x); }
  function proxyLabel(x) { return "代購" + (x.proxy && x.proxy.who ? " " + x.proxy.who : ""); }
  function timeInput(value, placeholder) {
    return el("input", { type: "text", value: value || "", placeholder: placeholder || "例如 1910 或者 19:10", inputmode: "text",
      onblur: function (ev) { ev.target.value = normTime(ev.target.value); } });
  }
  function loadFx() {
    if (fx && Date.now() - (fx.fetchedAt || 0) < 6 * 3600 * 1000) return;
    fetch(FX_URL, { cache: "no-store" }).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (j) {
        var rate = j && j.rates && j.rates.HKD;
        if (!(rate > 0)) return;
        fx = { rate: rate, date: j.date || null, fetchedAt: Date.now() };
        try { localStorage.setItem(FX_KEY, JSON.stringify(fx)); } catch (e) {}
        render();
      }).catch(function () {});
  }
  function spending(d) {
    var hkdPaid = 0, hkdUnpaid = 0, jpyPaid = 0, jpyUnpaid = 0, unknown = 0;
    d.days.forEach(function (x) { x.items.forEach(function (it) {
      var c = it.cost;
      if (!c || c.includedIn) return;
      if (c.amount == null) { if (!c.paid) unknown++; return; }
      if (c.currency === "JPY") { if (c.paid) jpyPaid += c.amount; else jpyUnpaid += c.amount; }
      else { if (c.paid) hkdPaid += toCents(c.amount); else hkdUnpaid += toCents(c.amount); }
    }); });
    var foodJpy = 0, foodHkd = 0, foodN = 0, byCat = {};
    (d.food || []).forEach(function (f) {
      if (f.amount == null) return;
      foodN++;
      var b = byCat[catOf(f)] || (byCat[catOf(f)] = { jpy: 0, hkd: 0, n: 0 });
      if (ownAmt(f) > 0) b.n++;
      if (f.currency === "HKD") { hkdPaid += toCents(f.amount); foodHkd += toCents(f.amount); b.hkd += toCents(ownAmt(f)); }
      else { jpyPaid += f.amount; foodJpy += f.amount; b.jpy += ownAmt(f); }
    });
    itemRecords(d).forEach(function (o) { // 總數上面已經計咗，呢度只加落類別小計
      var f = o.f, b = byCat[f.cat] || (byCat[f.cat] = { jpy: 0, hkd: 0, n: 0 });
      if (ownAmt(f) > 0) b.n++;
      if (f.currency === "HKD") b.hkd += toCents(ownAmt(f)); else b.jpy += ownAmt(f);
    });
    var conv = null;
    if (fx && fx.rate) {
      var jp = Math.round(jpyPaid * fx.rate * 100), ju = Math.round(jpyUnpaid * fx.rate * 100);
      conv = { paid: hkdPaid + jp, unpaid: hkdUnpaid + ju };
      conv.total = conv.paid + conv.unpaid;
    }
    return { hkdPaid: hkdPaid, hkdUnpaid: hkdUnpaid, jpyPaid: jpyPaid, jpyUnpaid: jpyUnpaid, unknown: unknown, conv: conv,
      foodJpy: foodJpy, foodHkd: foodHkd, foodN: foodN, byCat: byCat,
      any: hkdPaid + hkdUnpaid + jpyPaid + jpyUnpaid > 0 || unknown > 0 || foodN > 0 };
  }

  /* ---------- helpers ---------- */
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function cur() { return draft || data; }
  function cfg() { try { return JSON.parse(lsGet(CFG_KEY) || "null"); } catch (e) { return null; } }
  function canEdit() { return !!(cfg() && cfg().token) || location.hash === "#edit"; }

  function el(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.indexOf("on") === 0) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(e, x); }); return; }
    e.append(c instanceof Node ? c : String(c));
  }

  function jstToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function md(iso) { var p = iso.split("-"); return (+p[1]) + "月" + (+p[2]) + "日"; }
  function dow(iso) { var p = iso.split("-"); return WD[new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay()]; }
  function dayDiff(a, b) {
    var pa = a.split("-"), pb = b.split("-");
    return Math.round((Date.UTC(+pb[0], +pb[1] - 1, +pb[2]) - Date.UTC(+pa[0], +pa[1] - 1, +pa[2])) / 86400000);
  }
  function phase() {
    var now = Date.now(), t = cur().trip;
    if (now < Date.parse(t.depart)) return "before";
    if (now < Date.parse(t["return"])) return "during";
    return "after";
  }
  function valid(d) { return d && d.trip && Array.isArray(d.days) && Array.isArray(d.route); }

  /* ---------- loading & sync ---------- */
  function ghApi(c) {
    return "https://api.github.com/repos/" + encodeURIComponent(c.owner) + "/" + encodeURIComponent(c.repo) + "/contents/trip.json";
  }
  // 回傳 { d: 行程, cached: 係咪 service worker 離線時俾嘅舊檔 }
  function fetchPages() {
    return fetch(DATA_URL + "?t=" + Date.now(), { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("http " + r.status);
      var cached = r.headers.get("X-From-Cache") === "1";
      return r.json().then(function (d) { return { d: d, cached: cached }; });
    });
  }
  function fetchFresh() {
    var c = cfg();
    if (!c || !c.token || !c.owner || !c.repo) return fetchPages();
    return fetch(ghApi(c) + "?ref=" + encodeURIComponent(c.branch || "main") + "&t=" + Date.now(), {
      headers: { Authorization: "Bearer " + c.token, Accept: "application/vnd.github.raw+json" }, cache: "no-store"
    }).then(function (r) { if (!r.ok) throw new Error("gh " + r.status); return r.json(); })
      .then(function (d) { return { d: d, cached: false }; })
      .catch(function () { return fetchPages(); });
  }
  function load(first) {
    return fetchFresh().then(function (res) {
      var d = res.d, wasOffline = offline;
      if (!valid(d)) throw new Error("bad data");
      offline = res.cached;
      var older = !!data && Date.parse(d.updatedAt) < Date.parse(data.updatedAt);
      // 比較內容而唔係淨係睇 updatedAt，咁直接喺 GitHub 手改都會見到
      var changed = !older && (!data || JSON.stringify(d) !== JSON.stringify(data));
      if (changed) {
        if (data && !first) justUpdated = true;
        data = d; lsSet(CACHE_KEY, JSON.stringify(d));
        dropCleanDraft();
      }
      if (changed || first || offline !== wasOffline) render();
    }).catch(function () {
      offline = true;
      if (!data) {
        try { var c = JSON.parse(lsGet(CACHE_KEY) || "null"); if (valid(c)) data = c; } catch (e) {}
      }
      if (data) render();
      else document.getElementById("app").replaceChildren(el("p", { style: "padding:24px" }, "載入唔到行程。檢查下網絡，或者 trip.json 有冇格式錯誤，再重新打開。"));
    });
  }

  /* ---------- hero ---------- */
  function fmtLeft(ms) {
    var m = Math.max(0, Math.floor(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    if (d > 0) return "仲有 " + d + " 日 " + h + " 小時";
    if (h > 0) return "仲有 " + h + " 小時 " + mm + " 分鐘";
    return "仲有 " + mm + " 分鐘";
  }
  function heroContent() {
    var d = cur(), ph = phase(), today = jstToday();
    if (ph === "before") {
      return [el("p", { class: "hero-big" }, fmtLeft(Date.parse(d.trip.depart) - Date.now())),
        el("p", { class: "hero-sub" }, "就出發：" + d.trip.departText + "。")];
    }
    if (ph === "during") {
      var n = dayDiff(d.trip.startDate, today) + 1;
      var day = d.days.filter(function (x) { return x.date === today; })[0];
      var total = dayDiff(d.trip.startDate, d.days[d.days.length - 1].date) + 1;
      return [el("p", { class: "hero-big" }, "旅程第 " + n + " 日"),
        el("p", { class: "hero-sub" }, "共 " + total + " 日。" + (day ? "今日：" + day.title : "")),
        day ? el("button", { class: "hero-jump", type: "button", onclick: function () { jumpTo(today); } }, "睇今日行程") : null];
    }
    return [el("p", { class: "hero-big" }, "已經返到香港"), el("p", { class: "hero-sub" }, d.trip.returnText + "。")];
  }
  function fillHero() {
    if (!heroBox) return;
    heroBox.replaceChildren(); add(heroBox, heroContent()); // add() 會跳過 null，replaceChildren 會印個「null」字出嚟
  }
  function tickHero() {
    if (!data) return;
    fillHero();
    var t = jstToday();
    if (lastToday && t !== lastToday) render();
    lastToday = t;
  }

  /* ---------- side panel ---------- */
  // 路線圖直接跟每日標題走，改標題就會變；「A → B」分做兩個站，「未定」同出發前嘅日子唔顯示。
  function stations(d) {
    var out = [];
    d.days.forEach(function (x) {
      if (x.date < d.trip.startDate) return;
      String(x.title || "").split(/\s*(?:→|➜|⇒|->)\s*/).forEach(function (n) {
        n = n.trim().replace(/\s*(朝早|上午|中午|下午|下晝|傍晚|夜晚|晚上|全日)$/, "").replace(/^(返|去)(?=.{2})/, "").trim();
        if (!n || n === "未定") return;
        var last = out[out.length - 1];
        if (last && last.name === n && last.date === x.date) return;
        out.push({ name: n, date: x.date });
      });
    });
    return out.length ? out : d.route;
  }
  function routeIndex(d, stops) {
    var ph = phase();
    if (ph === "before") return -1;
    if (ph === "after") return stops.length;
    var t = jstToday(), idx = -1;
    stops.forEach(function (s, i) { if (s.date <= t) idx = i; });
    return idx;
  }
  function isStandalone() {
    return matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  }
  function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }
  function renderTip() {
    if (lsGet(TIPKEY) || isStandalone() || canEdit()) return null;
    var text = installEvt ? "裝落部機，好似 app 咁開，冇網都睇到。"
      : isIOS() ? "想好似 app 咁開？用 Safari 打開，㩒底部嘅分享掣，再揀「加至主畫面」。"
      : "想好似 app 咁開？用 Chrome 打開，㩒右上角 ⋮，揀「安裝應用程式」或「加到主畫面」。";
    var tip = el("div", { class: "tip" },
      el("p", null, text),
      installEvt ? el("button", { class: "install", type: "button", onclick: function () {
        var ev = installEvt; installEvt = null; ev.prompt();
        ev.userChoice.then(function () { render(); }, function () { render(); });
      } }, "安裝") : null,
      el("button", { type: "button", "aria-label": "收埋提示", onclick: function () { lsSet(TIPKEY, "1"); tip.remove(); } }, "×"));
    return tip;
  }
  function toggleEdit() {
    if (!cfg() || !cfg().token) { openSetupDialog(); return; }
    keepPlace(function () { editing = !editing; render(); });
  }
  // 開關編輯會多咗或者少咗啲掣，令版面跳位；認住而家睇緊嗰日，轉完放返喺同一個位置
  function keepPlace(change) {
    var mark = null, top = 0;
    byHand = false;
    if (window.scrollY > 200) document.querySelectorAll(".main .day").forEach(function (x) {
      var b = x.getBoundingClientRect();
      if (!mark && b.bottom > 90) { mark = x.id; top = b.top; }
    });
    change();
    var e = mark && document.getElementById(mark);
    if (e) window.scrollBy({ top: e.getBoundingClientRect().top - top, behavior: "instant" });
  }
  function renderSide(d) {
    var head = el("div", { class: "trip-head" },
      el("p", { class: "trip-name" }, d.trip.title + "，" + md(d.trip.startDate) + "至" + md(d.days[d.days.length - 1].date)),
      canEdit() ? el("button", { class: "edit-toggle", type: "button", "aria-pressed": editing ? "true" : "false",
        onclick: toggleEdit }, editing ? "完成編輯" : "編輯行程") : null);
    heroBox = el("div", { class: "hero", "aria-live": "polite" });
    fillHero();

    var upd = new Date(data.updatedAt);
    var updText = isNaN(upd) ? "" : upd.toLocaleString("zh-HK", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
    var lines = [el("p", { class: "sync-note" }, "最後更新 " + updText + "。有新改動會自動載入。")];
    if (offline) lines.push(el("p", { class: "status-line warn" }, "而家離線，顯示緊上次儲低嘅版本。"));
    else if (justUpdated) lines.push(el("p", { class: "status-line" }, "啱啱載入咗最新行程。"));

    var stops = stations(d), ri = routeIndex(d, stops);
    var route = el("ol", { class: "route", "aria-label": "路線，㩒站名可以跳去嗰日" }, stops.map(function (s, i) {
      var cls = "stn" + (i < ri ? " done" : i === ri ? " current" : "");
      return el("li", { class: cls, "aria-current": i === ri ? "step" : null },
        el("button", { class: "stn-go", type: "button", onclick: function () { jumpTo(s.date); } },
          el("span", { class: "stn-dot", "aria-hidden": "true" }),
          el("span", { class: "stn-label" }, el("span", { class: "stn-name" }, s.name), el("span", { class: "stn-date" }, md(s.date)))));
    }));
    var today = jstToday();
    var index = el("ul", { class: "day-index", "aria-label": "跳去日子" }, d.days.map(function (x) {
      return el("li", null, el("a", { href: "#d-" + x.date, class: x.date === today ? "today" : null,
        onclick: function (ev) { ev.preventDefault(); jumpTo(x.date); } }, md(x.date)));
    }));
    return el("aside", { class: "side" }, head, heroBox, lines, renderTip(), renderSpend(d), route, index);
  }

  function renderSpend(d) {
    var s = spending(d);
    if (!s.any) return null;
    var big, sub = [];
    if (s.conv) {
      big = fmtMoney(s.conv.unpaid / 100, "HKD");
      sub.push("已俾 " + fmtMoney(s.conv.paid / 100, "HKD") + "，總數 " + fmtMoney(s.conv.total / 100, "HKD"));
    } else {
      var parts = [];
      if (s.jpyUnpaid) parts.push(fmtMoney(s.jpyUnpaid, "JPY"));
      if (s.hkdUnpaid) parts.push(fmtMoney(s.hkdUnpaid / 100, "HKD"));
      big = parts.join(" ＋ ") || "HK$0";
    }
    var detail = [];
    function line(label, unpaid, paid) {
      if (!unpaid && !paid) return;
      if (!unpaid) detail.push(label + "：全部已俾 " + paid);
      else if (!paid) detail.push(label + "：未俾 " + unpaid);
      else detail.push(label + "：未俾 " + unpaid + "，已俾 " + paid);
    }
    line("日圓", s.jpyUnpaid && fmtMoney(s.jpyUnpaid, "JPY"), s.jpyPaid && fmtMoney(s.jpyPaid, "JPY"));
    line("港幣", s.hkdUnpaid && fmtMoney(s.hkdUnpaid / 100, "HKD"), s.hkdPaid && fmtMoney(s.hkdPaid / 100, "HKD"));
    CATS.forEach(function (c) { var b = s.byCat[c[0]]; if (b && b.n) detail.push("其中" + c[1] + "：" + foodTotalText(b.jpy, b.hkd) + "（" + b.n + " 次）"); });
    var px = sumPart(foodList(d, null), proxyAmt);
    if (px.jpy || px.hkd) detail.push("其中代購：" + foodTotalText(px.jpy, px.hkd));
    var rateLine = s.conv
      ? "按 100 日圓 = HK$" + (fx.rate * 100).toFixed(2) + " 計" + (fx.date ? "（" + md(fx.date) + " 參考匯率）" : "")
      : "攞唔到匯率，日圓同港幣分開計。";
    return el("section", { class: "spend", "aria-label": "支出" },
      el("p", { class: "spend-label" }, "仲要俾"),
      el("p", { class: "spend-big money" }, big),
      sub.map(function (t) { return el("p", { class: "spend-sub money" }, t); }),
      el("div", { class: "spend-rule", "aria-hidden": "true" }),
      detail.map(function (t) { return el("p", { class: "spend-detail money" }, t); }),
      s.unknown ? el("p", { class: "spend-detail" }, "另有 " + s.unknown + " 項金額未知，未計入。") : null,
      el("p", { class: "spend-rate" }, rateLine),
      el("button", { class: "spend-filter", type: "button", onclick: function () { filter = "unpaid"; render(); jumpFirstUnpaid(); } }, "睇未俾嘅項目"));
  }
  function foodTotalText(jpy, hkdCents) {
    var parts = [];
    if (jpy) parts.push(fmtMoney(jpy, "JPY"));
    if (hkdCents) parts.push(fmtMoney(hkdCents / 100, "HKD"));
    var t = parts.join(" ＋ ") || "¥0";
    if (jpy && fx && fx.rate) t += "，約 " + fmtMoney((Math.round(jpy * fx.rate * 100) + hkdCents) / 100, "HKD");
    return t;
  }
  // 行程項目可以同時記入消費：cost.cat 有寫類別而又已俾，就喺消費度一齊顯示。
  // 錢只存喺行程項目一個地方，所以總數唔會計兩次，改一邊另一邊即刻跟住變。
  function inLedger(c) { return !!c && !!c.cat && !!c.paid && hasAmount(c); }
  function itemRecords(d) {
    var out = [];
    d.days.forEach(function (x, di) { x.items.forEach(function (it, ii) {
      if (inLedger(it.cost)) out.push({ f: { date: x.date, time: it.time, name: it.title, cat: it.cost.cat, amount: it.cost.amount, currency: it.cost.currency, proxy: it.cost.proxy }, di: di, ii: ii });
    }); });
    return out;
  }
  function openRecord(o) { if (o.di != null) openItemDialog(o.di, o.ii); else openFoodDialog(o.idx); }
  function foodList(d, date) {
    return (d.food || []).map(function (f, idx) { return { f: f, idx: idx }; }).concat(itemRecords(d))
      .filter(function (o) { return date == null || o.f.date === date; })
      .sort(function (a, b) { return foodCmp(a.f, b.f); });
  }
  // 按日子，再按幾點排；冇時間嘅排喺嗰日最前
  function foodCmp(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    var x = slotMin(a.time), y = slotMin(b.time);
    return (x == null ? -1 : x) - (y == null ? -1 : y);
  }
  function sumPart(list, part) {
    var j = 0, h = 0;
    list.forEach(function (o) { if (o.f.amount == null) return; if (o.f.currency === "HKD") h += toCents(part(o.f)); else j += part(o.f); });
    return { jpy: j, hkd: h };
  }
  function plainTotal(t) {
    return [t.jpy ? fmtMoney(t.jpy, "JPY") : "", t.hkd ? fmtMoney(t.hkd / 100, "HKD") : ""].filter(Boolean).join(" ＋ ") || "¥0";
  }
  function approxHkd(t) { return t.jpy && fx && fx.rate ? "約 " + fmtMoney((Math.round(t.jpy * fx.rate * 100) + t.hkd) / 100, "HKD") : ""; }
  function renderFoodStrip(d, date) {
    var list = foodList(d, date);
    if (!list.length && !editing) return null;
    var own = sumPart(list, ownAmt), px = sumPart(list, proxyAmt), hasPx = px.jpy || px.hkd;
    return el("div", { class: "food-strip" },
      el("span", { class: "food-label" }, "消費"),
      list.map(function (o) {
        var inner = [catOf(o.f) !== "food" ? el("span", { class: "chip-cat" }, catLabel(catOf(o.f))) : null,
          el("span", null, o.f.name),
          ownAmt(o.f) > 0 || !proxyAmt(o.f) ? el("span", { class: "money" }, fmtMoney(ownAmt(o.f), o.f.currency)) : null,
          proxyAmt(o.f) ? el("span", { class: "chip-px" }, proxyLabel(o.f)) : null,
          proxyAmt(o.f) ? el("span", { class: "money" }, fmtMoney(proxyAmt(o.f), o.f.currency)) : null];
        return editing
          ? el("button", { class: "food-chip", type: "button", "data-rec": o.f.id, onclick: function () { openRecord(o); } }, inner)
          : el("span", { class: "food-chip", "data-rec": o.f.id }, inner);
      }),
      editing ? el("button", { class: "food-chip add", type: "button", "aria-label": "加消費", onclick: function () { openFoodDialog(-1, { date: date }); } }, "＋ 消費") : null,
      list.length > 1 ? el("span", { class: "food-sub money" }, (hasPx ? "自己 " : "小計 ") + foodTotalText(own.jpy, own.hkd) + (hasPx ? "；代購 " + plainTotal(px) : "")) : null);
  }
  var ledgerTab = "own"; // own：自己消費；proxy：代購
  function renderFoodView(d) {
    var every = foodList(d, null), own = sumPart(every, ownAmt), px = sumPart(every, proxyAmt);
    var part = ledgerTab === "proxy" ? proxyAmt : ownAmt;
    // 一張單可以一部分自己、一部分代購，兩邊都會見到，各自淨係計自己嗰份
    var all = every.filter(function (o) { return ledgerTab === "proxy" ? proxyAmt(o.f) > 0 : ownAmt(o.f) > 0 || !proxyAmt(o.f); });
    var dates = [];
    all.forEach(function (o) { if (dates.indexOf(o.f.date) < 0) dates.push(o.f.date); });
    function tab(key, label, t) {
      return el("button", { class: "ledger-tab", type: "button", "aria-pressed": ledgerTab === key ? "true" : "false", onclick: function () { ledgerTab = key; render(); } },
        el("span", { class: "spend-label" }, label), el("span", { class: "ledger-sum money" }, plainTotal(t)), el("span", { class: "spend-sub money" }, approxHkd(t) || "\u00a0"));
    }
    function groups(keys, keyOf, nameOf) {
      return keys.map(function (k) {
        var l = all.filter(function (o) { return keyOf(o) === k; });
        return l.length ? nameOf(k) + " " + plainTotal(sumPart(l, part)) : null;
      }).filter(Boolean).join("　");
    }
    var who = [];
    if (ledgerTab === "proxy") all.forEach(function (o) { var w = o.f.proxy.who || ""; if (who.indexOf(w) < 0) who.push(w); });
    return el("div", { class: "food-view" },
      el("div", { class: "food-total" },
        el("div", { class: "ledger-tabs", role: "group", "aria-label": "自己消費定代購" }, tab("own", "自己消費", own), tab("proxy", "代購", px)),
        all.length ? el("p", { class: "spend-detail cat-line" }, ledgerTab === "proxy"
          ? groups(who, function (o) { return o.f.proxy.who || ""; }, function (k) { return k || "未寫名"; })
          : groups(CATS.map(function (c) { return c[0]; }), function (o) { return catOf(o.f); }, catLabel))
          : el("p", { class: "spend-detail cat-line" }, ledgerTab === "proxy" ? "未有代購記錄。" : "未有記錄。"),
        el("div", { class: "ledger-actions" },
          editing ? el("button", { class: "add-item food-add", type: "button", onclick: function () { openFoodDialog(-1, ledgerTab === "proxy" ? { cat: "shop", proxy: { amount: 0, who: "" } } : {}); } }, ledgerTab === "proxy" ? "＋ 加代購" : "＋ 加消費") : null,
          canEdit() ? el("button", { class: "add-item food-add", type: "button", onclick: exportCsv }, "匯出 CSV（埋數用）") : null)),
      dates.map(function (date) {
        var list = all.filter(function (o) { return o.f.date === date; }), t = sumPart(list, part);
        return el("section", { class: "day", id: "f-" + date },
          el("div", { class: "day-head" },
            el("h2", { class: "day-date" }, md(date)),
            el("span", { class: "day-dow" }, "（" + dow(date) + "）"),
            el("span", { class: "day-title money" }, foodTotalText(t.jpy, t.hkd))),
          el("ul", { class: "food-rows" }, list.map(function (o) {
            var attrs = { class: "food-row", "data-rec": o.f.id };
            if (editing) {
              attrs.tabindex = "0"; attrs.role = "button"; attrs["aria-label"] = "編輯：" + o.f.name;
              attrs.onclick = function () { openRecord(o); };
              attrs.onkeydown = function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openRecord(o); } };
            }
            return el("li", attrs,
              el("span", { class: "time" }, normTime(o.f.time)),
              el("span", { class: "food-name" }, catOf(o.f) !== "food" ? el("span", { class: "chip-cat" }, catLabel(catOf(o.f))) : null,
                ledgerTab === "proxy" && o.f.proxy.who ? el("span", { class: "chip-px" }, o.f.proxy.who) : null, o.f.name,
                proxyAmt(o.f) && ownAmt(o.f) > 0 ? el("small", { class: "split" }, "成張單 " + fmtMoney(o.f.amount, o.f.currency) + (ledgerTab === "proxy" ? "，自己 " + fmtMoney(ownAmt(o.f), o.f.currency) : "，代購 " + fmtMoney(proxyAmt(o.f), o.f.currency))) : null),
              el("span", { class: "money food-amt" }, fmtMoney(part(o.f), o.f.currency)));
          })));
      }));
  }
  function exportCsv() {
    var d = cur(), rows = [];
    function hk(a, c) { return c === "HKD" ? a : (fx && fx.rate ? Math.round(a * fx.rate * 100) / 100 : ""); }
    d.days.forEach(function (x) { x.items.forEach(function (it) {
      var c = it.cost;
      if (!c || c.includedIn || c.amount == null) return;
      rows.push([x.date, normTime(it.time), inLedger(c) ? catLabel(c.cat) : "行程", it.title, c.amount, c.currency, c.paid ? "已俾" : "未俾", hk(c.amount, c.currency), ownAmt(c), proxyAmt(c) || "", (c.proxy && c.proxy.who) || ""]);
    }); });
    (d.food || []).forEach(function (f) {
      if (f.amount == null) return;
      rows.push([f.date, normTime(f.time), catLabel(catOf(f)), f.name, f.amount, f.currency, "已俾", hk(f.amount, f.currency), ownAmt(f), proxyAmt(f) || "", (f.proxy && f.proxy.who) || ""]);
    });
    rows.sort(function (a, b) { return (a[0] + slotKey(a[1])).localeCompare(b[0] + slotKey(b[1])); });
    rows.unshift(["日期", "時間", "類別", "項目", "金額", "貨幣", "已俾", "約港幣" + (fx && fx.rate ? "（100日圓=HK$" + (fx.rate * 100).toFixed(2) + "）" : ""), "自己金額", "代購金額", "幫邊個"]);
    var csv = rows.map(function (r) { return r.map(function (v) { v = String(v == null ? "" : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(","); }).join("\r\n");
    var blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
    var a = el("a", { href: URL.createObjectURL(blob), download: "日本之旅支出.csv" });
    document.body.append(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  function slotKey(t) { var k = slotMin(t); return k == null ? "9999" : ("0000" + k).slice(-4); }
  function jumpFirstUnpaid() {
    setTimeout(function () { var m = document.querySelector(".main .day"); if (m) m.scrollIntoView({ block: "start" }); }, 30);
  }
  function renderCost(c) {
    if (!c) return null;
    if (c.includedIn) return el("p", { class: "cost" }, el("span", { class: "cost-inc" }, "費用已計喺" + c.includedIn));
    return el("p", { class: "cost" },
      el("span", { class: "money cost-amt" }, c.amount == null ? "金額未知" : (c.approx ? "約 " : "") + fmtMoney(c.amount, c.currency)),
      c.label ? el("span", { class: "cost-label" }, c.label) : null,
      el("span", { class: c.paid ? "stamp" : "unpaid" }, c.paid ? "已俾" : "未俾"),
      proxyAmt(c) ? el("span", { class: "chip-px" }, proxyLabel(c) + (ownAmt(c) > 0 ? " " + fmtMoney(proxyAmt(c), c.currency) : "")) : null);
  }

  /* ---------- main ---------- */
  function counts(d) {
    var c = { all: 0, booked: 0, planned: 0, tbd: 0, unpaid: 0, food: foodList(d, null).length };
    d.days.forEach(function (x) { x.items.forEach(function (it) { c.all++; c[it.status] = (c[it.status] || 0) + 1; if (isUnpaid(it.cost)) c.unpaid++; }); });
    return c;
  }
  function renderChips(d) {
    var c = counts(d);
    var defs = [["all", "全部"], ["booked", "已book"], ["planned", "已計劃"], ["tbd", "未定"], ["unpaid", "未俾錢"], ["food", "消費"]];
    return el("div", { class: "chips", role: "group", "aria-label": "按狀態篩選" }, defs.map(function (p) {
      return el("button", { class: "chip", type: "button", "aria-pressed": filter === p[0] ? "true" : "false",
        onclick: function () { filter = p[0]; render(); } },
        p[0] !== "all" && p[0] !== "unpaid" && p[0] !== "food" ? el("i", { class: p[0], "aria-hidden": "true" }) : null, p[1], el("span", { class: "n" }, c[p[0]] || 0));
    }));
  }
  // 當日已俾嘅錢：行程加消費。itemRecords 已經包喺行程入面，所以只加 food[]，唔會計兩次。
  // 港幣多數係預先俾咗嘅機票酒店，所以分開寫，唔同日圓撈埋。
  function dayPaid(d, day) {
    var list = [];
    day.items.forEach(function (it) { if (hasAmount(it.cost) && it.cost.paid) list.push({ f: it.cost }); });
    (d.food || []).forEach(function (f) { if (f.date === day.date && f.amount != null) list.push({ f: f }); });
    var own = sumPart(list, ownAmt), px = sumPart(list, proxyAmt), lines = [], label = px.jpy || px.hkd ? "當日自己 " : "當日已俾 ";
    if (own.jpy) lines.push(label + foodTotalText(own.jpy, 0));
    if (own.hkd) lines.push((own.jpy ? "另外港幣 " : label) + fmtMoney(own.hkd / 100, "HKD"));
    if (px.jpy || px.hkd) lines.push("代購 " + foodTotalText(px.jpy, px.hkd));
    return lines.map(function (t) { return el("p", { class: "day-paid money" }, t); });
  }
  function renderDay(day, di) {
    var today = jstToday(), ph = phase();
    var items = orderItems(day.items.map(function (it, ii) { return { it: it, ii: ii }; }))
      .filter(function (o) { return filter === "all" || (filter === "unpaid" ? isUnpaid(o.it.cost) : o.it.status === filter); });
    if (!items.length && !(editing && filter === "all")) return null;
    var past = (ph === "during" && day.date < today) || ph === "after";
    return el("section", { class: "day" + (past ? " past" : ""), id: "d-" + day.date, "aria-labelledby": "h-" + day.date },
      el("div", { class: "day-head" },
        el("h2", { class: "day-date", id: "h-" + day.date }, md(day.date)),
        el("span", { class: "day-dow" }, "（" + dow(day.date) + "）"),
        el("span", { class: "day-title" }, day.title),
        day.date === today && ph === "during" ? el("span", { class: "today-tag" }, "今日") : null,
        editing ? el("span", { class: "day-tools" }, el("button", { class: "mini", type: "button", onclick: function () { openDayDialog(di); } }, "改標題")) : null,
        filter === "all" ? dayPaid(cur(), day) : null),
      el("ol", { class: "items" }, items.map(function (o) {
        var it = o.it, attrs = { class: "item", "data-s": it.status };
        if (editing) {
          attrs.tabindex = "0"; attrs.role = "button"; attrs["aria-label"] = "編輯：" + it.title;
          attrs.onclick = function () { openItemDialog(di, o.ii); };
          attrs.onkeydown = function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openItemDialog(di, o.ii); } };
        }
        return el("li", attrs,
          el("div", { class: "time" }, normTime(it.time)),
          el("div", { class: "rail", "aria-hidden": "true" }, el("span", { class: "mark" })),
          el("div", { class: "body" },
            el("h3", null, it.title), el("span", { class: "badge " + it.status }, LABEL[it.status] || it.status),
            renderCost(it.cost),
            it.note ? el("p", { class: "note" }, it.note) : null));
      })),
      editing ? el("button", { class: "add-item", type: "button", onclick: function () { openItemDialog(di, -1); } }, "＋ 加項目") : null,
      filter === "all" ? renderFoodStrip(cur(), day.date) : null);
  }
  function renderMain(d) {
    if (filter === "food") {
      return el("main", { class: "main" + (editing ? " editing" : "") }, renderChips(d), editing ? renderScan() : null, renderFoodView(d));
    }
    var days = d.days.map(renderDay).filter(Boolean);
    return el("main", { class: "main" + (editing ? " editing" : "") }, renderChips(d), editing ? renderScan() : null,
      days.length ? days : el("p", { class: "empty" }, "呢個狀態暫時冇項目。揀「全部」睇返成個行程。"),
      el("p", { class: "owner-link" },
        canEdit() ? null : el("button", { type: "button", onclick: openSetupDialog }, "行程主人登入"),
        el("span", { class: "app-version" }, "版本 " + APP_VERSION)));
  }

  /* ---------- drafts & saving to GitHub ---------- */
  function stripMeta(d) { var c = clone(d); delete c._base; delete c._snap; return c; }
  // 同開始編輯嗰刻嘅版本比，唔好同 data 比：data 會被背景更新換走
  function hasChanges() { return !!draft && JSON.stringify(stripMeta(draft)) !== JSON.stringify(draft._snap || data); }
  function dropCleanDraft() { if (draft && !hasChanges()) { draft = null; lsDel(DRAFT_KEY); } }
  function ensureDraft() { if (!draft) { draft = clone(data); draft._base = data.updatedAt; draft._snap = clone(data); } return draft; }
  function byId(arr) { var m = {}; (arr || []).forEach(function (x) { if (x && x.id) m[x.id] = x; }); return m; }
  // 視窗開住嗰陣背景可能換咗新版，所以儲存時先用日子同 id 搵返，唔好用開窗嗰刻嘅位置
  function dayOf(d, date) { return d.days.filter(function (x) { return x.date === date; })[0] || null; }
  function locate(list, orig, hint) {
    if (!orig) return -1;
    if (!orig.id) {
      var j = JSON.stringify(orig);
      if (JSON.stringify(list[hint]) === j) return hint;
      for (var k = 0; k < list.length; k++) if (JSON.stringify(list[k]) === j) return k;
      return -1;
    }
    for (var i = 0; i < list.length; i++) if (list[i].id === orig.id) return i;
    return -1;
  }
  function putItem(date, orig, hint, obj) {
    var dd = dayOf(ensureDraft(), date);
    if (!dd) { flash("行程入面已經冇咗 " + md(date) + "，今次改動未有儲存。"); return false; }
    var i = locate(dd.items, orig, hint);
    if (i >= 0) dd.items[i] = obj; else dd.items.splice(insertAt(dd.items, obj.time), 0, obj);
    return true;
  }
  function removeItem(date, orig, hint) {
    var dd = dayOf(ensureDraft(), date), i = dd ? locate(dd.items, orig, hint) : -1;
    if (i >= 0) dd.items.splice(i, 1);
  }
  function mergeList(b, m, t, insert) {
    var noBase = b == null, B = byId(b), M = byId(m), list = clone(t || []);
    Object.keys(B).forEach(function (id) { if (!M[id]) list = list.filter(function (x) { return x.id !== id; }); });
    (m || []).forEach(function (x) {
      var bx = B[x.id], i = -1;
      list.forEach(function (y, k) { if (y.id === x.id) i = k; });
      if (noBase) { if (i < 0) insert(list, clone(x)); else if (JSON.stringify(list[i]) !== JSON.stringify(x)) list[i] = clone(x); }
      else if (!bx) { if (i < 0) insert(list, clone(x)); }
      else if (JSON.stringify(bx) !== JSON.stringify(x)) { if (i >= 0) list[i] = clone(x); else insert(list, clone(x)); }
    });
    return list;
  }
  function mergeTrip(base, mine, theirs) {
    var out = clone(theirs);
    function day(arr, date) { return (arr || []).filter(function (x) { return x.date === date; })[0]; }
    out.days.forEach(function (dy) {
      var bd = base ? day(base.days, dy.date) : null, md = day(mine.days, dy.date);
      if (!md) return;
      if (bd && md.title !== bd.title) dy.title = md.title;
      dy.items = mergeList(base ? (bd ? bd.items : []) : null, md.items, dy.items, function (list, x) { list.splice(insertAt(list, x.time), 0, x); });
    });
    out.food = mergeList(base ? (base.food || []) : null, mine.food, theirs.food, function (list, x) { list.push(x); });
    out.food.sort(foodCmp);
    return out;
  }
  // 每次改完都行呢個：收好草稿，再自動儲存去 GitHub，唔使再㩒多次
  function commit() { saveDraft(); render(); if (hasChanges()) save(); }
  // 上次未儲存到（冇網絡之類），返到線、返到前台或者定時再試
  function retrySave() { if (canRetry && !saving && hasChanges() && cfg() && cfg().token) save(); }
  function saveDraft() { dropCleanDraft(); if (draft) lsSet(DRAFT_KEY, JSON.stringify(draft)); else lsDel(DRAFT_KEY); }
  function restoreDraft() {
    try {
      var d = JSON.parse(lsGet(DRAFT_KEY) || "null");
      if (d && valid(d)) { draft = d; dropCleanDraft(); editing = canEdit() && !!draft; } else lsDel(DRAFT_KEY);
    } catch (e) { lsDel(DRAFT_KEY); }
  }
  // 還原啱啱嗰次改動；期間其他人加咗嘅嘢照留低
  function undoLast() {
    if (!undo || saving || hasChanges()) return;
    var u = undo; undo = null;
    ensureDraft();
    var base = draft._base, snap = draft._snap;
    draft = mergeTrip(u.after, u.before, stripMeta(draft)); draft._base = base; draft._snap = snap;
    commit();
  }
  function renderBar() {
    if (saving) return el("div", { class: "bar", role: "status" }, el("p", null, "儲存緊…"));
    if (!hasChanges()) return barMsg ? el("div", { class: "bar", role: "status" }, el("p", null, barMsg),
      undo && canEdit() ? el("button", { class: "ghost", type: "button", onclick: undoLast }, "還原") : null) : null;
    return el("div", { class: "bar", role: "region", "aria-label": "未儲存到" },
      el("p", null, barMsg || (canRetry ? "未儲存到，有網絡會自動再試。" : "未儲存到，朋友暫時睇唔到。")),
      el("button", { class: "ghost", type: "button", onclick: function () { draft = null; barMsg = ""; saveDraft(); render(); } }, "放棄改動"),
      el("button", { class: "primary", type: "button", onclick: save }, "再試"));
  }
  function b64(str) {
    var bytes = new TextEncoder().encode(str), bin = "";
    for (var i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function unb64(s) {
    var bin = atob(s.replace(/\n/g, "")), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function flash(msg, ms) { barMsg = msg; render(); clearTimeout(flashTimer); flashTimer = setTimeout(function () { barMsg = ""; undo = null; render(); }, ms || 7000); }
  function save() {
    var c = cfg();
    if (!c || !c.token) { openSetupDialog(); return; }
    if (saving) { saveAgain = true; return; } // 上一次未完，完咗會自動再儲多次
    if (!hasChanges()) return;
    var sent = clone(draft), next = stripMeta(sent);
    var api = ghApi(c);
    var headers = { Authorization: "Bearer " + c.token, Accept: "application/vnd.github+json" };
    saving = true; barMsg = ""; render();
    fetch(api + "?ref=" + encodeURIComponent(c.branch || "main"), { headers: headers, cache: "no-store" })
      .then(function (r) { if (!r.ok) throw { status: r.status }; return r.json(); })
      .then(function (file) {
        var remote = null;
        try { remote = JSON.parse(unb64(file.content)); } catch (e) {}
        // 比較內容：手改 trip.json 冇改 updatedAt 都要合併，唔好冚咗
        var moved = sent._snap ? JSON.stringify(remote) !== JSON.stringify(sent._snap) : !!remote && remote.updatedAt !== sent._base;
        if (remote && valid(remote) && moved) {
          next = mergeTrip(sent._snap || null, stripMeta(sent), remote);
        }
        next.updatedAt = new Date().toISOString();
        return fetch(api, { method: "PUT", headers: headers, body: JSON.stringify({
          message: "更新行程 " + new Date().toLocaleString("zh-HK"), branch: c.branch || "main",
          sha: file.sha, content: b64(JSON.stringify(next, null, 2) + "\n") }) });
      })
      .then(function (r) {
        if (!r.ok) throw { status: r.status };
        // 儲存期間又改過嘢：將嗰啲改動搬上新版本，唔好一齊清走
        var mine = draft && stripMeta(draft), before = stripMeta(sent);
        undo = sent._snap ? { before: sent._snap, after: before } : null;
        data = next; draft = null; saving = false;
        if (mine && JSON.stringify(mine) !== JSON.stringify(before)) {
          draft = mergeTrip(before, mine, next); draft._base = next.updatedAt; draft._snap = clone(next);
        }
        saveDraft(); lsSet(CACHE_KEY, JSON.stringify(next));
        saveAgain = false; canRetry = true; conflicts = 0;
        if (hasChanges()) { save(); return; }
        flash("已儲存", 8000);
      })
      .catch(function (err) {
        saving = false; saveAgain = false;
        var s = err && err.status;
        // 同另一次儲存撞正：隔一陣自動再嚟，會重新合併
        if ((s === 409 || s === 422) && conflicts < 3) { conflicts++; render(); setTimeout(retrySave, 1500 * conflicts); return; }
        conflicts = 0; canRetry = !s || s >= 500 || s === 409; // 冇網絡先自動再試；token 錯嗰啲試極都冇用
        if (s === 401 || s === 403) flash("Token 冇權限或者過咗期。㩒「編輯行程」重新設定。");
        else if (s === 404) flash("搵唔到 repo 或 trip.json。檢查用戶名、repo 名同分支。");
        else if (s === 409 || s === 422) flash("GitHub 拒絕咗今次儲存（" + s + "）。等幾秒再㩒「再試」。");
        else flash("儲存唔到，可能冇網絡。改動仲留喺度，有網絡會自動再試。");
      });
  }

  /* ---------- dialogs ---------- */
  function openDialog(content) {
    var dlg = el("dialog", null, content);
    dlg.addEventListener("close", function () { dlg.remove(); });
    dlg.addEventListener("click", function (ev) { if (ev.target === dlg) dlg.close(); });
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }
  function guessRepo() {
    var host = location.hostname, m = host.match(/^([^.]+)\.github\.io$/);
    var seg = location.pathname.split("/").filter(Boolean)[0] || "";
    return { owner: m ? m[1] : "", repo: m ? (seg || host) : "" };
  }
  function openSetupDialog() {
    var c = cfg() || guessRepo();
    var fOwner = el("input", { type: "text", value: c.owner || "", autocapitalize: "off", spellcheck: "false" });
    var fRepo = el("input", { type: "text", value: c.repo || "", autocapitalize: "off", spellcheck: "false" });
    var fBranch = el("input", { type: "text", value: c.branch || "main", autocapitalize: "off", spellcheck: "false" });
    var fToken = el("input", { type: "password", value: "", autocomplete: "off", placeholder: c.token ? "已儲存，留空就照用舊嘅" : "github_pat_…" });
    var fWorker = el("input", { type: "url", value: c.worker || "", autocapitalize: "off", spellcheck: "false", placeholder: "https://ticket-reader.xxx.workers.dev" });
    var fSecret = el("input", { type: "password", value: "", autocomplete: "off", placeholder: c.secret ? "已儲存，留空就照用舊嘅" : "同 Cloudflare 嘅 APP_SECRET 一樣" });
    var dlg = openDialog(el("form", { class: "dlg", onsubmit: function (ev) {
      ev.preventDefault();
      var token = fToken.value.trim() || (cfg() && cfg().token) || "";
      if (!fOwner.value.trim() || !fRepo.value.trim() || !token) return;
      var old = cfg() || {};
      lsSet(CFG_KEY, JSON.stringify({ owner: fOwner.value.trim(), repo: fRepo.value.trim(), branch: fBranch.value.trim() || "main", token: token,
        worker: fWorker.value.trim().replace(/\/+$/, ""), secret: fSecret.value.trim() || old.secret || "" }));
      editing = true; canRetry = true; dlg.close(); render(); retrySave();
    } },
      el("h2", null, "連接 GitHub"),
      el("label", { class: "field" }, "GitHub 用戶名", fOwner),
      el("label", { class: "field" }, "Repo 名", fRepo),
      el("label", { class: "field" }, "分支", fBranch),
      el("label", { class: "field" }, "Fine-grained token", fToken,
        el("small", null, "只揀呢個 repo，權限 Contents 設做 Read and write。Token 只會儲喺呢部機。")),
      el("label", { class: "field" }, "讀車飛 Worker 網址（可以留空）", fWorker),
      el("label", { class: "field" }, "Worker 密碼", fSecret,
        el("small", null, "要同你喺 Cloudflare 設定嘅 APP_SECRET 一模一樣。")),
      el("div", { class: "dlg-actions" },
        cfg() ? el("button", { class: "btn danger", type: "button", onclick: function () { lsDel(CFG_KEY); editing = false; dlg.close(); render(); } }, "移除 token") : null,
        el("span", { class: "spacer" }),
        el("button", { class: "btn", type: "button", onclick: function () { dlg.close(); } }, "取消"),
        el("button", { class: "btn primary", type: "submit" }, "儲存"))));
  }
  function openItemDialog(di, ii) {
    var day = cur().days[di], it = ii >= 0 ? day.items[ii] : { time: "", title: "", status: "planned", note: "" };
    var fTime = timeInput(it.time, "例如 1040、朝早");
    var fTitle = el("input", { type: "text", value: it.title, required: true });
    var fNote = el("textarea", null); fNote.value = it.note || "";
    var seg = el("div", { class: "seg", role: "radiogroup", "aria-label": "狀態" }, ["booked", "planned", "tbd"].map(function (s) {
      return el("label", null, el("input", { type: "radio", name: "st", value: s, checked: it.status === s }), LABEL[s]);
    }));
    var del = null, dlg;
    if (ii >= 0) {
      del = el("button", { class: "btn danger", type: "button", onclick: function () {
        if (!del.classList.contains("armed")) { del.classList.add("armed"); del.textContent = "確定刪除"; return; }
        removeItem(day.date, it, ii); dlg.close(); commit();
      } }, "刪除");
    }
    var cost = costEditor(it.cost);
    var canConv = ii >= 0 && it.cost && it.cost.amount != null && !it.cost.includedIn;
    // 消費記錄一律當已俾，所以未俾嘅項目唔俾轉，費事「仲要俾」計少咗
    var conv = canConv && it.cost.paid
      ? el("button", { class: "btn", type: "button", onclick: function () {
          dlg.close();
          openFoodDialog(-1, { date: day.date, time: it.time, name: it.title, amount: it.cost.amount, currency: it.cost.currency, cat: it.cost.cat || "shop", proxy: it.cost.proxy },
            { removeItem: [day.date, it, ii] });
        } }, "轉做消費記錄") : null;
    dlg = openDialog(el("form", { class: "dlg", onsubmit: function (ev) {
      ev.preventDefault();
      var title = fTitle.value.trim();
      if (!title) { fTitle.focus(); return; }
      var st = (seg.querySelector("input:checked") || {}).value || "planned";
      var c = cost.read();
      if (c === false) return;
      var obj = { id: it.id || ("i" + Date.now().toString(36)), time: normTime(fTime.value), title: title, status: st, note: fNote.value.trim() };
      if (c) obj.cost = c;
      if (!putItem(day.date, ii >= 0 ? it : null, ii, obj)) return;
      dlg.close(); commit();
    } },
      el("h2", null, (ii >= 0 ? "改項目" : "加項目") + "，" + md(day.date)),
      el("label", { class: "field" }, "時間", fTime),
      el("label", { class: "field" }, "項目", fTitle),
      el("div", { class: "field" }, "狀態", seg),
      cost.node,
      el("label", { class: "field" }, "備註", fNote),
      conv ? el("p", { class: "convert-row" }, conv, el("small", null, "收據入錯咗行程？轉做消費記錄，埋數時會分開計。" + (it.note ? "備註唔會帶過去。" : "")))
        : canConv ? el("p", { class: "convert-row" }, el("small", null, "消費記錄只記已俾嘅錢。俾咗錢之後改做「已俾」並儲存，先可以轉做消費記錄。")) : null,
      el("div", { class: "dlg-actions" }, del, el("span", { class: "spacer" }),
        el("button", { class: "btn", type: "button", onclick: function () { dlg.close(); } }, "取消"),
        el("button", { class: "btn primary", type: "submit" }, "儲存"))));
  }
  function segGroup(name, opts, value, onchange) {
    return el("div", { class: "seg", role: "radiogroup" }, opts.map(function (o) {
      return el("label", null, el("input", { type: "radio", name: name, value: o[0], checked: value === o[0], onchange: onchange }), o[1]);
    }));
  }
  function segVal(g) { var i = g.querySelector("input:checked"); return i ? i.value : null; }
  function proxyEditor(orig) {
    var p = orig && orig.proxy, full = p && !(p.amount > 0 && orig.amount != null && p.amount < orig.amount);
    var g = segGroup("proxy", [["no", "自己"], ["yes", "代購"]], p ? "yes" : "no", sync);
    var fWho = el("input", { type: "text", value: (p && p.who) || "", placeholder: "例如 菇", "aria-label": "幫邊個買" });
    var fPart = el("input", { type: "text", inputmode: "decimal", value: p && !full ? String(p.amount) : "", placeholder: "留空＝成張單", "aria-label": "代購佔幾多" });
    var err = el("p", { class: "field-err", role: "alert" });
    var row = el("div", { class: "px-row" }, el("label", null, "幫邊個", fWho), el("label", null, "代購金額", fPart));
    function sync() { row.hidden = segVal(g) !== "yes"; }
    sync();
    return {
      node: el("div", { class: "cat-box" }, el("span", null, "邊個嘅"), g, row, err),
      // 回傳 proxy、null（自己），或者 false（填錯）
      read: function (total, cur) {
        err.textContent = "";
        if (segVal(g) !== "yes") return null;
        var raw = String(fPart.value).replace(/[,¥￥$HK\s]/g, ""), v = raw === "" ? total : Number(raw);
        if (!(v > 0) || v > total) { err.textContent = "代購金額要大過 0，又唔可以多過成張單。"; fPart.focus(); return false; }
        return { amount: cur === "JPY" ? Math.round(v) : Math.round(v * 100) / 100, who: fWho.value.trim() };
      }
    };
  }
  // must：影相入嚟嘅一定要揀類別，手動加嘅可以揀「唔使」
  function costEditor(orig, must) {
    orig = orig || null;
    var mode = !orig || orig.none ? "none" : orig.includedIn ? "inc" : orig.amount == null ? "unknown" : "amount";
    var opts = [["none", "冇"], ["amount", "有金額"], ["unknown", "未知"]];
    if (orig && orig.includedIn) opts.push(["inc", "已計喺別項"]);
    var fAmt = el("input", { type: "text", inputmode: "decimal", value: orig && orig.amount != null ? String(orig.amount) : "", placeholder: "例如 3600" });
    var gCur = segGroup("cur", [["JPY", "日圓"], ["HKD", "港幣"]], (orig && orig.currency) || "JPY");
    var gPaid = segGroup("paid", [["no", "未俾"], ["yes", "已俾"]], orig && orig.paid ? "yes" : "no");
    var fApprox = el("input", { type: "checkbox", checked: !!(orig && orig.approx) });
    var err = el("p", { class: "field-err", role: "alert" });
    var amtBox = el("div", { class: "cost-row" }, gCur, fAmt);
    var approxBox = el("label", { class: "check" }, fApprox, "大約數");
    var paidBox = el("div", null, gPaid);
    var gCat = segGroup("ccat", (must ? [] : [["", "唔使"]]).concat(CATS), (orig && orig.cat) || (must ? "other" : ""));
    var catBox = el("div", { class: "cat-box" }, el("span", null, "同時記入消費"), gCat);
    var px = proxyEditor(orig);
    var incNote = el("small", null, orig && orig.includedIn ? "費用已計喺" + orig.includedIn : "");
    var gMode = segGroup("cmode", opts, mode, sync);
    function sync() {
      var m = segVal(gMode);
      amtBox.hidden = approxBox.hidden = px.node.hidden = m !== "amount";
      paidBox.hidden = catBox.hidden = m !== "amount" && m !== "unknown";
      incNote.hidden = m !== "inc";
    }
    sync();
    return {
      node: el("div", { class: "field" }, "費用", gMode, amtBox, approxBox, paidBox, catBox, px.node, incNote, err),
      read: function () {
        var m = segVal(gMode);
        if (m === "none") return null;
        if (m === "inc") return { includedIn: orig.includedIn };
        var c = { amount: null, currency: segVal(gCur) || "JPY", paid: segVal(gPaid) === "yes" };
        if (orig && orig.label) c.label = orig.label;
        if (segVal(gCat)) c.cat = segVal(gCat);
        if (m === "amount") {
          var v = Number(String(fAmt.value).replace(/[,¥￥$HK\s]/g, ""));
          if (!(v > 0)) { err.textContent = "金額要係大過 0 嘅數字。"; fAmt.focus(); return false; }
          c.amount = c.currency === "JPY" ? Math.round(v) : Math.round(v * 100) / 100;
          if (fApprox.checked) c.approx = true;
          var p = px.read(c.amount, c.currency);
          if (p === false) return false;
          if (p) { c.proxy = p; if (!c.cat) c.cat = "shop"; } // 代購一定要喺消費見到
        }
        return c;
      }
    };
  }
  function parsePrice(text) {
    if (!text) return null;
    var m = /([\d][\d,]*(?:\.\d+)?)/.exec(String(text));
    if (!m) return null;
    var v = Number(m[1].replace(/,/g, ""));
    if (!(v > 0)) return null;
    var cur = /HK|港/.test(text) ? "HKD" : "JPY";
    return { amount: cur === "JPY" ? Math.round(v) : v, currency: cur, paid: true };
  }
  function foodFields(f, d) {
    var dates = d.days.map(function (x) { return x.date; });
    var date = f.date && dates.indexOf(f.date) >= 0 ? f.date : (dates.indexOf(jstToday()) >= 0 ? jstToday() : dates[0]);
    var F = {};
    F.day = el("select", null, d.days.map(function (x) {
      return el("option", { value: x.date, selected: x.date === date }, md(x.date) + "（" + dow(x.date) + "）" + x.title);
    }));
    F.time = timeInput(f.time, "例如 1240");
    F.name = el("input", { type: "text", value: f.name || "", placeholder: "例如 mcd、UNIQLO" });
    F.cat = segGroup("fcat", CATS, catOf(f));
    F.cur = segGroup("fcur", [["JPY", "日圓"], ["HKD", "港幣"]], f.currency || "JPY");
    F.amt = el("input", { type: "text", inputmode: "decimal", value: f.amount != null ? String(f.amount) : "", placeholder: "例如 780" });
    F.err = el("p", { class: "field-err", role: "alert" });
    F.px = proxyEditor(f);
    F.nodes = [
      el("label", { class: "field" }, "日子", F.day),
      el("label", { class: "field" }, "時間", F.time),
      el("div", { class: "field" }, "類別", F.cat),
      el("label", { class: "field" }, "店名", F.name),
      el("div", { class: "field" }, "金額", el("div", { class: "cost-row" }, F.cur, F.amt), F.err, F.px.node)];
    F.read = function () {
      var name = F.name.value.trim();
      if (!name) { F.name.focus(); return false; }
      var v = Number(String(F.amt.value).replace(/[,¥￥$HK\s]/g, ""));
      if (!(v > 0)) { F.err.textContent = "金額要係大過 0 嘅數字。"; F.amt.focus(); return false; }
      var cur = segVal(F.cur) || "JPY";
      var cat = segVal(F.cat) || "food";
      var rec = { date: F.day.value, time: normTime(F.time.value), name: name, cat: cat, amount: cur === "JPY" ? Math.round(v) : Math.round(v * 100) / 100, currency: cur };
      var p = F.px.read(rec.amount, cur);
      if (p === false) return false;
      if (p) rec.proxy = p;
      return rec;
    };
    return F;
  }
  function putFood(orig, hint, rec) {
    var dd = ensureDraft();
    if (rec.cat === "food") delete rec.cat;
    if (!dd.food) dd.food = [];
    rec.id = (orig && orig.id) || ("f" + Date.now().toString(36));
    var i = locate(dd.food, orig, hint);
    if (i >= 0) dd.food[i] = rec; else dd.food.push(rec);
    dd.food.sort(foodCmp);
  }
  function openFoodDialog(idx, prefill, opts) {
    var d = cur(), f = idx >= 0 ? d.food[idx] : (prefill || {});
    var F = foodFields(f, d), del = null, dlg;
    if (idx >= 0) {
      del = el("button", { class: "btn danger", type: "button", onclick: function () {
        if (!del.classList.contains("armed")) { del.classList.add("armed"); del.textContent = "確定刪除"; return; }
        var list = ensureDraft().food || [], i = locate(list, f, idx);
        if (i >= 0) list.splice(i, 1);
        dlg.close(); commit();
      } }, "刪除");
    }
    dlg = openDialog(el("form", { class: "dlg", onsubmit: function (ev) {
      ev.preventDefault();
      var rec = F.read(); if (!rec) return;
      putFood(idx >= 0 ? f : null, idx, rec);
      if (opts && opts.removeItem) removeItem.apply(null, opts.removeItem);
      dlg.close(); commit();
    } },
      el("h2", null, opts && opts.removeItem ? "轉做消費記錄" : idx >= 0 ? "改消費" : "加消費"),
      F.nodes,
      el("div", { class: "dlg-actions" }, del, el("span", { class: "spacer" }),
        el("button", { class: "btn", type: "button", onclick: function () { dlg.close(); } }, "取消"),
        el("button", { class: "btn primary", type: "submit" }, "儲存"))));
  }
  function openDayDialog(di) {
    var day = cur().days[di], f = el("input", { type: "text", value: day.title });
    var dlg = openDialog(el("form", { class: "dlg", onsubmit: function (ev) {
      ev.preventDefault();
      var dd = dayOf(ensureDraft(), day.date); if (dd) dd.title = f.value.trim() || "未定";
      dlg.close(); commit();
    } },
      el("h2", null, md(day.date) + " 嘅標題"),
      el("label", { class: "field" }, "標題", f),
      el("div", { class: "dlg-actions" }, el("span", { class: "spacer" }),
        el("button", { class: "btn", type: "button", onclick: function () { dlg.close(); } }, "取消"),
        el("button", { class: "btn primary", type: "submit" }, "儲存"))));
  }

  /* ---------- ticket reading ---------- */
  // 揀相嘅 input 放喺 #app 外面，影相途中就算版面更新咗都唔會冇咗
  var pickers = null;
  function pick(which) {
    if (!readyToScan()) return;
    if (!pickers) {
      pickers = {
        cam: el("input", { type: "file", accept: "image/*", capture: "environment", hidden: true, onchange: onPick }),
        lib: el("input", { type: "file", accept: "image/*", hidden: true, onchange: onPick })
      };
      document.body.append(pickers.cam, pickers.lib);
    }
    pickers[which].click();
  }
  // 貼住畫面底，淨係行程主人見到。手指向下捲（睇緊行程）就收埋，向上捲或者去到最底就返出嚟
  var byHand = false; // 今次捲動係咪用家用手捲
  function setupDockHide() {
    var last = window.scrollY, moved = 0, root = document.documentElement;
    function hand() { byHand = true; }
    window.addEventListener("touchmove", hand, { passive: true });
    window.addEventListener("wheel", hand, { passive: true });
    window.addEventListener("touchstart", function () { byHand = false; }, { passive: true });
    window.addEventListener("scroll", function () {
      var y = Math.max(0, window.scrollY), d = y - last; last = y;
      if (y + window.innerHeight > root.scrollHeight - 60 || y < 40) { moved = 0; root.classList.remove("dock-away"); return; }
      if (!byHand) return; // 程式自己跳去某日，唔好收埋
      moved = (d > 0) === (moved > 0) ? moved + d : d;
      if (moved > 24) root.classList.add("dock-away"); else if (moved < -12) root.classList.remove("dock-away");
    }, { passive: true });
  }
  function renderDock() {
    if (!cfg() || !cfg().token) return null;
    return el("div", { class: "dock", role: "group", "aria-label": "快捷掣" },
      el("button", { class: "dock-main", type: "button", onclick: function () { pick("cam"); } }, "影收據"),
      el("button", { type: "button", onclick: function () { pick("lib"); } }, "相簿"),
      el("button", { type: "button", "aria-pressed": editing ? "true" : "false", onclick: toggleEdit }, editing ? "完成" : "編輯"));
  }
  function renderScan() {
    return el("div", { class: "scan" },
      el("button", { class: "scan-btn", type: "button", onclick: function () { pick("cam"); } }, "影車飛／收據"),
      el("button", { class: "scan-btn ghost", type: "button", onclick: function () { pick("lib"); } }, "由相簿揀"),
      el("p", { class: "scan-hint" }, "車飛、收據、價錢牌、餐牌都得。影完會自動讀出資料，配對返行程入面嘅項目，你核對完先儲存。"),
      el("button", { class: "scan-settings", type: "button", onclick: openSetupDialog }, "連接設定"));
  }
  function readyToScan() {
    var c = cfg();
    if (!c || !c.worker || !c.secret) { openSetupDialog(); return false; }
    return true;
  }
  function onPick(ev) {
    var f = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (f) readTicket(f);
  }
  function shrink(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var max = 2000, w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
        w = Math.round(w * k); h = Math.round(h * k);
        var c = document.createElement("canvas"); c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        res(c.toDataURL("image/jpeg", 0.85).split(",")[1]);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error("img")); };
      img.src = url;
    });
  }
  function readTicket(file) {
    var c = cfg(), ctl = new AbortController(), wait, done = false;
    var waitNote = el("p", { class: "note" }, "通常要幾秒到十幾秒。"), waitLabel = "通常要幾秒到十幾秒。", t0 = Date.now();
    var tick = setInterval(function () {
      if (!document.body.contains(waitNote)) { clearInterval(tick); return; }
      waitNote.textContent = waitLabel + "（" + Math.round((Date.now() - t0) / 1000) + " 秒）";
    }, 1000);
    wait = openDialog(el("div", { class: "dlg" },
      el("h2", null, "讀緊張相…"),
      waitNote,
      el("div", { class: "dlg-actions" }, el("span", { class: "spacer" }),
        el("button", { class: "btn", type: "button", onclick: function () { wait.close(); } }, "取消"))));
    wait.addEventListener("close", function () { if (!done) ctl.abort(); }); // 取消、Esc、㩒外面都當取消
    var d = cur();
    function attempt(b64img, n) {
      return fetch(c.worker, { method: "POST", signal: ctl.signal,
        headers: { "Content-Type": "application/json", "X-App-Key": c.secret },
        body: JSON.stringify({ image: b64img, mediaType: "image/jpeg",
          days: d.days.map(function (x) { return { date: x.date, title: x.title }; }) }) })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw { status: r.status, body: j }; return j; });
        })
        .catch(function (err) {
          var busy = err && err.status === 502 && /3046|3040|3007|timeout|capacity/i.test(String(err.body && err.body.status));
          var unread = err && err.status === 422 && n < 1;
          if ((busy && n < 2 || unread) && !ctl.signal.aborted) {
            waitLabel = unread ? "第一次讀唔清，自動再讀緊…" : "AI 有啲慢，自動再試緊（第 " + (n + 2) + " 次）…";
            return attempt(b64img, n + 1);
          }
          throw err;
        });
    }
    shrink(file).then(function (b64img) { return attempt(b64img, 0); }).then(function (j) {
      if (ctl.signal.aborted) return;
      done = true; wait.close();
      var t = j.ticket || {};
      openScanDialog(t);
    }).catch(function (err) {
      if (ctl.signal.aborted) return;
      done = true; wait.close();
      var s = err && err.status;
      if (s === 401) flash("Worker 密碼唔啱。㩒「編輯行程」再檢查設定。");
      else if (s === 403) flash("Worker 唔接受呢個網站。Cloudflare 嘅 ALLOWED_ORIGIN 要填 " + location.origin + "。");
      else if (s === 422) flash("讀唔到張相嘅資料。影清楚啲再試，或者手動加項目。");
      else if (s === 502 && /3036|allocation/i.test(String(err.body && err.body.status))) flash("免費讀相額度用晒，日本時間朝早 9 點重設。之前可以手動加。");
      else if (s === 502) flash("AI 暫時讀唔到（" + ((err.body && err.body.status) || "") + "）。檢查 Worker 嘅 AI binding，或者等陣再試。");
      else if (err && err.message === "img") flash(/hei[cf]/i.test((file.type || "") + " " + (file.name || ""))
        ? "呢部機嘅瀏覽器開唔到 HEIC／HEIF 相。㩒「影車飛」直接影，或者喺相機設定關咗「高效率相片」。"
        : "開唔到呢張相。試下用「影車飛」直接影。");
      else flash("連唔到 Worker。㩒「連接設定」檢查 Worker 網址，再檢查 Cloudflare 嘅 ALLOWED_ORIGIN。");
    });
  }
  function normTime(s) {
    s = String(s == null ? "" : s).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[：﹕]/g, ":").replace(/[〜～]/g, "–").trim();
    var m = /^(\d{1,2}):?(\d{2})$/.exec(s);
    if (m && +m[1] < 24 && +m[2] < 60) return (m[1].length === 1 ? "0" : "") + m[1] + ":" + m[2];
    return s;
  }
  function hhmm(s) { var m = /(\d{1,2}):(\d{2})/.exec(normTime(s)); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  var SLOTS = [[/朝早|早上|清早|早餐/, 420], [/上午/, 600], [/中午|午餐|午飯/, 720], [/下晝|下午/, 900], [/傍晚|黃昏/, 1080], [/晚餐後|晚飯後/, 1230], [/晚餐|晚飯/, 1140], [/夜晚|晚上|夜/, 1320]];
  function slotMin(s) {
    var t = hhmm(s);
    if (t != null) return t;
    s = String(s || "");
    for (var i = 0; i < SLOTS.length; i++) if (SLOTS[i][0].test(s)) return SLOTS[i][1];
    return null;
  }
  function orderItems(list) {
    var prev = -1;
    list.forEach(function (o) { var k = slotMin(o.it.time); o.key = k == null ? prev : k; prev = o.key; });
    return list.sort(function (a, b) { return a.key - b.key; });
  }
  function insertAt(items, time) {
    var tm = slotMin(time);
    if (tm == null) return items.length;
    var keyed = orderItems(items.map(function (it, ii) { return { it: it, ii: ii }; }));
    for (var i = 0; i < keyed.length; i++) if (keyed[i].key > tm) return keyed[i].ii;
    return items.length;
  }
  var KIND = { food: "飲食", ticket: "車飛", booking: "確認", receipt: "收據", price_tag: "價錢牌", menu: "餐牌", other: "相片" };
  function isTransport(t) { return t.kind === "ticket" || (!t.kind && !!(t.from || t.train)); }
  function scanCost(t) {
    var a = Number(t.amount);
    if (t.amount != null && a > 0) {
      var cur = t.currency === "HKD" ? "HKD" : "JPY";
      return { amount: cur === "JPY" ? Math.round(a) : Math.round(a * 100) / 100, currency: cur, paid: t.paid !== false };
    }
    return parsePrice(t.price);
  }
  function norm(x) { return String(x || "").toLowerCase().replace(/[\s\u3000・･\-–—→()（）【】「」『』、，。,.:：!！?？]/g, ""); }
  // 淨係得地名或者車種唔算「似」，唔係嘅話「大阪」兩個字就會撞中大阪酒店
  var GENERIC = /^(日本|香港|大阪|大阪市|京都|京都市|名古屋|名古屋市|高山|宇治|關西|関西|巴士|バス|電車|jr|酒店|ホテル|乗車券|乘車券|車票|車飛|入場|門票)$/;
  var TRANSPORT_RE = /→|➜|⇒|巴士|バス|火車|電車|地鐵|metro|suica|icoca|jr|rapi|新幹線|kodama|hinotori|近鐵|航班|cx\d/i;
  function itemIsTransport(it) { return TRANSPORT_RE.test(it.title); }
  function matchScore(it, date, t) {
    var hay = norm(it.title + " " + (it.note || "")), transport = isTransport(t);
    function has(k) { k = norm(k).replace(/[駅站]$/, ""); return k.length >= 2 && hay.indexOf(k) >= 0; }
    var train = norm(t.train), code = train.length >= 4 && hay.indexOf(train) >= 0;
    // 車飛只可以對返交通項目，而且要車次啱，或者出發同到達都啱
    if (transport && !(itemIsTransport(it) && (code || (has(t.from) && has(t.to))))) return 0;
    var seen = {}, hit = 0;
    [t.from, t.to, t.name, t.operator, String(t.train || "").split(/[\s\d]/)[0]].concat(String(t.title || "").split(/[\s→]+/)).forEach(function (k) {
      k = norm(k);
      if (k.length < 2 || seen[k] || (!transport && GENERIC.test(k))) return;
      seen[k] = 1; if (hay.indexOf(k) >= 0) hit++;
    });
    if (!hit && !code) return 0; // 淨係日子同時間啱，唔可以當係同一項
    var sc = Math.min(hit, 4) * 2 + (code ? 2 : 0);
    if (t.date && t.date === date) sc += 3;
    var a = hhmm(it.time), b = hhmm(t.depart_time);
    if (a != null && b != null && Math.abs(a - b) <= 30) sc += 3;
    if (it.status === "tbd") sc += 0.5;
    if (it.cost && it.cost.includedIn) sc -= 2;
    return sc;
  }
  var FOOD_RE = /ラーメン|らーめん|拉麵|麺|麵|うどん|そば|蕎麦|寿司|鮨|すし|丼|定食|食堂|弁当|餃子|焼肉|焼き?鳥|お好み焼|たこ焼|串カツ|天ぷら|とんかつ|カレー|居酒屋|レストラン|restaurant|カフェ|喫茶|cafe|café|coffee|コーヒー|珈琲|ベーカリー|パン|ピザ|バーガー|burger|マクドナルド|mcdonald|モス|すき家|吉野家|松屋|スターバックス|starbucks|ドトール|ビール|ドリンク|飲料|飲み放題|お通し|ランチ|ディナー|食べ放題|kitchen|dining|bistro|ramen|sushi|pizza|bakery|食|飲/i;
  function looksLikeFood(t) {
    if (t.kind === "food") return true;
    if (t.kind && t.kind !== "receipt" && t.kind !== "other") return false;
    if (t.from || t.train) return false;
    return FOOD_RE.test([t.name, t.title, t.note].filter(Boolean).join(" "));
  }
  function openScanDialog(t) {
    var d = cur(), dates = d.days.map(function (x) { return x.date; });
    var transport = isTransport(t), sc = scanCost(t);
    var best = null;
    d.days.forEach(function (x, di) { x.items.forEach(function (it, ii) {
      var s2 = matchScore(it, x.date, t);
      if (!best || s2 > best.sc) best = { di: di, ii: ii, sc: s2 };
    }); });
    if (best && (best.sc < 5 || t.readable === false)) best = null;
    var isFood = looksLikeFood(t);
    var receiptish = !transport && (t.kind === "receipt" || t.kind === "other" || !t.kind);
    var strong = best && best.sc >= 7;
    var defCat = isFood ? "food" : (receiptish && !strong ? "shop" : null);
    var guessDay = dates.indexOf(t.date) >= 0 ? t.date : best ? dates[best.di] : (dates.indexOf(jstToday()) >= 0 ? jstToday() : dates[0]);

    var target = el("select", { onchange: function () { fill(target.value); } },
      el("optgroup", { label: "消費記錄（埋數用）" }, CATS.map(function (c) {
        return el("option", { value: c[0], selected: defCat === c[0] }, c[1]);
      })),
      el("option", { value: "new", selected: !best && !defCat }, "＋ 新行程項目"),
      d.days.map(function (x, di) {
        return el("optgroup", { label: md(x.date) + "（" + dow(x.date) + "）" + x.title }, x.items.map(function (it, ii) {
          var isBest = best && best.di === di && best.ii === ii;
          return el("option", { value: di + ":" + ii, selected: isBest && !defCat }, (it.time ? it.time + "　" : "") + it.title + (isBest ? "（建議）" : ""));
        }));
      }));
    var warns = Array.isArray(t.warnings) ? t.warnings.filter(Boolean).slice() : [];
    if (t.readable === false) warns.unshift("張相認唔清，請自己填返資料。");
    if (t.date && dates.indexOf(t.date) < 0) warns.push("相入面嘅日期（" + t.date + "）唔喺行程入面。");
    var body = el("div"), F = {};

    function fill(v) {
      F.mode = isCat(v) ? "food" : "item";
      if (F.mode === "food") {
        F.food = foodFields({ date: t.date, time: t.depart_time || "", name: t.name || t.title || "", cat: v,
          amount: sc ? sc.amount : null, currency: sc ? sc.currency : "JPY" }, d);
        body.replaceChildren(); add(body, F.food.nodes);
        return;
      }
      var it = null, di = -1, ii = -1;
      if (v !== "new") { var p = v.split(":"); di = +p[0]; ii = +p[1]; it = d.days[di].items[ii]; }
      var ttime = [t.depart_time, t.arrive_time].filter(Boolean).join("–");
      var paid = sc ? sc.paid : t.paid === true;
      var time, title, status, note, keepDefault;
      if (!it) {
        time = ttime; title = t.title || t.name || [t.from, t.to].filter(Boolean).join(" → ") || "";
        status = paid ? "booked" : "planned"; note = t.note || ""; keepDefault = false;
      } else if (transport && itemIsTransport(it)) {
        time = ttime || it.time; title = it.title;
        status = paid ? "booked" : it.status; note = t.note || ""; keepDefault = true;
      } else {
        time = it.time; title = it.title;
        status = paid && it.status === "tbd" ? "booked" : it.status; note = t.note || ""; keepDefault = true;
      }
      F.it = it; F.di = di; F.ii = ii;
      F.day = it ? null : el("select", null, d.days.map(function (x) {
        return el("option", { value: x.date, selected: x.date === guessDay }, md(x.date) + "（" + dow(x.date) + "）" + x.title);
      }));
      F.time = timeInput(time);
      F.title = el("input", { type: "text", value: title });
      F.status = segGroup("st", [["booked", "已book"], ["planned", "已計劃"], ["tbd", "未定"]], status);
      var had = (it && it.cost) || null, inc = had && had.includedIn;
      // 讀唔到金額就保留原本費用；已計喺別項嘅預設唔再計，但金額填定，想改都得
      // 影相入嘅一定會喺消費出現，所以要有類別
      var base = !sc ? had : Object.assign({}, sc, inc ? { includedIn: inc } : {}, had && had.label ? { label: had.label } : {},
        had && had.proxy ? { proxy: { who: had.proxy.who, amount: had.proxy.amount >= had.amount ? sc.amount : had.proxy.amount } } : {});
      F.cost = costEditor(Object.assign({}, base || { includedIn: null, amount: null, paid: true, none: true },
        { cat: (had && had.cat) || (isFood ? "food" : transport ? "transport" : t.kind === "receipt" ? "shop" : "other") }), true);
      F.note = el("textarea", null); F.note.value = note;
      F.keep = it && it.note ? el("input", { type: "checkbox", checked: keepDefault }) : null;
      var old = it && it.cost && it.cost.amount != null && !it.cost.includedIn ? it.cost : null;
      F.sum = old && sc && old.currency === sc.currency ? el("input", { type: "checkbox", checked: false }) : null;
      body.replaceChildren();
      add(body, [
        F.day ? el("label", { class: "field" }, "日子", F.day) : null,
        el("label", { class: "field" }, "時間", F.time),
        el("label", { class: "field" }, "項目", F.title),
        el("div", { class: "field" }, "狀態", F.status),
        F.cost.node,
        F.sum ? el("label", { class: "check" }, F.sum, "加埋原本嘅 " + fmtMoney(old.amount, old.currency) + "（同一項有多過一張收據）") : null,
        !sc && had ? el("p", { class: "note" }, "張相讀唔到金額，保留返原本嘅費用。") : null,
        sc && inc ? el("p", { class: "note" }, "相入面讀到 " + fmtMoney(sc.amount, sc.currency) + "，但呢項已計喺" + inc + "，所以預設唔再計多次。") : null,
        old && sc && !F.sum ? el("p", { class: "note" }, "原本記低咗 " + fmtMoney(old.amount, old.currency) + "，儲存後會換成新金額。") : null,
        el("label", { class: "field" }, "備註", F.note),
        F.keep ? el("label", { class: "check" }, F.keep, "保留原本備註（加喺前面）") : null,
        it && it.note ? el("p", { class: "note" }, "原本備註：" + it.note) : null]);
    }
    fill(target.value);

    var dlg = openDialog(el("form", { class: "dlg", onsubmit: function (ev) {
      ev.preventDefault();
      if (F.mode === "food") {
        var rec = F.food.read(); if (!rec) return;
        putFood(null, -1, rec); dlg.close(); commit(); showRecord(rec);
        return;
      }
      var title = F.title.value.trim();
      if (!title) { F.title.focus(); return; }
      var c = F.cost.read();
      if (c === false) return;
      if (c && F.sum && F.sum.checked && c.amount != null && c.currency === F.it.cost.currency) {
        var whole = c.proxy && c.proxy.amount >= c.amount, o = F.it.cost.amount + c.amount;
        c.amount = c.currency === "JPY" ? Math.round(o) : Math.round(o * 100) / 100;
        if (whole) c.proxy.amount = c.amount; // 成張單都係代購，加埋之後都一樣
      }
      var note = F.note.value.trim();
      if (F.keep && F.keep.checked) note = (F.it.note + (note ? " " + note : "")).trim();
      var jumpDate;
      if (F.it) {
        var obj = clone(F.it);
        obj.time = normTime(F.time.value); obj.title = title; obj.status = segVal(F.status) || obj.status; obj.note = note;
        if (c) obj.cost = c; else delete obj.cost;
        jumpDate = dates[F.di];
        if (!putItem(jumpDate, F.it, F.ii, obj)) return;
      } else {
        var nobj = { id: "i" + Date.now().toString(36), time: normTime(F.time.value), title: title, status: segVal(F.status) || "booked", note: note };
        if (c) nobj.cost = c;
        jumpDate = F.day.value;
        if (!putItem(jumpDate, null, -1, nobj)) return;
      }
      dlg.close(); commit();
      setTimeout(function () { jumpTo(jumpDate); }, 50);
    } },
      el("h2", null, "核對" + (KIND[t.kind] || "相片") + "資料"),
      warns.length ? el("ul", { class: "warns" }, warns.map(function (w) { return el("li", null, w); })) : null,
      el("label", { class: "field" }, "加去", target,
        el("small", null, isFood ? "睇落係食嘢嘅收據，會記入消費嘅「飲食」。唔啱可以改揀。" : defCat ? "睇落係收據，會記入消費嘅「購物」，唔會變成行程項目。唔啱可以改揀。" : best ? "已經揀咗最似嘅行程項目，儲存會更新嗰一項。唔啱可以改揀，或者揀「新項目」。" : "搵唔到相似嘅項目，會加做新項目。都可以自己揀一項嚟更新。")),
      body,
      el("div", { class: "dlg-actions" }, el("span", { class: "spacer" }),
        el("button", { class: "btn", type: "button", onclick: function () { dlg.close(); } }, "取消"),
        el("button", { class: "btn primary", type: "submit" }, "儲存"))));
  }

  /* ---------- render ---------- */
  // 儲存完留喺原本嗰版，捲去新加嗰筆
  function showRecord(rec) {
    function find() { return document.querySelector('[data-rec="' + rec.id + '"]'); }
    if (filter === "food") ledgerTab = proxyAmt(rec) && !(ownAmt(rec) > 0) ? "proxy" : proxyAmt(rec) ? ledgerTab : "own";
    else filter = "all";
    render();
    if (!find()) { filter = "food"; ledgerTab = ownAmt(rec) > 0 ? "own" : "proxy"; render(); } // 嗰日冇行程項目，就去消費頁睇
    setTimeout(function () {
      var e = find(); if (!e) return;
      e.scrollIntoView({ block: "center" }); e.classList.add("just-added");
    }, 50);
  }
  function jumpTo(date) {
    byHand = false;
    document.documentElement.classList.remove("dock-away");
    var t = document.getElementById("d-" + date);
    if (!t && filter !== "all") { filter = "all"; render(); t = document.getElementById("d-" + date); } // 篩選緊就轉返「全部」先跳
    if (t) t.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }
  function render() {
    if (!data) return;
    var d = cur(), app = document.getElementById("app");
    var old = app.querySelector(".route"), left = old ? old.scrollLeft : null;
    app.replaceChildren(el("div", { class: "shell" }, renderSide(d), renderMain(d)));
    var dock = renderDock(), bar = renderBar();
    app.classList.toggle("has-dock", !!dock);
    if (dock || bar) app.append(el("div", { class: "foot" }, dock, bar));
    // 路線圖打橫捲去而家嗰個站；之後更新就保持用家捲到嘅位置
    var route = app.querySelector(".route"), now = route && route.querySelector(".current");
    if (route && route.scrollWidth > route.clientWidth) {
      route.scrollLeft = left != null ? left : now ? now.offsetLeft - route.offsetLeft - (route.clientWidth - now.offsetWidth) / 2 : 0;
    }
  }

  /* ---------- 拉落嚟更新 ---------- */
  var swReg = null;
  // 有新版就回傳 true；新 Service Worker 接手時會自動重新載入
  function checkVersion() {
    if (!swReg || !navigator.serviceWorker.controller) return Promise.resolve(false);
    return swReg.update().then(function () { return !!(swReg.installing || swReg.waiting); }).catch(function () { return false; });
  }
  function setupPull() {
    var NEED = 64, MAX = 110, HOLD = 52;
    var app = document.getElementById("app"), startX = 0, startY = 0, pull = 0, state = "idle", timer = 0;
    var label = el("span", { role: "status" }), box = el("div", { class: "ptr", "aria-hidden": "true" }, el("i", { "aria-hidden": "true" }), label);
    document.body.append(box);
    function show(px, text, cls) {
      box.className = "ptr on" + (cls ? " " + cls : ""); box.removeAttribute("aria-hidden");
      box.style.setProperty("--p", Math.min(1, px / NEED)); if (label.textContent !== text) label.textContent = text;
      app.classList.add("ptr-move"); app.classList.toggle("ptr-settle", cls !== "drag"); app.style.setProperty("--ptr", px + "px");
      box.style.setProperty("--ptr", px + "px");
    }
    function hide() {
      state = "idle"; pull = 0; box.className = "ptr"; box.setAttribute("aria-hidden", "true"); box.style.setProperty("--ptr", "0px");
      app.classList.add("ptr-settle"); app.style.setProperty("--ptr", "0px");
      clearTimeout(timer); timer = setTimeout(function () { if (state === "idle") app.classList.remove("ptr-move", "ptr-settle"); }, 250);
    }
    function done(text) { show(HOLD, text, "done"); timer = setTimeout(hide, 1200); }
    // 手指下面有嘢自己識捲（例如打開摺機嘅左欄）而又未到頂，就唔好搶
    function innerScrolled(n) { for (; n && n !== document.body; n = n.parentElement) if (n.scrollTop > 0) return true; return false; }
    function refresh() {
      state = "busy"; show(HOLD, "更新緊…", "busy");
      var before = JSON.stringify(data), t0 = Date.now();
      loadFx();
      Promise.all([checkVersion(), load(false)]).then(function (res) {
        var fresh = JSON.stringify(data) !== before;
        setTimeout(function () {
          if (res[0]) { // 等新版接手自動重新載入；太耐都未得就照收返
            show(HOLD, "有新版本，載入緊…", "busy");
            timer = setTimeout(function () { done("新版未載入到，遲啲再試"); }, 15000);
          } else done(offline ? "冇網絡，顯示緊上次嘅資料" : fresh ? "已更新" : "已經係最新");
        }, Math.max(0, 500 - (Date.now() - t0)));
      });
    }
    document.addEventListener("touchstart", function (ev) {
      if (state !== "idle") return;
      if (ev.touches.length !== 1 || window.scrollY > 0 || saving || document.querySelector("dialog[open]") || innerScrolled(ev.target)) return;
      startX = ev.touches[0].clientX; startY = ev.touches[0].clientY; pull = 0; state = "ready"; clearTimeout(timer);
    }, { passive: true });
    document.addEventListener("touchmove", function (ev) {
      if (state !== "ready" && state !== "pull") return;
      if (ev.touches.length !== 1) { hide(); return; }
      var dx = ev.touches[0].clientX - startX, dy = ev.touches[0].clientY - startY;
      if (state === "ready") {
        if (!dx && !dy) return;
        if (dy <= 0 || Math.abs(dx) > dy) { state = "idle"; return; } // 向上捲或者橫掃，交返俾瀏覽器
        state = "pull";
      }
      if (ev.cancelable) ev.preventDefault();
      pull = Math.min(MAX, Math.max(0, dy) * 0.5); // 拉一半行一半，似 iPhone 嘅手感
      show(pull, pull >= NEED ? "放手更新" : "拉落嚟更新", "drag");
    }, { passive: false });
    function end() {
      if (state === "ready") { state = "idle"; return; }
      if (state !== "pull") return;
      if (pull >= NEED) refresh(); else hide();
    }
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", function () { if (state === "pull" || state === "ready") hide(); });
  }

  /* ---------- start ---------- */
  try { var cached = JSON.parse(lsGet(CACHE_KEY) || "null"); if (valid(cached)) { data = cached; } } catch (e) {}
  if (data) { restoreDraft(); render(); }
  load(true).then(function () {
    if (!draft && data) restoreDraft(), render();
    lastToday = jstToday();
    retrySave();
    if (data && phase() === "during") setTimeout(function () { jumpTo(jstToday()); }, 60);
  });
  setupPull();
  setupDockHide();
  setInterval(function () { if (!document.hidden) { load(false); retrySave(); } }, POLL_MS);
  setInterval(tickHero, 30000);
  loadFx();
  setInterval(function () { if (!document.hidden) loadFx(); }, 30 * 60 * 1000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) { load(false); tickHero(); retrySave(); } });
  window.addEventListener("online", function () { load(false); retrySave(); });
  window.addEventListener("offline", function () { load(false); });
  window.addEventListener("hashchange", function () { if (location.hash === "#edit") render(); });
  window.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); installEvt = e; render(); });
  window.addEventListener("appinstalled", function () { installEvt = null; render(); });
  if ("serviceWorker" in navigator) {
    var hadCtl = !!navigator.serviceWorker.controller, reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (hadCtl && !reloading) { reloading = true; location.reload(); }
      hadCtl = true; // 第一次安裝唔使重新載入，但之後再有新版就要
    });
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").then(function (reg) {
        swReg = reg;
        document.addEventListener("visibilitychange", function () { if (!document.hidden) reg.update().catch(function () {}); });
      }).catch(function () {});
    });
  }
})();
