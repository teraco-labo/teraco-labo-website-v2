// TERACO予約システム v63（体験会：サイトの申し込みを受けて予定に名前を入れる trial_apply・残りの席数 trial_slots・体験会も人数つきで0人でも予定を残す。2026-12-30）← v62（定期予約：予約の確認画面で本人がチェック→講座カレンダーを確定・公開したときに翌月分を自動で入れる。2026-11-27）← v61（教室の箱：水・金のグループ講座は0人でも予定を置き、題名の頭に人数。2026-10-28）← v52（お休みを「欠席:氏名」で残す batch_absent）← v51 (LINEお知らせ: LIFFの本人確認・予約/取消のプッシュ・月200通の見張り) ← v50 (新デザイン用に next_data / schedule_get / schedule_set を追加。既存の処理は変更なし。分数はコース名の「(45分)」を優先)

var CONFIG = {
  TIMEZONE: 'Asia/Tokyo',
  CALENDAR_ID: 'primary',
  TEACHER_EMAIL: 'fujisaki@teraco-labo.com',
  ADMIN_PASSCODE: '2684', // 管理者画面用のパスコード
  TITLE_PREFIX: 'TERACO予約',
  LOCATION: 'TERACOラボ',
  SLOT_MINUTES: 45,
  CAPACITY: 8,
  FIXED_TIMES: ['10:00', '14:00', '16:00', '18:00'],
  OVERVIEW_DAYS: 60,
  MONTHLY_LIMIT: 8
};

// 新しい権限（LINEへの送信＝外部接続、顧客管理DBの読み取り）を足したときは、エディタでこの関数を1回実行して承認する
function authorizeMe() {
  var me = Session.getActiveUser().getEmail();
  var r = UrlFetchApp.fetch('https://api.line.me/v2/bot/info', { muteHttpExceptions: true });   // 外部接続の権限（結果は見ない）
  var ss = SpreadsheetApp.openById(CUSTOMER_DB_ID); var n = ss.getSheetByName(CUSTOMER_SHEET) ? 'あり' : 'なし';
  GmailApp.sendEmail(me, '承認テスト', 'これが届いたら承認完了です。外部接続:' + r.getResponseCode() + ' 顧客名簿:' + n);
  Logger.log('承認されました！');
}

// ---- 生徒さんの「月の回数」（Teraco Customer の顧客名簿 monthlyLessons。4回コース／2回コースなど） ----
// 名簿が読めないとき（未承認など）は null を返し、アプリ側は既定の上限（4回）で動く
function planMap_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('PLAN_MAP3');
  if (hit) return JSON.parse(hit);
  var map = {};
  var sh = SpreadsheetApp.openById(CUSTOMER_DB_ID).getSheetByName(CUSTOMER_SHEET);
  if (!sh) return map;
  var vals = sh.getDataRange().getValues(), head = vals[0].map(function(h) { return String(h || '').trim(); });
  var ix = {}; head.forEach(function(h, i) { ix[h] = i; });
  for (var i = 1; i < vals.length; i++) {
    var r = vals[i], st = String(r[ix.status] || '').trim(); if (st !== '在籍' && st !== '休会') continue;
    var monthly = Number(r[ix.monthlyLessons]); if (isNaN(monthly)) monthly = null;
    // 月の回数が空・0でも、コース名が「ベーシック2回」「まなび4回」のように月の回数を表しているときはそれを使う（チケット系は月の枠なし）
    if (!(monthly > 0)) { var cm = String(r[ix.course] || '').match(/(\d+)\s*回/); if (cm && String(r[ix.course]).indexOf('チケット') < 0) monthly = Number(cm[1]); }
    var rec = { monthly: monthly, course: String(r[ix.course] || ''), status: st, id: String(r[ix.id] || '') };
    var names = [String(r[ix.displayName] || ''), String(r[ix.lastName] || '') + String(r[ix.firstName] || '')]
      .concat(String(r[ix.aliases] || '').split(/[,、|]/));
    names.forEach(function(n) { var k = normalize(n); if (k && !map[k]) map[k] = rec; });
  }
  cache.put('PLAN_MAP3', JSON.stringify(map), 600);
  return map;
}
// 月の回数の正本は Teraco Customer（monthlyQuotaOf_ ＝ 名簿の回数 → コース名の対応表 → 月謝 の順で決める）。
// Customer が毎晩作る「マイページ用」シートの monthlyLessons をそのまま使い、予約アプリ側で数え直さない（2026-10-01 そろえた）
function myPageMap_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('MYPAGE_MAP2');
  if (hit) return JSON.parse(hit);
  var map = {};
  var sh = SpreadsheetApp.openById(CUSTOMER_DB_ID).getSheetByName('マイページ用'); if (!sh) return map;
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    var sum = {}; try { sum = JSON.parse(vals[i][5] || '{}'); } catch (e) {}
    var rec = { monthly: (sum.monthlyLessons === 0 || sum.monthlyLessons) ? Number(sum.monthlyLessons) : null, course: sum.course || '', updatedAt: String(vals[i][4] || ''), id: String(vals[i][0] || '') };
    [String(vals[i][1] || '')].concat(String(vals[i][2] || '').split('|')).forEach(function(n) { var k = normalize(n); if (k && !map[k]) map[k] = rec; });
  }
  cache.put('MYPAGE_MAP2', JSON.stringify(map), 600);
  return map;
}
function getPlan_(name) {
  var key = normalize(name || ''); if (!key) return null;
  try {
    var mp = myPageMap_()[key], rec = planMap_()[key];   // マイページ用に居ないとき（新しく登録した人など）だけ名簿から
    var out = mp ? { monthly: mp.monthly, course: mp.course, status: '', source: 'Customer（マイページ用）', updatedAt: mp.updatedAt }
            : rec ? { monthly: rec.monthly, course: rec.course, status: rec.status, source: '顧客名簿' } : { monthly: null, course: '', status: '', source: 'not_found' };
    var cid = (mp && mp.id) || (rec && rec.id) || '';
    // 繰り越し：前の月にお休みした回数（受講台帳の「欠席」＝来店スタンプなし）を、その翌月の上限に足す（2026-10-01 藤崎さん「単純に休んだ回数を翌月まで繰り越す」）
    var cm = monthKey(new Date()), pm = addMonthKey_(cm, -1), nm = addMonthKey_(cm, 1), abs = cid ? (absenceMap_()[cid] || {}) : {};
    out.carry = {}; out.carry[cm] = abs[pm] || 0; out.carry[nm] = abs[cm] || 0;
    return out;
  } catch (e) { return null; }
}

function addMonthKey_(mk, n) { var y = Number(mk.slice(0, 4)), m = Number(mk.slice(5, 7)) - 1 + n; var d = new Date(y, m, 1); return Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM'); }
// 受講台帳（Teraco Customer「出欠台帳」）の欠席を、顧客IDごと・月ごとに数える。グループ講座だけ（個人レッスン・体験会は数えない）
function absenceMap_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('ABS_MAP1');
  if (hit) return JSON.parse(hit);
  var map = {};
  var sh = SpreadsheetApp.openById(CUSTOMER_DB_ID).getSheetByName('出欠台帳'); if (!sh) return map;
  var vals = sh.getDataRange().getValues(), head = vals[0].map(function(h) { return String(h || '').trim(); });
  var ix = {}; head.forEach(function(h, i) { ix[h] = i; });
  var since = addMonthKey_(monthKey(new Date()), -2);
  for (var i = 1; i < vals.length; i++) {
    var r = vals[i]; if (String(r[ix.status] || '').trim() !== '欠席') continue;
    var title = String(r[ix.classTitle] || ''); if (/個人|【個|個別|マンツーマン|来店|訪問|体験/.test(title)) continue;
    var d = r[ix.date]; var ym = (d instanceof Date) ? Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM') : String(d).replace(/\//g, '-').slice(0, 7);
    if (ym < since) continue;
    var cid = String(r[ix.customerId] || ''); if (!cid) continue;
    map[cid] = map[cid] || {}; map[cid][ym] = (map[cid][ym] || 0) + 1;
  }
  cache.put('ABS_MAP1', JSON.stringify(map), 600);
  return map;
}

// ---- 管理者用：生徒さん一覧（Teraco Customer の顧客名簿から。五十音順） ----
var LINE_LOGIN_CHANNEL_ID_DEFAULT = '2011702023';   // LINEログインチャネル「TERACO予約 ログイン」（秘密ではない。スクリプトプロパティがあればそちらを優先）
var CUSTOMER_DB_ID = '1xh_qHvKhclCsaW9Lyt6dCnCVsazVrkfupb3MD5KbgXE';   // てらこ顧客管理DB
var CUSTOMER_SHEET = '顧客名簿';
function kanaKey_(s) {   // ひらがな→カタカナ、空白除去。並べ替え用
  return String(s || '').replace(/\s+/g, '').replace(/[ぁ-ゖ]/g, function(c) { return String.fromCharCode(c.charCodeAt(0) + 0x60); });
}
function getAdminStudents_(passcode) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var cache = CacheService.getScriptCache(), hit = cache.get('ADMIN_STUDENTS');
  if (hit) return JSON.parse(hit);
  var out;
  try {
    var sh = SpreadsheetApp.openById(CUSTOMER_DB_ID).getSheetByName(CUSTOMER_SHEET);
    if (!sh) throw new Error('顧客名簿シートがありません');
    var vals = sh.getDataRange().getValues(), head = vals[0].map(function(h) { return String(h || '').trim(); });
    var ix = {}; head.forEach(function(h, i) { ix[h] = i; });
    var students = [];
    for (var i = 1; i < vals.length; i++) {
      var r = vals[i], st = String(r[ix.status] || '').trim();
      if (st !== '在籍' && st !== '休会') continue;
      var name = String(r[ix.displayName] || ((r[ix.lastName] || '') + '' + (r[ix.firstName] || ''))).replace(/\s+/g, '');
      if (!name) continue;
      students.push({ name: name, kana: kanaKey_(String(r[ix.lastKana] || '') + String(r[ix.firstKana] || '')), status: st });
    }
    students.sort(function(a, b) { var ka = a.kana || '\uFFFF', kb = b.kana || '\uFFFF'; return ka < kb ? -1 : ka > kb ? 1 : (a.name < b.name ? -1 : a.name > b.name ? 1 : 0); });
    out = { ok: true, students: students, count: students.length, source: CUSTOMER_SHEET };
    cache.put('ADMIN_STUDENTS', JSON.stringify(out), 600);   // 10分
  } catch (e) { out = { ok: false, message: '名簿を読めませんでした: ' + e.message, students: [] }; }
  return out;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  var action = p.action || 'overview';
  if (action === 'version') return jsonOut({ok: true, version: 'v63', timestamp: new Date().toISOString()});
  if (action === 'overview') return jsonOut(getOverview(p.name || '', Number(p.days) || CONFIG.OVERVIEW_DAYS));
  if (action === 'schedule_get') return jsonOut({ ok: true, schedule: getSchedule_() });
  if (action === 'trial_slots') return jsonOut(trialSlots_());
  if (action === 'admin_summary') return jsonOut(getAdminSummary(p.passcode));
  if (action === 'admin_students') return jsonOut(getAdminStudents_(p.passcode));
  if (action === 'attendance_history') return jsonOut(getAttendanceHistory(p.passcode, p.name || '', p.email || '', Number(p.months) || 3));
  if (action === 'admin_calendar_events') return jsonOut(getAdminCalendarEvents(p.passcode, p.start || '', p.end || ''));
  if (action === 'admin_customer_reservations') return jsonOut(getAdminCustomerReservations(p.passcode, p.name || '', p.start || '', p.end || ''));
  if (action === 'admin_import_sheet_data') return jsonOut(adminImportSheetData(p.passcode, p.sheet_id || '', p.sheet_name || ''));
  return jsonOut({ok: true});
}

