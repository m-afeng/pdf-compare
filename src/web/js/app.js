// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const CMAP_URL = new URL('../vendor/pdfjs/cmaps/', import.meta.url).href;
const STANDARD_FONT_URL = new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href;

/* ------------------------------------------------------------------ *
 *  constants
 * ------------------------------------------------------------------ */
const CSS_UNITS = 96 / 72;           // 1 PDF pt = 96/72 CSS px at 100%
const PAGE_GAP = 16;
const PAD_X = 16;
const PAD_TOP = 18;
const PAD_BOTTOM = 40;
const MAX_DPR = 1.75;
const MAX_CANVAS_PIXELS = 7_000_000;
const COLORS = ['#d92d20', '#2563eb', '#0f9d58', '#d97706', '#7c3aed', '#0891b2', '#c026d3', '#4d7c0f'];

/* ------------------------------------------------------------------ *
 *  state
 * ------------------------------------------------------------------ */
const state = {
  docs: [],
  baseId: null,
  layout: 'side',            // 'side' | 'overlay'
  columns: 0,                // 0 = auto
  syncScroll: true,
  zoomMode: 'fit-width',     // 'fit-width' | 'fit-page' | 'custom'
  customScale: CSS_UNITS,
  scale: CSS_UNITS,
  diff: true,
  diffMode: 'text',          // 'text' | 'pixel'
  diffSens: 6,
  page: 1,
  driverId: null,
  overlayMode: 'blend',      // 'blend' | 'wipe'
  wipeDocId: null,
  wipePos: 50,
  colorize: false,
  renderToken: 0,
  busy: 0,
  pwOverride: null,          // 仅测试/脚本用：跳过密码弹窗
  diffOnly: false,           // 刻度条只显示差异页
  scanToken: 0,
  scanning: false,
  spotIdx: null,             // 当前所在的「第几处差异」；null = 按滚动位置自动推算
  pixTol: false,             // 像素比对自动对齐（修正 ±2px 整页错位）
  ignoreTop: 0,              // 忽略页眉（占页高百分比）
  ignoreBottom: 0,           // 忽略页脚（占页高百分比）
  sidebarCollapsed: false,
};

let uidSeq = 0;

/* ------------------------------------------------------------------ *
 *  设置持久化（localStorage）
 * ------------------------------------------------------------------ */
const SETTINGS_KEY = 'pdf-compare:settings:v1';
const PERSIST_KEYS = ['layout', 'columns', 'syncScroll', 'zoomMode', 'customScale', 'diff', 'diffMode',
  'diffSens', 'overlayMode', 'colorize', 'diffOnly', 'pixTol', 'ignoreTop', 'ignoreBottom', 'sidebarCollapsed'];

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    for (const k of PERSIST_KEYS) {
      if (saved[k] !== undefined && typeof saved[k] === typeof state[k]) state[k] = saved[k];
    }
    if (!['side', 'overlay'].includes(state.layout)) state.layout = 'side';
    if (!['text', 'pixel'].includes(state.diffMode)) state.diffMode = 'text';
    if (!['blend', 'wipe'].includes(state.overlayMode)) state.overlayMode = 'blend';
    if (!['fit-width', 'fit-page', 'custom'].includes(state.zoomMode)) state.zoomMode = 'fit-width';
    state.ignoreTop = Math.min(30, Math.max(0, Number(state.ignoreTop) || 0));
    state.ignoreBottom = Math.min(30, Math.max(0, Number(state.ignoreBottom) || 0));
  } catch { /* 隐私模式 / 数据损坏：忽略，用默认值 */ }
}

function saveSettings() {
  try {
    const out = {};
    for (const k of PERSIST_KEYS) out[k] = state[k];
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(out));
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 *  dom
 * ------------------------------------------------------------------ */
const $ = (s) => document.querySelector(s);
const els = {
  stage: $('#stage'),
  sidebar: $('#sidebar'),
  docList: $('#doc-list'),
  docCount: $('#doc-count'),
  fileInput: $('#file-input'),
  layoutSeg: $('#layout-seg'),
  colsSelect: $('#cols-select'),
  colsCtrl: $('#cols-ctrl'),
  syncBtn: $('#btn-sync'),
  zoomIn: $('#zoom-in'),
  zoomOut: $('#zoom-out'),
  zoomLabel: $('#zoom-label'),
  zoomMode: $('#zoom-mode'),
  pagePrev: $('#page-prev'),
  pageNext: $('#page-next'),
  pageInput: $('#page-input'),
  pageTotal: $('#page-total'),
  diffBtn: $('#btn-diff'),
  diffSens: $('#diff-sens'),
  diffMode: $('#diff-mode'),
  sidebarBtn: $('#btn-sidebar'),
  overlayControls: $('#overlay-controls'),
  overlayModeSeg: $('#overlay-mode-seg'),
  colorizeWrap: $('#colorize-wrap'),
  chkColorize: $('#chk-colorize'),
  wipeDocWrap: $('#wipe-doc-wrap'),
  wipeDoc: $('#wipe-doc'),
  statusText: $('#status-text'),
  spinner: $('#status-spinner'),
  toast: $('#toast'),
  dropOverlay: $('#drop-overlay'),
  folderBtn: $('#sb-folder'),
  pwModal: $('#pw-modal'),
  pwInput: $('#pw-input'),
  pwError: $('#pw-error'),
  pwName: $('#pw-name'),
  pwOk: $('#pw-ok'),
  pwCancel: $('#pw-cancel'),
  toolsSection: $('#tools-section'),
  scanSummary: $('#scan-summary'),
  chkDiffOnly: $('#chk-diff-only'),
  reportBtn: $('#btn-report'),
  rail: $('#diff-rail'),
  reportOverlay: $('#report-overlay'),
  reportFrame: $('#report-frame'),
  rpPrint: $('#rp-print'),
  rpDownload: $('#rp-download'),
  rpClose: $('#rp-close'),
  spotNav: $('#spot-nav'),
  spotLabel: $('#spot-label'),
  spotPrev: $('#spot-prev'),
  spotNext: $('#spot-next'),
  chkPixTol: $('#chk-pixtol'),
  ignoreTop: $('#ignore-top'),
  ignoreBottom: $('#ignore-bottom'),
  rpCsv: $('#rp-csv'),
  exModal: $('#export-modal'),
  exRange: $('#ex-range'),
  exMax: $('#ex-max'),
  exDocs: $('#ex-docs'),
  exOk: $('#ex-ok'),
  exCancel: $('#ex-cancel'),
  exError: $('#ex-error'),
};

/* ------------------------------------------------------------------ *
 *  small helpers
 * ------------------------------------------------------------------ */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const raf = (fn) => requestAnimationFrame(fn);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
function letterOf(doc) {
  const i = state.docs.indexOf(doc);
  return i >= 0 && i < 26 ? String.fromCharCode(65 + i) : '?';
}
function visibleDocs() { return state.docs.filter((d) => d.visible); }
function baseDoc() { return state.docs.find((d) => d.id === state.baseId) || null; }
/* 逻辑页（logical）以基准文档的页码为准；某文档自身的页码 = 逻辑页 + doc.shift */
function totalPages() {
  if (!state.docs.length) return 1;
  return Math.max(...state.docs.map((d) => d.numPages - (d.shift || 0)));
}
function pageDim(doc, page) { return doc.dims[page - 1] || null; }
function physOf(doc, logical) { return clamp(logical + (doc.shift || 0), 1, doc.numPages); }
function dimOf(doc, logical) { return pageDim(doc, physOf(doc, logical)); }
function docSpan(doc) { const s = doc.shift || 0; return { start: 1 - s, end: doc.numPages - s }; }
/* 该文档在「逻辑页 logical」上是否真的有对应页（physOf 会把越界页码夹到首/末页，不能拿来判断「有没有」） */
function hasPage(doc, logical) { const s = docSpan(doc); return logical >= s.start && logical <= s.end; }
function sizeMismatch(doc) {
  const base = baseDoc();
  if (!base || doc.id === base.id) return false;
  const a = base.dims[0];
  const b = doc.dims[0];
  if (!a || !b) return false;
  return Math.abs(a.w - b.w) / a.w > 0.02 || Math.abs(a.h - b.h) / a.h > 0.02;
}

let statusTimer = 0;
function setStatus(text, { spinner = false } = {}) {
  els.statusText.textContent = text;
  els.spinner.hidden = !spinner;
  clearTimeout(statusTimer);
  if (spinner) {
    statusTimer = setTimeout(() => { els.spinner.hidden = true; }, 30000);
  }
}
function setBusy(delta) {
  state.busy += delta;
  if (state.busy <= 0) { state.busy = 0; els.spinner.hidden = true; }
  else els.spinner.hidden = false;
}
let toastTimer = 0;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2800);
}
function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
function debounce(fn, ms) {
  let t = 0;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

/* ------------------------------------------------------------------ *
 *  加密 PDF：密码弹窗
 * ------------------------------------------------------------------ */
let pwResolve = null;

function askPassword(name, wrong) {
  if (state.pwOverride != null) return Promise.resolve(String(state.pwOverride));
  return new Promise((resolve) => {
    pwResolve = resolve;
    els.pwName.textContent = name || '';
    els.pwError.hidden = !wrong;
    els.pwInput.value = '';
    els.pwModal.hidden = false;
    setTimeout(() => { try { els.pwInput.focus(); } catch {} }, 40);
  });
}

function closePassword(val) {
  els.pwModal.hidden = true;
  const r = pwResolve;
  pwResolve = null;
  if (r) r(val);
}

/* ------------------------------------------------------------------ *
 *  document loading
 * ------------------------------------------------------------------ */
function pickColor() {
  const used = new Set(state.docs.map((d) => d.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[state.docs.length % COLORS.length];
}

function pdfTask(bytes, password) {
  return pdfjsLib.getDocument({
    // 每次都要重新拷一份：PDF.js 会把 data 转移给 worker，复用同一个视图会被 detach
    data: new Uint8Array(bytes),
    password,
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONT_URL,
    verbosity: 0,
  });
}

/* 打开 PDF：加密文档会弹窗要密码，输错可重试 */
async function openPdf(name, bytes) {
  let password;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await pdfTask(bytes, password).promise;
    } catch (err) {
      if (!err || err.name !== 'PasswordException') throw err;
      if (attempt === 4) throw Object.assign(new Error('密码错误次数过多'), { skipMsg: '密码错误次数过多，已跳过' });
      const entered = await askPassword(name, attempt > 0);
      if (entered == null) throw Object.assign(new Error('cancelled'), { skipMsg: '已取消输入密码，已跳过' });
      password = entered;
    }
  }
  throw new Error('无法打开加密文档');
}

async function addPdfBuffer(name, buffer, size, fileKey) {
  const pdf = await openPdf(name, new Uint8Array(buffer));
  const doc = {
    id: 'd' + (++uidSeq),
    name,
    size: size ?? buffer.byteLength,
    pdf,
    numPages: pdf.numPages,
    color: pickColor(),
    opacity: state.docs.length === 0 ? 1 : 0.5,
    visible: true,
    fileKey: fileKey || null,
    dims: [],
    pane: null,
    shift: 0,
  };
  setStatus(`正在解析页面尺寸 · ${name}`, { spinner: true });
  doc.dims = await readDims(doc);
  state.docs.push(doc);
  if (!state.baseId) state.baseId = doc.id;
  return doc;
}

async function readDims(doc) {
  const n = doc.numPages;
  const dims = new Array(n);
  const first = await doc.pdf.getPage(1);
  const vp = first.getViewport({ scale: 1 });
  const fallback = { w: vp.width, h: vp.height };
  dims[0] = fallback;
  const cap = Math.min(n, 600);
  const BATCH = 16;
  for (let i = 2; i <= cap; i += BATCH) {
    const nums = [];
    for (let k = 0; k < BATCH && i + k <= cap; k++) nums.push(i + k);
    const res = await Promise.all(nums.map(async (nn) => {
      try {
        const p = await doc.pdf.getPage(nn);
        const v = p.getViewport({ scale: 1 });
        return { nn, w: v.width, h: v.height };
      } catch { return { nn, w: fallback.w, h: fallback.h }; }
    }));
    for (const r of res) dims[r.nn - 1] = { w: r.w, h: r.h };
    setStatus(`正在解析页面尺寸 · ${doc.name} ${Math.min(i + BATCH - 1, cap)}/${cap}`, { spinner: true });
  }
  for (let i = cap; i < n; i++) dims[i] = fallback;
  return dims;
}

async function addFiles(files) {
  const pdfs = [...files].filter((f) => f && /\.pdf$/i.test(f.name || ''));
  if (!pdfs.length) { toast('没有找到 PDF 文件'); return; }
  setBusy(1);
  const hadDocs = state.docs.length > 0;
  const added = [];
  const dups = [];
  for (let i = 0; i < pdfs.length; i++) {
    const f = pdfs[i];
    const key = [f.name, f.size, f.lastModified].join('|');
    if (state.docs.some((d) => d.fileKey === key)) { dups.push(f.name); continue; }   // 同一个文件不重复添加
    setStatus(`正在读取 ${i + 1}/${pdfs.length} · ${f.name}`, { spinner: true });
    try {
      const buf = await f.arrayBuffer();
      added.push(await addPdfBuffer(f.name, buf, f.size, key));
    } catch (err) {
      console.error(err);
      toast(err && err.skipMsg ? `${f.name}：${err.skipMsg}` : `无法打开 ${f.name}`);
    }
  }
  setBusy(-1);
  if (added.length || !hadDocs) {
    // 已有文档时追加文件：保留当前浏览页码，不要跳回第 1 页
    if (!hadDocs) state.page = 1;
    renderAll();
  }
  setStatus(`已载入 ${state.docs.length} 个文档`);
  if (dups.length) toast(`${dups.join('、')} 已经载入过，已跳过`);
  else {
    const bad = added.filter(sizeMismatch);
    if (bad.length) toast(`${bad.map((d) => letterOf(d)).join('、')} 与基准的页面尺寸不同，像素差异可能不准，建议用「文字差异」`);
  }
}

async function loadSamples() {
  const names = [
    ['示例 A · 合同终稿.pdf', './samples/A.pdf'],
    ['示例 B · 客户回稿.pdf', './samples/B.pdf'],
    ['示例 C · 法务修订.pdf', './samples/C.pdf'],
  ];
  setBusy(1);
  for (const [label, url] of names) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = await res.arrayBuffer();
      await addPdfBuffer(label, buf, buf.byteLength);
    } catch (err) {
      console.error(err);
      toast('示例文件读取失败');
    }
  }
  setBusy(-1);
  state.page = 1;
  renderAll();
}

/* ------------------------------------------------------------------ *
 *  toolbar / sidebar
 * ------------------------------------------------------------------ */
