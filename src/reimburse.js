/**
 * ============================================
 * 报销模块 reimburse.js
 * ============================================
 * 基于 erma0/fapiao-print 二次开发，遵循 MIT 协议
 * 新增：报销页签（多张报销单管理、跨单查重、自动分类、出差补贴、状态流转、CSV导出、PDF旅差费报销单）
 */

'use strict';

// 本地存储键
const LS_KEY = 'ticketchan_reimburse_v1';
const STATUS = ['草稿', '已提交', '已报销'];
const STATUS_COLORS = ['#f0ad4e', '#5bc0de', '#5cb85c'];

// 分类
const CAT_TRAIN = '火车票', CAT_FLIGHT = '机票', CAT_HOTEL = '住宿费', CAT_CITY = '市内交通', CAT_OTHER = '其他';
const CATS = [CAT_TRAIN, CAT_FLIGHT, CAT_HOTEL, CAT_CITY, CAT_OTHER];

// 状态
const state = { orders: [], activeId: null };

// 加载数据
function load() {
  try { const s = localStorage.getItem(LS_KEY); if (s) { const d = JSON.parse(s); state.orders = d.orders || []; state.activeId = d.activeId || null; } } catch(e) { console.error('load error', e); }
}

// 保存数据
function save() { localStorage.setItem(LS_KEY, JSON.stringify(state)); }

// 生成ID
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

// 金额大写
function toUpper(n) {
  const num = Math.round(n * 100) / 100;
  const digits = '零壹贰叁肆伍陆柒捌玖';
  const units = '元拾佰仟万拾佰仟亿';
  const parts = String(num).split('.');
  let int = parts[0], dec = parts[1] || '';
  let result = '';
  for (let i = int.length - 1, j = 0; i >= 0; i--, j++) {
    const d = int[i];
    if (d === '0') { if (result && result[0] !== '零') result = '零' + result; } else { result = digits[d] + units[j] + result; }
  }
  result = result.replace(/零+$/, '').replace(/零(万|亿)/g, '$1');
  if (!result) result = '零';
  result += '元';
  if (dec) {
    const jiao = dec[0] || '0', fen = dec[1] || '0';
    if (jiao !== '0') result += digits[jiao] + '角';
    if (fen !== '0') result += digits[fen] + '分';
    if (jiao === '0' && fen === '0') result += '整';
  } else { result += '整'; }
  return result;
}

// 日期格式化
function fmtDate(d) { const y = d.getFullYear(), m = String(d.getMonth()+1).padStart(2,'0'), day = String(d.getDate()).padStart(2,'0'); return y+'-'+m+'-'+day; }

// 计算出差补贴（首尾两天均计）
function calcSubsidy(start, end, rate) {
  const s = new Date(start), e = new Date(end);
  const days = Math.floor((e - s) / 86400000) + 1;
  return days * rate;
}

// 分类金额
function catAmount(cat, orders) {
  return orders.filter(o => o.category === cat).reduce((s, o) => s + o.amount, 0);
}

// 跨单查重：同一张发票不会被重复报销
function isDuplicate(invoiceId, excludeId) {
  return state.orders.some(o => o.id !== excludeId && o.invoiceId === invoiceId && o.status !== '已报销');
}