/**
 * 管理者用：期間指定でカレンダー予約一覧を取得
 */
function getAdminCalendarEvents(passcode, startStr, endStr) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var start = startStr ? new Date(startStr) : todayStart();
  var end = endStr ? new Date(endStr + 'T23:59:59') : addDays(start, 14);
  var events = cal.getEvents(start, end);
  var result = events.map(function(ev) {
    var names = (ev.getDescription() || '').split('\n').filter(function(l) { return l.trim() && !isJunkLine(l.trim()); });
    return {
      event_id: ev.getId(),
      title: baseTitle_(ev.getTitle()),
      start: ev.getStartTime().toISOString(),
      end: ev.getEndTime().toISOString(),
      names: names,
      absent: (ev.getDescription() || '').split('\n').map(function(l) { return l.trim(); })
        .filter(function(l) { return l.indexOf(ABSENT_PREFIX) === 0; }).map(function(l) { return l.slice(ABSENT_PREFIX.length).trim(); })
    };
  });
  return { ok: true, events: result };
}

/**
 * 管理者用：顧客名で予約一覧を取得
 */
function getAdminCustomerReservations(passcode, name, startStr, endStr) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  if (!name || !name.trim()) return { ok: false, message: '名前を入力してください' };
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var start = startStr ? new Date(startStr) : todayStart();
  var end = endStr ? new Date(endStr + 'T23:59:59') : addDays(start, 90);
  var reservations = findUserEvents(cal, name.trim(), start, end, '');
  return { ok: true, name: name.trim(), reservations: reservations };
}

/**
 * 管理者用：Googleスプレッドシートの全データを取得
 * @param {string} passcode   管理者パスコード
 * @param {string} sheetId    スプレッドシートのID
 * @param {string} sheetName  シート名（省略時は先頭シート）
 */
function adminImportSheetData(passcode, sheetId, sheetName) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  if (!sheetId || !sheetId.trim()) return { ok: false, message: 'スプレッドシートIDを指定してください' };
  try {
    var ss = SpreadsheetApp.openById(sheetId.trim());
    var allSheets = ss.getSheets().map(function(s) { return s.getName(); });
    var sheet;
    if (sheetName && sheetName.trim()) {
      sheet = ss.getSheetByName(sheetName.trim());
      if (!sheet) return { ok: false, message: 'シート「' + sheetName + '」が見つかりません', sheets: allSheets };
    } else {
      sheet = ss.getSheets()[0];
    }
    var data = sheet.getDataRange().getValues();
    if (data.length === 0) return { ok: true, headers: [], rows: [], sheets: allSheets, sheet: sheet.getName() };
    var headers = data[0].map(function(h) { return String(h || '').trim(); });
    var rows = data.slice(1).map(function(row) {
      return headers.map(function(h, i) {
        var v = row[i];
        if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TIMEZONE, 'yyyy/MM/dd');
        return v !== undefined && v !== null ? String(v) : '';
      });
    }).filter(function(row) {
      return row.some(function(cell) { return cell !== ''; });
    });
    return { ok: true, headers: headers, rows: rows, sheets: allSheets, sheet: sheet.getName(), total: rows.length };
  } catch (e) {
    return { ok: false, message: 'スプレッドシートの読み込みに失敗しました: ' + e.toString() };
  }
}

/**
 * 管理者用：今日・明日の予約状況をまとめて取得
 */
function getAdminSummary(passcode) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var now = new Date();
  var start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var end = new Date(start.getTime() + 2 * 24 * 60 * 60 * 1000); // 今日・明日の2日間
  
  var events = cal.getEvents(start, end);
  var days = {};
  
  // 2日分の枠を初期化
  for (var i = 0; i < 2; i++) {
    var d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    var key = formatDate(d);
    days[key] = { label: formatDay(d), slots: [] };
    
    CONFIG.FIXED_TIMES.forEach(function(time) {
      days[key].slots.push({ time: time, title: '', count: 0, names: [] });
    });
  }

  events.forEach(function(ev) {
    var st = ev.getStartTime();
    var dayKey = formatDate(st);
    var timeStr = pad(st.getHours()) + ':' + pad(st.getMinutes());
    
    if (days[dayKey]) {
      var names = (ev.getDescription() || '').split('\n').filter(function(l) { 
        return l.trim() && !isJunkLine(l.trim()); 
      });
      
      days[dayKey].slots.forEach(function(slot) {
        if (slot.time === timeStr) {
          slot.title = baseTitle_(ev.getTitle());
          slot.count = names.length;
          slot.names = names;
        }
      });
    }
  });

  return { ok: true, days: days };
}

/**
 * 「受講履歴（過去）」と「予約内容の確認（今後）」を1回でまとめて取得
 * - 管理者：パスコードが一致すれば任意の受講者を検索できる
 * - 予約者：Googleログイン（メールアドレス）が必要。未ログインなら履歴は返さない
 * @param {string} passcode  管理者パスコード（予約者は空）
 * @param {string} name      検索する受講者名
 * @param {string} email     Googleログインのメールアドレス（予約者は必須）
 * @param {number} months    遡る月数（1/3/6/12）
 */
function getAttendanceHistory(passcode, name, email, months) {
  var isAdmin = (passcode && passcode === CONFIG.ADMIN_PASSCODE);
  if (!name || !name.trim()) return { ok: false, message: '検索する名前を入力してください' };

  var mail = (email || '').trim();
  // 予約者が受講履歴を見るにはGoogleログインが必要（管理者はパスコードで免除）
  if (!isAdmin && !mail) {
    return { ok: false, need_login: true, message: '受講履歴を見るには、Googleでログインしてください。' };
  }

  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var now = new Date();
  var todayS = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var start = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
  var userName = name.trim();

  // 受講履歴（指定期間前 〜 現在）
  var history = findUserEvents(cal, userName, start, now, mail);
  history.sort(function(a, b) { return new Date(b.start).getTime() - new Date(a.start).getTime(); });

  // 予約内容の確認（現在 〜 120日先）
  var upcoming = findUserEvents(cal, userName, now, addDays(todayS, 120), mail);
  upcoming.sort(function(a, b) { return new Date(a.start).getTime() - new Date(b.start).getTime(); });

  return {
    ok: true,
    name: userName,
    is_admin: !!isAdmin,
    history: history,
    total: history.length,
    upcoming: upcoming,
    upcoming_total: upcoming.length,
    period_months: months,
    period_start: Utilities.formatDate(start, CONFIG.TIMEZONE, 'yyyy/MM/dd'),
    period_end: Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy/MM/dd')
  };
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { return jsonOut({ok: false, message: 'JSONエラー'}); }
  if (body.action === 'overview') return jsonOut(getOverview(body.name || '', Number(body.days) || CONFIG.OVERVIEW_DAYS, body.email || ''));
  if (body.action === 'next_data') return jsonOut(getNextData(body.name || '', Number(body.days) || 75, body.email || ''));
  if (body.action === 'schedule_get') return jsonOut({ ok: true, schedule: getSchedule_() });
  if (body.action === 'trial_apply') return jsonOut(trialApply_(body));
  if (body.action === 'schedule_set') return jsonOut(setSchedule_(body.passcode, body.schedule));
  if (body.action === 'admin_merge_duplicates') return jsonOut(mergeDuplicateLessons_(body.passcode, body.start || '', body.end || '', !!body.dry));
  if (body.action === 'admin_students') return jsonOut(getAdminStudents_(body.passcode));
  if (body.action === 'admin_boxes') return jsonOut(ensureBoxes_(body.passcode, body.month || '', !!body.dry));
  if (body.action === 'admin_kominkan') return jsonOut(syncKominkanCounts_(body.passcode, !!body.dry));
  if (body.action === 'admin_box_titles') return jsonOut(syncBoxTitlesIn_(body.passcode, body.start || '', body.end || '', !!body.dry));
  if (body.action === 'admin_import_events') return jsonOut(importEvents_(body.passcode, body.events || [], body.color || '', body.note || '', !!body.dry));
  LINE_CTX = { idToken: body.id_token || '', label: body.line_label || '', silent: !!body.line_silent };
  if (body.action === 'line_link') return jsonOut(lineLink_(body.id_token || '', body.name || ''));
  if (body.action === 'line_test') return jsonOut(lineTest_(body.passcode));
  if (body.action === 'standing_set') return jsonOut(standingSet_(body));
  if (body.action === 'standing_stop') return jsonOut(standingStop_(body.name || ''));
  if (body.action === 'standing_run') return jsonOut(standingRun_(body.passcode, body.month || '', !!body.dry));
  if (body.action === 'batch_reserve') return jsonOut(reserve(body.name, body.slots, body.class_details, body.email, body.add_to_calendar, body.passcode));
  if (body.action === 'batch_cancel') return jsonOut(cancel(body.name, body.event_ids, body.email, body.passcode));
  if (body.action === 'batch_absent') return jsonOut(markAbsent_(body.name, body.event_ids, body.passcode));
  if (body.action === 'attendance_history') return jsonOut(getAttendanceHistory(body.passcode, body.name || '', body.email || '', Number(body.months) || 3));
  return jsonOut({ok: false, message: '不明なアクション'});
}

function getOverview(name, days, email) {
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var start = todayStart();
  var slots = buildSlots(cal, start, days);
  if (!name || !name.trim()) return {ok: true, name: '', slots: slots, existing: [], months: getMonths(start, days)};
  var trimmed = name.trim();
  var end = addDays(start, days + 31);
  var existing = findUserEvents(cal, trimmed, start, end, email || '');
  return { ok: true, name: trimmed, slots: slots, existing: existing, months: getMonthsWithCount(start, days, existing) };
}