function updateToolbar() {
  const has = state.docs.length > 0;
  for (const b of els.layoutSeg.querySelectorAll('button')) {
    b.classList.toggle('on', b.dataset.layout === state.layout);
  }
  els.colsSelect.value = String(state.columns);
  els.colsCtrl.style.display = state.layout === 'side' ? '' : 'none';
  els.syncBtn.classList.toggle('on', state.syncScroll);
  els.diffBtn.classList.toggle('on', state.diff);
  els.diffSens.disabled = !state.diff || state.diffMode !== 'pixel';
  els.diffMode.value = state.diffMode;
  els.diffMode.disabled = !state.diff;
  els.zoomMode.value = state.zoomMode;
  els.zoomLabel.textContent = Math.round(state.scale / CSS_UNITS * 100) + '%';
  els.pageTotal.textContent = '/ ' + totalPages();
  els.pageInput.disabled = !has;
  els.pagePrev.disabled = !has;
  els.pageNext.disabled = !has;
  els.zoomIn.disabled = !has;
  els.zoomOut.disabled = !has;

  els.overlayControls.hidden = state.layout !== 'overlay';
  for (const b of els.overlayModeSeg.querySelectorAll('button')) {
    b.classList.toggle('on', b.dataset.mode === state.overlayMode);
  }
  els.colorizeWrap.style.display = state.overlayMode === 'wipe' ? 'none' : '';
  els.wipeDocWrap.hidden = state.overlayMode !== 'wipe';
  els.chkColorize.checked = state.colorize;
  els.wipeDoc.disabled = state.overlayMode !== 'wipe';

  const toolsOn = state.diff && state.docs.length >= 2;
  els.toolsSection.hidden = !toolsOn;
  els.chkDiffOnly.checked = state.diffOnly;
  els.chkPixTol.checked = state.pixTol;
  if (document.activeElement !== els.ignoreTop) els.ignoreTop.value = String(state.ignoreTop);
  if (document.activeElement !== els.ignoreBottom) els.ignoreBottom.value = String(state.ignoreBottom);
  saveSettings();
  renderRail();
  updateSpotLabel();
}

function renderSidebar() {
  els.docCount.textContent = state.docs.length;
  els.docList.innerHTML = '';
  state.docs.forEach((doc) => {
    const row = el('div', 'doc-row');
    row.dataset.id = doc.id;
    if (!doc.visible) row.classList.add('muted');
    if (doc.id === state.baseId) row.classList.add('is-base');

    const color = el('div', 'doc-color');
    color.style.background = doc.color;

    const info = el('div', 'doc-info');

    const nameRow = el('div', 'doc-name-row');
    const letter = el('span', 'doc-letter', letterOf(doc));
    letter.style.color = doc.color;
    const name = el('div', 'doc-name', doc.name);
    name.title = doc.name;
    nameRow.append(letter, name);
    if (doc.id === state.baseId) nameRow.append(el('span', 'pill base', '基准'));

    const sub = el('div', 'doc-sub');
    sub.append(el('span', null, doc.numPages + ' 页'));
    sub.append(el('span', 'dot', '·'));
    sub.append(el('span', null, fmtSize(doc.size)));
    if (doc.id !== state.baseId) {
      sub.append(el('span', 'dot', '·'));
      const shiftWrap = el('span', 'doc-shift');
      shiftWrap.append(document.createTextNode('偏移'));
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'shift-input';
      inp.min = '-500';
      inp.max = '500';
      inp.step = '1';
      inp.value = String(doc.shift || 0);
      if ((doc.shift || 0) !== 0) inp.classList.add('nonzero');
      inp.title = '本文档页码 = 基准页码 + 偏移。例：本文档比基准少了 2 页前置页，就填 -2';
      const commit = () => {
        const v = clamp(Math.round(Number(inp.value) || 0), -500, 500);
        inp.value = String(v);
        if (v === (doc.shift || 0)) return;
        doc.shift = v;
        applyShifts();
      };
      inp.addEventListener('change', commit);
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { commit(); inp.blur(); }
        e.stopPropagation();
      });
      shiftWrap.append(inp);
      sub.append(shiftWrap);
      if (sizeMismatch(doc)) {
        const warn = el('span', 'pill warn', '尺寸≠基准');
        warn.title = '页面大小与基准文档不同，像素差异可能不准，建议用「文字差异」';
        sub.append(warn);
      }
    }

    const actions = el('div', 'doc-actions');
    if (doc.id !== state.baseId) {
      const b = el('button', 'mini', '设为基准');
      b.dataset.act = 'base';
      actions.append(b);
      const al = el('button', 'mini', '自动对齐');
      al.dataset.act = 'align';
      al.title = '按文字相似度自动猜测页码偏移（增删了封面/页面时用）';
      actions.append(al);
    }
    const v = el('button', 'mini', doc.visible ? '隐藏' : '显示');
    v.dataset.act = 'vis';
    actions.append(v);
    const del = el('button', 'mini danger', '移除');
    del.dataset.act = 'del';
    actions.append(del);

    info.append(nameRow, sub, actions);

    if (state.layout === 'overlay') {
      const op = el('div', 'doc-opacity');
      const label = el('span', null, '不透明度');
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '5';
      range.max = '100';
      range.step = '1';
      range.value = String(Math.round(doc.opacity * 100));
      range.dataset.act = 'opacity';
      const val = el('span', null, Math.round(doc.opacity * 100) + '%');
      val.style.minWidth = '26px';
      op.append(label, range, val);
      range.addEventListener('input', () => {
        doc.opacity = Number(range.value) / 100;
        val.textContent = range.value + '%';
        applyOpacity(doc);
      });
      info.append(op);
    }

    row.append(color, info);
    els.docList.appendChild(row);
  });

  els.folderBtn.hidden = !window.showDirectoryPicker;

  const base = baseDoc();
  els.wipeDoc.innerHTML = '';
  const cands = state.docs.filter((d) => d.id !== state.baseId);
  if (!cands.length) {
    els.wipeDoc.append(new Option('（无对比文档）', ''));
  } else {
    if (!cands.some((d) => d.id === state.wipeDocId)) state.wipeDocId = cands[0].id;
    cands.forEach((d) => {
      const opt = new Option(letterOf(d) + ' · ' + d.name, d.id);
      if (d.id === state.wipeDocId) opt.selected = true;
      els.wipeDoc.append(opt);
    });
  }
  void base;
  syncShiftInputs();
}

function applyOpacity(doc) {
  document.querySelectorAll(`.ol-layer[data-id="${doc.id}"]`).forEach((c) => {
    if (state.overlayMode !== 'wipe') c.style.opacity = String(doc.opacity);
  });
}

function syncShiftInputs() {
  for (const row of els.docList.querySelectorAll('.doc-row')) {
    const doc = state.docs.find((d) => d.id === row.dataset.id);
    const inp = row.querySelector('.shift-input');
    if (!doc || !inp) continue;
    const v = String(doc.shift || 0);
    if (inp.value !== v) inp.value = v;
    inp.classList.toggle('nonzero', (doc.shift || 0) !== 0);
  }
}

/* ------------------------------------------------------------------ *
 *  scale
 * ------------------------------------------------------------------ */
function availBox() {
  const isOverlay = state.layout === 'overlay';
  if (isOverlay) {
    const w = els.stage.clientWidth - 22 - 36 - 12;
    const h = els.stage.clientHeight - 22 - 36 - 34;
    return { w: Math.max(100, w), h: Math.max(100, h) };
  }
  const d = visibleDocs()[0];
  const pane = d && d.pane;
  if (!pane) return { w: 600, h: 800 };
  return {
    w: Math.max(100, pane.scroll.clientWidth - 2 * PAD_X),
    h: Math.max(100, pane.scroll.clientHeight - PAD_TOP - PAD_BOTTOM),
  };
}

function computeScale() {
  const docs = visibleDocs();
  let maxW = 1, maxH = 1;
  if (state.layout === 'overlay') {
    const page = state.page;
    for (const d of docs) {
      if (!hasPage(d, page)) continue;
      const dim = dimOf(d, page);
      if (dim) { maxW = Math.max(maxW, dim.w); maxH = Math.max(maxH, dim.h); }
    }
  } else {
    for (const d of docs) {
      for (const dim of d.dims) { maxW = Math.max(maxW, dim.w); maxH = Math.max(maxH, dim.h); }
    }
  }
  const box = availBox();
  if (state.zoomMode === 'fit-width') state.scale = clamp(box.w / maxW, 0.08, 8);
  else if (state.zoomMode === 'fit-page') state.scale = clamp(Math.min(box.w / maxW, box.h / maxH), 0.08, 8);
  else state.scale = state.customScale;
}

/* ------------------------------------------------------------------ *
 *  rendering: single page
 * ------------------------------------------------------------------ */
function outDpr(cssW, cssH) {
  let dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  while (dpr > 0.6 && cssW * dpr * cssH * dpr > MAX_CANVAS_PIXELS) dpr *= 0.85;
  return dpr;
}

async function renderPageCanvas(doc, pageNum, scale, opts = {}) {
  const page = await doc.pdf.getPage(pageNum);
  let dpr = opts.dpr ?? outDpr(pageDim(doc, pageNum)?.w * scale || 600, pageDim(doc, pageNum)?.h * scale || 800);
  if (opts.maxPixels) {
    const cssW = (pageDim(doc, pageNum)?.w || 600) * scale;
    const cssH = (pageDim(doc, pageNum)?.h || 800) * scale;
    dpr = Math.min(dpr, Math.sqrt(opts.maxPixels / Math.max(1, cssW * cssH)));
  }
  const vp = page.getViewport({ scale: scale * dpr });
  const canvas = makeCanvas(vp.width, vp.height);
  canvas.style.width = Math.round(vp.width / dpr) + 'px';
  canvas.style.height = Math.round(vp.height / dpr) + 'px';
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return { canvas, cssW: vp.width / dpr, cssH: vp.height / dpr };
}

/* ------------------------------------------------------------------ *
 *  layout: side by side
 * ------------------------------------------------------------------ */
function emptyState(opts = {}) {
  const wrap = el('div', 'empty');
  const icon = el('div', 'empty-icon', '▤');
  const title = el('h2', null, opts.title || '把要对比的 PDF 拖进来');
  const sub = el('p');
  sub.innerHTML = (opts.sub || '支持一次拖入多个文件，也可以直接拖整个文件夹<br>第一个文档会自动作为基准 A，其余文档与它对比');
  wrap.append(icon, title, sub);

  const actions = el('div', 'empty-actions');
  if (opts.showAll) {
    const all = el('button', 'btn primary', '显示全部文档');
    all.id = 'empty-show-all';
    actions.append(all);
  } else {
    const open = el('button', 'btn primary', '选择 PDF 文件');
    open.id = 'empty-open';
    const sample = el('button', 'btn ghost', '载入示例');
    sample.id = 'empty-sample';
    actions.append(open, sample);
  }
  wrap.append(actions);

  if (!opts.showAll) {
    const modes = el('div', 'empty-modes');
    const items = [
      ['并排对比', '多栏同页并排，滚动与页码自动同步，适合 A/B、A/C、A/D 逐栏检查'],
      ['叠加对比', '多份文档整页重合，调不透明度看位移；或用擦洗滑杆左右分开看'],
      ['差异高亮', '自动计算与基准文档不一致的像素区域，标红提示'],
    ];
    for (const [t, d] of items) {
      const m = el('div', 'empty-mode');
      m.append(el('div', 't', t), el('div', 'd', d));
      modes.append(m);
    }
    wrap.append(modes);
  }
  return wrap;
}

function buildPane(doc) {
  const root = el('div', 'pane');
  root.dataset.id = doc.id;

  const head = el('div', 'pane-head');
  const dot = el('span', 'pane-dot');
  dot.style.background = doc.color;
  const name = el('span', 'pane-name', doc.name);
  name.title = doc.name;
  const tag = el('span', 'pane-tag');
  if (doc.id === state.baseId) { tag.classList.add('base'); tag.textContent = '基准 ' + letterOf(doc); }
  else tag.textContent = letterOf(doc);
  const counter = el('span', 'pane-counter', '1 / ' + doc.numPages);
  head.append(dot, name, tag, counter);

  const scroll = el('div', 'pane-scroll');
  const pages = el('div', 'pages');
  scroll.appendChild(pages);
  root.append(head, scroll);

  const pane = {
    el: root, head, scroll, pages, counter,
    slots: [], tops: [], heights: [], offsetY: 0,
    inflight: 0, gen: '', suppressUntil: 0, pending: false,
  };
  doc.pane = pane;
  scroll.addEventListener('scroll', () => onPaneScroll(doc), { passive: true });
  return root;
}

function fillPane(doc) {
  const pane = doc.pane;
  if (!pane) return;
  const pagesEl = pane.pages;
  pagesEl.innerHTML = '';
  pane.slots = [];
  pane.tops = [];
  pane.heights = [];
  const scale = state.scale;
  let top = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    const dim = pageDim(doc, n) || { w: 595, h: 842 };
    const w = Math.max(1, Math.round(dim.w * scale));
    const h = Math.max(1, Math.round(dim.h * scale));
    const slot = el('div', 'page-slot');
    slot.style.width = w + 'px';
    slot.style.height = h + 'px';
    slot.dataset.page = String(n);
    slot.append(el('div', 'page-ph', '第 ' + n + ' 页'));
    pagesEl.appendChild(slot);
    pane.slots[n] = slot;
    pane.tops[n] = top;
    pane.heights[n] = h;
    top += h + PAGE_GAP;
  }
  pane.gen = String(state.renderToken) + '|' + scale.toFixed(4);
  pane.inflight = 0;
}

function measurePaneOffset(doc) {
  const pane = doc.pane;
  if (!pane) return;
  const sr = pane.scroll.getBoundingClientRect();
  const pr = pane.pages.getBoundingClientRect();
  pane.offsetY = pr.top - sr.top + pane.scroll.scrollTop;
}

function buildSide(anchor) {
  els.stage.innerHTML = '';
  const docs = visibleDocs();
  if (!docs.length) {
    els.stage.appendChild(emptyState({ showAll: true, title: '所有文档都被隐藏了' }));
    return;
  }
  const wrap = el('div', 'panes');
  const cols = state.columns || clamp(docs.length, 1, 4);
  wrap.style.setProperty('--cols', cols);
  const panes = [];
  for (const doc of docs) {
    const p = buildPane(doc);
    wrap.appendChild(p);
    panes.push(doc);
  }
  els.stage.appendChild(wrap);
  computeScale();
  for (const doc of docs) fillPane(doc);
  for (const doc of docs) measurePaneOffset(doc);

  raf(() => {
    if (anchor) {
      for (const doc of docs) scrollPaneTo(doc, anchor.page, anchor.frac);
    } else {
      for (const doc of docs) scrollPaneTo(doc, state.page, 0);
    }
    for (const doc of docs) refreshPane(doc);
    updatePageIndicator();
    applyPageBadges();
  });
}

function pageAndFrac(doc) {
  const pane = doc.pane;
  if (!pane) return { page: 1, phys: 1, frac: 0 };
  const y = pane.scroll.scrollTop;
  let phys = 1;
  for (let n = 1; n <= doc.numPages; n++) {
    if (pane.offsetY + pane.tops[n] <= y + 2) phys = n; else break;
  }
  const top = pane.offsetY + pane.tops[phys];
  const h = pane.heights[phys] || 1;
  return { page: phys - (doc.shift || 0), phys, frac: clamp((y - top) / h, 0, 1) };
}

function scrollPaneTo(doc, logical, frac) {
  const pane = doc.pane;
  if (!pane) return;
  const max = Math.max(0, pane.scroll.scrollHeight - pane.scroll.clientHeight);
  const span = docSpan(doc);
  let target;
  if (logical > span.end) target = max;
  else if (logical < span.start) target = 0;
  else {
    const n = clamp(logical + (doc.shift || 0), 1, doc.numPages);
    target = pane.offsetY + pane.tops[n] + frac * pane.heights[n];
  }
  const t = clamp(Math.round(target), 0, max);
  if (Math.abs(pane.scroll.scrollTop - t) > 1) {
    pane.suppressUntil = performance.now() + 220;
    pane.scroll.scrollTop = t;
  }
}