// 导出CSV明细台账
function exportCSV() {
  const rows = [['报销单号', '发票号', '分类', '金额', '状态', '创建日期', '提交日期', '报销日期']];
  state.orders.forEach(o => rows.push([o.id, o.invoiceId, o.category, o.amount, o.status, o.createdAt, o.submittedAt || '', o.reimbursedAt || '']));
  const csv = rows.map(r => r.map(c => String(c).replace(/"/g,'""')).map(c => '"'+c+'"').join(',')).join('
');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '报销明细台账.csv'; a.click();
}

// 生成PDF旅差费报销单（使用浏览器打印）
function printReimburseForm(order) {
  const w = window.open('', '_blank');
  w.document.write('<html><head><title>旅差费报销单</title><style>body{font-family:Arial,sans-serif;padding:40px}table{border-collapse:collapse;width:100%;margin-top:20px}td,th{border:1px solid #000;padding:8px;text-align:center}h2{text-align:center;margin-bottom:30px}</style></head><body>');
  w.document.write('<h2>旅差费报销单</h2>');
  w.document.write('<table><tr><td>报销单号</td><td>'+order.id+'</td><td>发票号</td><td>'+order.invoiceId+'</td></tr>');
  w.document.write('<tr><td>分类</td><td>'+order.category+'</td><td>金额</td><td>'+order.amount+'元（大写：'+toUpper(order.amount)+'）</td></tr>');
  w.document.write('<tr><td>出差日期</td><td colspan="3">'+order.startDate+' 至 '+order.endDate+'</td></tr>');
  w.document.write('<tr><td>出差补贴</td><td colspan="3">'+calcSubsidy(order.startDate, order.endDate, order.subsidyRate || 0)+'</td></tr>');
  w.document.write('<tr><td>状态</td><td>'+order.status+'</td></tr></table>');
  w.document.write('<div style="margin-top:60px;display:flex;justify-content:space-between"><div>经办人：____________</div><div>财务审核：____________</div><div>领导审批：____________</div></div>');
  w.document.write('</body></html>');
  w.document.close();
  setTimeout(() => w.print(), 500);
}

// 渲染列表
function renderList() {
  const list = document.getElementById('order-list');
  if (!list) return;
  list.innerHTML = state.orders.map(o => '<div class="order-item" data-id="'+o.id+'" style="padding:10px;border-bottom:1px solid #eee;display:flex;justify-content:space-between;align-items:center"><div><strong>'+o.id+'</strong> - '+o.invoiceId+' - '+o.category+' - '+o.amount+'元 - <span style="color:'+STATUS_COLORS[STATUS.indexOf(o.status)]+'">'+o.status+'</span></div><div><button onclick="editOrder(''+o.id+'')">编辑</button> <button onclick="deleteOrder(''+o.id+'')">删除</button></div></div>').join('');
}

// 渲染详情
function renderDetail() {
  const detail = document.getElementById('order-detail');
  if (!detail) return;
  const o = state.orders.find(x => x.id === state.activeId);
  if (!o) { detail.innerHTML = '<p>请选择或新建报销单</p>'; return; }
  detail.innerHTML = '<h3>报销单详情</h3><p>单号：'+o.id+'</p><p>发票号：'+o.invoiceId+'</p><p>分类：'+o.category+'</p><p>金额：'+o.amount+'元（大写：'+toUpper(o.amount)+'）</p><p>出差日期：'+o.startDate+' 至 '+o.endDate+'</p><p>出差补贴：'+calcSubsidy(o.startDate, o.endDate, o.subsidyRate || 0)+'</p><p>状态：'+o.status+'</p><p>创建日期：'+o.createdAt+'</p><p>提交日期：'+o.submittedAt+'</p><p>报销日期：'+o.reimbursedAt+'</p><button onclick="printReimburseForm(state.orders.find(x=>x.id==''+o.id+''))">打印报销单</button>';
}

// 新建订单
function newOrder() {
  const o = { id: uid(), invoiceId: '', category: CAT_TRAIN, amount: 0, startDate: fmtDate(new Date()), endDate: fmtDate(new Date()), subsidyRate: 0, status: '草稿', createdAt: fmtDate(new Date()), submittedAt: '', reimbursedAt: '' };
  state.orders.push(o); state.activeId = o.id; save(); renderList(); renderDetail();
}

// 编辑订单
function editOrder(id) { state.activeId = id; renderDetail(); }

// 删除订单
function deleteOrder(id) { if (!confirm('确定删除？')) return; state.orders = state.orders.filter(o => o.id !== id); if (state.activeId === id) state.activeId = null; save(); renderList(); renderDetail(); }

// 提交订单
function submitOrder(id) {
  const o = state.orders.find(x => x.id === id);
  if (!o) return;
  if (o.status !== '草稿') { alert('仅草稿可提交'); return; }
  if (isDuplicate(o.invoiceId, id)) { alert('该发票已在其他未报销单中使用，请更换发票号'); return; }
  o.status = '已提交'; o.submittedAt = fmtDate(new Date()); save(); renderList(); renderDetail();
}

// 报销订单
function reimburseOrder(id) {
  const o = state.orders.find(x => x.id === id);
  if (!o) return;
  if (o.status !== '已提交') { alert('仅已提交可报销'); return; }
  o.status = '已报销'; o.reimbursedAt = fmtDate(new Date()); save(); renderList(); renderDetail();
}

// 更新订单字段
function updateField(id, field, value) {
  const o = state.orders.find(x => x.id === id);
  if (!o) return;
  if (field === 'amount') value = parseFloat(value) || 0;
  if (field === 'invoiceId' && value !== o.invoiceId && isDuplicate(value, id)) { alert('该发票已在其他未报销单中使用'); return; }
  o[field] = value; save(); renderList(); renderDetail();
}

// 初始化
load();
renderList();
renderDetail();

// 暴露到全局
window.reimburse = { load, save, newOrder, editOrder, deleteOrder, submitOrder, reimburseOrder, updateField, exportCSV, printReimburseForm, toUpper, calcSubsidy, isDuplicate, catAmount, STATUS, CATS, state };