function reserve(name, slotIds, classDetails, email, addToCalendar, passcode) {
  if (!name || !name.trim()) return {ok: false, message: 'お名前を入力してください'};
  var userName = name.trim();
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return {ok: false, message: 'サーバーが一時的に混み合っています。少し時間をおいてからもう一度お試しください。'};

  try {
    // 管理者チェック: パスコードが正しければ締切チェックをスキップ
    var isAdmin = (passcode && passcode === CONFIG.ADMIN_PASSCODE);
    
    // 予約締切チェック (前日17:00まで) - 管理者の場合はスキップ
    var now = new Date();
    var deadlineLimit = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17, 0, 0); // 今日の17:00
    
    var title = makeTitle(classDetails);
    var minutes = getMinutes(classDetails);
    var created = [];
    var calendarAdded = 0;

    for (var i = 0; i < slotIds.length; i++) {
      var startTime = new Date(Number(slotIds[i]));
      if (isNaN(startTime.getTime())) continue;

      // 管理者でない場合のみ締切チェック
      if (!isAdmin) {
        // 判定: 予約日が明日以降か、または今日が17時前で明日以降の予約か
        var reservationDay = new Date(startTime.getFullYear(), startTime.getMonth(), startTime.getDate());
        var tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        
        if (reservationDay < tomorrow) {
          return {ok: false, message: '当日および過去の予約はできません。前日17:00までにご予約ください。'};
        }
        if (reservationDay.getTime() === tomorrow.getTime() && now > deadlineLimit) {
          return {ok: false, message: '明日の予約締切（本日17:00）を過ぎています。お急ぎの場合は教室へ直接ご連絡ください。'};
        }
      }

      var endTime = new Date(startTime.getTime() + minutes * 60000);
      var existing = findEventAt(cal, startTime, title);
      var newTitle = normalizeLessonTitle_(title, startTime);
      var eventId = "";

      if (existing) {
        eventId = existing.getId();
        var desc = existing.getDescription() || '';
        if (!hasName(desc, userName)) {
          existing.setDescription(addName(desc, userName, email));
        }
        syncBoxTitle_(existing);
      } else {
        var ev = cal.createEvent(newTitle, startTime, endTime, {
          description: addName('', userName, email),
          location: CONFIG.LOCATION,
          sendInvites: false
        });
        syncBoxTitle_(ev);
        eventId = ev.getId();
      }
      
      // 複数予約でAPI制限を避けるため、2件目以降は少し待ってからゲスト追加（リトライ付き）
      if (addToCalendar && email && eventId) {
        if (i > 0) Utilities.sleep(450);
        var ok = addGuestSilently(eventId, email);
        if (!ok) {
          Utilities.sleep(500);
          ok = addGuestSilently(eventId, email);
        }
        if (ok) calendarAdded++;
      }
      
      created.push({event_id: eventId, slot_id: String(slotIds[i]), start: startTime.toISOString()});
    }

    if (created.length > 0) sendNotification('予約', userName, created, title, email);
    var lineRes = created.length > 0 ? lineNotify_('予約', userName, created, LINE_CTX.label || title) : null;
    var msg = created.length + '件予約しました';
    if (addToCalendar && email && calendarAdded < created.length && calendarAdded >= 0) {
      msg += '（Googleカレンダー反映: ' + calendarAdded + '/' + created.length + '件）';
    }
    return {ok: true, message: msg, created: created, calendar_added: calendarAdded, line: lineRes};
  } finally {
    lock.releaseLock();
  }
}

/**
 * ゲストを「回答待ち」状態でサイレント追加する。
 * 主催者をattendeesに含めて「全員が辞退しました」表示を防ぎ、成功時trueを返す。
 */
function addGuestSilently(eventId, email) {
  try {
    var cleanId = eventId.split('@')[0];
    var event = Calendar.Events.get(CONFIG.CALENDAR_ID, cleanId);
    var attendees = event.attendees ? event.attendees.slice() : [];
    var organizerEmail = event.organizer && event.organizer.email ? event.organizer.email.toLowerCase() : '';

    // 主催者がattendeesにいない場合は先に追加（accepted）→「全員が辞退しました」を防ぐ
    if (organizerEmail && !attendees.some(function(a) { return (a.email || '').toLowerCase() === organizerEmail; })) {
      attendees.push({ email: event.organizer.email, responseStatus: 'accepted' });
    }
    var exists = attendees.some(function(a) { return (a.email || '').toLowerCase() === email.toLowerCase(); });
    if (!exists) {
      attendees.push({ email: email, responseStatus: 'needsAction' });
      Calendar.Events.patch({attendees: attendees}, CONFIG.CALENDAR_ID, cleanId, { sendUpdates: 'none' });
    }
    return true;
  } catch (e) {
    Logger.log('ゲスト追加失敗: ' + eventId + ' - ' + e.toString());
    return false;
  }
}

function cancel(name, eventIds, email, passcode) {
  if (!name || !name.trim()) return {ok: false, message: 'お名前を入力してください'};
  var userName = name.trim();
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return {ok: false, message: 'サーバーが一時的に混み合っています。少し時間をおいてからもう一度お試しください。'};

  try {
    // 管理者チェック: パスコードが正しければ締切チェックをスキップ
    var isAdmin = (passcode && passcode === CONFIG.ADMIN_PASSCODE);
    
    var now = new Date();
    var deadlineLimit = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17, 0, 0);
    var removed = [];
    var title = '';
    
    for (var i = 0; i < eventIds.length; i++) {
      var ev = cal.getEventById(eventIds[i]);
      if (!ev) continue;

      var startTime = ev.getStartTime();
      var reservationDay = new Date(startTime.getFullYear(), startTime.getMonth(), startTime.getDate());
      var tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

      // 管理者でない場合のみ締切チェック
      if (!isAdmin) {
        if (reservationDay < tomorrow || (reservationDay.getTime() === tomorrow.getTime() && now > deadlineLimit)) {
          return {ok: false, message: '当日および前日17:00を過ぎたキャンセルの受付はできません。教室へ直接ご連絡ください。'};
        }
      }

      var desc = ev.getDescription() || '';
      // 「名前」または「メールアドレス」のどちらかが一致する予約だけを、このユーザーの予約として扱う
      if (!hasName(desc, userName) && !eventHasEmail(ev, email)) continue;
      if (!title) title = baseTitle_(ev.getTitle());
      removed.push({slot_id: String(ev.getStartTime().getTime()), start: ev.getStartTime().toISOString()});

      var newDesc = removeName(desc, userName);
      if (newDesc.trim() || isBoxEvent_(ev)) {
        // まだ他の予約者がいる場合：この生徒だけを削除して通知
        // 教室の箱（水・金のグループ講座）は最後の1人が取り消しても消さずに「0人」に戻す（2026-10-28）
        ev.setDescription(newDesc);
        syncBoxTitle_(ev);
        // 管理者キャンセル時はemailが渡らないので、説明欄に保存していればそこから取得
        var emailToRemove = email || getEmailFromDesc(desc, userName);
        if (emailToRemove) removeGuestAndNotify(eventIds[i], emailToRemove);
      } else {
        // この生徒が最後（または唯一）の予約者の場合：予定ごと削除して通知
        // ※二重通知を防ぐため removeGuest は呼ばず、deleteEvent のみ実行
        deleteEventAndNotify(eventIds[i]);
      }
    }
    
    if (removed.length > 0) {
      // 管理者には常に通知
      sendNotificationToTeacher('取消', userName, removed, title, email);
      // ユーザーへのアプリメールは、Googleの通知があるので「Google未ログイン（＝Google通知がない）」場合のみ送信
      if (!email) {
        sendNotificationToUser('取消', userName, removed, title, email);
      }
    }
    var lineRes = removed.length > 0 ? lineNotify_('取消', userName, removed, LINE_CTX.label || title) : null;
    return {ok: true, message: removed.length + '件取り消しました', line: lineRes};
  } finally {
    lock.releaseLock();
  }
}

function removeGuestAndNotify(eventId, email) {
  try {
    var cleanId = eventId.split('@')[0];
    var event = Calendar.Events.get(CONFIG.CALENDAR_ID, cleanId);
    if (!event.attendees) return;

    var lowerEmail = email.toLowerCase();
    var newList = event.attendees.filter(function(a) { return a.email.toLowerCase() !== lowerEmail; });

    if (newList.length !== event.attendees.length) {
      // 削除通知を送信することで、相手のカレンダーから消去させる
      Calendar.Events.patch({attendees: newList}, CONFIG.CALENDAR_ID, cleanId, { sendUpdates: 'all' });
    }
  } catch (e) {
    Logger.log('ゲスト削除失敗: ' + e.toString());
  }
}

function deleteEventAndNotify(eventId) {
  try {
    var cleanId = eventId.split('@')[0];
    Calendar.Events.remove(CONFIG.CALENDAR_ID, cleanId, { sendUpdates: 'all' });
  } catch (e) {
    Logger.log('イベント削除失敗: ' + e.toString());
  }
}

// 通知機能を分割して整理
function sendNotification(type, userName, items, title, email) {
  sendNotificationToTeacher(type, userName, items, title, email);
  sendNotificationToUser(type, userName, items, title, email);
}

function sendNotificationToTeacher(type, userName, items, title, email) {
  if (!CONFIG.TEACHER_EMAIL) return;
  var dates = items.map(function(it) { return '・' + formatSlot(new Date(it.start)); }).join('\n');
  var now = new Date(), timestamp = Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy/MM/dd HH:mm');
  try {
    var teacherBody = userName + ' さんの予約が ' + type + ' されました。\n\n■ 内容: ' + title + '\n■ 日時:\n' + dates + '\n\n■ 連絡先: ' + (email || '（Google未ログイン）') + '\n■ 処理日時: ' + timestamp;
    GmailApp.sendEmail(CONFIG.TEACHER_EMAIL, '【TERACO予約】' + type + '通知 (' + userName + '様)', teacherBody, { name: 'TERACO予約システム' });
  } catch (e) { Logger.log('講師通知失敗: ' + e.toString()); }
}

function sendNotificationToUser(type, userName, items, title, email) {
  if (!email) return;
  var dates = items.map(function(it) { return '・' + formatSlot(new Date(it.start)); }).join('\n');
  try {
    var userBody = userName + ' 様\n\nTERACOラボのご予約が ' + type + ' されました。\n\n■ 予約内容: ' + title + '\n■ 予約日時:\n' + dates + '\n\nご不明な点がございましたら、お気軽にお問い合わせください。\n\nTERACOラボ';
    GmailApp.sendEmail(email, '【TERACO予約】' + type + '完了のお知らせ (' + userName + '様)', userBody, { name: 'TERACOラボ' });
  } catch (e) { Logger.log('ユーザー通知失敗: ' + e.toString()); }
}

