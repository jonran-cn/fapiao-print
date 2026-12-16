/* =====================================================
 * 报销单管理 v2（集成进发票酱 / TicketChan）
 * -----------------------------------------------------
 * 能力对齐「差旅发票管家」最新版报销模块：
 *  - 报销单管理：新建 / 编辑 / 状态（草稿/已提交/已报销）/ 删除
 *  - 从已识别发票勾选关联，跨单查重防重复报销，一键全选
 *  - 自动费用分类（火车票/机票/住宿/市内交通等 19 类）
 *  - 火车票/机票起讫地点、车次、乘车日期解析
 *  - 出差补贴按天自动计算（首尾均计）+ 按票重算起止日期
 *  - 纸质票据：选图 OCR 自动识别 / 手工添加
 *  - 分类汇总、明细排序
 *  - 导出 CSV（BOM + CRLF 分段台账）
 *  - 《旅差费报销单》应用内预览（返回修改 / 确认导出PDF），
 *    PDF 由内置引擎生成，不开新窗口、不影响主程序
 *  - localStorage 持久化（兼容旧版数据自动迁移）
 * ===================================================== */
(function () {
  'use strict';

  var LS_KEY = 'ticketchan_reimburse_v1';
  var STATUS = ['草稿', '已提交', '已报销'];

  var CAT_TRAIN = '火车票', CAT_FLIGHT = '机票', CAT_HOTEL = '住宿',
      CAT_CITY = '市内交通', CAT_OTHER = '其他';
  var CATS = [CAT_TRAIN, CAT_FLIGHT, CAT_HOTEL, CAT_CITY,
    '加油', '快递', '邮票', '餐饮', '通讯网络', '水电燃气',
    '办公用品', '数码设备', '咨询服务', '广告服务', '物业服务',
    '医疗健康', '教育培训', CAT_OTHER];

  // 旧类别名 → 统一名（与「差旅发票管家」CAT_ALIAS 一致）
  var CAT_ALIAS = {
    '交通出行': '市内交通', '住宿服务': '住宿', '住宿费': '住宿',
    '餐饮服务': '餐饮', '邮票邮政': '邮票'
  };
  function catFix(c) {
    var t = String(c || '');
    return CAT_ALIAS[t] || t || CAT_OTHER;
  }

  // 「其他」栏合并排序（与管家 OTH_ORDER 一致）
  var OTH_ORDER = ['市内交通', '快递', '加油', '餐饮', '住宿', '邮票',
    '通讯网络', '办公用品', '数码设备', '水电燃气', '咨询服务', '广告服务',
    '物业服务', '医疗健康', '教育培训', '其他'];
  function othRank(c) {
    var i = OTH_ORDER.indexOf(c);
    return i < 0 ? OTH_ORDER.indexOf('其他') : i;
  }

  var state = {
    orders: [],
    activeId: null,
    mounted: false,
    sort: { col: 'tripDate', dir: 1 }
  };

  // ---------------------------------------------------------------- 工具
  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function money(v, dflt) {
    if (v === null || v === undefined || v === '') return dflt === undefined ? null : dflt;
    if (typeof v === 'number') return Math.round(v * 100) / 100;
    var s = String(v).replace(/[￥¥,\s]/g, '');
    var n = parseFloat(s);
    return isFinite(n) ? Math.round(n * 100) / 100 : (dflt === undefined ? null : dflt);
  }

  function fmt(v) {
    if (v === null || v === undefined) return '';
    return Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function newId() {
    return 'rb_' + Date.now() + '_' + Math.random().toString(16).slice(2, 8);
  }

  function toast(msg, dur) {
    if (typeof window.toast === 'function') { window.toast(msg, dur); return; }
    var t = $('toast');
    if (t) { t.textContent = msg; t.classList.add('show'); setTimeout(function () { t.classList.remove('show'); }, 2400); }
  }

  function tauri() {
    return (typeof isTauri !== 'undefined' && isTauri && typeof invoke === 'function');
  }

  // 日期归一化 → YYYY-MM-DD
  function normDate(s) {
    var t = String(s || '');
    var m = t.match(/(20\d{2})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})/);
    if (!m) return '';
    return m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');
  }

  // ---------------------------------------------------------------- 分类与行程解析
  // 分类规则表：与「差旅发票管家」stats-module.js CAT_RULES 逐字一致（顺序即优先级）
  var CAT_RULES = [
    ['餐饮', /餐饮|餐费|饭店|酒楼|餐厅|美食|外卖|食品|饮料|茶|咖啡/],
    ['快递', /快递|寄递|包裹|速运|顺丰|韵达|德邦|圆通|申通|中通|物流|货运|邮政速递|EMS|收派服务/],
    ['邮票', /邮票|邮资|集邮|函件|明信片|邮政|EMS/],
    ['加油', /加油|石油|石化|汽油|柴油|油品|燃油/],
    ['住宿', /住宿|客房|房费|旅馆|宾馆|客栈|民宿|驿站/],
    ['市内交通', /滴滴|出租|网约|客运|打车|乘车|地铁|公交|出行|代驾|租车|交运|交通运输服务|停车|通行费|路桥|高速/],
    ['通讯网络', /电信|移动|联通|通信|网络|宽带/],
    ['水电燃气', /供电|电力|电网|水务|自来水|燃气|天然气|热力/],
    ['办公用品', /办公|文具|纸业|用品|耗材|打印|硒鼓|墨盒/],
    ['数码设备', /电脑|电子|科技|数码|设备|仪器|软件|信息/],
    ['咨询服务', /咨询|顾问|会计师|税务师|律师|法律|审计|评估/],
    ['广告服务', /广告|传媒|传播|文化传媒|会展|展览|装饰/],
    ['物业服务', /物业|保洁|清洁|租赁|房租/],
    ['医疗健康', /医院|药房|药业|医药|医疗|诊所|体检/],
    ['教育培训', /教育|培训|学校|书店|图书/]
  ];

  // 与管家 stCategorize(fields, text) 一致：票种优先 → 项目+销售方 → OCR 全文兜底
  function stCategorize(fields, text) {
    var f = fields || {};
    var t = String(f.invoice_type || '');
    if (/航空|行程单|机票/.test(t) || f.flight_no || f.ticket_no) return CAT_FLIGHT;
    if (/铁路|火车/.test(t) || f.train_no || f.e_ticket_no) return CAT_TRAIN;
    var s = String(f.items || '') + ' ' + String(f.seller_name || '');
    if (/铁路|12306|火车|高铁/.test(s)) return CAT_TRAIN;
    if (/航空|行程单|机票|航班/.test(s)) return CAT_FLIGHT;
    for (var i = 0; i < CAT_RULES.length; i++) {
      if (CAT_RULES[i][1].test(s)) return CAT_RULES[i][0];
    }
    if (text) {
      var full = String(text).slice(0, 900);
      if (/铁路|12306|火车|高铁|动车|乘车日期/.test(full)) return CAT_TRAIN;
      if (/航空|航班|行程单|机票/.test(full)) return CAT_FLIGHT;
      for (var j = 0; j < CAT_RULES.length; j++) {
        if (CAT_RULES[j][1].test(full)) return CAT_RULES[j][0];
      }
    }
    return CAT_OTHER;
  }

  // 兼容旧接口：仅凭文本分类
  function guessCat(text) { return stCategorize({}, text); }

  // 20 位纯数字号码且无销售方 → 铁路电子客票
  function isRailNo(no, seller) {
    return /^\d{20}$/.test(String(no || '').replace(/\s/g, '')) && !seller;
  }

  // 压缩坐标行：兼容原始 {words:[{text,x,y,w}]} 与已压缩 {s,x,y,w}（ocr.js rbCompactLines 同款）
  function rbLines(lines) {
    var out = [];
    if (!Array.isArray(lines)) return out;
    lines.forEach(function (ln) {
      if (!ln) return;
      if (ln.s != null) { out.push({ s: String(ln.s), x: ln.x || 0, y: ln.y || 0, w: ln.w || 0 }); return; }
      var ws = ln.words || [];
      if (!ws.length) return;
      var sorted = ws.slice().sort(function (a, b) { return (a.x || 0) - (b.x || 0); });
      var s = sorted.map(function (w) { return w.text || ''; }).join(' ').trim();
      if (!s) return;
      var minX = Infinity, minY = Infinity, maxX = 0;
      ws.forEach(function (w) {
        var x = w.x || 0, y = w.y || 0;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x + (w.w || 0) > maxX) maxX = x + (w.w || 0);
      });
      out.push({ s: s, x: minX, y: minY, w: maxX - minX });
    });
    return out;
  }

  function isoDate(y, m, d) {
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  // rb4：折叠汉字之间的空白（后端分词把「衡阳东」「站」拆开、full_text 词间插空格）
  function rbNorm(s) {
    s = String(s || '');
    var prev;
    do { prev = s; s = s.replace(/([\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])/g, '$1'); } while (s !== prev);
    return s;
  }
  // rb4：站名候选黑名单（避免把票价/席别/日期/拼音等词误当站名）
  function rbBadPlace(s) {
    return !s || s.length < 2 || /站$/.test(s) === false && /票价|席|座|开|车|号|日期|年|月|日|元|角|分|限|乘|售|检|票|铁|路|局|集团|公司|电子|客|姓名|身份|购买|统|信用|代码|祝|旅|途|愉|快|请|到|货|发|方|名称|价|计|合|税|额|信息|码/.test(s);
  }

  // 从 OCR 文本/坐标行解析行程：起讫站 / 车次 / 乘车日期
  // 与管家一致：坐标优先（火车=车次同行左右取站名；机票=航班行日期+自/至标签），文本兜底
  function parseTravel(text, cat, lines) {
    var t = String(text || '');
    var r = { from: '', to: '', travelDate: '', trainNo: '' };
    var L = rbLines(lines);
    var i, m;
    if (cat === CAT_TRAIN) {
      var tn = t.match(/\b([GDCKTZLY]\d{1,4})\b/);
      if (tn) r.trainNo = tn[1];
      // rb4：先做「车次行」行内解析——真实票站名+车次同基线合并为一行
      // （如「衡阳东站 G246 南昌西站」），或分词空格断裂（「衡阳东 站 G246 南昌西 站」）。
      var tl = null;
      for (i = 0; i < L.length; i++) {
        m = rbNorm(L[i].s).match(/\b([GDCKTZLY]\d{1,4})\b/);
        if (m) { tl = L[i]; if (!r.trainNo) r.trainNo = m[1]; break; }
      }
      if (tl) {
        var ts = rbNorm(tl.s);
        var im = ts.match(/([\u4e00-\u9fa5]{2,10}站?)\s*[GDCKTZLY]\d{1,4}\s*([\u4e00-\u9fa5]{2,10}站?)/);
        if (im && !rbBadPlace(im[1]) && !rbBadPlace(im[2])) {
          r.from = im[1]; r.to = im[2];
        }
      }
      // 坐标邻行：同基线(|Δy|<20)左右邻行取站名（「站」字优先，无站字时取纯中文块）
      if (tl && (!r.from || !r.to)) {
        var left = null, right = null;
        L.forEach(function (ln) {
          if (ln === tl || Math.abs(ln.y - tl.y) >= 20) return;
          var s2 = rbNorm(ln.s);
          var sm = s2.match(/([\u4e00-\u9fa5]{2,10}站)/);
          var cand = sm ? sm[1] : (/^[\u4e00-\u9fa5]{2,8}$/.test(s2) && !rbBadPlace(s2) ? s2 : null);
          if (!cand) return;
          if (ln.x < tl.x) { if (!left || ln.x > left.x) left = { x: ln.x, s: cand }; }
          else if (ln.x > tl.x) { if (!right || ln.x < right.x) right = { x: ln.x, s: cand }; }
        });
        if (!r.from && left) r.from = left.s;
        if (!r.to && right) r.to = right.s;
      }
      // 文本兜底（rbNorm 折叠分词空格后）：①带站箭头式 ②无站箭头式 ③「XX站? 车次 XX站?」同行式
      if (!r.from || !r.to) {
        var nt = rbNorm(t);
        var st = nt.match(/([\u4e00-\u9fa5]{2,10}站)\s*[-\u2014\u2013\u2192至]\s*([\u4e00-\u9fa5]{2,10}站)/)
              || nt.match(/([\u4e00-\u9fa5]{2,10})站?\s*[-\u2014\u2192]\s*([\u4e00-\u9fa5]{2,10})站?/);
        if (st && !rbBadPlace(st[1]) && !rbBadPlace(st[2])) { r.from = r.from || st[1]; r.to = r.to || st[2]; }
        if (!r.from || !r.to) {
          var st2 = nt.match(/([\u4e00-\u9fa5]{2,10}站?)\s*[GDCKTZLY]\d{1,4}\s*([\u4e00-\u9fa5]{2,10}站?)/);
          if (st2 && !rbBadPlace(st2[1]) && !rbBadPlace(st2[2])) { r.from = r.from || st2[1]; r.to = r.to || st2[2]; }
        }
      }
      var dm = t.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*\d{1,2}\s*[:：]\s*\d{2}\s*开/)
            || t.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      if (dm) r.travelDate = isoDate(dm[1], dm[2], dm[3]);
      else r.travelDate = normDate(t);
    } else if (cat === CAT_FLIGHT) {
      var fn = t.match(/\b([A-Z]{2}\d{3,4})\b/);
      if (fn) r.trainNo = fn[1];
      // 坐标：航班行（国航/航空/承运 + 航班号），同基线右侧按 x 拼接取日期
      var fl = null;
      for (i = 0; i < L.length; i++) {
        m = L[i].s.match(/\b([A-Z]{2}\d{3,4})\b/);
        if (m && (/国航|航空|承运/.test(L[i].s) || !fl)) {
          fl = L[i]; if (!r.trainNo) r.trainNo = m[1];
          if (/国航|航空|承运/.test(L[i].s)) break;
        }
      }
      if (fl) {
        var row = L.filter(function (ln) { return Math.abs(ln.y - fl.y) < 12 && ln.x >= fl.x; })
                   .sort(function (a, b) { return a.x - b.x; });
        var rowText = row.map(function (ln) { return ln.s; }).join(' ');
        var fd0 = rowText.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
        if (fd0) r.travelDate = isoDate(fd0[1], fd0[2], fd0[3]);
      }
      // 自/至 标签行（按 y 降序取第一个，与管家一致）；地点=标签后内容或同线最左块
      function pickLabel(re) {
        var best = null;
        L.forEach(function (ln) {
          if (re.test(ln.s.replace(/\s/g, '')) && (!best || ln.y > best.y)) best = ln;
        });
        return best;
      }
      function placeAfter(lb) {
        if (!lb) return '';
        var mm = lb.s.replace(/\s/g, '').match(/^[自至][:：](.+)$/);
        if (mm) return mm[1].split(/[自至][:：]/)[0];
        var best = null;
        L.forEach(function (ln) {
          if (ln === lb || Math.abs(ln.y - lb.y) >= 12 || ln.x <= lb.x) return;
          if (/[:：]$/.test(ln.s.trim())) return;
          if (!best || ln.x < best.x) best = ln;
        });
        return best ? best.s.replace(/\s/g, '') : '';
      }
      r.from = placeAfter(pickLabel(/^自[:：]/)) || r.from;
      r.to = placeAfter(pickLabel(/^至[:：]/)) || r.to;
      // 文本兜底
      if (!r.from) { var fm = t.match(/自[:：]\s*([\u4e00-\u9fa5A-Za-z]{2,12})/); if (fm) r.from = fm[1]; }
      if (!r.to) { var tm = t.match(/至[:：]\s*([\u4e00-\u9fa5A-Za-z]{2,12})/); if (tm) r.to = tm[1]; }
      if (!r.from || !r.to) {
        var ap = t.match(/([\u4e00-\u9fa5]{2,10})(?:机场|航站楼)?\s*[-\u2014\u2192]\s*([\u4e00-\u9fa5]{2,10})(?:机场|航站楼)/);
        if (ap) { r.from = r.from || ap[1]; r.to = r.to || ap[2]; }
      }
      if (!r.travelDate) {
        // 优先「日期+时间」的乘机日期；避开「填开日期」
        var fd = t.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?\s*\d{1,2}\s*[:：]\s*\d{2}/);
        if (!fd) {
          var re = /(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g, m2;
          while ((m2 = re.exec(t))) {
            var pre = t.slice(Math.max(0, m2.index - 8), m2.index);
            if (/填开|签发|出票/.test(pre)) continue;
            fd = m2; break;
          }
        }
        if (!fd) fd = t.match(/(20\d{2})\s*[-\/.]\s*(\d{1,2})\s*[-\/.]\s*(\d{1,2})/);
        if (fd) r.travelDate = isoDate(fd[1], fd[2], fd[3]);
      }
    }
    return r;
  }

  // ---------------------------------------------------------------- 存储（兼容旧版）
  function migrate(o) {
    if (!o || typeof o !== 'object') return null;
    o.items = Array.isArray(o.items) ? o.items : [];
    o.paper = Array.isArray(o.paper) ? o.paper : [];
    if (o.department != null && o.dept == null) { o.dept = o.department; delete o.department; }
    if (o.createdAt == null) o.createdAt = todayStr();
    if (STATUS.indexOf(o.status) < 0) o.status = '草稿';
    if (o.dailyAllowance == null) o.dailyAllowance = 100;
    o.items.forEach(function (it) {
      if (it.fileName == null && it.name != null) it.fileName = it.name;
      if (it.summary == null) it.summary = '';
      if (it.from == null) it.from = '';
      if (it.to == null) it.to = '';
      if (it.travelDate == null) it.travelDate = '';
      if (it.trainNo == null) it.trainNo = '';
      it.category = catFix(it.category);
      if (CATS.indexOf(it.category) < 0) it.category = CAT_OTHER;
    });
    o.paper.forEach(function (p) {
      if (p.summary == null) p.summary = p.desc || '';
      if (p.from == null) p.from = '';
      if (p.to == null) p.to = '';
      if (p.travelDate == null) p.travelDate = '';
      if (p.trainNo == null) p.trainNo = '';
      p.category = catFix(p.category);
      if (CATS.indexOf(p.category) < 0) p.category = CAT_OTHER;
    });
    return o;
  }

  function load() {
    try {
      var s = localStorage.getItem(LS_KEY);
      var a = s ? JSON.parse(s) : [];
      state.orders = (Array.isArray(a) ? a : []).map(migrate).filter(Boolean);
    } catch (e) { state.orders = []; }
  }

  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state.orders)); }
    catch (e) { toast('保存失败：存储空间不足'); }
  }

  function active() {
    for (var i = 0; i < state.orders.length; i++) {
      if (state.orders[i].id === state.activeId) return state.orders[i];
    }
    return null;
  }

  // ---------------------------------------------------------------- 计算
  function tripDays(o) {
    if (!o.startDate || !o.endDate) return null;
    var a = new Date(o.startDate + 'T00:00:00'), b = new Date(o.endDate + 'T00:00:00');
    if (isNaN(a) || isNaN(b) || b < a) return null;
    return Math.round((b - a) / 86400000) + 1;   // 首尾两天都算
  }

  function orderSum(o) {
    var invTotal = 0, noTax = 0, tax = 0, paperTotal = 0;
    var count = (o.items || []).length, paperCount = (o.paper || []).length;
    (o.items || []).forEach(function (it) {
      if (it.amountTax != null) invTotal += it.amountTax;
      if (it.amountNoTax != null) noTax += it.amountNoTax;
      if (it.tax != null) tax += it.tax;
    });
    (o.paper || []).forEach(function (p) {
      if (p.total != null) paperTotal += p.total;
    });
    var days = tripDays(o);
    var daily = Number(o.dailyAllowance);
    var allowance = (days != null && isFinite(daily) && daily > 0)
      ? Math.round(days * daily * 100) / 100 : 0;
    var r2 = function (v) { return Math.round(v * 100) / 100; };
    var total = r2(invTotal + paperTotal + allowance);
    var prepaid = r2(Number(o.prepaid) || 0);
    return {
      invTotal: r2(invTotal), noTax: r2(noTax), tax: r2(tax),
      paperTotal: r2(paperTotal), allowance: allowance, days: days,
      total: total, prepaid: prepaid, settle: r2(total - prepaid),
      count: count, paperCount: paperCount, nTotal: count + paperCount
    };
  }

  // 分类汇总：类别 → {count, amt}，金额降序（与管家 groupByCat 一致）
  function catSummary(o) {
    var m = {};
    function add(cat, amt) {
      var c = catFix(cat);
      if (!m[c]) m[c] = { count: 0, amt: 0 };
      m[c].count++;
      if (amt != null) m[c].amt += Number(amt) || 0;
    }
    (o.items || []).forEach(function (it) { add(it.category, it.amountTax); });
    (o.paper || []).forEach(function (p) { add(p.category, p.total); });
    return Object.keys(m).map(function (c) {
      return { cat: c, count: m[c].count, amt: Math.round(m[c].amt * 100) / 100 };
    }).sort(function (a, b) { return b.amt - a.amt; });
  }

  // 跨单查重键：优先发票号，其次指纹（号码+路径均空的无锚点票不占用）
  function recKey(f) {
    var no = String((f && (f.invoiceNo || f.number)) || '').replace(/\s+/g, '').toUpperCase();
    if (no) return 'no:' + no;
    if (f && f._filePath) return 'path:' + f._filePath;
    var fp = [(f && (f.invoiceDate || f.date)) || '', money(f && (f.amountTax)) || 0, (f && (f.sellerName || f.seller)) || ''].join('|');
    if (fp === '|0|') return '';
    return 'fp:' + fp.toUpperCase();
  }

  function usedKeys(excludeId) {
    var used = {};
    state.orders.forEach(function (o) {
      if (excludeId && o.id === excludeId) return;
      (o.items || []).forEach(function (it) { if (it.key) used[it.key] = o.title || o.id; });
    });
    return used;
  }

  // ---------------------------------------------------------------- 数据源
  function currentFiles() {
    var s = (typeof S !== 'undefined' && S) ? S : window.S;
    if (s && Array.isArray(s.files)) {
      return s.files.filter(function (f) {
        return f && !f._placeholder && !f._loading && !f._xmlInvoice;
      });
    }
    return [];
  }

  function fileToItem(f) {
    var amtTax = money(f.amountTax, null);
    var amtNo = money(f.amountNoTax, null);
    var tax = money(f.taxAmount, null);
    if (tax == null && amtTax != null && amtNo != null) tax = Math.round((amtTax - amtNo) * 100) / 100;
    var text = String(f._ocrText || '');
    var fields = {
      invoice_type: f.invoiceType || '',
      items: f.itemName || '',
      seller_name: f.sellerName || ''
    };
    var cat = stCategorize(fields, text);
    var no = String(f.invoiceNo || '').replace(/\s+/g, '');
    var seller = f.sellerName || '';
    if (isRailNo(no, seller)) cat = CAT_TRAIN;
    if (cat === CAT_TRAIN) seller = '中国铁路';
    var tv = parseTravel(f._ocrText || text, cat, f._ocrLines);
    return {
      key: recKey(f),
      fileId: f.id || '',
      fileName: f.name || '',
      invoiceNo: f.invoiceNo || '',
      date: normDate(f.invoiceDate) || f.invoiceDate || '',
      seller: seller,
      buyer: f.buyerName || '',
      amountTax: amtTax,
      amountNoTax: amtNo,
      tax: tax,
      category: cat,
      summary: f.itemName || '',
      from: tv.from, to: tv.to,
      travelDate: tv.travelDate, trainNo: tv.trainNo
    };
  }

  // ---------------------------------------------------------------- 渲染
  // 类别纠正（与管家一致）：①与最新识别结果同步 ②20位号码且无销售方→火车票 ③火车票销售方统一「中国铁路」
  function refreshCategories() {
    var files = currentFiles();
    if (!files.length) return;
    var byId = {}, byKey = {};
    files.forEach(function (f) {
      var it = fileToItem(f);
      if (f.id) byId[f.id] = it;
      if (it.key) byKey[it.key] = it;
    });
    var changed = false;
    state.orders.forEach(function (o) {
      var tripChanged = false;
      (o.items || []).forEach(function (it) {
        var fresh = (it.fileId && byId[it.fileId]) || (it.key && byKey[it.key]) || null;
        if (fresh && fresh.category && fresh.category !== it.category) {
          it.category = fresh.category;
          if (fresh.seller) it.seller = fresh.seller;
          changed = true;
        }
        if (it.category === CAT_OTHER && /^\d{20}$/.test(String(it.invoiceNo || '')) && !it.seller) {
          it.category = CAT_TRAIN; it.seller = '中国铁路'; changed = true;
        }
        if (it.category === CAT_TRAIN && it.seller !== '中国铁路') {
          it.seller = '中国铁路'; changed = true;
        }
        // rb3：行程字段空值回填（重识别后自动补起讫/车次/乘车日期，不覆盖手工值）
        if (fresh && (it.category === CAT_TRAIN || it.category === CAT_FLIGHT)) {
          // rb5：当前值=上次识别快照（未手改）且与新识别结果不同 → 跟随更新
          if (it._lastTrip) {
            ['from', 'to', 'travelDate', 'trainNo'].forEach(function (k) {
              if (fresh[k] && it[k] === it._lastTrip[k] && it[k] !== fresh[k]) {
                it[k] = fresh[k]; changed = tripChanged = true;
              }
            });
          }
          if (!it.from && fresh.from) { it.from = fresh.from; changed = tripChanged = true; }
          if (!it.to && fresh.to) { it.to = fresh.to; changed = tripChanged = true; }
          if (!it.travelDate && fresh.travelDate) { it.travelDate = fresh.travelDate; changed = tripChanged = true; }
          if (!it.trainNo && fresh.trainNo) { it.trainNo = fresh.trainNo; changed = tripChanged = true; }
          // rb4：持久化最近一次成功解析的行程快照（跨会话 fileId 失效时仍可回填）
          if (fresh.from || fresh.to || fresh.travelDate || fresh.trainNo) {
            var snap = { from: fresh.from || '', to: fresh.to || '', travelDate: fresh.travelDate || '', trainNo: fresh.trainNo || '' };
            if (JSON.stringify(it._lastTrip || null) !== JSON.stringify(snap)) { it._lastTrip = snap; changed = true; }
          }
        }
        // rb4：无当前会话识别结果时，用历史行程快照回填空值
        if (!fresh && it._lastTrip && (it.category === CAT_TRAIN || it.category === CAT_FLIGHT)) {
          var lt = it._lastTrip;
          if (!it.from && lt.from) { it.from = lt.from; changed = tripChanged = true; }
          if (!it.to && lt.to) { it.to = lt.to; changed = tripChanged = true; }
          if (!it.travelDate && lt.travelDate) { it.travelDate = lt.travelDate; changed = tripChanged = true; }
          if (!it.trainNo && lt.trainNo) { it.trainNo = lt.trainNo; changed = tripChanged = true; }
        }
        // rb4：文件名「XX到YY」兜底（火车票起讫仍空时；自动补「站」字与管家口径一致）
        if (it.category === CAT_TRAIN && (!it.from || !it.to)) {
          var fnm = String(it.fileName || '').match(/([\u4e00-\u9fa5]{2,8})到([\u4e00-\u9fa5]{2,8})/);
          if (fnm) {
            if (!it.from) { it.from = /站$/.test(fnm[1]) ? fnm[1] : fnm[1] + '站'; changed = tripChanged = true; }
            if (!it.to) { it.to = /站$/.test(fnm[2]) ? fnm[2] : fnm[2] + '站'; changed = tripChanged = true; }
          }
        }
      });
      // rb5：出差起止日期自动跟随火车票/机票乘车日期（min→max）；
      // 仅当用户手动改过起止日期（_datesManual）时不覆盖，「按票重算」可恢复自动
      if (!o._datesManual) {
        var ds = travelDates(o);
        if (ds.length) {
          if (o.startDate !== ds[0]) { o.startDate = ds[0]; changed = true; }
          if (o.endDate !== ds[ds.length - 1]) { o.endDate = ds[ds.length - 1]; changed = true; }
        }
      }
    });
    if (changed) save();
  }

  function mount() {
    if (!state.mounted) {
      state.mounted = true;
      load();
      if (!state.activeId && state.orders.length) state.activeId = state.orders[0].id;
    }
    refreshCategories();
    render();
  }

  function backToFiles() {
    var tab = document.querySelector('.sidebar-tab[onclick*="\'files\'"]');
    if (tab && typeof switchTab === 'function') switchTab('files', tab);
  }

  function render() {
    var host = $('reimburseWorkspace');
    if (!host) return;
    var o = active();
    host.innerHTML =
      '<div class="rb-topbar">' +
        '<button class="btn btn-sm" onclick="Rb.back()">← 返回发票页</button>' +
        '<span class="rb-topbar-title">🧾 报销单管理</span>' +
        '<span class="rb-h-btns">' +
          '<button class="btn btn-sm btn-primary" onclick="Rb.newOrder()">＋ 新建报销单</button>' +
          (o ? '<button class="btn btn-sm" onclick="Rb.openPick()">关联发票</button>' : '') +
        '</span>' +
      '</div>' +
      '<div class="rb-wrap">' +
        '<div class="rb-left">' +
          '<div class="rb-left-head"><span>报销单</span><span class="rb-note">' + state.orders.length + ' 张</span></div>' +
          '<div class="rb-list">' + renderList() + '</div>' +
        '</div>' +
        '<div class="rb-right">' + (o ? renderDetail(o) : renderEmpty()) + '</div>' +
      '</div>';
  }

  function renderList() {
    if (!state.orders.length) {
      return '<div class="rb-empty-small">还没有报销单<br><span>点「＋ 新建报销单」开始</span></div>';
    }
    return state.orders.map(function (o) {
      var s = orderSum(o);
      var on = o.id === state.activeId ? ' on' : '';
      return '<div class="rb-item' + on + '" onclick="Rb.select(\'' + o.id + '\')">' +
        '<div class="rb-item-t"><span>' + esc(o.title || '未命名报销单') + '</span>' +
        '<span class="rb-badge rb-st-' + STATUS.indexOf(o.status) + '">' + esc(o.status) + '</span></div>' +
        '<div class="rb-item-m"><span>' + esc(o.createdAt || '') + '</span><span>' + s.nTotal + ' 张</span><span>￥' + fmt(s.total) + '</span></div>' +
        '</div>';
    }).join('');
  }

  function renderEmpty() {
    return '<div class="rb-empty">' +
      '<div class="rb-empty-ico">🧾</div>' +
      '<div>还没有报销单</div>' +
      '<div class="rb-empty-tip">新建后从「发票」页已识别的发票中勾选关联，自动汇总金额并可导出 CSV / PDF。报销单会保存在本机，重启程序不丢失。</div>' +
      '<button class="btn btn-primary" onclick="Rb.newOrder()">＋ 新建报销单</button>' +
      '</div>';
  }

  function renderDetail(o) {
    var s = orderSum(o);
    var days = s.days;
    var daily = Number(o.dailyAllowance) || 0;
    return '' +
      '<div class="rb-card">' +
        '<div class="rb-card-h">① 报销单信息</div>' +
        '<div class="rb-grid">' +
          field('标题', 'title', o.title, 'text', 220) +
          field('申请人', 'applicant', o.applicant, 'text', 110) +
          field('部门', 'dept', o.dept, 'text', 130) +
          '<label class="rb-f"><span>状态</span>' +
            '<select onchange="Rb.patch(\'status\',this.value,true)">' +
              STATUS.map(function (x) {
                return '<option' + (x === o.status ? ' selected' : '') + '>' + x + '</option>';
              }).join('') +
            '</select></label>' +
        '</div>' +
        '<div class="rb-grid" style="margin-top:8px">' +
          field('出差事由', 'reason', o.reason, 'text', 320) +
        '</div>' +
        '<div class="rb-grid" style="margin-top:8px">' +
          field('起始日期', 'startDate', o.startDate, 'date', 140) +
          field('结束日期', 'endDate', o.endDate, 'date', 140) +
          field('每日补贴', 'dailyAllowance', o.dailyAllowance, 'number', 90) +
          '<button class="btn btn-sm" onclick="Rb.recalcDates(true)" title="起止日期默认自动跟随火车票/机票乘车日期；手动修改后不再自动覆盖，点此恢复自动跟随并重算">按票重算</button>' +
          '<span class="rb-note">' + (days != null ? '共 ' + days + ' 天 · 补贴 ￥' + fmt(s.allowance) : '填写起止日期后自动计算补贴（首尾两天均计）') + '</span>' +
        '</div>' +
        '<div class="rb-grid" style="margin-top:8px">' +
          field('预支金额', 'prepaid', o.prepaid, 'number', 90) +
          field('主管', 'supervisor', o.supervisor, 'text', 100) +
          field('审核', 'auditor', o.auditor, 'text', 100) +
          field('填报人', 'filer', o.filer, 'text', 100) +
        '</div>' +
      '</div>' +

      '<div class="rb-card">' +
        '<div class="rb-card-h">② 金额汇总</div>' +
        '<div class="rb-cards">' +
          card('电子发票', '￥' + fmt(s.invTotal)) +
          card('纸质票据', '￥' + fmt(s.paperTotal)) +
          card('出差补贴', '￥' + fmt(s.allowance) + (days ? ' <em>' + days + '天</em>' : '')) +
          card('税额合计', '￥' + fmt(s.tax)) +
          card('报销总额', '￥' + fmt(s.total), 'accent') +
          card('应补/应退', s.prepaid ? (s.settle >= 0 ? '补 ￥' + fmt(s.settle) : '退 ￥' + fmt(-s.settle)) : '—') +
        '</div>' +
        renderChips(o) +
      '</div>' +

      '<div class="rb-card">' +
        '<div class="rb-card-h">' +
          '<span>③ 发票明细（' + (o.items || []).length + ' 张）</span>' +
          '<span class="rb-h-btns">' +
            '<button class="btn btn-sm" onclick="Rb.openPick()">关联发票</button>' +
            '<button class="btn btn-sm" onclick="Rb.clearAll()">清空</button>' +
          '</span>' +
        '</div>' +
        renderItems(o) +
      '</div>' +

      '<div class="rb-card">' +
        '<div class="rb-card-h">' +
          '<span>④ 纸质票据（' + (o.paper || []).length + ' 张）</span>' +
          '<span class="rb-h-btns">' +
            '<button class="btn btn-sm" onclick="Rb.addPaperOcr()">选图识别添加</button>' +
            '<button class="btn btn-sm" onclick="Rb.addPaper()">手工添加</button>' +
          '</span>' +
        '</div>' +
        renderPaper(o) +
      '</div>' +

      '<div class="rb-card">' +
        '<div class="rb-card-h"><span>⑤ 导出</span>' +
          '<span class="rb-h-btns">' +
            '<button class="btn btn-sm" onclick="Rb.exportCsv()">导出 CSV</button>' +
            '<button class="btn btn-sm btn-primary" onclick="Rb.preview()">预览 / 导出 PDF</button>' +
            '<button class="btn btn-sm danger" onclick="Rb.delOrder()">删除报销单</button>' +
          '</span>' +
        '</div>' +
        '<div class="rb-note">数据自动保存在本机，重启不丢失；同一张发票不能重复计入多张报销单。</div>' +
      '</div>';
  }

  function renderChips(o) {
    var cs = catSummary(o);
    if (!cs.length) return '';
    return '<div class="rb-chips">' + cs.map(function (c) {
      return '<span class="rb-chip">' + esc(c.cat) + ' <em>' + c.count + '张</em> ￥' + fmt(c.amt) + '</span>';
    }).join('') + '</div>';
  }

  // rb3：生成行程内联输入的 onchange 属性
  function rbOn(fn, i, key) {
    return ' onchange="Rb.' + fn + '(' + i + ',\'' + key + '\',this.value)"';
  }

  function field(label, key, val, type, w) {
    return '<label class="rb-f"><span>' + label + '</span>' +
      '<input type="' + type + '" value="' + esc(val == null ? '' : val) + '" style="width:' + w + 'px"' +
      (type === 'number' ? ' step="0.01" min="0"' : '') +
      ' onchange="Rb.patch(\'' + key + '\',this.value,true)">' +
      '</label>';
  }

  function card(label, val, cls) {
    return '<div class="rb-card-mini' + (cls ? ' ' + cls : '') + '">' +
      '<div class="k">' + label + '</div><div class="v">' + val + '</div></div>';
  }

  function catSelect(idx, cur, fn) {
    return '<select onchange="Rb.' + fn + '(' + idx + ',\'category\',this.value)">' +
      CATS.map(function (c) { return '<option' + (c === cur ? ' selected' : '') + '>' + c + '</option>'; }).join('') +
      '</select>';
  }

  // 排序辅助：空值垫底、字符串按中文比较
  function sortItems(arr) {
    var col = state.sort.col, dir = state.sort.dir;
    if (!col) return arr;
    return arr.slice().sort(function (a, b) {
      var x = col === 'tripDate' ? (a.item.travelDate || a.item.date || '') : a.item[col];
      var y = col === 'tripDate' ? (b.item.travelDate || b.item.date || '') : b.item[col];
      var xe = (x == null || x === ''), ye = (y == null || y === '');
      if (xe && ye) return a.idx - b.idx;
      if (xe) return 1;
      if (ye) return -1;
      var r;
      if (typeof x === 'number' && typeof y === 'number') r = x - y;
      else r = String(x).localeCompare(String(y), 'zh-CN');
      return r * dir || (a.idx - b.idx);
    });
  }

  function th(col, label, cls) {
    var arrow = state.sort.col === col ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : '';
    return '<th class="rb-sortable' + (cls ? ' ' + cls : '') + '" onclick="Rb.sortBy(\'' + col + '\')">' + label + arrow + '</th>';
  }

  function renderItems(o) {
    var items = (o.items || []).map(function (it, i) { return { item: it, idx: i }; });
    items = sortItems(items);
    if (!items.length) {
      return '<div class="rb-empty-small">尚未关联发票<br><span>点右上「关联发票」从已识别的发票中勾选</span></div>';
    }
    var rows = items.map(function (w) {
      var it = w.item, i = w.idx;
      var isTf = it.category === CAT_TRAIN || it.category === CAT_FLIGHT;
      var tripCell = isTf
        ? '<div class="rb-trip">' +
            '<input type="date" title="乘车日期" value="' + esc(it.travelDate || '') + '"' + rbOn('patchItem', i, 'travelDate') + '>' +
            '<input placeholder="出发站" title="出发地" style="width:74px" value="' + esc(it.from || '') + '"' + rbOn('patchItem', i, 'from') + '>' +
            '<span class="rb-arrow">→</span>' +
            '<input placeholder="到达站" title="到达地" style="width:74px" value="' + esc(it.to || '') + '"' + rbOn('patchItem', i, 'to') + '>' +
            '<input placeholder="车次" title="车次/航班号" style="width:62px" value="' + esc(it.trainNo || '') + '"' + rbOn('patchItem', i, 'trainNo') + '>' +
          '</div>'
        : '';
      return '<tr>' +
        '<td>' + (i + 1) + '</td>' +
        '<td>' + esc(it.date || '') + '</td>' +
        '<td class="rb-mono">' + esc(it.invoiceNo || '') + '</td>' +
        '<td>' + esc(it.seller || '') + tripCell + '</td>' +
        '<td>' + catSelect(i, it.category, 'patchItem') + '</td>' +
        '<td class="rb-r">' + fmt(it.amountNoTax) + '</td>' +
        '<td class="rb-r">' + fmt(it.tax) + '</td>' +
        '<td class="rb-r">' + fmt(it.amountTax) + '</td>' +
        '<td class="rb-c"><button class="rb-x" onclick="Rb.removeItem(' + i + ')" title="移除">✕</button></td>' +
        '</tr>';
    }).join('');
    return '<div class="rb-table-wrap"><table class="rb-table">' +
      '<thead><tr><th>#</th>' + th('date', '开票日期') + th('invoiceNo', '发票号码') +
      th('tripDate', '销售方 / 行程（火车票·机票可改）') + th('category', '费用类别') +
      th('amountNoTax', '金额(不含税)', 'rb-r') + th('tax', '税额', 'rb-r') + th('amountTax', '价税合计', 'rb-r') +
      '<th></th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  function renderPaper(o) {
    var arr = o.paper || [];
    if (!arr.length) {
      return '<div class="rb-empty-small">暂无纸质票据<br><span>「选图识别添加」拍照/扫描自动识别金额，或「手工添加」直接填写</span></div>';
    }
    var rows = arr.map(function (p, i) {
      var isTf = p.category === CAT_TRAIN || p.category === CAT_FLIGHT;
      var tripCell = isTf
        ? '<div class="rb-trip">' +
            '<input type="date" title="乘车日期" value="' + esc(p.travelDate || '') + '"' + rbOn('patchPaper', i, 'travelDate') + '>' +
            '<input placeholder="出发站" title="出发地" style="width:70px" value="' + esc(p.from || '') + '"' + rbOn('patchPaper', i, 'from') + '>' +
            '<span class="rb-arrow">→</span>' +
            '<input placeholder="到达站" title="到达地" style="width:70px" value="' + esc(p.to || '') + '"' + rbOn('patchPaper', i, 'to') + '>' +
            '<input placeholder="车次" title="车次/航班号" style="width:58px" value="' + esc(p.trainNo || '') + '"' + rbOn('patchPaper', i, 'trainNo') + '>' +
          '</div>'
        : '<span class="rb-note">—</span>';
      return '<tr class="rb-paper">' +
        '<td>' + (i + 1) + '</td>' +
        '<td><input type="date" value="' + esc(p.date || '') + '" onchange="Rb.patchPaper(' + i + ',\'date\',this.value)"></td>' +
        '<td><input placeholder="摘要/商家" style="width:150px" value="' + esc(p.summary || '') + '" onchange="Rb.patchPaper(' + i + ',\'summary\',this.value)"></td>' +
        '<td>' + catSelect(i, p.category, 'patchPaper') + '</td>' +
        '<td>' + tripCell + '</td>' +
        '<td class="rb-r"><input type="number" step="0.01" min="0" style="width:88px;text-align:right" value="' + esc(p.total == null ? '' : p.total) + '" onchange="Rb.patchPaper(' + i + ',\'total\',this.value)"></td>' +
        '<td class="rb-note">' + esc(p.file || '手工录入') + '</td>' +
        '<td class="rb-c"><button class="rb-x" onclick="Rb.removePaper(' + i + ')" title="移除">✕</button></td>' +
        '</tr>';
    }).join('');
    return '<div class="rb-table-wrap"><table class="rb-table">' +
      '<thead><tr><th>#</th><th>日期</th><th>摘要</th><th>费用类别</th><th>行程（火车票·机票）</th>' +
      '<th class="rb-r">金额</th><th>来源</th><th></th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  // ---------------------------------------------------------------- 操作
  function newOrder() {
    var o = migrate({
      id: newId(), title: '报销单 ' + todayStr(),
      applicant: '', dept: '', reason: '',
      status: '草稿', createdAt: todayStr(),
      startDate: '', endDate: '', dailyAllowance: 100, prepaid: 0,
      supervisor: '', auditor: '', filer: '',
      items: [], paper: []
    });
    state.orders.unshift(o);
    state.activeId = o.id;
    state.sort = { col: 'tripDate', dir: 1 };
    save(); render();
    toast('已创建报销单，请勾选要关联的发票');
    openPick();
  }

  function select(id) {
    state.activeId = id;
    state.sort = { col: 'tripDate', dir: 1 };
    render();
  }

  function patch(key, val, rerender) {
    var o = active(); if (!o) return;
    if (key === 'dailyAllowance' || key === 'prepaid') o[key] = money(val, 0) || 0;
    else o[key] = val;
    // rb5：手动改起止日期后不再自动覆盖；「按票重算」可恢复自动跟随
    if (key === 'startDate' || key === 'endDate') o._datesManual = true;
    save();
    if (rerender) render();
  }

  function patchItem(i, key, val) {
    var o = active(); if (!o || !o.items[i]) return;
    o.items[i][key] = val;
    if (key === 'category') {
      var it = o.items[i];
      var f = null;
      currentFiles().forEach(function (x) { if (!f && ((it.fileId && x.id === it.fileId) || (it.key && recKey(x) === it.key))) f = x; });
      var tv = parseTravel((f && f._ocrText) || (it.summary + ' ' + it.seller), val, f && f._ocrLines);
      if (!it.from && tv.from) it.from = tv.from;
      if (!it.to && tv.to) it.to = tv.to;
      if (!it.travelDate && tv.travelDate) it.travelDate = tv.travelDate;
      if (!it.trainNo && tv.trainNo) it.trainNo = tv.trainNo;
    }
    save();
    if (key === 'travelDate' || key === 'category') recalcDates('auto');
    render();
  }

  function patchPaper(i, key, val) {
    var o = active(); if (!o || !o.paper[i]) return;
    o.paper[i][key] = key === 'total' ? money(val, null) : val;
    save();
    if (key === 'travelDate' || key === 'date' || key === 'category') recalcDates('auto');
    render();
  }

  function removeItem(i) {
    var o = active(); if (!o) return;
    o.items.splice(i, 1); recalcDates('auto'); save(); render(); toast('已移除 1 张');
  }

  function removePaper(i) {
    var o = active(); if (!o) return;
    o.paper.splice(i, 1); recalcDates('auto'); save(); render(); toast('已移除 1 张');
  }

  function clearAll() {
    var o = active(); if (!o) return;
    if (!confirm('清空这张报销单里关联的全部电子发票？')) return;
    o.items = []; save(); render(); toast('已清空关联发票');
  }

  function delOrder() {
    var o = active(); if (!o) return;
    if (!confirm('删除报销单「' + (o.title || '未命名') + '」？此操作不可恢复。')) return;
    state.orders = state.orders.filter(function (x) { return x.id !== o.id; });
    state.activeId = state.orders.length ? state.orders[0].id : null;
    save(); render(); toast('报销单已删除');
  }

  function sortBy(col) {
    if (state.sort.col === col) state.sort.dir = -state.sort.dir;
    else state.sort = { col: col, dir: 1 };
    render();
  }

  // ---------- 按票重算起止日期 ----------
  function travelDates(o) {
    var ds = [];
    (o.items || []).forEach(function (it) {
      if (it.category === CAT_TRAIN || it.category === CAT_FLIGHT) {
        var d = it.travelDate || it.date;
        if (d && /^20\d{2}-\d{2}-\d{2}$/.test(d)) ds.push(d);
      }
    });
    (o.paper || []).forEach(function (p) {
      if (p.category === CAT_TRAIN || p.category === CAT_FLIGHT) {
        var d = p.travelDate || p.date;
        if (d && /^20\d{2}-\d{2}-\d{2}$/.test(d)) ds.push(d);
      }
    });
    ds.sort();
    return ds;
  }

  // rb5：force=true 强制覆盖并恢复自动跟随；'auto' 自动跟随（手改过的单不覆盖）；false 仅填空值（兼容旧调用）
  function recalcDates(force) {
    var o = active(); if (!o) return;
    if (force === 'auto' && o._datesManual) return false;
    var ds = travelDates(o);
    if (!ds.length) {
      if (force === true) toast('没有可解析乘车日期的火车票/机票');
      return false;
    }
    var changed = false;
    if (force === true) {
      o._datesManual = false;
      if (o.startDate !== ds[0]) { o.startDate = ds[0]; changed = true; }
      if (o.endDate !== ds[ds.length - 1]) { o.endDate = ds[ds.length - 1]; changed = true; }
    } else if (force === 'auto') {
      if (o.startDate !== ds[0]) { o.startDate = ds[0]; changed = true; }
      if (o.endDate !== ds[ds.length - 1]) { o.endDate = ds[ds.length - 1]; changed = true; }
    } else {
      if (!o.startDate) { o.startDate = ds[0]; changed = true; }
      if (!o.endDate) { o.endDate = ds[ds.length - 1]; changed = true; }
    }
    if (changed) {
      save(); render();
      if (force === true) toast('已按火车票/机票乘车日期重算起止日期，并将自动跟随票面日期');
    } else if (force === true) {
      toast('已按火车票/机票乘车日期重算起止日期，并将自动跟随票面日期');
    }
    return changed;
  }

  // ---------- 关联发票弹层 ----------
  function openPick() {
    var o = active(); if (!o) return;
    var files = currentFiles();
    if (!files.length) { alert('「发票」页还没有已识别的票据。请先在发票页导入并识别发票，或用纸质票据「手工添加」。'); return; }

    var used = usedKeys(o.id);
    var picked = {};
    (o.items || []).forEach(function (it) { if (it.key) picked[it.key] = true; });

    var rows = files.map(function (f, i) {
      var it = fileToItem(f);
      var busy = it.key ? used[it.key] : '';
      var checked = picked[it.key] ? ' checked' : '';
      var dis = busy ? ' disabled' : '';
      var label = it.invoiceNo || it.fileName || ('第 ' + (i + 1) + ' 张');
      return '<label class="rb-pick' + (busy ? ' rb-pick-off' : '') + '">' +
        '<input type="checkbox" data-i="' + i + '"' + checked + dis + '>' +
        '<span class="nm">' + esc(label) + '</span>' +
        '<span class="cat">' + esc(it.category) + '</span>' +
        '<span class="amt">' + (it.amountTax != null ? '￥' + fmt(it.amountTax) : '无金额') + '</span>' +
        (busy ? '<span class="rb-used">已用于「' + esc(busy) + '」</span>' : '') +
        '</label>';
    }).join('');

    closePick();
    var mask = document.createElement('div');
    mask.className = 'rb-mask';
    mask.id = 'rbPickMask';
    mask.innerHTML =
      '<div class="rb-modal">' +
        '<div class="rb-modal-h"><span>选择要关联的发票</span>' +
          '<button class="rb-x" onclick="Rb.closePick()">✕</button></div>' +
        '<div class="rb-modal-tools">' +
          '<button class="btn btn-sm" onclick="Rb.pickAll(true)">一键全选</button>' +
          '<button class="btn btn-sm" onclick="Rb.pickAll(false)">清空选择</button>' +
          '<span class="rb-note" id="rbPickInfo"></span>' +
        '</div>' +
        '<div class="rb-modal-body" id="rbPickList">' + rows + '</div>' +
        '<div class="rb-modal-f">' +
          '<button class="btn" onclick="Rb.closePick()">取消</button>' +
          '<button class="btn btn-primary" onclick="Rb.applyPick()">确定关联</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
    updatePickInfo();
    mask.querySelectorAll('input[type=checkbox]').forEach(function (cb) {
      cb.addEventListener('change', updatePickInfo);
    });
  }

  function updatePickInfo() {
    var list = $('rbPickList'); if (!list) return;
    var boxes = list.querySelectorAll('input[type=checkbox]:not(:disabled)');
    var on = 0;
    boxes.forEach(function (b) { if (b.checked) on++; });
    var info = $('rbPickInfo');
    if (info) info.textContent = '已选 ' + on + ' / 可用 ' + boxes.length + ' 张（被其他报销单占用的已置灰）';
  }

  function pickAll(on) {
    var list = $('rbPickList'); if (!list) return;
    var n = 0;
    list.querySelectorAll('input[type=checkbox]:not(:disabled)').forEach(function (b) { b.checked = !!on; if (on) n++; });
    updatePickInfo();
    if (on) toast('已全选 ' + n + ' 张可用发票');
  }

  function closePick() {
    var m = $('rbPickMask'); if (m) m.remove();
  }

  function applyPick() {
    var o = active(); if (!o) return;
    var list = $('rbPickList'); if (!list) return;
    var files = currentFiles();
    var used = usedKeys(o.id);
    var keep = {}, skipped = 0;

    list.querySelectorAll('input[type=checkbox]').forEach(function (cb) {
      var f = files[Number(cb.dataset.i)];
      if (!f) return;
      var it = fileToItem(f);
      if (it.key && used[it.key]) { if (cb.checked) skipped++; return; }   // 被别的单占用
      if (cb.checked) {
        // 保留已手工改过的类别与行程编辑
        var old = null;
        (o.items || []).forEach(function (x) { if (x.key && x.key === it.key) old = x; });
        if (old) {
          it.category = old.category;
          if (old.from) it.from = old.from;
          if (old.to) it.to = old.to;
          if (old.travelDate) it.travelDate = old.travelDate;
          if (old.trainNo) it.trainNo = old.trainNo;
        }
        keep[it.key || ('idx:' + cb.dataset.i)] = it;
      }
    });

    // 保留未出现在当前文件列表里的既有项（发票页可能已清空/删除文件）
    var visible = {};
    files.forEach(function (f) { var k = recKey(f); if (k) visible[k] = true; });
    (o.items || []).forEach(function (it) {
      if (it.key && !visible[it.key]) keep[it.key] = it;
    });

    o.items = Object.keys(keep).map(function (k) { return keep[k]; });
    save(); closePick();
    recalcDates('auto');   // rb5：自动跟随票面日期（手改过的单不覆盖）
    render();
    toast('已关联 ' + o.items.length + ' 张发票' + (skipped ? '，' + skipped + ' 张被其他报销单占用已跳过' : ''));
  }

  // ---------- 纸质票据 ----------
  function addPaper() {
    var o = active(); if (!o) return;
    o.paper.push({
      id: newId(), category: CAT_OTHER, date: todayStr(),
      summary: '', total: null, file: '', from: '', to: '', travelDate: '', trainNo: ''
    });
    save(); render();
  }

  async function addPaperOcr() {
    var o = active(); if (!o) return;
    if (!tauri()) { toast('识别添加需要在程序内使用'); return; }
    var paths;
    try {
      var result = await invoke('plugin:dialog|open', {
        options: {
          multiple: true,
          title: '选择纸质票据照片/扫描图',
          filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'bmp'] }]
        }
      });
      if (!result) return;
      paths = typeof result === 'string' ? [result] : result;
    } catch (e) { toast('打开文件对话框失败'); return; }
    if (!paths.length) return;

    var added = 0, failed = 0;
    for (var pi = 0; pi < paths.length; pi++) {
      var path = paths[pi];
      var name = String(path).split(/[\\\/]/).pop();
      try {
        if (typeof showLoading === 'function') showLoading('识别纸质票据 ' + (pi + 1) + '/' + paths.length + ' ...');
        var res = await invoke('ocr_image', {
          dataUrl: '',
          filePath: path,
          ocrPrecision: (typeof S !== 'undefined' && S && S.ocrPrecision) || 'standard'
        });
        var text = (res && res.text) || '';
        var amt = { amountTax: 0, taxAmount: 0 };
        if (typeof window._extractAmountsByText === 'function') {
          amt = window._extractAmountsByText(text) || amt;
        }
        var total = amt.amountTax || 0;
        if (!total) {
          var m = text.match(/(?:¥|￥)\s*(\d[\d,]*\.\d{2})/);
          if (m) total = money(m[1], 0) || 0;
        }
        // 与管家 loadPaperFiles 一致：出租车票直接归市内交通
        var isTaxi = /出租车|出租汽车|机打发票/.test(text);
        var cat = isTaxi ? CAT_CITY : stCategorize({}, text);
        var tv = parseTravel(text, cat, rbLines(res && res.lines));
        var sm = text.match(/(?:销售方|收款单位|名称)\s*[:：]?\s*([\u4e00-\u9fa5A-Za-z0-9（）()]{4,30})/);
        var desc = isTaxi ? '市内交通' : (sm ? sm[1] : name);
        o.paper.push({
          id: newId(), category: cat,
          date: tv.travelDate || normDate(text) || todayStr(),
          summary: String(desc).slice(0, 60), total: total || null, file: name,
          from: tv.from, to: tv.to, travelDate: tv.travelDate, trainNo: tv.trainNo
        });
        added++;
      } catch (e) {
        failed++;
        // OCR 不可用（无模型/无 OCR 版）→ 落一条手工待填行
        o.paper.push({
          id: newId(), category: CAT_OTHER, date: todayStr(),
          summary: '', total: null, file: name, from: '', to: '', travelDate: '', trainNo: ''
        });
      }
    }
    if (typeof hideLoading === 'function') hideLoading();
    save();
    recalcDates('auto');   // rb5：自动跟随票面日期（手改过的单不覆盖）
    render();
    toast('已添加 ' + added + ' 张纸质票据' + (failed ? '（' + failed + ' 张识别失败，已转为手工待填行，请核对金额）' : '，请核对金额与类别'));
  }

  // ---------------------------------------------------------------- CSV 导出
  function csvCell(v) {
    var t = String(v == null ? '' : v);
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  function csvLine(arr) { return arr.map(csvCell).join(','); }

  function buildCsv(o) {
    var s = orderSum(o);
    var lines = [];
    lines.push(csvLine(['报销单', o.title || '', '申请人', o.applicant || '', '部门', o.dept || '']));
    lines.push(csvLine(['事由', o.reason || '', '状态', o.status || '', '创建日期', o.createdAt || '']));
    lines.push('');
    lines.push(csvLine(['电子发票明细']));
    lines.push(csvLine(['开票日期', '发票号码', '销售方', '费用类别', '金额(不含税)', '税额', '价税合计', '起讫', '车次/航班', '文件名']));
    (o.items || []).forEach(function (it) {
      lines.push(csvLine([it.date, it.invoiceNo, it.seller, it.category,
        fmt(it.amountNoTax), fmt(it.tax), fmt(it.amountTax),
        (it.from && it.to) ? it.from + '-' + it.to : '', it.trainNo || '', it.fileName || '']));
    });
    lines.push(csvLine(['小计', '', '', '', fmt(s.noTax), fmt(s.tax), fmt(s.invTotal)]));
    lines.push('');
    lines.push(csvLine(['纸质发票明细']));
    lines.push(csvLine(['日期', '摘要', '费用类别', '出发地', '到达地', '金额', '来源文件']));
    (o.paper || []).forEach(function (p) {
      lines.push(csvLine([p.date, p.summary, p.category, p.from || '', p.to || '', fmt(p.total), p.file || '手工录入']));
    });
    lines.push(csvLine(['小计', '', '', '', '', fmt(s.paperTotal)]));
    lines.push('');
    lines.push(csvLine(['出差补贴']));
    lines.push(csvLine(['起始日期', '结束日期', '天数', '每日补贴', '补贴总额']));
    lines.push(csvLine([o.startDate || '', o.endDate || '', s.days || '', fmt(o.dailyAllowance), fmt(s.allowance)]));
    lines.push('');
    lines.push(csvLine(['报销总额', fmt(s.total)]));
    lines.push(csvLine(['分解', '电子发票 ' + fmt(s.invTotal), '纸质票据 ' + fmt(s.paperTotal), '出差补贴 ' + fmt(s.allowance)]));
    if (s.prepaid) {
      lines.push(csvLine(['预支', fmt(s.prepaid), s.settle >= 0 ? '应补' : '应退', fmt(Math.abs(s.settle))]));
    }
    lines.push('');
    lines.push(csvLine(['分类汇总']));
    lines.push(csvLine(['类别', '张数', '金额']));
    catSummary(o).forEach(function (c) {
      lines.push(csvLine([c.cat, c.count, fmt(c.amt)]));
    });
    return '\ufeff' + lines.join('\r\n');
  }

  async function exportCsv() {
    var o = active(); if (!o) return;
    var content = buildCsv(o);
    var name = '报销明细_' + String(o.title || '未命名').replace(/[\\\/:*?"<>|]/g, '_') + '_' + todayStr() + '.csv';
    if (tauri()) {
      try {
        var dir = '';
        try { dir = await invoke('get_downloads_dir'); } catch (e) {}
        var savePath = await invoke('plugin:dialog|save', {
          options: {
            title: '保存报销明细 CSV',
            defaultPath: dir ? dir + '\\' + name : name,
            filters: [{ name: 'CSV 文件', extensions: ['csv'] }]
          }
        });
        if (!savePath) return;
        await invoke('write_text_file', { path: savePath, content: content });
        toast('CSV 已导出：' + savePath);
        return;
      } catch (e) { toast('CSV 导出失败：' + String(e)); return; }
    }
    var blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
    toast('已导出 CSV');
  }

  // ---------------------------------------------------------------- 人民币大写
  // 与管家 rmbUpper 逐字一致的逐位算法（万仟佰拾元角分）
  function rmbUpper(n) {
    if (n == null || !isFinite(n)) return '';
    var digits = '零壹贰叁肆伍陆柒捌玖';
    var units = ['分', '角', '元', '拾', '佰', '仟', '万', '拾', '佰', '仟', '亿'];
    var cents = Math.round(n * 100);
    if (cents === 0) return '零元整';
    var s = '', i = 0;
    while (cents > 0) { s = digits[cents % 10] + units[i] + s; cents = Math.floor(cents / 10); i++; }
    s = s.replace(/零[仟佰拾]/g, '零').replace(/零{2,}/g, '零').replace(/零([万亿])/g, '$1')
         .replace(/零元/g, '元').replace(/零角零分/g, '整').replace(/零分/g, '整').replace(/^元/, '零元');
    if (!/[角分整]$/.test(s)) s += '整';
    return s;
  }

  // ---------------------------------------------------------------- 《旅差费报销单》画布直绘
  // 版式/坐标/字号/颜色逐行移植自「差旅发票管家」renderOrderPng：
  // 横向 A4 @150dpi 1754×1240；起讫+车船费仅火车票/机票（含纸质）；
  // 住宿费栏仅电子住宿票（日数1、标准=金额）；其余电子票+全部纸质进「其他」栏
  // 按类别合并求和（N张）、OTH_ORDER 排序；出差补助汇总填第一行。
  function renderOrderPng(o) {
    var s = orderSum(o);
    var W = 1754, H = 1240;
    var cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    var BLUE = '#1a5fb4', INK = '#111';
    var FONT = "'SimSun','Microsoft YaHei',serif";
    function clip(t, w) {
      t = String(t == null ? '' : t);
      if (!t) return '';
      while (ctx.measureText(t).width > w && t.length > 2) t = t.slice(0, -2);
      return t;
    }
    function md(iso) {
      var m = String(iso || '').match(/(\d{4})-(\d{2})-(\d{2})/);
      return m ? [String(+m[2]), String(+m[3])] : ['', ''];
    }

    // 标题 + 双下划线
    ctx.fillStyle = BLUE; ctx.font = 'bold 52px ' + FONT;
    var title = '旅 差 费 报 销 单';
    ctx.fillText(title, W / 2 - ctx.measureText(title).width / 2, 78);
    ctx.strokeStyle = BLUE; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(W / 2 - 260, 92); ctx.lineTo(W / 2 + 260, 92); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(W / 2 - 260, 98); ctx.lineTo(W / 2 + 260, 98); ctx.stroke();

    // 部门 / 填报日期 / 附单据共N张
    ctx.font = '24px ' + FONT; ctx.fillStyle = BLUE;
    ctx.fillText('部门：', 70, 140);
    ctx.fillStyle = INK; ctx.fillText(String(o.dept || ''), 145, 140);
    ctx.fillStyle = BLUE; ctx.fillText('填报日期：', 620, 140);
    var fc = (o.createdAt || todayStr()).split('-');
    ctx.fillStyle = INK;
    ctx.fillText(fc[0] + ' 年 ' + (+fc[1] || '') + ' 月 ' + (+fc[2] || '') + ' 日', 745, 140);
    ctx.fillStyle = BLUE; ctx.fillText('附单据共', 1480, 140);
    ctx.fillStyle = INK; ctx.fillText(String(s.count + s.paperCount), 1590, 140);
    ctx.fillStyle = BLUE; ctx.fillText('张', 1625, 140);

    // 表头信息行：姓名 | 出差事由 | 出差日期
    var T0 = 165, RH = 52;
    ctx.strokeStyle = BLUE; ctx.lineWidth = 1.5;
    function box(x, y, w, h) { ctx.strokeRect(x, y, w, h); }
    function vline(x, y1, y2) { ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y2); ctx.stroke(); }
    box(70, T0, 1614, RH);
    [150, 470, 560, 1130, 1230].forEach(function (x) { vline(x, T0, T0 + RH); });
    ctx.fillStyle = BLUE; ctx.font = '24px ' + FONT;
    ctx.fillText('姓名', 85, T0 + 34);
    ctx.fillText('出差', 480, T0 + 22); ctx.fillText('事由', 480, T0 + 46);
    ctx.fillText('出差', 1140, T0 + 22); ctx.fillText('日期', 1140, T0 + 46);
    ctx.fillStyle = INK;
    ctx.fillText(clip(o.applicant, 300), 165, T0 + 34);
    ctx.fillText(clip(o.reason, 550), 575, T0 + 34);
    var sd = (o.startDate || '').split('-'), ed = (o.endDate || '').split('-');
    ctx.font = '22px ' + FONT;
    ctx.fillText('自 ' + (sd[0] || '    ') + ' 年 ' + (+sd[1] || '  ') + ' 月 ' + (+sd[2] || '  ') + ' 日', 1245, T0 + 22);
    ctx.fillText('至 ' + (ed[0] || '    ') + ' 年 ' + (+ed[1] || '  ') + ' 月 ' + (+ed[2] || '  ') + ' 日  共 ' + (s.days != null ? s.days : '  ') + ' 天', 1245, T0 + 46);

    // 明细大表：组头 + 列头
    var G0 = T0 + RH, H1 = 46, H2 = 40;
    var C = {
      trip: [70, 128, 186, 350, 408, 466, 640],   // 月 日 起 月 日 讫
      veh: [640, 760, 900],                       // 类别 金额
      sub: [900, 980, 1080, 1220],                // 日数 标准 金额
      hot: [1220, 1300, 1400, 1490],              // 日数 标准 金额
      oth: [1490, 1584, 1684]                     // 摘要 金额
    };
    var RIGHT = 1684;
    box(70, G0, RIGHT - 70, H1);
    ctx.fillStyle = BLUE; ctx.font = '24px ' + FONT;
    var groups = [[70, 640, '起讫时间及地点'], [640, 900, '车 船 费'], [900, 1220, '出差补助费'], [1220, 1490, '住 宿 费'], [1490, RIGHT, '其 他']];
    groups.forEach(function (g) {
      vline(g[1], G0, G0 + H1);
      ctx.fillText(g[2], (g[0] + g[1]) / 2 - ctx.measureText(g[2]).width / 2, G0 + 31);
    });
    var G1 = G0 + H1;
    box(70, G1, RIGHT - 70, H2);
    ctx.font = '21px ' + FONT;
    var subHeads = [
      [C.trip[0], C.trip[1], '月'], [C.trip[1], C.trip[2], '日'], [C.trip[2], C.trip[3], '起'],
      [C.trip[3], C.trip[4], '月'], [C.trip[4], C.trip[5], '日'], [C.trip[5], C.trip[6], '讫'],
      [C.veh[0], C.veh[1], '类别'], [C.veh[1], C.veh[2], '金 额'],
      [C.sub[0], C.sub[1], '日数'], [C.sub[1], C.sub[2], '标准'], [C.sub[2], C.sub[3], '金 额'],
      [C.hot[0], C.hot[1], '日数'], [C.hot[1], C.hot[2], '标准'], [C.hot[2], C.hot[3], '金 额'],
      [C.oth[0], C.oth[1], '摘 要'], [C.oth[1], C.oth[2], '金 额']
    ];
    subHeads.forEach(function (h) {
      if (h[1] < RIGHT) vline(h[1], G1, G1 + H2);
      ctx.fillText(h[2], (h[0] + h[1]) / 2 - ctx.measureText(h[2]).width / 2, G1 + 28);
    });

    // 数据分栏（与管家 isTraffic/isHotel/OTH_ORDER 完全一致）
    var all = (o.items || []).map(function (it) {
      return { src: 'e', category: catFix(it.category), total: it.amountTax,
               seller: it.seller, desc: it.summary, date: it.date,
               from: it.from, to: it.to, toDate: it.toDate,
               travelDate: it.travelDate, trainNo: it.trainNo };
    }).concat((o.paper || []).map(function (p) {
      return { src: 'p', category: catFix(p.category), total: p.total,
               seller: '', desc: p.summary, date: p.date,
               from: p.from, to: p.to, toDate: p.toDate,
               travelDate: p.travelDate, trainNo: p.trainNo };
    }));
    function isTraffic(r) { return r.category === CAT_TRAIN || r.category === CAT_FLIGHT; }
    function isHotel(r) { return r.src === 'e' && (r.category === '住宿' || r.category === '住宿服务'); }
    var traffic = all.filter(isTraffic).sort(function (a, b) {
      return String(a.travelDate || a.date || '9999').localeCompare(String(b.travelDate || b.date || '9999'));
    });
    var hotels = all.filter(isHotel);
    var othGroups = {};
    all.forEach(function (r) {
      if (isTraffic(r) || isHotel(r)) return;
      var k = catFix(r.category);
      if (!othGroups[k]) othGroups[k] = { category: k, total: 0, n: 0 };
      if (r.total != null) othGroups[k].total += Number(r.total) || 0;
      othGroups[k].n++;
    });
    var others = Object.keys(othGroups).map(function (k) { return othGroups[k]; }).sort(function (a, b) {
      var d = othRank(a.category) - othRank(b.category);
      return d !== 0 ? d : b.total - a.total;
    });
    var nRows = Math.max(6, traffic.length + (s.allowance > 0 ? 1 : 0), hotels.length, others.length);
    var BODY = G1 + H2;
    var rowH = Math.min(56, Math.floor((H - BODY - 200) / (nRows + 1)));
    ctx.font = '20px ' + FONT;
    function cellText(t, x1, x2, y, align) {
      ctx.fillStyle = INK;
      var t2 = clip(t, x2 - x1 - 10);
      var w = ctx.measureText(t2).width;
      ctx.fillText(t2, align === 'r' ? x2 - 6 - w : align === 'c' ? (x1 + x2) / 2 - w / 2 : x1 + 6, y);
    }
    var sumVeh = 0, sumHot = 0, sumOth = 0;
    for (var i = 0; i < nRows; i++) {
      var y = BODY + i * rowH;
      box(70, y, RIGHT - 70, rowH);
      [C.trip, C.veh, C.sub, C.hot, C.oth].forEach(function (arr) {
        for (var k = 1; k < arr.length - 1; k++) vline(arr[k], y, y + rowH);
      });
      [640, 900, 1220, 1490].forEach(function (x) { vline(x, y, y + rowH); });
      var ty = y + rowH / 2 + 7;
      var tr = traffic[i];
      if (tr) {
        var d1 = md(tr.travelDate || tr.date), d2 = md(tr.toDate || tr.travelDate || tr.date);
        cellText(d1[0], C.trip[0], C.trip[1], ty, 'c');
        cellText(d1[1], C.trip[1], C.trip[2], ty, 'c');
        cellText(tr.from || '', C.trip[2], C.trip[3], ty);
        cellText(d2[0], C.trip[3], C.trip[4], ty, 'c');
        cellText(d2[1], C.trip[4], C.trip[5], ty, 'c');
        cellText(tr.to || '', C.trip[5], C.trip[6], ty);
        var label = tr.category === CAT_TRAIN ? '火车' + (tr.trainNo || '')
                  : tr.category === CAT_FLIGHT ? '飞机' + (tr.trainNo || '')
                  : (tr.trainNo || '汽车');
        cellText(label, C.veh[0], C.veh[1], ty);
        if (tr.total != null) { cellText(tr.total.toFixed(2), C.veh[1], C.veh[2], ty, 'r'); sumVeh += tr.total; }
      }
      // 出差补助：第一行填汇总
      if (i === 0 && s.allowance > 0) {
        cellText(s.days != null ? String(s.days) : '', C.sub[0], C.sub[1], ty, 'c');
        cellText(Number(o.dailyAllowance) > 0 ? Number(o.dailyAllowance).toFixed(2) : '', C.sub[1], C.sub[2], ty, 'r');
        cellText(s.allowance.toFixed(2), C.sub[2], C.sub[3], ty, 'r');
      }
      var ho = hotels[i];
      if (ho) {
        if (!tr) cellText(ho.seller || ho.desc || '', C.trip[2], C.trip[3], ty);
        cellText('1', C.hot[0], C.hot[1], ty, 'c');
        if (ho.total != null) {
          cellText(ho.total.toFixed(2), C.hot[1], C.hot[2], ty, 'r');
          cellText(ho.total.toFixed(2), C.hot[2], C.hot[3], ty, 'r');
          sumHot += ho.total;
        }
      }
      var ot = others[i];
      if (ot) {
        cellText(ot.n > 1 ? ot.category + '（' + ot.n + '张）' : ot.category, C.oth[0], C.oth[1], ty);
        if (Math.abs(ot.total) > 0.004) { cellText(ot.total.toFixed(2), C.oth[1], C.oth[2], ty, 'r'); sumOth += ot.total; }
      }
    }
    // 小计行
    var ySub = BODY + nRows * rowH;
    box(70, ySub, RIGHT - 70, rowH);
    [640, 760, 900, 980, 1080, 1220, 1300, 1400, 1490, 1584].forEach(function (x) { vline(x, ySub, ySub + rowH); });
    ctx.fillStyle = BLUE; ctx.font = '22px ' + FONT;
    ctx.fillText('小    计', 280, ySub + rowH / 2 + 8);
    ctx.font = '20px ' + FONT;
    cellText(sumVeh ? sumVeh.toFixed(2) : '', 760, 900, ySub + rowH / 2 + 7, 'r');
    cellText(s.allowance ? s.allowance.toFixed(2) : '', 1080, 1220, ySub + rowH / 2 + 7, 'r');
    cellText(sumHot ? sumHot.toFixed(2) : '', 1400, 1490, ySub + rowH / 2 + 7, 'r');
    cellText(sumOth ? sumOth.toFixed(2) : '', 1584, RIGHT, ySub + rowH / 2 + 7, 'r');

    // 总计金额（大写）
    var yTot = ySub + rowH;
    box(70, yTot, RIGHT - 70, 64);
    vline(1220, yTot, yTot + 64);
    ctx.fillStyle = BLUE; ctx.font = '23px ' + FONT;
    ctx.fillText('总计金额', 90, yTot + 26); ctx.fillText('（大写）', 90, yTot + 52);
    ctx.fillStyle = INK; ctx.font = '26px ' + FONT;
    ctx.fillText(rmbUpper(s.total), 220, yTot + 40);
    ctx.font = '22px ' + FONT;
    ctx.fillText('（小写 ¥' + s.total.toFixed(2) + '）', 900, yTot + 40);
    ctx.fillStyle = BLUE;
    ctx.fillText('预支 ________  核销 ________  退补 ________', 1240, yTot + 40);

    // 签字行
    ctx.fillStyle = BLUE; ctx.font = '24px ' + FONT;
    var ySig = yTot + 64 + 44;
    ctx.fillText('主管', 220, ySig); ctx.fillText('部门', 620, ySig);
    ctx.fillText('审核', 1020, ySig); ctx.fillText('填报人', 1420, ySig);
    ctx.fillStyle = INK; ctx.fillText(String(o.applicant || ''), 1510, ySig);

    return cv.toDataURL('image/png');
  }

  // ---------------------------------------------------------------- 预览与 PDF
  function preview() {
    var o = active(); if (!o) return;
    var prev = $('rbPreviewMask'); if (prev) prev.remove();
    var mask = document.createElement('div');
    mask.className = 'rb-mask rb-preview-mask';
    mask.id = 'rbPreviewMask';
    mask.innerHTML =
      '<div class="rb-preview-box">' +
        '<div class="rb-preview-head">' +
          '<span>报销单导出预览（火车票/机票按乘车日期先后填入起讫栏）</span>' +
          '<span class="rb-note">发现填写不对？点「返回修改」调整日期、起讫、金额或类别后重新预览。</span>' +
        '</div>' +
        '<div class="rb-preview-body"><img class="rb-preview-img" src="' + renderOrderPng(o) + '" alt="报销单预览"></div>' +
        '<div class="rb-preview-foot">' +
          '<button class="btn" onclick="Rb.closePreview()">返回修改</button>' +
          '<button class="btn btn-primary" onclick="Rb.exportPdf()">确认导出 PDF</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
  }

  function closePreview() {
    var m = $('rbPreviewMask'); if (m) m.remove();
  }

  // 报销单专用 PDF 版式：A4 横版、单槽位、无页眉页脚水印
  function reportPdfRequest(dataUrl, w, h) {
    return {
      // sourceType 用 pdf-page：内容是文字表格，走 FlateDecode 无损压缩保清晰
      files: [{ dataUrl: dataUrl, filePath: null, ow: w, oh: h, rotation: 0, sourceType: 'pdf-page' }],
      pages: [{ slots: [{ fileIndex: 0, rotation: 0 }], blank: false }],
      settings: {
        paperW: 297, paperH: 210, cols: 1, rows: 1,
        marginTop: 10, marginBottom: 10, marginLeft: 10, marginRight: 10,
        gapH: 0, gapV: 0,
        fitMode: 'contain', customScale: 1,
        globalRotation: '0', colorMode: 'color',
        border: false, number: false, pageNum: false, printDate: false,
        cutline: false, watermark: false, watermarkText: '',
        watermarkColor: '#cccccc', watermarkOpacity: 0.15,
        watermarkAngle: -30, watermarkSize: 40,
        footerText: '', footerMargin: 0, customFm: false,
        trimWhite: false
      }
    };
  }

  async function exportPdf() {
    var o = active(); if (!o) return;
    var s = orderSum(o);
    if (!tauri()) { toast('导出 PDF 需要在程序内使用'); return; }
    try {
      if (typeof showLoading === 'function') showLoading('正在生成报销单...');
      var dataUrl = renderOrderPng(o);
      // 解析位图尺寸
      var dims = await new Promise(function (resolve) {
        var im = new Image();
        im.onload = function () { resolve({ w: im.naturalWidth, h: im.naturalHeight }); };
        im.onerror = function () { resolve({ w: 1754, h: 1240 }); };
        im.src = dataUrl;
      });
      var name = '旅差费报销单_' + String(o.applicant || o.title || '未命名').replace(/[\\\/:*?"<>|]/g, '_') + '_' + todayStr() + '.pdf';
      var dir = '';
      try { dir = await invoke('get_downloads_dir'); } catch (e) {}
      var savePath = await invoke('plugin:dialog|save', {
        options: {
          title: '保存报销单 PDF',
          defaultPath: dir ? dir + '\\' + name : name,
          filters: [{ name: 'PDF 文件', extensions: ['pdf'] }]
        }
      });
      if (!savePath) { if (typeof hideLoading === 'function') hideLoading(); return; }
      var tempDir = await invoke('get_temp_dir');
      var tempPath = tempDir + '\\ticketchan_reimburse_output.pdf';
      var result = await invoke('generate_pdf_from_layout', {
        request: reportPdfRequest(dataUrl, dims.w, dims.h),
        outputPath: tempPath,
        directPrint: false,
        printerName: null,
        printAfter: false
      });
      if (!result || !result.success) {
        if (typeof hideLoading === 'function') hideLoading();
        toast('PDF 生成失败：' + ((result && result.message) || '未知错误'));
        return;
      }
      await invoke('copy_file', { srcPath: tempPath, destPath: savePath });
      if (typeof hideLoading === 'function') hideLoading();
      closePreview();
      toast('报销单 PDF 已保存：' + savePath, 4000);
    } catch (e) {
      if (typeof hideLoading === 'function') hideLoading();
      console.error('报销单 PDF 出错:', e);
      toast('报销单 PDF 生成出错：' + String(e), 4000);
    }
  }

  // ---------------------------------------------------------------- 对外
  window.Rb = {
    back: backToFiles,
    newOrder: newOrder, select: select, patch: patch,
    patchItem: patchItem, patchPaper: patchPaper,
    removeItem: removeItem, removePaper: removePaper,
    clearAll: clearAll, delOrder: delOrder, sortBy: sortBy,
    recalcDates: recalcDates,
    openPick: openPick, closePick: closePick, applyPick: applyPick,
    pickAll: pickAll, addPaper: addPaper, addPaperOcr: addPaperOcr,
    exportCsv: exportCsv, preview: preview, closePreview: closePreview,
    exportPdf: exportPdf,
    rmbUpper: rmbUpper, orderSum: orderSum, guessCat: guessCat, parseTravel: parseTravel,
    mount: mount,
    _state: state
  };
})();