function syncFrom(doc, logical, frac) {
  for (const other of visibleDocs()) {
    if (other === doc || !other.pane) continue;
    const p = other.pane;
    const denom = p.scroll.scrollHeight - p.scroll.clientHeight;
    if (denom <= 1) continue;
    const span = docSpan(other);
    let target;
    if (logical > span.end) target = denom;
    else if (logical < span.start) target = 0;
    else {
      const n = clamp(logical + (other.shift || 0), 1, other.numPages);
      target = p.offsetY + p.tops[n] + frac * p.heights[n];
    }
    const t = clamp(Math.round(target), 0, denom);
    if (Math.abs(p.scroll.scrollTop - t) > 1) {
      p.suppressUntil = performance.now() + 240;
      p.scroll.scrollTop = t;
    }
    p.counter.textContent = physOf(other, logical) + ' / ' + other.numPages;
  }
}

function onPaneScroll(doc) {
  const pane = doc.pane;
  if (!pane || pane.pending) return;
  pane.pending = true;
  raf(() => {
    pane.pending = false;
    if (!pane.el.isConnected) return;
    refreshPane(doc);

    if (performance.now() < pane.suppressUntil) return;
    state.spotIdx = null;
    const cur = pageAndFrac(doc);
    pane.counter.textContent = cur.phys + ' / ' + doc.numPages;
    state.driverId = doc.id;
    state.page = cur.page;
    updatePageIndicator();
    if (state.syncScroll) syncFrom(doc, cur.page, cur.frac);
  });
}

/* visibility driven render / release */
function refreshPane(doc) {
  const pane = doc.pane;
  if (!pane || !pane.el.isConnected) return;
  const st = pane.scroll;
  const y0 = st.scrollTop - st.clientHeight * 0.6;
  const y1 = st.scrollTop + st.clientHeight * 1.6;
  const far0 = st.scrollTop - st.clientHeight * 3;
  const far1 = st.scrollTop + st.clientHeight * 4;
  for (let n = 1; n <= doc.numPages; n++) {
    const slot = pane.slots[n];
    if (!slot) continue;
    const top = pane.offsetY + pane.tops[n];
    const h = pane.heights[n];
    if (top + h > y0 && top < y1) {
      if (slot.dataset.rendered !== pane.gen) ensurePageRender(doc, n);
    } else if (top + h < far0 || top > far1) {
      if (slot.dataset.rendered === pane.gen) releaseSlot(slot);
    }
  }
}

function releaseSlot(slot) {
  slot.querySelectorAll('canvas').forEach((c) => c.remove());
  delete slot.dataset.rendered;
  delete slot.dataset.pending;
}

async function ensurePageRender(doc, n) {
  const pane = doc.pane;
  if (!pane) return;
  const slot = pane.slots[n];
  if (!slot) return;
  const gen = pane.gen;
  if (slot.dataset.rendered === gen) return;
  if (slot.dataset.pending === gen) return;
  if (pane.inflight >= 3) return;
  slot.dataset.pending = gen;
  pane.inflight++;
  try {
    const { canvas } = await renderPageCanvas(doc, n, state.scale);
    if (!pane.el.isConnected || pane.gen !== gen) return;
    const old = slot.querySelectorAll('canvas');
    old.forEach((c) => c.remove());
    canvas.classList.add('page-canvas');
    slot.appendChild(canvas);
    slot.dataset.rendered = gen;
    delete slot.dataset.pending;
    if (state.diff && doc.id !== state.baseId) scheduleDiff(doc, n, slot, gen);
  } catch (err) {
    console.error('render failed', doc.name, n, err);
    delete slot.dataset.pending;
  } finally {
    pane.inflight--;
    if (pane.inflight === 0) raf(() => { if (pane.el.isConnected) refreshPane(doc); });
  }
}

/* ------------------------------------------------------------------ *
 *  diff
 * ------------------------------------------------------------------ *
 *  两种模式：
 *   - text  ：按「文本行」做 LCS 对齐，只把新增/改动的行标红（对“整段位移”免疫）
 *   - pixel ：按像素块比较，连图片、版式位移一起标红
 */
const rasterLRU = new Map();
const RASTER_MAX = 8;
/* 文字模式下的「图形兜底」阈值：低分辨率（约 520px）比对里超过这么多像素才算真的有图形差异 */
const GRAPHIC_MIN_HOT = 30;
const diffCache = new Map();
const rawTextCache = new Map();
const RAW_TEXT_MAX = 400;

/* 以 scale=1 抽取文本片段（几何与文字都缓存），不同缩放级别共用 */
async function getRawLines(doc, pageNum) {
  const key = doc.id + '|' + pageNum;
  const hit = rawTextCache.get(key);
  if (hit) {
    rawTextCache.delete(key);
    rawTextCache.set(key, hit);
    return hit;
  }

  const page = await doc.pdf.getPage(pageNum);
  const tc = await page.getTextContent();
  const vp = page.getViewport({ scale: 1 });
  const segs = [];
  let cur = null;
  const flush = () => { if (cur && normalizeLine(cur.text)) segs.push(cur); cur = null; };

  for (const item of tc.items) {
    if (!item.str || !item.str.trim()) continue;
    const m = pdfjsLib.Util.transform(vp.transform, item.transform);
    const fh = Math.hypot(m[2], m[3]) || (item.height || 10);
    if (!isFinite(fh) || fh <= 0) continue;
    const x = m[4];
    const y = m[5];
    const w = Math.max(1, Math.abs(item.width || 0));
    const top = y - fh * 0.84;

    if (cur && Math.abs(cur.top - top) <= fh * 0.55 && (x - cur.x1) <= fh * 1.35) {
      // 同一行且水平方向相邻：合并成一个片段
      cur.text += item.str;
      cur.x1 = Math.max(cur.x1, x + w);
      cur.top = Math.min(cur.top, top);
      cur.h = Math.max(cur.h, fh);
    } else {
      flush();
      cur = { text: item.str, x0: x, x1: x + w, top, h: fh };
    }
  }
  flush();

  const out = segs.map((l) => ({
    text: normalizeLine(l.text),
    x: l.x0, y: l.top, w: Math.max(2, l.x1 - l.x0), h: Math.max(4, l.h * 0.98),
  }));
  rawTextCache.set(key, out);
  while (rawTextCache.size > RAW_TEXT_MAX) rawTextCache.delete(rawTextCache.keys().next().value);
  return out;
}

/* 取用于比对的文本片段：去掉「忽略页眉 / 页脚」区域里的内容（页码、日期、水印等常见误报源） */
async function getDiffLines(doc, pageNum) {
  const raw = await getRawLines(doc, pageNum);
  const t = state.ignoreTop;
  const b = state.ignoreBottom;
  if (!t && !b) return raw;
  const ph = (pageDim(doc, pageNum) || {}).h || 842;
  return raw.filter((l) => {
    const cy = l.y + l.h / 2;
    return cy >= ph * t / 100 && cy <= ph * (1 - b / 100);
  });
}

async function getTextLines(doc, pageNum, scale) {
  const raw = await getDiffLines(doc, pageNum);
  return raw.map((l) => ({
    text: l.text,
    x: l.x * scale, y: l.y * scale, w: l.w * scale, h: l.h * scale,
  }));
}
const diffQueue = [];
let diffRunning = false;

async function renderRaster(doc, pageNum, scale) {
  const key = doc.id + '|' + pageNum + '|' + scale.toFixed(4);
  if (rasterLRU.has(key)) {
    const v = rasterLRU.get(key);
    rasterLRU.delete(key);
    rasterLRU.set(key, v);
    return v;
  }
  const page = await doc.pdf.getPage(pageNum);
  const vp = page.getViewport({ scale });
  const canvas = makeCanvas(vp.width, vp.height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const rec = { canvas, width: canvas.width, height: canvas.height };
  rasterLRU.set(key, rec);
  while (rasterLRU.size > RASTER_MAX) rasterLRU.delete(rasterLRU.keys().next().value);
  return rec;
}

/* 自动对齐：在 ±2px 范围内找一个整体平移，让 B 和 A 最贴合（修正扫描/导出造成的整页错位），
   只平移、不模糊，所以局部的真实改动（改一个数字）不会被抹掉 */
function alignShift(w, h, dataA, dataB, maxShift = 2) {
  const step = 2;
  let best = { dx: 0, dy: 0, score: Infinity };
  for (let dy = -maxShift; dy <= maxShift; dy++) {
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      let score = 0;
      for (let y = maxShift; y < h - maxShift; y += step) {
        for (let x = maxShift; x < w - maxShift; x += step) {
          const ia = (y * w + x) * 4 + 1;
          const ib = ((y + dy) * w + (x + dx)) * 4 + 1;
          const d = dataA[ia] - dataB[ib];
          score += d < 0 ? -d : d;
        }
      }
      // 平局时偏向不平移
      if (score < best.score - 1 || (score <= best.score + 1 && dx === 0 && dy === 0)) best = { dx, dy, score };
    }
  }
  if (!best.dx && !best.dy) return dataB;
  const out = new Uint8ClampedArray(dataB.length).fill(255);
  for (let y = 0; y < h; y++) {
    const sy = y + best.dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x + best.dx;
      if (sx < 0 || sx >= w) continue;
      const o = (y * w + x) * 4;
      const i = (sy * w + sx) * 4;
      out[o] = dataB[i]; out[o + 1] = dataB[i + 1]; out[o + 2] = dataB[i + 2]; out[o + 3] = 255;
    }
  }
  return out;
}

function computeMask(w, h, dataA, dataBIn, sensRaw) {
  const sens = clamp((Number(sensRaw) - 1) / 9, 0, 1);   // 1..10 -> 0..1
  const block = 4;
  const bw = Math.ceil(w / block);
  const bh = Math.ceil(h / block);
  const img = new ImageData(bw, bh);
  const out = img.data;
  const pixCut = 8 + Math.round((1 - sens) * 56);
  const ratioNeed = 0.05 + (1 - sens) * 0.22;
  const dataB = state.pixTol ? alignShift(w, h, dataA, dataBIn) : dataBIn;
  const ignY0 = h * state.ignoreTop / 100;
  const ignY1 = h * (1 - state.ignoreBottom / 100);
  for (let by = 0; by < bh; by++) {
    const y0 = by * block;
    const y1 = Math.min(h, y0 + block);
    if (y0 < ignY0 || y1 > ignY1) continue;           // 忽略区域
    for (let bx = 0; bx < bw; bx++) {
      const x0 = bx * block;
      const x1 = Math.min(w, x0 + block);
      let hot = 0;
      let total = 0;
      for (let y = y0; y < y1; y++) {
        let idx = (y * w + x0) * 4;
        for (let x = x0; x < x1; x++, idx += 4) {
          const dr = dataA[idx] - dataB[idx];
          const dg = dataA[idx + 1] - dataB[idx + 1];
          const db = dataA[idx + 2] - dataB[idx + 2];
          const d = Math.max(dr < 0 ? -dr : dr, dg < 0 ? -dg : dg, db < 0 ? -db : db);
          total++;
          if (d > pixCut) hot++;
        }
      }
      if (hot >= 2 && total > 0 && hot / total >= ratioNeed) {
        const o = (by * bw + bx) * 4;
        out[o] = 255;
        out[o + 1] = 45;
        out[o + 2] = 85;
        out[o + 3] = 255;
      }
    }
  }
  return img;
}

async function buildPixelOverlay(base, cand, basePage, candPage, cssW, cssH, sens) {
  const longEdge = 1100;
  const s = Math.min(1, longEdge / Math.max(cssW, cssH, 1));
  let A, B;
  try {
    [A, B] = await Promise.all([
      renderRaster(base, basePage, s),
      renderRaster(cand, candPage, s),
    ]);
  } catch (err) {
    console.warn('diff raster failed', err);
    return null;
  }
  if (!A || !B) return null;
  const w = Math.max(A.width, B.width);
  const h = Math.max(A.height, B.height);
  const ca = makeCanvas(w, h);
  const cb = makeCanvas(w, h);
  const actx = ca.getContext('2d', { willReadFrequently: true });
  const bctx = cb.getContext('2d', { willReadFrequently: true });
  actx.fillStyle = '#fff'; actx.fillRect(0, 0, w, h);
  bctx.fillStyle = '#fff'; bctx.fillRect(0, 0, w, h);
  actx.drawImage(A.canvas, 0, 0);
  bctx.drawImage(B.canvas, 0, 0);
  const dataA = actx.getImageData(0, 0, w, h).data;
  const dataB = bctx.getImageData(0, 0, w, h).data;
  const img = computeMask(w, h, dataA, dataB, sens);
  const mask = makeCanvas(img.width, img.height);
  mask.getContext('2d').putImageData(img, 0, 0);
  return mask;
}

/* NFKC：部分 PDF 会把汉字写成康熙部首/兼容字符（⼈、⾦），不同来源的同一段文字才能对得上 */
function normalizeLine(s) { return s.normalize('NFKC').replace(/\s+/g, ' ').trim(); }

/* LCS 对齐：返回两侧各自的匹配下标集合 */
function lcsPair(a, b) {
  const n = a.length;
  const m = b.length;
  const ma = new Set();
  const mb = new Set();
  if (!n || !m) return [ma, mb];
  if (n * m > 400000) {
    // 超大页面：退化为顺序匹配，避免卡顿
    let j = 0;
    for (let i = 0; i < n; i++) {
      for (let k = j; k < m; k++) {
        if (a[i] === b[k]) { ma.add(i); mb.add(k); j = k + 1; break; }
      }
    }
    return [ma, mb];
  }
  const stride = m + 1;
  const dp = new Uint16Array((n + 1) * stride);
  for (let i = 1; i <= n; i++) {
    const ai = a[i - 1];
    for (let j = 1; j <= m; j++) {
      dp[i * stride + j] = ai === b[j - 1]
        ? dp[(i - 1) * stride + j - 1] + 1
        : Math.max(dp[(i - 1) * stride + j], dp[i * stride + j - 1]);
    }
  }
  let i = n, j = m;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1] && dp[i * stride + j] === dp[(i - 1) * stride + j - 1] + 1) {
      ma.add(i - 1); mb.add(j - 1); i--; j--;
    } else if (dp[(i - 1) * stride + j] >= dp[i * stride + j - 1]) i--;
    else j--;
  }
  return [ma, mb];
}

/* 兼容旧调用：只取「候选文档」一侧的匹配集合 */
function lcsMatched(a, b) { return lcsPair(a, b)[1]; }

