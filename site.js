/* 全ページ共通の動き（2026-12-29）
   1. 体験会の日程：予約アプリの「講座カレンダー」に登録した予定のうち、名前に「体験会」が入っているものを表示する。
      日程を変えるときは予約アプリの管理者画面だけを直す（このサイトは直さなくてよい）
   2. 会員サイトにログイン中の人には「会員サイト」と出す
   3. 電話・LINE・申し込みが押された回数を Google アナリティクスで数える（名前や電話番号は送らない） */
(function () {
  'use strict';

  /* ---------- 計測 ---------- */
  function track(name, where) { try { if (window.gtag) gtag('event', name, { place: where || '', page_path: location.pathname }); } catch (e) {} }
  window.teracoTrack = track;
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]'); if (!a) return;
    var h = a.getAttribute('href');
    var where = a.closest('.sticky-cta') ? '下の帯' : a.closest('header') ? '上の欄' : a.closest('footer') ? '下の欄' : '本文';
    if (h.indexOf('tel:') === 0) track('tel_click', where);
    else if (h.indexOf('lin.ee') > -1) track('line_click', where);
    else if (h.indexOf('members.teraco-labo.com') > -1) track('nyumon_click', where);
    else if (h.indexOf('taiken.html') > -1) track('taiken_click', where);
  });

  /* ---------- 会員サイトにログイン中か ---------- */
  function member() {
    document.querySelectorAll('.nav-member-free').forEach(function (e) { e.remove(); });
    document.querySelectorAll('.nav-member-name').forEach(function (e) { e.textContent = '会員サイト'; });
    document.querySelectorAll('.nav-member-btn,.nav-member-mobile').forEach(function (e) { e.setAttribute('aria-label', '会員サイト'); });
    var n = document.getElementById('nyumon-btn'); if (n) n.textContent = '会員サイトを開く';
  }
  if (/(?:^|; )tl_member=1/.test(document.cookie)) member();
  else if (/teraco-labo\.com$/.test(location.hostname)) {
    fetch('https://members.teraco-labo.com/api/me', { credentials: 'include' }).then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.member) member(); }).catch(function () {});
  }

  /* ---------- 体験会の日程 ---------- */
  var spots = document.querySelectorAll('[data-taiken]');
  if (!spots.length) return;
  var API = 'https://script.google.com/macros/s/AKfycbz2_NXN-VuAo2iCFu-jQ-nT5k9Bk3eCoIYBGXAtfDtneNJS7La8vLxS5T7p4Xo3iUIy/exec?action=schedule_get';
  var DOW = ['日', '月', '火', '水', '木', '金', '土'];

  function today() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }   // 日本時間のきょう
  function days(events, off) {                                                              // きょうより後の体験会を、日ごとにまとめる
    var t = today(), by = {};
    (events || []).forEach(function (ev) {
      if (!/体験会/.test(ev.label || '') || ev.day <= t || (off || []).indexOf(ev.day) > -1) return;
      (by[ev.day] = by[ev.day] || []).push({ time: ev.time, min: Number(ev.min) || 45, kind: /パソコン|PC/.test(ev.label) ? 'パソコン' : 'スマホ' });
    });
    return Object.keys(by).sort().map(function (d) {
      var p = d.split('-').map(Number);
      return { day: d, y: p[0], m: p[1], d: p[2], dow: DOW[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()],
        list: by[d].sort(function (a, b) { return a.time < b.time ? -1 : 1; }) };
    });
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clock(t) { return t.replace(/^0/, ''); }
  function dateEl(x) {
    var p = el('p', 'tk-date'); p.appendChild(el('b', '', x.m)); p.appendChild(el('span', '', '月'));
    p.appendChild(el('b', '', x.d)); p.appendChild(el('span', '', '日（' + x.dow + '）')); return p;
  }
  function timesEl(x) {
    var u = el('ul', 'tk-times');
    x.list.forEach(function (s) { var li = el('li', s.kind === 'スマホ' ? 'sp' : 'pc'); li.appendChild(el('b', '', clock(s.time))); li.appendChild(el('span', '', s.kind)); u.appendChild(li); });
    return u;
  }
  function show(all) {
    spots.forEach(function (box) {
      var kind = box.getAttribute('data-taiken'); box.textContent = '';
      box.removeAttribute('aria-busy');
      if (!all.length) {
        if (kind !== 'options') box.appendChild(el('p', 'tk-wait', '次の日程は、お電話か LINE でおたずねください。'));
      } else if (kind === 'next') { box.appendChild(dateEl(all[0])); box.appendChild(timesEl(all[0])); }
      else if (kind === 'list') {
        all.slice(0, 3).forEach(function (x, i) {
          var c = el('div', 'tk-day' + (i ? '' : ' first')); if (!i) c.appendChild(el('span', 'tk-flag', '次の回'));
          c.appendChild(dateEl(x)); c.appendChild(timesEl(x)); box.appendChild(c);
        });
      }
      if (kind === 'options') {
        all.slice(0, 3).forEach(function (x) {
          x.list.forEach(function (s) { box.appendChild(option(x.m + '月' + x.d + '日（' + x.dow + '）' + clock(s.time) + '　' + s.kind, x.day, s.time)); });
        });
        box.appendChild(option('日にちが合わないので、相談したい'));
      }
    });
    document.dispatchEvent(new CustomEvent('taiken:ready'));
  }
  function option(text, day, time) {
    var l = el('label', 'tk-opt'), i = el('input'); i.type = 'radio'; i.name = 'when'; i.value = text; i.required = true;
    if (day) { i.setAttribute('data-day', day); i.setAttribute('data-time', time); }
    l.appendChild(i); l.appendChild(el('span', '', text)); return l;
  }
  /* 残りの席：予約アプリの人数を見て、うまった回を「満席」にする。読めないときは、そのまま申し込める */
  var left = null;
  function seats() {
    if (!left) return;
    document.querySelectorAll('.tk-opt input[data-day]').forEach(function (i) {
      if (left[i.getAttribute('data-day') + ' ' + i.getAttribute('data-time')] === 0) window.tkFull(i);
    });
  }
  window.tkFull = function (i) {
    if (i.disabled) return; i.checked = false; i.disabled = true;
    var l = i.parentNode; l.classList.add('full'); l.appendChild(el('em', '', '満席'));
  };
  window.TK_API = API.split('?')[0];
  document.addEventListener('taiken:ready', seats);
  if (document.getElementById('tk-form')) fetch(window.TK_API + '?action=trial_slots').then(function (r) { return r.json(); }).then(function (d) {
    if (!d || !d.slots) return; left = {}; d.slots.forEach(function (s) { left[s.day + ' ' + s.time] = s.left; }); seats();
  }).catch(function () {});
  var KEY = 'tk_schedule', done = false;
  function use(s, save) { done = true; show(days(s.events, s.off)); if (save) try { sessionStorage.setItem(KEY, JSON.stringify({ t: Date.now(), s: s })); } catch (e) {} }
  try { var c = JSON.parse(sessionStorage.getItem(KEY)); if (c && Date.now() - c.t < 600e3) { use(c.s); return; } } catch (e) {}
  var timer = setTimeout(function () { if (!done) show([]); }, 12000);                    // 読めないときは、電話・LINE へ
  fetch(API).then(function (r) { return r.json(); }).then(function (d) {
    clearTimeout(timer); if (!d || !d.ok) throw 0;
    use({ events: d.schedule.events, off: d.schedule.off }, true);
  }).catch(function () { clearTimeout(timer); if (!done) show([]); });
}());