// --- 共通ユーティリティ ---
function makeTitle(details) {
  if (!details || !details.category) return CONFIG.TITLE_PREFIX;
  return details.category + (details.course ? ' ' + details.course : '');
}
function getMinutes(details) {
  if (!details || !details.course) return 45;
  var c = details.course;
  var mm = String(c).match(/(\d+)\s*分/);
  if (mm) return Number(mm[1]);
  if (c.indexOf('90') >= 0 || c.indexOf('応用') >= 0 || c.indexOf('アドバンス') >= 0) return 90;
  if (c.indexOf('50') >= 0 || c.indexOf('個人') >= 0) return 50;
  return 45;
}
function findEventAt(cal, startTime, title) {
  var events = cal.getEvents(new Date(startTime.getTime() - 60000), new Date(startTime.getTime() + 60000));
  for (var i = 0; i < events.length; i++) {
    if (baseTitle_(events[i].getTitle()) === title && events[i].getStartTime().getTime() === startTime.getTime()) return events[i];
  }
  // 名前が少し違っても同じ講座なら同じ予定に入れる（例「スマホ 応用てらこ(90分)」と「スマホ 応用B(90分)」。2026-10-08 藤崎さん）
  var key = lessonKey_(title); if (!key) return null;
  var hit = null;
  for (var j = 0; j < events.length; j++) {
    var ev = events[j]; if (ev.getStartTime().getTime() !== startTime.getTime() || lessonKey_(ev.getTitle()) !== key) continue;
    if (!hit || /[AB]\s*[\(（]/.test(ev.getTitle())) hit = ev;   // 新しい名前（A/B つき）の予定を優先
  }
  return hit;
}
// 講座の見分け：「スマホ／パソコン」＋「応用／入門」＋分数。個人レッスン・体験会は対象外
function lessonKey_(title) {
  var t = baseTitle_(title); if (!/^(スマホ|パソコン)/.test(t) || /個人|体験/.test(t)) return '';
  var cat = /^パソコン/.test(t) ? 'pc' : 'sp';
  var kind = /応用|アドバンス/.test(t) ? 'adv' : /入門|ベーシック|基礎/.test(t) ? 'intro' : ''; if (!kind) return '';
  var m = t.match(/(\d+)\s*分/); return cat + '-' + kind + '-' + (m ? m[1] : '');
}
// 古いクラス名（応用てらこ・入門まなび など A/B が無いもの）を、曜日から A（水）／B（金）に直す
function normalizeLessonTitle_(title, start) {
  var t = String(title || ''); if (!lessonKey_(t) || /[AB]\s*[\(（]/.test(t)) return t;
  var dow = start.getDay(), k = dow === 3 ? 'A' : dow === 5 ? 'B' : ''; if (!k) return t;
  return t.replace(/(応用|入門)[^\(（\s]*\s*([\(（])/, '$1' + k + '$2');
}
// 管理者用：同じ時刻・同じ講座で分かれてしまった予定を1つにまとめる（新しい名前の予定に名前・ゲストを移し、古い方は通知なしで消す）
function mergeDuplicateLessons_(passcode, startStr, endStr, dry) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var start = startStr ? new Date(startStr + 'T00:00:00+09:00') : todayStart(), end = endStr ? new Date(endStr + 'T23:59:59+09:00') : addDays(start, 180);
  var groups = {}, out = [];
  cal.getEvents(start, end).forEach(function(ev) { var k = lessonKey_(ev.getTitle()); if (!k) return; var g = ev.getStartTime().getTime() + '|' + k; (groups[g] = groups[g] || []).push(ev); });
  Object.keys(groups).forEach(function(g) {
    var list = groups[g]; if (list.length < 2) return;
    var keep = list.filter(function(e) { return /[AB]\s*[\(（]/.test(e.getTitle()); })[0] || list[0];
    var desc = keep.getDescription() || '', moved = [];
    list.forEach(function(ev) {
      if (ev.getId() === keep.getId()) return;
      (ev.getDescription() || '').split('\n').map(function(l) { return l.trim(); }).filter(String).forEach(function(line) {
        if (line.indexOf('email:') === 0) { if (desc.indexOf(line) < 0) desc += (desc ? '\n' : '') + line; return; }
        if (isJunkLine(line)) return;
        if (!hasName(desc, line)) { desc = addName(desc, line, ''); moved.push(line); }
      });
      var guests = []; try { guests = ev.getGuestList().map(function(x) { return x.getEmail(); }); } catch (e) {}
      if (!dry) {
        keep.setDescription(desc);
        guests.forEach(function(em) { if (em) addGuestSilently(keep.getId(), em); });
        Calendar.Events.remove(CONFIG.CALENDAR_ID, ev.getId().split('@')[0], { sendUpdates: 'none' });
      }
      out.push({ when: Utilities.formatDate(ev.getStartTime(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm'), from: ev.getTitle(), to: keep.getTitle(), moved: moved, guests: guests.length });
    });
  });
  return { ok: true, dry: !!dry, merged: out };
}
function findUserEvents(cal, userName, start, end, email) {
  var events = cal.getEvents(start, end);
  var result = [];
  var search = normalize(userName);
  for (var i = 0; i < events.length; i++) {
    var ev = events[i], desc = ev.getDescription() || '', title = ev.getTitle() || '';
    // 条件:
    // 1) 説明欄の名前が一致
    // 2) タイトルに名前が含まれる（旧形式）
    // 3) Googleカレンダーのゲストに、ログイン中のメールアドレスが含まれる
    if (hasName(desc, userName) || normalize(title).indexOf(search) >= 0 || eventHasEmail(ev, email)) {
      var st = ev.getStartTime();
      result.push({ event_id: ev.getId(), slot_id: String(st.getTime()), start: st.toISOString(), label: formatSlot(st), month_key: monthKey(st), class_title: baseTitle_(title) });
    }
  }
  return result;
}

/**
 * イベントのゲストに指定メールアドレスが含まれているかを判定
 */
function eventHasEmail(ev, email) {
  if (!email) return false;
  var target = String(email).trim().toLowerCase();
  if (!target) return false;
  try {
    var guests = ev.getGuestList();
    for (var i = 0; i < guests.length; i++) {
      var ge = (guests[i].getEmail() || '').toLowerCase();
      if (ge === target) return true;
    }
  } catch (e) {
    Logger.log('eventHasEmail error: ' + e.toString());
  }
  return false;
}

/**
 * 説明欄から名前に対応するメールアドレスを取得（予約時にemail付きで保存した場合）
 */
function getEmailFromDesc(desc, userName) {
  if (!desc || !userName) return '';
  var lines = desc.split('\n'), search = normalize(userName);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line.indexOf('email:') === 0) {
      var parts = line.split(':');
      if (parts.length >= 3) {
        var storedName = parts.slice(1, -1).join(':');
        var storedEmail = parts[parts.length - 1];
        if (normalize(storedName) === search && storedEmail.indexOf('@') >= 0) return storedEmail;
      }
    }
  }
  return '';
}

function hasName(desc, userName) {
  var search = normalize(userName), lines = desc.split('\n');
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line.indexOf(ABSENT_PREFIX) === 0) continue;
    if (isNoteLine_(line)) continue;
    if (line && (normalize(line) === search || normalize(line).indexOf(search) >= 0)) return true;
  }
  return false;
}
function addName(desc, userName, email) {
  var lines = desc.split('\n'), names = [], notes = [], search = normalize(userName);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line && isNoteLine_(line)) { notes.push(line); continue; }
    if (line && !isJunkLine(line)) names.push(line);
  }
  if (!names.some(function(n) { return normalize(n) === search; })) {
    names.push(userName);
    if (email && String(email).trim().indexOf('@') >= 0) {
      names.push('email:' + userName + ':' + String(email).trim());
    }
  }
  return names.join('\n') + (notes.length ? '\n\n' + notes.join('\n') : '');
}
function removeName(desc, userName) {
  var lines = desc.split('\n'), result = [], notes = [], search = normalize(userName);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line) continue;
    if (isNoteLine_(line)) { notes.push(line); continue; }
    if (isJunkLine(line)) continue;
    if (normalize(line) === search) continue;
    if (line.indexOf('email:') === 0) {
      var parts = line.split(':');
      if (parts.length >= 3 && normalize(parts.slice(1, -1).join(':')) === search) continue;
    }
    result.push(line);
  }
  return result.join('\n') + (notes.length ? '\n\n' + notes.join('\n') : '');
}
// 欠席の印（2026-10-23 藤崎さん「予定に入っていて欠席した人は、名前を残して欠席と書いておくといい。まっさらに消えるといたのかいなかったのか分からない」）
//   説明欄の「欠席:氏名」の行。予約している人には数えない（人数・本人の予約一覧にも出ない）
var ABSENT_PREFIX = '欠席:';
function isJunkLine(line) {
  var lower = line.toLowerCase();
  return lower.indexOf('namekey') >= 0 || line.indexOf('予約者') >= 0 || line === '---' || line.indexOf('email:') === 0 || line.indexOf(ABSENT_PREFIX) === 0 || isNoteLine_(line);
}
// 説明欄のメモの行（人の名前ではない行）。人数に数えない・名前の付け外しでも消さない
// 2026-12-18 応用B の説明欄の「公民館講座から「年賀状を作ろう」をやろう」を1人と数え、2人の回が「3人」になった
//   藤崎さん「そういう間違いがないようにしてほしい」
//   名前の行は漢字・かなだけの短い行。かぎかっこ・句読点・数字・「さん」を含む行や長い行はメモとみなす
function isNoteLine_(line) {
  var s = String(line || '').trim();
  if (!s) return false;
  if (s.length > 12) return true;
  if (/[「」『』、。，．,.!！?？:：（）()→※#＃・\/0-9０-９]/.test(s)) return true;
  if (s.indexOf('さん') >= 0 || s.indexOf('様') >= 0) return true;
  return false;
}
function normalize(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase().replace(/﨑/g, '崎').replace(/髙/g, '高').replace(/濵/g, '浜').replace(/邊/g, '辺').replace(/邉/g, '辺').replace(/齋/g, '斎');
}
/**
 * 曜日別の全スロット（コース問わず全パターンのスーパーセット）
 * フロントエンド側でコース別にフィルタリングする
 *   個人レッスン: 月(1)・火(2)・木(4) → 10-17時1時間おき(12/13除く), 水(3)・金(5) → 17:00のみ
 *   グループ系  : 水(3)・金(5) → 10:00/14:00/16:00
 *   ※GASは水金の全パターン [10:00, 14:00, 16:00, 17:00] を返し、月火木は [10:00,11:00,14:00,15:00,16:00,17:00] を返す
 */
function getTimesForDay(day) {
  var dow = day.getDay(); // 0=日,1=月,2=火,3=水,4=木,5=金,6=土
  if (dow === 1 || dow === 2 || dow === 4) {
    return ['10:00', '11:00', '14:00', '15:00', '16:00', '17:00'];
  }
  if (dow === 3 || dow === 5) {
    return ['10:00', '14:00', '16:00', '17:00'];
  }
  return [];
}

function buildSlots(cal, start, days) {
  var slots = [], now = new Date(), end = addDays(start, days), events = cal.getEvents(start, end);
  for (var d = 0; d < days; d++) {
    var day = addDays(start, d);
    var times = getTimesForDay(day);
    for (var t = 0; t < times.length; t++) {
      var time = times[t], st = atTime(day, time);
      if (st <= now) continue;
      var et = new Date(st.getTime() + CONFIG.SLOT_MINUTES * 60000), count = 0;
      for (var e = 0; e < events.length; e++) {
        var ev = events[e];
        if (ev.getStartTime() < et && ev.getEndTime() > st) {
          var names = (ev.getDescription() || '').split('\n').filter(function(l) { return l.trim() && !isJunkLine(l.trim()); });
          count += names.length;
        }
      }
      slots.push({ slot_id: String(st.getTime()), iso: st.toISOString(), day_key: formatDate(st), day_label: formatDay(st), start_time: time, month_key: monthKey(st), capacity: CONFIG.CAPACITY, reserved_count: count });
    }
  }
  return slots;
}
function getMonths(start, days) {
  var months = [], seen = {};
  for (var i = 0; i < days; i++) {
    var key = monthKey(addDays(start, i));
    if (!seen[key]) { seen[key] = true; months.push({key: key, label: monthLabel(key), limit: CONFIG.MONTHLY_LIMIT, reserved: 0, remaining: CONFIG.MONTHLY_LIMIT}); }
  }
  return months;
}
function getMonthsWithCount(start, days, existing) {
  var months = getMonths(start, days), counts = {};
  for (var i = 0; i < existing.length; i++) { counts[existing[i].month_key] = (counts[existing[i].month_key] || 0) + 1; }
  for (var j = 0; j < months.length; j++) { var m = months[j]; m.reserved = counts[m.key] || 0; m.remaining = Math.max(0, m.limit - m.reserved); }
  return months;
}
function jsonOut(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
function todayStart() { var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, n) { var r = new Date(d.getTime()); r.setDate(r.getDate() + n); return r; }
function atTime(d, hhmm) { var p = hhmm.split(':'); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(p[0]), Number(p[1] || 0)); }
function formatDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function formatDay(d) { return (d.getMonth() + 1) + '/' + d.getDate() + '(' + ['日', '月', '火', '水', '木', '金', '土'][d.getDay()] + ')'; }
function formatSlot(d) { return formatDay(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function monthKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
function monthLabel(k) { var p = k.split('-'); return p[0] + '年' + Number(p[1]) + '月'; }
function pad(n) { return n < 10 ? '0' + n : String(n); }

// =====================================================================
// v50 追加：新デザイン（pwa-reserve-next）用。ここから下は新しい処理だけ。
// 既存の overview / batch_reserve / batch_cancel などは一切変更していない。
// =====================================================================

// 2026年10月からの時間割（0=日…6=土）。火木=個人レッスン、水金=グループ講座
var NEXT_TIMES = {
  2: ['10:00', '11:00', '14:00', '15:00', '16:00', '17:00'],
  3: ['10:00', '11:00', '14:00', '16:00'],
  4: ['10:00', '11:00', '14:00', '15:00', '16:00', '17:00'],
  5: ['10:00', '14:00', '15:00', '16:00']
};

// 受講の予約イベントか（タイトル先頭で判定。私用の予定を人数に数えないため）
function isLessonTitle_(title) {
  return /^(スマホ|パソコンAI|TERACO予約)/.test(baseTitle_(title));
}

// 講座カレンダー（正本）。スクリプトプロパティに JSON で保存する
function getSchedule_() {
  var empty = { published: [], off: [], events: [], updated: '' };
  var raw = PropertiesService.getScriptProperties().getProperty('SCHEDULE_JSON');
  if (!raw) return empty;
  try { var o = JSON.parse(raw); return { published: o.published || [], off: o.off || [], events: o.events || [], updated: o.updated || '' }; }
  catch (e) { return empty; }
}

function setSchedule_(passcode, schedule) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  if (!schedule || typeof schedule !== 'object') return { ok: false, message: '講座カレンダーの内容が空です' };
  var isDay = function(x) { return /^\d{4}-\d{2}-\d{2}$/.test(String(x)); };
  var isMonth = function(x) { return /^\d{4}-\d{2}$/.test(String(x)); };
  var clean = {
    published: (schedule.published || []).filter(isMonth).sort(),
    off: (schedule.off || []).filter(isDay).sort(),
    events: (schedule.events || []).filter(function(ev) { return ev && isDay(ev.day) && /^\d{2}:\d{2}$/.test(String(ev.time)) && ev.label; })
      .map(function(ev) { return { day: String(ev.day), time: String(ev.time), label: String(ev.label).slice(0, 30), min: Number(ev.min) || 45 }; }),
    updated: new Date().toISOString()
  };
  var json = JSON.stringify(clean);
  if (json.length > 8500) return { ok: false, message: '講座カレンダーのデータが大きすぎます。古い月の休みを整理してください。' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, message: 'サーバーが混み合っています。少し待ってからもう一度お試しください。' };
  var before = getSchedule_().published;
  try { PropertiesService.getScriptProperties().setProperty('SCHEDULE_JSON', json); }
  finally { lock.releaseLock(); }
  // v62 定期予約：新しく確定・公開した月に、チェックした方の予約を入れる（1つの月につき1回だけ。失敗しても保存は通す）
  var standing = [];
  clean.published.filter(function(mk) { return before.indexOf(mk) < 0 && mk >= monthKey(todayStart()); }).forEach(function(mk) {
    var flag = 'STANDING_DONE_' + mk; if (prop_(flag)) return;
    try { var r = standingRun_(passcode, mk, false); standing.push(r); if (r && r.ok) PropertiesService.getScriptProperties().setProperty(flag, new Date().toISOString()); }
    catch (e) { standing.push({ ok: false, month: mk, message: String(e) }); }
  });
  // 講座カレンダー（休みの日）を保存したら、今月と来月の教室の箱をそろえる（v61。失敗しても保存は通す）
  var boxes = null;
  try { var mk0 = monthKey(todayStart()); boxes = [ensureBoxes_(passcode, mk0, false), ensureBoxes_(passcode, addMonthKey_(mk0, 1), false)]; } catch (e) { boxes = { ok: false, message: String(e) }; }
  return { ok: true, schedule: clean, boxes: boxes, standing: standing };
}

// 新デザインが1回の通信で必要なものを全部受け取る：空き枠・自分の予約・講座カレンダー
function getNextData(name, days, email) {
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var start = todayStart(), now = new Date();
  days = Math.min(Math.max(days, 7), 100);
  var end = addDays(start, days), events = cal.getEvents(start, end);
  var evs = events.map(function(ev) {
    var title = ev.getTitle() || '';
    var lesson = isLessonTitle_(title);
    var names = lesson ? (ev.getDescription() || '').split('\n').filter(function(l) { return l.trim() && !isJunkLine(l.trim()); }).length : 0;
    return { s: ev.getStartTime().getTime(), e: ev.getEndTime().getTime(), allDay: ev.isAllDayEvent(), names: names };
  });
  var slots = [];
  for (var d = 0; d < days; d++) {
    var day = addDays(start, d), dow = day.getDay(), times = NEXT_TIMES[dow] || [];
    var solo = (dow === 2 || dow === 4);                       // 個人レッスンの日は定員1人・50分
    for (var t = 0; t < times.length; t++) {
      var st = atTime(day, times[t]); if (st <= now) continue;
      var s0 = st.getTime(), e0 = s0 + (solo ? 50 : 45) * 60000, count = 0, busy = false;
      for (var i = 0; i < evs.length; i++) {
        if (evs[i].s < e0 && evs[i].e > s0) { count += evs[i].names; if (!evs[i].allDay) busy = true; }
      }
      slots.push({ slot_id: String(s0), iso: st.toISOString(), day_key: formatDate(st), day_label: formatDay(st), start_time: times[t],
                   month_key: monthKey(st), capacity: solo ? 1 : CONFIG.CAPACITY, reserved_count: count, busy: solo ? busy : false });
    }
  }
  var existing = [], pastThisMonth = 0;
  if (name && name.trim()) existing = findUserEvents(cal, name.trim(), start, addDays(start, days + 31), email || '');
  if (name && name.trim()) {
    var ms = new Date(start.getFullYear(), start.getMonth(), 1);
    if (ms < start) pastThisMonth = findUserEvents(cal, name.trim(), ms, start, email || '').filter(function(e) { var t = e.class_title || ''; return isLessonTitle_(t) && !/個人|【個|個別|マンツーマン|体験/.test(t); }).length;
  }
  var plan = getPlan_(name); if (plan) { plan.past = {}; plan.past[monthKey(start)] = pastThisMonth; }
  return { ok: true, version: 'v62', name: (name || '').trim(), slots: slots, existing: existing, schedule: getSchedule_(), plan: plan, standing: name ? standingGet_(name) : null };
}

// =====================================================================
// v51 追加：LINEのお知らせ。ここから下は新しい処理だけ。
//   必要なスクリプトプロパティ（藤崎さんが貼る。コードには書かない）:
//     LINE_LOGIN_CHANNEL_ID … LIFFを載せたLINEログインチャネルのチャネルID（本人確認用）
//     LINE_244_TOKEN        … スマホ教室TERACO(@244jldgi) Messaging API のチャネルアクセストークン（長期）
//     LINE_TEACHER_TOKEN / LINE_TEACHER_TO … 先生あて見張り通知（任意。無ければメールのみ）
// =====================================================================
var LINE_CTX = { idToken: '', label: '', silent: false };
var LINE_PUSH_LIMIT = 200;   // 無料プランの月あたりの上限（この数に達したら自動送信を止め、予約は通す）
var LINE_WARN_AT = 150;

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

// LIFFのIDトークンをLINEに問い合わせて本人確認する。成功で {sub, name}、失敗で null
function lineVerify_(idToken) {
  var cid = prop_('LINE_LOGIN_CHANNEL_ID') || LINE_LOGIN_CHANNEL_ID_DEFAULT; if (!idToken || !cid) return null;
  try {
    var res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', { method: 'post', payload: { id_token: idToken, client_id: cid }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    var o = JSON.parse(res.getContentText()); return o && o.sub ? { sub: o.sub, name: o.name || '' } : null;
  } catch (e) { return null; }
}

// 名前 ⇄ LINEの対応表（紐付きスプレッドシートの「LINE連携」シート）。無ければスクリプトプロパティに退避
function lineUsersSheet_() {
  try { var ss = SpreadsheetApp.getActiveSpreadsheet(); if (!ss) return null;
    var sh = ss.getSheetByName('LINE連携'); if (!sh) { sh = ss.insertSheet('LINE連携'); sh.appendRow(['名前(正規化)', 'LINE userId', 'LINE表示名', '登録した名前', '更新日時']); }
    return sh; } catch (e) { return null; }
}
function lineUserSave_(name, sub, disp) {
  var key = normalize(name); if (!key || !sub) return;
  var sh = lineUsersSheet_();
  if (sh) {
    var vals = sh.getDataRange().getValues(), now = new Date();
    for (var i = 1; i < vals.length; i++) { if (String(vals[i][0]) === key) { sh.getRange(i + 1, 2, 1, 4).setValues([[sub, disp, name, now]]); SpreadsheetApp.flush(); return; } }
    sh.appendRow([key, sub, disp, name, now]); SpreadsheetApp.flush(); return;
  }
  var raw = prop_('LINE_USERS'); var m = {}; try { m = raw ? JSON.parse(raw) : {}; } catch (e) { m = {}; }
  m[key] = sub; PropertiesService.getScriptProperties().setProperty('LINE_USERS', JSON.stringify(m));
}
function lineUserFind_(name) {
  var key = normalize(name); if (!key) return '';
  var sh = lineUsersSheet_();
  if (sh) { var vals = sh.getDataRange().getValues(); for (var i = 1; i < vals.length; i++) { if (String(vals[i][0]) === key) return String(vals[i][1] || ''); } return ''; }
  try { var m = JSON.parse(prop_('LINE_USERS') || '{}'); return m[key] || ''; } catch (e) { return ''; }
}

// アプリがLINEの中で開かれたとき：本人確認して、名前とLINEを結びつける
function lineLink_(idToken, name) {
  var v = lineVerify_(idToken); if (!v) return { ok: false, message: '本人確認できませんでした' };
  if (name && name.trim()) lineUserSave_(name.trim(), v.sub, v.name);
  return { ok: true, line_user_id: v.sub, display_name: v.name, linked: !!(name && name.trim()) };
}

// 今月の送信数（月が変わったら0から）
function lineCounter_() {
  var ym = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMM'), p = PropertiesService.getScriptProperties();
  if (p.getProperty('LINE_PUSH_YM') !== ym) { p.setProperties({ LINE_PUSH_YM: ym, LINE_PUSH_N: '0', LINE_ALERT_150: '', LINE_ALERT_200: '' }); }
  return { ym: ym, n: Number(p.getProperty('LINE_PUSH_N') || 0) };
}
function lineCountUp_() { var c = lineCounter_(); PropertiesService.getScriptProperties().setProperty('LINE_PUSH_N', String(c.n + 1)); return c.n + 1; }

// 先生に見張りの知らせ（メールは必ず。LINEは設定があれば）
function lineAlertTeacher_(n) {
  var p = PropertiesService.getScriptProperties(), key = n >= LINE_PUSH_LIMIT ? 'LINE_ALERT_200' : 'LINE_ALERT_150';
  if (p.getProperty(key)) return; p.setProperty(key, '1');
  var text = n >= LINE_PUSH_LIMIT
    ? '【TERACO予約】今月のLINEお知らせが' + n + '通に達しました。無料プランの上限（' + LINE_PUSH_LIMIT + '通）のため、今月はこれ以降の自動お知らせを止めます（予約自体は通ります）。有料プランへの変更を検討してください。'
    : '【TERACO予約】今月のLINEお知らせが' + n + '通になりました。無料プランの上限は' + LINE_PUSH_LIMIT + '通です。';
  try { if (CONFIG.TEACHER_EMAIL) GmailApp.sendEmail(CONFIG.TEACHER_EMAIL, '【TERACO予約】LINEお知らせ ' + n + '通', text, { name: 'TERACO予約システム' }); } catch (e) {}
  var tk = prop_('LINE_TEACHER_TOKEN') || prop_('LINE_244_TOKEN'), to = prop_('LINE_TEACHER_TO');   // 先生あては同じ公式LINEから送ってよい
  if (tk && to) { try { UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + tk },
    payload: JSON.stringify({ to: to, messages: [{ type: 'text', text: text }] }), muteHttpExceptions: true }); } catch (e) {} }
}