function roundedBox(ctx, x, y, w, h, r) {
  if (ctx.roundRect) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

async function buildTextOverlay(base, cand, basePage, candPage, cssW, cssH, scale) {
  const [bl, cl] = await Promise.all([
    getTextLines(base, basePage, scale).catch(() => []),
    getTextLines(cand, candPage, scale).catch(() => []),
  ]);
  if (bl.length < 2 || cl.length < 2) return null;   // 任一侧缺少文本层 -> 交给像素模式（与 scanOnePage 一致）

  const matched = lcsMatched(bl.map((l) => l.text), cl.map((l) => l.text));
  const baseTextSet = new Set(bl.map((l) => l.text));
  const changed = [];
  for (let i = 0; i < cl.length; i++) {
    if (matched.has(i)) continue;
    if (baseTextSet.has(cl[i].text)) continue;   // 同一句话只是换了位置
    changed.push(cl[i]);
  }
  if (!changed.length) {
    const blank = makeCanvas(1, 1);
    blank._empty = true;
    return blank;
  }

  const dpr = 1;
  const canvas = makeCanvas(cssW * dpr, cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(255, 45, 85, 0.16)';
  ctx.strokeStyle = 'rgba(243, 24, 68, 0.62)';
  ctx.lineWidth = 1;
  for (const l of changed) {
    const pad = 2;
    roundedBox(ctx, l.x - pad, l.y - pad, l.w + pad * 2, l.h + pad * 2, 2.5);
    ctx.fill();
    ctx.stroke();
  }
  return canvas;
}

async function buildDiffOverlay(base, cand, basePage, candPage, cssW, cssH, mode, sens, scale) {
  const key = base.id + '>' + cand.id + '|' + basePage + '>' + candPage + '|' +
    Math.round(cssW) + 'x' + Math.round(cssH) + '|' + mode + (mode === 'pixel' ? '|' + sens : '') +
    '|t' + (state.pixTol ? 1 : 0) + '|i' + state.ignoreTop + '-' + state.ignoreBottom;
  if (diffCache.has(key)) return diffCache.get(key);

  let canvas = null;
  if (mode === 'text') {
    canvas = await buildTextOverlay(base, cand, basePage, candPage, cssW, cssH, scale);
    if (!canvas || canvas._empty) {
      // 文字没差异：再确认一下图形有没有变（与扫描时的判断保持一致）
      const probe = await graphicProbe(base, cand, basePage, candPage);
      if (probe) {
        canvas = await buildPixelOverlay(base, cand, basePage, candPage, cssW, cssH, sens);
      } else if (!canvas) {
        canvas = makeCanvas(1, 1);
        canvas._empty = true;
      }
    }
  } else {
    canvas = await buildPixelOverlay(base, cand, basePage, candPage, cssW, cssH, sens);
  }
  if (canvas) {
    diffCache.set(key, canvas);
    while (diffCache.size > 30) diffCache.delete(diffCache.keys().next().value);
  }
  return canvas;
}

function scheduleDiff(doc, n, slot, gen) {
  diffQueue.push({ doc, n, slot, gen });
  pumpDiff();
}

function placeDiffLayer(slot, canvas) {
  slot.querySelectorAll('.diff-layer').forEach((c) => c.remove());
  if (!canvas) return;
  if (canvas._empty) return;
  const layer = makeCanvas(canvas.width, canvas.height);
  layer.getContext('2d').drawImage(canvas, 0, 0);
  layer.classList.add('diff-layer');
  slot.appendChild(layer);
}

async function pumpDiff() {
  if (diffRunning) return;
  diffRunning = true;
  try {
    while (diffQueue.length) {
      const job = diffQueue.shift();
      const { doc, n, slot, gen } = job;
      if (!slot.isConnected || slot.dataset.rendered !== gen) continue;
      const base = baseDoc();
      if (!base || base.id === doc.id) continue;
      const dim = pageDim(doc, n);
      if (!dim) continue;
      const cssW = Math.round(dim.w * state.scale);
      const cssH = Math.round(dim.h * state.scale);
      const logical = n - (doc.shift || 0);
      if (!hasPage(base, logical)) { placeDiffLayer(slot, null); continue; }   // 基准没有这一页：新增页，由角标提示
      const bp = physOf(base, logical);
      try {
        const canvas = await buildDiffOverlay(base, doc, bp, n, cssW, cssH,
          state.diffMode, state.diffSens, state.scale);
        if (!slot.isConnected || slot.dataset.rendered !== gen) continue;
        placeDiffLayer(slot, canvas);
      } catch (err) { console.warn('diff failed', err); }
    }
  } finally {
    diffRunning = false;
  }
}

function clearDiffLayers() {
  document.querySelectorAll('.diff-layer').forEach((c) => c.remove());
}

/* ------------------------------------------------------------------ *
 *  差异页索引：逐页扫描「有没有差异」
 *  供三处使用：右侧刻度条、上一处/下一处差异、导出差异报告
 * ------------------------------------------------------------------ */
const diffIndex = new Map();      // `${candId}|${logical}` -> { added, removed, hot, kind }
let scanRunId = 0;
let scanDone = 0;
let scanTotal = 0;
let scanFresh = false;
let scanJob = null;

const scanKey = (candId, logical) => candId + '|' + logical;

function hasDiffRec(rec) {
  if (!rec) return false;
  if (rec.pageStatus) return true;
  return (rec.added || 0) + (rec.removed || 0) > 0 || (rec.hot || 0) >= 2;
}

function invalidateScan() {
  diffIndex.clear();
  scanRunId++;
  scanFresh = false;
  state.scanning = false;
  state.spotIdx = null;
  renderScanSummary();
  renderRail();
}

function visibleCands() {
  const base = baseDoc();
  if (!base) return [];
  return visibleDocs().filter((d) => d.id !== base.id);
}

function pageHasDiffWith(cands, logical) {
  for (const d of cands) {
    if (hasDiffRec(diffIndex.get(scanKey(d.id, logical)))) return true;
  }
  return false;
}

function pageHasDiff(logical) {
  return pageHasDiffWith(visibleCands(), logical);
}

/* 这一页的差异来自文字改动、图形（图片/版式）改动，还是整页新增/删除 */
function pageDiffKind(logical) {
  let graphic = false;
  let page = false;
  for (const d of visibleCands()) {
    const rec = diffIndex.get(scanKey(d.id, logical));
    if (!rec) continue;
    if ((rec.added || 0) + (rec.removed || 0) > 0) return 'text';
    if (rec.pageStatus) page = true;
    if (rec.graphicOnly) graphic = true;
  }
  return page ? 'page' : graphic ? 'graphic' : '';
}

/* 整页状态：给定逻辑页上，哪些对比文档「新增了这一页」、哪些「删掉了这一页」 */
function pageStatusDocs(logical) {
  const added = [];
  const removed = [];
  for (const d of visibleCands()) {
    const rec = diffIndex.get(scanKey(d.id, logical));
    if (!rec || !rec.pageStatus) continue;
    (rec.pageStatus === 'added' ? added : removed).push(d);
  }
  return { added, removed };
}

function pageStatusLabel(L) {
  const { added, removed } = pageStatusDocs(L);
  const parts = [];
  if (added.length) parts.push(added.map((d) => letterOf(d)).join('、') + ' 新增了这一页');
  if (removed.length) parts.push(removed.map((d) => letterOf(d)).join('、') + ' 删掉了这一页');
  return ' · ' + parts.join('；');
}

/* 在并排的页面槽上打「新增页 / 对方已删除」角标 */
function applyPageBadges() {
  if (state.layout !== 'side') return;
  const on = railVisible();
  for (const doc of visibleDocs()) {
    const pane = doc.pane;
    if (!pane || !pane.el.isConnected) continue;
    const isBase = doc.id === state.baseId;
    for (let n = 1; n <= doc.numPages; n++) {
      const slot = pane.slots[n];
      if (!slot) continue;
      const logical = n - (doc.shift || 0);
      let text = '';
      let cls = '';
      if (on) {
        if (isBase) {
          const { removed } = pageStatusDocs(logical);
          if (removed.length) { text = removed.map((d) => letterOf(d)).join('、') + ' 已删除此页'; cls = 'removed'; }
        } else {
          const rec = diffIndex.get(scanKey(doc.id, logical));
          if (rec && rec.pageStatus === 'added') { text = '新增页（基准没有此页）'; cls = 'added'; }
        }
      }
      const cur = slot.querySelector(':scope > .page-badge');
      if (!text) { if (cur) cur.remove(); continue; }
      if (cur && cur.dataset.t === text) continue;
      if (cur) cur.remove();
      const b = el('div', 'page-badge ' + cls, text);
      b.dataset.t = text;
      slot.appendChild(b);
    }
  }
}

function pageDiffWeight(logical) {
  let n = 0, hot = 0;
  for (const d of visibleCands()) {
    const rec = diffIndex.get(scanKey(d.id, logical));
    if (!rec) continue;
    n += (rec.added || 0) + (rec.removed || 0);
    hot += rec.hot || 0;
    if (rec.pageStatus) hot += 2;
  }
  return n || (hot >= 2 ? 1 : 0);
}

function pageScanned(logical) {
  for (const d of visibleCands()) {
    if (!diffIndex.has(scanKey(d.id, logical))) return false;
  }
  return true;
}

/* 文本片段级差异：返回新增 / 删除的文本片段（对整段位移免疫） */
function segmentDiff(bl, cl) {
  const a = bl.map((l) => l.text);
  const b = cl.map((l) => l.text);
  const [ma, mb] = lcsPair(a, b);
  const aSet = new Set(a);
  const bSet = new Set(b);
  const added = [];
  const addedItems = [];
  for (let i = 0; i < b.length; i++) {
    if (!mb.has(i) && !aSet.has(b[i])) { added.push(b[i]); addedItems.push(cl[i]); }
  }
  const removed = [];
  const removedItems = [];
  for (let i = 0; i < a.length; i++) {
    if (!ma.has(i) && !bSet.has(a[i])) { removed.push(a[i]); removedItems.push(bl[i]); }
  }
  return { added, removed, addedItems, removedItems };
}

/* 小尺寸光栅：不进 rasterLRU，避免把正在显示的页挤出去 */
async function smallRaster(doc, pageNum) {
  const page = await doc.pdf.getPage(pageNum);
  const v0 = page.getViewport({ scale: 1 });
  const s = Math.min(1, 520 / Math.max(v0.width, v0.height, 1));
  const vp = page.getViewport({ scale: s });
  const canvas = makeCanvas(vp.width, vp.height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return { canvas, w: canvas.width, h: canvas.height, scale: s };
}

/* 把差异遮罩按行切成若干「差异带」，用于逐处跳转 */
function maskBands(mask) {
  const rows = [];
  for (let y = 0; y < mask.height; y++) {
    let any = false;
    for (let x = 0; x < mask.width; x++) {
      if (mask.data[(y * mask.width + x) * 4 + 3]) { any = true; break; }
    }
    rows.push(any);
  }
  const bands = [];
  let start = -1;
  for (let y = 0; y <= rows.length; y++) {
    const on = y < rows.length && rows[y];
    if (on && start < 0) start = y;
    else if (!on && start >= 0) { bands.push([start, y - 1]); start = -1; }
  }
  const merged = [];
  for (const b of bands) {
    const last = merged[merged.length - 1];
    if (last && b[0] - last[1] <= 3) last[1] = b[1];
    else merged.push([b[0], b[1]]);
  }
  const spots = [];
  for (const b of merged) {
    if (spots.length >= 6) break;
    spots.push(clamp((b[0] + b[1] + 1) / 2 / mask.height, 0, 1));
  }
  return spots;
}

async function pixelPageInfo(base, cand, bp, cp) {
  const [A, B] = await Promise.all([smallRaster(base, bp), smallRaster(cand, cp)]);
  const w = Math.max(A.w, B.w);
  const h = Math.max(A.h, B.h);
  const ca = makeCanvas(w, h);
  const cb = makeCanvas(w, h);
  const ac = ca.getContext('2d', { willReadFrequently: true });
  const bc = cb.getContext('2d', { willReadFrequently: true });
  ac.fillStyle = '#fff'; ac.fillRect(0, 0, w, h);
  bc.fillStyle = '#fff'; bc.fillRect(0, 0, w, h);
  ac.drawImage(A.canvas, 0, 0);
  bc.drawImage(B.canvas, 0, 0);
  const mask = computeMask(w, h,
    ac.getImageData(0, 0, w, h).data, bc.getImageData(0, 0, w, h).data, state.diffSens);
  let hot = 0;
  for (let i = 3; i < mask.data.length; i += 4) if (mask.data[i] > 0) hot++;
  return { hot, spots: hot >= 2 ? maskBands(mask) : [] };
}

/* 低分辨率快速判断「这页图形有没有变」，用于文字模式的兜底 */
async function graphicProbe(base, cand, bp, cp) {
  try {
    const info = await pixelPageInfo(base, cand, bp, cp);
    return info && info.hot >= GRAPHIC_MIN_HOT ? info : null;
  } catch (err) {
    return null;
  }
}

async function scanOnePage(base, cand, logical) {
  const baseHas = hasPage(base, logical);
  const candHas = hasPage(cand, logical);
  if (baseHas !== candHas) {
    // 一边根本没有这一页：整页新增 / 删除，不再拿「最近的页」硬比
    return { added: 0, removed: 0, hot: 0, kind: 'page', pageStatus: candHas ? 'added' : 'removed', spots: [0.02] };
  }
  if (!baseHas) return { added: 0, removed: 0, hot: 0, kind: 'none', spots: [] };
  const bp = physOf(base, logical);
  const cp = physOf(cand, logical);
  let textRec = null;
  if (state.diffMode === 'text') {
    try {
      const [bl, cl] = await Promise.all([getDiffLines(base, bp), getDiffLines(cand, cp)]);
      if (bl.length >= 2 && cl.length >= 2) {
        const d = segmentDiff(bl, cl);
        const hc = (pageDim(cand, cp) || {}).h || 842;
        const hb = (pageDim(base, bp) || {}).h || 842;
        const raw = [];
        for (const it of d.addedItems) raw.push(clamp(it.y / hc, 0, 1));
        for (const it of d.removedItems) raw.push(clamp(it.y / hb, 0, 1));
        raw.sort((x, y) => x - y);
        textRec = {
          added: d.added.length, removed: d.removed.length, hot: 0, kind: 'text',
          spots: mergeSpots(raw),
        };
        // 文字已经找到了改动，就不用再跑像素
        if (d.added.length + d.removed.length > 0) return textRec;
      }
    } catch (err) { console.warn('文本扫描失败', err); }
  }
  // 文字没差异（或本来就没文字层）：看看图形/版式有没有变
  // —— 说明书、包装稿这类「图多字少」的页面全靠这一步兜底
  const info = await pixelPageInfo(base, cand, bp, cp).catch(() => ({ hot: 0, spots: [] }));
  if (info.hot >= GRAPHIC_MIN_HOT) {
    return { added: 0, removed: 0, hot: info.hot, kind: 'pixel', spots: info.spots || [], graphicOnly: true };
  }
  if (textRec) return textRec;
  return { added: 0, removed: 0, hot: info.hot, kind: 'pixel', spots: info.spots || [] };
}

/* 相邻的差异位置合并成一«处»，并限制单页上限 */
function mergeSpots(sorted, gap = 0.045, max = 8) {
  const out = [];
  for (const f of sorted) {
    if (!out.length || f - out[out.length - 1] > gap) out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

function startScan() {
  const base = baseDoc();
  const cands = visibleCands();
  if (!base || !cands.length || !state.diff) {
    state.scanning = false;
    scanFresh = false;
    diffIndex.clear();
    renderScanSummary();
    renderRail();
    return Promise.resolve();
  }
  const runId = ++scanRunId;
  diffIndex.clear();
  state.scanning = true;
  scanFresh = false;
  const total = totalPages();
  scanDone = 0;
  scanTotal = Math.max(1, total * cands.length);
  renderScanSummary();
  renderRail();

  const job = (async () => {
    for (let L = 1; L <= total; L++) {
      if (scanRunId !== runId) return;
      for (const cand of cands) {
        let rec = null;
        try { rec = await scanOnePage(base, cand, L); } catch (err) { console.warn('扫描失败', err); }
        if (scanRunId !== runId) return;      // 被更新的扫描取代
        if (rec) diffIndex.set(scanKey(cand.id, L), rec);
        scanDone++;
        if (scanDone % 3 === 0) { renderScanSummary(); renderRail(); }
        await new Promise((r) => setTimeout(r, 0));   // 让出主线程，滚动不卡
      }
    }
    if (scanRunId !== runId) return;
    state.scanning = false;
    scanFresh = true;
    renderScanSummary();
    renderRail();
  })();

  scanJob = job;
  return job;
}

/* ------------------------------------------------------------------ *
 *  逐处差异跳转：每处差异 = 页 + 页内位置（0~1）
 * ------------------------------------------------------------------ */
let spotCache = { key: '', list: [] };

function diffSpots() {
  const cands = visibleCands();
  if (!cands.length || !state.diff) return [];
  const key = scanRunId + '#' + scanDone + '#' + (scanFresh ? 1 : 0) + '#' + state.baseId + '#' +
    state.docs.map((d) => (d.visible ? 1 : 0) + ':' + (d.shift || 0)).join('|');
  if (spotCache.key === key) return spotCache.list;

  const total = totalPages();
  const list = [];
  for (let L = 1; L <= total && list.length <= 600; L++) {
    const fracs = [];
    for (const d of cands) {
      const rec = diffIndex.get(scanKey(d.id, L));
      if (rec && rec.spots) for (const f of rec.spots) fracs.push(f);
    }
    fracs.sort((a, b) => a - b);
    let last = -1;
    for (const f of fracs) {
      if (last < 0 || f - last > 0.045) { list.push({ page: L, frac: f }); last = f; }
    }
  }
  spotCache = { key, list };
  return list;
}

function currentPos() {
  const live = (d) => d.pane && d.pane.el.isConnected;
  const d = state.docs.find((x) => x.id === state.driverId && x.visible && live(x)) ||
    visibleDocs().find(live);
  if (!d) return { page: state.page, frac: 0 };
  const pf = pageAndFrac(d);
  return { page: pf.page, frac: pf.frac };
}

function spotCursor() {
  const spots = diffSpots();
  if (!spots.length) return { idx: -1, n: 0, spots };
  let idx = -1;
  if (state.spotIdx != null) {
    idx = clamp(state.spotIdx, -1, spots.length - 1);
  } else {
    const pos = currentPos();
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      if (s.page < pos.page || (s.page === pos.page && s.frac <= pos.frac + 0.02)) idx = i;
      else break;
    }
  }
  return { idx, n: spots.length, spots };
}

/* 把视图滚到「第 page 页、页内 frac 处」，并把差异位置放在视口上方一点 */
function scrollToSpot(logical, frac) {
  if (state.layout === 'overlay') { goToPage(logical); return; }
  const docs = visibleDocs();
  const lead = Math.min(220, Math.round((els.stage.clientHeight || 800) * 0.28));
  for (const doc of docs) {
    const pane = doc.pane;
    if (!pane) continue;
    const span = docSpan(doc);
    const max = Math.max(0, pane.scroll.scrollHeight - pane.scroll.clientHeight);
    let target;
    if (logical > span.end) target = max;
    else if (logical < span.start) target = 0;
    else {
      const n = clamp(logical + (doc.shift || 0), 1, doc.numPages);
      const top = pane.offsetY + pane.tops[n];
      const y = top + frac * pane.heights[n];
      target = Math.max(top - 6, y - lead);
    }
    const t = clamp(Math.round(target), 0, max);
    if (Math.abs(pane.scroll.scrollTop - t) > 1) {
      pane.suppressUntil = performance.now() + 260;
      pane.scroll.scrollTop = t;
    }
  }
  state.page = clamp(logical, 1, totalPages());
  updatePageIndicator();
  raf(() => {
    for (const doc of docs) {
      refreshPane(doc);
      if (doc.pane) doc.pane.counter.textContent = physOf(doc, state.page) + ' / ' + doc.numPages;
    }
  });
}

/* 在跳转目标处闪一下，避免「位置没动、看不出来跳了」 */
let flashToken = 0;

function flashSpot(page, frac) {
  const token = ++flashToken;
  document.querySelectorAll('.spot-flash').forEach((e) => e.remove());
  const bandH = 44;
  if (state.layout === 'overlay') {
    if (!overlayFrame || !overlayFrame.isConnected) return;
    const fh = overlayFrame.clientHeight || overlayFrame.offsetHeight || 1;
    const f = document.createElement('div');
    f.className = 'spot-flash';
    f.style.top = Math.max(0, Math.round(frac * fh - bandH / 2)) + 'px';
    f.style.height = bandH + 'px';
    overlayFrame.appendChild(f);
  } else {
    for (const doc of visibleDocs()) {
      const pane = doc.pane;
      if (!pane || !pane.el.isConnected) continue;
      const span = docSpan(doc);
      if (page < span.start || page > span.end) continue;
      const n = clamp(page + (doc.shift || 0), 1, doc.numPages);
      const slot = pane.slots[n];
      if (!slot) continue;
      const hh = pane.heights[n] || slot.offsetHeight || 1;
      const bh = Math.max(24, Math.min(160, Math.round(hh * 0.055)));
      const f = document.createElement('div');
      f.className = 'spot-flash';
      f.style.top = Math.max(0, Math.round(frac * hh - bh / 2)) + 'px';
      f.style.height = bh + 'px';
      slot.appendChild(f);
    }
  }
  setTimeout(() => {
    if (token !== flashToken) return;      // 期间又跳了一次，交给新的那次收尾
    document.querySelectorAll('.spot-flash').forEach((e) => e.remove());
  }, 1150);
}

function jumpSpot(dir) {
  if (!state.diff) { toast('差异高亮已关闭'); return; }
  const { idx, n, spots } = spotCursor();
  if (!n) { toast('没有发现差异'); return; }
  let next;
  if (dir > 0) next = idx + 1;
  else next = idx < 0 ? -1 : idx - 1;
  if (next < 0) { toast('前面没有差异了'); return; }
  if (next >= n) { toast('后面没有差异了'); return; }
  const s = spots[next];
  scrollToSpot(s.page, s.frac);           // 里面会 goToPage，会把 spotIdx 置空
  state.spotIdx = next;
  updateSpotLabel();
  raf(() => flashSpot(s.page, s.frac));
}

function updateSpotLabel() {
  const { idx, n } = spotCursor();
  const cur = Math.max(0, idx + 1);
  if (els.spotLabel) {
    els.spotLabel.textContent = n ? cur + '/' + n : '—';
    els.spotLabel.classList.toggle('hit', n > 0);
    els.spotLabel.title = n
      ? '当前第 ' + cur + ' 处 / 共 ' + n + ' 处差异'
      : (state.diff ? '未发现差异' : '差异高亮已关闭');
  }
  if (els.spotNav) els.spotNav.hidden = !state.diff;
  const hasPrev = n > 0 && idx > 0;
  const hasNext = n > 0 && idx + 1 < n;
  if (els.spotPrev) els.spotPrev.disabled = !hasPrev;
  if (els.spotNext) els.spotNext.disabled = !hasNext;
  if (els.rail) {
    const prev = els.rail.querySelector('[data-railnav="prev"]');
    const next = els.rail.querySelector('[data-railnav="next"]');
    if (prev) prev.disabled = !hasPrev;
    if (next) next.disabled = !hasNext;
  }
}

/* ------------------------------------------------------------------ *
 *  差异检查面板 + 右侧刻度条
 * ------------------------------------------------------------------ */
function renderScanSummary() {
  if (!els.scanSummary) return;
  if (!baseDoc() || !visibleCands().length) {
    els.scanSummary.textContent = '只有一个文档，无需对比';
    return;
  }
  if (state.scanning) {
    els.scanSummary.innerHTML = `正在建立差异索引 · <b>${scanDone}</b> / ${scanTotal}`;
    return;
  }
  if (!scanFresh) { els.scanSummary.textContent = '差异索引未建立'; return; }
  const total = totalPages();
  let pages = 0;
  for (let L = 1; L <= total; L++) if (pageHasDiff(L)) pages++;
  let textPages = 0, graphicPages = 0, addedPages = 0, removedPages = 0;
  for (let L = 1; L <= total; L++) {
    const k = pageDiffKind(L);
    if (k === 'text') textPages++;
    else if (k === 'graphic') graphicPages++;
    else if (k === 'page') {
      const ps = pageStatusDocs(L);
      if (ps.added.length) addedPages++;
      if (ps.removed.length) removedPages++;
    }
  }
  if (!pages) {
    els.scanSummary.innerHTML = `<span class="warn">未发现差异</span> · ${total} 页内容一致`;
    return;
  }
  let detail;
  if (state.diffMode === 'pixel') {
    detail = '像素比对';
  } else if (textPages && graphicPages) {
    detail = textPages + ' 页文字 · ' + graphicPages + ' 页图形';
  } else if (graphicPages) {
    detail = '图形/版式差异';
  } else {
    detail = '文字比对';
  }
  const extra = [];
  if (addedPages) extra.push('新增 ' + addedPages + ' 页');
  if (removedPages) extra.push('删除 ' + removedPages + ' 页');
  if (extra.length) detail += ' · ' + extra.join(' · ');
  els.scanSummary.innerHTML = `<b>${pages}</b> / ${total} 页存在差异（${detail}）`;
}

function railVisible() {
  return state.diff && state.docs.length >= 2 && visibleCands().length > 0;
}

function renderRail() {
  const rail = els.rail;
  if (!rail) return;
  applyPageBadges();
  if (!railVisible()) {
    rail.hidden = true;
    rail.innerHTML = '';
    return;
  }
  rail.hidden = false;

  const total = totalPages();
  let diffPages = 0;
  for (let L = 1; L <= total; L++) if (pageHasDiff(L)) diffPages++;

  const nums = [];
  for (let L = 1; L <= total; L++) {
    if (state.diffOnly && !pageHasDiff(L)) continue;
    nums.push(L);
  }

  rail.innerHTML = '';

  const head = el('div', 'rail-head');
  const cnt = el('span', 'rail-count',
    state.scanning ? '…' : diffPages + '/' + total);
  head.append(cnt);
  rail.append(head);

  const box = el('div', 'rail-ticks' + (state.diffOnly ? ' compact' : ''));
  rail.append(box);
  const avail = Math.max(60, box.clientHeight || 260);
  const per = Math.max(1, Math.min(state.diffOnly ? 14 : 16,
    Math.floor(avail / Math.max(1, nums.length)) - 1));

  for (const L of nums) {
    const w = pageDiffWeight(L);
    const kind = pageDiffKind(L);
    const tick = el('div', 'rail-tick');
    if (!pageScanned(L)) tick.classList.add('unknown');
    if (w > 0 || kind) tick.classList.add('diff');
    if (kind === 'graphic') tick.classList.add('graphic');
    if (kind === 'page') tick.classList.add('pagechg');
    if (w >= 4) tick.classList.add('strong');
    if (L === state.page) tick.classList.add('cur');
    tick.dataset.page = String(L);
    tick.style.height = per + 'px';
    tick.title = '第 ' + L + ' 页' +
      (kind === 'text' ? ' · 文字差异 ' + w + ' 处' :
        kind === 'graphic' ? ' · 图形/版式差异（像素比对）' :
          kind === 'page' ? pageStatusLabel(L) :
            pageScanned(L) ? ' · 无差异' : ' · 待扫描');
    box.append(tick);
  }

  const nav = el('div', 'rail-nav');
  const prev = el('button', null, '‹');
  prev.dataset.railnav = 'prev';
  prev.title = '上一处差异';
  const next = el('button', null, '›');
  next.dataset.railnav = 'next';
  next.title = '下一处差异';
  nav.append(prev, next);
  rail.append(nav);
  updateSpotLabel();
}

function updateRailCursor() {
  const rail = els.rail;
  if (!rail || rail.hidden) return;
  const cur = rail.querySelector('.rail-tick.cur');
  if (cur) cur.classList.remove('cur');
  const t = rail.querySelector('.rail-tick[data-page="' + state.page + '"]');
  if (t) t.classList.add('cur');
}

/* ------------------------------------------------------------------ *
 *  导出差异报告（自包含 HTML）
 * ------------------------------------------------------------------ */
function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}

function downloadText(name, text, mime = 'text/html') {
  const blob = new Blob([text], { type: mime + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* 解析「1-5,8,10-」这样的页范围（按逻辑页 = 基准页码）；空串表示全部 */
function parsePageRange(str, total) {
  const s = String(str || '').replace(/[,，、；;\s]+/g, ',').replace(/[－—–~～]/g, '-').replace(/^,+|,+$/g, '');
  if (!s) return null;
  const set = new Set();
  for (const part of s.split(',')) {
    const m = part.match(/^(\d*)-(\d*)$/) || part.match(/^(\d+)$/);
    if (!m) throw new Error('页范围格式不对：' + part);
    let a;
    let b;
    if (m.length === 2) { a = b = Number(m[1]); }
    else { a = m[1] === '' ? 1 : Number(m[1]); b = m[2] === '' ? total : Number(m[2]); }
    if (!a || a < 1 || b < a) throw new Error('页范围不对：' + part);
    for (let p = a; p <= Math.min(b, total); p++) set.add(p);
  }
  if (!set.size) throw new Error('页范围超出了文档页数（共 ' + total + ' 页）');
  return set;
}

/* 某一逻辑页上，对比文档相对基准的改动明细（用于报告和 CSV） */
async function pageChangeInfo(base, cand, logical) {
  const rec = diffIndex.get(scanKey(cand.id, logical));
  const bp = hasPage(base, logical) ? physOf(base, logical) : null;
  const cp = hasPage(cand, logical) ? physOf(cand, logical) : null;
  if (rec && rec.pageStatus) return { bp, cp, status: rec.pageStatus, changes: null, graphic: false };
  let changes = null;
  if (state.diffMode === 'text' && bp && cp) {
    try {
      const [bl, cl] = await Promise.all([getDiffLines(base, bp), getDiffLines(cand, cp)]);
      if (bl.length >= 2 && cl.length >= 2) changes = segmentDiff(bl, cl);
    } catch (err) { console.warn(err); }
  }
  return { bp, cp, status: '', changes, graphic: !!(rec && rec.graphicOnly) };
}

/* CSV 行：[对比文档, 文件名, 基准页, 对比页, 类型, 内容] */
function changeRows(cand, info) {
  const base = [letterOf(cand), cand.name, info.bp == null ? '' : info.bp, info.cp == null ? '' : info.cp];
  if (info.status === 'added') return [[...base, '新增页', '基准没有这一页']];
  if (info.status === 'removed') return [[...base, '删除页', '对比文档没有这一页']];
  const rows = [];
  if (info.changes) {
    for (const t of info.changes.removed) rows.push([...base, '删除', t]);
    for (const t of info.changes.added) rows.push([...base, '新增', t]);
  }
  if (!rows.length) {
    rows.push([...base, info.graphic ? '图形/版式变化' : '版面变化',
      info.graphic ? '图片、图标或版式有变化，请对照图片查看' : '文字内容相同，仅位置变化或像素差异']);
  }
  return rows;
}

function toCsv(rows) {
  const head = ['对比文档', '文件名', '基准页', '对比页', '类型', '内容'];
  const esc = (v) => {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;           // 避免被 Excel 当成公式执行
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '\ufeff' + [head, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
}

async function reportPageSection(base, cand, logical, seq, info) {
  const { bp, cp } = info;

  let A = null, B = null, ov = null;
  try {
    [A, B] = await Promise.all([bp ? smallRaster(base, bp) : null, cp ? smallRaster(cand, cp) : null]);
    if (A && B) {
      ov = await buildDiffOverlay(base, cand, bp, cp, B.w, B.h,
        state.diffMode, state.diffSens, B.scale).catch(() => null);
    }
  } catch (err) { console.warn(err); }

  let bUrl = '';
  if (B) {
    const comp = makeCanvas(B.w, B.h);
    const c = comp.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, comp.width, comp.height);
    c.drawImage(B.canvas, 0, 0);
    if (ov && !ov._empty) c.drawImage(ov, 0, 0);
    bUrl = comp.toDataURL('image/jpeg', 0.82);
  }
  const aUrl = A ? A.canvas.toDataURL('image/jpeg', 0.82) : '';

  const items = [];
  if (info.status === 'added') {
    items.push('<li class="add">＋ 新增页：对比文档多出了这一页（基准没有）。</li>');
  } else if (info.status === 'removed') {
    items.push('<li class="del">－ 删除页：对比文档没有这一页（基准有）。</li>');
  } else if (info.changes) {
    for (const t of info.changes.removed) items.push('<li class="del">− ' + escHtml(t) + '</li>');
    for (const t of info.changes.added) items.push('<li class="add">+ ' + escHtml(t) + '</li>');
    if (!items.length) {
      items.push('<li class="same">' + (info.graphic
        ? '该页图片、图标或版式有变化，请对照图片查看。'
        : '该页差异为版面位置变化，请对照图片查看。') + '</li>');
    }
  } else if (state.diffMode === 'text') {
    items.push('<li class="same">该页没有文字层（可能是扫描件），差异以图片方式标出。</li>');
  } else {
    items.push('<li class="same">像素比对模式，差异以图片方式标出。</li>');
  }

  const L = escHtml(letterOf(cand));
  const bl = escHtml(letterOf(base));
  const fig = (url, cap, empty) => url
    ? '    <figure><img alt="" src="' + url + '"><figcaption>' + cap + '</figcaption></figure>'
    : '    <figure><div class="ph">' + empty + '</div><figcaption>' + cap + '</figcaption></figure>';

  return [
    '<section class="pg">',
    '  <h3><span class="letter">' + L + '</span> 基准 ' + bl + (bp ? ' 第 ' + bp + ' 页' : '（无此页）') +
    ' ↔ 本文档 ' + L + (cp ? ' 第 ' + cp + ' 页' : '（无此页）') +
    '    <span class="seq">#' + seq + '</span></h3>',
    '  <div class="shots">',
    fig(aUrl, '基准 ' + bl + (bp ? ' · 第 ' + bp + ' 页' : ''), '基准没有这一页'),
    fig(bUrl, L + (cp ? ' · 第 ' + cp + ' 页（红框为差异）' : ''), '本文档没有这一页'),
    '  </div>',
    '  <ul class="chg">' + items.join('') + '</ul>',
    '</section>',
  ].join('\n');
}

/* opts: { pages: Set|null（逻辑页范围）, max: 报告最多列出多少页, candIds: Set|null } */
async function buildReportHtml(opts = {}) {
  const base = baseDoc();
  const cands = visibleCands().filter((d) => !opts.candIds || opts.candIds.has(d.id));
  if (!base || !cands.length) return null;
  const MAX_PAGES = Math.max(1, Math.min(500, Number(opts.max) || 80));
  const pageSet = opts.pages || null;

  setBusy(1);
  try {
    if (!scanFresh) {
      setStatus(state.scanning ? '正在等待差异扫描完成…' : '正在建立差异索引…', { spinner: true });
      await (state.scanning && scanJob ? scanJob : startScan());
    }

    const total = totalPages();
    const rows = [];
    const csvRows = [];
    const sections = [];
    let seq = 0;
    let truncated = false;
    let diffPageCount = 0;

    for (const cand of cands) {
      const pages = [];
      for (let L = 1; L <= total; L++) {
        if (pageSet && !pageSet.has(L)) continue;
        if (hasDiffRec(diffIndex.get(scanKey(cand.id, L)))) pages.push(L);
      }
      const label = (L) => {
        const rec = diffIndex.get(scanKey(cand.id, L));
        const tag = rec && rec.pageStatus === 'added' ? '（新增）' : rec && rec.pageStatus === 'removed' ? '（删除）' : '';
        return L + tag;
      };
      rows.push(
        '<tr><td>' + escHtml(letterOf(cand)) + '</td><td>' + escHtml(cand.name) + '</td><td>' +
        pages.length + '</td><td>' + (pages.length ? pages.map(label).join('、') : '—') + '</td></tr>'
      );
      diffPageCount += pages.length;
      for (const L of pages) {
        setStatus('正在整理差异 · 第 ' + L + ' 页', { spinner: true });
        const info = await pageChangeInfo(base, cand, L);
        csvRows.push(...changeRows(cand, info));            // CSV 不受页数上限限制
        if (seq >= MAX_PAGES) { truncated = true; continue; }
        sections.push(await reportPageSection(base, cand, L, seq + 1, info));
        seq++;
      }
    }

    if (!diffPageCount) return { html: '', csv: '', count: 0 };

    const now = new Date();
    const modeText = state.diffMode === 'text'
      ? '文字差异'
      : '像素差异（灵敏度 ' + state.diffSens + '）';
    const notes = [];
    if (pageSet) notes.push('仅比对第 ' + [...pageSet].length + ' 页（按基准页码范围筛选）');
    if (state.ignoreTop || state.ignoreBottom) {
      notes.push('已忽略页眉 ' + state.ignoreTop + '% / 页脚 ' + state.ignoreBottom + '%');
    }

    const html = [
      '<!doctype html>',
      '<html lang="zh-CN"><head><meta charset="utf-8"><title>PDF 差异报告</title>',
      '<style>',
      ':root { --ink:#1b1f24; --muted:#6b7280; --line:#e4e7ec; --diff:#ff2d55; }',
      '* { box-sizing: border-box; }',
      'body { margin:0; background:#f6f7f9; color:var(--ink);',
      '  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",Helvetica,Arial,sans-serif; }',
      '.wrap { max-width:980px; margin:0 auto; padding:36px 24px 56px; }',
      '.head { border-bottom:2px solid var(--ink); padding-bottom:14px; margin-bottom:18px; }',
      '.doc-title { font-size:24px; font-weight:700; letter-spacing:1px; }',
      '.head .meta { font-size:12px; color:var(--muted); margin-top:6px; line-height:1.7; }',
      '.summary { background:#fff; border:1px solid var(--line); border-radius:12px; padding:16px 18px; margin-bottom:22px; }',
      '.summary h2 { font-size:15px; margin:0 0 10px; }',
      'table { width:100%; border-collapse:collapse; font-size:12.5px; }',
      'th,td { border:1px solid var(--line); padding:7px 9px; text-align:left; }',
      'th { background:#fafbfc; font-weight:650; }',
      'td:nth-child(3) { text-align:center; white-space:nowrap; }',
      '.note { font-size:12px; color:var(--muted); margin:10px 0 0; }',
      '.print { margin-top:12px; padding:7px 16px; border:1px solid var(--line); border-radius:8px;',
      '  background:#fff; font:inherit; font-size:12.5px; cursor:pointer; }',
      '.pg { background:#fff; border:1px solid var(--line); border-radius:12px; padding:16px 18px 18px; margin-bottom:18px; }',
      '.pg h3 { font-size:13.5px; margin:0 0 12px; font-weight:650; }',
      '.pg .letter { display:inline-grid; place-items:center; width:18px; height:18px; border-radius:5px;',
      '  background:#eef2f7; font-size:11px; margin-right:6px; vertical-align:1px; }',
      '.pg .seq { float:right; color:var(--muted); font-size:11px; font-weight:400; }',
      '.shots { display:flex; gap:14px; align-items:flex-start; }',
      '.shots figure { flex:1 1 0; margin:0; min-width:0; }',
      '.shots img { width:100%; border:1px solid var(--line); border-radius:6px; display:block; }',
      '.shots .ph { display:grid; place-items:center; min-height:220px; border:1px dashed #c7ccd4; border-radius:6px;',
      '  background:#fafbfc; color:var(--muted); font-size:13px; }',
      '.shots figcaption { font-size:11.5px; color:var(--muted); margin-top:6px; text-align:center; }',
      '.chg { list-style:none; margin:14px 0 0; padding:12px 14px; background:#fbfbfc; border-radius:8px; font-size:12px; }',
      '.chg li { padding:3px 0; line-height:1.65; word-break:break-word; }',
      '.chg .del { color:#b42318; }',
      '.chg .add { color:#067647; }',
      '.chg .same { color:var(--muted); }',
      '.foot { margin-top:26px; font-size:11.5px; color:var(--muted); text-align:center; }',
      '@media print { body { background:#fff; } .print { display:none; }',
      '  .wrap { max-width:none; padding:0; } .pg, .summary { break-inside:avoid; border-color:#ddd; }',
      '  .pg { break-inside:avoid-page; } }',
      '</style></head><body><div class="wrap">',
      '<header class="head">',
      '  <div class="doc-title">PDF 差异报告</div>',
      '  <div class="meta">生成时间：' + escHtml(now.toLocaleString('zh-CN')) + ' · 比对方式：' + escHtml(modeText) + '</div>',
      '  <div class="meta">基准文档：' + escHtml(letterOf(base)) + ' · ' + escHtml(base.name) + '（' + base.numPages + ' 页）</div>',
      notes.length ? '  <div class="meta">' + escHtml(notes.join(' · ')) + '</div>' : '',
      '</header>',
      '<section class="summary">',
      '  <h2>概览</h2>',
      '  <table><thead><tr><th>文档</th><th>文件名</th><th>差异页数</th><th>差异页码</th></tr></thead><tbody>',
      '    <tr><td>' + escHtml(letterOf(base)) + '</td><td>' + escHtml(base.name) + '</td><td>基准</td><td>—</td></tr>',
      '    ' + rows.join('\n    '),
      '  </tbody></table>',
      '  <p class="note">共 ' + total + ' 页参与比对，本报告列出 ' + seq + ' 处差异页' +
      (truncated ? '（差异页过多，图文只列出前 ' + MAX_PAGES + ' 页；完整清单见 CSV）' : '') + '。</p>',
      '  <button class="print" onclick="window.print()">打印 / 另存为 PDF</button>',
      '</section>',
      sections.join('\n'),
      '<footer class="foot">由 PDF 对比生成 · 基准 ' + escHtml(base.name) + '</footer>',
      '</div></body></html>',
    ].filter(Boolean).join('\n');

    return { html, csv: toCsv(csvRows), count: seq };
  } finally {
    setBusy(-1);
  }
}

let currentReport = null;
let currentCsv = null;
let currentReportName = '';

function showReport(html, csv) {
  currentReport = html;
  currentCsv = csv || null;
  currentReportName = '差异报告-' + stampNow();
  if (els.rpCsv) els.rpCsv.disabled = !currentCsv;
  const f = els.reportFrame;
  const doc = f.contentDocument;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
  }
  els.reportOverlay.hidden = false;
}

function closeReport() {
  els.reportOverlay.hidden = true;
  currentReport = null;
  currentCsv = null;
  const doc = els.reportFrame.contentDocument;     // 清掉，避免残留几百 KB 的图片
  if (doc) { doc.open(); doc.write(''); doc.close(); }
}

/* 导出前的选项：页范围 / 页数上限 / 要包含哪些对比文档 */
function openExportModal() {
  if (!visibleCands().length) { toast('先载入至少两个文档'); return; }
  els.exDocs.innerHTML = '';
  for (const d of visibleCands()) {
    const label = el('label', 'check');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.value = d.id;
    label.append(cb, el('span', null, letterOf(d) + ' · ' + d.name));
    els.exDocs.appendChild(label);
  }
  els.exError.hidden = true;
  els.exRange.placeholder = '留空 = 全部（共 ' + totalPages() + ' 页），例：1-5,8,10-';
  els.exModal.hidden = false;
  setTimeout(() => { try { els.exRange.focus(); } catch { /* ignore */ } }, 40);
}

function closeExportModal() { els.exModal.hidden = true; }

function submitExportModal() {
  let pages;
  try {
    pages = parsePageRange(els.exRange.value, totalPages());
  } catch (err) {
    els.exError.textContent = err.message;
    els.exError.hidden = false;
    return;
  }
  const candIds = new Set([...els.exDocs.querySelectorAll('input:checked')].map((i) => i.value));
  if (!candIds.size) {
    els.exError.textContent = '至少选一个对比文档';
    els.exError.hidden = false;
    return;
  }
  const max = Math.max(1, Math.min(500, Math.round(Number(els.exMax.value) || 80)));
  closeExportModal();
  exportReport({ pages, max, candIds });
}

async function exportReport(opts = {}) {
  if (!visibleCands().length) { toast('先载入至少两个文档'); return; }
  els.reportBtn.disabled = true;
  try {
    const res = await buildReportHtml(opts);
    if (!res || !res.html) { toast('没有发现差异，无法生成报告'); setStatus('未发现差异'); return; }
    showReport(res.html, res.csv);
    setStatus('差异报告已生成（共 ' + res.count + ' 处差异页）');
    toast('差异报告已生成，可打印、下载 HTML 或 CSV');
  } catch (err) {
    console.error(err);
    toast('导出失败：' + (err.message || err));
    setStatus('导出失败');
  } finally {
    els.reportBtn.disabled = false;
  }
}

function refreshDiffs() {
  diffCache.clear();
  clearDiffLayers();
  if (!state.diff) return;
  for (const doc of visibleDocs()) {
    if (doc.id === state.baseId || !doc.pane) continue;
    for (let n = 1; n <= doc.numPages; n++) {
      const slot = doc.pane.slots[n];
      if (slot && slot.dataset.rendered === doc.pane.gen) scheduleDiff(doc, n, slot, doc.pane.gen);
    }
  }
}

/* ------------------------------------------------------------------ *
 *  layout: overlay
 * ------------------------------------------------------------------ */
let overlayFrame = null;
let wipeDragging = false;
let overlayToken = 0;

async function buildOverlay(anchor) {
  const token = ++overlayToken;
  els.stage.innerHTML = '';
  overlayFrame = null;
  wipeHud = null;
  wipeFrameRef = null;
  const docs = visibleDocs();
  if (!docs.length) {
    els.stage.appendChild(emptyState({ showAll: true, title: '所有文档都被隐藏了' }));
    return;
  }
  const page = clamp(state.page, 1, totalPages());
  state.page = page;

  const scroll = el('div', 'overlay-scroll');
  const inner = el('div', 'overlay-inner');
  const frame = el('div', 'overlay-page');
  const meta = el('div', 'overlay-meta');
  scroll.append(inner);
  inner.appendChild(frame);
  els.stage.append(meta, scroll);

  computeScale();

  let maxW = 1, maxH = 1;
  for (const d of docs) {
    if (!hasPage(d, page)) continue;
    const dim = dimOf(d, page);
    if (dim) { maxW = Math.max(maxW, dim.w); maxH = Math.max(maxH, dim.h); }
  }
  const fw = Math.max(1, Math.round(maxW * state.scale));
  const fh = Math.max(1, Math.round(maxH * state.scale));
  frame.style.width = fw + 'px';
  frame.style.height = fh + 'px';
  overlayFrame = frame;

  const base = baseDoc();
  const ordered = [...docs].sort((a, b) => {
    const av = a.id === state.baseId ? 0 : 1;
    const bv = b.id === state.baseId ? 0 : 1;
    return av - bv;
  });
  const wipeCand = state.overlayMode === 'wipe'
    ? (state.docs.find((d) => d.id === state.wipeDocId && d.visible) ||
       state.docs.find((d) => d.visible && d.id !== state.baseId) || null)
    : null;

  for (const d of ordered) {
    if (token !== overlayToken || !frame.isConnected) return;
    if (state.overlayMode === 'wipe' && wipeCand && d !== base && d.id !== wipeCand.id) continue;
    const dim = hasPage(d, page) ? dimOf(d, page) : null;
    if (!dim) {
      const miss = el('div', 'ol-missing', '本文档没有对应第 ' + page + ' 页');
      frame.appendChild(miss);
      continue;
    }
    const w = Math.round(dim.w * state.scale);
    const h = Math.round(dim.h * state.scale);
    try {
      const res = await renderPageCanvas(d, physOf(d, page), state.scale, {
        maxPixels: state.colorize ? 3_000_000 : undefined,
      });
      if (token !== overlayToken || !frame.isConnected) return;
      let canvas = res.canvas;
      if (state.colorize) canvas = tintCanvas(canvas, d.color);
      canvas.classList.add('ol-layer');
      canvas.dataset.id = d.id;
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      if (state.overlayMode === 'wipe') {
        canvas.style.opacity = '1';
        if (d.id !== state.baseId) canvas.style.clipPath = 'inset(0 0 0 ' + state.wipePos + '%)';
      } else {
        canvas.style.opacity = String(d.opacity);
        if (!state.colorize) canvas.style.mixBlendMode = 'multiply';
      }
      frame.appendChild(canvas);
    } catch (err) {
      console.error(err);
    }
  }

  if (token !== overlayToken || !frame.isConnected) return;
  if (state.overlayMode === 'wipe') setupWipe(frame, fw, page, base, wipeCand);
  else if (state.diff) attachOverlayDiffs(ordered, page, frame, token);

  // legend
  for (const d of ordered) {
    const chip = el('span', 'chip');
    const dot = el('span', 'dot');
    dot.style.background = d.color;
    const txt = letterOf(d) + (d.id === state.baseId ? '（基准）' : '') + ' · ' + d.name;
    chip.append(dot, document.createTextNode(txt));
    meta.appendChild(chip);
  }
  meta.append(el('span', null, '第 ' + page + ' / ' + totalPages() + ' 页 · ' +
    (state.overlayMode === 'wipe' ? '拖动中间滑杆左右擦洗' : '调整左侧不透明度查看重合差异')));
}

function tintCanvas(src, hex) {
  const [r, g, b] = hexToRgb(hex);
  const c = makeCanvas(src.width, src.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    const lum = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
    const ink = Math.round(255 - lum);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = ink > 255 ? 255 : ink;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

async function attachOverlayDiffs(docs, page, frame, token) {
  const base = baseDoc();
  if (!base || !hasPage(base, page)) return;
  for (const d of docs) {
    if (token !== overlayToken || !frame || !frame.isConnected) return;
    if (d.id === base.id || !hasPage(d, page)) continue;
    const dim = dimOf(d, page);
    if (!dim) continue;
    try {
      const canvas = await buildDiffOverlay(base, d, physOf(base, page), physOf(d, page),
        Math.round(dim.w * state.scale), Math.round(dim.h * state.scale),
        state.diffMode, state.diffSens, state.scale);
      if (token !== overlayToken || !canvas || canvas._empty || !frame.isConnected) continue;
      const layer = makeCanvas(canvas.width, canvas.height);
      layer.getContext('2d').drawImage(canvas, 0, 0);
      layer.classList.add('diff-layer');
      layer.style.width = Math.round(dim.w * state.scale) + 'px';
      layer.style.height = Math.round(dim.h * state.scale) + 'px';
      frame.appendChild(layer);
    } catch (err) { console.warn(err); }
  }
}

let wipeHud = null;
let wipeFrameRef = null;

function refreshWipeHud() {
  if (!wipeHud || !wipeFrameRef || !wipeFrameRef.isConnected) return;
  const sr = els.stage.getBoundingClientRect();
  const fr = wipeFrameRef.getBoundingClientRect();
  const x = fr.left + (fr.width * state.wipePos) / 100;
  wipeHud.style.left = Math.round(x - sr.left) + 'px';
  wipeHud.style.top = Math.round(sr.height / 2) + 'px';
}

function setupWipe(frame, fw, page, base, cand) {
  if (!cand) return;
  wipeFrameRef = frame;

  const divider = el('div', 'ol-wipe-divider');
  divider.style.left = state.wipePos + '%';
  frame.appendChild(divider);

  const hud = el('div', 'wipe-hud');
  hud.textContent = '⇄';
  els.stage.appendChild(hud);
  wipeHud = hud;
  refreshWipeHud();

  const candLayer = frame.querySelector(`.ol-layer[data-id="${cand.id}"]`);
  const baseLayer = base ? frame.querySelector(`.ol-layer[data-id="${base.id}"]`) : null;
  if (baseLayer) baseLayer.style.opacity = '1';

  const setPos = (pct) => {
    state.wipePos = clamp(pct, 0, 100);
    divider.style.left = state.wipePos + '%';
    if (candLayer) candLayer.style.clipPath = `inset(0 0 0 ${state.wipePos}%)`;
    refreshWipeHud();
  };
  setPos(state.wipePos);

  let dragging = false;
  const posFrom = (e) => {
    const r = frame.getBoundingClientRect();
    return ((e.clientX - r.left) / Math.max(1, r.width)) * 100;
  };
  const onDown = (e) => {
    dragging = true;
    wipeDragging = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setPos(posFrom(e));
    e.preventDefault();
  };
  const onMove = (e) => {
    if (!dragging) return;
    setPos(posFrom(e));
  };
  const onUp = () => { dragging = false; wipeDragging = false; };

  for (const target of [frame, hud]) {
    target.addEventListener('pointerdown', onDown);
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }

  const scroller = els.stage.querySelector('.overlay-scroll');
  if (scroller) scroller.addEventListener('scroll', refreshWipeHud, { passive: true });
  void fw; void page;
}

/* ------------------------------------------------------------------ *
 *  page navigation
 * ------------------------------------------------------------------ */
function updatePageIndicator() {
  const total = totalPages();
  state.page = clamp(state.page, 1, total);
  if (document.activeElement !== els.pageInput) els.pageInput.value = String(state.page);
  els.pageTotal.textContent = '/ ' + total;
  updateRailCursor();
}

function goToPage(page, { silent = false } = {}) {
  state.spotIdx = null;
  state.page = clamp(page, 1, totalPages());
  if (!silent) updatePageIndicator();
  if (state.layout === 'overlay') {
    rebuildOverlayLayers();
  } else {
    const docs = visibleDocs();
    for (const doc of docs) scrollPaneTo(doc, state.page, 0);
    raf(() => {
      for (const doc of docs) {
        refreshPane(doc);
        if (doc.pane) {
          doc.pane.counter.textContent = physOf(doc, state.page) + ' / ' + doc.numPages;
        }
      }
      updateSpotLabel();      // 滚动落位后再算一次「第几处差异」
    });
  }
}

function syncCounters() {
  for (const doc of visibleDocs()) {
    if (!doc.pane) continue;
    const cur = pageAndFrac(doc);
    doc.pane.counter.textContent = cur.phys + ' / ' + doc.numPages;
  }
}

function rebuildOverlayLayers() {
  const anchorPage = clamp(state.page, 1, totalPages());
  buildOverlay(anchorPage ? { page: anchorPage, frac: 0 } : null);
}

/* ------------------------------------------------------------------ *
 *  zoom
 * ------------------------------------------------------------------ */
function setZoom(mode, scale) {
  if (mode === 'custom' && scale) {
    state.zoomMode = 'custom';
    state.customScale = clamp(scale, 0.08, 8);
  } else {
    state.zoomMode = mode;
  }
  regenerate();
}

function stepZoom(factor) {
  const base = state.zoomMode === 'custom' ? state.customScale : state.scale;
  setZoom('custom', base * factor);
}

let resizeTimer = 0;
function onResize() {
  if (state.zoomMode === 'custom') return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => regenerate(), 160);
}

/* ------------------------------------------------------------------ *
 *  regenerate (zoom / layout change keeping anchor)
 * ------------------------------------------------------------------ */
function getAnchor() {
  if (state.layout !== 'side') return null;
  const live = (d) => d.pane && d.pane.el.isConnected;
  const driver = state.docs.find((d) => d.id === state.driverId && d.visible && live(d)) ||
    visibleDocs().find(live);
  if (!driver) return null;
  return pageAndFrac(driver);
}

function regenerate(anchorIn) {
  state.renderToken++;
  state.spotIdx = null;
  diffCache.clear();
  const anchor = anchorIn || getAnchor();
  renderSidebar();
  updateToolbar();
  if (!state.docs.length) { els.stage.innerHTML = ''; els.stage.appendChild(emptyState()); return; }
  if (state.layout === 'side') buildSide(anchor);
  else buildOverlay(anchor);
}

function renderAll() {
  state.renderToken++;
  state.spotIdx = null;
  diffCache.clear();
  renderSidebar();
  updateToolbar();
  if (!state.docs.length) {
    invalidateScan();
    els.stage.innerHTML = '';
    els.stage.appendChild(emptyState());
    return;
  }
  if (!state.docs.some((d) => d.id === state.baseId)) state.baseId = state.docs[0].id;
  if (!state.docs.some((d) => d.id === state.wipeDocId)) {
    const c = state.docs.find((d) => d.id !== state.baseId);
    state.wipeDocId = c ? c.id : null;
  }
  renderSidebar();
  if (state.layout === 'side') buildSide(null);
  else buildOverlay(null);
  updateToolbar();
  startScan();
}

/* ------------------------------------------------------------------ *
 *  document actions
 * ------------------------------------------------------------------ */
function setBase(id) {
  const doc = state.docs.find((d) => d.id === id);
  if (!doc) return;
  state.baseId = id;
  // 换基准后把偏移重新基准化：任意两份文档的相对对齐关系保持不变，新基准自身偏移归零
  const s = doc.shift || 0;
  for (const d of state.docs) d.shift = (d.shift || 0) - s;
  if (state.wipeDocId === id) {
    const c = state.docs.find((d) => d.id !== id);
    state.wipeDocId = c ? c.id : null;
  }
  diffCache.clear();
  invalidateScan();
  regenerate();
  startScan();
}

/* 自动对齐：用每页文字的相似度（Jaccard）猜测页码偏移，适用于前面增删了封面/目录的情况 */
const ALIGN_WINDOW = 60;       // 只分析基准的前 60 页
const ALIGN_MAX_SHIFT = 30;    // 偏移搜索范围 ±30

async function pageSigs(doc, count) {
  const sigs = new Array(count + 1).fill(null);
  for (let start = 1; start <= count; start += 8) {
    const nums = [];
    for (let p = start; p < start + 8 && p <= count; p++) nums.push(p);
    await Promise.all(nums.map(async (p) => {
      try {
        const lines = await getRawLines(doc, p);
        sigs[p] = new Set(lines.map((l) => l.text.replace(/\s+/g, '')).filter((t) => t.length >= 2));
      } catch { sigs[p] = new Set(); }
    }));
  }
  return sigs;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return null;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

async function estimateShift(base, doc) {
  const nb = Math.min(base.numPages, ALIGN_WINDOW);
  const nc = Math.min(doc.numPages, nb + ALIGN_MAX_SHIFT);
  const [bs, cs] = await Promise.all([pageSigs(base, nb), pageSigs(doc, nc)]);
  const results = [];
  for (let s = -ALIGN_MAX_SHIFT; s <= ALIGN_MAX_SHIFT; s++) {
    let sum = 0;
    let cnt = 0;
    for (let p = 1; p <= nb; p++) {
      const q = p + s;
      if (q < 1 || q > nc) continue;
      const j = jaccard(bs[p], cs[q]);
      if (j == null) continue;
      sum += j;
      cnt++;
    }
    results.push({ s, cnt, score: cnt >= Math.min(3, nb) ? sum / cnt : 0 });
  }
  const at0 = results.find((r) => r.s === 0);
  let best = null;
  for (const r of results) {
    if (!best || r.score - 0.001 * Math.abs(r.s) > best.score - 0.001 * Math.abs(best.s)) best = r;
  }
  return { best, at0 };
}

async function autoAlign(id) {
  const base = baseDoc();
  const doc = state.docs.find((d) => d.id === id);
  if (!base || !doc || doc.id === base.id) return;
  setBusy(1);
  setStatus('正在分析页面相似度…', { spinner: true });
  try {
    const { best, at0 } = await estimateShift(base, doc);
    if (!best || best.score < 0.25) {
      toast('没有找到可靠的对齐关系（文档可能没有文字层，或内容差异太大），请手动填偏移');
    } else if (best.s === (doc.shift || 0)) {
      toast('已经是最佳对齐，偏移 ' + best.s);
    } else if (best.s !== 0 && at0 && best.score < at0.score + 0.05) {
      toast('文字相似度显示不需要偏移');
      if ((doc.shift || 0) !== 0) { doc.shift = 0; applyShifts(); }
    } else {
      doc.shift = best.s;
      applyShifts();
      toast(`已自动对齐：${letterOf(doc)} 偏移 ${best.s > 0 ? '+' : ''}${best.s}（相似度 ${Math.round(best.score * 100)}%）`);
    }
  } catch (err) {
    console.error(err);
    toast('自动对齐失败');
  } finally {
    setBusy(-1);
    setStatus(`已载入 ${state.docs.length} 个文档`);
  }
}

/* 页码偏移变化：页数/对齐关系变了，但版面不用重建 */
function applyShifts() {
  state.spotIdx = null;
  state.page = clamp(state.page, 1, totalPages());
  diffCache.clear();
  clearDiffLayers();
  invalidateScan();
  syncShiftInputs();
  updatePageIndicator();
  if (state.layout === 'overlay') {
    rebuildOverlayLayers();
  } else {
    const docs = visibleDocs();
    for (const doc of docs) scrollPaneTo(doc, state.page, 0);
    raf(() => {
      for (const doc of docs) {
        refreshPane(doc);
        if (doc.pane) doc.pane.counter.textContent = physOf(doc, state.page) + ' / ' + doc.numPages;
      }
    });
    if (state.diff) refreshDiffs();
  }
  startScan();
}

function purgeDocCaches(docId) {
  const prefix = docId + '|';
  for (const k of rawTextCache.keys()) if (k.startsWith(prefix)) rawTextCache.delete(k);
  for (const k of rasterLRU.keys()) if (k.startsWith(prefix)) rasterLRU.delete(k);
}

function removeDoc(id) {
  const i = state.docs.findIndex((d) => d.id === id);
  if (i < 0) return;
  const doc = state.docs[i];
  try { doc.pdf.destroy(); } catch {}
  purgeDocCaches(id);
  state.docs.splice(i, 1);
  if (state.baseId === id) state.baseId = state.docs[0] ? state.docs[0].id : null;
  if (state.wipeDocId === id) {
    const c = state.docs.find((d) => d.id !== state.baseId);
    state.wipeDocId = c ? c.id : null;
  }
  state.page = clamp(state.page, 1, totalPages());
  renderAll();
}

function toggleVisible(id) {
  const doc = state.docs.find((d) => d.id === id);
  if (!doc) return;
  doc.visible = !doc.visible;
  if (state.docs.every((d) => !d.visible)) {
    doc.visible = true;
    toast('至少要保留一个可见文档');
  }
  diffCache.clear();
  renderAll();
}

/* ------------------------------------------------------------------ *
 *  events
 * ------------------------------------------------------------------ */
function bindEvents() {
  $('#btn-open').addEventListener('click', () => els.fileInput.click());
  $('#sb-add').addEventListener('click', () => els.fileInput.click());

  els.pwOk.addEventListener('click', () => closePassword(els.pwInput.value));
  els.pwCancel.addEventListener('click', () => closePassword(null));
  els.pwInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); closePassword(els.pwInput.value); }
    else if (e.key === 'Escape') { e.preventDefault(); closePassword(null); }
  });
  els.pwModal.addEventListener('pointerdown', (e) => {
    if (e.target === els.pwModal) closePassword(null);
  });
  els.fileInput.addEventListener('change', () => {
    if (els.fileInput.files && els.fileInput.files.length) addFiles(els.fileInput.files);
    els.fileInput.value = '';
  });

  els.folderBtn.addEventListener('click', async () => {
    try {
      const dir = await window.showDirectoryPicker({ mode: 'read' });
      const files = [];
      async function walk(handle) {
        for await (const entry of handle.values()) {
          if (entry.kind === 'file') {
            if (/\.pdf$/i.test(entry.name)) files.push(await entry.getFile());
          } else if (entry.kind === 'directory') {
            await walk(entry);
          }
        }
      }
      await walk(dir);
      if (!files.length) { toast('这个文件夹里没有 PDF'); return; }
      await addFiles(files);
    } catch (err) {
      if (err && err.name !== 'AbortError') { console.error(err); toast('读取文件夹失败'); }
    }
  });

  els.layoutSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.layout === state.layout) return;
    const anchor = getAnchor();          // 必须在改 layout 之前取
    state.layout = b.dataset.layout;
    diffCache.clear();
    regenerate(anchor);
    updateToolbar();
    renderRail();
  });

  els.colsSelect.addEventListener('change', () => {
    state.columns = Number(els.colsSelect.value) || 0;
    if (state.layout === 'side') regenerate();
  });

  els.syncBtn.addEventListener('click', () => {
    state.syncScroll = !state.syncScroll;
    updateToolbar();
  });

  els.zoomIn.addEventListener('click', () => stepZoom(1.2));
  els.zoomOut.addEventListener('click', () => stepZoom(1 / 1.2));
  els.zoomLabel.addEventListener('click', () => setZoom('custom', CSS_UNITS));
  els.zoomMode.addEventListener('change', () => setZoom(els.zoomMode.value));

  els.pagePrev.addEventListener('click', () => goToPage(state.page - 1));
  els.pageNext.addEventListener('click', () => goToPage(state.page + 1));
  els.pageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      goToPage(Number(els.pageInput.value) || 1);
      els.pageInput.blur();
    }
  });
  els.pageInput.addEventListener('focus', () => els.pageInput.select());
  els.pageInput.addEventListener('blur', () => updatePageIndicator());

  els.diffBtn.addEventListener('click', () => {
    state.diff = !state.diff;
    updateToolbar();
    if (!state.diff) { clearDiffLayers(); }
    else if (state.layout === 'side') refreshDiffs();
    else rebuildOverlayLayers();
    invalidateScan();
    startScan();
  });
  els.diffMode.addEventListener('change', () => {
    state.diffMode = els.diffMode.value;
    updateToolbar();
    if (!state.diff) return;
    if (state.layout === 'side') refreshDiffs();
    else rebuildOverlayLayers();
    invalidateScan();
    startScan();
  });

  let sensBurst = 0;
  els.diffSens.addEventListener('input', () => {
    state.diffSens = Number(els.diffSens.value);
    clearTimeout(sensBurst);
    sensBurst = setTimeout(() => {
      if (!state.diff) return;
      if (state.layout === 'side') refreshDiffs();
      else rebuildOverlayLayers();
      invalidateScan();
      startScan();
    }, 220);
  });

  els.sidebarBtn.addEventListener('click', () => {
    els.sidebar.classList.toggle('collapsed');
    els.sidebarBtn.classList.toggle('on', !els.sidebar.classList.contains('collapsed'));
    state.sidebarCollapsed = els.sidebar.classList.contains('collapsed');
    saveSettings();
    onResize();
  });

  els.overlayModeSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    state.overlayMode = b.dataset.mode;
    updateToolbar();
    renderSidebar();
    rebuildOverlayLayers();
  });
  els.chkColorize.addEventListener('change', () => {
    state.colorize = els.chkColorize.checked;
    rebuildOverlayLayers();
  });
  els.wipeDoc.addEventListener('change', () => {
    state.wipeDocId = els.wipeDoc.value;
    rebuildOverlayLayers();
  });

  els.reportBtn.addEventListener('click', () => { openExportModal(); });
  els.exOk.addEventListener('click', submitExportModal);
  els.exCancel.addEventListener('click', closeExportModal);
  els.exModal.addEventListener('pointerdown', (e) => { if (e.target === els.exModal) closeExportModal(); });
  for (const inp of [els.exRange, els.exMax]) {
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); submitExportModal(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeExportModal(); }
    });
  }

  // 像素容错 / 忽略页眉页脚：改动后重算差异。输入框防抖
  const reDiff = () => {
    updateToolbar();
    if (!state.diff) return;
    if (state.layout === 'side') refreshDiffs();
    else rebuildOverlayLayers();
    invalidateScan();
    startScan();
  };
  els.chkPixTol.addEventListener('change', () => { state.pixTol = els.chkPixTol.checked; reDiff(); });
  const ignoreBurst = debounce(reDiff, 350);
  const bindIgnore = (input, key) => input.addEventListener('input', () => {
    state[key] = clamp(Math.round(Number(input.value) || 0), 0, 30);
    ignoreBurst();
  });
  bindIgnore(els.ignoreTop, 'ignoreTop');
  bindIgnore(els.ignoreBottom, 'ignoreBottom');

  els.rpClose.addEventListener('click', () => closeReport());
  els.rpDownload.addEventListener('click', () => {
    if (currentReport) downloadText(currentReportName + '.html', currentReport);
  });
  els.rpCsv.addEventListener('click', () => {
    if (currentCsv) downloadText(currentReportName + '.csv', currentCsv, 'text/csv');
  });
  els.rpPrint.addEventListener('click', () => {
    try {
      els.reportFrame.contentWindow.focus();
      els.reportFrame.contentWindow.print();
    } catch (err) { console.warn(err); toast('打印失败，可改用下载 HTML'); }
  });
  els.chkDiffOnly.addEventListener('change', () => {
    state.diffOnly = els.chkDiffOnly.checked;
    renderRail();
  });
  els.rail.addEventListener('click', (e) => {
    const tick = e.target.closest('.rail-tick');
    if (tick) { goToPage(Number(tick.dataset.page)); return; }
    const b = e.target.closest('[data-railnav]');
    if (b) jumpSpot(b.dataset.railnav === 'next' ? 1 : -1);
  });
  els.spotPrev.addEventListener('click', () => jumpSpot(-1));
  els.spotNext.addEventListener('click', () => jumpSpot(1));

  els.docList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const row = btn.closest('.doc-row');
    const id = row.dataset.id;
    const act = btn.dataset.act;
    if (act === 'base') setBase(id);
    else if (act === 'vis') toggleVisible(id);
    else if (act === 'del') removeDoc(id);
    else if (act === 'align') autoAlign(id);
  });

  els.stage.addEventListener('click', (e) => {
    if (e.target.closest('#empty-open')) els.fileInput.click();
    else if (e.target.closest('#empty-sample')) loadSamples();
    else if (e.target.closest('#empty-show-all')) {
      state.docs.forEach((d) => { d.visible = true; });
      renderAll();
    }
  });

  // drag & drop
  let dragDepth = 0;
  const showDrop = () => els.dropOverlay.classList.remove('hidden');
  const hideDrop = () => els.dropOverlay.classList.add('hidden');
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    dragDepth++;
    showDrop();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hideDrop();
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer) { e.dataTransfer.dropEffect = 'copy'; e.preventDefault(); }
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    hideDrop();
    const dt = e.dataTransfer;
    if (!dt) return;
    const entries = [...(dt.items || [])]
      .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
      .filter(Boolean);
    if (entries.length) {
      const out = [];
      const walk = async (entry, depth) => {
        if (depth > 6) return;
        if (entry.isFile) {
          const f = await new Promise((res, rej) => entry.file(res, rej));
          f.relPath = entry.fullPath;
          out.push(f);
        } else if (entry.isDirectory) {
          const reader = entry.createReader();
          const all = [];
          const readChunk = () => new Promise((res, rej) => reader.readEntries(res, rej));
          let chunk;
          do {
            chunk = await readChunk();
            all.push(...chunk);
          } while (chunk.length);
          for (const en of all) await walk(en, depth + 1);
        }
      };
      for (const en of entries) await walk(en, 0);
      if (out.length) {
        const pdfs = out.filter((f) => /\.pdf$/i.test(f.name));
        if (pdfs.length !== out.length) {
          setStatus(`忽略 ${out.length - pdfs.length} 个非 PDF 文件`);
        }
        await addFiles(pdfs);
      } else {
        toast('没有找到 PDF 文件');
      }
    } else if (dt.files && dt.files.length) {
      await addFiles(dt.files);
    }
  });

  // keyboard
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (!e.key) return;                 // 浏览器自动填充会触发没有 key 的 keydown
    if (mod && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      els.fileInput.click();
    } else if (mod && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      stepZoom(1.2);
    } else if (mod && e.key === '-') {
      e.preventDefault();
      stepZoom(1 / 1.2);
    } else if (e.altKey && (e.key === 'ArrowRight' || e.key === ']')) {
      e.preventDefault();
      jumpSpot(1);
    } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === '[')) {
      e.preventDefault();
      jumpSpot(-1);
    } else if (!mod && e.key === ']') {
      e.preventDefault();
      jumpSpot(1);
    } else if (!mod && e.key === '[') {
      e.preventDefault();
      jumpSpot(-1);
    } else if (!mod && (e.key === 'ArrowRight' || e.key === 'PageDown')) {
      e.preventDefault();
      goToPage(state.page + 1);
    } else if (!mod && (e.key === 'ArrowLeft' || e.key === 'PageUp')) {
      e.preventDefault();
      goToPage(state.page - 1);
    } else if (!mod && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      setZoom('fit-width');
    } else if (!mod && !e.altKey && (e.key === 'd' || e.key === 'D')) {
      els.diffBtn.click();
    } else if (e.key === 'Escape') {
      if (!els.reportOverlay.hidden) closeReport();
      if (!els.exModal.hidden) closeExportModal();
      hideDrop();
    }
  });

  new ResizeObserver(debounce(onResize, 120)).observe(els.stage);
}

