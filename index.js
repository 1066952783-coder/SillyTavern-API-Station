/* 模型驿站 / 渠道轮换台（API模型管家） v0.3.1
 * 全自动优先：自动抓站子公开测速/成功率/定价渠道，自动打分排线路、自动切换；
 * 抓不到退回真实生成记录。余额可自动拉也可手动调；大小面板（贴边书签小窗）；
 * 综合日志；备份导入先预览、合并/覆盖、导入前自动留底可退回。
 * 更新参照抽卡插件：打开面板静默检测只提醒，单独更新热切换不刷新，只升不降。
 * 原理：把选中的站子地址+模型写进酒馆 Custom（OpenAI兼容）连接，密钥写进酒馆密钥库。
 * 自动切换只换好"下一条"，不自动重发已失败消息，避免重复扣费。
 * 密钥只存本机与酒馆密钥库，不进日志。截图前请遮住密钥行。插件与脚本二选一，不要双开。
 */
(function () {
  'use strict';
  var VERSION = '0.3.1';
  var STORE_KEY = 'api_channel_switcher_v1';
  var hostWin = window;
  try { if (window.parent && window.parent !== window && window.parent.document) hostWin = window.parent; } catch (e) {}
  var doc = hostWin.document;
  var HOT_KEY = 'api_channel_switcher_hotcode_v1';
  var UPDATE_REPO = '1066952783-coder/SillyTavern-API-Station';
  var CHANGELOG = [
    ['0.3.1', '接上检测/模型广场通道：一键智能导入贴网址自动检测补全（定价/可用率/模型/余额），每站可填自己的检测网址、官网、备用地址和快捷链接（只存本地），算钱四格自动填，导入后自动检测。'],
    ['0.3.0', '全自动大升级：自动抓站子测速/成功率/定价并自动排线路切换，额度单价与复合算钱，颜色对比根修（字更深更清），打字防抖不卡，首屏改自动仪表盘。'],
    ['0.2.1', '加上抽卡插件同款更新：打开面板静默检测只提醒、单独更新热切换不刷新、只升不降，站子/钥匙/方案更新不丢。'],
    ['0.2.0', '大小面板（书签小窗）、多套跨站方案、测速/成功率/自动建议、手动余额、综合日志、备份预览合并覆盖退回。'],
    ['0.1.0', '第一版：渠道/多模型/多密钥、比例轮换、报错自动换、风味标签、备份。']
  ];
  function cmpVer(a, b) {
    var pa = String(a || '0').split('.'), pb = String(b || '0').split('.');
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      var d = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }
  // 热更新缓存优先：缓存比本体新才用它，低版本缓存丢弃；缓存坏了删掉走本体，绝不卡死
  try {
    var hotRaw = hostWin.localStorage.getItem(HOT_KEY);
    if (hotRaw) {
      var hot = JSON.parse(hotRaw);
      if (hot && hot.code && cmpVer(hot.version, VERSION) > 0) {
        try { (0, eval)(hot.code); return; }
        catch (hotErr) { try { hostWin.localStorage.removeItem(HOT_KEY); } catch (e2) {} }
      } else if (hot && cmpVer(hot.version, VERSION) < 0) { // 与当前版相等的缓存要留着：本体还是旧版时刷新靠它
        try { hostWin.localStorage.removeItem(HOT_KEY); } catch (e3) {}
      }
    }
  } catch (e) {}
  var prev = hostWin.__apiChannelSwitcher;
  if (prev && prev.version && cmpVer(prev.version, VERSION) > 0) return;
  if (prev && prev.destroy) { try { prev.destroy(); } catch (e) {} }

  var destroyed = false, patrolTimer = null, balanceTimer = null, pendingTimer = null;
  var pendingRotate = false, lastErrorSwitchAt = 0, lastProbeAt = 0;
  var editingId = null, draft = null, pickerModels = [], confirmDeleteId = null;
  var activeTab = 'home', logFilter = 'all', logQuery = '', flavorQuery = '';
  var schemeEditingId = null, schemeDraft = null, confirmDeleteSchemeId = null;
  var balanceEditId = '', importPending = null, importMode = 'merge', clearLogArmed = false;
  var statusResult = null, speedTesting = false;
  var saveTimer = null, refreshTimer = null, probeTimer = null, searchTimer = null, lastInputAt = 0;
  var perf = { renders: 0, saves: 0, inputEvents: 0 };
  var calcChannelId = '', calcModelId = '';
  var showManualSchemes = false, hubImportPending = null, hubImportMode = 'merge';
  var smartOpen = false, smartRunning = false, smartCancel = false, smartLog = [], smartResult = null, lastAutoDetect = null;
  var suppressLockOnce = false;
  var updateState = { status: 'idle', latestVersion: '', message: '', progress: 0, stage: '', checkedAt: 0 };
  var updateAbort = null, lastSilentCheckAt = 0;
  var originalFetch = hostWin.fetch ? hostWin.fetch.bind(hostWin) : null;

  function ctx() { try { return hostWin.SillyTavern && hostWin.SillyTavern.getContext ? hostWin.SillyTavern.getContext() : null; } catch (e) { return null; } }
  function $(id) { return doc.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uid() { return 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function nowText() { var d = new Date(); return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function maskKey(k) { k = String(k || ''); if (!k) return '（空）'; if (k.length <= 8) return '••••'; return k.slice(0, 3) + '••••' + k.slice(-4); }
  function sanitize(text) { return String(text || '').replace(/sk-[A-Za-z0-9_\-]{6,}/g, function (m) { return maskKey(m); }).replace(/Bearer\s+[A-Za-z0-9_\-\.]{8,}/gi, 'Bearer ••••').replace(/(access[_-]?token|accountToken)["'\s:=]+[A-Za-z0-9_\-\.]{6,}/gi, '$1 ••••'); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function numOr(v, d) { var n = Number(v); return isFinite(n) ? n : d; }

  /* ---------- 状态与迁移（兼容 v0.1 存档） ---------- */
  function defaultSettings() {
    return { autoRotate: true, rotateMode: 'weighted', errorThreshold: 2, autoSwitchOnError: true,
      switchKeyOnError: true, crossChannelFallback: true, balanceAuto: true, balanceIntervalMin: 30,
      slowThresholdSec: 20, autoSwitchSlow: true, pickMode: 'balanced', demoteLowSuccess: true,
      backupIncludeKeys: false, miniTheme: 'follow', miniOpacity: 100, updateDismissedVersion: '', updateSeenVersion: '',
      fullAuto: true, lockedEntry: '', calcPaidCny: '', calcGotQuota: '', calcAvgChars: 3000,
      webdavEnabled: false, webdavUrl: '', webdavUser: '', webdavPass: '', webdavPath: '', webdavEncryptPass: '', webdavLastAt: '', webdavLastTs: 0,
      miniPos: { top: 70, right: 12, width: 308, height: 0 }, bookmarkTop: 210 };
  }
  function defaultState() {
    return { channels: [], schemes: [], activeSchemeId: '', activeChannelId: '', activeModelId: '', activeKeyId: '',
      settings: defaultSettings(), rotation: { cw: {} }, log: [], restorePoints: [], cooldowns: {}, savedAt: '' };
  }
  function normalizeChannel(ch) {
    ch = ch && typeof ch === 'object' ? ch : {};
    ch.id = ch.id || uid(); ch.name = ch.name || '没名字的站子'; ch.baseUrl = ch.baseUrl || '';
    ch.flavor = ch.flavor || ''; ch.suitable = ch.suitable || ''; ch.tags = ch.tags || ''; ch.note = ch.note || '';
    ch.balancePath = ch.balancePath || '';
    ch.monitorUrl = ch.monitorUrl || ch.statusUrl || ''; ch.statusUrl = ch.monitorUrl;
    ch.homepage = ch.homepage || ''; ch.backupUrl = ch.backupUrl || '';
    ch.quickLinks = (Array.isArray(ch.quickLinks) ? ch.quickLinks : []).filter(function (q) { return q && q.url; }).map(function (q) { return { label: String(q.label || '快捷链接').slice(0, 30), url: String(q.url), note: String(q.note || '').slice(0, 80) }; }).slice(0, 8);
    ch.detectNote = ch.detectNote || '';
    ch.accountToken = ch.accountToken || ''; ch.accountUserId = ch.accountUserId || '';
    if (ch.enabled === undefined) ch.enabled = true;
    ch.keys = Array.isArray(ch.keys) ? ch.keys : [];
    ch.models = Array.isArray(ch.models) ? ch.models : [];
    ch.keys.forEach(function (k) { k.id = k.id || uid(); k.label = k.label || ''; k.value = k.value || ''; if (k.enabled === undefined) k.enabled = true; k.errorCount = k.errorCount || 0; });
    ch.models.forEach(function (m) {
      m.id = m.id || uid(); m.modelId = m.modelId || ''; m.alias = m.alias || ''; m.weight = Math.max(1, numOr(m.weight, 1));
      m.tags = m.tags || ''; m.note = m.note || ''; if (m.enabled === undefined) m.enabled = true;
      m.errorCount = m.errorCount || 0; m.successCount = m.successCount || 0;
      m.history = Array.isArray(m.history) ? m.history.slice(-50) : [];
      m.latencyMs = numOr(m.latencyMs, 0); m.latencySamples = m.latencySamples || 0;
      m.siteRate = (m.siteRate === '' || m.siteRate == null ? null : numOr(m.siteRate, null));
      m.siteMs = numOr(m.siteMs, 0); m.siteAvailable = m.siteAvailable === undefined ? null : m.siteAvailable;
      m.siteSource = m.siteSource || ''; m.siteAt = m.siteAt || ''; m.siteTs = m.siteTs || 0;
      m.siteSampleLow = !!m.siteSampleLow; m.siteStatusText = m.siteStatusText || '';
    });
    var pr = ch.pricing && typeof ch.pricing === 'object' ? ch.pricing : {};
    ch.pricing = { unitPriceCny: (pr.unitPriceCny === '' || pr.unitPriceCny == null ? '' : numOr(pr.unitPriceCny, '')),
      source: pr.source || '', updatedAt: pr.updatedAt || '', updatedTs: pr.updatedTs || 0,
      groupRatio: Math.max(0.01, numOr(pr.groupRatio, 1)), quotaPerCny: numOr(pr.quotaPerCny, 0),
      paidCny: pr.paidCny === '' || pr.paidCny == null ? '' : numOr(pr.paidCny, ''),
      gotQuota: pr.gotQuota === '' || pr.gotQuota == null ? '' : numOr(pr.gotQuota, ''),
      modelPrices: pr.modelPrices && typeof pr.modelPrices === 'object' ? pr.modelPrices : {}, quotaPerUnit: numOr(pr.quotaPerUnit, 0), displayRatio: pr.displayRatio || '' };
    var pb = ch.probe && typeof ch.probe === 'object' ? ch.probe : {};
    ch.probe = { status: pb.status || 'unknown', source: pb.source || '', endpoint: pb.endpoint || '',
      checkedAt: pb.checkedAt || '', checkedTs: pb.checkedTs || 0, message: pb.message || '', failText: pb.failText || '' };
    var mb = ch.manualBalance && typeof ch.manualBalance === 'object' ? ch.manualBalance : {};
    ch.manualBalance = { value: (mb.value === '' || mb.value == null ? '' : numOr(mb.value, '')), unit: mb.unit || '¥',
      lowThreshold: (mb.lowThreshold === '' || mb.lowThreshold == null ? '' : numOr(mb.lowThreshold, '')),
      perChat: (mb.perChat === '' || mb.perChat == null ? '' : numOr(mb.perChat, '')),
      autoDeduct: !!mb.autoDeduct, manualFirst: mb.manualFirst !== false,
      source: mb.source || (ch.balanceText ? 'auto' : ''), updatedAt: mb.updatedAt || ch.balanceAt || '', updatedTs: mb.updatedTs || ch.balanceTs || 0 };
    ch.balanceText = ch.balanceText || ''; ch.balanceAt = ch.balanceAt || ''; ch.balanceTs = ch.balanceTs || 0;
    ch.siteLatencyMs = numOr(ch.siteLatencyMs, 0);
    return ch;
  }
  function normalizeScheme(s) {
    s = s && typeof s === 'object' ? s : {};
    s.id = s.id || uid(); s.name = s.name || '没名字的方案';
    s.mode = ['error', 'weighted', 'both'].indexOf(s.mode) >= 0 ? s.mode : 'both';
    s.errorThreshold = Math.max(1, Math.min(10, numOr(s.errorThreshold, 2)));
    s.cooldownMin = Math.max(0, Math.min(240, numOr(s.cooldownMin, 10)));
    s.balanceThreshold = (s.balanceThreshold === '' || s.balanceThreshold == null ? '' : numOr(s.balanceThreshold, ''));
    s.auto = !!s.auto;
    s.route = Array.isArray(s.route) ? s.route.filter(function (r) { return r && r.channelId && r.modelId; }).map(function (r) {
      return { channelId: r.channelId, modelId: r.modelId, weight: Math.max(1, numOr(r.weight, 1)) };
    }) : [];
    return s;
  }
  function migrateState(raw) {
    var d = defaultState();
    if (!raw || typeof raw !== 'object') return d;
    d.channels = (Array.isArray(raw.channels) ? raw.channels : []).map(normalizeChannel);
    d.schemes = (Array.isArray(raw.schemes) ? raw.schemes : []).map(normalizeScheme);
    d.activeSchemeId = raw.activeSchemeId || ''; d.activeChannelId = raw.activeChannelId || '';
    d.activeModelId = raw.activeModelId || ''; d.activeKeyId = raw.activeKeyId || '';
    d.settings = Object.assign(defaultSettings(), raw.settings || {});
    d.settings.miniPos = Object.assign(defaultSettings().miniPos, (raw.settings && raw.settings.miniPos) || {});
    d.rotation = raw.rotation && raw.rotation.cw ? raw.rotation : { cw: {} };
    d.log = (Array.isArray(raw.log) ? raw.log : []).slice(0, 200).map(function (l) {
      return { t: l.t || '', ts: l.ts || 0, type: l.type || 'sys', text: sanitize(l.text || '') };
    });
    d.restorePoints = Array.isArray(raw.restorePoints) ? raw.restorePoints.slice(0, 5) : [];
    d.cooldowns = raw.cooldowns && typeof raw.cooldowns === 'object' ? raw.cooldowns : {};
    d.savedAt = raw.savedAt || '';
    // v0.1 升级：已有渠道但没方案时，用现有模型自动排一条线路，不丢旧设置
    if (!d.schemes.length && d.channels.length) {
      var route = [];
      d.channels.forEach(function (ch) { ch.models.filter(function (m) { return m.enabled !== false && m.modelId; }).forEach(function (m) { route.push({ channelId: ch.id, modelId: m.id, weight: m.weight }); }); });
      if (route.length) {
        var sc = normalizeScheme({ name: '我的线路（从旧版带过来的）', mode: 'both', errorThreshold: d.settings.errorThreshold, route: route });
        d.schemes.push(sc); d.activeSchemeId = sc.id;
      }
    }
    if (d.activeSchemeId && !d.schemes.some(function (s) { return s.id === d.activeSchemeId; })) d.activeSchemeId = d.schemes.length ? d.schemes[0].id : '';
    return d;
  }
  function loadState() {
    try {
      var raw = hostWin.localStorage.getItem(STORE_KEY);
      if (raw) return migrateState(JSON.parse(raw));
    } catch (e) {
      try { hostWin.localStorage.setItem(STORE_KEY + '_broken_backup', hostWin.localStorage.getItem(STORE_KEY) || ''); } catch (e2) {}
    }
    return defaultState();
  }
  var state = loadState();
  function saveState() {
    perf.saves++;
    state.savedAt = nowText();
    try { hostWin.localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
    var el = $('acs-saved'); if (el) el.textContent = '● 已自动保存 · ' + state.savedAt;
  }
  // 打字时用这个：800ms 防抖，不每键写大 JSON、不重渲染
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveTimer = null; saveState(); }, 800);
  }
  function isTyping() {
    var a = doc.activeElement;
    return !!(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') && Date.now() - lastInputAt < 1500);
  }
  var LOG_TYPES = { switch: '换线', err: '报错', balance: '余额', key: '钥匙', sys: '保存/导入', speed: '测速', update: '更新' };
  function addLog(type, text) {
    if (!LOG_TYPES[type]) { text = type; type = 'sys'; }
    state.log.unshift({ t: nowText(), ts: Date.now(), type: type, text: sanitize(text).slice(0, 400) });
    state.log = state.log.slice(0, 200);
    saveState();
  }
  function toast(text) {
    text = sanitize(text);
    try { if (hostWin.toastr && hostWin.toastr.info) { hostWin.toastr.info(text, '模型驿站'); } } catch (e) {}
    var el = $('acs-status'); if (el) { el.textContent = text; el.style.display = 'block'; }
    var mel = $('acs-mini-status'); if (mel) mel.textContent = text;
  }

  /* ---------- 查找 ---------- */
  function findChannel(id) { return state.channels.filter(function (c) { return c.id === id; })[0] || null; }
  function activeChannel() { return findChannel(state.activeChannelId); }
  function enabledModels(ch) { return (ch && ch.models || []).filter(function (m) { return m.enabled !== false && m.modelId; }); }
  function enabledKeys(ch) { return (ch && ch.keys || []).filter(function (k) { return k.enabled !== false && k.value; }); }
  function findModel(ch, id) { return ch ? (ch.models || []).filter(function (m) { return m.id === id; })[0] || null : null; }
  function findKey(ch, id) { return ch ? (ch.keys || []).filter(function (k) { return k.id === id; })[0] || null : null; }
  function modelLabel(m) { return m ? (m.alias || m.modelId) : '未选模型'; }
  function keyLabel(k) { return k ? (k.label || maskKey(k.value)) : '未选密钥'; }
  function activeScheme() { return state.schemes.filter(function (s) { return s.id === state.activeSchemeId; })[0] || null; }
  function normalizeBase(url) {
    var u = String(url || '').trim(); if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  }
  function originOf(url) { try { var a = doc.createElement('a'); a.href = url; return a.protocol + '//' + a.host; } catch (e) { return ''; } }
  function chips(text, cls) {
    return String(text || '').split(/[,，、\s]+/).filter(Boolean).map(function (t) { return '<span class="acs-chip ' + (cls || '') + '">' + esc(t) + '</span>'; }).join('');
  }
  function tagList() {
    var set = {};
    state.channels.forEach(function (ch) {
      [ch.flavor, ch.suitable, ch.tags].join(' ').split(/[,，、\s]+/).filter(Boolean).forEach(function (t) { set[t] = 1; });
      ch.models.forEach(function (m) { String(m.tags || '').split(/[,，、\s]+/).filter(Boolean).forEach(function (t) { set[t] = 1; }); });
    });
    return Object.keys(set).slice(0, 40);
  }

  /* ---------- 成功率 / 速度 / 排行 / 建议 ---------- */
  function successRate(m) {
    var h = (m && m.history) || [];
    if (!h.length) return { rate: null, samples: 0, wins: 0, reliable: false };
    var wins = h.filter(function (x) { return x === 1; }).length;
    return { rate: Math.round(wins / h.length * 100), samples: h.length, wins: wins, reliable: h.length >= 10 };
  }
  function recordResult(m, ok, latencyMs) {
    if (!m) return;
    m.history = (m.history || []).concat([ok ? 1 : 0]).slice(-50);
    if (ok) { m.successCount = (m.successCount || 0) + 1; m.errorCount = 0; }
    else m.errorCount = (m.errorCount || 0) + 1;
    if (latencyMs && latencyMs > 0) {
      var n = m.latencySamples || 0;
      m.latencyMs = Math.round(((m.latencyMs || 0) * n + latencyMs) / (n + 1));
      m.latencySamples = n + 1;
    }
  }
  function allEntries() {
    var out = [];
    state.channels.filter(function (c) { return c.enabled !== false; }).forEach(function (ch) {
      enabledModels(ch).forEach(function (m) { if (enabledKeys(ch).length) out.push({ channel: ch, model: m, weight: m.weight }); });
    });
    return out;
  }
  /* ---------- 定价 / 额度单价 / 复合计算 ---------- */
  function fmtMoney(n) {
    if (n == null || !isFinite(Number(n))) return '—';
    n = Number(n);
    if (n === 0) return '¥0';
    if (Math.abs(n) < 0.01) return '¥' + n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    if (Math.abs(n) < 1) return '¥' + n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
    return '¥' + (Math.round(n * 100) / 100);
  }
  function unitPrice(ch) {
    var pr = ch && ch.pricing;
    if (!pr) return null;
    if (pr.unitPriceCny !== '' && pr.unitPriceCny != null && Number(pr.unitPriceCny) > 0) return Number(pr.unitPriceCny);
    if (pr.quotaPerCny > 0) return 1 / pr.quotaPerCny;
    if (pr.paidCny !== '' && pr.gotQuota !== '' && Number(pr.gotQuota) > 0) return Number(pr.paidCny) / Number(pr.gotQuota);
    return null;
  }
  function calcRecharge(paidCny, gotQuota) {
    paidCny = Number(paidCny); gotQuota = Number(gotQuota);
    if (!isFinite(paidCny) || !isFinite(gotQuota) || gotQuota <= 0) return null;
    return { paidCny: paidCny, gotQuota: gotQuota, unitPriceCny: paidCny / gotQuota, quotaPerCny: paidCny > 0 ? gotQuota / paidCny : 0 };
  }
  function setManualUnitPrice(ch, paidCny, gotQuota, groupRatio) {
    var c = calcRecharge(paidCny, gotQuota);
    if (!ch || !c) return null;
    ch.pricing.paidCny = c.paidCny; ch.pricing.gotQuota = c.gotQuota;
    ch.pricing.unitPriceCny = c.unitPriceCny; ch.pricing.quotaPerCny = c.quotaPerCny;
    if (groupRatio != null && Number(groupRatio) > 0) ch.pricing.groupRatio = Number(groupRatio);
    ch.pricing.source = 'manual'; ch.pricing.updatedAt = nowText(); ch.pricing.updatedTs = Date.now();
    saveState();
    addLog('balance', '手动定价：' + ch.name + ' 充 ' + fmtMoney(c.paidCny) + ' 得 ' + c.gotQuota + ' 额度，每额度约 ' + fmtMoney(c.unitPriceCny) + '（估算）。');
    return c;
  }
  function modelPrice(ch, m) {
    if (!ch || !m) return null;
    var mp = (ch.pricing.modelPrices || {})[m.modelId] || (ch.pricing.modelPrices || {})[m.id] || fuzzyPrice(ch, m.modelId);
    return mp || null;
  }
  // 返回额度口径：input/output 为 额度/千token，perCall 为 额度/次；都已含分组倍率
  function quotaPrice(ch, m) {
    var mp = modelPrice(ch, m); if (!mp) return null;
    var g = Math.max(0.01, numOr(ch.pricing.groupRatio, 1)) * Math.max(0.01, numOr(mp.groupRatio, 1));
    if (mp.perCall != null && Number(mp.perCall) > 0) return { perCall: Number(mp.perCall) * g, input: null, output: null, source: mp.source || ch.pricing.source || '' };
    var inp = mp.input != null ? Number(mp.input) : null;
    var out = mp.output != null ? Number(mp.output) : (inp != null ? inp * numOr(mp.completionRatio, 1) : null);
    if (inp == null && out == null) return null;
    return { perCall: null, input: inp == null ? null : inp * g, output: out == null ? null : out * g, source: mp.source || ch.pricing.source || '' };
  }
  function blendedQuotaPer1k(ch, m) {
    var q = quotaPrice(ch, m); if (!q || q.perCall != null) return null;
    var inp = q.input == null ? q.output : q.input, out = q.output == null ? q.input : q.output;
    return (inp * 2 + out) / 3; // 估算：输入:输出约 2:1
  }
  function tokensForChars(chars) { return Math.max(0, Number(chars) || 0) * 0.75; } // 估算：1字约0.75 token
  function costForChars(ch, m, chars) {
    var up = unitPrice(ch), q = quotaPrice(ch, m);
    if (up == null || !q) return null;
    if (q.perCall != null) {
      var perChat = q.perCall * up;
      var avg = Math.max(1, numOr(state.settings.calcAvgChars, 3000));
      return { cny: perChat * (Math.max(0, Number(chars) || 0) / avg), quota: q.perCall * (Math.max(0, Number(chars) || 0) / avg), perCallCny: perChat };
    }
    var quota = blendedQuotaPer1k(ch, m) * tokensForChars(chars) / 1000;
    return { cny: quota * up, quota: quota, perCallCny: null };
  }
  function costPer10k(ch, m) { var c = costForChars(ch, m, 10000); return c ? c.cny : null; }
  function calcModelCost(ch, m, avgChars) {
    avgChars = Math.max(1, numOr(avgChars, state.settings.calcAvgChars || 3000));
    var q = quotaPrice(ch, m), up = unitPrice(ch);
    if (!q) return null;
    var per1kQuota = blendedQuotaPer1k(ch, m);
    var chat = costForChars(ch, m, avgChars);
    var tenK = costForChars(ch, m, 10000);
    return { quota: q, unitPriceCny: up, blendedQuotaPer1k: per1kQuota,
      cnyPer1k: (up != null && per1kQuota != null) ? per1kQuota * up : (q.perCall != null && up != null ? null : null),
      cnyPer10kChars: tenK ? tenK.cny : null, cnyPerChat: chat ? chat.cny : null,
      quotaPerChat: chat ? chat.quota : null, avgChars: avgChars };
  }
  function balanceWorth(ch, m, avgChars) {
    var v = balanceValue(ch); if (v == null) return null;
    var unit = (ch.manualBalance && ch.manualBalance.unit) || '';
    var up = unitPrice(ch);
    var worth = null;
    if (unit === '¥') worth = v;
    else if (unit === '$') worth = null; // 不乱换汇率
    else if (up != null) worth = (unit === '积分' || unit === '额度') && ch.pricing.quotaPerUnit && Math.abs(v) < ch.pricing.quotaPerUnit ? v * ch.pricing.quotaPerUnit * up : v * up;
    var cost = m ? calcModelCost(ch, m, avgChars) : null;
    var chats = null;
    if (cost && cost.quotaPerChat > 0 && unit !== '¥' && unit !== '$') chats = Math.floor(((unit === '积分' || unit === '额度') && ch.pricing.quotaPerUnit && Math.abs(v) < ch.pricing.quotaPerUnit ? v * ch.pricing.quotaPerUnit : v) / cost.quotaPerChat);
    else if (cost && cost.cnyPerChat > 0 && worth != null) chats = Math.floor(worth / cost.cnyPerChat);
    return { balance: v, unit: unit, worthCny: worth, chats: chats, cost: cost };
  }
  function compareModelCosts(modelId, avgChars) {
    return allEntries().filter(function (e) { return e.model.modelId === modelId; })
      .map(function (e) { var c = calcModelCost(e.channel, e.model, avgChars); return { channel: e.channel, model: e.model, cost: c, cnyPer10k: c ? c.cnyPer10kChars : null }; })
      .sort(function (a, b) {
        if (a.cnyPer10k == null && b.cnyPer10k == null) return 0;
        if (a.cnyPer10k == null) return 1;
        if (b.cnyPer10k == null) return -1;
        return a.cnyPer10k - b.cnyPer10k;
      });
  }
  function pricingDisplay(ch) {
    var up = unitPrice(ch);
    if (up == null) return '额度单价还没数据（自动抓不到可在算钱里自己填）';
    return (ch.pricing.displayRatio ? ch.pricing.displayRatio + ' · ' : '') + '每额度点约 ' + fmtMoney(up) + '（' + (ch.pricing.source === 'manual' ? '自己填的' : '站子定价') + '，估算）';
  }
  function modelPriceDisplay(ch, m) {
    var c = calcModelCost(ch, m, state.settings.calcAvgChars);
    if (!c) return '';
    if (c.quota.perCall != null) return '约 ' + c.quota.perCall + ' 额度/次' + (c.cnyPerChat != null ? ' · ' + fmtMoney(c.cnyPerChat) + '/次（估算）' : '');
    var parts = [];
    if (c.quota.input != null) parts.push('入 ' + (Math.round(c.quota.input * 100) / 100) + ' 额度/千token');
    if (c.quota.output != null) parts.push('出 ' + (Math.round(c.quota.output * 100) / 100) + ' 额度/千token');
    if (c.cnyPer10kChars != null) parts.push(fmtMoney(c.cnyPer10kChars) + '/万字（估算）');
    return parts.join(' · ');
  }

  function stripModelPrefix(name) { return String(name || '').replace(/^\[[^\]]+\]\s*/, '').trim().toLowerCase(); }
  function fuzzyPrice(ch, modelId) {
    var prices = (ch && ch.pricing && ch.pricing.modelPrices) || {}, target = stripModelPrefix(modelId), hits = [];
    Object.keys(prices).forEach(function (k) { if (stripModelPrefix(k) === target && target) hits.push(prices[k]); });
    return hits.length === 1 ? hits[0] : null; // 多个同名不同渠道不乱配
  }
  function matchModel(ch, rowName) {
    var exact = ch.models.filter(function (m) { return m.modelId === rowName; });
    if (exact.length) return exact;
    var target = stripModelPrefix(rowName);
    var hits = ch.models.filter(function (m) { return stripModelPrefix(m.modelId) === target && target; });
    return hits.length === 1 ? hits : [];
  }
  function parseSiteStatus(data) {
    var d = data && data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data;
    if (!d || typeof d !== 'object') return null;
    function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
    var info = { price: num(d.price), quotaPerUnit: num(d.quota_per_unit || d.quotaPerUnit),
      systemName: d.system_name || d.systemName || '', serverAddress: d.server_address || d.serverAddress || '',
      checkinEnabled: !!d.checkin_enabled, quotaDisplayType: d.quota_display_type || '' };
    return (info.price != null || info.quotaPerUnit != null || info.systemName) ? info : null;
  }
  function parsePerfData(data) {
    var arr = data && data.data && Array.isArray(data.data.models) ? data.data.models
      : data && Array.isArray(data.models) ? data.models : Array.isArray(data) ? data : [];
    return arr.filter(function (x) { return x && (x.model_name || x.model); }).map(function (x) {
      var rate = Number(x.success_rate != null ? x.success_rate : x.availability);
      if (isFinite(rate) && rate <= 1 && rate > 0) rate = rate * 100;
      var tps = Number(x.avg_tps || 0), ms = Number(x.avg_latency_ms || x.latency_ms || 0);
      var low = (!isFinite(rate) || rate === 0) && !tps; // 0%且无吞吐多半没流量，标样本少不误杀
      return { model: String(x.model_name || x.model), rate: low ? null : (isFinite(rate) ? Math.round(rate * 10) / 10 : null),
        ms: ms > 0 ? Math.round(ms) : null, sampleLow: low,
        available: low ? null : (rate >= 50), statusText: x.status || (low ? '样本少' : rate >= 95 ? '正常' : rate >= 80 ? '良好' : rate >= 50 ? '波动' : '异常') };
    });
  }
  // 解析公开定价：new-api /api/pricing、通用 input/output price、倍率、充值比例
  function parsePricingData(data, statusInfo) {
    var out = { modelPrices: {}, groupRatio: null, quotaPerCny: 0, unitPriceCny: null, source: '站子定价接口' };
    if (!data || typeof data !== 'object') return out;
    var root = data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data;
    function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
    var gr = root.group_ratio || root.groupRatio || data.group_ratio || data.groupRatio;
    if (gr && typeof gr === 'object') {
      var gv = gr.default != null ? gr.default : gr[Object.keys(gr)[0]];
      if (num(gv) != null) out.groupRatio = num(gv);
    } else if (num(gr) != null) out.groupRatio = num(gr);
    var qpu = num(root.quota_per_unit || root.quotaPerUnit || data.quota_per_unit || (statusInfo && statusInfo.quotaPerUnit));
    var price = num(root.price || root.topup_price || root.recharge_price || (statusInfo && statusInfo.price));
    out.quotaPerUnit = qpu || 0;
    // new-api: quota_per_unit 常见 500000（=1美元额度点）；price 常见为每美元人民币价
    if (qpu && price && price > 0) { out.quotaPerCny = qpu / price; out.unitPriceCny = price / qpu; out.displayRatio = '¥1≈' + Math.round((1/price)*100)/100 + ' 额度'; }
    var ratio = num(root.recharge_ratio || root.topup_ratio || root.exchange_rate);
    if (ratio && ratio > 0 && !out.unitPriceCny) { out.quotaPerCny = ratio; out.unitPriceCny = 1 / ratio; }
    var arr = Array.isArray(data.data) ? data.data : Array.isArray(root.models) ? root.models : Array.isArray(root.pricing) ? root.pricing : Array.isArray(root) ? root : [];
    arr.forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var name = it.model_name || it.model || it.modelId || it.id || it.name;
      if (!name || typeof name !== 'string') return;
      var mp = { source: '站子定价接口' };
      var modelRatio = num(it.model_ratio != null ? it.model_ratio : it.ratio);
      var completion = num(it.completion_ratio != null ? it.completion_ratio : it.completionRatio);
      var perCall = num(it.model_price != null ? it.model_price : it.price_per_call != null ? it.price_per_call : it.per_call);
      var inp = num(it.input_price != null ? it.input_price : it.prompt_price != null ? it.prompt_price : it.input);
      var outp = num(it.output_price != null ? it.output_price : it.completion_price != null ? it.completion_price : it.output);
      if (perCall != null && perCall > 0 && (it.quota_type === 1 || it.model_price != null || it.price_per_call != null)) {
        // model_price 在 new-api 里是美元/次，换成额度点（500000点=1美元）仅当知道 quota_per_unit；否则按额度/次存
        mp.perCall = qpu ? perCall * qpu : perCall;
      } else if (modelRatio != null && modelRatio >= 0) {
        mp.input = modelRatio * 1000; // 额度点/千token
        mp.output = modelRatio * 1000 * (completion != null ? completion : 1);
        mp.completionRatio = completion;
      } else if (inp != null || outp != null) {
        // 通用字段多为每百万 token，换成每千
        mp.input = inp == null ? null : inp / 1000;
        mp.output = outp == null ? null : outp / 1000;
      } else return;
      var eg = it.enable_groups || it.groups;
      out.modelPrices[name] = mp;
    });
    return out;
  }
  function applyPricing(ch, parsed) {
    if (!ch || !parsed) return false;
    var changed = false;
    if (parsed.groupRatio != null && parsed.groupRatio > 0) { ch.pricing.groupRatio = parsed.groupRatio; changed = true; }
    if (ch.pricing.source !== 'manual' || ch.pricing.unitPriceCny === '') {
      if (parsed.unitPriceCny) { ch.pricing.unitPriceCny = parsed.unitPriceCny; ch.pricing.quotaPerCny = parsed.quotaPerCny || 0; changed = true; }
    }
    Object.keys(parsed.modelPrices || {}).forEach(function (k) { ch.pricing.modelPrices[k] = parsed.modelPrices[k]; changed = true; });
    if (parsed.quotaPerUnit) { ch.pricing.quotaPerUnit = parsed.quotaPerUnit; changed = true; }
    if (parsed.displayRatio) { ch.pricing.displayRatio = parsed.displayRatio; changed = true; }
    if (changed) {
      if (ch.pricing.source !== 'manual') ch.pricing.source = 'auto';
      ch.pricing.updatedAt = nowText(); ch.pricing.updatedTs = Date.now();
    }
    return changed;
  }

  /* ---------- 自动指标 / 打分 / 自动安排 ---------- */
  function entryMetrics(e) {
    var m = e.model, ch = e.channel;
    var real = successRate(m);
    var siteFresh = !m.siteSampleLow && m.siteRate != null && (!m.siteTs || Date.now() - m.siteTs < 24 * 3600000);
    var rate = null, rateSource = '还没数据';
    if (siteFresh && real.rate != null && real.reliable) { rate = Math.round(m.siteRate * 0.6 + real.rate * 0.4); rateSource = '站子渠道+实测'; }
    else if (siteFresh) { rate = m.siteRate; rateSource = m.siteSource || '站子渠道'; }
    else if (real.rate != null) { rate = real.rate; rateSource = '你的实测' + (real.reliable ? '' : '（还不准）'); }
    var ms = null, msSource = '';
    if (m.siteMs && m.latencyMs) { ms = Math.round(m.siteMs * 0.5 + m.latencyMs * 0.5); msSource = '站子+实测'; }
    else if (m.siteMs) { ms = m.siteMs; msSource = m.siteSource || '站子渠道'; }
    else if (m.latencyMs) { ms = m.latencyMs; msSource = '你的实测'; }
    else if (ch.siteLatencyMs) { ms = ch.siteLatencyMs; msSource = '敲门测速'; }
    return { rate: rate, rateSource: rateSource, samples: real.samples, ms: ms, msSource: msSource,
      available: m.siteAvailable, cost10k: costPer10k(ch, m), lowBalance: isLowBalance(ch, null),
      cooling: inCooldown(ch.id, m.id) };
  }
  function scoreEntry(e, mode, all) {
    var mt = entryMetrics(e);
    var rate = mt.rate == null ? 82 : mt.rate;
    var ms = mt.ms || 3000;
    var speedScore = Math.max(0, 100 - ms / 80);
    // 成本分：用真实换算 ¥/万字 在同批里相对打分；没定价给中性分但略扣
    var costScore = 45;
    if (mt.cost10k != null) {
      var costs = (all || allEntries()).map(function (x) { return costPer10k(x.channel, x.model); }).filter(function (x) { return x != null && x > 0; });
      if (costs.length > 1) {
        var mn = Math.min.apply(null, costs), mx = Math.max.apply(null, costs);
        costScore = mx === mn ? 80 : Math.round(100 - (Math.log(mt.cost10k) - Math.log(mn)) / (Math.log(mx) - Math.log(mn) || 1) * 90);
      } else costScore = 75;
    }
    var bal = balanceValue(e.channel);
    var balScore = bal == null ? 50 : Math.max(0, Math.min(100, bal));
    var score;
    if (mode === 'speed') score = speedScore * 0.55 + rate * 0.35 + costScore * 0.1;
    else if (mode === 'success') score = rate * 0.65 + speedScore * 0.2 + costScore * 0.15;
    else if (mode === 'cheap') score = costScore * 0.55 + rate * 0.3 + speedScore * 0.15;
    else score = rate * 0.4 + speedScore * 0.3 + costScore * 0.2 + balScore * 0.1;
    if (mt.available === false) score -= 60;
    if (mt.lowBalance) score -= 45;
    if (mt.cooling) score -= 35;
    if (state.settings.demoteLowSuccess && mt.rate != null && mt.rate < 80) score -= 25;
    e._metrics = mt; e._score = Math.round(score * 10) / 10;
    return e._score;
  }
  function rankEntries(entries, mode) {
    return entries.slice().sort(function (a, b) { return scoreEntry(b, mode, entries) - scoreEntry(a, mode, entries); });
  }
  function entryReason(e) {
    var mt = e._metrics || entryMetrics(e);
    var parts = [];
    if (mt.rate != null) parts.push('可用率 ' + mt.rate + '%（' + mt.rateSource + '）');
    else if (e.model.siteSampleLow) parts.push('可用率样本少');
    if (mt.ms) parts.push((mt.ms / 1000).toFixed(1) + 's');
    var chatCost = calcModelCost(e.channel, e.model, state.settings.calcAvgChars);
    if (chatCost && chatCost.cnyPerChat != null) parts.push('聊一次约 ' + fmtMoney(chatCost.cnyPerChat));
    if (mt.cost10k != null) parts.push(fmtMoney(mt.cost10k) + '/万字');
    if ((!chatCost || chatCost.cnyPerChat == null) && mt.cost10k == null) parts.push('价格未知');
    if (mt.available === false) parts.push('站子显示不可用');
    if (mt.lowBalance) parts.push('余额低');
    if (mt.cooling) parts.push('冷却中');
    return parts.join(' · ') || '数据还少，先按默认排';
  }
  function autoScheme() {
    var s = state.schemes.filter(function (x) { return x.auto || x.id === 'auto-route'; })[0];
    if (!s) {
      s = normalizeScheme({ id: 'auto-route', name: '自动线路', auto: true, mode: 'error', errorThreshold: state.settings.errorThreshold || 2, cooldownMin: 10, route: [] });
      state.schemes.unshift(s);
    }
    s.auto = true; s.name = '自动线路';
    return s;
  }
  function lockedEntry() {
    var k = state.settings.lockedEntry || '';
    if (!k) return null;
    var parts = k.split(':');
    var ch = findChannel(parts[0]); var m = ch && findModel(ch, parts[1]);
    return ch && m ? { channel: ch, model: m } : null;
  }
  function arrangeAuto(reason, opts) {
    opts = opts || {};
    try {
      var entries = allEntries();
      var scheme = autoScheme();
      if (!entries.length) { scheme.route = []; return { ranked: [], scheme: scheme, switched: false }; }
      var ranked = rankEntries(entries, state.settings.pickMode);
      var oldOrder = scheme.route.map(function (r) { return r.channelId + ':' + r.modelId; }).join(',');
      scheme.route = ranked.map(function (e, i) { return { channelId: e.channel.id, modelId: e.model.id, weight: Math.max(1, ranked.length - i) }; });
      var newOrder = scheme.route.map(function (r) { return r.channelId + ':' + r.modelId; }).join(',');
      var best = ranked.filter(function (e) { return !e._metrics.cooling && e._metrics.available !== false && !e._metrics.lowBalance; })[0] || ranked[0];
      var cur = ranked.filter(function (e) { return e.channel.id === state.activeChannelId && e.model.id === state.activeModelId; })[0] || null;
      var why = best.channel.name + '·' + modelLabel(best.model) + ' 排第一：' + entryReason(best);
      scheme._why = why;
      if (oldOrder !== newOrder && !opts.silent) {
        addLog('switch', '自动安排（' + pickModeLabel(state.settings.pickMode) + '）：' + ranked.slice(0, 3).map(function (e, i) {
          return (i + 1) + '. ' + e.channel.name + '·' + modelLabel(e.model) + '（' + entryReason(e) + '）';
        }).join('；') + (reason ? '。触发：' + reason : ''));
      }
      var switched = false;
      if (state.settings.fullAuto) {
        state.activeSchemeId = scheme.id;
        var lock = lockedEntry();
        if (!lock && best && (!cur || opts.force || cur._metrics.available === false || cur._metrics.lowBalance || cur._metrics.cooling
            || (best._score - cur._score >= 8 && (best.channel.id !== cur.channel.id || best.model.id !== cur.model.id)))) {
          if (!cur || best.channel.id !== state.activeChannelId || best.model.id !== state.activeModelId) {
            suppressLockOnce = true;
            applyEntry(best, '全自动已安排最优线');
            switched = true;
          }
        }
      }
      saveState();
      return { ranked: ranked, best: best, current: cur, scheme: scheme, switched: switched, why: why };
    } catch (e) { return { ranked: [], switched: false }; }
  }
  function recommend() {
    var entries = allEntries();
    if (entries.length < 2) return null;
    var ranked = rankEntries(entries, state.settings.pickMode);
    var best = ranked[0];
    var cur = entries.filter(function (e) { return e.channel.id === state.activeChannelId && e.model.id === state.activeModelId; })[0] || null;
    if (cur && best.channel.id === cur.channel.id && best.model.id === cur.model.id) return { best: best, current: cur, isCurrentBest: true };
    return { best: best, current: cur, isCurrentBest: false, reason: entryReason(best), cost: '' };
  }

  function modelFamily(modelId) {
    var n = stripModelPrefix(modelId);
    var fams = [['gemini','Gemini'],['claude','Claude'],['gpt','GPT'],['grok','Grok'],['deepseek','DeepSeek'],['qwen','Qwen'],['llama','Llama'],['mistral','Mistral'],['glm','GLM'],['kimi','Kimi'],['doubao','豆包'],['ernie','文心'],['hunyuan','混元']];
    for (var i = 0; i < fams.length; i++) if (n.indexOf(fams[i][0]) >= 0) return fams[i][1];
    if (/^o[134](-|$)/.test(n)) return 'GPT';
    return '其他';
  }
  function familyRecommend() {
    var entries = allEntries();
    if (!entries.length) return { overall: null, families: [], demoted: [] };
    var ranked = rankEntries(entries, state.settings.pickMode);
    function ok(e) { var mt = e._metrics || entryMetrics(e); return mt.available !== false && (mt.rate == null || mt.rate >= 80) && !e.model.siteSampleLow; }
    var good = ranked.filter(ok);
    var demoted = ranked.filter(function (e) { return !ok(e); });
    var byFam = {};
    good.forEach(function (e) { var f = modelFamily(e.model.modelId); if (!byFam[f]) byFam[f] = e; });
    return { overall: good[0] || null, families: Object.keys(byFam).map(function (f) { return { family: f, entry: byFam[f] }; }), demoted: demoted };
  }
  function pickModeLabel(m) { return { balanced: '均衡', speed: '速度优先', success: '成功率优先', cheap: '省钱优先' }[m] || '均衡'; }

  /* ---------- 余额：自动 + 手动 ---------- */
  function balanceValue(ch) {
    if (!ch) return null;
    var mb = ch.manualBalance || {};
    if (mb.value !== '' && mb.value != null && isFinite(Number(mb.value))) return Number(mb.value);
    var m = String(ch.balanceText || '').match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  }
  function balanceDisplay(ch) {
    if (!ch) return '';
    var mb = ch.manualBalance || {};
    if (mb.value !== '' && mb.value != null && mb.source === 'manual') return mb.value + (mb.unit === '%' ? '%' : ' ' + mb.unit) + '（自己填的' + (mb.updatedAt ? ' · ' + mb.updatedAt : '') + '）';
    if (ch.balanceText) return ch.balanceText + '（' + (mb.source === 'account' ? '账号接口' : mb.source === 'hub-snapshot' ? 'Hub 快照' : '自动拉取') + (ch.balanceAt ? ' · ' + ch.balanceAt : '') + '）';
    if (mb.value !== '' && mb.value != null) return mb.value + ' ' + mb.unit;
    return '余额未知（可自己填）';
  }
  function setManualBalance(ch, value, unit) {
    if (!ch.manualBalance) ch.manualBalance = { value: '', unit: '¥', perChat: '', lowThreshold: '', autoDeduct: false, manualFirst: true, source: '', updatedAt: '', updatedTs: 0 };
    ch.manualBalance.value = numOr(value, '');
    if (unit) ch.manualBalance.unit = unit;
    ch.manualBalance.source = 'manual';
    ch.manualBalance.updatedAt = nowText(); ch.manualBalance.updatedTs = Date.now();
    saveState();
    addLog('balance', '手动改余额：' + ch.name + ' 改成 ' + ch.manualBalance.value + ' ' + ch.manualBalance.unit);
    return ch.manualBalance.value;
  }
  function adjustManualBalance(ch, delta) {
    var cur = balanceValue(ch);
    return setManualBalance(ch, Math.round(((cur || 0) + delta) * 100) / 100, ch.manualBalance.unit);
  }
  function applyAutoBalance(ch, text, value) {
    if (!ch.manualBalance) ch.manualBalance = { value: '', unit: '¥', perChat: '', lowThreshold: '', autoDeduct: false, manualFirst: true, source: '', updatedAt: '', updatedTs: 0 };
    var mb = ch.manualBalance;
    if (mb.manualFirst && mb.source === 'manual' && mb.value !== '') {
      addLog('balance', '查到 ' + ch.name + ' 余额「' + text + '」，但你开了「以我填的为准」，没覆盖手动值。');
      return false;
    }
    ch.balanceText = text; ch.balanceAt = nowText(); ch.balanceTs = Date.now();
    mb.source = 'auto'; mb.updatedAt = nowText(); mb.updatedTs = Date.now();
    if (value != null && isFinite(Number(value))) mb.value = Number(value);
    saveState();
    return true;
  }
  function isLowBalance(ch, scheme) {
    var v = balanceValue(ch); if (v == null) return false;
    var th = '';
    if (ch.manualBalance && ch.manualBalance.lowThreshold !== '') th = Number(ch.manualBalance.lowThreshold);
    else if (scheme && scheme.balanceThreshold !== '') th = Number(scheme.balanceThreshold);
    return th !== '' && isFinite(th) && v <= th;
  }
  function deductManualOnChat(ch) {
    var mb = ch && ch.manualBalance;
    if (!mb || !mb.autoDeduct || mb.perChat === '' || mb.value === '') return false;
    mb.value = Math.round((Number(mb.value) - Number(mb.perChat)) * 100) / 100;
    mb.updatedAt = nowText(); mb.updatedTs = Date.now();
    saveState();
    return true;
  }

  /* ---------- 线路 / 方案 ---------- */
  function cooldownKey(chId, mId) { return chId + ':' + mId; }
  function inCooldown(chId, mId) { return (state.cooldowns[cooldownKey(chId, mId)] || 0) > Date.now(); }
  function setCooldown(chId, mId, minutes) {
    if (minutes > 0) state.cooldowns[cooldownKey(chId, mId)] = Date.now() + minutes * 60000;
    saveState();
  }
  function resolveRoute(scheme, opts) {
    opts = opts || {};
    if (state.settings.fullAuto && !opts.manual) {
      var ranked = rankEntries(allEntries(), state.settings.pickMode);
      return ranked.map(function (e) { e.cooling = inCooldown(e.channel.id, e.model.id); e.weight = e.weight || 1; return e; });
    }
    var entries = [];
    if (scheme && scheme.route.length) {
      scheme.route.forEach(function (r) {
        var ch = findChannel(r.channelId); if (!ch || ch.enabled === false) return;
        var m = findModel(ch, r.modelId); if (!m || m.enabled === false || !m.modelId) return;
        if (!enabledKeys(ch).length) return;
        entries.push({ channel: ch, model: m, weight: r.weight, cooling: inCooldown(ch.id, m.id) });
      });
    } else entries = allEntries().map(function (e) { e.cooling = inCooldown(e.channel.id, e.model.id); return e; });
    if (state.settings.demoteLowSuccess && !opts.keepOrder) { var _demote=1;
      var good = entries.filter(function (e) { var sr = successRate(e.model); return sr.rate == null || sr.rate >= 80 || !sr.reliable; });
      var bad = entries.filter(function (e) { return good.indexOf(e) < 0; });
      entries = good.concat(bad);
    }
    return entries;
  }
  function nextInRoute(scheme, curChId, curModelId, opts) {
    opts = opts || {};
    var entries = resolveRoute(scheme);
    if (!entries.length) return null;
    var idx = -1;
    entries.forEach(function (e, i) { if (e.channel.id === curChId && e.model.id === curModelId) idx = i; });
    for (var step = 1; step <= entries.length; step++) {
      var cand = entries[(idx + step) % entries.length];
      if (cand.channel.id === curChId && cand.model.id === curModelId) continue;
      if (cand.cooling && !opts.ignoreCooldown) continue;
      if (opts.skipLowBalance && isLowBalance(cand.channel, scheme)) continue;
      return cand;
    }
    return null;
  }
  function pickWeightedEntry(entries) {
    if (!entries.length) return null;
    if (entries.length === 1) return entries[0];
    var total = 0;
    entries.forEach(function (e) { total += Math.max(1, e.weight || 1); });
    var best = null;
    entries.forEach(function (e) {
      var id = cooldownKey(e.channel.id, e.model.id);
      state.rotation.cw[id] = (Number(state.rotation.cw[id]) || 0) + Math.max(1, e.weight || 1);
      if (!best || state.rotation.cw[id] > state.rotation.cw[cooldownKey(best.channel.id, best.model.id)]) best = e;
    });
    state.rotation.cw[cooldownKey(best.channel.id, best.model.id)] -= total;
    saveState();
    return best;
  }
  function pickWeighted(ch) { // v0.1 兼容
    var ms = enabledModels(ch);
    var e = pickWeightedEntry(ms.map(function (m) { return { channel: ch, model: m, weight: m.weight }; }));
    return e ? e.model : null;
  }
  function pickNextKey(ch, currentKeyId) {
    var ks = enabledKeys(ch);
    if (ks.length < 2) return ks[0] || null;
    var idx = -1; ks.forEach(function (k, i) { if (k.id === currentKeyId) idx = i; });
    return ks[(idx + 1) % ks.length];
  }
  function createScheme(name, route) {
    var s = normalizeScheme({ name: name || '新方案', mode: 'both', errorThreshold: state.settings.errorThreshold, cooldownMin: 10, route: route || [] });
    state.schemes.push(s); saveState(); return s;
  }
  function duplicateScheme(id) {
    var s = state.schemes.filter(function (x) { return x.id === id; })[0]; if (!s) return null;
    var c = normalizeScheme(clone(s)); c.id = uid(); c.name = s.name + ' 副本';
    state.schemes.push(c); saveState(); addLog('sys', '复制方案：' + c.name); return c;
  }
  function activateScheme(id, silent) {
    var s = state.schemes.filter(function (x) { return x.id === id; })[0]; if (!s) return false;
    state.activeSchemeId = id;
    if (!s.auto) { state.settings.fullAuto = false; state.settings.lockedEntry = ''; }
    else state.settings.fullAuto = true;
    saveState();
    addLog('switch', '启用方案：' + s.name + (s.auto ? '（全自动）' : '（手动方案，全自动已关）'));
    if (!silent) toast('已启用方案「' + s.name + '」');
    var entries = resolveRoute(s);
    var curIn = entries.some(function (e) { return e.channel.id === state.activeChannelId && e.model.id === state.activeModelId && !e.cooling; });
    if (!curIn && entries.length) {
      var first = entries.filter(function (e) { return !e.cooling; })[0] || entries[0];
      applyEntry(first, '方案「' + s.name + '」的第一条线');
    }
    refreshAll();
    return true;
  }

  /* ---------- 写进酒馆 ---------- */
  function fire(el, type) { try { el.dispatchEvent(new hostWin.Event(type, { bubbles: true })); } catch (e) {} }
  function setDomValue(id, value) { var el = $(id); if (!el) return false; try { el.value = value; fire(el, 'input'); fire(el, 'change'); return true; } catch (e) { return false; } }
  function writeSecret(keyValue) {
    if (!originalFetch || !keyValue) return Promise.resolve(false);
    var headers = { 'Content-Type': 'application/json' };
    try { var c = ctx(); if (c && c.getRequestHeaders) headers = Object.assign({}, c.getRequestHeaders(), headers); } catch (e) {}
    return originalFetch('/api/secrets/write', { method: 'POST', headers: headers, body: JSON.stringify({ key: 'api_key_custom', value: keyValue }) })
      .then(function (r) { return !!(r && r.ok); }).catch(function () { return false; });
  }
  function applySelection(ch, model, key, reason) {
    if (!ch || !model || !key) { toast('还没选好站子/模型/密钥，先在渠道里补齐再点「用这个」。'); return Promise.resolve(false); }
    if (state.settings.fullAuto && !suppressLockOnce && /一键|已切换到|手动/.test(reason || '')) {
      state.settings.lockedEntry = ch.id + ':' + model.id;
    }
    suppressLockOnce = false;
    state.activeChannelId = ch.id; state.activeModelId = model.id; state.activeKeyId = key.id;
    ch.lastModelId = model.id; ch.lastKeyId = key.id; saveState();
    var base = normalizeBase(ch.baseUrl);
    try {
      var c = ctx();
      var oai = hostWin.oai_settings || (c && (c.oai_settings || c.chatCompletionSettings)) || null;
      if (oai && typeof oai === 'object' && ('custom_url' in oai || 'chat_completion_source' in oai || 'custom_model' in oai)) {
        oai.chat_completion_source = 'custom'; oai.custom_url = base; oai.custom_model = model.modelId;
      }
      if (c && c.saveSettingsDebounced) c.saveSettingsDebounced();
    } catch (e) {}
    setDomValue('main_api', 'openai'); setDomValue('chat_completion_source', 'custom');
    setDomValue('custom_api_url_text', base); setDomValue('custom_model_id', model.modelId);
    var sel = $('model_custom_select');
    if (sel) for (var i = 0; i < sel.options.length; i++) if (sel.options[i].value === model.modelId) { sel.value = model.modelId; fire(sel, 'change'); break; }
    ['api_key_custom', 'custom_api_key'].forEach(function (id) { var el = $(id); if (el) try { el.value = key.value; } catch (e) {} });
    return writeSecret(key.value).then(function (ok) {
      var msg = (reason ? reason + '：' : '已切换到：') + ch.name + ' / ' + modelLabel(model) + ' / 密钥「' + keyLabel(key) + '」';
      if (!ok) msg += '。地址和模型已换好，但密钥没能自动填进酒馆——请打开酒馆「API连接」，把这把密钥手动粘贴到 Custom API Key 里点一次连接。';
      addLog('switch', msg); toast(msg); refreshAll();
      return ok;
    }).catch(function () { return false; });
  }
  function applyEntry(entry, reason, keepKey) {
    if (!entry) return Promise.resolve(false);
    var ch = entry.channel;
    var key = (keepKey && findKey(ch, state.activeKeyId)) || findKey(ch, ch.lastKeyId) || enabledKeys(ch)[0];
    if (state.settings.switchKeyOnError && /报错|太慢|余额/.test(reason || '')) key = pickNextKey(ch, state.activeKeyId) || key;
    return applySelection(ch, entry.model, key, reason);
  }
  function applyCurrent(reason) {
    var ch = activeChannel(); if (!ch) return Promise.resolve(false);
    return applySelection(ch, findModel(ch, state.activeModelId) || enabledModels(ch)[0], findKey(ch, state.activeKeyId) || enabledKeys(ch)[0], reason);
  }
  function switchToNext(reason, opts) {
    var scheme = activeScheme();
    var next = nextInRoute(scheme, state.activeChannelId, state.activeModelId, opts || { skipLowBalance: true });
    if (!next) {
      var entries = resolveRoute(scheme);
      var detail = entries.map(function (e) {
        return e.channel.name + '/' + modelLabel(e.model) + (e.cooling ? '（冷却中）' : '') + (isLowBalance(e.channel, scheme) ? '（余额低）' : '') + '（连续报错' + (e.model.errorCount || 0) + '次）';
      }).join('；');
      var msg = '线路里没有能换的下家了，已停下不乱重试。' + (detail ? '各家情况：' + detail : '先添加站子和模型，或新建一套方案排线路。');
      toast(msg); addLog('err', msg); refreshAll();
      return false;
    }
    next.model.errorCount = 0;
    if (!/手动/.test(reason || '')) state.settings.lockedEntry = '';
    suppressLockOnce = !/手动/.test(reason || '');
    applyEntry(next, reason || '已换下一条线');
    return true;
  }
  function rotateToNext(reason) {
    if (state.settings.fullAuto && !reason) { arrangeAuto('生成成功后复核', { silent: true }); return false; }
    var scheme = activeScheme();
    var mode = scheme ? scheme.mode : (state.settings.rotateMode === 'off' ? 'error' : state.settings.rotateMode === 'round' ? 'error' : 'weighted');
    if (!state.settings.autoRotate && !reason) return false;
    var entries = resolveRoute(scheme).filter(function (e) { return !e.cooling; });
    if (entries.length < 2 && !reason) return false;
    if (mode === 'weighted' || mode === 'both') {
      var pick = pickWeightedEntry(entries);
      if (pick && (pick.channel.id !== state.activeChannelId || pick.model.id !== state.activeModelId || reason)) {
        applyEntry(pick, reason || '按比例轮换，下一条用', true); return true;
      }
      if (pick) return true;
    }
    return switchToNext(reason || '轮流换下一条，下一条用');
  }

  /* ---------- 生成结果观察：成功/报错/太慢/余额 ---------- */
  function errorThreshold() { var s = activeScheme(); return s ? s.errorThreshold : Math.max(1, numOr(state.settings.errorThreshold, 2)); }
  function handleGenerationResult(ok, info, latencyMs) {
    try {
      var ch = activeChannel(); if (!ch) return;
      var model = findModel(ch, state.activeModelId);
      var key = findKey(ch, state.activeKeyId);
      recordResult(model, ok, latencyMs);
      if (ok) {
        if (key) key.errorCount = 0;
        deductManualOnChat(ch);
        saveState();
        var scheme = activeScheme();
        if (isLowBalance(ch, scheme)) {
          addLog('balance', ch.name + ' 余额已到低线（' + balanceDisplay(ch) + '），提前换下家。');
          if (switchToNext('余额不够，已提前换好下家，再点发送就会用')) return;
        }
        scheduleAutoProbe(false);
        if (state.settings.fullAuto) arrangeAuto('生成成功后复核', { silent: true });
        var mode = scheme ? scheme.mode : state.settings.rotateMode;
        if (!state.settings.fullAuto && state.settings.autoRotate && mode !== 'error' && mode !== 'off' && resolveRoute(scheme).length > 1) {
          pendingRotate = true;
          if (pendingTimer) clearTimeout(pendingTimer);
          pendingTimer = setTimeout(function () { if (pendingRotate) { pendingRotate = false; rotateToNext(); } }, 60000);
        }
      } else {
        pendingRotate = false;
        if (key) key.errorCount = (key.errorCount || 0) + 1;
        saveState();
        var th = errorThreshold();
        addLog('err', '生成报错（' + (info || '未知原因') + '），' + ch.name + '/' + modelLabel(model) + ' 连续报错 ' + (model ? model.errorCount : '?') + '/' + th + ' 次。');
        if (state.settings.autoSwitchOnError && model && model.errorCount >= th) {
          lastErrorSwitchAt = Date.now();
          var scheme2 = activeScheme();
          setCooldown(ch.id, model.id, scheme2 ? scheme2.cooldownMin : 10);
          switchToNext('刚才报错已达设定次数，已自动换好下家，再点一次发送/重新生成就会用' + (ch.monitorUrl ? '（也可先看这家的检测页是否飘红：' + ch.monitorUrl + '）' : ''));
        } else if (state.settings.autoSwitchOnError) {
          toast('刚才生成报错了（连续 ' + (model ? model.errorCount : 1) + '/' + th + ' 次），再报错就会自动换下家。');
        }
        refreshAll();
      }
    } catch (e) {}
  }
  function handleSlowGeneration() {
    try {
      if (!state.settings.autoSwitchSlow) return false;
      var ch = activeChannel(); var model = ch && findModel(ch, state.activeModelId);
      if (!ch || !model) return false;
      addLog('speed', ch.name + '/' + modelLabel(model) + ' 超过 ' + state.settings.slowThresholdSec + ' 秒还没回完，按太慢处理。');
      var scheme = activeScheme();
      setCooldown(ch.id, model.id, scheme ? scheme.cooldownMin : 10);
      lastErrorSwitchAt = Date.now();
      return switchToNext('这家太慢，已换好下家。当前这条若还在生成不会被打断，下一条/重新生成走新线');
    } catch (e) { return false; }
  }
  function onGenerationEnded() {
    if (pendingRotate && Date.now() - lastErrorSwitchAt > 3000) {
      pendingRotate = false;
      if (pendingTimer) clearTimeout(pendingTimer);
      rotateToNext();
    }
  }
  function probeCooldowns(force) {
    var now = Date.now();
    if (!force && now - lastProbeAt < 60000) return Promise.resolve(false);
    lastProbeAt = now;
    var expired = Object.keys(state.cooldowns).filter(function (k) { return state.cooldowns[k] <= now; });
    if (!expired.length) return Promise.resolve(false);
    expired.forEach(function (k) { delete state.cooldowns[k]; });
    saveState();
    var scheme = activeScheme();
    var entries = resolveRoute(scheme);
    var curIdx = -1;
    entries.forEach(function (e, i) { if (e.channel.id === state.activeChannelId && e.model.id === state.activeModelId) curIdx = i; });
    var earlier = entries.slice(0, curIdx < 0 ? entries.length : curIdx).filter(function (e) {
      return expired.indexOf(cooldownKey(e.channel.id, e.model.id)) >= 0;
    })[0];
    if (!earlier) { addLog('switch', '有线路冷却结束了，下次换线时会重新考虑它。'); return Promise.resolve(false); }
    return speedTestChannel(earlier.channel, true).then(function (ms) {
      if (ms != null) {
        addLog('switch', earlier.channel.name + ' 冷却结束且探活成功（' + ms + 'ms），切回这条线。');
        applyEntry(earlier, '冷却结束探活成功，已切回');
        return true;
      }
      setCooldown(earlier.channel.id, earlier.model.id, scheme ? scheme.cooldownMin : 10);
      addLog('err', earlier.channel.name + ' 冷却后探活仍不通，继续冷却。');
      return false;
    });
  }
  function installFetchObserver() {
    if (!hostWin.fetch || hostWin.fetch.__acsObserved) return;
    var orig = hostWin.fetch;
    var wrapped = function (input, init) {
      var url = '';
      try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) {}
      var isGen = /chat-completions\/generate/.test(url);
      var started = Date.now(), slowFired = false, slowTimer = null;
      if (isGen && state.settings.autoSwitchSlow) {
        slowTimer = setTimeout(function () { slowFired = true; handleSlowGeneration(); }, Math.max(5, numOr(state.settings.slowThresholdSec, 20)) * 1000);
      }
      var p = orig.apply(hostWin, arguments);
      try {
        if (isGen && p && p.then) {
          p.then(function (resp) {
            if (slowTimer) clearTimeout(slowTimer);
            try {
              if (!resp) return;
              var ms = Date.now() - started;
              if (resp.status >= 400) { if (!slowFired) handleGenerationResult(false, '酒馆后端返回 ' + resp.status, ms); return; }
              var ct = '';
              try { ct = resp.headers && resp.headers.get ? (resp.headers.get('content-type') || '') : ''; } catch (e) {}
              var clen = 0; try { clen = Number(resp.headers.get('content-length') || 0); } catch (e2) {}
              if (/application\/json/.test(ct) && resp.clone && clen <= 262144) { // 大回复不读全文，不阻塞生成
                resp.clone().text().then(function (t) {
                  var bad = /"error"\s*:/.test(String(t).slice(0, 2000)) && !/"choices"\s*:/.test(String(t).slice(0, 2000));
                  if (!slowFired) handleGenerationResult(!bad, bad ? '站子返回了错误' : '', ms);
                }).catch(function () { if (!slowFired) handleGenerationResult(true, '', ms); });
              } else if (!slowFired) handleGenerationResult(true, '', ms);
            } catch (e) {}
          }).catch(function () { if (slowTimer) clearTimeout(slowTimer); if (!slowFired) handleGenerationResult(false, '网络没通', Date.now() - started); });
        }
      } catch (e) {}
      return p;
    };
    wrapped.__acsObserved = true;
    hostWin.fetch = wrapped;
  }

  /* ---------- 拉模型 / 余额 / 测速 / 状态链接 ---------- */
  function fetchWithTimeout(url, opts, ms) {
    opts = opts || {};
    if (!originalFetch) return Promise.reject(new Error('浏览器不支持 fetch'));
    var ctrl = null, timer = null;
    try {
      if (hostWin.AbortController) { ctrl = new hostWin.AbortController(); opts.signal = ctrl.signal; timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms || 10000); }
    } catch (e) {}
    return originalFetch(url, opts).then(function (r) { if (timer) clearTimeout(timer); return r; }, function (e) { if (timer) clearTimeout(timer); throw e; });
  }
  function authHeaders(key) { return { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' }; }
  function pullModels(base, key) {
    base = normalizeBase(base);
    if (!base) return Promise.reject(new Error('先填站子地址'));
    if (!key) return Promise.reject(new Error('先填一把密钥'));
    return fetchWithTimeout(base + '/models', { method: 'GET', headers: authHeaders(key) }, 15000).then(function (r) {
      if (!r.ok) throw new Error('站子返回 ' + r.status + '，多半是地址或密钥不对');
      return r.json();
    }).then(function (j) {
      var arr = (j && (j.data || j.models)) || [];
      var ids = arr.map(function (m) { return typeof m === 'string' ? m : (m && (m.id || m.name)); }).filter(Boolean);
      if (!ids.length) throw new Error('站子没给模型列表，可以手动加模型');
      return ids;
    });
  }
  function parseBalance(json) {
    if (!json || typeof json !== 'object') return '';
    function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
    function fmt(n, unit) { return (Math.round(n * 100) / 100) + (unit ? ' ' + unit : ''); }
    var d = json.data && typeof json.data === 'object' ? json.data : json;
    if (Array.isArray(json.balance_infos) && json.balance_infos[0] && num(json.balance_infos[0].total_balance) !== null)
      return '余额 ' + fmt(num(json.balance_infos[0].total_balance), json.balance_infos[0].currency || '');
    if (num(json.total_available) !== null) return '可用额度 ' + fmt(num(json.total_available));
    if (num(d.total_available) !== null) return '可用额度 ' + fmt(num(d.total_available));
    if (num(d.limit_remaining) !== null) return '剩余额度 ' + fmt(num(d.limit_remaining)) + (num(d.usage) !== null ? '（已用 ' + fmt(num(d.usage)) + '）' : '');
    if (num(d.limit) !== null && num(d.usage) !== null) return '剩余额度 ' + fmt(num(d.limit) - num(d.usage)) + '（已用 ' + fmt(num(d.usage)) + '）';
    var fields = [['balance', '余额'], ['remaining', '剩余'], ['remain', '剩余'], ['credits', '额度'], ['credit', '额度'], ['available', '可用'], ['total_balance', '余额'], ['amount', '额度']];
    for (var i = 0; i < fields.length; i++) {
      if (num(d[fields[i][0]]) !== null) return fields[i][1] + ' ' + fmt(num(d[fields[i][0]]), d.currency || d.unit || '');
      if (num(json[fields[i][0]]) !== null) return fields[i][1] + ' ' + fmt(num(json[fields[i][0]]), json.currency || json.unit || '');
    }
    if (num(d.quota) !== null) return '额度点数 ' + d.quota + '（约 ' + fmt(num(d.quota) / 500000) + '，换算仅供参考）';
    if (num(json.quota) !== null) return '额度点数 ' + json.quota + '（约 ' + fmt(num(json.quota) / 500000) + '，换算仅供参考）';
    return '';
  }
  function balanceCandidates(ch) {
    var base = normalizeBase(ch.baseUrl), origin = originOf(base), list = [];
    if (ch.balancePath) { var p = String(ch.balancePath).trim(); list.push(/^https?:\/\//i.test(p) ? p : origin + (p.charAt(0) === '/' ? p : '/' + p)); }
    [base + '/dashboard/billing/credit_grants', origin + '/dashboard/billing/credit_grants', base + '/auth/key',
     base + '/user/balance', origin + '/user/balance', base + '/balance', base + '/usage', origin + '/api/user/self'
    ].forEach(function (u) { if (list.indexOf(u) < 0) list.push(u); });
    return list;
  }
  function queryBalance(ch, silent) {
    var key = (findKey(ch, ch.lastKeyId) || enabledKeys(ch)[0] || {}).value || '';
    if (!ch.baseUrl || !key) { if (!silent) toast('「' + ch.name + '」还没填地址或密钥，查不了余额。可以自己填余额。'); return Promise.resolve(''); }
    var urls = balanceCandidates(ch), idx = 0;
    function tryNext() {
      if (idx >= urls.length) return Promise.resolve('');
      return fetchWithTimeout(urls[idx++], { method: 'GET', headers: authHeaders(key) }, 8000)
        .then(function (r) { if (!r.ok) return tryNext(); return r.json().then(function (j) { return parseBalance(j) || tryNext(); }).catch(function () { return tryNext(); }); })
        .catch(function () { return tryNext(); });
    }
    return tryNext().then(function (text) {
      if (text) {
        var m = text.match(/-?\d+(\.\d+)?/);
        var applied = applyAutoBalance(ch, text, m ? Number(m[0]) : null);
        addLog('balance', '查余额：' + ch.name + ' ' + text + (applied ? '' : '（手动优先，未覆盖）'));
        if (!silent) toast(ch.name + '：' + (applied ? text : balanceDisplay(ch)));
        if (isLowBalance(ch, activeScheme()) && ch.id === state.activeChannelId) switchToNext('余额不够，已提前换好下家');
      } else {
        ch.balanceAt = nowText(); saveState();
        if (!silent) toast('「' + ch.name + '」没查到余额。很多站子不给查，或浏览器拦了跨域——不代表填错了。你可以在渠道页自己填余额，低余额提醒照样能用。');
        addLog('balance', '查余额：' + ch.name + ' 没查到（站子可能不提供接口）。');
      }
      refreshAll();
      return text;
    });
  }
  function queryAllBalances(silent) {
    var chain = Promise.resolve();
    state.channels.filter(function (c) { return c.enabled !== false; }).forEach(function (ch) { chain = chain.then(function () { return queryBalance(ch, true); }); });
    return chain.then(function () { if (!silent) toast('余额都查过一遍了，查到的显示在渠道卡片上；查不到的可自己填。'); });
  }
  function speedTestChannel(ch, silent) {
    var key = (findKey(ch, ch.lastKeyId) || enabledKeys(ch)[0] || {}).value || '';
    if (!ch.baseUrl || !key) return Promise.resolve(null);
    var started = Date.now();
    return fetchWithTimeout(normalizeBase(ch.baseUrl) + '/models', { method: 'GET', headers: authHeaders(key) }, 10000)
      .then(function (r) {
        var ms = Date.now() - started;
        if (!r.ok) throw new Error('status ' + r.status);
        ch.siteLatencyMs = ms; saveState();
        if (!silent) addLog('speed', '测速：' + ch.name + ' 敲门响应 ' + ms + 'ms（拉模型列表计时，不耗聊天额度）。');
        return ms;
      }).catch(function () {
        if (!silent) addLog('speed', '测速：' + ch.name + ' 没敲开门（超时/跨域/地址密钥问题），不代表聊天一定不能用。');
        return null;
      });
  }
  function speedTestAll() {
    if (speedTesting) { toast('正在测速，等它跑完。'); return Promise.resolve([]); }
    speedTesting = true; toast('测速中：挨个敲站子的门，不发聊天、不耗额度…'); refreshAll();
    var results = [], chain = Promise.resolve();
    state.channels.filter(function (c) { return c.enabled !== false; }).forEach(function (ch) {
      chain = chain.then(function () { return speedTestChannel(ch).then(function (ms) { results.push({ name: ch.name, ms: ms }); }); });
    });
    return chain.then(function () {
      speedTesting = false;
      var okList = results.filter(function (r) { return r.ms != null; }).sort(function (a, b) { return a.ms - b.ms; });
      toast(okList.length ? '测速完成：' + okList[0].name + ' 最快 ' + okList[0].ms + 'ms。' : '测速都没敲开门，可能是跨域拦截；真实聊天速度看排行里的实测。');
      refreshAll();
      return results;
    });
  }
  function parseStatusData(data) {
    var out = [];
    function push(name, rate, ms) {
      if (!name) return;
      var r = rate == null ? null : Number(rate);
      if (r != null && r <= 1 && r > 0) r = Math.round(r * 100);
      out.push({ model: String(name), rate: (r == null || !isFinite(r) ? null : Math.round(r)), ms: (ms == null || !isFinite(Number(ms)) ? null : Math.round(Number(ms))) });
    }
    function walk(o, depth) {
      if (!o || depth > 4 || out.length > 100) return;
      if (Array.isArray(o)) { o.forEach(function (x) { walk(x, depth + 1); }); return; }
      if (typeof o === 'object') {
        var name = o.model || o.model_name || o.modelId || o.id || o.name;
        var rate = o.success_rate != null ? o.success_rate : o.successRate != null ? o.successRate : o.rate != null ? o.rate : o.availability != null ? o.availability : o.uptime;
        var ms = o.latency != null ? o.latency : o.latency_ms != null ? o.latency_ms : o.avg_latency_ms != null ? o.avg_latency_ms : o.response_time != null ? o.response_time : o.avg_latency;
        if (name && (rate != null || ms != null) && typeof name === 'string') push(name, rate, ms);
        Object.keys(o).forEach(function (k) { if (typeof o[k] === 'object') walk(o[k], depth + 1); });
      }
    }
    if (typeof data === 'string') {
      try { walk(JSON.parse(data), 0); } catch (e) {
        var re = /([A-Za-z0-9][A-Za-z0-9._\-]{2,})\D{0,40}?(\d{1,3}(?:\.\d+)?)\s*%/g, m;
        while ((m = re.exec(data)) && out.length < 50) push(m[1], Number(m[2]), null);
      }
    } else walk(data, 0);
    var seen = {};
    return out.filter(function (x) { if (seen[x.model]) return false; seen[x.model] = 1; return true; });
  }
  function compareStatus(rows) {
    return rows.map(function (r) {
      var mine = null;
      state.channels.forEach(function (ch) { ch.models.forEach(function (m) { if (m.modelId === r.model) mine = successRate(m); }); });
      var warn = !!(mine && mine.rate != null && r.rate != null && Math.abs(mine.rate - r.rate) >= 10);
      return { model: r.model, siteRate: r.rate, siteMs: r.ms, myRate: mine ? mine.rate : null, samples: mine ? mine.samples : 0, warn: warn };
    });
  }
  function pullStatusLink(url) {
    url = String(url || '').trim();
    if (!url) return Promise.reject(new Error('先填状态页链接'));
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    return fetchWithTimeout(url, { method: 'GET' }, 12000).then(function (r) {
      if (!r.ok) throw new Error('链接返回 ' + r.status);
      return r.text();
    }).then(function (t) {
      var rows = parseStatusData(t);
      if (!rows.length) throw new Error('这个页面里没找到模型成功率/速度数据');
      return compareStatus(rows);
    });
  }
  /* ---------- 自动探测站子渠道：状态/测速/定价（公开只读，不带聊天钥匙） ---------- */
  function probeOrigins(ch) {
    var list = [];
    function add(u) { var o = u ? originOf(/^https?:\/\//i.test(u) ? u : 'https://' + u) : ''; if (o && list.indexOf(o) < 0) list.push(o); }
    add(ch.monitorUrl || ch.statusUrl); // 用户自己填的检测/广场网址优先，只存本地
    add(ch.baseUrl); add(ch.homepage); add(ch.backupUrl);
    return list;
  }
  function probeCandidates(ch) {
    var list = [];
    probeOrigins(ch).forEach(function (origin) {
      ['/api/pricing', '/api/status', '/api/perf-metrics/summary', '/api/models', '/api/uptime/status', '/api/monitor', '/api/health', '/api/v1/pricing', '/api/v1/status']
        .forEach(function (path) { var u = origin + path; if (list.indexOf(u) < 0) list.push(u); });
    });
    return list;
  }
  function parseProbeData(data) {
    var rows = parseStatusData(data);
    var pricing = parsePricingData(data);
    Object.keys(pricing.modelPrices).forEach(function (name) {
      if (!rows.some(function (r) { return r.model === name; })) rows.push({ model: name, rate: null, ms: null, available: true });
    });
    function walk(o, depth) {
      if (!o || depth > 4) return;
      if (Array.isArray(o)) { o.forEach(function (x) { walk(x, depth + 1); }); return; }
      if (typeof o === 'object') {
        var name = o.model || o.model_name || o.modelId || o.id || o.name;
        var avail = o.available != null ? o.available : o.enabled != null ? o.enabled : o.status;
        if (name && typeof name === 'string' && avail != null) {
          var row = rows.filter(function (r) { return r.model === name; })[0];
          if (!row) { row = { model: name, rate: null, ms: null }; rows.push(row); }
          if (typeof avail === 'string' && /正常|良好|波动|异常|样本/.test(avail)) row.statusText = avail;
          row.available = (avail === true || avail === 1 || /^(up|online|available|ok|enabled|正常|良好|可用)$/i.test(String(avail)));
          if (/^(down|offline|disabled|error|异常|不可用|停用)$/i.test(String(avail))) row.available = false;
          if (o.sample_low || o.low_sample || /样本少/.test(String(avail))) { row.sampleLow = true; row.rate = null; row.available = null; }
        }
        Object.keys(o).forEach(function (k) { if (typeof o[k] === 'object') walk(o[k], depth + 1); });
      }
    }
    if (typeof data !== 'string') walk(data, 0);
    return { rows: rows, pricing: pricing };
  }
  function applyProbeRows(ch, rows, source) {
    var hit = 0;
    rows.forEach(function (r) {
      matchModel(ch, r.model).forEach(function (m) {
        if (r.sampleLow) { m.siteSampleLow = true; }
        else if (r.rate != null) { m.siteRate = r.rate; m.siteSampleLow = false; }
        if (r.ms) m.siteMs = r.ms;
        if (r.available != null) m.siteAvailable = r.available;
        if (r.statusText) m.siteStatusText = r.statusText;
        m.siteSource = source || '站子渠道';
        m.siteAt = nowText(); m.siteTs = Date.now();
        hit++;
      });
    });
    return hit;
  }
  function probeFailText(errors) {
    if (errors.login) return '检测/广场接口要登录才能看（返回 ' + errors.login + '），插件不带你的钥匙去检测站，所以抓不到；可自己填充值比例和余额兜底。';
    if (errors.cors) return '浏览器拦了跨域或网络不通，检测/广场数据抓不回来（不代表站子填错了）；可自己填充值比例和余额兜底。';
    if (errors.notFound) return '这个站子没公开定价/监控接口（接口不存在），已退回用你的真实聊天记录；算钱可自己填充值比例兜底。';
    return '没抓到公开定价/监控数据，已退回用你的真实聊天记录；算钱可自己填充值比例兜底。';
  }
  function probeChannel(ch, force, onStep) {
    if (!ch) return Promise.resolve(false);
    ch = normalizeChannel(ch);
    if (!ch.baseUrl && !ch.monitorUrl) return Promise.resolve(false);
    if (!force && ch.probe.checkedTs && Date.now() - ch.probe.checkedTs < 10 * 60000) return Promise.resolve(false);
    var origins = probeOrigins(ch), errors = {}, got = { pricing: null, status: null, perf: [], rows: 0, priced: false, source: '', endpoints: [] };
    function step(t) { if (onStep) try { onStep(t); } catch (e) {} }
    function fetchJson(url) {
      return fetchWithTimeout(url, { method: 'GET', headers: { Accept: 'application/json' } }, 6000).then(function (r) {
        if (!r.ok) { if (r.status === 401 || r.status === 403) errors.login = r.status; else if (r.status === 404) errors.notFound = 1; throw new Error('HTTP ' + r.status); }
        return r.text().then(function (t) { try { return JSON.parse(t); } catch (e) { return t; } });
      }).catch(function (e) {
        if (!/HTTP/.test(String(e && e.message))) errors.cors = 1;
        throw e;
      });
    }
    var chain = Promise.resolve();
    origins.forEach(function (origin) {
      chain = chain.then(function () {
        if (got.pricing && got.status && got.perf.length) return null;
        var host = origin.replace(/^https?:\/\//, '');
        var jobs = [];
        if (!got.pricing) jobs.push(fetchJson(origin + '/api/pricing').then(function (d) {
          var pr = parsePricingData(d, got.status);
          var prRows = parseProbeData(d).rows.filter(function (r) { return r.rate != null || r.ms; }); if (prRows.length && !got.perf.length) got.perf = prRows;
          if (Object.keys(pr.modelPrices).length || pr.unitPriceCny) { got.pricing = pr; got.source = host; got.endpoints.push('/api/pricing'); step('抓到模型广场定价（' + Object.keys(pr.modelPrices).length + ' 个模型）'); }
        }).catch(function () {}));
        if (!got.status) jobs.push(fetchJson(origin + '/api/status').then(function (d) {
          var st = parseSiteStatus(d);
          if (st) { got.status = st; if (!got.source) got.source = host; got.endpoints.push('/api/status');
            if (st.systemName && (!ch.name || /没名字|导入站子/.test(ch.name))) ch.name = st.systemName;
            step('抓到站子信息' + (st.price != null ? '，充值比例已对账' : '')); }
        }).catch(function () {}));
        if (!got.perf.length) jobs.push(fetchJson(origin + '/api/perf-metrics/summary').then(function (d) {
          var rows = parsePerfData(d);
          if (rows.length) { got.perf = rows; if (!got.source) got.source = host; got.endpoints.push('/api/perf-metrics/summary'); step('抓到监控可用率（' + rows.length + ' 个模型）'); }
        }).catch(function () {}));
        return Promise.all(jobs);
      });
    });
    return chain.then(function () {
      // 定价先抓到、状态后抓到时，用状态里的比例重新解析一次，算钱四格才能自动填
      if (got.pricing && got.status && !got.pricing.unitPriceCny && got.status.price && got.status.quotaPerUnit) {
        got.pricing.unitPriceCny = got.status.price / got.status.quotaPerUnit;
        got.pricing.quotaPerCny = got.status.quotaPerUnit / got.status.price;
        got.pricing.quotaPerUnit = got.status.quotaPerUnit;
        got.pricing.displayRatio = '¥1≈' + Math.round((1 / got.status.price) * 100) / 100 + ' 额度';
        Object.keys(got.pricing.modelPrices).forEach(function (k) {
          var mp = got.pricing.modelPrices[k];
          if (mp.perCall != null && mp.perCall < 1000) mp.perCall = mp.perCall * got.status.quotaPerUnit;
        });
      }
      var sourceLabel = got.source ? ('检测站 ' + got.source) : '站子渠道';
      if (got.pricing) got.priced = applyPricing(ch, got.pricing);
      if (got.perf.length) got.rows += applyProbeRows(ch, got.perf, sourceLabel);
      var ok = !!(got.priced || got.rows || got.status);
      ch.probe.checkedAt = nowText(); ch.probe.checkedTs = Date.now();
      if (ok) {
        ch.probe.status = 'ok'; ch.probe.source = sourceLabel; ch.probe.endpoint = got.endpoints.join(' ');
        ch.probe.failText = '';
        ch.probe.message = '已自动抓到' + (got.priced ? '广场定价' : '') + (got.perf.length ? '、监控可用率 ' + got.perf.length + ' 个模型' : '') + (got.status ? '、站子信息' : '') + ' · ' + nowText();
        addLog('speed', '自动探测 ' + ch.name + '：' + ch.probe.message + '（来源 ' + sourceLabel + (got.priced ? '，' + pricingDisplay(ch) : '') + '）。');
      } else {
        ch.probe.status = 'none'; ch.probe.source = '你的实测';
        ch.probe.failText = probeFailText(errors);
        ch.probe.message = ch.probe.failText;
        addLog('speed', '自动探测 ' + ch.name + '：' + ch.probe.failText);
      }
      saveState(); arrangeAuto('自动探测后', { silent: !ok }); refreshAll();
      return ok;
    }).catch(function () { return false; });
  }
  function scheduleAutoProbe(force) {
    if (probeTimer) return;
    var run = function () {
      probeTimer = null;
      if (destroyed || doc.hidden) return;
      if (isTyping()) { probeTimer = setTimeout(run, 5000); return; } // 打字时不抢主线程
      var chain = Promise.resolve();
      state.channels.filter(function (c) { return c.enabled !== false; }).forEach(function (ch) {
        chain = chain.then(function () { return probeChannel(ch, force); })
          .then(function () { return queryAccountBalance(ch, true); });
      });
      chain.then(function () { return syncWebdav(false); }).catch(function () {});
    };
    // 空闲时跑，不和打字/生成抢
    if (hostWin.requestIdleCallback) probeTimer = setTimeout(function () { hostWin.requestIdleCallback(run, { timeout: 4000 }); }, force ? 300 : 1200);
    else probeTimer = setTimeout(run, force ? 300 : 1200);
  }


  /* ---------- 一键智能导入/检测（通用探测，不内置任何站子） ---------- */
  function parseSmartInput(text) {
    text = String(text || '').trim();
    var urlM = text.match(/https?:\/\/[^\s"'<>]+/i) || text.match(/(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s"'<>]*)?/i);
    var keyM = text.match(/sk-[A-Za-z0-9_\-]{8,}/);
    return { url: urlM ? urlM[0].replace(/[，。；;]+$/, '') : '', key: keyM ? keyM[0] : '' };
  }
  function detectChannels(channels, onStep) {
    var list = (channels || []).filter(Boolean), done = [];
    var chain = Promise.resolve();
    list.forEach(function (ch) {
      chain = chain.then(function () {
        if (smartCancel) return null;
        if (onStep) onStep('检测「' + ch.name + '」：抓广场定价/监控可用率…');
        return probeChannel(ch, true, onStep).then(function (ok) {
          done.push({ name: ch.name, ok: ok, message: ch.probe.message });
          if (ch.accountToken) return queryAccountBalance(ch, true);
          return null;
        });
      });
    });
    lastAutoDetect = chain.then(function () {
      arrangeAuto('导入后自动检测', { silent: true }); refreshAll();
      return done;
    });
    return lastAutoDetect;
  }
  function smartImport(text, onStep) {
    var parsed = parseSmartInput(text);
    smartCancel = false; smartLog = []; smartResult = null;
    function step(t) { smartLog.push(t); if (onStep) onStep(t); if ($('acs-overlay')) renderPanel(true); }
    if (!parsed.url && !parsed.key) return Promise.reject(new Error('贴一个站子网址（或网址+钥匙）再点检测。'));
    var ch = null;
    if (parsed.key && !parsed.url) {
      ch = state.channels.filter(function (c) { return c.keys.some(function (k) { return k.value === parsed.key; }); })[0] || null;
      if (!ch) return Promise.reject(new Error('只贴钥匙认不出是哪家站子，再贴上站子网址一起检测。'));
    }
    smartRunning = true;
    var origin = parsed.url ? originOf(normalizeBase(parsed.url)) : originOf(normalizeBase(ch.baseUrl));
    step('认出网址：' + origin.replace(/^https?:\/\//, ''));
    if (!ch) {
      ch = state.channels.filter(function (c) { return originOf(normalizeBase(c.baseUrl)) === origin || originOf(c.monitorUrl || '') === origin; })[0] || null;
    }
    var isNew = !ch;
    if (!ch) {
      var path = normalizeBase(parsed.url).replace(origin, '');
      ch = normalizeChannel({ id: uid(), name: origin.replace(/^https?:\/\//, ''), baseUrl: /\/v1/i.test(path) ? normalizeBase(parsed.url) : origin + '/v1',
        monitorUrl: origin, keys: [], models: [] });
      state.channels.push(ch);
      step('新建站子，接入地址先按 ' + ch.baseUrl + '，检测网址记住了（只存本地）');
    } else {
      if (!ch.monitorUrl) { ch.monitorUrl = origin; ch.statusUrl = origin; }
      step('找到已有的「' + ch.name + '」，补全它缺的信息');
    }
    if (parsed.key && !ch.keys.some(function (k) { return k.value === parsed.key; })) {
      ch.keys.push({ id: uid(), label: '智能导入', value: parsed.key, enabled: true, errorCount: 0 });
      step('钥匙已存好（遮罩显示，不进日志）');
    }
    saveState();
    return probeChannel(ch, true, step).then(function (ok) {
      if (smartCancel) throw new Error('已取消检测，站子已保存，可稍后在渠道页再检测。');
      step(ok ? '定价/可用率：' + ch.probe.message : '定价/可用率没抓到：' + (ch.probe.failText || '原因不明'));
      var key = (enabledKeys(ch)[0] || {}).value || '';
      if (!key) { step('还没钥匙：模型列表拉不了，填上钥匙后会自动拉。'); return null; }
      step('拉模型列表…');
      return pullModels(ch.baseUrl, key).then(function (ids) {
        var common = ids.filter(function (id) { return /claude|gpt|gemini|deepseek|qwen|sonnet|opus|flash|pro/i.test(id); });
        var pick = (common.length ? common : ids).slice(0, 12), added = 0;
        pick.forEach(function (id) {
          if (!ch.models.some(function (m) { return m.modelId === id; })) {
            ch.models.push(normalizeChannel({ models: [{ id: uid(), modelId: id }] }).models[0]); added++;
          }
        });
        step('模型列表 ' + ids.length + ' 个，已自动勾选常用 ' + pick.length + ' 个（新增 ' + added + '）');
        return ids;
      }).catch(function (e) { step('模型列表没拉到：' + (e && e.message ? e.message : '网络/跨域问题') + '，可手动加模型。'); return null; });
    }).then(function () {
      if (smartCancel) throw new Error('已取消检测，站子已保存。');
      if (ch.accountToken) { step('有账号令牌，拉余额…'); return queryAccountBalance(ch, true); }
      step('没有账号令牌：余额先手动填，或在高级抽屉填令牌后自动拉。');
      return null;
    }).then(function () {
      arrangeAuto('一键智能导入后', { silent: true });
      smartRunning = false;
      smartResult = { channelId: ch.id, isNew: isNew, name: ch.name,
        got: [ch.pricing.unitPriceCny !== '' ? '定价/充值比例' : '', ch.models.length ? ch.models.length + ' 个模型' : '', ch.balanceText ? '余额' : ''].filter(Boolean),
        missing: [ch.pricing.unitPriceCny === '' ? '定价（可手动填充值比例）' : '', !ch.models.length ? '模型（填钥匙后拉）' : '', !ch.balanceText ? '余额（手动填或填账号令牌）' : ''].filter(Boolean) };
      step('检测完成：抓到了 ' + (smartResult.got.join('、') || '站子基本信息') + (smartResult.missing.length ? '；还缺 ' + smartResult.missing.join('、') : '；都齐了'));
      addLog('sys', '一键智能导入「' + ch.name + '」：' + smartResult.got.join('、') + (smartResult.missing.length ? '；待补 ' + smartResult.missing.join('、') : ''));
      saveState(); refreshAll();
      return smartResult;
    }).catch(function (e) {
      smartRunning = false; saveState(); refreshAll();
      throw e;
    });
  }

  /* ---------- All API Hub 同款：账号令牌直拉余额/充值比例 ---------- */
  function parseAccountSelf(json) {
    if (!json || typeof json !== 'object') return null;
    var d = json.data && typeof json.data === 'object' ? json.data : json;
    function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
    var quota = num(d.quota != null ? d.quota : d.balance != null ? d.balance : d.remain_quota);
    var used = num(d.used_quota != null ? d.used_quota : d.used != null ? d.used : d.usage);
    if (quota == null && used == null) return null;
    // new-api 系 quota 为额度点，500000 点约 1 美元；显示点数并给约值，单价另由定价/充值比例算
    var text = quota != null ? ('额度 ' + quota + ' 点（约 ' + (Math.round(quota / 500000 * 100) / 100) + '）') : '';
    if (used != null) text += (text ? ' · ' : '') + '已用 ' + used + ' 点';
    var pricing = parsePricingData(json);
    return { quota: quota, usedQuota: used, text: text, pricing: pricing,
      group: d.group || d.user_group || '', username: d.username || d.display_name || '' };
  }
  function queryAccountBalance(ch, silent) {
    if (!ch || !ch.accountToken || !ch.baseUrl) return Promise.resolve('');
    var origin = originOf(normalizeBase(ch.baseUrl));
    var headers = { Accept: 'application/json', Authorization: 'Bearer ' + ch.accountToken };
    if (ch.accountUserId) { headers['New-Api-User'] = String(ch.accountUserId); headers['User-Id'] = String(ch.accountUserId); }
    var urls = [origin + '/api/user/self', origin + '/api/user/self/groups', origin + '/api/user/dashboard'];
    var idx = 0;
    function tryNext() {
      if (idx >= urls.length) return Promise.resolve(null);
      return fetchWithTimeout(urls[idx++], { method: 'GET', headers: headers }, 8000)
        .then(function (r) { if (!r.ok) return tryNext(); return r.json().then(function (j) { return parseAccountSelf(j) || tryNext(); }).catch(function () { return tryNext(); }); })
        .catch(function () { return tryNext(); });
    }
    return tryNext().then(function (res) {
      if (res && res.text) {
        if (res.pricing) applyPricing(ch, res.pricing);
        var applied = applyAutoBalance(ch, res.text, res.quota);
        if (applied) { ch.manualBalance.source = 'account'; }
        addLog('balance', '账号接口拉余额：' + ch.name + ' ' + res.text + '（来源：账号接口）' + (applied ? '' : '，手动优先未覆盖'));
        if (!silent) toast(ch.name + '：' + balanceDisplay(ch));
        arrangeAuto('账号余额更新后', { silent: true });
        refreshAll();
        return res.text;
      }
      if (!silent) toast('「' + ch.name + '」账号接口没拉到。可能是令牌/用户ID不对，或浏览器跨域拦了直连——令牌只发给这个站子本身，没发给第三方。先用手动余额兜底，或检查控制台个人设置里的令牌。');
      addLog('balance', '账号接口拉余额失败：' + ch.name + '（令牌/用户ID或跨域问题），保留手动兜底。');
      return '';
    }).catch(function () { return ''; });
  }

  /* ---------- All API Hub 导入 / WebDAV 只读同步 ---------- */
  function hubChannelsFromExport(obj) {
    // 兼容多种导出形态：数组、{accounts:[...]}、{data:{accounts}}、{channels/sites:[...]}；认不出跳过
    var list = [];
    function collect(o, depth) {
      if (!o || depth > 4) return;
      if (Array.isArray(o)) { o.forEach(function (x) { collect(x, depth + 1); }); return; }
      if (typeof o !== 'object') return;
      var url = o.baseUrl || o.base_url || o.site_url || o.siteUrl || o.url || o.api_url || o.endpoint || o.host;
      var name = o.name || o.site_name || o.siteName || o.account_name || o.username || o.title;
      var hasAccount = o.access_token || o.accessToken || o.token || o.api_key || o.apiKey || o.key || o.keys || o.balance != null || o.quota != null || (o.account_info && (o.account_info.access_token || o.account_info.id));
      if (url && typeof url === 'string' && /^https?:\/\//i.test(url) && hasAccount) { list.push(o); return; }
      ['accounts', 'channels', 'sites', 'data', 'items', 'list'].forEach(function (k) { if (o[k]) collect(o[k], depth + 1); });
    }
    collect(obj, 0);
    return list;
  }
  function hubEntryToChannel(o) {
    var url = normalizeBase(o.baseUrl || o.base_url || o.site_url || o.siteUrl || o.url || o.api_url || o.endpoint || o.host);
    if (url && !/\/v1$/i.test(url) && !/\/api$/i.test(url)) url = url; // 保留原样，用户可在编辑里改
    var keys = [];
    function addKey(v, label) { if (v && typeof v === 'string' && !keys.some(function (k) { return k.value === v; })) keys.push({ id: uid(), label: label || '', value: v, enabled: true, errorCount: 0 }); }
    addKey(o.api_key || o.apiKey || o.key, 'Hub 导入');
    (Array.isArray(o.keys) ? o.keys : []).forEach(function (k) { addKey(typeof k === 'string' ? k : (k && (k.value || k.key || k.api_key)), k && k.label); });
    (Array.isArray(o.tokens) ? o.tokens : []).forEach(function (k) { addKey(typeof k === 'string' ? k : (k && (k.value || k.key || k.token)), k && (k.name || k.label)); });
    var models = [];
    (Array.isArray(o.models) ? o.models : []).forEach(function (m) {
      var mid = typeof m === 'string' ? m : (m && (m.id || m.modelId || m.model_name || m.name));
      if (mid) models.push({ id: uid(), modelId: mid, alias: '', weight: 1, tags: '', note: '', enabled: true, errorCount: 0, successCount: 0, history: [], latencyMs: 0, latencySamples: 0 });
    });
    var ai = o.account_info && typeof o.account_info === 'object' ? o.account_info : {};
    var ch = normalizeChannel({ id: uid(), name: o.name || o.site_name || o.siteName || o.account_name || ai.username || o.username || 'Hub 导入站子',
      baseUrl: url, keys: keys, models: models,
      accountToken: o.access_token || o.accessToken || o.account_token || ai.access_token || ai.accessToken || '',
      accountUserId: String(o.user_id || o.userId || o.account_id || ai.id || ''),
      flavor: o.flavor || '', suitable: o.suitable || '', tags: Array.isArray(o.tags) ? o.tags.join(',') : (o.tags || ''), note: o.note || o.remark || '' });
    var bal = o.balance != null ? Number(o.balance) : o.quota != null ? Number(o.quota) : ai.quota != null ? Number(ai.quota) : ai.balance != null ? Number(ai.balance) : null;
    if (bal != null && isFinite(bal)) {
      ch.balanceText = 'Hub 快照额度 ' + bal; ch.balanceAt = nowText(); ch.balanceTs = Date.now();
      ch.manualBalance.value = bal; ch.manualBalance.unit = o.balance_unit || o.unit || '积分';
      ch.manualBalance.source = 'hub-snapshot'; ch.manualBalance.updatedAt = nowText(); ch.manualBalance.updatedTs = Date.now();
    }
    var paid = Number(o.recharge_amount || o.paid_cny || o.paidCny);
    var got = Number(o.recharge_quota || o.got_quota || o.gotQuota);
    var unit = Number(o.unit_price || o.unitPriceCny || o.price_per_quota || o.exchange_rate || o.exchangeRate || o.currency_exchange_rate);
    if (isFinite(unit) && unit > 0) { ch.pricing.unitPriceCny = unit; ch.pricing.source = 'hub'; }
    else if (isFinite(paid) && isFinite(got) && got > 0) { ch.pricing.paidCny = paid; ch.pricing.gotQuota = got; ch.pricing.unitPriceCny = paid / got; ch.pricing.source = 'hub'; }
    var gr = Number(o.group_ratio || o.groupRatio);
    if (isFinite(gr) && gr > 0) ch.pricing.groupRatio = gr;
    return ch;
  }
  function summarizeHubExport(obj) {
    var list = hubChannelsFromExport(obj);
    if (!list.length) throw new Error('没认出 All API Hub 的站子数据。确认导出的是 JSON 备份；加密备份读不了，请在 Hub 里导出未加密 JSON 再导入。');
    var chans = list.map(hubEntryToChannel);
    return { channels: chans.length, models: chans.reduce(function (n, c) { return n + c.models.length; }, 0),
      keys: chans.reduce(function (n, c) { return n + c.keys.length; }, 0),
      accounts: chans.filter(function (c) { return c.accountToken; }).length,
      balances: chans.filter(function (c) { return c.balanceText; }).length, parsed: chans };
  }
  function mergeHubChannels(incoming, mode, keepLocalManual) {
    snapshotRestore(mode === 'overwrite' ? 'Hub 导入覆盖前自动备份' : 'Hub 导入/同步前自动备份');
    var added = 0, updated = 0, kept = [];
    if (mode === 'overwrite') {
      var keepRestore = state.restorePoints;
      var oldSettings = state.settings;
      state.channels = incoming;
      state.restorePoints = keepRestore; state.settings = oldSettings;
      added = incoming.length;
    } else {
      incoming.forEach(function (ch) {
        var exist = state.channels.filter(function (c) {
          return normalizeBase(c.baseUrl) === normalizeBase(ch.baseUrl) || c.name === ch.name;
        })[0];
        if (!exist) { state.channels.push(ch); added++; return; }
        updated++;
        // 本地手动字段不覆盖
        ['flavor', 'suitable', 'tags', 'note'].forEach(function (f) {
          if (exist[f] && ch[f] && exist[f] !== ch[f]) kept.push(exist.name + ' 的' + f);
          else if (!exist[f] && ch[f]) exist[f] = ch[f];
        });
        if (exist.manualBalance.source === 'manual' && exist.manualBalance.value !== '') kept.push(exist.name + ' 的手动余额');
        else if (ch.balanceText) {
          exist.balanceText = ch.balanceText; exist.balanceAt = ch.balanceAt; exist.balanceTs = ch.balanceTs;
          exist.manualBalance.value = ch.manualBalance.value; exist.manualBalance.unit = ch.manualBalance.unit;
          exist.manualBalance.source = 'hub-snapshot'; exist.manualBalance.updatedAt = nowText(); exist.manualBalance.updatedTs = Date.now();
        }
        if (!exist.accountToken && ch.accountToken) exist.accountToken = ch.accountToken;
        if (!exist.accountUserId && ch.accountUserId) exist.accountUserId = ch.accountUserId;
        ch.keys.forEach(function (k) { if (k.value && !exist.keys.some(function (x) { return x.value === k.value; })) exist.keys.push(k); });
        ch.models.forEach(function (m) { if (!exist.models.some(function (x) { return x.modelId === m.modelId; })) exist.models.push(m); });
        if (exist.pricing.source !== 'manual' && ch.pricing.unitPriceCny !== '') {
          exist.pricing.unitPriceCny = ch.pricing.unitPriceCny; exist.pricing.source = 'hub';
          exist.pricing.groupRatio = ch.pricing.groupRatio || exist.pricing.groupRatio;
        } else if (exist.pricing.source === 'manual' && ch.pricing.unitPriceCny !== '') kept.push(exist.name + ' 的手动单价');
      });
    }
    state = migrateState(state);
    saveState();
    arrangeAuto('Hub 数据合并后', { silent: true });
    detectChannels(state.channels.slice(), null);
    addLog('sys', 'All API Hub 数据已合并：新增 ' + added + ' 个站子、更新 ' + updated + ' 个' + (kept.length ? '；本地手动字段没覆盖：' + kept.slice(0, 5).join('、') : '') + '。余额为快照，后续靠账号令牌自动刷新。');
    refreshAll();
    return { added: added, updated: updated, kept: kept };
  }
  function importHubExport(obj, mode) {
    var sum = summarizeHubExport(obj);
    var res = mergeHubChannels(sum.parsed, mode || 'merge', true);
    return Object.assign({}, sum, res, { parsed: undefined });
  }
  function webdavHeaders() {
    var h = { Accept: 'application/json' };
    if (state.settings.webdavUser) {
      try { h.Authorization = 'Basic ' + hostWin.btoa(state.settings.webdavUser + ':' + (state.settings.webdavPass || '')); } catch (e) {}
    }
    return h;
  }
  function isEncryptedHubEnvelope(obj) {
    return !!(obj && obj.type === 'all-api-hub-webdav-backup-encrypted' && obj.kdf === 'PBKDF2' && obj.cipher === 'AES-GCM'
      && typeof obj.salt === 'string' && typeof obj.iv === 'string' && typeof obj.ct === 'string');
  }
  function b64ToBytes(b64) {
    var bin = hostWin.atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  // 兼容 All API Hub 加密信封格式（PBKDF2-SHA256 + AES-256-GCM），自己实现解密，不抄其代码
  function decryptHubEnvelope(env, password) {
    if (!password) return Promise.reject(new Error('这份 WebDAV 备份是加密的，先填加密密码（就是 All API Hub 里设的那个），或在 Hub 里关掉数据加密再同步'));
    var subtle = hostWin.crypto && hostWin.crypto.subtle;
    if (!subtle) return Promise.reject(new Error('这台设备浏览器不支持解密，请改用 Hub 完整导出文件导入'));
    var enc = new hostWin.TextEncoder();
    return subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']).then(function (pk) {
      return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64ToBytes(env.salt), iterations: Math.max(1, numOr(env.iter, 250000)) },
        pk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    }).then(function (key) {
      return subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(env.iv) }, key, b64ToBytes(env.ct));
    }).then(function (buf) {
      return new hostWin.TextDecoder().decode(buf);
    }).catch(function () {
      throw new Error('加密备份解不开：加密密码不对，或文件损坏。核对 Hub 里的加密密码，或关掉数据加密/改用完整导出文件导入');
    });
  }
  function resolveWebdavUrl() {
    var url = String(state.settings.webdavUrl || '').trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    if (state.settings.webdavPath) return url.replace(/\/+$/, '') + '/' + String(state.settings.webdavPath).replace(/^\/+/, '');
    if (/\.json($|\?)/i.test(url)) return url;
    // 填的是目录（含坚果云 dav 目录）时，Hub 默认在其下建 all-api-hub-backup/all-api-hub-1-0.json
    return url.replace(/\/+$/, '') + '/all-api-hub-backup/all-api-hub-1-0.json';
  }
  function syncWebdav(manual) {
    if (!state.settings.webdavEnabled || !state.settings.webdavUrl) return Promise.resolve(false);
    if (!manual && state.settings.webdavLastTs && Date.now() - state.settings.webdavLastTs < 10 * 60000) return Promise.resolve(false);
    var url = resolveWebdavUrl();
    // 只读拉取：只发 GET，绝不回写/删除 WebDAV 文件
    return fetchWithTimeout(url, { method: 'GET', headers: webdavHeaders() }, 15000).then(function (r) {
      if (!r.ok) throw new Error('WebDAV 返回 ' + r.status + '（检查地址/用户名/应用密码，坚果云要用应用密码）');
      return r.text();
    }).then(function (t) {
      var obj; try { obj = JSON.parse(t); } catch (e) { throw new Error('WebDAV 文件不是 JSON，可能是加密或损坏；请改用 Hub 完整导出文件导入'); }
      if (isEncryptedHubEnvelope(obj)) {
        return decryptHubEnvelope(obj, state.settings.webdavEncryptPass).then(function (plain) {
          try { return JSON.parse(plain); } catch (e) { throw new Error('解密后内容不对，请改用 Hub 完整导出文件导入'); }
        });
      }
      return obj;
    }).then(function (obj) {
      var sum = summarizeHubExport(obj);
      var res = mergeHubChannels(sum.parsed, 'merge', true);
      state.settings.webdavLastAt = nowText(); state.settings.webdavLastTs = Date.now(); saveState();
      if (manual) toast('WebDAV 同步好了：新增 ' + res.added + '、更新 ' + res.updated + ' 个站子。只读拉取，没改 WebDAV 上的文件。');
      addLog('sys', 'WebDAV 只读同步完成：新增 ' + res.added + '、更新 ' + res.updated + ' 个站子。');
      refreshAll();
      return true;
    }).catch(function (e) {
      if (manual) toast('WebDAV 没拉到：' + (e && e.message ? e.message : '网络问题') + '。本地数据没动。');
      addLog('sys', 'WebDAV 同步失败（本地数据未动）：' + (e && e.message ? e.message : '未知'));
      return false;
    });
  }

  function testModel(ch, model, key) {
    toast('正在测试「' + modelLabel(model) + '」，会花一点点额度，请稍等…');
    var started = Date.now();
    return fetchWithTimeout(normalizeBase(ch.baseUrl) + '/chat/completions', {
      method: 'POST', headers: authHeaders(key.value),
      body: JSON.stringify({ model: model.modelId, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1, stream: false })
    }, 30000).then(function (r) {
      return r.text().then(function (t) {
        if (r.ok && /"choices"/.test(t)) { toast('测试通过：「' + modelLabel(model) + '」能正常回复。'); addLog('speed', '测试通过：' + ch.name + ' / ' + modelLabel(model)); recordResult(model, true, Date.now() - started); saveState(); }
        else { toast('测试没通过（站子返回 ' + r.status + '）。常见原因：模型名不对、密钥没权限、或余额不足。'); addLog('err', '测试没通过：' + ch.name + ' / ' + modelLabel(model) + '，状态 ' + r.status); }
        refreshAll();
      });
    }).catch(function () {
      toast('测试没连上。可能是地址不对、网络问题，或浏览器拦了跨域（跨域时酒馆聊天仍可能正常）。');
      addLog('err', '测试没连上：' + ch.name + ' / ' + modelLabel(model));
    });
  }

  /* ---------- 备份：预览/合并/覆盖/退回 ---------- */
  function stripKeys(s) {
    var c = clone(s);
    c.channels.forEach(function (ch) { ch.keys.forEach(function (k) { k.value = ''; }); ch.accountToken = ''; }); if (c.settings) { c.settings.webdavPass = ''; c.settings.webdavEncryptPass = ''; }
    (c.restorePoints || []).forEach(function (rp) { if (rp.state) rp.state = stripKeys(rp.state); });
    return c;
  }
  function makeBackup(includeKeys) {
    var s = clone(state);
    if (!includeKeys) s = stripKeys(s);
    return { app: 'api-channel-switcher', version: VERSION, exportedAt: new Date().toISOString(), includesKeys: !!includeKeys, state: s };
  }
  function summarizeBackup(obj) {
    var s = obj && obj.state ? obj.state : obj;
    if (!s || typeof s !== 'object' || !Array.isArray(s.channels)) throw new Error('这个文件不对：里面没有渠道数据');
    var models = 0, keys = 0, tags = {};
    s.channels.forEach(function (ch) {
      models += (ch.models || []).length;
      keys += (ch.keys || []).filter(function (k) { return k.value; }).length;
      [ch.flavor, ch.suitable, ch.tags].join(' ').split(/[,，、\s]+/).filter(Boolean).forEach(function (t) { tags[t] = 1; });
      (ch.models || []).forEach(function (m) { String(m.tags || '').split(/[,，、\s]+/).filter(Boolean).forEach(function (t) { tags[t] = 1; }); });
    });
    return { channels: s.channels.length, models: models, keys: keys, schemes: Array.isArray(s.schemes) ? s.schemes.length : 0,
      tags: Object.keys(tags).length, exportedAt: (obj && obj.exportedAt) || '', version: (obj && obj.version) || '' };
  }
  function snapshotRestore(label) {
    var s = clone(state); s.restorePoints = [];
    state.restorePoints.unshift({ id: uid(), t: nowText(), label: label, state: s });
    state.restorePoints = state.restorePoints.slice(0, 5);
    saveState();
  }
  function importBackup(obj, mode) {
    var summary = summarizeBackup(obj); // 先校验，坏了抛错且不动现有数据
    var incoming = migrateState(clone(obj && obj.state ? obj.state : obj));
    snapshotRestore('导入前自动备份');
    if (mode === 'overwrite') {
      var keepRestore = state.restorePoints;
      state = incoming; state.restorePoints = keepRestore;
    } else {
      incoming.channels.forEach(function (ch) {
        var exist = state.channels.filter(function (c) { return c.id === ch.id || (c.name === ch.name && normalizeBase(c.baseUrl) === normalizeBase(ch.baseUrl)); })[0];
        if (exist) {
          ch.models.forEach(function (m) { if (!exist.models.some(function (x) { return x.modelId === m.modelId; })) exist.models.push(m); });
          ch.keys.forEach(function (k) { if (k.value && !exist.keys.some(function (x) { return x.value === k.value; })) exist.keys.push(k); });
          ['flavor', 'suitable', 'tags', 'note', 'statusUrl'].forEach(function (f) { if (!exist[f] && ch[f]) exist[f] = ch[f]; });
        } else state.channels.push(ch);
      });
      incoming.schemes.forEach(function (s) {
        if (!state.schemes.some(function (x) { return x.id === s.id || x.name === s.name; })) state.schemes.push(s);
      });
      if (!state.activeSchemeId && incoming.activeSchemeId) state.activeSchemeId = incoming.activeSchemeId;
    }
    state = migrateState(state);
    saveState();
    detectChannels(state.channels.slice(), null);
    addLog('sys', '导入备份（' + (mode === 'overwrite' ? '覆盖' : '合并') + '）：' + summary.channels + ' 个站子、' + summary.models + ' 个模型、' + summary.schemes + ' 套方案。导入前已自动留底，可退回。');
    refreshAll();
    return summary;
  }
  function rollbackRestore(id) {
    var rp = state.restorePoints.filter(function (x) { return x.id === id; })[0];
    if (!rp) return false;
    snapshotRestore('退回前自动备份');
    var keep = state.restorePoints;
    state = migrateState(clone(rp.state));
    state.restorePoints = keep;
    saveState();
    addLog('sys', '已退回备份：' + rp.label + '（' + rp.t + '）');
    refreshAll();
    return true;
  }
  function filterLogs(type, query) {
    return state.log.filter(function (l) {
      if (type && type !== 'all' && l.type !== type) return false;
      if (query && l.text.indexOf(query) < 0) return false;
      return true;
    });
  }


  /* ---------- 更新（参照抽卡插件）：静默检测只提醒 / 单独更新热切换 / 只升不降 ---------- */
  function updateRoutes(file) {
    var bust = '?t=' + Date.now();
    return [
      'https://api.github.com/repos/' + UPDATE_REPO + '/contents/' + file + '?ref=main&t=' + Date.now(),
      'https://raw.githubusercontent.com/' + UPDATE_REPO + '/main/' + file + bust,
      'https://cdn.jsdelivr.net/gh/' + UPDATE_REPO + '@main/' + file + bust,
      'https://raw.githack.com/' + UPDATE_REPO + '/main/' + file + bust,
      'https://gh-proxy.com/https://raw.githubusercontent.com/' + UPDATE_REPO + '/main/' + file + bust
    ];
  }
  function fetchUpdateText(url, ms, signal) {
    if (!originalFetch) return Promise.reject(new Error('浏览器不支持 fetch'));
    var ctrl = null, timer = null;
    try { if (hostWin.AbortController) ctrl = new hostWin.AbortController(); } catch (e) {}
    var opts = { cache: 'no-store' };
    if (ctrl) opts.signal = ctrl.signal;
    if (url.indexOf('api.github.com') >= 0) opts.headers = { Accept: 'application/vnd.github.raw' };
    var timedOut = false;
    if (ctrl) timer = setTimeout(function () { timedOut = true; try { ctrl.abort(); } catch (e) {} }, ms || 8000);
    var fetchP = originalFetch(url, opts).then(function (r) {
      if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : '?'));
      return r.text();
    });
    var racers = [fetchP, new Promise(function (_, reject) {
      setTimeout(function () { timedOut = true; reject(new Error('下载超时')); }, (ms || 8000) + 500);
    })];
    if (signal) racers.push(new Promise(function (_, reject) {
      function onAbort() { var ce = new Error('已取消更新'); ce.cancelled = true; if (ctrl) { try { ctrl.abort(); } catch (e) {} } reject(ce); }
      if (signal.aborted) onAbort();
      else if (signal.addEventListener) signal.addEventListener('abort', onAbort);
    }));
    return Promise.race(racers).then(function (t) { if (timer) clearTimeout(timer); return t; }, function (e) {
      if (timer) clearTimeout(timer);
      if (signal && signal.aborted) { var ce = new Error('已取消更新'); ce.cancelled = true; throw ce; }
      if (timedOut) throw new Error('下载超时');
      throw e;
    });
  }
  function fetchRemoteFile(file, ms, signal, onRoute) {
    var routes = updateRoutes(file), i = 0;
    function tryNext() {
      if (signal && signal.aborted) { var ce = new Error('已取消更新'); ce.cancelled = true; return Promise.reject(ce); }
      if (i >= routes.length) return Promise.reject(new Error('所有更新源都没拉到'));
      var url = routes[i++];
      if (onRoute) onRoute(i, routes.length);
      return fetchUpdateText(url, ms, signal).catch(function (e) {
        if (e && e.cancelled) throw e;
        return tryNext(); // 旧缓存/坏路由继续试下一条
      });
    }
    return tryNext();
  }
  function parseManifestVersion(text) {
    try { var v = (JSON.parse(text) || {}).version; if (v) return String(v); } catch (e) {}
    var m = String(text || '').match(/"version"\s*:\s*"([\d.]+)"/);
    return m ? m[1] : '';
  }
  function loadHotCache() {
    try {
      var raw = hostWin.localStorage.getItem(HOT_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      return c && c.version && c.code ? c : null;
    } catch (e) { return null; }
  }
  function saveHotCache(version, code) {
    try {
      hostWin.localStorage.setItem(HOT_KEY, JSON.stringify({ version: version, code: code, at: Date.now() }));
      var back = loadHotCache();
      return !!(back && back.version === version && back.code === code); // 回读验证真存上了
    } catch (e) { return false; }
  }
  function clearHotCache() { try { hostWin.localStorage.removeItem(HOT_KEY); } catch (e) {} }
  // 黑色进度条：只在用户自己点检查更新/单独更新时出现，打开面板静默检测绝不冒
  function showUpdateBar(stage, pct, canCancel) {
    try {
      ensureStyle();
      var bar = $('acs-update-bar');
      if (!bar) {
        bar = doc.createElement('div'); bar.id = 'acs-update-bar';
        bar.setAttribute('data-no-capture', 'true');
        bar.innerHTML = '<div class="acs-ub-text"></div><div class="acs-ub-track"><i></i></div>'
          + '<button id="acs-update-cancel" type="button">取消</button>';
        doc.body.appendChild(bar);
        bar.querySelector('#acs-update-cancel').addEventListener('click', function () { cancelUpdate(); });
      }
      bar.querySelector('.acs-ub-text').textContent = stage;
      bar.querySelector('.acs-ub-track i').style.width = Math.max(2, Math.min(100, pct)) + '%';
      bar.querySelector('#acs-update-cancel').style.display = canCancel ? '' : 'none';
    } catch (e) {}
  }
  function hideUpdateBar(delay) {
    setTimeout(function () { var b = $('acs-update-bar'); if (b) b.remove(); }, delay || 0);
  }
  function cancelUpdate() {
    if (updateAbort) { try { updateAbort.abort(); } catch (e) {} }
  }
  function setUpdateState(patch) {
    Object.assign(updateState, patch || {});
    if ($('acs-overlay')) renderPanel(true);
  }
  // manual=false 是打开面板的静默检测：只拉小清单比版本，不下载代码、不冒黑条、不弹窗
  function checkUpdate(manual) {
    if (updateState.status === 'checking' || updateState.status === 'updating') return Promise.resolve(updateState);
    if (!manual && Date.now() - lastSilentCheckAt < 30 * 60000 && updateState.checkedAt) return Promise.resolve(updateState);
    if (!manual) lastSilentCheckAt = Date.now();
    var ctrl = null;
    try { if (hostWin.AbortController) ctrl = new hostWin.AbortController(); } catch (e) {}
    if (manual) { updateAbort = ctrl; showUpdateBar('正在检查更新…', 15, true); }
    setUpdateState({ status: 'checking', message: '正在检查更新…' });
    return fetchRemoteFile('manifest.json', 6000, ctrl && ctrl.signal, function (i, n) {
      if (manual) showUpdateBar('正在检查更新（第 ' + i + '/' + n + ' 条线路）…', 15 + i * 12, true);
    }).then(function (text) {
      var latest = parseManifestVersion(text);
      if (!latest) throw new Error('拉到的更新清单不对');
      updateState.checkedAt = Date.now();
      if (cmpVer(latest, VERSION) > 0) {
        setUpdateState({ status: 'available', latestVersion: latest, message: '有新版 v' + latest + '（你现在是 v' + VERSION + '），点「单独更新」就能升，不用刷新酒馆。' });
        if (manual) { showUpdateBar('有新版 v' + latest, 100, false); hideUpdateBar(1600); toast('有新版 v' + latest + '，点「单独更新」升级。'); }
      } else {
        setUpdateState({ status: 'latest', latestVersion: latest, message: '已是最新版 v' + VERSION + '，不用更新。' });
        if (manual) { showUpdateBar('已是最新版 v' + VERSION, 100, false); hideUpdateBar(1600); toast('已是最新版 v' + VERSION + '。'); }
      }
      return updateState;
    }).catch(function (e) {
      if (e && e.cancelled) {
        setUpdateState({ status: 'idle', message: '已取消检查更新。' });
        if (manual) { showUpdateBar('已取消', 100, false); hideUpdateBar(900); }
        return updateState;
      }
      // 仓库没建好/网络不行：人话提示，绝不误报已是最新
      setUpdateState({ status: 'error', message: '更新源还没就绪或网络不行，这次没查到（不代表已是最新）。过会儿再点「检查更新」试试，插件照常能用。' });
      if (manual) { showUpdateBar('没查到更新源，过会儿再试', 100, false); hideUpdateBar(2200); toast('更新源还没就绪或网络不行，过会儿再试。'); }
      return updateState;
    }).then(function (r) { if (manual) updateAbort = null; return r; });
  }
  function validateUpdateCode(code, expectedVersion) {
    code = String(code || '');
    if (code.length < 20000) throw new Error('拉到的代码太短，不对劲');
    var m = code.match(/var VERSION\s*=\s*'([\d.]+)'/);
    if (!m) throw new Error('拉到的代码里找不到版本号');
    if (cmpVer(m[1], VERSION) <= 0) throw new Error('拉到的是旧版 v' + m[1] + '，不降级，已拦下');
    if (expectedVersion && cmpVer(m[1], expectedVersion) !== 0) throw new Error('代码版本 v' + m[1] + ' 和清单 v' + expectedVersion + ' 对不上，已拦下');
    if (code.indexOf('__apiChannelSwitcher') < 0) throw new Error('拉到的不是模型驿站的代码，已拦下');
    new Function(code); // 只编译检查语法，不运行；语法坏在这里就拦下
    return m[1];
  }
  function doSeparateUpdate() {
    if (updateState.status === 'updating' || updateState.status === 'checking') return Promise.resolve(updateState);
    var ctrl = null;
    try { if (hostWin.AbortController) ctrl = new hostWin.AbortController(); } catch (e) {}
    updateAbort = ctrl;
    var signal = ctrl && ctrl.signal;
    var prevHotRaw = null;
    try { prevHotRaw = hostWin.localStorage.getItem(HOT_KEY); } catch (e) {}
    var dataBefore = { channels: state.channels.length, schemes: state.schemes.length,
      keys: state.channels.reduce(function (n, ch) { return n + ch.keys.filter(function (k) { return k.value; }).length; }, 0) };
    setUpdateState({ status: 'updating', progress: 5, stage: '先备份你的站子/方案…', message: '正在单独更新，中途关面板也没事，点黑条上的「取消」可停。' });
    showUpdateBar('先备份你的站子/方案…', 8, true);
    try { snapshotRestore('更新前自动备份'); } catch (e) {}
    showUpdateBar('正在确认最新版…', 18, true);
    return fetchRemoteFile('manifest.json', 6000, signal).then(function (text) {
      var latest = parseManifestVersion(text);
      if (!latest) throw new Error('拉到的更新清单不对');
      updateState.latestVersion = latest; updateState.checkedAt = Date.now();
      if (cmpVer(latest, VERSION) <= 0) {
        setUpdateState({ status: 'latest', progress: 100, stage: '已是最新', message: '已是最新版 v' + VERSION + '，不用更新（没有下载任何东西）。' });
        showUpdateBar('已是最新版 v' + VERSION, 100, false); hideUpdateBar(1600);
        toast('已是最新版 v' + VERSION + '。');
        return null;
      }
      setUpdateState({ progress: 30, stage: '正在下载 v' + latest + '…' });
      showUpdateBar('正在下载 v' + latest + '…', 35, true);
      return fetchRemoteFile('index.js', 15000, signal, function (i, n) {
        showUpdateBar('正在下载 v' + latest + '（第 ' + i + '/' + n + ' 条线路）…', 35 + i * 8, true);
      }).then(function (code) { return { latest: latest, code: code }; });
    }).then(function (got) {
      if (!got) return updateState;
      if (signal && signal.aborted) { var ce = new Error('已取消更新'); ce.cancelled = true; throw ce; }
      showUpdateBar('下载好了，正在校验…', 78, true);
      setUpdateState({ progress: 78, stage: '正在校验…' });
      var ver = validateUpdateCode(got.code, got.latest);
      showUpdateBar('校验通过，正在存好并切换…', 90, false);
      setUpdateState({ progress: 90, stage: '正在切换…' });
      var saved = saveHotCache(ver, got.code);
      state.settings.updateSeenVersion = VERSION; // 新版打开时给更新公告，关掉就不再冒
      state.settings.updateDismissedVersion = '';
      saveState();
      addLog('update', '单独更新到 v' + ver + '（热切换，更新前已自动备份：' + dataBefore.channels + ' 个站子、' + dataBefore.schemes + ' 套方案、' + dataBefore.keys + ' 把钥匙）。');
      hostWin.__acsHotUpdateReopen = Date.now();
      try {
        (0, eval)(got.code); // 新代码会销毁旧副本并自己初始化，数据在同一存档里不丢
      } catch (evalErr) {
        // 切换失败回滚：恢复旧热缓存，旧副本重新初始化，数据不动
        try {
          if (prevHotRaw) hostWin.localStorage.setItem(HOT_KEY, prevHotRaw);
          else hostWin.localStorage.removeItem(HOT_KEY);
        } catch (e) {}
        delete hostWin.__acsHotUpdateReopen;
        throw new Error('新版启动失败，已退回 v' + VERSION + '，你的站子/方案都在。');
      }
      var nowApi = hostWin.__apiChannelSwitcher;
      if (!nowApi || cmpVer(nowApi.version, ver) !== 0) {
        try {
          if (prevHotRaw) hostWin.localStorage.setItem(HOT_KEY, prevHotRaw);
          else hostWin.localStorage.removeItem(HOT_KEY);
        } catch (e) {}
        throw new Error('新版没接上，已退回 v' + VERSION + '，你的站子/方案都在。');
      }
      if (!saved) {
        try { toast('已切到 v' + ver + '，但这台设备空间不够没存下缓存，刷新酒馆可能变回旧版；可以在扩展管理器里更新一次本体。'); } catch (e) {}
      }
      return updateState;
    }).catch(function (e) {
      updateAbort = null;
      if (e && e.cancelled) {
        setUpdateState({ status: 'idle', progress: 0, stage: '', message: '已取消更新，还是 v' + VERSION + '，数据没动。' });
        showUpdateBar('已取消更新', 100, false); hideUpdateBar(1200);
        toast('已取消更新，还是 v' + VERSION + '。');
        addLog('update', '取消了单独更新，仍是 v' + VERSION + '。');
        return updateState;
      }
      setUpdateState({ status: 'error', progress: 0, stage: '', message: '更新没成：' + (e && e.message ? e.message : '网络问题') + '。还是 v' + VERSION + '，站子/钥匙/方案都在，过会儿再试。' });
      showUpdateBar('更新没成，还是 v' + VERSION, 100, false); hideUpdateBar(2400);
      toast('更新没成，还是 v' + VERSION + '，数据都在。');
      addLog('update', '单独更新失败：' + (e && e.message ? e.message : '未知') + '，已保持 v' + VERSION + '。');
      return updateState;
    }).then(function (r) { updateAbort = null; return r; });
  }
  function renderUpdateCard() {
    var u = updateState;
    var msg = u.message || '打开面板时会自动悄悄查一次，有新版只在这里提醒，不会自己下载。升不升你说了算。';
    var html = '<div class="acs-card" id="acs-update-card"><div class="acs-name">版本与更新</div>'
      + '<div class="acs-small" style="font-size:15px;color:#1f2a23;margin-top:4px">当前版本 <b style="font-size:19px;color:#14532d">v' + VERSION + '</b>'
      + (u.latestVersion && cmpVer(u.latestVersion, VERSION) > 0 ? '　·　最新版 v' + esc(u.latestVersion) : '') + '</div>'
      + '<div class="acs-small" style="margin-top:6px">' + esc(msg) + '</div>';
    if (u.status === 'updating' || u.status === 'checking') {
      html += '<div class="acs-bar" style="margin-top:12px"><i style="width:' + Math.max(3, u.progress || 10) + '%"></i></div>'
        + '<div class="acs-small" style="margin-top:6px">' + esc(u.stage || '处理中…') + '　更新中关面板也没事。</div>'
        + '<button class="acs-btn acs-danger" data-act="update-cancel" style="width:100%;margin-top:10px">取消更新</button>';
    } else {
      html += '<div class="acs-row"><button class="acs-btn" data-act="check-update" style="flex:1">检查更新</button>'
        + '<button class="acs-btn acs-primary" data-act="separate-update" style="flex:1">单独更新</button></div>'
        + '<div class="acs-small" style="margin-top:8px">单独更新只更新模型驿站自己，热切换不用刷新酒馆；只升不降，更新前自动备份你的站子/方案。</div>';
    }
    html += '<details class="acs-details"><summary>更新日志（点开看）</summary>'
      + CHANGELOG.map(function (c) { return '<div class="acs-small" style="margin:7px 0"><b style="color:#1f2a23">v' + c[0] + '</b>　' + esc(c[1]) + '</div>'; }).join('')
      + '</details></div>';
    return html;
  }
  function updateBannerHtml() {
    var seen = state.settings.updateSeenVersion;
    if (seen && cmpVer(seen, VERSION) < 0) {
      return '<div class="acs-upbanner"><div style="flex:1"><b>已更新到 v' + VERSION + '</b><div class="acs-small">' + esc((CHANGELOG[0] || [])[1] || '') + '</div></div>'
        + '<button class="acs-btn" data-act="changelog-dismiss">知道了</button></div>';
    }
    if (updateState.status === 'available' && updateState.latestVersion
        && state.settings.updateDismissedVersion !== updateState.latestVersion) {
      return '<div class="acs-upbanner"><div style="flex:1"><b>有新版 v' + esc(updateState.latestVersion) + '</b>'
        + '<div class="acs-small">你现在是 v' + VERSION + '。不会自己下载，你想升再点单独更新。</div></div>'
        + '<button class="acs-btn acs-primary" data-act="update-goto">去更新</button>'
        + '<button class="acs-btn" data-act="update-dismiss">先不用</button></div>';
    }
    return '';
  }

  /* ---------- 样式（清新浅色，驿站绿） ---------- */
  var CSS = [
    /* 颜色对比最高优先：全套隔离宿主美化，深色高对比，实色底不透水印 */
    '#acs-overlay,#acs-overlay *,#acs-mini,#acs-mini *,#acs-bookmark,#acs-update-bar,#acs-update-bar *{font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif!important;text-shadow:none!important;filter:none!important;-webkit-text-fill-color:currentColor!important;letter-spacing:normal!important;box-sizing:border-box!important}',
    '#acs-overlay *::before,#acs-overlay *::after,#acs-mini *::before,#acs-mini *::after{content:none!important;background:none!important;background-image:none!important}',
    '#acs-bookmark{position:fixed;right:0;top:210px;width:32px;min-height:100px;z-index:2147483000;border:0;border-radius:14px 0 0 14px;background:#1f6f5a!important;background-image:none!important;color:#ffffff!important;writing-mode:vertical-rl;letter-spacing:.3em!important;font-size:14px;font-weight:800;box-shadow:-3px 5px 12px rgba(31,80,64,.35);cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;padding:10px 0}',
    '#acs-mini{position:fixed;right:12px;top:70px;width:308px;max-width:calc(100vw - 24px);max-height:calc(100vh - 90px);overflow-y:auto;z-index:2147483001;background:#fffdf7!important;background-image:none!important;color:#1f2a23!important;border:2px solid #9fc6b3;border-radius:22px;padding:16px;box-shadow:0 10px 26px rgba(50,80,64,.22);font-size:14px;line-height:1.55}',
    '#acs-mini.acs-theme-cream{background:#fdf3df!important}#acs-mini.acs-theme-mint{background:#e9f6ec!important}#acs-mini.acs-theme-peach{background:#fdeef0!important}',
    '.acs-minihead{display:flex;align-items:center;gap:9px;cursor:move;touch-action:none;color:#1f2a23!important}',
    '.acs-logo{width:40px;height:40px;border-radius:13px;background:#1f6f5a!important;color:#ffffff!important;display:grid;place-items:center;font-size:19px;flex:none}',
    '.acs-minihero{background:#1f6f5a!important;background-image:none!important;border-radius:16px;padding:14px;color:#ffffff!important;margin-top:12px}',
    '.acs-minihero small{font-size:13px;color:#e8f5ec!important}.acs-minihero b{display:block;font-size:20px;margin:3px 0;word-break:break-all;color:#ffffff!important}.acs-minihero span{font-size:13.5px;color:#ffffff!important}',
    '.acs-qrow{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:2px solid #c8d8ca;background:#ffffff!important;border-radius:15px;padding:10px 12px;cursor:pointer;min-height:54px;color:#1f2a23!important;margin-top:8px}',
    '.acs-qrow.acs-on{border-color:#1f6f5a;background:#e9f6ec!important}',
    '.acs-qdot{width:11px;height:11px;border-radius:50%;background:#8aa391;flex:none}.acs-qrow.acs-on .acs-qdot{background:#1f7a4d;box-shadow:0 0 0 4px #cde9d6}',
    '.acs-qrow b{font-size:14.5px;display:block;word-break:break-all;color:#1f2a23!important}.acs-qrow span{font-size:13px;color:#435248!important}',
    '.acs-qms{margin-left:auto;text-align:right;flex:none}.acs-qms b{color:#14532d!important;font-size:15px}',
    '#acs-mini-resize{position:absolute;left:0;bottom:0;width:36px;height:36px;cursor:nwse-resize;touch-action:none;color:#1f6f5a!important;font-size:18px;display:grid;place-items:center}',
    '#acs-overlay{position:fixed;inset:0;z-index:2147483002;display:flex;align-items:flex-start;justify-content:center;padding:12px;background:rgba(38,52,44,.45)!important;box-sizing:border-box}',
    '#acs-modal{background:#fffdf7!important;background-image:none!important;color:#1f2a23!important;width:100%;max-width:560px;max-height:calc(100vh - 24px);overflow-y:auto;border-radius:22px;box-shadow:0 12px 34px rgba(40,64,50,.3);font-size:15px;line-height:1.6;position:relative}',
    '.acs-head{position:relative;padding:18px 64px 6px 20px;color:#1f2a23!important}',
    '.acs-title{font-size:22px;font-weight:800;color:#1f2a23!important}',
    '.acs-sub{color:#435248!important;font-size:13.5px;margin-top:2px}',
    '#acs-saved{color:#14532d!important;font-size:13px;font-weight:800;margin-top:5px}',
    '#acs-close,.acs-x{position:absolute;top:12px;right:12px;width:48px;height:48px;border-radius:50%;border:2px solid #b9cec0;background:#ffffff!important;color:#1f2a23!important;font-size:22px;line-height:1;cursor:pointer;z-index:3}',
    '#acs-mini .acs-x{position:static;width:44px;height:44px;flex:none;margin-left:auto}',
    '.acs-current{margin:8px 20px 0;background:#1f6f5a!important;background-image:none!important;color:#ffffff!important;border-radius:16px;padding:13px 15px;font-size:14.5px;font-weight:650}',
    '#acs-status{display:none;margin:10px 20px 0;background:#fdf0d2!important;border:2px solid #d9b45c;color:#4d3405!important;border-radius:14px;padding:10px 14px;font-size:14px;font-weight:650}',
    '.acs-tabs{display:flex;gap:8px;padding:14px 20px 4px}',
    '.acs-tab{flex:1;min-height:48px;padding:0 8px;border-radius:999px;border:2px solid #c8d8ca;background:#ffffff!important;color:#33413a!important;font-size:15px;font-weight:750;cursor:pointer}',
    '.acs-tab.acs-on{background:#1f6f5a!important;border-color:#1f6f5a;color:#ffffff!important}',
    '.acs-body{padding:14px 20px 28px;color:#1f2a23!important}',
    '.acs-card{background:#ffffff!important;background-image:none!important;border:2px solid #d3e0d4;border-radius:18px;padding:16px;margin-bottom:14px;box-shadow:0 3px 10px rgba(60,90,70,.07);color:#1f2a23!important}',
    '.acs-card.acs-active{border-color:#1f6f5a;background:#f4fbf4!important}',
    '.acs-card.acs-rec{background:#eef7ec!important;border-color:#9fc6b3}',
    '.acs-name{font-size:17px;font-weight:800;word-break:break-all;color:#1f2a23!important}',
    '.acs-meta{color:#435248!important;font-size:13px;word-break:break-all;margin-top:2px}',
    '.acs-balance{color:#14532d!important;font-weight:800;font-size:14.5px;margin-top:6px}',
    '.acs-chip{display:inline-block;background:#fdf0d2!important;color:#5f3f12!important;border:1px solid #e3c98a;border-radius:999px;padding:3px 10px;font-size:13px;font-weight:750;margin:4px 4px 0 0}',
    '.acs-chip.acs-mint{background:#d9efdd!important;color:#14532d!important;border-color:#9fc6b3}.acs-chip.acs-blue{background:#dde9f5!important;color:#23486b!important;border-color:#a9c2dc}.acs-chip.acs-rose{background:#f9dedb!important;color:#7d2f2f!important;border-color:#dfa9a3}',
    '.acs-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}',
    '.acs-btn{min-height:48px;padding:8px 15px;border-radius:14px;border:2px solid #b9cec0;background:#ffffff!important;color:#1f2a23!important;font-size:14.5px;font-weight:750;cursor:pointer}',
    '.acs-btn:active{transform:scale(.98)}',
    '.acs-btn.acs-primary{background:#1f6f5a!important;border-color:#1f6f5a;color:#ffffff!important;font-weight:800}',
    '.acs-btn.acs-danger{color:#8f2f27!important;border-color:#d99a92;background:#fff5f3!important}.acs-btn.acs-danger2{background:#9c332a!important;color:#ffffff!important;border-color:#9c332a;font-weight:800}',
    '.acs-btn:disabled{color:#5a6a5f!important;background:#edf2ec!important;border-color:#c8d8ca;opacity:1!important}',
    '.acs-modelrow{display:flex;align-items:center;gap:8px;padding:10px 0;border-top:1.5px dashed #c8d8ca;color:#1f2a23!important}',
    '.acs-modelrow .acs-mname{flex:1;min-width:0;word-break:break-all}',
    '.acs-small{font-size:13.5px;color:#435248!important;line-height:1.6}',
    '.acs-label{display:block;font-size:14.5px;font-weight:800;margin:15px 0 6px;color:#1f2a23!important}',
    '.acs-input,.acs-select,.acs-textarea{width:100%;min-height:48px;border:2px solid #b9cec0;border-radius:13px;padding:10px 13px;font-size:16px;background:#ffffff!important;color:#1f2a23!important}',
    '.acs-input::placeholder,.acs-textarea::placeholder{color:#5a6a5f!important;opacity:1!important}',
    '.acs-textarea{min-height:72px;resize:vertical}',
    '.acs-keyrow,.acs-editmodel{background:#f4f8f2!important;border:1.5px solid #d3e0d4;border-radius:16px;padding:12px;margin-bottom:10px;color:#1f2a23!important}',
    '.acs-switchrow{display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1.5px solid #dfe8dc;color:#1f2a23!important}',
    '.acs-switchrow:last-child{border-bottom:0}.acs-switchrow .acs-swt{flex:1}',
    '.acs-switch{flex:none;width:72px;min-height:40px;border-radius:999px;border:2px solid #8aa391;background:#e3ece2!important;color:#33413a!important;font-size:14px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:3px 6px 3px 10px}',
    '.acs-switch .acs-knob{width:26px;height:26px;border-radius:50%;background:#ffffff!important;border:2px solid #8aa391;flex:none}',
    '.acs-switch[aria-checked="true"]{background:#1f6f5a!important;border-color:#1f6f5a;color:#ffffff!important;flex-direction:row-reverse;padding:3px 10px 3px 6px}',
    '.acs-switch[aria-checked="true"] .acs-knob{background:#ffffff!important;border-color:#ffffff}',
    '.acs-switch.big{width:92px;min-height:48px;font-size:16px}',
    'input[type=checkbox].acs-check{width:26px;height:26px;accent-color:#1f6f5a;flex:none;appearance:auto!important;-webkit-appearance:checkbox!important;opacity:1!important;position:static!important}',
    '.acs-seg{display:flex;background:#e3ece2!important;border-radius:13px;padding:4px;gap:4px;flex-wrap:wrap}',
    '.acs-seg button{flex:1;min-width:70px;border:0;background:transparent!important;padding:10px 4px;border-radius:10px;font-weight:800;color:#33413a!important;min-height:46px;cursor:pointer;font-size:13.5px}',
    '.acs-seg button.acs-on{background:#1f6f5a!important;color:#ffffff!important}',
    '.acs-logitem{display:flex;gap:10px;padding:11px 0;border-bottom:1.5px solid #dfe8dc;font-size:14px;line-height:1.6;word-break:break-all;color:#1f2a23!important}',
    '.acs-logtype{flex:none;height:fit-content;font-size:12.5px;font-weight:800;border-radius:999px;padding:4px 9px;background:#d9efdd!important;color:#14532d!important;border:1px solid #9fc6b3}',
    '.acs-logtype.acs-lerr{background:#f9dedb!important;color:#7d2f2f!important;border-color:#dfa9a3}.acs-logtype.acs-lbalance{background:#fdf0d2!important;color:#5f3f12!important;border-color:#e3c98a}.acs-logtype.acs-lsys{background:#dde9f5!important;color:#23486b!important;border-color:#a9c2dc}.acs-logtype.acs-lspeed{background:#eadff5!important;color:#4b3570!important;border-color:#c3aede}.acs-logtype.acs-lupdate{background:#d9efdd!important;color:#14532d!important}',
    '.acs-help p{margin:9px 0;color:#1f2a23!important}.acs-empty{text-align:center;color:#435248!important;padding:26px 10px;line-height:1.7;font-size:14.5px}',
    '.acs-picker{max-height:260px;overflow-y:auto;border:2px solid #b9cec0;border-radius:14px;padding:8px 12px;background:#ffffff!important;color:#1f2a23!important}',
    '.acs-picker label{display:flex;gap:10px;align-items:center;padding:9px 2px;border-bottom:1.5px dashed #dfe8dc;word-break:break-all;font-size:14px;color:#1f2a23!important}',
    'details.acs-details{margin-top:10px}details.acs-details summary{cursor:pointer;min-height:46px;display:flex;align-items:center;color:#14532d!important;font-weight:800;font-size:14.5px}',
    '.acs-drawer{border:2px dashed #9fc6b3;border-radius:15px;margin-top:14px;padding:0 14px;background:#fbfef9!important}details.acs-drawer summary{min-height:52px}',
    '.acs-chainitem{display:flex;gap:12px;position:relative;padding:0 0 16px 2px;border-left:3px solid #c8d8ca;margin-left:15px;padding-left:18px;color:#1f2a23!important}',
    '.acs-chainitem:last-child{border-left-color:transparent}',
    '.acs-chainnum{width:32px;height:32px;border-radius:50%;background:#ffffff!important;border:2.5px solid #1f6f5a;color:#14532d!important;font-weight:800;display:grid;place-items:center;flex:none;z-index:1;font-size:14px;margin-left:-35px}',
    '.acs-chainitem.acs-cur .acs-chainnum{background:#1f6f5a!important;color:#ffffff!important;border-color:#1f6f5a}',
    '.acs-bar{height:10px;background:#d8e2d8!important;border-radius:999px;margin-top:9px;overflow:hidden}.acs-bar i{display:block;height:100%;border-radius:999px;background:#1f7a4d!important}',
    '.acs-bar i.acs-slow{background:#9a620f!important}.acs-bar i.acs-bad{background:#a33b32!important}',
    '.acs-note{background:#fdf0d2!important;border:1.5px solid #e3c98a;border-radius:14px;padding:12px 14px;font-size:13.5px;line-height:1.65;color:#4d3405!important;margin-top:12px}',
    '.acs-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}',
    '.acs-mini2{background:#f4f8f2!important;border:1.5px solid #d3e0d4;border-radius:15px;padding:12px;color:#1f2a23!important}.acs-mini2 small{color:#435248!important;font-size:13px;font-weight:700}.acs-mini2 b{display:block;font-size:19px;margin:3px 0;color:#1f2a23!important}.acs-mini2 span{font-size:13px;color:#435248!important}',
    '.acs-filebox{border:2px dashed #9fc6b3;border-radius:16px;padding:16px;text-align:center;background:#f4f8f2!important;font-size:14px;line-height:1.6;color:#1f2a23!important}',
    '.acs-restore{display:flex;align-items:center;gap:10px;padding:12px 0;border-bottom:1.5px solid #dfe8dc;font-size:14px;color:#1f2a23!important}.acs-restore span{color:#435248!important;font-size:13px;display:block}',
    'input[type=range].acs-range{width:100%;accent-color:#1f6f5a;height:40px}',
    '.acs-upbanner{display:flex;gap:9px;align-items:center;margin:12px 20px 0;background:#e9f6ec!important;border:2px solid #9fc6b3;border-radius:16px;padding:12px 14px;font-size:14px;color:#1f2a23!important}',
    '.acs-upbanner .acs-btn{flex:none}',
    '#acs-overlay a,#acs-mini a{color:#1e5f8a!important;text-decoration:underline!important;font-weight:700}',
    '.acs-ok{color:#14532d!important;font-weight:800}.acs-warn{color:#7a4d05!important;font-weight:800}.acs-bad{color:#8f2f27!important;font-weight:800}',
    '.acs-hero-model{font-size:24px;font-weight:800;word-break:break-all;color:#1f2a23!important;line-height:1.3}',
    '#acs-update-bar{position:fixed;left:50%;transform:translateX(-50%);bottom:22px;z-index:2147483005;width:min(430px,calc(100vw - 28px));background:#1f2a23!important;color:#ffffff!important;border-radius:16px;padding:13px 15px;box-shadow:0 10px 26px rgba(0,0,0,.35);font-size:14px}',
    '#acs-update-bar .acs-ub-track{height:8px;background:#435248!important;border-radius:999px;margin-top:9px;overflow:hidden}',
    '#acs-update-bar .acs-ub-track i{display:block;height:100%;background:#7fc7a5!important;border-radius:999px}',
    '#acs-update-cancel{margin-top:10px;min-height:46px;width:100%;border:2px solid #ffffff;background:transparent!important;color:#ffffff!important;border-radius:12px;font-size:14px;font-weight:800;cursor:pointer}'
  ].join('\n');
  function ensureStyle() {
    var st = $('acs-style');
    if (st) { if (st.textContent !== CSS) st.textContent = CSS; if (st.parentNode !== doc.head && doc.head) doc.head.appendChild(st); return; }
    st = doc.createElement('style'); st.id = 'acs-style'; st.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(st);
  }
  function currentText() {
    var ch = activeChannel();
    if (!ch) return '还没选站子。去「渠道」加一个站子，点「用这个站」，之后聊天就走它。';
    var m = findModel(ch, state.activeModelId), k = findKey(ch, state.activeKeyId);
    var sr = m ? successRate(m) : { rate: null };
    return '正在用：' + ch.name + ' / ' + modelLabel(m) + ' / 密钥「' + keyLabel(k) + '」 · ' + balanceDisplay(ch)
      + (m && m.latencyMs ? ' · 响应约 ' + (m.latencyMs / 1000).toFixed(1) + 's' : '')
      + (sr.rate != null ? ' · 成功率 ' + sr.rate + '%' : '');
  }
  function srText(m) {
    var sr = successRate(m);
    if (sr.rate == null) return '成功率还没数据';
    return '成功率 ' + sr.rate + '%（' + sr.wins + '/' + sr.samples + (sr.reliable ? '' : '，还不准') + '）';
  }
  function msText(e) {
    var ms = e.model.latencyMs || e.channel.siteLatencyMs;
    return ms ? (ms / 1000).toFixed(1) + 's' : '—';
  }
  function routeChainHtml(scheme) {
    var entries = resolveRoute(scheme, { keepOrder: true });
    if (!entries.length) return '<div class="acs-empty">线路还是空的。去「方案」新建一套，把站子+模型按顺序排好。</div>';
    return entries.map(function (e, i) {
      var cur = e.channel.id === state.activeChannelId && e.model.id === state.activeModelId;
      return '<div class="acs-chainitem' + (cur ? ' acs-cur' : '') + '"><div class="acs-chainnum">' + (i + 1) + '</div><div style="flex:1;min-width:0"><b>' + esc(e.channel.name) + ' · ' + esc(modelLabel(e.model)) + '</b>'
        + '<div class="acs-small">' + (cur ? '正在用 · ' : '') + '比例 ' + e.weight + ' 份 · ' + msText(e) + ' · ' + srText(e.model)
        + (e.cooling ? ' · 冷却中' : '') + (isLowBalance(e.channel, scheme) ? ' · 余额低' : '') + '</div></div>'
        + (cur ? '<span class="acs-chip acs-mint">当前</span>' : '<button class="acs-btn" data-act="use-entry" data-cid="' + e.channel.id + '" data-mid="' + e.model.id + '">用它</button>')
        + '</div>';
    }).join('');
  }
  function switchBtn(attrs, on, big) {
    return '<button type="button" class="acs-switch' + (big ? ' big' : '') + '" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" ' + attrs + '>'
      + '<span>' + (on ? '开' : '关') + '</span><span class="acs-knob"></span></button>';
  }
  function switchRow(key, title, desc, big) {
    return '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:800">' + title + '</div><div class="acs-small">' + desc + '</div></div>'
      + switchBtn('data-act="toggle-setting" data-key="' + key + '" data-setting="' + key + '"', !!state.settings[key], big) + '</div>';
  }

  function calcSelection() {
    var ch = findChannel(calcChannelId) || activeChannel() || state.channels[0] || null;
    var m = ch ? (findModel(ch, calcModelId) || enabledModels(ch)[0] || ch.models[0] || null) : null;
    if (ch) calcChannelId = ch.id;
    if (m) calcModelId = m.id;
    return { channel: ch, model: m };
  }
  function renderCalcOutputs() {
    var sel = calcSelection(), ch = sel.channel, m = sel.model;
    if (!ch) return '<div class="acs-empty">先加一个站子，再来算钱。</div>';
    var paid = $('acs-calc-paid') ? $('acs-calc-paid').value : state.settings.calcPaidCny;
    var got = $('acs-calc-got') ? $('acs-calc-got').value : state.settings.calcGotQuota;
    var avg = $('acs-calc-avg') ? numOr($('acs-calc-avg').value, 3000) : numOr(state.settings.calcAvgChars, 3000);
    var recharge = calcRecharge(paid, got);
    var cost = m ? calcModelCost(ch, m, avg) : null;
    var worth = balanceWorth(ch, m, avg);
    var html = '<div class="acs-grid2">'
      + '<div class="acs-mini2"><small>多少钱一额度</small><b style="font-size:16px">' + (recharge ? fmtMoney(recharge.unitPriceCny) : (unitPrice(ch) != null ? fmtMoney(unitPrice(ch)) : '还没数据')) + '</b><span>' + (recharge ? '按你填的充值算（估算）' : esc(pricingDisplay(ch))) + '</span></div>'
      + '<div class="acs-mini2"><small>这个模型真实成本</small><b style="font-size:16px">' + (cost && cost.cnyPer10kChars != null ? fmtMoney(cost.cnyPer10kChars) + '/万字' : '还没定价') + '</b><span>' + (cost && cost.cnyPerChat != null ? '聊一次约 ' + fmtMoney(cost.cnyPerChat) + '（' + avg + '字估算）' : '定价抓到或填单价后自动算') + '</span></div>'
      + '<div class="acs-mini2"><small>余额还值多少</small><b style="font-size:16px">' + (worth && worth.worthCny != null ? fmtMoney(worth.worthCny) : '算不出') + '</b><span>' + esc(balanceDisplay(ch)) + '</span></div>'
      + '<div class="acs-mini2"><small>大概还能聊</small><b>' + (worth && worth.chats != null ? worth.chats + ' 次' : '—') + '</b><span>按平均 ' + avg + ' 字估算</span></div></div>';
    if (m) {
      var cmp = compareModelCosts(m.modelId, avg);
      if (cmp.length > 1) {
        html += '<label class="acs-label">同模型跨站比价（¥/万字，估算）</label>' + cmp.map(function (r, i) {
          return '<div class="acs-modelrow"><div class="acs-mname"><b>' + esc(r.channel.name) + '</b>'
            + (i === 0 && r.cnyPer10k != null ? ' <span class="acs-chip acs-mint">最便宜</span>' : '')
            + '<div class="acs-small">' + esc(pricingDisplay(r.channel)) + '</div></div>'
            + '<b>' + (r.cnyPer10k != null ? fmtMoney(r.cnyPer10k) : '没定价') + '</b></div>';
        }).join('');
      }
    }
    return html;
  }
  function renderCalculator() {
    var sel = calcSelection();
    var html = '<details class="acs-details acs-drawer" id="acs-calc-drawer"><summary>算钱：多少钱一额度 / 聊一次多少钱 ⌄</summary>'
      + '<div class="acs-small">站子定价能自动抓就自动算；抓不到填充值数自己算。都是估算，单位统一换成 ¥。</div>';
    if (!state.channels.length) return html + '<div class="acs-empty">先加站子。</div></details>';
    html += '<label class="acs-label">站子 / 模型</label><div style="display:flex;gap:8px">'
      + '<select class="acs-select" id="acs-calc-channel" style="flex:1">' + state.channels.map(function (c) {
          return '<option value="' + c.id + '"' + (sel.channel && c.id === sel.channel.id ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('') + '</select>'
      + '<select class="acs-select" id="acs-calc-model" style="flex:1">' + (sel.channel ? sel.channel.models.map(function (m) {
          return '<option value="' + m.id + '"' + (sel.model && m.id === sel.model.id ? ' selected' : '') + '>' + esc(modelLabel(m)) + '</option>'; }).join('') : '') + '</select></div>'
      + '<label class="acs-label">充值换算：付了多少钱 / 到账多少额度</label><div style="display:flex;gap:8px">'
      + '<input class="acs-input" id="acs-calc-paid" inputmode="decimal" placeholder="付 ¥，比如 10" value="' + esc(state.settings.calcPaidCny) + '" style="flex:1">'
      + '<input class="acs-input" id="acs-calc-got" inputmode="decimal" placeholder="得额度，比如 5000000" value="' + esc(state.settings.calcGotQuota) + '" style="flex:1"></div>'
      + '<label class="acs-label">平均聊一次多少字</label><input class="acs-input" id="acs-calc-avg" inputmode="numeric" value="' + esc(state.settings.calcAvgChars) + '">'
      + '<div id="acs-calc-out">' + renderCalcOutputs() + '</div>'
      + '<button class="acs-btn acs-primary" data-act="calc-save-price" style="width:100%;margin-top:12px">把这个单价存到该站子</button>'
      + '<div class="acs-small" style="margin-top:8px">存好后自动安排的省钱/均衡打分就用真实 ¥ 成本，不看站子标的额度数。</div></details>';
    return html;
  }
  function renderHome() {
    var ch = activeChannel(), m = ch && findModel(ch, state.activeModelId);
    var arranged = arrangeAuto('', { silent: true });
    var ranked = arranged.ranked || [];
    var best = arranged.best, lock = lockedEntry();
    var curEntry = ranked.filter(function (e) { return e.channel.id === state.activeChannelId && e.model.id === state.activeModelId; })[0];
    var next = nextInRoute(activeScheme(), state.activeChannelId, state.activeModelId, { skipLowBalance: true });
    var mt = curEntry ? curEntry._metrics : null;
    var why = !state.channels.length ? '先加一个站子，剩下的全自动。'
      : lock ? '你手动锁定了这条，自动不会切走。点「解锁」恢复全自动安排。'
      : state.settings.fullAuto ? ('为什么走这条：' + (curEntry ? entryReason(curEntry) : '自动安排中')
          + (best && curEntry && best.model.id !== curEntry.model.id ? '。更优的是 ' + best.channel.name + '·' + modelLabel(best.model) + '，差距够大时会自动切。' : '。'))
      : '全自动关着，现在按手动方案走。打开全自动就不用自己排线路了。';
    var html = '<div class="acs-card">'
      + switchRow('fullAuto', '全自动', '自动抓站子数据、自动排线路、自动切换，你不用管', true)
      + '<div class="acs-small" style="margin-top:10px">正在用' + (ch ? ' · ' + esc(ch.name) : '') + (lock ? ' · <span class="acs-warn">已锁定</span>' : '') + '</div>'
      + '<div class="acs-hero-model">' + esc(m ? modelLabel(m) : '还没选模型') + '</div>'
      + '<div class="acs-small" style="margin-top:5px">' + esc(why) + '</div>'
      + '<div class="acs-grid2">'
      + '<div class="acs-mini2"><small>成功率</small><b>' + (mt && mt.rate != null ? mt.rate + '%' : '—') + '</b><span>' + esc(mt ? mt.rateSource : '还没数据') + '</span></div>'
      + '<div class="acs-mini2"><small>响应</small><b>' + (mt && mt.ms ? (mt.ms / 1000).toFixed(1) + 's' : '—') + '</b><span>' + esc(mt && mt.msSource ? mt.msSource : '还没数据') + '</span></div>'
      + '<div class="acs-mini2"><small>余额</small><b style="font-size:15px">' + esc(ch ? balanceDisplay(ch) : '—') + '</b><span>' + esc(ch ? pricingDisplay(ch) : '') + '</span></div>'
      + '<div class="acs-mini2"><small>下一家</small><b style="font-size:15px">' + esc(next ? next.channel.name + '·' + modelLabel(next.model) : '没有备线') + '</b><span>报错/太慢/余额低自动切</span></div></div>'
      + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="next-model" style="flex:1">换下一条 →</button>'
      + (lock ? '<button class="acs-btn" data-act="unlock" style="flex:1">解锁，恢复全自动</button>' : '')
      + '<button class="acs-btn" data-act="auto-probe" style="flex:1">立即自动检测</button>'
      + '<button class="acs-btn" data-act="open-mini" style="flex:1">小窗</button></div></div>';
    var famRec = familyRecommend();
    if (famRec.overall) {
      html += '<div class="acs-card acs-rec"><div class="acs-name">自动推荐</div>'
        + '<div class="acs-small">在你已加的模型里，按检测可用率+速度+价格挑的。可用率低于 80% 或异常的不推荐，已降级排后面。</div>'
        + '<div class="acs-modelrow"><div class="acs-mname"><b>整体最高：' + esc(modelLabel(famRec.overall.model)) + '</b>'
        + '<div class="acs-small">' + esc(famRec.overall.channel.name) + ' · ' + esc(entryReason(famRec.overall)) + '</div></div>'
        + '<button class="acs-btn acs-primary" data-act="use-entry" data-cid="' + famRec.overall.channel.id + '" data-mid="' + famRec.overall.model.id + '">用它</button></div>'
        + famRec.families.filter(function (f) { return f.entry !== famRec.overall; }).map(function (f) {
            return '<div class="acs-modelrow"><div class="acs-mname"><b>' + esc(f.family) + ' 里最高：' + esc(modelLabel(f.entry.model)) + '</b>'
              + '<div class="acs-small">' + esc(f.entry.channel.name) + ' · ' + esc(entryReason(f.entry)) + '</div></div>'
              + '<button class="acs-btn" data-act="use-entry" data-cid="' + f.entry.channel.id + '" data-mid="' + f.entry.model.id + '">用它</button></div>';
          }).join('')
        + (famRec.demoted.length ? '<div class="acs-small" style="margin-top:8px"><span class="acs-bad">已降级不推荐：</span>' + famRec.demoted.slice(0, 4).map(function (e) { return esc(modelLabel(e.model)) + '（' + esc(entryReason(e)) + '）'; }).join('；') + '</div>' : '')
        + '</div>';
    }
    html += '<div class="acs-card"><div class="acs-name">自动安排排行</div>'
      + '<div class="acs-small">按成功率、速度、真实成本自动排。点「用它」会锁定，自动不再切走。</div>'
      + '<div class="acs-seg" style="margin-top:12px">'
      + [['balanced', '均衡'], ['speed', '速度'], ['success', '成功率'], ['cheap', '省钱']].map(function (x) {
          return '<button data-act="pick-mode" data-mode="' + x[0] + '" class="' + (state.settings.pickMode === x[0] ? 'acs-on' : '') + '">' + x[1] + '</button>';
        }).join('') + '</div>';
    if (!ranked.length) html += '<div class="acs-empty">还没有模型。去「渠道」加站子、拉模型，之后全自动。</div>';
    ranked.slice(0, 8).forEach(function (e, i) {
      var cur = e.channel.id === state.activeChannelId && e.model.id === state.activeModelId;
      html += '<div class="acs-modelrow"><div class="acs-chainnum" style="margin-left:0">' + (i + 1) + '</div>'
        + '<div class="acs-mname"><b>' + esc(modelLabel(e.model)) + '</b>' + (cur ? ' <span class="acs-chip acs-mint">当前</span>' : '')
        + '<div class="acs-small">' + esc(e.channel.name) + ' · ' + ((e._metrics && e._metrics.rate != null && e._metrics.rate < 80) ? '<span class="acs-bad">' + esc(entryReason(e)) + ' · 已降级</span>' : esc(entryReason(e))) + (e.model.siteSampleLow ? ' · 样本少' : '') + '</div></div>'
        + (cur ? '' : '<button class="acs-btn" data-act="use-entry" data-cid="' + e.channel.id + '" data-mid="' + e.model.id + '">用它</button>') + '</div>';
    });
    html += renderCalculator();
    html += '<details class="acs-details acs-drawer"><summary>自动设置 / 手动方案（次要）⌄</summary>'
      + switchRow('autoSwitchOnError', '报错自动换下家', '连着失败达到次数才换')
      + switchRow('autoSwitchSlow', '太慢自动换下家', '超过设定秒数还没回完就换好下家')
      + '<label class="acs-label">等多久算太慢：<span id="acs-slow-val">' + state.settings.slowThresholdSec + ' 秒</span></label>'
      + '<input type="range" class="acs-range" id="acs-slow-range" min="5" max="60" step="5" value="' + state.settings.slowThresholdSec + '">'
      + switchRow('demoteLowSuccess', '成功率太低自动降级', '低于 80% 的排到后面，恢复自动升回')
      + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="save-settings">保存设置</button>'
      + '<button class="acs-btn" data-act="manual-schemes">手动方案</button></div>'
      + '<div class="acs-small" style="margin:10px 0">手动方案启用后全自动会关；想恢复点上面全自动开关。</div></details></div>';
    html += '<div class="acs-card"><div class="acs-name">最近自动做了什么</div>'
      + (state.log.length ? state.log.slice(0, 3).map(function (l) { return '<div class="acs-logitem"><span class="acs-logtype acs-l' + l.type + '">' + (LOG_TYPES[l.type] || '记录') + '</span><div>' + esc(l.text) + '<div class="acs-small">' + esc(l.t) + '</div></div></div>'; }).join('')
        : '<div class="acs-empty">还没有记录。</div>') + '</div>';
    return html;
  }
  function renderChannels() {
    var html = '<div class="acs-card acs-rec"><div class="acs-name">一键导入站子</div>'
      + '<div class="acs-small">贴一个站子网址（或网址+钥匙），点一次：自动检测定价、监控可用率、模型、余额并补全。检测网址你自己填、只存本地，不内置任何站子。</div>'
      + '<input class="acs-input" id="acs-smart-input" placeholder="贴网址，或网址 + 钥匙" autocapitalize="off" style="margin-top:10px">'
      + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="smart-import" style="flex:1">' + (smartRunning ? '检测中…' : '一键自动检测导入') + '</button>'
      + (smartRunning ? '<button class="acs-btn acs-danger" data-act="smart-cancel">取消检测</button>' : '') + '</div>'
      + (smartLog.length ? '<div class="acs-note" style="background:#e9f6ec;color:#1f2a23">' + smartLog.map(function (t) { return '· ' + esc(t); }).join('<br>') + '</div>' : '')
      + '</div>';
    html += '<input class="acs-input" id="acs-search" type="search" placeholder="搜站子、风味、标签、适合的卡、模型…" style="margin-bottom:10px">';
    var ftags = tagList();
    if (ftags.length) html += '<div style="margin-bottom:12px">' + ftags.slice(0, 12).map(function (t) {
      return '<button class="acs-chip" data-act="flavor-chip" data-tag="' + esc(t) + '" style="border:1px solid #e3c98a;min-height:38px;cursor:pointer">' + esc(t) + '</button>'; }).join('') + '</div>';
    if (!state.channels.length) html += '<div class="acs-empty">还没有站子。<br>点下面「＋ 加一个站子」，只填名字、地址、钥匙三样就行。</div>';
    state.channels.forEach(function (ch) {
      var isActive = ch.id === state.activeChannelId;
      var searchText = [ch.name, ch.flavor, ch.tags, ch.suitable, ch.note, ch.models.map(function (m) { return m.modelId + ' ' + m.alias + ' ' + m.tags; }).join(' ')].join(' ').toLowerCase();
      html += '<div class="acs-card' + (isActive ? ' acs-active' : '') + '" data-search="' + esc(searchText) + '">';
      html += '<div class="acs-name">' + esc(ch.name) + (isActive ? ' <span class="acs-chip acs-mint">正在用</span>' : '') + (ch.enabled === false ? ' <span class="acs-chip">已停用</span>' : '') + '</div>';
      html += '<div class="acs-meta">' + esc(ch.baseUrl) + '</div>';
      html += '<div class="acs-balance">' + esc(balanceDisplay(ch)) + '</div>';
      html += '<div class="acs-small" style="margin-top:4px">' + esc(pricingDisplay(ch)) + (ch.pricing.displayRatio ? ' · ' + esc(ch.pricing.displayRatio) : '') + ' · 数据来源：' + esc(ch.probe.status === 'ok' ? (ch.probe.source || '站子渠道') + ' · ' + ch.probe.checkedAt : ch.probe.status === 'none' ? '你的实测' : '还没探测，打开面板会自动抓') + '</div>';
      if (ch.probe.failText) html += '<div class="acs-note">' + esc(ch.probe.failText) + '</div>';
      var qlinks = [];
      if (ch.monitorUrl) qlinks.push({ label: '模型监测', url: ch.monitorUrl, note: '' });
      if (ch.homepage) qlinks.push({ label: '官网/充值', url: ch.homepage, note: '' });
      if (ch.backupUrl) qlinks.push({ label: '备用地址', url: ch.backupUrl, note: '' });
      (ch.quickLinks || []).forEach(function (q) { qlinks.push(q); });
      if (qlinks.length) html += '<div class="acs-row">' + qlinks.map(function (q) {
        return '<a class="acs-btn" style="display:inline-flex;align-items:center;text-decoration:none" href="' + esc(/^https?:\/\//i.test(q.url) ? q.url : 'https://' + q.url) + '" target="_blank" rel="noopener">' + esc(q.label) + (q.note ? '（' + esc(q.note) + '）' : '') + '</a>';
      }).join('') + '</div><div class="acs-small">快捷链接只打开页面，不自动提交/签到。</div>';
      if (ch.flavor) html += '<div style="margin-top:6px">风味：' + esc(ch.flavor) + '</div>';
      if (ch.suitable) html += '<div style="margin-top:4px">适合的卡：' + esc(ch.suitable) + '</div>';
      if (ch.tags) html += '<div>' + chips(ch.tags, 'acs-mint') + '</div>';
      if (ch.note) html += '<div class="acs-small" style="margin-top:6px">' + esc(ch.note) + '</div>';
      html += '<div class="acs-small" style="margin-top:8px">' + enabledModels(ch).length + ' 个模型 · ' + enabledKeys(ch).length + ' 把钥匙' + (ch.siteLatencyMs ? ' · 敲门 ' + ch.siteLatencyMs + 'ms' : '') + '</div>';
      html += '<div class="acs-row">'
        + '<button class="acs-btn acs-primary" data-act="use-channel" data-id="' + ch.id + '">用这个站</button>'
        + '<button class="acs-btn" data-act="balance-edit" data-id="' + ch.id + '">改余额</button>'
        + '<button class="acs-btn" data-act="edit" data-id="' + ch.id + '">编辑</button>'
        + (confirmDeleteId === ch.id ? '<button class="acs-btn acs-danger2" data-act="delete-confirm" data-id="' + ch.id + '">再点一次，真的删除</button>'
          : '<button class="acs-btn acs-danger" data-act="delete" data-id="' + ch.id + '">删除</button>')
        + '</div>';
      if (ch.models.length) {
        html += '<details class="acs-details"><summary>模型列表（点开选）</summary>';
        ch.models.forEach(function (m) {
          var cur = isActive && m.id === state.activeModelId;
          html += '<div class="acs-modelrow"><div class="acs-mname"><b>' + esc(modelLabel(m)) + '</b>' + (cur ? ' <span class="acs-chip acs-mint">当前</span>' : '')
            + '<div class="acs-small">' + esc(m.modelId) + ' · ' + esc(entryReason({ channel: ch, model: m })) + (m.enabled === false ? ' · 已停用' : '') + '</div>'
            + (modelPriceDisplay(ch, m) ? '<div class="acs-small">' + esc(modelPriceDisplay(ch, m)) + '</div>' : '')
            + (m.tags ? '<div>' + chips(m.tags) + '</div>' : '') + (m.note ? '<div class="acs-small">' + esc(m.note) + '</div>' : '')
            + '</div><button class="acs-btn" data-act="use-entry" data-cid="' + ch.id + '" data-mid="' + m.id + '">用它</button></div>';
        });
        html += '</details>';
      }
      html += '</div>';
    });
    html += '<button class="acs-btn acs-primary" data-act="add-channel" style="width:100%">＋ 加一个站子（只填 3 样）</button>';
    html += renderBalanceEditor();
    html += '<div class="acs-small" style="margin-top:12px">提醒：截图发给别人之前，先遮住密钥那几行。密钥只存在你这台手机里。</div>';
    return html;
  }
  function renderBalanceEditor() {
    if (!state.channels.length) return '';
    var ch = findChannel(balanceEditId) || activeChannel() || state.channels[0];
    if (!ch) return '';
    balanceEditId = ch.id;
    var mb = ch.manualBalance;
    var html = '<div class="acs-card" id="acs-bal-card" style="margin-top:14px"><div class="acs-name">余额拉不出来？自己调</div>'
      + '<div class="acs-small">有些站子不给查余额，那就自己填。单位、低线、聊一次扣多少都你说了算，低余额提醒照样能用。</div>'
      + '<label class="acs-label">哪个站子</label><select class="acs-select" id="acs-bal-site">'
      + state.channels.map(function (c) { return '<option value="' + c.id + '"' + (c.id === ch.id ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('') + '</select>'
      + '<div class="acs-grid2"><div class="acs-mini2"><small>现在记的余额</small><b style="font-size:16px">' + esc(balanceDisplay(ch)) + '</b><span>来源一眼分清</span></div>'
      + '<div class="acs-mini2"><small>低线</small><b>' + (mb.lowThreshold === '' ? '没设' : esc(mb.lowThreshold)) + '</b><span>到这个数提前换下家</span></div></div>'
      + '<label class="acs-label">改成多少</label><div style="display:flex;gap:8px"><input class="acs-input" id="acs-bal-value" inputmode="decimal" placeholder="比如 62" style="flex:1">'
      + '<select class="acs-select" id="acs-bal-unit" style="width:118px;flex:none">'
      + ['¥', '$', '%', '次', '积分'].map(function (u) { return '<option value="' + u + '"' + (mb.unit === u ? ' selected' : '') + '>' + (u === '%' ? '% 额度' : u) + '</option>'; }).join('') + '</select></div>'
      + '<div class="acs-row"><button class="acs-btn" data-act="bal-adjust" data-d="10">充值了 +10</button><button class="acs-btn" data-act="bal-adjust" data-d="-10">用掉了 −10</button></div>'
      + '<button class="acs-btn acs-primary" data-act="bal-save" style="width:100%;margin-top:10px">保存这个余额</button>'
      + '<details class="acs-details acs-drawer"><summary>让它自己慢慢扣（可不填）⌄</summary>'
      + '<label class="acs-label">聊一次大概扣多少</label><input class="acs-input" id="acs-bal-perchat" inputmode="decimal" value="' + esc(mb.perChat) + '" placeholder="比如 0.5">'
      + '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:800">聊天后自动扣</div><div class="acs-small">按上面填的数减，只是估算，隔段时间改一次对齐</div></div>' + switchBtn('data-act="toggle-bal" data-field="autoDeduct" id="acs-bal-autodeduct"', !!mb.autoDeduct) + '</div>'
      + '<label class="acs-label">低于多少就提醒/换线</label><input class="acs-input" id="acs-bal-low" inputmode="decimal" value="' + esc(mb.lowThreshold) + '" placeholder="比如 10">'
      + '<button class="acs-btn" data-act="bal-save-adv" style="width:100%;margin:12px 0">保存扣费设置</button></details>'
      + '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:800">以我填的为准</div><div class="acs-small">开着：拉到余额也不覆盖你填的；关掉：拉到新的自动更新</div></div>'
      + switchBtn('data-act="toggle-bal" data-field="manualFirst" id="acs-bal-manualfirst"', !!mb.manualFirst) + '</div></div>';
    return html;
  }
  function renderEdit() {
    var d = draft;
    var html = '<div class="acs-card"><div class="acs-name">' + (editingId === 'new' ? '加站子（只要填 3 样）' : '编辑站子') + '</div>'
      + '<div class="acs-small">名字、地址、钥匙。其他都在高级抽屉里，不填也能用。</div>'
      + '<label class="acs-label">站子名字（自己起，好认就行）</label><input class="acs-input" id="acs-f-name" value="' + esc(d.name) + '" placeholder="比如：我的主力站">'
      + '<label class="acs-label">接口地址</label><input class="acs-input" id="acs-f-base" value="' + esc(d.baseUrl) + '" placeholder="https://…/v1" autocapitalize="off">'
      + '<label class="acs-label">钥匙</label>';
    var k0 = d.keys[0] || { label: '', value: '' };
    html += '<div class="acs-keyrow"><input class="acs-input" data-key-label="0" value="' + esc(k0.label) + '" placeholder="钥匙备注，比如：主号" style="margin-bottom:8px">'
      + '<input class="acs-input" data-key-value="0" type="password" value="' + esc(k0.value) + '" placeholder="粘贴钥匙（sk-…）" autocapitalize="off">'
      + '<div class="acs-row"><button class="acs-btn" data-act="toggle-key" data-i="0">显示/藏起</button><button class="acs-btn" data-act="copy-key" data-i="0">复制</button></div></div>';
    html += '<details class="acs-details acs-drawer"><summary>高级设置（可不填）⌄</summary>'
      + '<label class="acs-label">更多钥匙（轮着用，一把限流自动换下一把）</label>';
    d.keys.slice(1).forEach(function (k, j) {
      var i = j + 1;
      html += '<div class="acs-keyrow"><input class="acs-input" data-key-label="' + i + '" value="' + esc(k.label) + '" placeholder="钥匙备注" style="margin-bottom:8px">'
        + '<input class="acs-input" data-key-value="' + i + '" type="password" value="' + esc(k.value) + '" placeholder="粘贴钥匙" autocapitalize="off">'
        + '<div class="acs-row"><button class="acs-btn" data-act="toggle-key" data-i="' + i + '">显示/藏起</button>'
        + '<button class="acs-btn" data-act="copy-key" data-i="' + i + '">复制</button>'
        + '<button class="acs-btn acs-danger" data-act="remove-key" data-i="' + i + '">删这把</button></div></div>';
    });
    html += '<button class="acs-btn" data-act="add-key" style="width:100%">＋ 再加一把钥匙</button>'
      + '<label class="acs-label">风味（这个渠道是什么脾气）</label><input class="acs-input" id="acs-f-flavor" value="' + esc(d.flavor) + '" placeholder="比如：文笔细腻、速度快、爱抢话">'
      + '<label class="acs-label">适合什么卡</label><input class="acs-input" id="acs-f-suitable" value="' + esc(d.suitable) + '" placeholder="比如：古风、甜宠、长篇慢热">'
      + '<label class="acs-label">标签（逗号分开）</label><input class="acs-input" id="acs-f-tags" value="' + esc(d.tags) + '" placeholder="便宜, 稳定, 备用">'
      + '<label class="acs-label">备注（一句话心得）</label><textarea class="acs-textarea" id="acs-f-note">' + esc(d.note) + '</textarea>'
      + '<label class="acs-label">余额怎么查</label><input class="acs-input" id="acs-f-balancepath" value="' + esc(d.balancePath) + '" placeholder="不懂就空着，自动试常见的；也可填 /api/user/self" autocapitalize="off">'
      + '<label class="acs-label">检测/模型广场网址（你自己的，只存本地）</label><input class="acs-input" id="acs-f-statusurl" value="' + esc(d.monitorUrl || d.statusUrl) + '" placeholder="贴站子的监测/广场网址，插件自动抓定价和可用率" autocapitalize="off">'
      + '<label class="acs-label">官网（可选，只存本地）</label><input class="acs-input" id="acs-f-homepage" value="' + esc(d.homepage) + '" placeholder="https://…" autocapitalize="off">'
      + '<label class="acs-label">备用地址（可选）</label><input class="acs-input" id="acs-f-backupurl" value="' + esc(d.backupUrl) + '" placeholder="https://…" autocapitalize="off">'
      + '<label class="acs-label">快捷链接（可选，一行一个：名字|网址|备注）</label><textarea class="acs-textarea" id="acs-f-quicklinks" placeholder="比如：补额度|https://…|记得七天内领">' + esc((d.quickLinks || []).map(function (q) { return q.label + '|' + q.url + (q.note ? '|' + q.note : ''); }).join('\n')) + '</textarea>'
      + '<div class="acs-small">这些都是你自己填的，只存在这台手机里；快捷链接只打开，不自动提交表单、不代签到。</div>'
      + '<label class="acs-label">账号令牌 Access Token（拉余额用，可空）</label><input class="acs-input" id="acs-f-acctoken" type="password" value="' + esc(d.accountToken) + '" placeholder="去站子控制台个人设置里拿，不是聊天钥匙" autocapitalize="off">'
      + '<div class="acs-small">填了就自动用账号接口拉余额/充值比例（All API Hub 同款方法）。只发给这个站子本身，遮罩存储、不进日志，别截图外发。</div>'
      + '<label class="acs-label">用户ID（配账号令牌用，可空）</label><input class="acs-input" id="acs-f-accuid" value="' + esc(d.accountUserId) + '" placeholder="控制台个人设置里能看到" autocapitalize="off">'
      + '<label class="acs-label">这个站子启用吗</label><select class="acs-select" id="acs-f-enabled"><option value="1"' + (d.enabled !== false ? ' selected' : '') + '>启用</option><option value="0"' + (d.enabled === false ? ' selected' : '') + '>停用（线路里跳过）</option></select>'
      + '<div style="height:12px"></div></details>';
    html += '<label class="acs-label">模型（一个站子挂多个）</label>'
      + '<div class="acs-row" style="margin:0 0 10px"><button class="acs-btn acs-primary" data-act="pull-models">从站子拉模型列表</button><button class="acs-btn" data-act="add-model">手动加一个</button></div>';
    if (pickerModels.length) {
      html += '<div class="acs-small" style="margin-bottom:6px">拉到了 ' + pickerModels.length + ' 个，勾选要用的：</div><div class="acs-picker">';
      pickerModels.forEach(function (id) {
        var exists = d.models.some(function (m) { return m.modelId === id; });
        html += '<label><input type="checkbox" class="acs-check" data-pick="' + esc(id) + '"' + (exists ? ' checked disabled' : '') + '><span>' + esc(id) + (exists ? '（已添加）' : '') + '</span></label>';
      });
      html += '</div><button class="acs-btn acs-primary" data-act="add-picked" style="width:100%;margin-top:10px">把勾选的加进来</button>';
    }
    d.models.forEach(function (m, i) {
      html += '<div class="acs-editmodel">'
        + '<input class="acs-input" data-model-id="' + i + '" value="' + esc(m.modelId) + '" placeholder="模型ID" autocapitalize="off" style="margin-bottom:8px">'
        + '<input class="acs-input" data-model-alias="' + i + '" value="' + esc(m.alias) + '" placeholder="别名（自己起）" style="margin-bottom:8px">'
        + '<div style="display:flex;gap:8px;align-items:center"><span class="acs-small">比例份数</span><input class="acs-input" data-model-weight="' + i + '" type="number" min="1" max="99" value="' + m.weight + '" style="width:90px"><span class="acs-small">越大轮到越多</span></div>'
        + '<input class="acs-input" data-model-tags="' + i + '" value="' + esc(m.tags) + '" placeholder="模型标签，逗号分开" style="margin:8px 0">'
        + '<input class="acs-input" data-model-note="' + i + '" value="' + esc(m.note) + '" placeholder="备注：适合什么卡/风味" style="margin-bottom:8px">'
        + '<div class="acs-row" style="margin-top:0"><label style="display:flex;align-items:center;gap:6px;min-height:46px"><input type="checkbox" class="acs-check" data-model-enabled="' + i + '"' + (m.enabled !== false ? ' checked' : '') + '>启用</label>'
        + '<button class="acs-btn" data-act="test-model" data-i="' + i + '">测试</button>'
        + '<button class="acs-btn acs-danger" data-act="remove-model" data-i="' + i + '">删这个</button></div></div>';
    });
    html += '<div class="acs-row"><button class="acs-btn acs-primary" data-act="save-channel" style="flex:1">保存（自动存好）</button>'
      + '<button class="acs-btn" data-act="cancel-edit" style="flex:1">取消</button></div>'
      + '<div class="acs-small" style="margin-top:10px">没加模型也能先保存，之后回来拉模型列表勾选就行。</div></div>';
    return html;
  }
  function renderSchemes() {
    if (schemeEditingId) return renderSchemeEdit();
    var scheme = activeScheme();
    var html = '<div class="acs-card"><div class="acs-name">线路：这家不行，自动去下家</div>'
      + '<div class="acs-small" style="margin-bottom:12px">报错、太慢、余额不够，都会按下面顺序自动切下一家。切走的会冷却一会儿，好了悄悄探活切回；全都不行就停下逐家说明，不无限重试。</div>'
      + routeChainHtml(scheme) + '</div>';
    html += '<div class="acs-card"><div class="acs-name">换线方案（可以做很多套）</div>'
      + '<div class="acs-small">玩不同的卡用不同排队顺序。一套 = 线路顺序 + 比例 + 报错几次换 + 冷却 + 余额线。小窗里也能切。</div>';
    if (!state.schemes.length) html += '<div class="acs-empty">还没有方案。点下面新建一套，把你的站子+模型排好顺序。</div>';
    state.schemes.forEach(function (s) {
      var on = s.id === state.activeSchemeId;
      html += '<div class="acs-card' + (on ? ' acs-active' : '') + '" style="margin-top:12px;margin-bottom:0"><div class="acs-name">' + esc(s.name) + (on ? ' <span class="acs-chip acs-mint">使用中</span>' : '') + '</div>'
        + '<div class="acs-small" style="margin-top:5px">' + s.route.map(function (r) {
            var ch = findChannel(r.channelId), m = ch && findModel(ch, r.modelId);
            return esc((ch ? ch.name : '?') + '·' + (m ? modelLabel(m) : '?') + ' ' + r.weight + '份');
          }).join(' → ') + '<br>连着报错 ' + s.errorThreshold + ' 次换 · 冷却 ' + s.cooldownMin + ' 分钟 · ' + ({ error: '报错才换', weighted: '按比例轮', both: '两个都开' })[s.mode] + '</div>'
        + '<div class="acs-row">' + (on ? '' : '<button class="acs-btn acs-primary" data-act="scheme-use" data-id="' + s.id + '">启用这套</button>')
        + '<button class="acs-btn" data-act="scheme-edit" data-id="' + s.id + '">编辑</button>'
        + '<button class="acs-btn" data-act="scheme-copy" data-id="' + s.id + '">复制一套</button>'
        + (confirmDeleteSchemeId === s.id ? '<button class="acs-btn acs-danger2" data-act="scheme-delete-confirm" data-id="' + s.id + '">再点一次删除</button>'
          : '<button class="acs-btn acs-danger" data-act="scheme-delete" data-id="' + s.id + '">删除</button>')
        + '</div></div>';
    });
    html += '<button class="acs-btn acs-primary" data-act="scheme-new" style="width:100%;margin-top:14px">＋ 新建一套方案</button></div>';
    return html;
  }
  function renderSchemeEdit() {
    var d = schemeDraft;
    var html = '<div class="acs-card"><div class="acs-name">' + (schemeEditingId === 'new' ? '新建方案' : '编辑方案') + '</div>'
      + '<label class="acs-label">方案名字</label><input class="acs-input" id="acs-s-name" value="' + esc(d.name) + '" placeholder="比如：日常省钱 / 古风主力 / 深夜兜底">'
      + '<label class="acs-label">换线方式</label><div class="acs-seg" id="acs-s-mode">'
      + [['error', '报错才换'], ['weighted', '按比例轮'], ['both', '两个都开']].map(function (x) {
          return '<button data-act="scheme-mode" data-mode="' + x[0] + '" class="' + (d.mode === x[0] ? 'acs-on' : '') + '">' + x[1] + '</button>';
        }).join('') + '</div>'
      + '<label class="acs-label">连着报错几次换下家</label><input class="acs-input" id="acs-s-threshold" type="number" min="1" max="10" value="' + d.errorThreshold + '">'
      + '<label class="acs-label">换走后冷却几分钟再试着切回（0=不冷却）</label><input class="acs-input" id="acs-s-cooldown" type="number" min="0" max="240" value="' + d.cooldownMin + '">'
      + '<label class="acs-label">余额低于多少提前换（空着=只看每站自己的低线）</label><input class="acs-input" id="acs-s-balance" inputmode="decimal" value="' + esc(d.balanceThreshold) + '" placeholder="比如 3">'
      + '<label class="acs-label">线路顺序（从上往下排，这家不行去下家）</label>';
    if (!d.route.length) html += '<div class="acs-empty">线路是空的，在下面选站子+模型加进来。</div>';
    d.route.forEach(function (r, i) {
      var ch = findChannel(r.channelId), m = ch && findModel(ch, r.modelId);
      html += '<div class="acs-modelrow"><div class="acs-chainnum">' + (i + 1) + '</div><div class="acs-mname"><b>' + esc((ch ? ch.name : '已删站子') + ' · ' + (m ? modelLabel(m) : '已删模型')) + '</b>'
        + '<div class="acs-small">比例 <input class="acs-input" data-route-weight="' + i + '" type="number" min="1" max="99" value="' + r.weight + '" style="width:76px;min-height:40px;display:inline-block"> 份</div></div>'
        + '<button class="acs-btn" data-act="route-up" data-i="' + i + '">↑</button><button class="acs-btn" data-act="route-down" data-i="' + i + '">↓</button>'
        + '<button class="acs-btn acs-danger" data-act="route-remove" data-i="' + i + '">移出</button></div>';
    });
    var opts = allEntries().map(function (e) {
      return '<option value="' + e.channel.id + '|' + e.model.id + '">' + esc(e.channel.name + ' · ' + modelLabel(e.model)) + '</option>';
    }).join('');
    html += '<label class="acs-label">加一条到线路末尾</label>'
      + (opts ? '<select class="acs-select" id="acs-route-add">' + opts + '</select><button class="acs-btn" data-act="route-add" style="width:100%;margin-top:9px">＋ 加进线路</button>'
        : '<div class="acs-note">还没有可用的站子+模型。先去「渠道」加站子、拉模型，再回来排线路。</div>')
      + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="scheme-save" style="flex:1">保存方案</button>'
      + '<button class="acs-btn" data-act="scheme-cancel" style="flex:1">取消</button></div></div>';
    return html;
  }

  function renderLogs() {
    var list = filterLogs(logFilter, logQuery);
    var html = '<div class="acs-card"><div class="acs-name">综合日志</div>'
      + '<div class="acs-small">换线、报错、余额、钥匙、保存、导入、测速、更新全记在这里。钥匙只露尾号。</div>'
      + '<div class="acs-seg" style="margin-top:12px">'
      + [['all', '全部'], ['switch', '换线'], ['err', '报错'], ['balance', '余额'], ['key', '钥匙'], ['speed', '测速'], ['update', '更新'], ['sys', '保存/导入']].map(function (x) {
          return '<button data-act="log-filter" data-type="' + x[0] + '" class="' + (logFilter === x[0] ? 'acs-on' : '') + '">' + x[1] + '</button>';
        }).join('') + '</div>'
      + '<input class="acs-input" id="acs-log-search" type="search" placeholder="搜日志，比如：限流" value="' + esc(logQuery) + '" style="margin-top:12px">';
    if (!list.length) html += '<div class="acs-empty">没有符合的记录。</div>';
    html += list.slice(0, 100).map(function (l) {
      return '<div class="acs-logitem"><span class="acs-logtype acs-l' + l.type + '">' + (LOG_TYPES[l.type] || '记录') + '</span><div>' + esc(l.text) + '<div class="acs-small">' + esc(l.t) + '</div></div></div>';
    }).join('');
    html += '<div class="acs-row"><button class="acs-btn" data-act="copy-log">复制日志（不含钥匙）</button>'
      + (clearLogArmed ? '<button class="acs-btn acs-danger2" data-act="clear-log-confirm">再点一次，真的清空</button>'
        : '<button class="acs-btn acs-danger" data-act="clear-log">清空日志</button>')
      + '</div></div>';
    return html;
  }
  function renderBackup() {
    var html = renderUpdateCard();
    html += '<div class="acs-card"><div class="acs-name">保存与备份</div>'
      + '<div class="acs-small">平时不用管：改任何东西立刻自动保存，关掉酒馆再开还在。下面是换手机、怕丢的时候用的。</div>'
      + '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:800">自动保存</div><div class="acs-small">已打开 · 上次保存：' + esc(state.savedAt || '刚刚') + '</div></div>' + switchBtn('disabled', true) + '</div>'
      + switchRow('backupIncludeKeys', '备份里带上钥匙', '带上换手机最方便，但备份文件含明文凭据别外发；关掉只备站子/方案/标签')
      + '<button class="acs-btn acs-primary" data-act="export" style="width:100%;margin-top:12px">导出备份文件</button>'
      + '<div class="acs-small" style="text-align:center;margin-top:8px">导出一个文件，存手机里或发给自己都行</div></div>';
    html += '<div class="acs-card"><div class="acs-name">导入备份</div>'
      + '<div class="acs-small">选文件后先给你看里面有什么，你确认了才导入。导入前自动留一份现在的，导错能退回。</div>'
      + '<div class="acs-filebox" style="margin-top:12px">' + (importPending ? '已选备份，先看下面对不对' : '点下面选备份文件') + '</div>'
      + '<button class="acs-btn" data-act="import" style="width:100%;margin-top:12px">选择备份文件</button>'
      + '<input type="file" id="acs-import-file" accept=".json,application/json" style="display:none">';
    if (importPending) {
      var s = importPending.summary;
      html += '<div class="acs-note" style="background:#e9f6ec;color:#1f2a23">这个备份里有：<br>· ' + s.channels + ' 个站子、' + s.models + ' 个模型、' + s.keys + ' 把钥匙<br>· '
        + s.schemes + ' 套换线方案、' + s.tags + ' 个风味标签'
        + (s.exportedAt ? '<br>· 备份时间：' + esc(s.exportedAt.slice(0, 19).replace('T', ' ')) : '') + '</div>'
        + '<label class="acs-label">怎么导入</label><div class="acs-seg">'
        + '<button data-act="import-mode" data-mode="merge" class="' + (importMode === 'merge' ? 'acs-on' : '') + '">合并（两边都留）</button>'
        + '<button data-act="import-mode" data-mode="overwrite" class="' + (importMode === 'overwrite' ? 'acs-on' : '') + '">覆盖（只用备份的）</button></div>'
        + '<button class="acs-btn acs-primary" data-act="import-confirm" style="width:100%;margin-top:14px">确认导入</button>'
        + '<button class="acs-btn" data-act="import-cancel" style="width:100%;margin-top:9px">不导入了</button>';
    }
    html += '</div>';
    html += '<div class="acs-card"><div class="acs-name">退回旧样子</div><div class="acs-small">每次导入、退回之前都会自动留一份。</div>';
    if (!state.restorePoints.length) html += '<div class="acs-empty">还没有留底。导入一次备份后这里就会有。</div>';
    state.restorePoints.forEach(function (rp) {
      var cnt = rp.state && rp.state.channels ? rp.state.channels.length : 0;
      html += '<div class="acs-restore"><div style="flex:1">' + esc(rp.label) + '<span>' + esc(rp.t) + ' · ' + cnt + ' 个站子</span></div>'
        + '<button class="acs-btn" data-act="restore" data-id="' + rp.id + '">退回这份</button></div>';
    });
    html += '</div>';
    var ws = state.settings;
    html += '<div class="acs-card"><div class="acs-name">联动 All API Hub</div>'
      + '<div class="acs-small">Hub 是浏览器扩展，数据存在浏览器里，安卓酒馆读不到那个存储。联动靠它的数据出口，三条路：</div>'
      + '<div class="acs-note" style="background:#e9f6ec;color:#1f2a23">① 填账号令牌直拉（最自动）：在「渠道」编辑站子高级抽屉填 Access Token+用户ID。<br>② WebDAV 同步（最方便，持续更新）：下面填好，Hub 那边更新这边跟着更新。<br>③ 导入导出文件（搬一次）：没 WebDAV 时用 Hub 完整导出 JSON 导入。</div>'
      + '<label class="acs-label">导入 All API Hub 导出</label>'
      + '<div class="acs-small">选 Hub 完整导出/账号数据导出的 JSON。完整导出含明文凭据，别外发。</div>'
      + '<button class="acs-btn" data-act="hub-import" style="width:100%;margin-top:10px">选择 Hub 导出文件</button>'
      + '<input type="file" id="acs-hub-file" accept=".json,application/json" style="display:none">';
    if (hubImportPending) {
      var hs = hubImportPending.summary;
      html += '<div class="acs-note" style="background:#e9f6ec;color:#1f2a23">认出：' + hs.channels + ' 个站子、' + hs.models + ' 个模型、' + hs.keys + ' 把钥匙、' + hs.accounts + ' 个账号令牌、' + hs.balances + ' 个余额快照。余额只是快照，后续靠账号令牌自动刷新。</div>'
        + '<label class="acs-label">怎么导入</label><div class="acs-seg">'
        + '<button data-act="hub-import-mode" data-mode="merge" class="' + (hubImportMode === 'merge' ? 'acs-on' : '') + '">合并（推荐）</button>'
        + '<button data-act="hub-import-mode" data-mode="overwrite" class="' + (hubImportMode === 'overwrite' ? 'acs-on' : '') + '">覆盖</button></div>'
        + '<button class="acs-btn acs-primary" data-act="hub-import-confirm" style="width:100%;margin-top:12px">确认导入</button>'
        + '<button class="acs-btn" data-act="hub-import-cancel" style="width:100%;margin-top:9px">不导入了</button>';
    }
    html += '<label class="acs-label">All API Hub WebDAV 同步（只读拉取）</label>'
      + switchRow('webdavEnabled', '开启 WebDAV 同步', '打开面板节流拉取，只读，绝不回写/删除 WebDAV 文件')
      + '<label class="acs-label">WebDAV 地址（目录或备份文件都行）</label><input class="acs-input" id="acs-wd-url" value="' + esc(ws.webdavUrl) + '" placeholder="https://dav.jianguoyun.com/dav/… 坚果云填目录也行" autocapitalize="off">'
      + '<label class="acs-label">用户名</label><input class="acs-input" id="acs-wd-user" value="' + esc(ws.webdavUser) + '" autocapitalize="off">'
      + '<label class="acs-label">密码（坚果云用应用密码）</label><input class="acs-input" id="acs-wd-pass" type="password" value="' + esc(ws.webdavPass) + '" autocapitalize="off">'
      + '<label class="acs-label">加密密码（Hub 开了数据加密才填）</label><input class="acs-input" id="acs-wd-encpass" type="password" value="' + esc(ws.webdavEncryptPass) + '" placeholder="Hub 里设的那个；没开加密空着" autocapitalize="off">'
      + '<div class="acs-small" style="margin-top:8px">密码全部遮罩、不进日志，截图别露。填目录时自动找 all-api-hub-backup/all-api-hub-1-0.json。' + (ws.webdavLastAt ? '上次同步：' + esc(ws.webdavLastAt) : '还没同步过。') + '</div>'
      + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="webdav-sync" style="flex:1">保存并立即同步</button></div></div>';
    html += '<details class="acs-details acs-drawer"><summary>说明 ⌄</summary>' + renderHelp() + '</details>';
    return html;
  }
  function renderHelp() {
    return '<div class="acs-help">'
      + '<p><b>全自动怎么工作：</b>加好站子后，插件自动探测站子公开的状态/定价/模型渠道，抓每模型成功率、延迟、多少钱一额度；抓不到就用你真实聊天的记录，并标明来源。然后按你选的标准（均衡/速度/成功率/省钱）自动打分排线路、自动切换，报错/太慢/余额低切下家。你什么都不用排。点「用它」会锁定，解锁恢复全自动。手动方案在总览抽屉里，启用后全自动关。</p>'
      + '<p><b>一键导入/检测：</b>渠道页贴网址（或网址+钥匙）点一次，自动抓广场定价、监控可用率、模型、余额并补全；导入 Hub/WebDAV 后每个站子自动检测。检测/广场网址、官网、备用地址、快捷链接都是你自己填、只存本地，插件不内置任何站子。自动推荐按家族（Gemini/Claude/GPT 等）挑可用率最高的，可用率低的标红降级。</p>'
      + '<p><b>算钱：</b>总览「算钱」抽屉：充值换算、模型真实成本（¥/千token、¥/万字、聊一次）、余额还值多少、同模型跨站比价。都是估算（1字≈0.75 token、输入输出约2:1）。</p>'
      + '<p><b>联动 All API Hub：</b>Hub 数据在浏览器扩展里，酒馆读不到。填账号令牌直拉最自动；WebDAV 同步持续更新（只读）；导入导出文件搬一次。完整导出含明文凭据，别外发，截图遮密码。</p>'
      + '<p><b>更新：</b>打开面板只悄悄提醒，不自己下载。备份页点「单独更新」热切换不用刷新，只升不降。</p>'
      + '<p><b>安全：</b>钥匙/令牌/密码只存本机、遮罩、不进日志；账号令牌只发给该站子本身。插件版和脚本版二选一，不要双开。</p>'
      + '<p class="acs-small">版本 v' + VERSION + '</p></div>';
  }
  var TABS = [['home', '总览'], ['channels', '渠道'], ['logs', '日志'], ['backup', '备份']];
  function renderPanel(keepScroll) {
    var overlay = $('acs-overlay'); if (!overlay) return;
    perf.renders++;
    var modal = $('acs-modal');
    var scroll = keepScroll && modal ? modal.scrollTop : 0;
    var body = '';
    if (editingId) body = renderEdit();
    else if (showManualSchemes || schemeEditingId) body = '<button class="acs-btn" data-act="back-home" style="margin-bottom:12px">← 回总览</button>' + renderSchemes();
    else if (activeTab === 'channels') body = renderChannels();
    else if (activeTab === 'logs') body = renderLogs();
    else if (activeTab === 'backup') body = renderBackup();
    else body = renderHome();
    modal.innerHTML = '<div class="acs-head"><div class="acs-title">模型驿站</div><div class="acs-sub">渠道轮换台 · API模型管家 · v' + VERSION + '</div>'
      + '<div id="acs-saved">● 已自动保存' + (state.savedAt ? ' · ' + esc(state.savedAt) : '') + '</div>'
      + '<button id="acs-close" aria-label="关闭">×</button></div>'
      + '<div class="acs-current">' + esc(currentText()) + '</div>' + updateBannerHtml() + '<div id="acs-status"></div>'
      + (editingId || schemeEditingId ? '' : '<div class="acs-tabs">' + TABS.map(function (t) {
          return '<button class="acs-tab' + (activeTab === t[0] ? ' acs-on' : '') + '" data-act="tab" data-tab="' + t[0] + '">' + t[1] + '</button>';
        }).join('') + '</div>')
      + '<div class="acs-body">' + body + '</div>';
    modal.scrollTop = scroll;
  }
  function openPanel() {
    try {
      ensureStyle();
      closeMini();
      if ($('acs-overlay')) { renderPanel(false); scheduleAutoProbe(false); checkUpdate(false); return; }
      var overlay = doc.createElement('div');
      overlay.id = 'acs-overlay'; overlay.setAttribute('data-no-capture', 'true');
      var modal = doc.createElement('div'); modal.id = 'acs-modal';
      overlay.appendChild(modal); doc.body.appendChild(overlay);
      renderPanel(false);
      maybeAutoBalance();
      scheduleAutoProbe(false);
      checkUpdate(false); // 静默检测：只提醒不下载、不冒黑条
    } catch (e) {
      try {
        var o = doc.createElement('div'); o.id = 'acs-overlay';
        o.innerHTML = '<div id="acs-modal"><div class="acs-head"><div class="acs-title">模型驿站</div><button id="acs-close" aria-label="关闭">×</button></div><div class="acs-body">打开时出了点问题，但酒馆没事。点右上角 × 关掉，再试一次。</div></div>';
        doc.body.appendChild(o);
      } catch (e2) {}
    }
  }
  function closePanel() {
    var o = $('acs-overlay'); if (o && o.parentNode) o.parentNode.removeChild(o);
    editingId = null; draft = null; pickerModels = []; confirmDeleteId = null;
    schemeEditingId = null; schemeDraft = null; clearLogArmed = false; showManualSchemes = false;
  }
  function maybeAutoBalance() {
    if (!state.settings.balanceAuto) return;
    var intervalMs = Math.max(5, numOr(state.settings.balanceIntervalMin, 30)) * 60000;
    var stale = state.channels.some(function (ch) { return ch.enabled !== false && (!ch.balanceAt || Date.now() - (ch.balanceTs || 0) > intervalMs); });
    if (stale) {
      state.channels.forEach(function (ch) { ch.balanceTs = Date.now(); });
      saveState();
      setTimeout(function () { queryAllBalances(true); }, 600);
    }
  }
  function refreshAll(force) {
    if (!force && isTyping()) {
      if (refreshTimer) hostWin.clearTimeout(refreshTimer);
      refreshTimer = hostWin.setTimeout(function () { refreshAll(true); }, 900);
      return;
    }
    if ($('acs-overlay')) renderPanel(true);
    if ($('acs-mini')) renderMini();
    var bm = $('acs-bookmark');
    if (bm) bm.title = currentText();
  }

  /* ---------- 书签 + 小窗 ---------- */
  function ensureBookmark() {
    ensureStyle();
    var oldFab = $('acs-fab'); if (oldFab) oldFab.remove(); // v0.1 悬浮钮与书签统一，不打架
    var bm = $('acs-bookmark');
    if (bm) { if (bm.parentNode !== doc.body) doc.body.appendChild(bm); return bm; }
    bm = doc.createElement('button');
    bm.id = 'acs-bookmark'; bm.textContent = '驿站 ⇄';
    bm.setAttribute('data-no-capture', 'true');
    bm.setAttribute('aria-label', '打开模型驿站小窗');
    bm.style.top = Math.max(40, numOr(state.settings.bookmarkTop, 210)) + 'px';
    doc.body.appendChild(bm);
    var startY = 0, startTop = 0, moved = false, downAt = 0;
    bm.addEventListener('pointerdown', function (e) {
      startY = e.clientY; startTop = bm.getBoundingClientRect().top; moved = false; downAt = Date.now();
      try { bm.setPointerCapture(e.pointerId); } catch (err) {}
    });
    bm.addEventListener('pointermove', function (e) {
      if (!startY) return;
      var dy = e.clientY - startY;
      if (Math.abs(dy) > 8) moved = true;
      if (moved) bm.style.top = Math.max(30, Math.min(hostWin.innerHeight - 120, startTop + dy)) + 'px';
    });
    bm.addEventListener('pointerup', function () {
      var wasMoved = moved; startY = 0; moved = false;
      if (wasMoved) { state.settings.bookmarkTop = Math.round(bm.getBoundingClientRect().top); saveState(); }
      else if (Date.now() - downAt < 800) openMini(); // 明确点按才开，滑动不触发
    });
    bm.addEventListener('click', function (e) { e.preventDefault(); });
    return bm;
  }
  function renderMini() {
    var mini = $('acs-mini'); if (!mini) return;
    var scheme = activeScheme();
    var entries = resolveRoute(scheme).slice(0, 6);
    var ch = activeChannel(), m = ch && findModel(ch, state.activeModelId);
    mini.className = state.settings.miniTheme === 'follow' ? '' : 'acs-theme-' + state.settings.miniTheme;
    mini.style.opacity = Math.max(55, Math.min(100, numOr(state.settings.miniOpacity, 100))) / 100;
    var nextE = entries.filter(function (e) { return !(e.channel.id === state.activeChannelId && e.model.id === state.activeModelId); })[0];
    var html = '<div class="acs-minihead" id="acs-mini-drag"><div class="acs-logo">⇄</div><b>模型驿站</b>'
      + '<span class="acs-chip acs-mint">' + esc(state.settings.fullAuto ? (lockedEntry() ? '全自动·已锁定' : '全自动') : (scheme ? scheme.name : '手动')) + '</span>'
      + '<button class="acs-x" data-act="mini-close" aria-label="收起小窗">×</button></div>'
      + '<div class="acs-minihero"><small>正在用' + (ch ? ' · ' + esc(ch.name) : '') + '</small><b>' + esc(m ? modelLabel(m) : '还没选模型') + '</b>'
      + '<span>' + esc(ch ? balanceDisplay(ch) : '去大面板加站子') + (nextE ? ' · 下一家 ' + esc(nextE.channel.name) + '·' + esc(modelLabel(nextE.model)) : '') + '</span></div>';
    if (!entries.length) html += '<div class="acs-empty">还没有线路。<br>打开大面板加站子，之后全自动排。</div>';
    entries.forEach(function (e) {
      var cur = e.channel.id === state.activeChannelId && e.model.id === state.activeModelId;
      var sr = successRate(e.model);
      html += '<button class="acs-qrow' + (cur ? ' acs-on' : '') + '" data-act="use-entry" data-cid="' + e.channel.id + '" data-mid="' + e.model.id + '">'
        + '<span class="acs-qdot"></span><span style="flex:1;min-width:0"><b>' + esc(modelLabel(e.model)) + '</b><span>' + esc(e.channel.name) + (e.channel.flavor ? ' · ' + esc(e.channel.flavor) : '') + (e.cooling ? ' · 冷却中' : '') + '</span></span>'
        + '<span class="acs-qms"><b>' + msText(e) + '</b><span>' + (sr.rate != null ? sr.rate + '%' : '—') + '</span></span></button>';
    });
    if (state.schemes.length) {
      html += '<div class="acs-seg" style="margin-top:12px">' + state.schemes.slice(0, 3).map(function (s) {
        return '<button data-act="scheme-use" data-id="' + s.id + '" class="' + (s.id === state.activeSchemeId ? 'acs-on' : '') + '">' + esc(s.name) + '</button>';
      }).join('') + '</div>';
      if (state.schemes.length > 3) {
        html += '<select class="acs-select" id="acs-mini-scheme" style="margin-top:9px">'
          + state.schemes.map(function (s) { return '<option value="' + s.id + '"' + (s.id === state.activeSchemeId ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select>';
      }
    }
    html += '<div class="acs-row"><button class="acs-btn acs-primary" data-act="next-model" style="flex:1">换下一条 →</button>'
      + '<button class="acs-btn" data-act="mini-close" style="flex:1">收起贴边</button></div>'
      + '<button class="acs-btn" data-act="open-big" style="width:100%;margin-top:9px">打开大面板</button>'
      + '<div id="acs-mini-status" class="acs-small" style="margin-top:9px;min-height:18px"></div>'
      + '<details class="acs-details"><summary>小窗美化</summary><div class="acs-seg">'
      + [['follow', '跟随大面板'], ['cream', '奶油'], ['mint', '薄荷'], ['peach', '桃花']].map(function (x) {
          return '<button data-act="mini-theme" data-theme="' + x[0] + '" class="' + (state.settings.miniTheme === x[0] ? 'acs-on' : '') + '">' + x[1] + '</button>';
        }).join('') + '</div>'
      + '<label class="acs-label">小窗半透明 <span id="acs-mini-op-val">' + state.settings.miniOpacity + '%</span></label>'
      + '<input type="range" class="acs-range" id="acs-mini-opacity" min="55" max="100" value="' + state.settings.miniOpacity + '">'
      + '<div class="acs-small">拖标题栏移动，拖左下角调大小，位置大小都记住。</div></details>'
      + '<div id="acs-mini-resize" aria-label="调整小窗大小">◣</div>';
    mini.innerHTML = html;
    bindMiniDrag(mini);
  }
  function bindMiniDrag(mini) {
    var head = $('acs-mini-drag'), handle = $('acs-mini-resize');
    function drag(el, onMove) {
      if (!el || el.__acsBound) return;
      el.__acsBound = true;
      el.addEventListener('pointerdown', function (e) {
        if (e.target.closest && e.target.closest('button')) return;
        var sx = e.clientX, sy = e.clientY;
        var r = mini.getBoundingClientRect();
        try { el.setPointerCapture(e.pointerId); } catch (err) {}
        function mv(ev) { onMove(ev.clientX - sx, ev.clientY - sy, r); }
        function up() {
          el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up);
          var rr = mini.getBoundingClientRect();
          state.settings.miniPos = { top: Math.round(rr.top), right: Math.max(0, Math.round(hostWin.innerWidth - rr.right)), width: Math.round(rr.width), height: Math.round(rr.height) };
          saveState();
        }
        el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
      });
    }
    drag(head, function (dx, dy, r) {
      mini.style.top = Math.max(8, Math.min(hostWin.innerHeight - 80, r.top + dy)) + 'px';
      mini.style.right = Math.max(0, Math.min(hostWin.innerWidth - 120, hostWin.innerWidth - r.right - dx)) + 'px';
    });
    drag(handle, function (dx, dy, r) {
      mini.style.width = Math.max(240, Math.min(hostWin.innerWidth - 16, r.width - dx)) + 'px';
      mini.style.height = Math.max(260, Math.min(hostWin.innerHeight - 30, r.height + dy)) + 'px';
    });
  }
  function openMini() {
    try {
      ensureStyle();
      var mini = $('acs-mini');
      if (!mini) {
        mini = doc.createElement('div'); mini.id = 'acs-mini';
        mini.setAttribute('data-no-capture', 'true');
        var pos = state.settings.miniPos || {};
        mini.style.top = Math.max(8, numOr(pos.top, 70)) + 'px';
        mini.style.right = Math.max(0, numOr(pos.right, 12)) + 'px';
        mini.style.width = Math.max(240, numOr(pos.width, 308)) + 'px';
        if (pos.height) mini.style.height = pos.height + 'px';
        doc.body.appendChild(mini);
      } else if (mini.parentNode !== doc.body) doc.body.appendChild(mini);
      renderMini();
    } catch (e) { toast('小窗打开出了点问题，点书签再试，或从魔法面板开大面板。'); }
  }
  function closeMini() { var m = $('acs-mini'); if (m) m.remove(); }
  function ensureMenuEntry() {
    try {
      var menu = $('extensionsMenu') || $('extensions_settings2');
      if (!menu || $('acs-menu-entry')) return;
      var item = doc.createElement('div');
      item.id = 'acs-menu-entry';
      item.className = 'list-group-item flex-container flexGap5 interactable';
      item.setAttribute('tabindex', '0');
      item.innerHTML = '<span>模型驿站（渠道轮换台）</span>';
      item.addEventListener('click', openPanel);
      menu.appendChild(item);
    } catch (e) {}
  }

  /* ---------- 编辑草稿 ---------- */
  function blankDraft() {
    return normalizeChannel({ id: uid(), keys: [{ id: uid(), label: '', value: '' }], models: [] });
  }
  function syncDraftFromDom() {
    if (!draft) return;
    function v(id) { var el = $(id); return el ? el.value : ''; }
    if ($('acs-f-name')) {
      draft.name = v('acs-f-name').trim(); draft.baseUrl = normalizeBase(v('acs-f-base'));
      if ($('acs-f-flavor')) draft.flavor = v('acs-f-flavor').trim();
      if ($('acs-f-suitable')) draft.suitable = v('acs-f-suitable').trim();
      if ($('acs-f-tags')) draft.tags = v('acs-f-tags').trim();
      if ($('acs-f-note')) draft.note = v('acs-f-note').trim();
      if ($('acs-f-balancepath')) draft.balancePath = v('acs-f-balancepath').trim();
      if ($('acs-f-statusurl')) { draft.monitorUrl = v('acs-f-statusurl').trim(); draft.statusUrl = draft.monitorUrl; }
      if ($('acs-f-homepage')) draft.homepage = v('acs-f-homepage').trim();
      if ($('acs-f-backupurl')) draft.backupUrl = v('acs-f-backupurl').trim();
      if ($('acs-f-quicklinks')) draft.quickLinks = v('acs-f-quicklinks').split(/\n+/).map(function (line) { var a = line.split('|'); return a.length >= 2 ? { label: a[0].trim(), url: a[1].trim(), note: (a[2] || '').trim() } : null; }).filter(Boolean);
      if ($('acs-f-acctoken')) draft.accountToken = v('acs-f-acctoken').trim();
      if ($('acs-f-accuid')) draft.accountUserId = v('acs-f-accuid').trim();
      if ($('acs-f-enabled')) draft.enabled = v('acs-f-enabled') !== '0';
    }
    doc.querySelectorAll('[data-key-value]').forEach(function (el) { var i = +el.getAttribute('data-key-value'); if (draft.keys[i]) draft.keys[i].value = el.value.trim(); });
    doc.querySelectorAll('[data-key-label]').forEach(function (el) { var i = +el.getAttribute('data-key-label'); if (draft.keys[i]) draft.keys[i].label = el.value.trim(); });
    doc.querySelectorAll('[data-model-id]').forEach(function (el) { var i = +el.getAttribute('data-model-id'); if (draft.models[i]) draft.models[i].modelId = el.value.trim(); });
    [['data-model-alias', 'alias'], ['data-model-tags', 'tags'], ['data-model-note', 'note']].forEach(function (pair) {
      doc.querySelectorAll('[' + pair[0] + ']').forEach(function (el) { var i = +el.getAttribute(pair[0]); if (draft.models[i]) draft.models[i][pair[1]] = el.value.trim(); });
    });
    doc.querySelectorAll('[data-model-weight]').forEach(function (el) { var i = +el.getAttribute('data-model-weight'); if (draft.models[i]) draft.models[i].weight = Math.max(1, Math.min(99, numOr(el.value, 1))); });
    doc.querySelectorAll('[data-model-enabled]').forEach(function (el) { var i = +el.getAttribute('data-model-enabled'); if (draft.models[i]) draft.models[i].enabled = !!el.checked; });
  }
  function openEdit(id, autoPull) {
    pickerModels = [];
    if (id === 'new') { editingId = 'new'; draft = blankDraft(); }
    else {
      var ch = findChannel(id); if (!ch) return;
      editingId = id; draft = normalizeChannel(clone(ch));
      if (!draft.keys.length) draft.keys = [{ id: uid(), label: '', value: '', enabled: true, errorCount: 0 }];
    }
    activeTab = 'channels';
    if (!$('acs-overlay')) openPanel(); else renderPanel(false);
    if (autoPull) doPullModels();
  }
  function doPullModels() {
    syncDraftFromDom();
    var key = (draft.keys.filter(function (k) { return k.value; })[0] || {}).value || '';
    toast('正在从站子拉模型列表…');
    pullModels(draft.baseUrl, key).then(function (ids) {
      pickerModels = ids;
      toast('拉到了 ' + ids.length + ' 个模型，勾选要用的加进来。');
      renderPanel(true);
    }).catch(function (e) {
      toast('没拉到模型列表：' + (e && e.message ? e.message : '网络问题') + '。也可以手动加模型，照样能用。');
      addLog('err', '拉模型列表失败：' + (draft.name || draft.baseUrl));
    });
  }
  function saveDraft() {
    syncDraftFromDom();
    if (!draft.name) { toast('先给站子起个名字，好认就行。'); return; }
    if (!draft.baseUrl) { toast('接口地址还没填，就是酒馆 API 连接里填的那个，通常以 /v1 结尾。'); return; }
    draft.keys = draft.keys.filter(function (k) { return k.value; });
    draft.models = draft.models.filter(function (m) { return m.modelId; });
    if (!draft.keys.length) { toast('至少填一把钥匙，不然连不上。'); return; }
    draft = normalizeChannel(draft);
    if (editingId === 'new') {
      state.channels.push(draft);
      addLog('sys', '添加站子：' + draft.name + '（' + draft.models.length + ' 个模型，' + draft.keys.length + ' 把钥匙）');
      toast('已添加「' + draft.name + '」' + (draft.models.length ? '，点「用这个站」就能开始用。' : '。还没加模型，点编辑拉模型列表勾选。'));
    } else {
      var idx = -1;
      state.channels.forEach(function (c, i) { if (c.id === editingId) idx = i; });
      if (idx >= 0) state.channels[idx] = draft;
      addLog('sys', '编辑站子：' + draft.name);
      toast('已保存「' + draft.name + '」。');
      if (state.activeChannelId === draft.id && enabledModels(draft).length) applyCurrent('保存后重新应用');
    }
    saveState();
    var savedId = draft.id;
    editingId = null; draft = null; pickerModels = [];
    renderPanel(false); refreshAll();
    var savedCh = findChannel(savedId);
    if (savedCh) { savedCh.probe.checkedTs = 0; scheduleAutoProbe(true); }
  }
  function syncSchemeDraft() {
    if (!schemeDraft) return;
    function v(id) { var el = $(id); return el ? el.value : ''; }
    if ($('acs-s-name')) schemeDraft.name = v('acs-s-name').trim() || schemeDraft.name;
    if ($('acs-s-threshold')) schemeDraft.errorThreshold = Math.max(1, Math.min(10, numOr(v('acs-s-threshold'), 2)));
    if ($('acs-s-cooldown')) schemeDraft.cooldownMin = Math.max(0, Math.min(240, numOr(v('acs-s-cooldown'), 10)));
    if ($('acs-s-balance')) schemeDraft.balanceThreshold = v('acs-s-balance').trim() === '' ? '' : numOr(v('acs-s-balance'), '');
    doc.querySelectorAll('[data-route-weight]').forEach(function (el) {
      var i = +el.getAttribute('data-route-weight');
      if (schemeDraft.route[i]) schemeDraft.route[i].weight = Math.max(1, Math.min(99, numOr(el.value, 1)));
    });
  }

  /* ---------- 点击/输入处理（委托） ---------- */
  function saveSettingsFromDom() {
    doc.querySelectorAll('[data-setting]').forEach(function (el) {
      state.settings[el.getAttribute('data-setting')] = el.getAttribute('role') === 'switch' ? el.getAttribute('aria-checked') === 'true' : !!el.checked;
    });
    var slow = $('acs-slow-range');
    if (slow) state.settings.slowThresholdSec = Math.max(5, Math.min(60, numOr(slow.value, 20)));
    saveState(); addLog('sys', '保存开关设置。'); toast('已保存。');
  }
  function onClick(e) {
    try {
      var t = e.target;
      if (t && t.id === 'acs-close') { closePanel(); return; }
      var btn = t && t.closest ? t.closest('[data-act]') : null;
      if (!btn) return;
      var inPanel = $('acs-overlay') && $('acs-overlay').contains(btn);
      var inMini = $('acs-mini') && $('acs-mini').contains(btn);
      if (!inPanel && !inMini) return;
      var act = btn.getAttribute('data-act'), id = btn.getAttribute('data-id');
      if (act === 'tab') { activeTab = btn.getAttribute('data-tab'); confirmDeleteId = null; showManualSchemes = false; renderPanel(false); }
      else if (act === 'toggle-setting') {
        var key = btn.getAttribute('data-key');
        var on = btn.getAttribute('aria-checked') !== 'true';
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
        var tx = btn.querySelector('.acs-switch-text'); if (tx) tx.textContent = on ? '开' : '关';
        state.settings[key] = on; saveState();
        if (key === 'fullAuto') {
          if (on) { state.settings.lockedEntry = ''; arrangeAuto('你打开了全自动', { force: true }); toast('全自动开：自动排线路、自动切换。'); }
          else { addLog('switch', '你关掉了全自动，按手动方案走。'); toast('全自动关：按手动方案走。'); }
          renderPanel(true); renderMini();
        } else toast(on ? '已打开，已保存。' : '已关掉，已保存。');
      }
      else if (act === 'toggle-bal') {
        var bon = btn.getAttribute('aria-checked') !== 'true';
        btn.setAttribute('aria-checked', bon ? 'true' : 'false');
        var btx = btn.querySelector('.acs-switch-text'); if (btx) btx.textContent = bon ? '开' : '关';
      }
      else if (act === 'unlock') { state.settings.lockedEntry = ''; saveState(); arrangeAuto('你解锁了', { force: true }); toast('已解锁，恢复全自动安排。'); renderPanel(true); renderMini(); }
      else if (act === 'auto-probe') { toast('正在自动抓站子渠道数据…'); state.channels.forEach(function (c) { c.probe.checkedTs = 0; }); scheduleAutoProbe(true); }
      else if (act === 'pick-mode') { state.settings.pickMode = btn.getAttribute('data-mode'); saveState(); arrangeAuto('按' + pickModeLabel() + '排', { force: true }); renderPanel(true); renderMini(); }
      else if (act === 'manual-schemes') { showManualSchemes = true; renderPanel(false); }
      else if (act === 'back-home') { showManualSchemes = false; schemeEditingId = null; schemeDraft = null; activeTab = 'home'; renderPanel(false); }
      else if (act === 'flavor-chip') { var si = $('acs-search'); if (si) { si.value = btn.getAttribute('data-tag'); si.dispatchEvent(new hostWin.Event('input', { bubbles: true })); } }
      else if (act === 'calc-save-price') {
        var sel = calcSelection();
        var paid = $('acs-calc-paid') ? $('acs-calc-paid').value : '', got = $('acs-calc-got') ? $('acs-calc-got').value : '';
        if (!sel.channel) toast('先加站子。');
        else if (setManualUnitPrice(sel.channel, paid, got)) { toast('单价存好了：' + pricingDisplay(sel.channel) + '，自动安排已重算。'); arrangeAuto('单价更新后', { silent: true }); renderPanel(true); }
        else toast('先填付了多少钱、到账多少额度。');
      }
      else if (act === 'hub-import') { var hf = $('acs-hub-file'); if (hf) hf.click(); }
      else if (act === 'hub-import-mode') { hubImportMode = btn.getAttribute('data-mode'); renderPanel(true); }
      else if (act === 'hub-import-cancel') { hubImportPending = null; renderPanel(true); }
      else if (act === 'hub-import-confirm') {
        if (!hubImportPending) return;
        try { var hr = importHubExport(hubImportPending.obj, hubImportMode); hubImportPending = null;
          toast('Hub 导入好了：新增 ' + hr.added + '、更新 ' + hr.updated + ' 个站子。'); renderPanel(true); renderMini(); scheduleAutoProbe(true);
        } catch (err) { toast('导入没成：' + err.message); }
      }
      else if (act === 'webdav-sync') {
        state.settings.webdavUrl = $('acs-wd-url') ? $('acs-wd-url').value.trim() : state.settings.webdavUrl;
        state.settings.webdavUser = $('acs-wd-user') ? $('acs-wd-user').value.trim() : state.settings.webdavUser;
        state.settings.webdavPass = $('acs-wd-pass') ? $('acs-wd-pass').value : state.settings.webdavPass;
        state.settings.webdavEncryptPass = $('acs-wd-encpass') ? $('acs-wd-encpass').value : state.settings.webdavEncryptPass;
        state.settings.webdavEnabled = true; saveState();
        toast('正在只读拉取 WebDAV 备份…'); syncWebdav(true).then(function () { renderPanel(true); });
      }
      else if (act === 'open-mini') { closePanel(); openMini(); }
      else if (act === 'open-big') { closeMini(); openPanel(); }
      else if (act === 'mini-close') closeMini();
      else if (act === 'mini-theme') { state.settings.miniTheme = btn.getAttribute('data-theme'); saveState(); renderMini(); toast('小窗美化已换，已保存。'); }
      else if (act === 'smart-import') {
        var si = $('acs-smart-input');
        toast('正在自动检测，进度看下面…');
        smartImport(si ? si.value : '').then(function (r) { toast('检测完成：「' + r.name + '」抓到了 ' + (r.got.join('、') || '基本信息') + (r.missing.length ? '，还缺 ' + r.missing.join('、') : '')); })
          .catch(function (e) { toast(e && e.message ? e.message : '检测没成，站子数据没动。'); renderPanel(true); });
      }
      else if (act === 'smart-cancel') { smartCancel = true; toast('正在取消检测…'); }
      else if (act === 'add-channel') openEdit('new');
      else if (act === 'edit') openEdit(id);
      else if (act === 'cancel-edit') { editingId = null; draft = null; pickerModels = []; renderPanel(false); }
      else if (act === 'save-channel') saveDraft();
      else if (act === 'use-channel') {
        var ch = findChannel(id);
        if (ch) {
          if (!enabledModels(ch).length) { toast('这个站还没加模型，点编辑拉模型列表勾选。'); openEdit(id, true); }
          else applySelection(ch, findModel(ch, ch.lastModelId) || enabledModels(ch)[0], findKey(ch, ch.lastKeyId) || enabledKeys(ch)[0], '已切换到');
        }
      }
      else if (act === 'use-entry') {
        var ch2 = findChannel(btn.getAttribute('data-cid'));
        if (ch2) applySelection(ch2, findModel(ch2, btn.getAttribute('data-mid')), findKey(ch2, ch2.lastKeyId) || enabledKeys(ch2)[0], '已一键切到');
      }
      else if (act === 'balance') { var ch3 = findChannel(id); if (ch3) { toast('正在查「' + ch3.name + '」的余额…'); queryBalance(ch3, false); } }
      else if (act === 'balance-edit') {
        balanceEditId = id; activeTab = 'channels'; renderPanel(true);
        setTimeout(function () { var el = $('acs-bal-card'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth' }); }, 30);
      }
      else if (act === 'bal-adjust') {
        var chb = findChannel(balanceEditId); if (!chb) return;
        var cur = balanceValue(chb) || 0;
        var inp = $('acs-bal-value'); if (inp) inp.value = Math.round((cur + numOr(btn.getAttribute('data-d'), 0)) * 100) / 100;
        toast('已填好，点「保存这个余额」生效。');
      }
      else if (act === 'bal-save') {
        var chb2 = findChannel(balanceEditId); if (!chb2) return;
        var v = $('acs-bal-value') ? $('acs-bal-value').value.trim() : '';
        if (v === '' || !isFinite(Number(v))) { toast('先填个数字。'); return; }
        setManualBalance(chb2, Number(v), $('acs-bal-unit') ? $('acs-bal-unit').value : '¥');
        toast('余额已改成 ' + v + '，已自动保存。'); renderPanel(true);
      }
      else if (act === 'bal-save-adv') {
        var chb3 = findChannel(balanceEditId); if (!chb3) return;
        var mb = chb3.manualBalance;
        mb.perChat = $('acs-bal-perchat').value.trim() === '' ? '' : numOr($('acs-bal-perchat').value, '');
        mb.lowThreshold = $('acs-bal-low').value.trim() === '' ? '' : numOr($('acs-bal-low').value, '');
        mb.autoDeduct = $('acs-bal-autodeduct') ? $('acs-bal-autodeduct').getAttribute('aria-checked') === 'true' : mb.autoDeduct;
        mb.manualFirst = $('acs-bal-manualfirst') ? $('acs-bal-manualfirst').getAttribute('aria-checked') === 'true' : mb.manualFirst;
        saveState(); addLog('balance', '保存余额扣费设置：' + chb3.name);
        toast('扣费设置已保存。'); renderPanel(true);
      }
      else if (act === 'delete') { confirmDeleteId = id; renderPanel(true); }
      else if (act === 'delete-confirm') {
        var ch4 = findChannel(id);
        state.channels = state.channels.filter(function (c) { return c.id !== id; });
        state.schemes.forEach(function (s) { s.route = s.route.filter(function (r) { return r.channelId !== id; }); });
        if (state.activeChannelId === id) { state.activeChannelId = ''; state.activeModelId = ''; state.activeKeyId = ''; }
        confirmDeleteId = null; saveState();
        addLog('sys', '删除站子：' + (ch4 ? ch4.name : id));
        toast('已删除，方案线路里也移除了。'); renderPanel(true); refreshAll();
      }
      else if (act === 'add-key') { syncDraftFromDom(); draft.keys.push({ id: uid(), label: '', value: '', enabled: true, errorCount: 0 }); renderPanel(true); }
      else if (act === 'remove-key') { syncDraftFromDom(); draft.keys.splice(+btn.getAttribute('data-i'), 1); if (!draft.keys.length) draft.keys.push({ id: uid(), label: '', value: '', enabled: true, errorCount: 0 }); renderPanel(true); }
      else if (act === 'toggle-key') { var inp2 = doc.querySelector('[data-key-value="' + btn.getAttribute('data-i') + '"]'); if (inp2) inp2.type = inp2.type === 'password' ? 'text' : 'password'; }
      else if (act === 'copy-key') {
        syncDraftFromDom();
        var k = draft.keys[+btn.getAttribute('data-i')];
        if (k && k.value) {
          try { hostWin.navigator.clipboard.writeText(k.value); toast('钥匙已复制，粘贴完记得别发给别人。'); addLog('key', '复制了一把钥匙（' + maskKey(k.value) + '）。'); }
          catch (err) { toast('复制没成功，可以点「显示」后长按手动复制。'); }
        } else toast('这把钥匙还是空的。');
      }
      else if (act === 'add-model') { syncDraftFromDom(); draft.models.push(normalizeChannel({ models: [{ id: uid() }] }).models[0]); renderPanel(true); }
      else if (act === 'remove-model') { syncDraftFromDom(); draft.models.splice(+btn.getAttribute('data-i'), 1); renderPanel(true); }
      else if (act === 'pull-models') doPullModels();
      else if (act === 'add-picked') {
        syncDraftFromDom(); var added = 0;
        doc.querySelectorAll('[data-pick]:checked:not(:disabled)').forEach(function (el) {
          var mid = el.getAttribute('data-pick');
          if (!draft.models.some(function (m) { return m.modelId === mid; })) {
            draft.models.push({ id: uid(), modelId: mid, alias: '', weight: 1, tags: '', note: '', enabled: true, errorCount: 0, successCount: 0, history: [], latencyMs: 0, latencySamples: 0 });
            added++;
          }
        });
        pickerModels = [];
        toast(added ? '已加进来 ' + added + ' 个模型，记得点保存。' : '没有勾选新模型。');
        renderPanel(true);
      }
      else if (act === 'test-model') {
        syncDraftFromDom();
        var m = draft.models[+btn.getAttribute('data-i')];
        var kk = draft.keys.filter(function (x) { return x.value; })[0];
        if (!m || !m.modelId) toast('先填模型ID再测试。');
        else if (!kk) toast('先填一把钥匙再测试。');
        else testModel(draft, m, kk);
      }
      else if (act === 'scheme-new') {
        schemeEditingId = 'new';
        schemeDraft = normalizeScheme({ name: '', mode: 'both', route: allEntries().map(function (e) { return { channelId: e.channel.id, modelId: e.model.id, weight: e.weight }; }) });
        renderPanel(false);
      }
      else if (act === 'scheme-edit') {
        var s = state.schemes.filter(function (x) { return x.id === id; })[0]; if (!s) return;
        schemeEditingId = id; schemeDraft = normalizeScheme(clone(s)); renderPanel(false);
      }
      else if (act === 'scheme-mode') { syncSchemeDraft(); schemeDraft.mode = btn.getAttribute('data-mode'); renderPanel(true); }
      else if (act === 'route-up' || act === 'route-down') {
        syncSchemeDraft();
        var i = +btn.getAttribute('data-i'), j = act === 'route-up' ? i - 1 : i + 1;
        if (j >= 0 && j < schemeDraft.route.length) { var tmp = schemeDraft.route[i]; schemeDraft.route[i] = schemeDraft.route[j]; schemeDraft.route[j] = tmp; }
        renderPanel(true);
      }
      else if (act === 'route-remove') { syncSchemeDraft(); schemeDraft.route.splice(+btn.getAttribute('data-i'), 1); renderPanel(true); }
      else if (act === 'route-add') {
        syncSchemeDraft();
        var sel = $('acs-route-add');
        if (sel && sel.value) { var parts = sel.value.split('|'); schemeDraft.route.push({ channelId: parts[0], modelId: parts[1], weight: 1 }); }
        renderPanel(true);
      }
      else if (act === 'scheme-save') {
        syncSchemeDraft();
        if (!schemeDraft.name) { toast('先给方案起个名字。'); return; }
        if (!schemeDraft.route.length) { toast('线路是空的，先加一条站子+模型。'); return; }
        schemeDraft = normalizeScheme(schemeDraft);
        if (schemeEditingId === 'new') {
          state.schemes.push(schemeDraft);
          addLog('sys', '新建方案：' + schemeDraft.name);
          if (!state.activeSchemeId) state.activeSchemeId = schemeDraft.id;
          toast('方案「' + schemeDraft.name + '」已保存。');
        } else {
          var si = -1; state.schemes.forEach(function (x, xi) { if (x.id === schemeEditingId) si = xi; });
          if (si >= 0) state.schemes[si] = schemeDraft;
          addLog('sys', '编辑方案：' + schemeDraft.name);
          toast('方案已保存。');
        }
        saveState(); schemeEditingId = null; schemeDraft = null; renderPanel(false); refreshAll();
      }
      else if (act === 'scheme-cancel') { schemeEditingId = null; schemeDraft = null; renderPanel(false); }
      else if (act === 'scheme-use') { activateScheme(id); if ($('acs-overlay')) renderPanel(true); }
      else if (act === 'scheme-copy') { var c = duplicateScheme(id); toast(c ? '已复制「' + c.name + '」，改个名字就能用。' : '复制失败。'); renderPanel(true); }
      else if (act === 'scheme-delete') { confirmDeleteSchemeId = id; renderPanel(true); }
      else if (act === 'scheme-delete-confirm') {
        state.schemes = state.schemes.filter(function (x) { return x.id !== id; });
        if (state.activeSchemeId === id) state.activeSchemeId = state.schemes.length ? state.schemes[0].id : '';
        confirmDeleteSchemeId = null; saveState(); addLog('sys', '删除一套方案。');
        toast('已删除。'); renderPanel(true); refreshAll();
      }
      else if (act === 'next-model') { if (!switchToNext('手动换下一条，下一条用')) { /* 已说明原因 */ } }
      else if (act === 'balance-all') { toast('正在查全部余额…'); queryAllBalances(false); }
      else if (act === 'check-update') checkUpdate(true);
      else if (act === 'separate-update') doSeparateUpdate();
      else if (act === 'update-dismiss') { state.settings.updateDismissedVersion = updateState.latestVersion || ''; saveState(); renderPanel(true); }
      else if (act === 'update-goto') { activeTab = 'backup'; renderPanel(false); }
      else if (act === 'changelog-dismiss') { state.settings.updateSeenVersion = VERSION; saveState(); renderPanel(true); }
      else if (act === 'save-settings') { saveSettingsFromDom(); toast('设置已保存。'); renderPanel(true); }
      else if (act === 'log-filter') { logFilter = btn.getAttribute('data-type'); clearLogArmed = false; renderPanel(true); }
      else if (act === 'copy-log') {
        var text = filterLogs(logFilter, logQuery).map(function (l) { return '[' + l.t + '][' + (LOG_TYPES[l.type] || l.type) + '] ' + l.text; }).join('\n');
        try { hostWin.navigator.clipboard.writeText(sanitize(text)); toast('日志已复制（不含钥匙全文）。'); } catch (e) { toast('复制不了，手动长按选中吧。'); }
      }
      else if (act === 'clear-log') { clearLogArmed = true; renderPanel(true); }
      else if (act === 'clear-log-confirm') { state.log = []; clearLogArmed = false; saveState(); renderPanel(true); toast('日志已清空。'); }
      else if (act === 'route-down') { syncSchemeDraft(); var ri = Number(btn.getAttribute('data-i')); var rr = schemeDraft.route; if (rr[ri + 1]) { var tmp = rr[ri]; rr[ri] = rr[ri + 1]; rr[ri + 1] = tmp; } renderPanel(true); }
      else if (act === 'export') {
        try {
          saveSettingsFromDomSilent();
          var includeKeys = !!state.settings.backupIncludeKeys;
          var blob = new hostWin.Blob([JSON.stringify(makeBackup(includeKeys), null, 2)], { type: 'application/json' });
          var a = doc.createElement('a');
          a.href = hostWin.URL.createObjectURL(blob);
          a.download = '模型驿站备份-v' + VERSION + '.json';
          doc.body.appendChild(a); a.click(); a.remove();
          addLog('sys', '导出备份（' + (includeKeys ? '带钥匙，自己收好别外发' : '不带钥匙') + '）。');
          toast(includeKeys ? '备份已导出，里面有钥匙，自己收好别外发。' : '备份已导出（不带钥匙）。');
        } catch (err) { toast('导出没成功，换个浏览器再试。'); }
      }
      else if (act === 'import') { var f = $('acs-import-file'); if (f) f.click(); }
      else if (act === 'import-mode') { importMode = btn.getAttribute('data-mode'); renderPanel(true); }
      else if (act === 'import-cancel') { importPending = null; renderPanel(true); toast('已取消导入，原来的数据没动。'); }
      else if (act === 'import-confirm') {
        if (!importPending) return;
        try {
          var sum = importBackup(importPending.obj, importMode);
          importPending = null;
          toast('导入完成 ✓ ' + sum.channels + ' 个站子、' + sum.schemes + ' 套方案。旧样子已自动备份，可在下面退回。');
          renderPanel(false); refreshAll();
        } catch (err) { toast('导入失败：' + err.message + '。原来的数据没动。'); }
      }
      else if (act === 'restore') {
        if (rollbackRestore(id)) { toast('已退回这份备份。'); renderPanel(false); refreshAll(); }
        else toast('这份备份找不到了。');
      }
    } catch (err) {
      try { toast('这一步出了点问题，但酒馆没事，点右上角 × 能关掉面板。'); } catch (e2) {}
    }
  }
  function saveSettingsFromDomSilent() {
    doc.querySelectorAll('[data-setting]').forEach(function (el) {
      state.settings[el.getAttribute('data-setting')] = el.getAttribute('role') === 'switch' ? el.getAttribute('aria-checked') === 'true' : !!el.checked;
    });
    saveState();
  }
  function onInput(e) {
    try {
      var t = e.target;
      if (!t) return;
      lastInputAt = Date.now(); perf.inputEvents++;
      if (t.id === 'acs-search') {
        // 只过滤 DOM，不重渲染、不保存，打字不卡
        var q = t.value.trim().toLowerCase();
        doc.querySelectorAll('#acs-modal .acs-card[data-search]').forEach(function (card) {
          card.style.display = !q || card.getAttribute('data-search').indexOf(q) >= 0 ? '' : 'none';
        });
      } else if (t.id === 'acs-log-search' || t.id === 'acs-flavor-search') {
        var val = t.value, tid = t.id;
        if (searchTimer) hostWin.clearTimeout(searchTimer);
        searchTimer = hostWin.setTimeout(function () {
          if (tid === 'acs-log-search') logQuery = val.trim(); else flavorQuery = val;
          renderPanel(true);
          var el = $(tid); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (err) {} }
        }, 300);
      } else if (t.id === 'acs-calc-paid' || t.id === 'acs-calc-got' || t.id === 'acs-calc-avg') {
        state.settings.calcPaidCny = $('acs-calc-paid') ? $('acs-calc-paid').value : state.settings.calcPaidCny;
        state.settings.calcGotQuota = $('acs-calc-got') ? $('acs-calc-got').value : state.settings.calcGotQuota;
        state.settings.calcAvgChars = $('acs-calc-avg') ? numOr($('acs-calc-avg').value, 3000) : state.settings.calcAvgChars;
        scheduleSave();
        if (searchTimer) hostWin.clearTimeout(searchTimer);
        searchTimer = hostWin.setTimeout(function () {
          var out = $('acs-calc-out'); if (out) out.innerHTML = renderCalcOutputs();
        }, 250);
      } else if (t.id === 'acs-calc-channel') {
        calcChannelId = t.value; calcModelId = ''; renderPanel(true);
        var dr = $('acs-calc-drawer'); if (dr) dr.open = true;
      } else if (t.id === 'acs-calc-model') {
        calcModelId = t.value;
        var out2 = $('acs-calc-out'); if (out2) out2.innerHTML = renderCalcOutputs();
      } else if (t.id === 'acs-slow-range') {
        var v = $('acs-slow-val'); if (v) v.textContent = t.value + ' 秒';
        state.settings.slowThresholdSec = numOr(t.value, 20); scheduleSave();
      } else if (t.id === 'acs-mini-opacity') {
        state.settings.miniOpacity = numOr(t.value, 100); scheduleSave();
        var mini = $('acs-mini'); if (mini) mini.style.opacity = state.settings.miniOpacity / 100;
        var ov = $('acs-mini-op-val'); if (ov) ov.textContent = t.value + '%';
      } else if (t.id === 'acs-bal-site') {
        balanceEditId = t.value; renderPanel(true);
      } else if (t.id === 'acs-mini-scheme') {
        activateScheme(t.value);
      } else if ((t.id === 'acs-import-file' || t.id === 'acs-hub-file') && t.files && t.files[0]) {
        var isHub = t.id === 'acs-hub-file';
        var reader = new hostWin.FileReader();
        reader.onload = function () {
          try {
            var obj = JSON.parse(String(reader.result));
            if (isHub) {
              if (isEncryptedHubEnvelope(obj)) throw new Error('这是加密备份文件，文件导入解不了。改用 WebDAV 同步填加密密码，或在 Hub 导出未加密的完整导出');
              hubImportPending = { obj: obj, summary: summarizeHubExport(obj) };
              hubImportMode = 'merge';
              toast('Hub 文件读好了，还没导入。先看认出多少，再点确认。');
            } else {
              importPending = { obj: obj, summary: summarizeBackup(obj) };
              importMode = 'merge';
              toast('文件读好了，还没导入。先看里面有什么，再点确认。');
            }
            renderPanel(true);
          } catch (err) {
            if (isHub) hubImportPending = null; else importPending = null;
            toast('这个文件读不了：' + err.message + '。原来的数据没动。');
            addLog('sys', '导入预览失败，文件不对，未改动数据。');
          }
        };
        reader.readAsText(t.files[0]);
      }
    } catch (err) {}
  }
  function destroy() {
    destroyed = true;
    closePanel(); closeMini();
    cancelUpdate();
    ['acs-bookmark', 'acs-fab', 'acs-style', 'acs-menu-entry', 'acs-update-bar'].forEach(function (id) { var el = $(id); if (el) el.remove(); });
    if (patrolTimer) clearInterval(patrolTimer);
    if (balanceTimer) clearInterval(balanceTimer);
    if (pendingTimer) clearTimeout(pendingTimer);
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('input', onInput, true);
    doc.removeEventListener('change', onInput, true);
  }
  function init() {
    try {
      ensureBookmark();
      ensureMenuEntry();
      doc.addEventListener('click', onClick, true);
      doc.addEventListener('input', onInput, true);
      doc.addEventListener('change', onInput, true);
      installFetchObserver();
      try {
        var c = ctx();
        if (c && c.eventSource && c.eventSource.on) {
          var types = c.event_types || c.eventTypes || {};
          if (types.GENERATION_ENDED) c.eventSource.on(types.GENERATION_ENDED, onGenerationEnded);
          else c.eventSource.on('generation_ended', onGenerationEnded);
        }
      } catch (e) {}
      patrolTimer = setInterval(function () {
        if (destroyed || doc.hidden || isTyping()) return; // 打字时暂停巡逻，不抢主线程
        try {
          ensureBookmark(); ensureMenuEntry(); ensureStyle();
          var mini = $('acs-mini');
          if (mini && mini.parentNode !== doc.body) doc.body.appendChild(mini);
          probeCooldowns(false);
        } catch (e) {}
      }, 8000);
      if (hostWin.__acsHotUpdateReopen && Date.now() - hostWin.__acsHotUpdateReopen < 30000) {
        delete hostWin.__acsHotUpdateReopen;
        setTimeout(function () { try { activeTab = 'backup'; openPanel(); toast('已更新到 v' + VERSION + '，站子/方案都在。'); } catch (e) {} }, 60);
      }
      balanceTimer = setInterval(function () {
        if (destroyed || doc.hidden || isTyping()) return;
        try { maybeAutoBalance(); scheduleAutoProbe(false); } catch (e) {}
      }, 600000);
      var resizeTimer = null;
      hostWin.addEventListener('resize', function () {
        if (resizeTimer) hostWin.clearTimeout(resizeTimer);
        resizeTimer = hostWin.setTimeout(function () { try { ensureBookmark(); ensureMini(); } catch (e) {} }, 300);
      });
    } catch (e) {
      try {
        var b = doc.createElement('button');
        b.id = 'acs-bookmark'; b.textContent = '驿站';
        b.onclick = function () { alert('模型驿站启动时出了问题，酒馆本身没事。可以先禁用这个插件，再把情况告诉 ff。'); };
        doc.body.appendChild(b);
      } catch (e2) {}
    }
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();

  hostWin.__apiChannelSwitcher = {
    version: VERSION, open: openPanel, close: closePanel, openMini: openMini, closeMini: closeMini, destroy: destroy,
    getState: function () { return clone(state); },
    _test: {
      normalizeBase: normalizeBase, parseBalance: parseBalance, pickWeighted: pickWeighted,
      handleGenerationResult: handleGenerationResult, handleSlowGeneration: handleSlowGeneration,
      onGenerationEnded: onGenerationEnded, applySelection: applySelection, switchToNext: switchToNext,
      migrateState: migrateState, successRate: successRate, recordResult: recordResult,
      rankEntries: rankEntries, recommend: recommend, allEntries: allEntries, resolveRoute: resolveRoute,
      nextInRoute: nextInRoute, createScheme: createScheme, duplicateScheme: duplicateScheme, activateScheme: activateScheme,
      setManualBalance: setManualBalance, adjustManualBalance: adjustManualBalance, applyAutoBalance: applyAutoBalance,
      isLowBalance: isLowBalance, deductManualOnChat: deductManualOnChat, balanceDisplay: balanceDisplay,
      makeBackup: makeBackup, summarizeBackup: summarizeBackup, importBackup: importBackup, rollbackRestore: rollbackRestore,
      parseStatusData: parseStatusData, compareStatus: compareStatus, filterLogs: filterLogs, addLog: addLog,
      speedTestChannel: speedTestChannel, probeCooldowns: probeCooldowns, setCooldown: setCooldown,
      cmpVer: cmpVer, updateRoutes: updateRoutes, checkUpdate: checkUpdate, doSeparateUpdate: doSeparateUpdate,
      cancelUpdate: cancelUpdate, validateUpdateCode: validateUpdateCode, parseManifestVersion: parseManifestVersion,
      loadHotCache: loadHotCache, saveHotCache: saveHotCache, clearHotCache: clearHotCache,
      getUpdateState: function () { return Object.assign({}, updateState); },
      resetUpdateState: function () { updateState = { status: 'idle', latestVersion: '', message: '', progress: 0, stage: '', checkedAt: 0 }; lastSilentCheckAt = 0; },
      setState: function (s) { state = migrateState(s); saveState(); refreshAll(); },
      getStateRef: function () { return state; },
      parsePricingData: parsePricingData, applyPricing: applyPricing, calcRecharge: calcRecharge,
      setManualUnitPrice: setManualUnitPrice, calcModelCost: calcModelCost, balanceWorth: balanceWorth,
      compareModelCosts: compareModelCosts, unitPrice: unitPrice, costPer10k: costPer10k, pricingDisplay: pricingDisplay,
      entryMetrics: entryMetrics, scoreEntry: scoreEntry, arrangeAuto: arrangeAuto, autoScheme: autoScheme,
      lockedEntry: lockedEntry, entryReason: entryReason, modelFamily: modelFamily, familyRecommend: familyRecommend,
      probeCandidates: probeCandidates, parseProbeData: parseProbeData, probeChannel: probeChannel, scheduleAutoProbe: scheduleAutoProbe,
      parseAccountSelf: parseAccountSelf, queryAccountBalance: queryAccountBalance,
      parseSiteStatus: parseSiteStatus, parsePerfData: parsePerfData, probeOrigins: probeOrigins, probeFailText: probeFailText,
      parseSmartInput: parseSmartInput, smartImport: smartImport, detectChannels: detectChannels,
      getSmart: function () { return { log: smartLog.slice(), result: smartResult, running: smartRunning }; },
      cancelSmart: function () { smartCancel = true; }, getLastAutoDetect: function () { return lastAutoDetect; },
      summarizeHubExport: summarizeHubExport, importHubExport: importHubExport, mergeHubChannels: mergeHubChannels,
      syncWebdav: syncWebdav, resolveWebdavUrl: resolveWebdavUrl, isEncryptedHubEnvelope: isEncryptedHubEnvelope,
      decryptHubEnvelope: decryptHubEnvelope, scheduleSave: scheduleSave, isTyping: isTyping,
      getPerf: function () { return Object.assign({}, perf); },
      getCss: function () { return CSS; },
      openPanel: openPanel, closePanel: closePanel, renderPanel: renderPanel
    }
  };
})();