// 設定の確認（管理者用）：値は返さず「入っているか」だけ。先生のLINEへ試しの1通を送る（送信数には数えない）
function lineTest_(passcode) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var tk = prop_('LINE_244_TOKEN'), to = prop_('LINE_TEACHER_TO'), cid = prop_('LINE_LOGIN_CHANNEL_ID') || LINE_LOGIN_CHANNEL_ID_DEFAULT;
  var st = { has_token: !!tk, has_teacher_to: !!to, login_channel_id: cid, push_count: lineCounter_() };
  if (!tk || !to) return { ok: false, message: '設定が足りません', status: st };
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + tk },
    payload: JSON.stringify({ to: to, messages: [{ type: 'text', text: '【TERACO予約】LINEお知らせの設定ができました。これは先生あての確認メッセージです。' }] }), muteHttpExceptions: true });
  return { ok: res.getResponseCode() === 200, http: res.getResponseCode(), body: res.getResponseCode() === 200 ? '' : res.getContentText().slice(0, 200), status: st };
}

// 生徒のLINEへお知らせ。結果 {sent, reason, count} を返す（送れなくても予約は成立させる）
var LINE_NOTIFY_ENABLED = false;   // 生徒へのLINEお知らせ。2026-09-25 藤崎さん「LINEの控えはいらない」で停止。true に戻せば再開（トークン等の設定は残してある）
function lineNotify_(type, userName, items, label) {
  if (!LINE_NOTIFY_ENABLED) return { sent: false, reason: 'disabled' };
  if (LINE_CTX.silent) return { sent: false, reason: 'silent' };
  var token = prop_('LINE_244_TOKEN'); if (!token) return { sent: false, reason: 'not_configured' };
  var to = ''; var v = lineVerify_(LINE_CTX.idToken);
  if (v) { to = v.sub; lineUserSave_(userName, v.sub, v.name); } else { to = lineUserFind_(userName); }
  if (!to) return { sent: false, reason: 'not_linked' };
  var c = lineCounter_();
  if (c.n >= LINE_PUSH_LIMIT) { lineAlertTeacher_(c.n); return { sent: false, reason: 'limit', count: c.n }; }
  var dates = items.map(function(it) { return '・' + formatSlot(new Date(it.start)); }).join('\n');
  var text = type === '予約'
    ? '【スマホ教室TERACO】予約を受け付けました\n\n' + userName + ' さん\n' + label + '\n' + dates + '\n\n変更・取り消しは前日17時まで予約アプリからできます。'
    : '【スマホ教室TERACO】予約を取り消しました\n\n' + userName + ' さん\n' + label + '\n' + dates + '\n\nまたのご予約をお待ちしています。';
  try {
    var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ to: to, messages: [{ type: 'text', text: text }] }), muteHttpExceptions: true });
    var code = res.getResponseCode();
    if (code === 200) { var n = lineCountUp_(); if (n === LINE_WARN_AT || n === LINE_PUSH_LIMIT) lineAlertTeacher_(n); return { sent: true, count: n }; }
    // 403 = 友だちでない／ブロック中。送れないが予約は成立
    return { sent: false, reason: code === 403 ? 'not_friend' : 'error', code: code };
  } catch (e) { return { sent: false, reason: 'error' }; }
}