/* ------------------------------------------------------------------ *
 *  boot
 * ------------------------------------------------------------------ */
function applyUrlParams() {
  const p = new URLSearchParams(location.search);
  if (p.get('layout') === 'overlay') state.layout = 'overlay';
  if (p.get('layout') === 'side') state.layout = 'side';
  if (p.get('page')) state.page = Math.max(1, Number(p.get('page')) || 1);
  if (p.has('diff')) state.diff = p.get('diff') !== '0';
  if (p.get('diffmode') === 'pixel') state.diffMode = 'pixel';
  if (p.get('diffmode') === 'text') state.diffMode = 'text';
  if (p.get('overlay') === 'wipe') state.overlayMode = 'wipe';
  if (p.get('colorize') === '1') state.colorize = true;
  if (p.get('diffonly') === '1') state.diffOnly = true;
  if (p.get('pw') != null) state.pwOverride = p.get('pw');   // 测试/脚本用：跳过密码弹窗
}

async function boot() {
  bindEvents();
  loadSettings();
  applyUrlParams();
  els.sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
  els.sidebarBtn.classList.toggle('on', !state.sidebarCollapsed);
  updateToolbar();
  const p = new URLSearchParams(location.search);
  if (p.has('demo')) {
    setStatus('正在载入示例 PDF…', { spinner: true });
    await loadSamples();
    if (p.get('demo') === '4') {
      try {
        const res = await fetch('./samples/D.pdf');
        const buf = await res.arrayBuffer();
        await addPdfBuffer('示例 D · 市场部版本.pdf', buf, buf.byteLength);
        renderAll();
      } catch {}
    }
  }
  if (p.has('open')) {
    // 内部/脚本用：?open=samples/A.pdf,samples/B.pdf 直接按 URL 载入
    setStatus('正在载入文档…', { spinner: true });
    for (const u of p.get('open').split(',').map((x) => x.trim()).filter(Boolean)) {
      try {
        const res = await fetch(u);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const buf = await res.arrayBuffer();
        const name = decodeURIComponent(u.split('/').pop() || 'document.pdf');
        await addPdfBuffer(name, buf, buf.byteLength);
      } catch (err) {
        console.error(err);
        toast('无法载入 ' + u);
      }
    }
    renderAll();
  }
  if (!state.docs.length) els.stage.appendChild(emptyState());
  setStatus(state.docs.length ? `已载入 ${state.docs.length} 个文档` : '就绪');
  startHeartbeat();
}

