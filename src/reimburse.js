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

  var CAT_TRAIN = '火车票', CAT_FLIGHT = '机票', CAT_HOTEL = '住宿费',
      CAT_CITY = '市内交通', CAT_OTHER = '其他';
  var CATS = [CAT_TRAIN, CAT_FLIGHT, CAT_HOTEL, CAT_CITY,
    '加油', '快递', '邮票', '餐饮', '通讯网络', '水电燃气',
    '办公用品', '数码设备', '咨询服务', '广告服务', '物业服务',
    '医疗健康', '教育培训', CAT_OTHER];

  var state = {
    orders: [],
    activeId: null,
    mounted: false,
    sort: { col: '', dir: 1 }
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
  function guessCat(text) {
    var t = String(text || '');
    if (/中国铁路|铁路电子客票|电子客票号|12306|高铁|动车|车次\s*[GDCKTZ]\d|火车票|新空调|检票口|席位/.test(t)) return CAT_TRAIN;
    if (/航空运输|行程单|航班|登机|民航|机场建设费|舱位|机票|客票号码/.test(t)) return CAT_FLIGHT;
    if (/住宿|酒店|宾馆|客房|入住|离店|旅馆|民宿/.test(t)) return CAT_HOTEL;
    if (/出租车|出租汽车|机打发票|滴滴|网约车|打车|地铁|公交|客运/.test(t)) return CAT_CITY;
    if (/加油|成品油|汽油|柴油|石油|石化/.test(t)) return '加油';
    if (/快递|速运|物流|货运|顺丰|圆通|中通|韵达|申通/.test(t)) return '快递';
    if (/邮票|邮政/.test(t)) return '邮票';
    if (/餐饮|餐厅|饭店|酒楼|美食|小吃|餐费/.test(t)) return '餐饮';
    if (/电信|移动|联通|通讯|网络服务|宽带|话费/.test(t)) return '通讯网络';
    if (/水费|电费|燃气|供电|供水/.test(t)) return '水电燃气';
    if (/办公|文具|纸张|耗材|打印纸/.test(t)) return '办公用品';
    if (/电脑|数码|手机|电子设备|计算机/.test(t)) return '数码设备';
    if (/咨询|顾问|鉴证/.test(t)) return '咨询服务';
    if (/广告/.test(t)) return '广告服务';
    if (/物业/.test(t)) return '物业服务';
    if (/医疗|药|医院|诊所|门诊/.test(t)) return '医疗健康';
    if (/培训|教育|学费/.test(t)) return '教育培训';
    if (/旅客运输|运输服务|过路|通行费|停车/.test(t)) return CAT_CITY;
    return CAT_OTHER;
  }

  // 20 位纯数字号码且无销售方 → 铁路电子客票
  function isRailNo(no, seller) {
    return /^\d{20}$/.test(String(no || '').replace(/\s/g, '')) && !seller;
  }

  // 从 OCR 文本解析行程：起讫站 / 车次 / 乘车日期
  function parseTravel(text, cat) {
    var t = String(text || '');
    var r = { from: '', to: '', travelDate: '', trainNo: '' };
    if (cat === CAT_TRAIN) {
      var st = t.match(/([\u4e00-\u9fa5]{2,10})站?\s*[-—→至]\s*([\u4e00-\u9fa5]{2,10})站/);
      if (st) { r.from = st[1].replace(/站$/, ''); r.to = st[2].replace(/站$/, ''); }
      var tn = t.match(/\b([GDCKTZLY]\d{1,4})\b/);
      if (tn) r.trainNo = tn[1];
      var dm = t.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?\s*\d{1,2}[:：]\d{2}\s*开/)
            || t.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      if (dm) r.travelDate = dm[1] + '-' + String(dm[2]).padStart(2, '0') + '-' + String(dm[3]).padStart(2, '0');
    } else if (cat === CAT_FLIGHT) {
      var ap = t.match(/([\u4e00-\u9fa5]{2,10})(?:机场|航站楼)?\s*[-—→至]\s*([\u4e00-\u9fa5]{2,10})(?:机场|航站楼)/);
      if (ap) { r.from = ap[1]; r.to = ap[2]; }
      var fn = t.match(/\b([A-Z]{2}\d{3,4})\b/);
      if (fn) r.trainNo = fn[1];
      var fd = t.match(/(20\d{2})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})/);
      if (fd) r.travelDate = fd[1] + '-' + String(fd[2]).padStart(2, '0') + '-' + String(fd[3]).padStart(2, '0');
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
      if (CATS.indexOf(it.category) < 0) it.category = CAT_OTHER;
    });
    o.paper.forEach(function (p) {
      if (p.summary == null) p.summary = p.desc || '';
      if (p.from == null) p.from = '';
      if (p.to == null) p.to = '';
      if (p.travelDate == null) p.travelDate = '';
      if (p.trainNo == null) p.trainNo = '';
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
    var invTotal = 0, noTax = 0, tax = 0, paperTotal = 0, n = 0;
    (o.items || []).forEach(function (it) {
      if (it.amountTax != null) invTotal += it.amountTax;
      if (it.amountNoTax != null) noTax += it.amountNoTax;
      if (it.tax != null) tax += it.tax;
      n++;
    });
    (o.paper || []).forEach(function (p) {
      if (p.total != null) paperTotal += p.total;
      n++;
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
      total: total, prepaid: prepaid, settle: r2(total - prepaid), count: n
    };
  }

  // 分类汇总：类别 → {count, amt}，金额降序
  function catSummary(o) {
    var m = {};
    function add(cat, amt) {
      var c = cat || CAT_OTHER;
      if (!m[c]) m[c] = { count: 0, amt: 0 };
      m[c].count++;
      m[c].amt += (amt || 0);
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
    var text = [f.invoiceType, f.sellerName, f.itemName, f.invoiceRemark, f.name, f._ocrText].join(' ');
    var cat = guessCat(text);
    var no = String(f.invoiceNo || '').replace(/\s+/g, '');
    var seller = f.sellerName || '';
    if (isRailNo(no, seller)) { cat = CAT_TRAIN; if (!seller) seller = '中国铁路'; }
    var tv = parseTravel(f._ocrText || text, cat);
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
  function mount() {
    if (!state.mounted) {
      state.mounted = true;
      load();
      if (!state.activeId && state.orders.length) state.activeId = state.orders[0].id;
    }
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
        '<div class="rb-item-m"><span>' + esc(o.createdAt || '') + '</span><span>' + s.count + ' 张</span><span>￥' + fmt(s.total) + '</span></div>' +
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
          '<button class="btn btn-sm" onclick="Rb.recalcDates(true)" title="按已关联的火车票/机票乘车日期重算起止日期">按票重算</button>' +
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
      var x = a.item[col], y = b.item[col];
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
      var route = (it.from && it.to) ? esc(it.from) + '→' + esc(it.to) + (it.trainNo ? '（' + esc(it.trainNo) + '）' : '') : '';
      return '<tr>' +
        '<td>' + (i + 1) + '</td>' +
        '<td>' + esc(it.date || '') + '</td>' +
        '<td class="rb-mono">' + esc(it.invoiceNo || '') + '</td>' +
        '<td>' + esc(it.seller || '') + (route ? '<div class="rb-route">' + route + '</div>' : '') + '</td>' +
        '<td>' + catSelect(i, it.category, 'patchItem') + '</td>' +
        '<td class="rb-r">' + fmt(it.amountNoTax) + '</td>' +
        '<td class="rb-r">' + fmt(it.tax) + '</td>' +
        '<td class="rb-r">' + fmt(it.amountTax) + '</td>' +
        '<td class="rb-c"><button class="rb-x" onclick="Rb.removeItem(' + i + ')" title="移除">✕</button></td>' +
        '</tr>';
    }).join('');
    return '<div class="rb-table-wrap"><table class="rb-table">' +
      '<thead><tr><th>#</th>' + th('date', '开票日期') + th('invoiceNo', '发票号码') +
      th('seller', '销售方') + th('category', '费用类别') +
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
      return '<tr class="rb-paper">' +
        '<td>' + (i + 1) + '</td>' +
        '<td><input type="date" value="' + esc(p.date || '') + '" onchange="Rb.patchPaper(' + i + ',\'date\',this.value)"></td>' +
        '<td><input placeholder="摘要/商家" style="width:150px" value="' + esc(p.summary || '') + '" onchange="Rb.patchPaper(' + i + ',\'summary\',this.value)"></td>' +
        '<td>' + catSelect(i, p.category, 'patchPaper') + '</td>' +
        '<td class="rb-r"><input type="number" step="0.01" min="0" style="width:88px;text-align:right" value="' + esc(p.total == null ? '' : p.total) + '" onchange="Rb.patchPaper(' + i + ',\'total\',this.value)"></td>' +
        '<td class="rb-note">' + esc(p.file || '手工录入') + '</td>' +
        '<td class="rb-c"><button class="rb-x" onclick="Rb.removePaper(' + i + ')" title="移除">✕</button></td>' +
        '</tr>';
    }).join('');
    return '<div class="rb-table-wrap"><table class="rb-table">' +
      '<thead><tr><th>#</th><th>日期</th><th>摘要</th><th>费用类别</th>' +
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
    state.sort = { col: '', dir: 1 };
    save(); render();
    toast('已创建报销单，请勾选要关联的发票');
    openPick();
  }

  function select(id) {
    state.activeId = id;
    state.sort = { col: '', dir: 1 };
    render();
  }

  function patch(key, val, rerender) {
    var o = active(); if (!o) return;
    if (key === 'dailyAllowance' || key === 'prepaid') o[key] = money(val, 0) || 0;
    else o[key] = val;
    save();
    if (rerender) render();
  }

  function patchItem(i, key, val) {
    var o = active(); if (!o || !o.items[i]) return;
    o.items[i][key] = val;
    if (key === 'category') {
      var it = o.items[i];
      var tv = parseTravel(it.summary + ' ' + it.seller, val);
      if (!it.from && tv.from) it.from = tv.from;
      if (!it.to && tv.to) it.to = tv.to;
    }
    save(); render();
  }

  function patchPaper(i, key, val) {
    var o = active(); if (!o || !o.paper[i]) return;
    o.paper[i][key] = key === 'total' ? money(val, null) : val;
    save(); render();
  }

  function removeItem(i) {
    var o = active(); if (!o) return;
    o.items.splice(i, 1); save(); render(); toast('已移除 1 张');
  }

  function removePaper(i) {
    var o = active(); if (!o) return;
    o.paper.splice(i, 1); save(); render(); toast('已移除 1 张');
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

  // force=true 强制覆盖；false 仅填空值
  function recalcDates(force) {
    var o = active(); if (!o) return;
    var ds = travelDates(o);
    if (!ds.length) {
      if (force) toast('没有可解析乘车日期的火车票/机票');
      return false;
    }
    var changed = false;
    if (force || !o.startDate) { o.startDate = ds[0]; changed = true; }
    if (force || !o.endDate) { o.endDate = ds[ds.length - 1]; changed = true; }
    if (changed) {
      save(); render();
      if (force) toast('已按火车票/机票乘车日期重算起止日期');
    } else if (force) {
      toast('已按火车票/机票乘车日期重算起止日期');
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
    recalcDates(false);   // 仅填空值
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
        var cat = guessCat(text);
        var tv = parseTravel(text, cat);
        o.paper.push({
          id: newId(), category: cat, date: normDate(text) || todayStr(),
          summary: '', total: total || null, file: name,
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
    save(); render();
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
  var DIG = '零壹贰叁肆伍陆柒捌玖';
  function rmbUpper(amt) {
    var v = money(amt, 0) || 0;
    var neg = v < 0; v = Math.abs(v);
    var cents = Math.round(v * 100);
    var yuan = Math.floor(cents / 100), jiao = Math.floor(cents / 10) % 10, fen = cents % 10;
    if (cents === 0) return '零元整';

    var units = ['', '拾', '佰', '仟'];
    var big = ['', '万', '亿'];
    function four(n) {
      var s = '', zero = false;
      for (var i = 3; i >= 0; i--) {
        var d = Math.floor(n / Math.pow(10, i)) % 10;
        if (d === 0) { if (s) zero = true; }
        else {
          if (zero) { s += '零'; zero = false; }
          s += DIG[d] + units[i];
        }
      }
      return s;
    }
    var head = '';
    if (yuan === 0) head = '零';
    else {
      var groups = [];
      var n = yuan;
      while (n > 0) { groups.push(n % 10000); n = Math.floor(n / 10000); }
      var parts = [];
      for (var gi = groups.length - 1; gi >= 0; gi--) {
        var g = groups[gi];
        if (g === 0) {
          var hasAbove = false;
          for (var k = 0; k < gi; k++) if (groups[k] !== 0) hasAbove = true;
          if (parts.length && hasAbove) {
            if (parts[parts.length - 1].slice(-1) !== '零') parts.push('零');
          }
          continue;
        }
        var seg = four(g);
        if (parts.length && g < 1000 && parts[parts.length - 1].slice(-1) !== '零') parts.push('零');
        parts.push(seg + (big[gi] || ''));
      }
      head = parts.join('').replace(/零+$/, '');
    }
    var tail;
    if (jiao === 0 && fen === 0) tail = '元整';
    else if (jiao === 0) tail = '元零' + DIG[fen] + '分';
    else if (fen === 0) tail = '元' + DIG[jiao] + '角整';
    else tail = '元' + DIG[jiao] + '角' + DIG[fen] + '分';
    return (neg ? '负' : '') + head + tail;
  }

  // ---------------------------------------------------------------- 报销单表格（HTML）
  // 列组：起讫时间及地点 | 车船费 | 出差补助费 | 住宿费 | 其他
  function reportRows(o, s) {
    var rows = [];
    function push(date, place, fare, allow, hotel, other) {
      rows.push({ date: date || '', place: place || '', fare: fare, allow: allow, hotel: hotel, other: other });
    }
    // 火车票/机票：逐张列起讫，按乘车日期升序
    var trips = [];
    (o.items || []).forEach(function (it) {
      if (it.category === CAT_TRAIN || it.category === CAT_FLIGHT) {
        trips.push({
          date: it.travelDate || it.date || '',
          place: (it.from && it.to ? it.from + '—' + it.to + ' ' : '') +
            (it.category === CAT_TRAIN ? '火车' : '飞机') + (it.trainNo ? it.trainNo : ''),
          amt: it.amountTax || 0, cat: it.category
        });
      }
    });
    (o.paper || []).forEach(function (p) {
      if (p.category === CAT_TRAIN || p.category === CAT_FLIGHT) {
        trips.push({
          date: p.travelDate || p.date || '',
          place: (p.from && p.to ? p.from + '—' + p.to + ' ' : '') +
            (p.category === CAT_TRAIN ? '火车' : '飞机') + (p.trainNo ? p.trainNo : ''),
          amt: p.total || 0, cat: p.category
        });
      }
    });
    trips.sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    trips.forEach(function (t) { push(t.date, t.place || t.cat, t.amt, null, null, null); });

    // 住宿费：电子票逐张（销售方），纸质合并
    var hotelPaper = 0, hotelPaperN = 0;
    (o.items || []).forEach(function (it) {
      if (it.category === CAT_HOTEL) push(it.date, it.seller || '住宿费', null, null, it.amountTax || 0, null);
    });
    (o.paper || []).forEach(function (p) {
      if (p.category === CAT_HOTEL) { hotelPaper += p.total || 0; hotelPaperN++; }
    });
    if (hotelPaperN) push('', '住宿费（纸质 ' + hotelPaperN + ' 张）', null, null, hotelPaper, null);

    // 其他：按类别合并「类别（N张）」
    var otherM = {}, otherOrder = [];
    function addOther(cat, amt) {
      if (!otherM[cat]) { otherM[cat] = { n: 0, amt: 0 }; otherOrder.push(cat); }
      otherM[cat].n++; otherM[cat].amt += amt || 0;
    }
    (o.items || []).forEach(function (it) {
      if (it.category !== CAT_TRAIN && it.category !== CAT_FLIGHT && it.category !== CAT_HOTEL) {
        addOther(it.category, it.amountTax);
      }
    });
    (o.paper || []).forEach(function (p) {
      if (p.category !== CAT_TRAIN && p.category !== CAT_FLIGHT && p.category !== CAT_HOTEL) {
        addOther(p.category, p.total);
      }
    });
    otherOrder.forEach(function (c) {
      push('', c + '（' + otherM[c].n + '张）', null, null, null, Math.round(otherM[c].amt * 100) / 100);
    });

    // 出差补助
    if (s.allowance) {
      push('', '出差补助：' + s.days + ' 天 × ' + fmt(o.dailyAllowance) + ' 元', null, s.allowance, null, null);
    }
    while (rows.length < 8) push('', '', null, null, null, null);
    return rows;
  }

  function buildReportHtml(o, s, forPrint) {
    var rows = reportRows(o, s);
    var fareSum = 0, allowSum = 0, hotelSum = 0, otherSum = 0;
    rows.forEach(function (r) {
      fareSum += r.fare || 0; allowSum += r.allow || 0;
      hotelSum += r.hotel || 0; otherSum += r.other || 0;
    });

    var body = rows.map(function (r, i) {
      var d = '';
      if (r.date && r.date.length >= 10) d = Number(r.date.slice(5, 7)) + '.' + Number(r.date.slice(8, 10));
      var blank = !r.place && r.fare == null && r.allow == null && r.hotel == null && r.other == null;
      return '<tr>' +
        '<td class="c">' + (blank ? '' : (i + 1)) + '</td>' +
        '<td class="c">' + d + '</td>' +
        '<td>' + esc(r.place) + '</td>' +
        '<td class="r">' + (r.fare != null ? fmt(r.fare) : '') + '</td>' +
        '<td class="r">' + (r.allow != null ? fmt(r.allow) : '') + '</td>' +
        '<td class="r">' + (r.hotel != null ? fmt(r.hotel) : '') + '</td>' +
        '<td class="r">' + (r.other != null ? fmt(r.other) : '') + '</td>' +
        '</tr>';
    }).join('');

    var settleTxt = s.settle >= 0 ? '应补：￥' + fmt(s.settle) : '应退：￥' + fmt(-s.settle);
    var now = new Date();

    return '<div class="rb-report">' +
      '<div class="t">旅 差 费 报 销 单</div>' +
      '<div class="sub"><span></span><span>填报日期：' +
        now.getFullYear() + ' 年 ' + (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日</span></div>' +
      '<div class="info"><span>部门：' + esc(o.dept || '') + '</span>' +
        '<span>姓名：' + esc(o.applicant || '') + '</span>' +
        '<span>附单据共 ' + s.count + ' 张</span></div>' +
      '<div class="info"><span>出差事由：' + esc(o.reason || '') + '</span>' +
        '<span>出差日期：' + (o.startDate && o.endDate
          ? '自 ' + o.startDate + ' 至 ' + o.endDate + ' 共 ' + s.days + ' 天' : '') + '</span></div>' +
      '<table>' +
      '<thead>' +
      '<tr class="hd"><th rowspan="2" style="width:6%">序号</th><th rowspan="2" style="width:7%">月日</th>' +
        '<th rowspan="2" style="width:33%">起讫时间及地点</th>' +
        '<th colspan="4">金　　额</th></tr>' +
      '<tr class="hd"><th style="width:13%">车船费</th><th style="width:14%">出差补助费</th>' +
        '<th style="width:13%">住宿费</th><th style="width:14%">其他</th></tr>' +
      '</thead><tbody>' + body +
      '<tr class="sum"><td class="c" colspan="3">小　　计</td>' +
        '<td class="r">' + (fareSum ? fmt(fareSum) : '') + '</td>' +
        '<td class="r">' + (allowSum ? fmt(allowSum) : '') + '</td>' +
        '<td class="r">' + (hotelSum ? fmt(hotelSum) : '') + '</td>' +
        '<td class="r">' + (otherSum ? fmt(otherSum) : '') + '</td></tr>' +
      '<tr class="sum"><td colspan="3">总计金额（大写）：' + rmbUpper(s.total) + '</td>' +
        '<td colspan="4" class="r">小写：￥' + fmt(s.total) + '</td></tr>' +
      '<tr class="sum"><td colspan="3">预支：￥' + fmt(s.prepaid || 0) + '</td>' +
        '<td colspan="2" class="c">核销：￥' + fmt(s.total) + '</td>' +
        '<td colspan="2" class="r">' + settleTxt + '</td></tr>' +
      '<tr class="sign"><td colspan="4">主管：' + esc(o.supervisor || '') + '</td>' +
        '<td colspan="2">审核：' + esc(o.auditor || '') + '</td>' +
        '<td colspan="2">填报人：' + esc(o.filer || o.applicant || '') + '</td></tr>' +
      '</tbody></table>' +
      '<div class="foot">' + esc(o.title || '') + ' · 状态：' + esc(o.status || '') + '</div>' +
      '</div>';
  }

  // ---------------------------------------------------------------- 预览与 PDF
  function preview() {
    var o = active(); if (!o) return;
    var s = orderSum(o);
    var prev = $('rbPreviewMask'); if (prev) prev.remove();
    var mask = document.createElement('div');
    mask.className = 'rb-mask rb-preview-mask';
    mask.id = 'rbPreviewMask';
    mask.innerHTML =
      '<div class="rb-preview-box">' +
        '<div class="rb-preview-head">' +
          '<span>报销单预览</span>' +
          '<span class="rb-note">发现填写不对？点「返回修改」调整日期、起讫、金额或类别后重新预览。</span>' +
        '</div>' +
        '<div class="rb-preview-body">' + buildReportHtml(o, s) + '</div>' +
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

  // 用离屏 DOM + canvas 把报销单画成位图（供内置 PDF 引擎嵌入）
  function renderReportCanvas(o, s) {
    return new Promise(function (resolve, reject) {
      try {
        // A4 横版 297×210mm，边距 10mm，内容 277×190mm @ 3.78px/mm ≈ 1047×718
        var PXMM = 4;                       // 4px/mm → 1108×760，约 96dpi 打印清晰
        var W = Math.round(277 * PXMM), H = Math.round(190 * PXMM);
        var holder = document.createElement('div');
        holder.style.cssText = 'position:fixed;left:-99999px;top:0;width:' + W + 'px;background:#fff;z-index:-1;';
        holder.innerHTML = buildReportHtml(o, s);
        document.body.appendChild(holder);
        var rep = holder.firstChild;
        rep.style.width = W + 'px';
        // 等字体/布局稳定
        requestAnimationFrame(function () {
          setTimeout(function () {
            try {
              var h = Math.max(rep.scrollHeight, 1);
              var scale = Math.min(1, H / h);   // 内容超高时整体等比压缩到一页内
              var cv = document.createElement('canvas');
              cv.width = W; cv.height = H;
              var ctx = cv.getContext('2d');
              ctx.fillStyle = '#fff';
              ctx.fillRect(0, 0, W, H);
              // SVG foreignObject 快照渲染
              var xml = new XMLSerializer().serializeToString(rep);
              var styles =
                '.rb-report{font-family:"SimSun","宋体",serif;color:#000;background:#fff;box-sizing:border-box;padding:2px}' +
                '.rb-report .t{font-size:26px;text-align:center;letter-spacing:8px;margin:0 0 8px;font-weight:bold}' +
                '.rb-report .sub{font-size:11px;display:flex;justify-content:space-between;margin-bottom:4px}' +
                '.rb-report .info{font-size:13px;display:flex;justify-content:space-between;margin:6px 0}' +
                '.rb-report table{width:100%;border-collapse:collapse;font-size:12.5px;table-layout:fixed}' +
                '.rb-report th,.rb-report td{border:1px solid #000;padding:5px 4px;height:26px;overflow:hidden;word-break:break-all}' +
                '.rb-report th{font-weight:normal;text-align:center}' +
                '.rb-report .c{text-align:center}.rb-report .r{text-align:right}' +
                '.rb-report .hd th{padding:2px 4px;height:auto}' +
                '.rb-report .sum td{height:30px;font-size:13px}' +
                '.rb-report .sign td{height:36px;font-size:13px}' +
                '.rb-report .foot{font-size:10px;color:#333;margin-top:8px}';
              var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '">' +
                '<foreignObject width="100%" height="100%">' +
                '<div xmlns="http://www.w3.org/1999/xhtml" style="transform:scale(' + scale + ');transform-origin:0 0;width:' + W + 'px">' +
                '<style>' + styles + '</style>' + xml +
                '</div></foreignObject></svg>';
              var blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
              var url = URL.createObjectURL(blob);
              var img = new Image();
              img.onload = function () {
                try {
                  ctx.drawImage(img, 0, 0);
                  URL.revokeObjectURL(url);
                  holder.remove();
                  resolve(cv.toDataURL('image/png'));
                } catch (e) { URL.revokeObjectURL(url); holder.remove(); reject(e); }
              };
              img.onerror = function () { URL.revokeObjectURL(url); holder.remove(); reject(new Error('报销单渲染失败')); };
              img.src = url;
            } catch (e) { holder.remove(); reject(e); }
          }, 60);
        });
      } catch (e) { reject(e); }
    });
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
      var dataUrl = await renderReportCanvas(o, s);
      // 解析位图尺寸
      var dims = await new Promise(function (resolve) {
        var im = new Image();
        im.onload = function () { resolve({ w: im.naturalWidth, h: im.naturalHeight }); };
        im.onerror = function () { resolve({ w: 1108, h: 760 }); };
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
    rmbUpper: rmbUpper, orderSum: orderSum, guessCat: guessCat,
    mount: mount,
    _state: state
  };
})();