// 管理者用：予約していた人のお休み。名前を消さずに「欠席:氏名」に書き換える（2026-10-23）。お知らせのメールは送らない
function markAbsent_(userName, eventIds, passcode) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID), done = [], search = normalize(userName);
  (eventIds || []).forEach(function(id) {
    var ev = cal.getEventById(id); if (!ev) return;
    var lines = (ev.getDescription() || '').split('\n'), out = [], hit = false;
    lines.forEach(function(l) {
      var t = l.trim();
      if (t && t.indexOf(ABSENT_PREFIX) !== 0 && !isJunkLine(t) && normalize(t) === search) { hit = true; return; }
      if (t.indexOf('email:' + userName + ':') === 0) return;   // その人のメールの控えも外す
      out.push(l);
    });
    var already = out.some(function(l) { return normalize(l.trim()) === normalize(ABSENT_PREFIX + userName); });
    if (!hit && already) { done.push({ event_id: id, already: true }); return; }
    if (!hit) return;
    out.push(ABSENT_PREFIX + userName);
    ev.setDescription(out.join('\n'));
    syncBoxTitle_(ev);
    done.push({ event_id: id, start: ev.getStartTime().toISOString(), title: baseTitle_(ev.getTitle()) });
  });
  return { ok: true, message: done.length + '件を欠席にしました', done: done };
}

// =====================================================================
// v61 追加：教室の箱（2026-10-28 藤崎さん）
//   水・金のグループ講座（6クラス）は、予約が0人でも Google カレンダーに予定（箱）を置き、
//   題名の頭に人数を出す（例「0人 スマホ 応用B(90分)」。題名が長いと後ろが切れるので人数を先に）。0人の日は先生が別の仕事を入れられる。
//   予定を2つ立てない：予約は今までどおり findEventAt（講座の見分け lessonKey_）で同じ時刻の箱を探して入れる。
//   人数＝説明欄の名前の数（「欠席:」の行・メールの控えは数えない）。個人レッスン・体験会は今までどおり（箱なし・人数なし）
//   題名の人数は表示だけ。予約一覧・管理者の一覧・顧客管理へ返す題名は baseTitle_ で人数を外す
// =====================================================================
var BOX_CLASSES = [   // timetable.js（時間割の正本）と同じ。時間割を変えたらここも直す
  { dow: 3, time: '10:00', title: 'パソコンAI 入門A(45分)', min: 45 },
  { dow: 3, time: '14:00', title: 'スマホ 応用A(90分)', min: 90 },
  { dow: 3, time: '16:00', title: 'スマホ 入門A(45分)', min: 45 },
  { dow: 5, time: '10:00', title: 'スマホ 応用B(90分)', min: 90 },
  { dow: 5, time: '14:00', title: 'スマホ 入門B(45分)', min: 45 },
  { dow: 5, time: '16:00', title: 'パソコンAI 入門B(45分)', min: 45 }
];
var BOX_MONTHS_AHEAD = 6;                // 箱を置く範囲（今月を入れて6か月）
var BOX_FROM = '2026-10-01';            // この日から人数を付ける（2026-10-28 藤崎さん「10月分も人数を頭に」で11/1から10/1へ。9月以前はさわらない）
var BOX_COUNT_HEAD_RE = /^\s*[0-9０-９]+人\s*/;   // 題名の頭の「3人 」（2026-10-28 藤崎さん「人数を頭に。そこが一番大事」）
var BOX_COUNT_RE = /\s*[0-9０-９]+人$/;          // 最初の版の、題名の最後の「 3人」（外すときだけ使う）