/* 心跳：页面开着时请求 /healthz，既保住本地服务不被空闲回收，
   也能在服务已经退出时（比如标签页放了很久）提示用户重新打开 */
function startHeartbeat() {
  let miss = 0;
  setInterval(async () => {
    try {
      const r = await fetch('./healthz', { cache: 'no-store' });
      if (!r.ok) throw new Error('bad');
      miss = 0;
    } catch (err) {
      miss++;
      if (miss >= 3 && !/服务已停止/.test(els.statusText.textContent)) {
        setStatus('本地服务已停止：刷新页面前请重新双击「PDF 对比.app」');
      }
    }
  }, 60000);
}

window.__pdfcompare = {
  state, renderRaster, buildDiffOverlay, getTextLines, lcsMatched, renderPageCanvas,
  applyShifts, physOf, goToPage, invalidateScan, startScan, buildReportHtml,
  diffIndex, pageHasDiff, segmentDiff, addPdfBuffer, openPdf, renderAll, totalPages,
  diffSpots, jumpSpot, spotCursor, updateSpotLabel, currentPos, flashSpot,
  autoAlign, estimateShift, parsePageRange, toCsv, hasPage, baseDoc, computeMask,
};

boot().catch((err) => {
  console.error(err);
  setStatus('启动失败：' + (err.message || err));
  toast('启动失败，请刷新页面');
});
