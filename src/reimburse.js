/* =====================================================
 * 报销单管理（集成进发票酱）
 * -----------------------------------------------------
 * 能力对齐「发票工具.exe」的报销模块：
 *  - 从当前已识别发票勾选关联（跨单查重，防重复报销）
 *  - 自动汇总含税/不含税/税额与分类
 *  - 出差补贴按天数自动计算（首尾两天均计）
 *  - 状态流转：草稿 → 已提交 → 已报销
 *  - 导出 CSV 明细台账
 *  - 生成《旅差费报销单》PDF（大写金额、预支核销退补、签字栏）
 *  - localStorage 持久化，关闭程序不丢失
 * ===================================================== */
(function () {
  'use strict';

  var LS_KEY = 'ticketchan_reimburse_v1';
  var STATUS = ['草稿', '已提交', '已报销'];

  // 费用分类：与《旅差费报销单》栏目对应
  var CAT_TRAIN = '火车票', CAT_FLIGHT = '机票', CAT_HOTEL = '住宿费',
      CAT_CITY = '市内交通', CAT_OTHER = '其他';
  var CATS = [CAT_TRAIN, CAT_FLIGHT, CAT_HOTEL, CAT_CITY, CAT_OTHER];

  var state = {
    orders: [],
    activeId: null,
    mounted: false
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

  function toast(msg) {
    if (typeof showToast === 'function') { showToast(msg); return; }
    var t = $('toast');
    if (t) { t.textContent = msg; t.classList.add('show'); setTimeout(function () { t.classList.remove('show'); }, 2400); }
  }

  // 按关键词判断费用类别（含 OCR 常见误认容错）
  function guessCat(text) {
    var t = String(text || '');
    if (/中国铁路|铁路电子客票|电子客票号|12306|高铁|动车|车次\s*[GDCKTZ]\d/.test(t)) return CAT_TRAIN;
    if (/航空运输|行程单|航班|登机|民航|机场建设费|舱位/.test(t)) return CAT_FLIGHT;
    if (/住宿|酒店|宾馆|客房|入住|离店|旅馆|民宿|仟宿|传宿/.test(t)) return CAT_HOTEL;
    if (/滴滴|网约车|出租车|客运服务|旅客运输|运输服务|打车|地铁|公交|停车|加油|过路/.test(t)) return CAT_CITY;
    if (/火车|车票|站/.test(t)) return CAT_TRAIN;
    return CAT_OTHER;
  }

  // ---------------------------------------------------------------- 存储
  function load() {
    try {
      var s = localStorage.getItem(LS_KEY);
      var a = s ? JSON.parse(s) : [];
      state.orders = Array.isArray(a) ? a : [];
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

  // 跨单查重键：优先发票号，其次指纹
  function recKey(f) {
    var no = String((f && f.invoiceNo) || '').replace(/\s+/g, '').toUpperCase();
    if (no) return 'no:' + no;
    return 'fp:' + [f.date || '', money(f.amountTax) || 0, f.seller || ''].join('|').toUpperCase();
  }

  function usedKeys(excludeId) {
    var used = {};
    state.orders.forEach(function (o) {
      if (excludeId && o.id === excludeId) return;
      (o.items || []).forEach(function (it) { used[it.key] = o.title || o.id; });
    });
    return used;
  }

  // ---------------------------------------------------------------- 数据源
  function currentFiles() {
    if (typeof S !== 'undefined' && S && Array.isArray(S.files)) return S.files;
    if (window.S && Array.isArray(window.S.files)) return window.S.files;
    return [];
  }

  function fileToItem(f, cat) {
    var amtTax = money(f.amountTax, null);
    var amtNo = money(f.amountNoTax, null);
    var tax = (amtTax != null && amtNo != null) ? Math.round((amtTax - amtNo) * 100) / 100 : null;
    var text = [f.typeName, f.invoiceType, f.sellerName, f.projectName, f.fileName, f.name].join(' ');
    return {
      key: recKey(f),
      invoiceNo: f.invoiceNo || '',
      date: f.invoiceDate || '',
      seller: f.sellerName || '',
      buyer: f.buyerName || '',
      amountTax: amtTax,
      amountNoTax: amtNo,
      tax: tax,
      category: cat || guessCat(text),
      summary: f.projectName || f.remark || f.fileName || '',
      fileName: f.fileName || f.name || ''
    };
  }

  // ---------------------------------------------------------------- 渲染
  function mount() {
    if (state.mounted) return;
    state.mounted = true;
    load();
    var host = $('reimburseWorkspace');
    if (!host) return;
    render();
  }

  function render() {
    var host = $('reimburseWorkspace');
    if (!host) return;
    var o = active();
    host.innerHTML =
      '<div class="rb-wrap">' +
        '<div class="rb-left">' +
          '<div class="rb-left-head">' +
            '<span>报销单</span>' +
            '<button class="btn btn-sm btn-primary" onclick="Rb.newOrder()">＋ 新建</button>' +
          '</div>' +
          '<div class="rb-list" id="rbList">' + renderList() + '</div>' +
        '</div>' +
        '<div class="rb-right" id="rbDetail">' + (o ? renderDetail(o) : renderEmpty()) + '</div>' +
      '</div>';
  }

  function renderList() {
    if (!state.orders.length) {
      return '<div class="rb-empty-small">还没有报销单<br><span>点「＋ 新建」开始</span></div>';
    }
    return state.orders.map(function (o) {
      var s = orderSum(o);
      var on = o.id === state.activeId ? ' on' : '';
      return '<div class="rb-item' + on + '" onclick="Rb.select(\'' + o.id + '\')">' +
        '<div class="rb-item-t"><span>' + esc(o.title || '未命名报销单') + '</span>' +
        '<span class="rb-badge rb-st-' + STATUS.indexOf(o.status) + '">' + esc(o.status) + '</span></div>' +
        '<div class="rb-item-m"><span>￥' + fmt(s.total) + '</span><span>' + s.count + ' 张</span></div>' +
        '</div>';
    }).join('');
  }

  function renderEmpty() {
    return '<div class="rb-empty">' +
      '<div class="rb-empty-ico">🧾</div>' +
      '<div>还没有报销单</div>' +
      '<div class="rb-empty-tip">新建后从「发票」页已识别的票据里勾选关联，自动汇总并生成报销单 PDF</div>' +
      '<button class="btn btn-primary" onclick="Rb.newOrder()">＋ 新建报销单</button>' +
      '</div>';
  }

  function renderDetail(o) {
    var s = orderSum(o);
    return '' +
      '<div class="rb-card">' +
        '<div class="rb-card-h">① 报销单信息</div>' +
        '<div class="rb-grid">' +
          field('名称', 'title', o.title, 'text', 240) +
          field('姓名', 'applicant', o.applicant, 'text', 120) +
          field('部门', 'department', o.department, 'text', 140) +
          field('出差事由', 'reason', o.reason, 'text', 260) +
          field('起始日期', 'startDate', o.startDate, 'date', 140) +
          field('结束日期', 'endDate', o.endDate, 'date', 140) +
          field('每日补贴', 'dailyAllowance', o.dailyAllowance, 'number', 100) +
          field('预支金额', 'prepaid', o.prepaid, 'number', 100) +
        '</div>' +
        '<div class="rb-grid" style="margin-top:8px">' +
          field('主管', 'supervisor', o.supervisor, 'text', 110) +
          field('审核', 'auditor', o.auditor, 'text', 110) +
          field('填报人', 'filer', o.filer, 'text', 110) +
          '<label class="rb-f"><span>状态</span>' +
            '<select onchange="Rb.patch(\'status\',this.value,true)">' +
              STATUS.map(function (x) {
                return '<option' + (x === o.status ? ' selected' : '') + '>' + x + '</option>';
              }).join('') +
            '</select></label>' +
        '</div>' +
      '</div>' +

      '<div class="rb-card">' +
        '<div class="rb-card-h">② 金额汇总</div>' +
        '<div class="rb-cards">' +
          card('电子发票', '￥' + fmt(s.invTotal)) +
          card('纸质票据', '￥' + fmt(s.paperTotal)) +
          card('出差补贴', '￥' + fmt(s.allowance) + (s.days ? ' <em>' + s.days + '天</em>' : '')) +
          card('税额合计', '￥' + fmt(s.tax)) +
          card('报销总额', '￥' + fmt(s.total), 'accent') +
          card('应补/应退', s.prepaid ? (s.settle >= 0 ? '补 ￥' + fmt(s.settle) : '退 ￥' + fmt(-s.settle)) : '—') +
        '</div>' +
      '</div>' +

      '<div class="rb-card">' +
        '<div class="rb-card-h">' +
          '<span>③ 票据明细</span>' +
          '<span class="rb-h-btns">' +
            '<button class="btn btn-sm" onclick="Rb.openPick()">关联发票</button>' +
            '<button class="btn btn-sm" onclick="Rb.addPaper()">手工添加</button>' +
            '<button class="btn btn-sm" onclick="Rb.clearAll()">清空</button>' +
          '</span>' +
        '</div>' +
        renderItems(o) +
      '</div>' +

      '<div class="rb-card">' +
        '<div class="rb-card-h"><span>④ 导出</span>' +
          '<span class="rb-h-btns">' +
            '<button class="btn btn-sm" onclick="Rb.exportCsv()">导出 CSV</button>' +
            '<button class="btn btn-sm btn-primary" onclick="Rb.exportPdf()">导出报销单 PDF</button>' +
            '<button class="btn btn-sm danger" onclick="Rb.delOrder()">删除报销单</button>' +
          '</span>' +
        '</div>' +
        '<div class="rb-note">报销单会自动保存在本机，重启程序不丢失；同一张发票不能重复计入多张报销单。</div>' +
      '</div>';
  }

  function field(label, key, val, type, w) {
    return '<label class="rb-f"><span>' + label + '</span>' +
      '<input type="' + type + '" value="' + esc(val == null ? '' : val) + '" style="width:' + w + 'px"' +
      (type === 'number' ? ' step="0.01"' : '') +
      ' onchange="Rb.patch(\'' + key + '\',this.value,true)">' +
      '</label>';
  }

  function card(label, val, cls) {
    return '<div class="rb-card-mini' + (cls ? ' ' + cls : '') + '">' +
      '<div class="k">' + label + '</div><div class="v">' + val + '</div></div>';
  }

  function renderItems(o) {
    var rows = (o.items || []).map(function (it, i) {
      return '<tr>' +
        '<td>' + (i + 1) + '</td>' +
        '<td><select onchange="Rb.patchItem(' + i + ',\'category\',this.value)">' +
          CATS.map(function (c) { return '<option' + (c === it.category ? ' selected' : '') + '>' + c + '</option>'; }).join('') +
        '</select></td>' +
        '<td>' + esc(it.date) + '</td>' +
        '<td class="rb-mono">' + esc(it.invoiceNo) + '</td>' +
        '<td>' + esc(it.seller) + '</td>' +
        '<td class="rb-r">' + fmt(it.amountTax) + '</td>' +
        '<td class="rb-r">' + fmt(it.tax) + '</td>' +
        '<td class="rb-c"><button class="rb-x" onclick="Rb.removeItem(' + i + ')" title="移除">✕</button></td>' +
        '</tr>';
    }).join('');
    (o.paper || []).forEach(function (p, i) {
      rows += '<tr class="rb-paper">' +
        '<td>' + (o.items.length + i + 1) + '</td>' +
        '<td><select onchange="Rb.patchPaper(' + i + ',\'category\',this.value)">' +
          CATS.map(function (c) { return '<option' + (c === p.category ? ' selected' : '') + '>' + c + '</option>'; }).join('') +
        '</select></td>' +
        '<td><input type="date" value="' + esc(p.date || '') + '" onchange="Rb.patchPaper(' + i + ',\'date\',this.value)"></td>' +
        '<td><input placeholder="票号" value="' + esc(p.invoiceNo || '') + '" onchange="Rb.patchPaper(' + i + ',\'invoiceNo\',this.value)"></td>' +
        '<td><input placeholder="摘要/商家" value="' + esc(p.summary || '') + '" onchange="Rb.patchPaper(' + i + ',\'summary\',this.value)"></td>' +
        '<td class="rb-r"><input type="number" step="0.01" style="width:88px;text-align:right" value="' + esc(p.total == null ? '' : p.total) + '" onchange="Rb.patchPaper(' + i + ',\'total\',this.value)"></td>' +
        '<td></td>' +
        '<td class="rb-c"><button class="rb-x" onclick="Rb.removePaper(' + i + ')" title="移除">✕</button></td>' +
        '</tr>';
    });

    if (!rows) {
      return '<div class="rb-empty-small">尚未关联票据<br><span>点右上「关联发票」从已识别票据中勾选</span></div>';
    }
    return '<div class="rb-table-wrap"><table class="rb-table">' +
      '<thead><tr><th>#</th><th>类别</th><th>日期</th><th>票号</th><th>销售方/摘要</th>' +
      '<th class="rb-r">金额</th><th class="rb-r">税额</th><th></th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  // ---------------------------------------------------------------- 操作
  function newOrder() {
    var o = {
      id: newId(), title: todayStr() + ' 出差',
      applicant: '', department: '', reason: '',
      status: '草稿', createdAt: todayStr(),
      startDate: '', endDate: '', dailyAllowance: 100, prepaid: 0,
      supervisor: '', auditor: '', filer: '',
      items: [], paper: []
    };
    state.orders.unshift(o);
    state.activeId = o.id;
    save(); render(); toast('已新建报销单');
  }

  function select(id) { state.activeId = id; render(); }

  function patch(key, val, rerender) {
    var o = active(); if (!o) return;
    if (key === 'dailyAllowance' || key === 'prepaid') o[key] = money(val, 0) || 0;
    else o[key] = val;
    save();
    if (rerender) render();
  }

  function patchItem(i, key, val) {
    var o = active(); if (!o || !o.items[i]) return;
    o.items[i][key] = val; save(); render();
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
    if (!confirm('清空这张报销单里的全部票据？')) return;
    o.items = []; o.paper = []; save(); render(); toast('已清空票据');
  }

  function delOrder() {
    var o = active(); if (!o) return;
    if (!confirm('删除报销单「' + (o.title || '未命名') + '」？')) return;
    state.orders = state.orders.filter(function (x) { return x.id !== o.id; });
    state.activeId = state.orders.length ? state.orders[0].id : null;
    save(); render(); toast('报销单已删除');
  }

  // ---------- 关联发票弹层 ----------
  function openPick() {
    var o = active(); if (!o) return;
    var files = currentFiles();
    if (!files.length) { alert('「发票」页还没有票据。请先导入并识别发票，或用手工添加。'); return; }

    var used = usedKeys(o.id);
    var picked = {};
    (o.items || []).forEach(function (it) { picked[it.key] = true; });

    var rows = files.map(function (f, i) {
      var it = fileToItem(f);
      var busy = used[it.key];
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

    var mask = document.createElement('div');
    mask.className = 'rb-mask';
    mask.id = 'rbMask';
    mask.innerHTML =
      '<div class="rb-modal">' +
        '<div class="rb-modal-h"><span>选择要关联的发票</span>' +
          '<button class="rb-x" onclick="Rb.closePick()">✕</button></div>' +
        '<div class="rb-modal-tools">' +
          '<button class="btn btn-sm" onclick="Rb.pickAll(true)">全选可用</button>' +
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
    if (info) info.textContent = '已选 ' + on + ' / 可用 ' + boxes.length + ' 张';
  }

  function pickAll(on) {
    var list = $('rbPickList'); if (!list) return;
    list.querySelectorAll('input[type=checkbox]:not(:disabled)').forEach(function (b) { b.checked = !!on; });
    updatePickInfo();
  }

  function closePick() {
    var m = $('rbMask'); if (m) m.remove();
  }

  function applyPick() {
    var o = active(); if (!o) return;
    var list = $('rbPickList'); if (!list) return;
    var files = currentFiles();
    var used = usedKeys(o.id);
    var keep = {}, added = 0, skipped = 0;

    list.querySelectorAll('input[type=checkbox]').forEach(function (cb) {
      var f = files[Number(cb.dataset.i)];
      if (!f) return;
      var it = fileToItem(f);
      if (used[it.key] && it.key !== 'fp:|0|') { skipped++; return; }   // 被别的单占用
      if (cb.checked) { keep[it.key] = it; }
    });

    // 保留未出现在列表里的既有项（例如手工改过类别）
    (o.items || []).forEach(function (it) {
      if (!keep[it.key] && !files.some(function (f) { return fileToItem(f).key === it.key; })) {
        keep[it.key] = it;
      }
    });

    o.items = Object.keys(keep).map(function (k) { return keep[k]; });
    added = o.items.length;
    save(); closePick(); render();
    toast('已关联 ' + added + ' 张票据' + (skipped ? '，' + skipped + ' 张被其他报销单占用已跳过' : ''));
  }

  // ---------- 手工添加 ----------
  function addPaper() {
    var o = active(); if (!o) return;
    o.paper.push({ category: CAT_OTHER, date: todayStr(), invoiceNo: '', summary: '', total: 0 });
    save(); render();
  }

  // ---------------------------------------------------------------- 导出
  function download(name, content, mime) {
    var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  function exportCsv() {
    var o = active(); if (!o) return;
    var s = orderSum(o);
    var lines = [];
    var cell = function (v) {
      var t = String(v == null ? '' : v);
      return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    lines.push(['序号', '类别', '日期', '票号', '销售方/摘要', '金额', '税额'].map(cell).join(','));
    var i = 1;
    (o.items || []).forEach(function (it) {
      lines.push([i++, it.category, it.date, it.invoiceNo, it.seller, fmt(it.amountTax), fmt(it.tax)].map(cell).join(','));
    });
    (o.paper || []).forEach(function (p) {
      lines.push([i++, p.category, p.date, p.invoiceNo, p.summary, fmt(p.total), ''].map(cell).join(','));
    });
    lines.push('');
    lines.push(['电子发票小计', fmt(s.invTotal)].map(cell).join(','));
    lines.push(['纸质票据小计', fmt(s.paperTotal)].map(cell).join(','));
    lines.push(['出差补贴', fmt(s.allowance) + (s.days ? '（' + s.days + '天）' : '')].map(cell).join(','));
    lines.push(['报销总额', fmt(s.total)].map(cell).join(','));
    if (s.prepaid) {
      lines.push(['预支', fmt(s.prepaid)].map(cell).join(','));
      lines.push([s.settle >= 0 ? '应补' : '应退', fmt(Math.abs(s.settle))].map(cell).join(','));
    }
    download('报销明细_' + (o.title || '未命名') + '_' + todayStr() + '.csv', '\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toast('已导出 CSV');
  }

  // 人民币大写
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

  // ---------- 生成《旅差费报销单》PDF ----------
  function exportPdf() {
    var o = active(); if (!o) return;
    var s = orderSum(o);
    var html = buildReportHtml(o, s);

    var win = window.open('', '_blank');
    if (!win) { alert('浏览器拦截了新窗口，请允许弹窗后重试'); return; }
    win.document.write(html);
    win.document.close();
    setTimeout(function () {
      try { win.focus(); win.print(); } catch (e) { /* 用户可手动打印 */ }
    }, 400);
    toast('报销单已生成，在打印窗口选择「另存为 PDF」');
  }

  function buildReportHtml(o, s) {
    var rows = [];
    (o.items || []).forEach(function (it) {
      rows.push({
        date: it.date || '', cat: it.category,
        place: it.seller || it.summary || '',
        fare: (it.category === CAT_TRAIN || it.category === CAT_FLIGHT) ? it.amountTax : null,
        allow: null,
        hotel: it.category === CAT_HOTEL ? it.amountTax : null,
        other: (it.category !== CAT_TRAIN && it.category !== CAT_FLIGHT && it.category !== CAT_HOTEL) ? it.amountTax : null
      });
    });
    (o.paper || []).forEach(function (p) {
      rows.push({
        date: p.date || '', cat: p.category,
        place: p.summary || '',
        fare: (p.category === CAT_TRAIN || p.category === CAT_FLIGHT) ? p.total : null,
        allow: null,
        hotel: p.category === CAT_HOTEL ? p.total : null,
        other: (p.category !== CAT_TRAIN && p.category !== CAT_FLIGHT && p.category !== CAT_HOTEL) ? p.total : null
      });
    });
    if (s.allowance) {
      rows.push({ date: '', cat: '出差补助',
        place: '出差补助：' + s.days + ' 天 × ' + fmt(o.dailyAllowance) + ' 元',
        fare: null, allow: s.allowance, hotel: null, other: null });
    }
    while (rows.length < 9) rows.push({ date: '', place: '', fare: null, allow: null, hotel: null, other: null });

    var fareSum = 0, allowSum = 0, hotelSum = 0, otherSum = 0;
    rows.forEach(function (r) {
      fareSum += r.fare || 0; allowSum += r.allow || 0;
      hotelSum += r.hotel || 0; otherSum += r.other || 0;
    });

    var body = rows.map(function (r, i) {
      var d = '';
      if (r.date && r.date.length >= 10) d = Number(r.date.slice(5, 7)) + '.' + Number(r.date.slice(8, 10));
      return '<tr>' +
        '<td class="c">' + (i + 1) + '</td>' +
        '<td class="c">' + d + '</td>' +
        '<td class="c">' + esc(r.place) + '</td>' +
        '<td class="r">' + (r.fare != null ? fmt(r.fare) : '') + '</td>' +
        '<td class="r">' + (r.allow != null ? fmt(r.allow) : '') + '</td>' +
        '<td class="r">' + (r.hotel != null ? fmt(r.hotel) : '') + '</td>' +
        '<td class="r">' + (r.other != null ? fmt(r.other) : '') + '</td>' +
        '</tr>';
    }).join('');

    var settleTxt = '';
    if (s.prepaid) settleTxt = s.settle >= 0 ? '应补：￥' + fmt(s.settle) : '应退：￥' + fmt(-s.settle);

    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>旅差费报销单_' + esc(o.applicant || '') + '</title><style>' +
      '@page{size:A4 landscape;margin:10mm}' +
      'body{font-family:"宋体",SimSun,sans-serif;margin:0;color:#000}' +
      '.t{font-size:19pt;text-align:center;letter-spacing:6px;margin:0 0 2mm}' +
      '.sub{font-size:8pt;display:flex;justify-content:space-between;margin-bottom:1mm}' +
      '.info{font-size:9.5pt;display:flex;justify-content:space-between;margin:1.5mm 0}' +
      'table{width:100%;border-collapse:collapse;font-size:9pt;table-layout:fixed}' +
      'th,td{border:1px solid #000;padding:1.4mm 1mm;height:6.6mm;overflow:hidden}' +
      'th{font-weight:normal;text-align:center;background:#fff}' +
      '.c{text-align:center}.r{text-align:right}' +
      '.hd th{padding:0.6mm 1mm}' +
      '.sum td{height:7.4mm;font-size:9.5pt}' +
      '.sign td{height:9mm;font-size:9.5pt}' +
      '.foot{font-size:7.5pt;color:#333;margin-top:2mm}' +
      '</style></head><body>' +
      '<div class="t">旅 差 费 报 销 单</div>' +
      '<div class="sub"><span>海南省财政厅监制</span><span>填报日期：' +
        (new Date()).getFullYear() + ' 年 ' + ((new Date()).getMonth() + 1) + ' 月 ' + (new Date()).getDate() + ' 日</span></div>' +
      '<div class="info"><span>部门：' + esc(o.department || '') + '</span>' +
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
      '<tr class="sum"><td colspan="3">预支：￥' + (s.prepaid ? fmt(s.prepaid) : '0.00') + '</td>' +
        '<td colspan="2" class="c">核销：￥' + fmt(s.total) + '</td>' +
        '<td colspan="2" class="r">' + settleTxt + '</td></tr>' +
      '<tr class="sign"><td colspan="4">主管：' + esc(o.supervisor || '') + '</td>' +
        '<td colspan="2">审核：' + esc(o.auditor || '') + '</td>' +
        '<td colspan="2">填报人：' + esc(o.filer || o.applicant || '') + '</td></tr>' +
      '</tbody></table>' +
      '<div class="foot">本单由发票酱生成 · ' + esc(o.title || '') + ' · 状态：' + esc(o.status) + '</div>' +
      '</body></html>';
  }

  // ---------------------------------------------------------------- 对外
  window.Rb = {
    newOrder: newOrder, select: select, patch: patch,
    patchItem: patchItem, patchPaper: patchPaper,
    removeItem: removeItem, removePaper: removePaper,
    clearAll: clearAll, delOrder: delOrder,
    openPick: openPick, closePick: closePick, applyPick: applyPick,
    pickAll: pickAll, addPaper: addPaper,
    exportCsv: exportCsv, exportPdf: exportPdf,
    rmbUpper: rmbUpper, orderSum: orderSum, guessCat: guessCat,
    // 供页签切换调用
    mount: mount,
    _state: state
  };
})();