function baseTitle_(t) { return String(t || '').replace(BOX_COUNT_HEAD_RE, '').replace(BOX_COUNT_RE, ''); }
function boxTitle_(base, n) { return n + '人 ' + base; }
function isBoxEvent_(ev) {
  if (!ev) return false;
  var day = formatDate(ev.getStartTime()), t = baseTitle_(ev.getTitle());
  if (isTrialTitle_(t)) return day >= TRIAL_BOX_FROM;   // 体験会も、人数を付けて、0人になっても予定を残す（v63）
  return !!lessonKey_(t) && day >= BOX_FROM;
}
function boxCount_(ev) {
  return (ev.getDescription() || '').split('\n').filter(function(l) { return l.trim() && !isJunkLine(l.trim()); }).length;
}
// 箱の題名の人数を、説明欄の名前の数に合わせる
function syncBoxTitle_(ev) {
  if (!isBoxEvent_(ev)) return;
  var t = ev.getTitle() || '', want = boxTitle_(baseTitle_(t), boxCount_(ev));
  if (want !== t) ev.setTitle(want);
}
// 箱をそろえる：その月の水・金の6クラスに箱が無ければ「0人」で置き、ある箱は人数を付け直す
//   month 'YYYY-MM'（空なら今月から5か月先まで）。休みの日（講座カレンダーの off）と過ぎた日は飛ばす。dry=true なら数えるだけ
function ensureBoxes_(passcode, month, dry) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var today = todayStart(), months = [];
  if (/^\d{4}-\d{2}$/.test(String(month))) months.push(String(month));
  else {   // 今月から5か月先まで（半年分）。2026-10-28 藤崎さん「半年先ぐらいまでは Google カレンダーに反映していい」。休みは講座カレンダーに1年分登録済み
    for (var i = 0; i < BOX_MONTHS_AHEAD; i++) months.push(addMonthKey_(monthKey(today), i));
  }
  var off = {}; getSchedule_().off.forEach(function(d) { off[d] = true; });
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, message: 'サーバーが混み合っています。少し待ってからもう一度お試しください。' };
  var created = [], fixed = [], kept = 0, offBoxes = [];
  try {
    months.forEach(function(mk) {
      var y = Number(mk.slice(0, 4)), m = Number(mk.slice(5, 7)) - 1;
      for (var d = new Date(y, m, 1); d.getMonth() === m; d = addDays(d, 1)) {
        var key = formatDate(d);
        if (d < today || key < BOX_FROM) continue;
        if (off[key]) {   // 休みの日に箱が残っていたら知らせるだけ（消すのは先生が手で）
          BOX_CLASSES.forEach(function(c) { if (c.dow !== d.getDay()) return; var ev = findEventAt(cal, atTime(d, c.time), c.title); if (ev) offBoxes.push(key + ' ' + c.time + ' ' + ev.getTitle()); });
          continue;
        }
        BOX_CLASSES.forEach(function(c) {
          if (c.dow !== d.getDay()) return;
          var st = atTime(d, c.time), ev = findEventAt(cal, st, c.title), label = key + ' ' + c.time + ' ' + c.title;
          if (!ev) {
            if (!dry) cal.createEvent(boxTitle_(c.title, 0), st, new Date(st.getTime() + c.min * 60000), { location: CONFIG.LOCATION, description: '' });
            created.push(label);
            return;
          }
          var before = ev.getTitle();
          if (!dry) syncBoxTitle_(ev);
          var want = boxTitle_(baseTitle_(before), boxCount_(ev));
          if (dry ? (before !== want) : (ev.getTitle() !== before)) fixed.push(label + '：' + before + ' → ' + want);
          else kept++;
        });
      }
    });
  } finally { lock.releaseLock(); }
  return { ok: true, dry: !!dry, months: months, created: created, fixed: fixed, kept: kept, off_boxes: offBoxes };
}
// 時間で動かすとき用（Apps Script のトリガーから呼ぶ。毎朝、今月と来月の箱をそろえる）
function dailyBoxes() { Logger.log(JSON.stringify(ensureBoxes_(CONFIG.ADMIN_PASSCODE, '', false))); }


// =====================================================================
// 管理者用：予定をまとめて TERACO.LABO（primary）に写す（2026-10-28 公民館講座の別カレンダー「出張講座」を外す前に、過去の分も記録として残す）
//   events: [{title, start, end, allDay, location, description}]（allDay のとき start/end は 'YYYY-MM-DD'、end は翌日）
//   同じ日に同じ題名の予定があれば作らない（何回流しても二重にならない）。color は '10'（バジル＝濃い緑）など
// =====================================================================
function importEvents_(passcode, events, color, note, dry) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID), made = [], skipped = [], failed = [];
  var day = function(s) { var p = String(s).slice(0, 10).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); };
  events.forEach(function(e) {
    try {
      var st = e.allDay ? day(e.start) : new Date(e.start), en = e.allDay ? day(e.end) : new Date(e.end);
      var d0 = new Date(st.getFullYear(), st.getMonth(), st.getDate()), same = cal.getEvents(d0, addDays(d0, 1)).some(function(x) {
        return x.getTitle() === e.title && (e.allDay ? x.isAllDayEvent() : x.getStartTime().getTime() === st.getTime());
      });
      if (same) { skipped.push(formatDate(st) + ' ' + e.title); return; }
      if (!dry) {
        var desc = [e.description || '', note || ''].filter(function(x) { return x; }).join('\n\n');
        var opt = { description: desc, location: e.location || '' };
        var ev = e.allDay ? cal.createAllDayEvent(e.title, st, en, opt) : cal.createEvent(e.title, st, en, opt);
        if (color) ev.setColor(String(color));
        Utilities.sleep(150);
      }
      made.push(formatDate(st) + ' ' + e.title);
    } catch (err) { failed.push((e.start || '') + ' ' + e.title + '：' + err); }
  });
  return { ok: true, dry: !!dry, made: made.length, skipped: skipped, failed: failed };
}

// 管理者用：期間内の教室の予定（過ぎた日も）の題名の人数だけを付け直す。箱は作らない（過ぎた日に0人の箱を後から作らないため）
function syncBoxTitlesIn_(passcode, startStr, endStr, dry) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startStr) || !/^\d{4}-\d{2}-\d{2}$/.test(endStr)) return { ok: false, message: 'start / end は YYYY-MM-DD' };
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID), out = [], kept = 0;
  cal.getEvents(new Date(startStr + 'T00:00:00'), new Date(endStr + 'T23:59:59')).forEach(function(ev) {
    if (!isBoxEvent_(ev)) return;
    var before = ev.getTitle(), want = boxTitle_(baseTitle_(before), boxCount_(ev));
    if (before === want) { kept++; return; }
    if (!dry) ev.setTitle(want);
    out.push(formatSlot(ev.getStartTime()) + '：' + before + ' → ' + want);
  });
  return { ok: true, dry: !!dry, fixed: out, kept: kept };
}

// =====================================================================
// 公民館講座の人数（2026-10-28 藤崎さん「公民館講座の人数は Google フォームの申込の人数を当てる。直接・市役所に電話の申込は
//   フォームにつながっているスプレッドシートに足すので、そこを見れば正確。この数え方はこれからも使って」）
//   申込のスプレッドシートの「希望する会場と日程」の日にち（例「三財地区館：9/8, 15, 29（火曜）」）ごとに人数を数え、
//   その日の濃い緑（colorId 10）の予定の題名の頭に「N人 」を付ける。同じ名前は1人。テスト送信（KOMINKAN_EXCLUDE）は数えない
//   新しい講座の申込フォームを作ったら、その回答のスプレッドシートを KOMINKAN_SHEETS に足す
// =====================================================================
var KOMINKAN_SHEETS = [
  { id: '1Cw6jQxMY_L2JDAfckDGeo3DTRfSY3K_ZMwyBW3s6DM0', label: 'かんたんスマホ教室 参加申込フォーム（回答）' },
  { id: '1GdVkZYh6o0Ra0tmD6UTNqjtzUKbPlnOxSqrACt_dnzU', label: 'おとなのAI講座 参加申込フォーム（回答）（12月 かんたんAI教室も）' }
];
var KOMINKAN_EXCLUDE = ['藤零秀一', '藤﨑秀一', '藤崎秀一'];
var KOMINKAN_COLOR = '10';
// 「三財地区館：9/8, 15, 29（火曜）」→ ['YYYY-09-08','YYYY-09-15','YYYY-09-29']（月が省かれた日は前の月を引き継ぐ）
function kominkanDates_(choice, baseDate) {
  var t = String(choice || '').replace(/（[^）]*）|\([^)]*\)/g, ' '), out = [], mon = 0;
  var by = baseDate ? baseDate.getFullYear() : new Date().getFullYear(), bm = baseDate ? baseDate.getMonth() + 1 : 0;
  (t.match(/\d{1,2}\/\d{1,2}|\d{1,2}(?=\s*[,、]|\s*$|\s)/g) || []).forEach(function(tok) {
    var d;
    if (tok.indexOf('/') >= 0) { var p = tok.split('/'); mon = Number(p[0]); d = Number(p[1]); }
    else { if (!mon) return; d = Number(tok); }
    if (!(mon >= 1 && mon <= 12 && d >= 1 && d <= 31)) return;
    var y = (bm && mon < bm - 3) ? by + 1 : by;   // 申込が10月で講座が1月なら翌年
    out.push(y + '-' + pad(mon) + '-' + pad(d));
  });
  return out;
}
function syncKominkanCounts_(passcode, dry) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var perDay = {}, notes = [], ex = {};
  KOMINKAN_EXCLUDE.forEach(function(n) { ex[normalize(n)] = true; });
  KOMINKAN_SHEETS.forEach(function(sh) {
    var vals;
    try { vals = SpreadsheetApp.openById(sh.id).getSheets()[0].getDataRange().getValues(); }
    catch (e) { notes.push(sh.label + ' を読めませんでした：' + e); return; }
    var head = vals[0].map(String), ci = { ts: 0, name: -1, choice: -1 };
    head.forEach(function(h, i) { if (/名前/.test(h) && ci.name < 0) ci.name = i; if (/日程|コース|会場/.test(h) && ci.choice < 0) ci.choice = i; });
    if (ci.name < 0 || ci.choice < 0) { notes.push(sh.label + '：名前か日程の列が見つかりません'); return; }
    var seen = {};
    for (var r = 1; r < vals.length; r++) {
      var name = normalize(vals[r][ci.name]), choice = String(vals[r][ci.choice] || '');
      if (!name || !choice || ex[name]) continue;
      var ts = vals[r][ci.ts] instanceof Date ? vals[r][ci.ts] : null;
      kominkanDates_(choice, ts).forEach(function(day) {
        var k = day + '|' + name; if (seen[k]) return; seen[k] = true;
        perDay[day] = (perDay[day] || 0) + 1;
      });
    }
  });
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID), fixed = [], kept = 0;
  Object.keys(perDay).sort().forEach(function(day) {
    var d0 = new Date(day + 'T00:00:00'), evs = cal.getEvents(d0, addDays(d0, 1)).filter(function(ev) {
      return !ev.isAllDayEvent() && ev.getColor() === KOMINKAN_COLOR;
    });
    if (!evs.length) { notes.push(day + '：申込 ' + perDay[day] + '人 に当たる濃い緑の予定がありません'); return; }
    if (evs.length > 1) { notes.push(day + '：濃い緑の予定が' + evs.length + '件あり、どれか決められません（' + evs.map(function(e) { return e.getTitle(); }).join('／') + '）'); return; }
    var ev = evs[0], before = ev.getTitle(), want = boxTitle_(baseTitle_(before), perDay[day]);
    if (before === want) { kept++; return; }
    if (!dry) ev.setTitle(want);
    fixed.push(day + '：' + before + ' → ' + want);
  });
  // これから先（半年分）の濃い緑の予定で、申込がまだ1件も無いものは「0人」
  var today = todayStart();
  cal.getEvents(today, addDays(today, 31 * BOX_MONTHS_AHEAD)).forEach(function(ev) {
    if (ev.isAllDayEvent() || ev.getColor() !== KOMINKAN_COLOR || perDay[formatDate(ev.getStartTime())]) return;
    var before = ev.getTitle(), want = boxTitle_(baseTitle_(before), 0);
    if (before === want) { kept++; return; }
    if (!dry) ev.setTitle(want);
    fixed.push(formatDate(ev.getStartTime()) + '：' + before + ' → ' + want + '（申込まだ）');
  });
  return { ok: true, dry: !!dry, fixed: fixed, kept: kept, notes: notes };
}


// =====================================================================
// v62 定期予約（2026-11-27 藤崎さん「一回、次回からもこれでやるっていうパターンを決めたら、毎月カレンダーが確定したら自動で予約が入るように」）
//   予約の確認画面で本人が「来月からも、この予定で予約を入れておく」にチェック → このシート「定期予約」に1人1行。
//   型：every＝毎週（月4回）／w13＝1回目と3回目／w24＝2回目と4回目。その曜日の5回目は入れない。
//   講座カレンダーの「〇月の日程を確定して公開する」を押したときに、その月の分を入れる（休みの日・もう入っている日はとばす。月の回数をこえない）。
// =====================================================================
var STANDING_WEEKS = { every: [1, 2, 3, 4], w13: [1, 3], w24: [2, 4] };
var STANDING_HEAD = ['名前(正規化)', '名前', '曜日', '時刻', '型', '講座', 'メール', '状態', '登録日時', '最後に入れた月', 'メモ'];
function standingSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(); if (!ss) throw new Error('スプレッドシートが見つかりません');
  var sh = ss.getSheetByName('定期予約'); if (!sh) { sh = ss.insertSheet('定期予約'); sh.appendRow(STANDING_HEAD); sh.setFrozenRows(1); }
  return sh;
}
function standingRows_() {
  var sh = standingSheet_(), vals = sh.getDataRange().getValues(), out = [];
  for (var i = 1; i < vals.length; i++) {
    var v = vals[i]; if (!v[0]) continue;
    var details = null; try { details = JSON.parse(String(v[5] || '')); } catch (e) {}
    out.push({ row: i + 1, key: String(v[0]), name: String(v[1]), dow: Number(v[2]), time: String(v[3]), pattern: String(v[4]), details: details,
               email: String(v[6] || ''), status: String(v[7] || ''), last: String(v[9] || '') });
  }
  return out;
}
function standingGet_(name) {
  var key = normalize(name || ''); if (!key) return null;
  try { var r = standingRows_().filter(function(x) { return x.key === key && x.status === '有効'; })[0];
    return r ? { dow: r.dow, time: r.time, pattern: r.pattern, course: r.details && r.details.course || '' } : null; } catch (e) { return null; }
}
function standingSet_(b) {
  var name = String(b.name || '').trim(), key = normalize(name);
  var dow = Number(b.dow), time = String(b.time || ''), pat = String(b.pattern || ''), d = b.class_details || null;
  if (!key) return { ok: false, message: 'お名前がありません' };
  if (!(dow >= 0 && dow <= 6) || !/^\d{2}:\d{2}$/.test(time) || !STANDING_WEEKS[pat] || !d || !d.category || !d.course) return { ok: false, message: '内容が正しくありません' };
  var lock = LockService.getScriptLock(); if (!lock.tryLock(15000)) return { ok: false, message: 'サーバーが混み合っています。' };
  try {
    var sh = standingSheet_(), rows = standingRows_(), hit = rows.filter(function(x) { return x.key === key; })[0];
    var line = [key, name, dow, time, pat, JSON.stringify({ category: String(d.category), course: String(d.course) }), String(b.email || ''), '有効', new Date(), hit ? hit.last : '', ''];
    if (hit) sh.getRange(hit.row, 1, 1, line.length).setValues([line]); else sh.appendRow(line);
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return { ok: true, standing: standingGet_(name) };
}
function standingStop_(name) {
  var key = normalize(name || ''); if (!key) return { ok: false, message: 'お名前がありません' };
  var lock = LockService.getScriptLock(); if (!lock.tryLock(15000)) return { ok: false, message: 'サーバーが混み合っています。' };
  try {
    var sh = standingSheet_(), hit = standingRows_().filter(function(x) { return x.key === key; })[0];
    if (hit) { sh.getRange(hit.row, 8, 1, 2).setValues([['やめた', new Date()]]); SpreadsheetApp.flush(); }
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function standingDates_(mk, dow, pattern) {   // その月の「n回目の〇曜日」の日付
  var y = Number(mk.slice(0, 4)), m = Number(mk.slice(5, 7)) - 1, weeks = STANDING_WEEKS[pattern] || [], out = [], n = 0;
  for (var d = new Date(y, m, 1); d.getMonth() === m; d = addDays(d, 1)) { if (d.getDay() !== dow) continue; n++; if (weeks.indexOf(n) >= 0) out.push(new Date(d.getTime())); }
  return out;
}
function standingRun_(passcode, month, dry) {
  if (passcode !== CONFIG.ADMIN_PASSCODE) return { ok: false, message: 'パスコードが正しくありません' };
  var mk = /^\d{4}-\d{2}$/.test(String(month)) ? String(month) : addMonthKey_(monthKey(todayStart()), 1);
  var off = {}; getSchedule_().off.forEach(function(x) { off[x] = true; });
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID), now = new Date();
  var y = Number(mk.slice(0, 4)), m = Number(mk.slice(5, 7)) - 1, ms = new Date(y, m, 1), me = new Date(y, m + 1, 1);
  var report = [];
  standingRows_().filter(function(r) { return r.status === '有効'; }).forEach(function(r) {
    var item = { name: r.name, added: [], skipped: [] };
    try {
      var plan = getPlan_(r.name) || {};
      if (/休会|退会/.test(String(plan.status || ''))) { item.skipped.push('お休み中（' + plan.status + '）'); report.push(item); return; }
      var limit = Number(plan.monthly) || 4;
      var title = makeTitle(r.details);
      var have = findUserEvents(cal, r.name, ms, me, r.email).filter(function(e) { var t = e.class_title || ''; return isLessonTitle_(t) && !/個人|【個|個別|マンツーマン|体験/.test(t); }).length;
      var ids = [];
      standingDates_(mk, r.dow, r.pattern).forEach(function(d) {
        var key = formatDate(d), st = atTime(d, r.time), lbl = formatSlot(st);
        if (off[key]) { item.skipped.push(lbl + ' 休み'); return; }
        if (st <= now) { item.skipped.push(lbl + ' 過ぎた日'); return; }
        var ev = findEventAt(cal, st, title);
        if (ev && hasName(ev.getDescription() || '', r.name)) { item.skipped.push(lbl + ' もう予約あり'); return; }
        if (have + ids.length >= limit) { item.skipped.push(lbl + ' 月の回数まで入っている'); return; }
        ids.push(String(st.getTime())); item.added.push(lbl);
      });
      if (ids.length && !dry) {
        LINE_CTX = { idToken: '', label: '', silent: true };   // LINE は送らない（@381 の通数を使わない）
        var res = reserve(r.name, ids, r.details, r.email, false, CONFIG.ADMIN_PASSCODE);
        if (!res || !res.ok) { item.error = (res && res.message) || '予約できませんでした'; item.added = []; }
        else standingSheet_().getRange(r.row, 10).setValue(mk);
      }
    } catch (e) { item.error = String(e); }
    report.push(item);
  });
  if (!dry) {
    try {
      var lines = report.map(function(x) { return x.name + '：' + (x.error ? 'エラー ' + x.error : (x.added.length ? x.added.join('、') : '入れた日なし')) + (x.skipped.length ? '（とばした日：' + x.skipped.join('、') + '）' : ''); });
      GmailApp.sendEmail(CONFIG.TEACHER_EMAIL, '【TERACO予約】' + monthLabel(mk) + 'の定期予約を入れました（' + report.length + '人）', (lines.join('\n') || '定期予約の方はいません。') + '\n\n一覧はスプレッドシートの「定期予約」シートにあります。');
    } catch (e) {}
  }
  return { ok: true, dry: !!dry, month: mk, people: report };
}

// =====================================================================
// v63 追加：体験会の申し込み（2026-12-30 藤崎さん「つないで」）
//   公式サイト https://teraco-labo.com/taiken.html のフォームから、体験会の予定の説明欄に名前を入れる。定員は CONFIG.CAPACITY（8人）。
//   受け付けるのは、講座カレンダーに登録した「体験会」で、あす以降の回だけ。返すのは人数だけで、ほかの方の名前は返さない。
//   電話番号などは予定に書かない（先生あてのメールで届く）。お知らせのメールもここからは送らない（サイト側が送る）
// =====================================================================
var TRIAL_BOX_FROM = '2027-01-01';
function isTrialTitle_(t) { return /^(スマホ|パソコン)/.test(t) && /体験会/.test(t); }
// 講座カレンダーの、あす以降の体験会（日付・時間の順）
function trialList_() {
  var sc = getSchedule_(), off = {}, today = formatDate(todayStart());
  sc.off.forEach(function(d) { off[d] = true; });
  return sc.events.filter(function(e) { return /体験会/.test(e.label || '') && e.day > today && !off[e.day]; }).map(function(e) {
    var min = Number(e.min) || 45, p = String(e.day).split('-'), pc = /パソコン|PC/.test(e.label);
    return { day: e.day, time: e.time, min: min, kind: pc ? 'パソコン' : 'スマホ', title: (pc ? 'パソコンAI' : 'スマホ') + ' 体験会(' + min + '分)',
             start: atTime(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])), e.time) };
  }).sort(function(a, b) { return a.start - b.start; });
}
function trialSlots_() {
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  return { ok: true, slots: trialList_().slice(0, 8).map(function(x) {
    var ev = findEventAt(cal, x.start, x.title);
    return { day: x.day, time: x.time, kind: x.kind, left: Math.max(0, CONFIG.CAPACITY - (ev ? boxCount_(ev) : 0)) };
  }) };
}
// 名前を、説明欄の「1行＝1人」の形にそろえる（記号・敬称・12文字を超える行はメモとみなされ、人数に入らないため）
function trialName_(raw) {
  var s = String(raw || '').replace(/[（(].*?[）)]/g, '').replace(/[\r\n\t　]+/g, ' ').replace(/[「」『』、。，．,.!！?？:：（）()→※#＃・\/<>&0-9０-９]/g, '').replace(/(さん|様)\s*$/, '').replace(/\s+/g, ' ').trim();
  if (s.length > 12) s = s.replace(/\s/g, '').slice(0, 12);
  return s && !isJunkLine(s) ? s : '';
}
function trialApply_(body) {
  var name = trialName_(body.name);
  if (!name) return { ok: false, message: 'お名前を確かめてください' };
  var x = trialList_().filter(function(t) { return t.day === body.day && t.time === body.time; })[0];
  if (!x) return { ok: false, message: 'この回は受け付けていません' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, message: 'サーバーが混み合っています' };
  try {
    var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID), ev = findEventAt(cal, x.start, x.title);
    var desc = ev ? (ev.getDescription() || '') : '', count = ev ? boxCount_(ev) : 0;
    var already = desc.split('\n').some(function(l) { return l.trim() && normalize(l) === normalize(name); });
    if (already) return { ok: true, already: true, count: count, left: Math.max(0, CONFIG.CAPACITY - count) };
    if (count >= CONFIG.CAPACITY) return { ok: false, full: true, message: 'この回は満席です' };
    if (ev) ev.setDescription(addName(desc, name, ''));
    else {
      ev = cal.createEvent(x.title, x.start, new Date(x.start.getTime() + x.min * 60000), { description: name, location: CONFIG.LOCATION });
      ev.setColor(CalendarApp.EventColor.PALE_GREEN);
    }
    syncBoxTitle_(ev);
    count++;
    return { ok: true, count: count, left: Math.max(0, CONFIG.CAPACITY - count) };
  } finally { lock.releaseLock(); }
}
