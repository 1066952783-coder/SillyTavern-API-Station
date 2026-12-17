/* 模型驿站 / 渠道轮换台（API模型管家） v0.2.1
 * 一个站子挂多个模型+多把密钥；多套跨站换线方案（这家不行自动去下家）；
 * 测速+真实成功率+自动建议；余额可自动拉也可手动调；大小面板（贴边书签小窗）；
 * 综合日志；备份导入先预览、合并/覆盖、导入前自动留底可退回。
 * 更新参照抽卡插件：打开面板静默检测只提醒，单独更新热切换不刷新，只升不降。
 * 原理：把选中的站子地址+模型写进酒馆 Custom（OpenAI兼容）连接，密钥写进酒馆密钥库。
 * 自动切换只换好"下一条"，不自动重发已失败消息，避免重复扣费。
 * 密钥只存本机与酒馆密钥库，不进日志。截图前请遮住密钥行。插件与脚本二选一，不要双开。
 */
(function () {
  'use strict';
  var VERSION = '0.2.1';
  var STORE_KEY = 'api_channel_switcher_v1';
  var hostWin = window;
  try { if (window.parent && window.parent !== window && window.parent.document) hostWin = window.parent; } catch (e) {}
  var doc = hostWin.document;
  var HOT_KEY = 'api_channel_switcher_hotcode_v1';
  var UPDATE_REPO = '1066952783-coder/SillyTavern-API-Station';
  var CHANGELOG = [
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
  function sanitize(text) { return String(text || '').replace(/sk-[A-Za-z0-9_\-]{6,}/g, function (m) { return maskKey(m); }).replace(/Bearer\s+[A-Za-z0-9_\-\.]{8,}/gi, 'Bearer ••••'); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function numOr(v, d) { var n = Number(v); return isFinite(n) ? n : d; }

  /* ---------- 状态与迁移（兼容 v0.1 存档） ---------- */
  function defaultSettings() {
    return { autoRotate: true, rotateMode: 'weighted', errorThreshold: 2, autoSwitchOnError: true,
      switchKeyOnError: true, crossChannelFallback: true, balanceAuto: true, balanceIntervalMin: 30,
      slowThresholdSec: 20, autoSwitchSlow: true, pickMode: 'balanced', demoteLowSuccess: true,
      backupIncludeKeys: false, miniTheme: 'follow', miniOpacity: 100, updateDismissedVersion: '', updateSeenVersion: '',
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
    ch.balancePath = ch.balancePath || ''; ch.statusUrl = ch.statusUrl || '';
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
    });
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
    state.savedAt = nowText();
    try { hostWin.localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
    var el = $('acs-saved'); if (el) el.textContent = '● 已自动保存 · ' + state.savedAt;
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
  function scoreEntry(e, mode) {
    var sr = successRate(e.model);
    var rate = sr.rate == null ? 85 : sr.rate;
    var ms = e.model.latencyMs || e.channel.siteLatencyMs || 3000;
    var speedScore = Math.max(0, 100 - ms / 80);
    var bal = balanceValue(e.channel);
    var balScore = bal == null ? 50 : Math.max(0, Math.min(100, bal));
    if (mode === 'speed') return speedScore * 0.7 + rate * 0.3;
    if (mode === 'success') return rate * 0.75 + speedScore * 0.25;
    if (mode === 'cheap') return balScore * 0.5 + rate * 0.3 + speedScore * 0.2;
    return rate * 0.45 + speedScore * 0.4 + balScore * 0.15;
  }
  function rankEntries(entries, mode) {
    return entries.slice().sort(function (a, b) { return scoreEntry(b, mode) - scoreEntry(a, mode); });
  }
  function recommend() {
    var entries = allEntries();
    if (entries.length < 2) return null;
    var ranked = rankEntries(entries, state.settings.pickMode);
    var best = ranked[0];
    var cur = entries.filter(function (e) { return e.channel.id === state.activeChannelId && e.model.id === state.activeModelId; })[0] || null;
    if (cur && best.channel.id === cur.channel.id && best.model.id === cur.model.id) return { best: best, current: cur, isCurrentBest: true };
    var bsr = successRate(best.model), csr = cur ? successRate(cur.model) : { rate: null };
    var reasons = [];
    if (best.model.latencyMs && cur && cur.model.latencyMs && best.model.latencyMs < cur.model.latencyMs) reasons.push('响应更快（' + (best.model.latencyMs / 1000).toFixed(1) + 's 对 ' + (cur.model.latencyMs / 1000).toFixed(1) + 's）');
    if (bsr.rate != null && (csr.rate == null || bsr.rate > csr.rate)) reasons.push('成功率更高（' + bsr.rate + '%）');
    if (!reasons.length) reasons.push('按「' + pickModeLabel(state.settings.pickMode) + '」综合排第一');
    var cost = '';
    if (best.channel.flavor && cur && cur.channel.flavor && best.channel.flavor !== cur.channel.flavor) cost = '风味会从「' + cur.channel.flavor + '」变成「' + best.channel.flavor + '」';
    return { best: best, current: cur, isCurrentBest: false, reason: reasons.join('、'), cost: cost };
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
    if (ch.balanceText) return ch.balanceText + '（自动拉取' + (ch.balanceAt ? ' · ' + ch.balanceAt : '') + '）';
    if (mb.value !== '' && mb.value != null) return mb.value + ' ' + mb.unit;
    return '余额未知（可自己填）';
  }
  function setManualBalance(ch, value, unit) {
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
    var entries = [];
    if (scheme && scheme.route.length) {
      scheme.route.forEach(function (r) {
        var ch = findChannel(r.channelId); if (!ch || ch.enabled === false) return;
        var m = findModel(ch, r.modelId); if (!m || m.enabled === false || !m.modelId) return;
        if (!enabledKeys(ch).length) return;
        entries.push({ channel: ch, model: m, weight: r.weight, cooling: inCooldown(ch.id, m.id) });
      });
    } else entries = allEntries().map(function (e) { e.cooling = inCooldown(e.channel.id, e.model.id); return e; });
    if (state.settings.demoteLowSuccess && !opts.keepOrder) {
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
    state.activeSchemeId = id; saveState();
    addLog('switch', '启用方案：' + s.name);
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
    applyEntry(next, reason || '已换下一条线');
    return true;
  }
  function rotateToNext(reason) {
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
        var mode = scheme ? scheme.mode : state.settings.rotateMode;
        if (state.settings.autoRotate && mode !== 'error' && mode !== 'off' && resolveRoute(scheme).length > 1) {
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
          switchToNext('刚才报错已达设定次数，已自动换好下家，再点一次发送/重新生成就会用');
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
              if (/application\/json/.test(ct) && resp.clone) {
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
        var rate = o.success_rate != null ? o.success_rate : o.successRate != null ? o.successRate : o.rate != null ? o.rate : o.availability;
        var ms = o.latency != null ? o.latency : o.latency_ms != null ? o.latency_ms : o.response_time != null ? o.response_time : o.avg_latency;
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
    if (!url) return Promise.reject(new Error('先贴链接'));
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
    c.channels.forEach(function (ch) { ch.keys.forEach(function (k) { k.value = ''; }); });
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
      + '<div class="acs-small" style="font-size:15px;color:#2f3a33;margin-top:4px">当前版本 <b style="font-size:19px;color:#2f7d6b">v' + VERSION + '</b>'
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
      + CHANGELOG.map(function (c) { return '<div class="acs-small" style="margin:7px 0"><b style="color:#2f3a33">v' + c[0] + '</b>　' + esc(c[1]) + '</div>'; }).join('')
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
    '#acs-bookmark{position:fixed;right:0;top:210px;width:30px;min-height:96px;z-index:2147483000;border:0;border-radius:14px 0 0 14px;background:linear-gradient(180deg,#3d8a72,#2f7d6b);color:#fff;writing-mode:vertical-rl;letter-spacing:.3em;font-size:13px;font-weight:700;box-shadow:-4px 6px 16px rgba(47,125,107,.35);cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;padding:10px 0}',
    '#acs-mini{position:fixed;right:12px;top:70px;width:308px;max-width:calc(100vw - 24px);max-height:calc(100vh - 90px);overflow-y:auto;z-index:2147483001;background:#fffdf7;color:#2f3a33;border:1.5px solid #bcd4c2;border-radius:24px;padding:16px;box-shadow:0 16px 36px rgba(70,100,80,.2);box-sizing:border-box;font-size:14px;line-height:1.5;transition:opacity .25s cubic-bezier(.22,1,.36,1),transform .25s cubic-bezier(.22,1,.36,1)}',
    '#acs-mini.acs-theme-cream{background:#fdf6ea}#acs-mini.acs-theme-mint{background:#f0faf3}#acs-mini.acs-theme-peach{background:#fdf1f3}',
    '.acs-minihead{display:flex;align-items:center;gap:9px;cursor:move;touch-action:none}',
    '.acs-logo{width:40px;height:40px;border-radius:13px;background:linear-gradient(145deg,#357f6c,#57a58a);color:#fff;display:grid;place-items:center;font-size:19px;flex:none}',
    '.acs-minihero{background:linear-gradient(135deg,#357f6c,#6aae8f 60%,#a8c8a2);border-radius:18px;padding:14px;color:#fff;margin-top:12px}',
    '.acs-minihero small{opacity:.88;font-size:12px}.acs-minihero b{display:block;font-size:19px;margin:3px 0;word-break:break-all}.acs-minihero span{font-size:12.5px;opacity:.94}',
    '.acs-qrow{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:1.5px solid #dfe8dc;background:#fff;border-radius:15px;padding:10px 12px;cursor:pointer;min-height:52px;color:#2f3a33;margin-top:8px;box-sizing:border-box}',
    '.acs-qrow.acs-on{border-color:#8fbfab;background:#f2f8f1}',
    '.acs-qdot{width:10px;height:10px;border-radius:50%;background:#c9d4c6;flex:none}.acs-qrow.acs-on .acs-qdot{background:#43a37c;box-shadow:0 0 0 4px #e3f0e8}',
    '.acs-qrow b{font-size:14px;display:block;word-break:break-all}.acs-qrow span{font-size:12px;color:#718078}',
    '.acs-qms{margin-left:auto;text-align:right;flex:none}.acs-qms b{color:#2f7d6b;font-size:15px}',
    '#acs-mini-resize{position:absolute;left:0;bottom:0;width:34px;height:34px;cursor:nwse-resize;touch-action:none;color:#9fc6b3;font-size:18px;display:grid;place-items:center}',
    '#acs-overlay{position:fixed;inset:0;z-index:2147483002;display:flex;align-items:flex-start;justify-content:center;padding:12px;background:rgba(70,85,75,.35);box-sizing:border-box}',
    '#acs-modal{background:#fffdf7;color:#2f3a33;width:100%;max-width:560px;max-height:calc(100vh - 24px);overflow-y:auto;border-radius:22px;box-shadow:0 18px 50px rgba(50,70,55,.28);box-sizing:border-box;font-size:15px;line-height:1.55;position:relative}',
    '.acs-head{position:relative;padding:18px 64px 6px 20px}',
    '.acs-title{font-size:21px;font-weight:700;letter-spacing:.04em}',
    '.acs-sub{color:#718078;font-size:13px;margin-top:2px}',
    '#acs-saved{color:#2f7d6b;font-size:12px;font-weight:700;margin-top:5px}',
    '#acs-close,.acs-x{position:absolute;top:12px;right:12px;width:48px;height:48px;border-radius:50%;border:1px solid #dfe8dc;background:#fff;color:#2f3a33;font-size:22px;line-height:1;cursor:pointer;z-index:3}',
    '#acs-mini .acs-x{position:static;width:44px;height:44px;flex:none;margin-left:auto}',
    '.acs-current{margin:8px 20px 0;background:linear-gradient(135deg,#357f6c,#6aae8f);color:#fff;border-radius:16px;padding:13px 15px;font-size:14px}',
    '#acs-status{display:none;margin:10px 20px 0;background:#f7ead3;border:1px solid #ecd9ae;color:#71501f;border-radius:14px;padding:10px 14px;font-size:14px}',
    '.acs-tabs{display:flex;gap:6px;padding:14px 20px 4px;overflow-x:auto;scrollbar-width:none}.acs-tabs::-webkit-scrollbar{display:none}',
    '.acs-tab{flex:1 0 auto;min-height:46px;padding:0 14px;border-radius:999px;border:1px solid #dfe8dc;background:#fff;color:#718078;font-size:14px;font-weight:650;cursor:pointer}',
    '.acs-tab.acs-on{background:#e3f0e8;border-color:#8fbfab;color:#2f7d6b}',
    '.acs-body{padding:14px 20px 28px}',
    '.acs-card{background:#fff;border:1.5px solid #dfe8dc;border-radius:19px;padding:16px;margin-bottom:14px;box-shadow:0 5px 16px rgba(80,100,85,.06)}',
    '.acs-card.acs-active{border-color:#8fbfab;background:#fbfef9}',
    '.acs-card.acs-rec{background:linear-gradient(140deg,#eef6ee,#fdf6e7);border-color:#cfe0cb}',
    '.acs-name{font-size:17px;font-weight:700;word-break:break-all}',
    '.acs-meta{color:#718078;font-size:12.5px;word-break:break-all;margin-top:2px}',
    '.acs-balance{color:#2f7d6b;font-weight:700;font-size:14px;margin-top:6px}',
    '.acs-chip{display:inline-block;background:#f7ead3;color:#8a5a1d;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:650;margin:4px 4px 0 0}',
    '.acs-chip.acs-mint{background:#e3f0e8;color:#2f7d6b}.acs-chip.acs-blue{background:#e4ecf5;color:#3f6186}.acs-chip.acs-rose{background:#f7e3e0;color:#9c4a4a}',
    '.acs-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}',
    '.acs-btn{min-height:46px;padding:8px 15px;border-radius:14px;border:1.5px solid #dfe8dc;background:#fff;color:#2f3a33;font-size:14.5px;font-weight:650;cursor:pointer}',
    '.acs-btn:active{transform:scale(.98)}',
    '.acs-btn.acs-primary{background:#2f7d6b;border-color:#2f7d6b;color:#fff;font-weight:700}',
    '.acs-btn.acs-danger{color:#b5544a;border-color:#ecc9c4}.acs-btn.acs-danger2{background:#b5544a;color:#fff;border-color:#b5544a;font-weight:700}',
    '.acs-btn:disabled{opacity:.5}',
    '.acs-modelrow{display:flex;align-items:center;gap:8px;padding:10px 0;border-top:1px dashed #dfe8dc}',
    '.acs-modelrow .acs-mname{flex:1;min-width:0;word-break:break-all}',
    '.acs-small{font-size:13px;color:#718078;line-height:1.55}',
    '.acs-label{display:block;font-size:14px;font-weight:700;margin:15px 0 6px}',
    '.acs-input,.acs-select,.acs-textarea{width:100%;box-sizing:border-box;min-height:48px;border:1.5px solid #dfe8dc;border-radius:13px;padding:10px 13px;font-size:16px;background:#fff;color:#2f3a33}',
    '.acs-textarea{min-height:72px;resize:vertical}',
    '.acs-keyrow,.acs-editmodel{background:#f8faf6;border:1px solid #e3ead9;border-radius:16px;padding:12px;margin-bottom:10px}',
    '.acs-switchrow{display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid #e7ecdf}',
    '.acs-switchrow:last-child{border-bottom:0}.acs-switchrow .acs-swt{flex:1}',
    '.acs-switchrow input[type=checkbox]{width:28px;height:28px;accent-color:#2f7d6b;flex:none}',
    '.acs-seg{display:flex;background:#edf2ea;border-radius:13px;padding:4px;gap:4px;flex-wrap:wrap}',
    '.acs-seg button{flex:1;min-width:70px;border:0;background:transparent;padding:10px 4px;border-radius:10px;font-weight:700;color:#718078;min-height:44px;cursor:pointer;font-size:13px}',
    '.acs-seg button.acs-on{background:#fff;color:#2f7d6b;box-shadow:0 2px 7px rgba(0,0,0,.08)}',
    '.acs-logitem{display:flex;gap:10px;padding:11px 0;border-bottom:1px solid #e7ecdf;font-size:13.5px;line-height:1.55;word-break:break-all}',
    '.acs-logtype{flex:none;height:fit-content;font-size:11px;font-weight:800;border-radius:999px;padding:4px 8px;background:#e3f0e8;color:#2f7d6b}',
    '.acs-logtype.acs-lerr{background:#f7e3e0;color:#9c4a4a}.acs-logtype.acs-lbalance{background:#f7ead3;color:#8a5a1d}.acs-logtype.acs-lsys{background:#e4ecf5;color:#3f6186}.acs-logtype.acs-lspeed{background:#efe7f5;color:#6a5585}',
    '.acs-help p{margin:9px 0}.acs-empty{text-align:center;color:#718078;padding:26px 10px;line-height:1.7}',
    '.acs-picker{max-height:260px;overflow-y:auto;border:1.5px solid #dfe8dc;border-radius:14px;padding:8px 12px;background:#fff}',
    '.acs-picker label{display:flex;gap:10px;align-items:center;padding:9px 2px;border-bottom:1px dashed #eef1e6;word-break:break-all;font-size:14px}',
    '.acs-picker input{width:24px;height:24px;accent-color:#2f7d6b;flex:none}',
    'details.acs-details{margin-top:10px}details.acs-details summary{cursor:pointer;min-height:44px;display:flex;align-items:center;color:#2f7d6b;font-weight:700}',
    '.acs-drawer{border:1.5px dashed #b9cec0;border-radius:15px;margin-top:14px;padding:0 14px}details.acs-drawer summary{min-height:50px}',
    '.acs-chainitem{display:flex;gap:12px;position:relative;padding:0 0 16px 2px}',
    '.acs-chainitem:before{content:"";position:absolute;left:15px;top:34px;bottom:0;width:3px;background:#cfdfd2;border-radius:3px}',
    '.acs-chainitem:last-child:before{display:none}',
    '.acs-chainnum{width:30px;height:30px;border-radius:50%;background:#fff;border:2.5px solid #9fc6b3;color:#2f7d6b;font-weight:800;display:grid;place-items:center;flex:none;z-index:1;font-size:14px}',
    '.acs-chainitem.acs-cur .acs-chainnum{background:#2f7d6b;color:#fff;border-color:#2f7d6b}',
    '.acs-bar{height:8px;background:#edf2ea;border-radius:999px;margin-top:9px;overflow:hidden}.acs-bar i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#57a58a,#2f7d6b)}',
    '.acs-bar i.acs-slow{background:linear-gradient(90deg,#e0b36a,#c98a3d)}.acs-bar i.acs-bad{background:linear-gradient(90deg,#dd9a94,#c96f6f)}',
    '.acs-note{background:#f7ead3;border-radius:14px;padding:12px 14px;font-size:13px;line-height:1.6;color:#71501f;margin-top:12px}',
    '.acs-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}',
    '.acs-mini2{background:#f7faf5;border:1px solid #dfe8dc;border-radius:15px;padding:12px}.acs-mini2 small{color:#718078;font-size:12px}.acs-mini2 b{display:block;font-size:19px;margin:3px 0}.acs-mini2 span{font-size:12px;color:#718078}',
    '.acs-filebox{border:1.5px dashed #b9cec0;border-radius:16px;padding:16px;text-align:center;background:#f8fbf6;font-size:14px;line-height:1.6}',
    '.acs-restore{display:flex;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid #e7ecdf;font-size:14px}.acs-restore span{color:#718078;font-size:12px;display:block}',
    'input[type=range].acs-range{width:100%;accent-color:#2f7d6b;height:38px}',
    '.acs-upbanner{display:flex;gap:9px;align-items:center;margin:12px 20px 0;background:#eef6ee;border:1.5px solid #cfe0cb;border-radius:16px;padding:12px 14px;font-size:14px}',
    '.acs-upbanner .acs-btn{flex:none}',
    '#acs-update-bar{position:fixed;left:50%;transform:translateX(-50%);bottom:22px;z-index:2147483005;width:min(430px,calc(100vw - 28px));background:#232323;color:#fff;border-radius:16px;padding:13px 15px;box-shadow:0 14px 34px rgba(0,0,0,.35);box-sizing:border-box;font-size:14px}',
    '#acs-update-bar .acs-ub-track{height:7px;background:#444;border-radius:999px;margin-top:9px;overflow:hidden}',
    '#acs-update-bar .acs-ub-track i{display:block;height:100%;background:#7fc7a5;border-radius:999px;transition:width .3s}',
    '#acs-update-cancel{margin-top:10px;min-height:44px;width:100%;border:1.5px solid #666;background:transparent;color:#fff;border-radius:12px;font-size:14px;font-weight:650;cursor:pointer}'
  ].join('\n');
  function ensureStyle() {
    var st = $('acs-style');
    if (st) { if (st.parentNode !== doc.head && doc.head) doc.head.appendChild(st); return; }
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
  function switchRow(key, title, desc) {
    return '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:650">' + title + '</div><div class="acs-small">' + desc + '</div></div>'
      + '<input type="checkbox" data-setting="' + key + '"' + (state.settings[key] ? ' checked' : '') + '></div>';
  }

  function renderHome() {
    var scheme = activeScheme();
    var rec = recommend();
    var todaySwitches = state.log.filter(function (l) { return l.type === 'switch'; }).length;
    var html = '<div class="acs-card"><div class="acs-small" style="letter-spacing:.15em;color:#2f7d6b;font-weight:700">线路 · 这家不行自动去下家</div>'
      + '<div class="acs-name" style="margin:4px 0 10px">' + esc(scheme ? scheme.name : '还没建方案') + '</div>'
      + routeChainHtml(scheme)
      + '<div class="acs-grid2"><div class="acs-mini2"><small>当前站子余额</small><b style="font-size:16px">' + esc(activeChannel() ? balanceDisplay(activeChannel()) : '—') + '</b><span>拉不到可自己填</span></div>'
      + '<div class="acs-mini2"><small>换线记录</small><b>' + todaySwitches + ' 次</b><span>日志页能看详情</span></div></div>'
      + '<div class="acs-row"><button class="acs-btn" data-act="balance-all">刷新余额</button>'
      + '<button class="acs-btn" data-act="speed-all"' + (speedTesting ? ' disabled' : '') + '>' + (speedTesting ? '测速中…' : '一键测速') + '</button>'
      + '<button class="acs-btn acs-primary" data-act="next-model">手动换下一条 →</button></div></div>';
    if (rec && !rec.isCurrentBest) {
      html += '<div class="acs-card acs-rec"><div class="acs-small" style="letter-spacing:.15em;color:#2f7d6b;font-weight:700">自动建议</div>'
        + '<div class="acs-name" style="margin-top:5px">现在更推荐 ' + esc(rec.best.channel.name) + ' · ' + esc(modelLabel(rec.best.model)) + '</div>'
        + '<div class="acs-small" style="margin-top:5px">' + esc(rec.reason) + (rec.cost ? '。' + esc(rec.cost) + '。' : '。') + '你点才切，不会背着你乱切。</div>'
        + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="use-entry" data-cid="' + rec.best.channel.id + '" data-mid="' + rec.best.model.id + '">就切这个</button>'
        + '<button class="acs-btn" data-act="tab" data-tab="speed">看排行</button></div></div>';
    } else if (rec && rec.isCurrentBest) {
      html += '<div class="acs-card acs-rec"><b>现在这条线就是综合最优</b><div class="acs-small">按「' + pickModeLabel(state.settings.pickMode) + '」排的，不用换。</div></div>';
    }
    html += '<div class="acs-card"><div class="acs-name">自动换线</div>'
      + switchRow('autoSwitchOnError', '报错自动换下家', '连着失败达到方案里设的次数才换，偶尔抖一下不换')
      + switchRow('autoSwitchSlow', '太慢自动换下家', '超过下面秒数还没回完，就换好下家（不打断当前这条）')
      + '<label class="acs-label">等多久算太慢：<span id="acs-slow-val">' + state.settings.slowThresholdSec + ' 秒</span></label>'
      + '<input type="range" class="acs-range" id="acs-slow-range" min="5" max="60" step="5" value="' + state.settings.slowThresholdSec + '">'
      + switchRow('autoRotate', '按比例轮换', '成功回复后按方案里的比例给下一条换好模型')
      + switchRow('demoteLowSuccess', '成功率太低自动降级', '最近成功率低于 80% 的排到线路后面')
      + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="save-settings">保存这些开关</button>'
      + '<button class="acs-btn" data-act="open-mini">打开小窗看看</button></div></div>';
    html += '<div class="acs-card"><div class="acs-name">最近发生了什么</div>'
      + (state.log.length ? state.log.slice(0, 4).map(function (l) { return '<div class="acs-logitem"><span class="acs-logtype acs-l' + l.type + '">' + (LOG_TYPES[l.type] || '记录') + '</span><div>' + esc(l.text) + '<div class="acs-small">' + esc(l.t) + '</div></div></div>'; }).join('')
        : '<div class="acs-empty">还没有记录，换线、报错、余额都会记在这里。</div>')
      + '</div>';
    return html;
  }
  function renderChannels() {
    var html = '<input class="acs-input" id="acs-search" type="search" placeholder="搜站子、风味、标签、适合的卡、模型…" style="margin-bottom:14px">';
    if (!state.channels.length) html += '<div class="acs-empty">还没有站子。<br>点下面「＋ 加一个站子」，只填名字、地址、钥匙三样就行。</div>';
    state.channels.forEach(function (ch) {
      var isActive = ch.id === state.activeChannelId;
      var searchText = [ch.name, ch.flavor, ch.tags, ch.suitable, ch.note, ch.models.map(function (m) { return m.modelId + ' ' + m.alias + ' ' + m.tags; }).join(' ')].join(' ').toLowerCase();
      html += '<div class="acs-card' + (isActive ? ' acs-active' : '') + '" data-search="' + esc(searchText) + '">';
      html += '<div class="acs-name">' + esc(ch.name) + (isActive ? ' <span class="acs-chip acs-mint">正在用</span>' : '') + (ch.enabled === false ? ' <span class="acs-chip">已停用</span>' : '') + '</div>';
      html += '<div class="acs-meta">' + esc(ch.baseUrl) + '</div>';
      html += '<div class="acs-balance">' + esc(balanceDisplay(ch)) + '</div>';
      if (ch.flavor) html += '<div style="margin-top:6px">风味：' + esc(ch.flavor) + '</div>';
      if (ch.suitable) html += '<div style="margin-top:4px">适合的卡：' + esc(ch.suitable) + '</div>';
      if (ch.tags) html += '<div>' + chips(ch.tags, 'acs-mint') + '</div>';
      if (ch.note) html += '<div class="acs-small" style="margin-top:6px">' + esc(ch.note) + '</div>';
      html += '<div class="acs-small" style="margin-top:8px">' + enabledModels(ch).length + ' 个模型 · ' + enabledKeys(ch).length + ' 把钥匙' + (ch.siteLatencyMs ? ' · 敲门 ' + ch.siteLatencyMs + 'ms' : '') + '</div>';
      html += '<div class="acs-row">'
        + '<button class="acs-btn acs-primary" data-act="use-channel" data-id="' + ch.id + '">用这个站</button>'
        + '<button class="acs-btn" data-act="balance" data-id="' + ch.id + '">查余额</button>'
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
            + '<div class="acs-small">' + esc(m.modelId) + ' · 比例 ' + m.weight + ' 份 · ' + srText(m)
            + (m.latencyMs ? ' · ' + (m.latencyMs / 1000).toFixed(1) + 's' : '') + (m.enabled === false ? ' · 已停用' : '') + '</div>'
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
      + '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:650">聊天后自动扣</div><div class="acs-small">按上面填的数减，只是估算，隔段时间改一次对齐</div></div><input type="checkbox" id="acs-bal-autodeduct"' + (mb.autoDeduct ? ' checked' : '') + '></div>'
      + '<label class="acs-label">低于多少就提醒/换线</label><input class="acs-input" id="acs-bal-low" inputmode="decimal" value="' + esc(mb.lowThreshold) + '" placeholder="比如 10">'
      + '<button class="acs-btn" data-act="bal-save-adv" style="width:100%;margin:12px 0">保存扣费设置</button></details>'
      + '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:650">以我填的为准</div><div class="acs-small">开着：拉到余额也不覆盖你填的；关掉：拉到新的自动更新</div></div>'
      + '<input type="checkbox" id="acs-bal-manualfirst"' + (mb.manualFirst ? ' checked' : '') + '></div></div>';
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
      + '<label class="acs-label">站子状态页/模型广场链接（拉成功率用，可空）</label><input class="acs-input" id="acs-f-statusurl" value="' + esc(d.statusUrl) + '" placeholder="https://…" autocapitalize="off">'
      + '<label class="acs-label">这个站子启用吗</label><select class="acs-select" id="acs-f-enabled"><option value="1"' + (d.enabled !== false ? ' selected' : '') + '>启用</option><option value="0"' + (d.enabled === false ? ' selected' : '') + '>停用（线路里跳过）</option></select>'
      + '<div style="height:12px"></div></details>';
    html += '<label class="acs-label">模型（一个站子挂多个）</label>'
      + '<div class="acs-row" style="margin:0 0 10px"><button class="acs-btn acs-primary" data-act="pull-models">从站子拉模型列表</button><button class="acs-btn" data-act="add-model">手动加一个</button></div>';
    if (pickerModels.length) {
      html += '<div class="acs-small" style="margin-bottom:6px">拉到了 ' + pickerModels.length + ' 个，勾选要用的：</div><div class="acs-picker">';
      pickerModels.forEach(function (id) {
        var exists = d.models.some(function (m) { return m.modelId === id; });
        html += '<label><input type="checkbox" data-pick="' + esc(id) + '"' + (exists ? ' checked disabled' : '') + '><span>' + esc(id) + (exists ? '（已添加）' : '') + '</span></label>';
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
        + '<div class="acs-row" style="margin-top:0"><label style="display:flex;align-items:center;gap:6px;min-height:46px"><input type="checkbox" data-model-enabled="' + i + '"' + (m.enabled !== false ? ' checked' : '') + ' style="width:24px;height:24px;accent-color:#2f7d6b">启用</label>'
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

  function renderSpeed() {
    var rec = recommend();
    var html = '';
    if (rec && !rec.isCurrentBest) {
      html += '<div class="acs-card acs-rec"><div class="acs-small" style="letter-spacing:.15em;color:#2f7d6b;font-weight:700">自动建议</div>'
        + '<div class="acs-name" style="margin-top:5px">现在最推荐 ' + esc(rec.best.channel.name) + ' · ' + esc(modelLabel(rec.best.model)) + '</div>'
        + '<div class="acs-small" style="margin-top:5px">' + esc(rec.reason) + (rec.cost ? '。' + esc(rec.cost) + '。' : '。') + '</div>'
        + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="use-entry" data-cid="' + rec.best.channel.id + '" data-mid="' + rec.best.model.id + '">就切这个</button>'
        + '<button class="acs-btn" data-act="dismiss-rec">不用，保持</button></div></div>';
    } else if (rec) html += '<div class="acs-card acs-rec"><b>现在这条线就是综合最优</b><div class="acs-small">不用换，继续用。</div></div>';
    html += '<div class="acs-card"><div class="acs-name">按什么挑模型</div><div class="acs-small">自动建议和降级都按这个标准。</div>'
      + '<div class="acs-seg" style="margin-top:12px">'
      + [['balanced', '均衡'], ['speed', '速度优先'], ['success', '成功率优先'], ['cheap', '省钱优先']].map(function (x) {
          return '<button data-act="pick-mode" data-mode="' + x[0] + '" class="' + (state.settings.pickMode === x[0] ? 'acs-on' : '') + '">' + x[1] + '</button>';
        }).join('') + '</div>'
      + switchRow('autoSwitchSlow', '太慢自动换下家', '超过设定秒数还没回完就换好下家，不打断当前生成')
      + switchRow('demoteLowSuccess', '成功率太低自动降级', '低于 80% 的排到线路后面')
      + '<div class="acs-row"><button class="acs-btn acs-primary" data-act="save-settings">保存开关</button></div></div>';
    var ranked = rankEntries(allEntries(), state.settings.pickMode);
    html += '<div class="acs-card"><div class="acs-name">速度与成功率排行</div>'
      + '<div class="acs-small">成功率是你真实聊天攒的（最近 50 次），样本少标「还不准」。响应是真实生成平均耗时；测速是敲门计时。</div>';
    if (!ranked.length) html += '<div class="acs-empty">还没有模型。先去渠道加站子拉模型。</div>';
    ranked.forEach(function (e) {
      var sr = successRate(e.model);
      var ms = e.model.latencyMs || e.channel.siteLatencyMs || 0;
      var pct = ms ? Math.max(8, Math.min(96, 100 - ms / 70)) : 30;
      var cls = ms > 4000 ? 'acs-bad' : ms > 2500 ? 'acs-slow' : '';
      var cur = e.channel.id === state.activeChannelId && e.model.id === state.activeModelId;
      html += '<div style="padding:12px 0;border-bottom:1px solid #e7ecdf"><div style="display:flex;gap:9px;align-items:center"><div style="flex:1;min-width:0"><b>' + esc(modelLabel(e.model)) + '</b>'
        + (cur ? ' <span class="acs-chip acs-mint">当前</span>' : '')
        + '<div class="acs-small">' + esc(e.channel.name) + ' · ' + srText(e.model) + ' · ' + esc(balanceDisplay(e.channel)) + '</div></div>'
        + '<div style="text-align:right;flex:none"><b style="color:#2f7d6b;font-size:17px">' + msText(e) + '</b><div class="acs-small">平均响应</div></div>'
        + (cur ? '' : '<button class="acs-btn" data-act="use-entry" data-cid="' + e.channel.id + '" data-mid="' + e.model.id + '">用它</button>')
        + '</div><div class="acs-bar"><i class="' + cls + '" style="width:' + pct + '%"></i></div></div>';
    });
    html += '<button class="acs-btn acs-primary" data-act="speed-all" style="width:100%;margin-top:14px"' + (speedTesting ? ' disabled' : '') + '>' + (speedTesting ? '测速中…' : '一键测速（不耗聊天额度）') + '</button>'
      + '<div class="acs-small" style="margin-top:8px">测速只是拉一下模型列表计时，不发聊天内容。跨域被拦的站子测不到，不代表聊天不能用。</div></div>';
    html += '<div class="acs-card"><div class="acs-name">贴链接拉站子数据</div>'
      + '<div class="acs-small">站子有公开状态页/模型广场的，把链接贴进来，拉它的模型成功率/速度和你的实测对照。差太多会提醒以实测为准。</div>'
      + '<label class="acs-label">状态页 / 模型广场链接</label><input class="acs-input" id="acs-status-link" placeholder="https://…" autocapitalize="off">'
      + '<button class="acs-btn acs-primary" data-act="pull-status" style="width:100%;margin-top:12px">拉取看看</button>';
    if (statusResult) {
      html += '<div style="margin-top:12px">' + statusResult.map(function (r) {
        return '<div class="acs-logitem"><span class="acs-logtype acs-lspeed">对照</span><div><b>' + esc(r.model) + '</b>：站子说 '
          + (r.siteRate != null ? r.siteRate + '%' : '—') + (r.siteMs ? ' / ' + r.siteMs + 'ms' : '')
          + '，你实测 ' + (r.myRate != null ? r.myRate + '%（' + r.samples + ' 次）' : '还没数据')
          + (r.warn ? ' <span class="acs-chip acs-rose">差得多，以实测为准</span>' : '') + '</div></div>';
      }).join('') + '</div>';
    }
    html += '<div class="acs-note">不是每个站子都公开这种数据，跨域也可能拦。拉不到会明说，不编数字；拉不到不影响自动推荐。</div></div>';
    return html;
  }
  function renderFlavor() {
    var tags = tagList();
    var html = '<div class="acs-card"><div class="acs-name">风味标签</div>'
      + '<div class="acs-small">给站子/模型记下脾气和适合的卡，选模型时一眼知道用谁。标签在渠道编辑的高级抽屉里改，也能自己加。</div>'
      + '<input class="acs-input" id="acs-flavor-search" type="search" placeholder="搜风味/适合的卡，比如：古风" value="' + esc(flavorQuery) + '" style="margin-top:12px">'
      + '<div style="margin-top:8px"><button class="acs-chip acs-mint" data-act="flavor-tag" data-tag="" style="border:0;min-height:36px;cursor:pointer">全部</button>'
      + tags.map(function (t) { return '<button class="acs-chip" data-act="flavor-tag" data-tag="' + esc(t) + '" style="border:0;min-height:36px;cursor:pointer">' + esc(t) + '</button>'; }).join('') + '</div></div>';
    var q = flavorQuery.trim();
    var any = false;
    state.channels.forEach(function (ch) {
      ch.models.forEach(function (m) {
        var text = [ch.name, ch.flavor, ch.suitable, ch.tags, modelLabel(m), m.tags, m.note].join(' ');
        if (q && text.indexOf(q) < 0) return;
        any = true;
        html += '<div class="acs-card"><b>' + esc(ch.name) + ' · ' + esc(modelLabel(m)) + '</b>'
          + '<div>' + chips(ch.flavor, 'acs-mint') + chips(ch.suitable, 'acs-blue') + chips(m.tags) + chips(ch.tags, 'acs-rose') + '</div>'
          + (ch.note || m.note ? '<div class="acs-small" style="margin-top:6px">' + esc(m.note || ch.note) + '</div>' : '')
          + '<div class="acs-row"><button class="acs-btn" data-act="use-entry" data-cid="' + ch.id + '" data-mid="' + m.id + '">用它</button>'
          + '<button class="acs-btn" data-act="edit" data-id="' + ch.id + '">改风味</button></div></div>';
      });
    });
    if (!any) html += '<div class="acs-empty">没有符合的。换个词，或去渠道编辑里给模型打标签。</div>';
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
      + '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:650">自动保存</div><div class="acs-small">已打开 · 上次保存：' + esc(state.savedAt || '刚刚') + '</div></div><input type="checkbox" checked disabled></div>'
      + '<div class="acs-switchrow"><div class="acs-swt"><div style="font-weight:650">备份里带上钥匙</div><div class="acs-small">带上换手机最方便，但备份文件就别发给别人；关掉只备站子/方案/标签</div></div>'
      + '<input type="checkbox" data-setting="backupIncludeKeys"' + (state.settings.backupIncludeKeys ? ' checked' : '') + '></div>'
      + '<button class="acs-btn acs-primary" data-act="export" style="width:100%;margin-top:12px">导出备份文件</button>'
      + '<div class="acs-small" style="text-align:center;margin-top:8px">导出一个文件，存手机里或发给自己都行</div></div>';
    html += '<div class="acs-card"><div class="acs-name">导入备份</div>'
      + '<div class="acs-small">选文件后先给你看里面有什么，你确认了才导入。导入前自动留一份现在的，导错能退回。</div>'
      + '<div class="acs-filebox" style="margin-top:12px">' + (importPending ? '已选备份，先看下面对不对' : '点下面选备份文件') + '</div>'
      + '<button class="acs-btn" data-act="import" style="width:100%;margin-top:12px">选择备份文件</button>'
      + '<input type="file" id="acs-import-file" accept=".json,application/json" style="display:none">';
    if (importPending) {
      var s = importPending.summary;
      html += '<div class="acs-note" style="background:#eef6f1;color:#2f3a33">这个备份里有：<br>· ' + s.channels + ' 个站子、' + s.models + ' 个模型、' + s.keys + ' 把钥匙<br>· '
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
    return html;
  }
  function renderHelp() {
    return '<div class="acs-help">'
      + '<p><b>第一次用：</b><br>1. 「渠道」→「＋ 加一个站子」，填名字、地址、钥匙三样。<br>2. 点「从站子拉模型列表」勾选模型（拉不到手动加）。<br>3. 「方案」→ 新建一套，把站子+模型按顺序排好（这家不行去下家）。<br>4. 回渠道点「用这个站」，正常聊天就行。右边贴边小书签点开是小窗，一键切模型。</p>'
      + '<p><b>自动换线：</b>报错达次数、太慢、余额低，都会自动换好下家并提醒你；你再点发送/重新生成就走新线。插件不自动重发，避免重复扣费。太慢判定是观察生成请求耗时，超过设定秒数还没回完就换好下家，不打断当前这条。</p>'
      + '<p><b>余额：</b>能拉的自动拉，拉不到的在渠道页自己填，单位/低线/每聊扣多少都能设，自己填的会标明。</p>'
      + '<p><b>测速与成功率：</b>测速只拉模型列表计时，不耗额度；成功率是你真实聊天攒的。自动建议只建议，你点才切。</p>'
      + '<p><b>更新：</b>打开面板会悄悄查一次新版，有新版只提醒、不会自己下载。在「备份」页最上面点「检查更新」看有没有新版，点「单独更新」只更新模型驿站自己，热切换不用刷新酒馆，只升不降，更新前自动备份你的站子/方案。更新源还没就绪或网络不行时会明说，不会假装已是最新。</p>'
      + '<p><b>备份：</b>改动自动保存。导出/导入在「备份」页，导入先预览、能合并或覆盖、导入前自动留底可退回。</p>'
      + '<p><b>安全：</b>密钥只存本机和酒馆密钥库，不进日志；带钥匙的备份别外发；截图遮密钥行。插件版和脚本版二选一，不要双开。</p>'
      + '<p class="acs-small">版本 v' + VERSION + '</p></div>';
  }
  var TABS = [['home', '总览'], ['channels', '渠道'], ['schemes', '方案'], ['speed', '测速'], ['flavor', '风味'], ['logs', '日志'], ['backup', '备份'], ['help', '说明']];
  function renderPanel(keepScroll) {
    var overlay = $('acs-overlay'); if (!overlay) return;
    var modal = $('acs-modal');
    var scroll = keepScroll && modal ? modal.scrollTop : 0;
    var body = '';
    if (editingId) body = renderEdit();
    else if (activeTab === 'home') body = renderHome();
    else if (activeTab === 'channels') body = renderChannels();
    else if (activeTab === 'schemes') body = renderSchemes();
    else if (activeTab === 'speed') body = renderSpeed();
    else if (activeTab === 'flavor') body = renderFlavor();
    else if (activeTab === 'logs') body = renderLogs();
    else if (activeTab === 'backup') body = renderBackup();
    else body = renderHelp();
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
      if ($('acs-overlay')) { renderPanel(false); checkUpdate(false); return; }
      var overlay = doc.createElement('div');
      overlay.id = 'acs-overlay'; overlay.setAttribute('data-no-capture', 'true');
      var modal = doc.createElement('div'); modal.id = 'acs-modal';
      overlay.appendChild(modal); doc.body.appendChild(overlay);
      renderPanel(false);
      maybeAutoBalance();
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
    schemeEditingId = null; schemeDraft = null; clearLogArmed = false;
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
  function refreshAll() {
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
    var html = '<div class="acs-minihead" id="acs-mini-drag"><div class="acs-logo">⇄</div><b>模型驿站</b>'
      + '<span class="acs-chip acs-mint">' + esc(scheme ? scheme.name : '没方案') + '</span>'
      + '<button class="acs-x" data-act="mini-close" aria-label="收起小窗">×</button></div>'
      + '<div class="acs-minihero"><small>正在用' + (ch ? ' · ' + esc(ch.name) : '') + '</small><b>' + esc(m ? modelLabel(m) : '还没选模型') + '</b>'
      + '<span>' + esc(ch ? balanceDisplay(ch) : '去大面板加站子') + (m && m.latencyMs ? ' · ' + (m.latencyMs / 1000).toFixed(1) + 's' : '') + (m ? ' · ' + srText(m) : '') + '</span></div>';
    if (!entries.length) html += '<div class="acs-empty">还没有线路。<br>打开大面板加站子、排方案。</div>';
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
      if ($('acs-f-statusurl')) draft.statusUrl = v('acs-f-statusurl').trim();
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
    editingId = null; draft = null; pickerModels = [];
    renderPanel(false); refreshAll();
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
    doc.querySelectorAll('[data-setting]').forEach(function (el) { state.settings[el.getAttribute('data-setting')] = !!el.checked; });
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
      if (act === 'tab') { activeTab = btn.getAttribute('data-tab'); confirmDeleteId = null; renderPanel(false); }
      else if (act === 'open-mini') { closePanel(); openMini(); }
      else if (act === 'open-big') { closeMini(); openPanel(); }
      else if (act === 'mini-close') closeMini();
      else if (act === 'mini-theme') { state.settings.miniTheme = btn.getAttribute('data-theme'); saveState(); renderMini(); toast('小窗美化已换，已保存。'); }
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
        mb.autoDeduct = !!$('acs-bal-autodeduct').checked;
        mb.manualFirst = !!$('acs-bal-manualfirst').checked;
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
      else if (act === 'speed-all') speedTestAll();
      else if (act === 'pick-mode') { state.settings.pickMode = btn.getAttribute('data-mode'); saveState(); renderPanel(true); toast('已按「' + pickModeLabel(state.settings.pickMode) + '」挑模型。'); }
      else if (act === 'dismiss-rec') toast('好，保持现在这条线。');
      else if (act === 'pull-status') {
        var link = $('acs-status-link') ? $('acs-status-link').value : '';
        toast('拉取中…');
        pullStatusLink(link).then(function (rows) {
          statusResult = rows;
          addLog('speed', '贴链接拉到 ' + rows.length + ' 个模型的站子数据，已与实测对照。');
          toast('拉到了 ' + rows.length + ' 个，已和你的实测对照。'); renderPanel(true);
        }).catch(function (err) {
          statusResult = null;
          toast('没拉到：' + (err && err.message ? err.message : '网络问题') + '。可能是站子不公开、链接不对，或浏览器跨域拦了。不影响其他功能，你的实测照样能推荐。');
          addLog('speed', '贴链接拉数据失败：' + (err && err.message ? err.message : '未知'));
        });
      }
      else if (act === 'flavor-tag') { flavorQuery = btn.getAttribute('data-tag') || ''; renderPanel(false); }
      else if (act === 'log-filter') { logFilter = btn.getAttribute('data-type'); clearLogArmed = false; renderPanel(true); }
      else if (act === 'copy-log') {
        var text = filterLogs(logFilter, logQuery).map(function (l) { return '[' + l.t + '][' + (LOG_TYPES[l.type] || l.type) + '] ' + l.text; }).join('\n');
        try { hostWin.navigator.clipboard.writeText(sanitize(text)); toast('日志已复制（不含钥匙全文），可发给 ff 看。'); }
        catch (err) { toast('复制没成功，长按日志手动复制。'); }
      }
      else if (act === 'clear-log') { clearLogArmed = true; renderPanel(true); }
      else if (act === 'clear-log-confirm') { state.log = []; clearLogArmed = false; saveState(); renderPanel(false); toast('日志已清空。'); }
      else if (act === 'check-update') { toast('正在检查更新…'); checkUpdate(true); }
      else if (act === 'separate-update') { toast('开始单独更新，中途能取消，关面板也没事。'); doSeparateUpdate(); }
      else if (act === 'update-cancel') { cancelUpdate(); toast('正在取消…'); }
      else if (act === 'update-goto') { activeTab = 'backup'; renderPanel(false); }
      else if (act === 'update-dismiss') {
        state.settings.updateDismissedVersion = updateState.latestVersion; saveState(); renderPanel(true);
        toast('好，这个版本先不提醒了。想升时去「备份」页点单独更新。');
      }
      else if (act === 'changelog-dismiss') {
        state.settings.updateSeenVersion = VERSION; saveState(); renderPanel(true);
      }
      else if (act === 'save-settings') { saveSettingsFromDom(); renderPanel(true); }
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
    doc.querySelectorAll('[data-setting]').forEach(function (el) { state.settings[el.getAttribute('data-setting')] = !!el.checked; });
    saveState();
  }
  function onInput(e) {
    try {
      var t = e.target;
      if (!t) return;
      if (t.id === 'acs-search') {
        var q = t.value.trim().toLowerCase();
        doc.querySelectorAll('#acs-modal .acs-card[data-search]').forEach(function (card) {
          card.style.display = !q || card.getAttribute('data-search').indexOf(q) >= 0 ? '' : 'none';
        });
      } else if (t.id === 'acs-log-search') {
        logQuery = t.value.trim();
        var pos = t.selectionStart;
        renderPanel(true);
        var el = $('acs-log-search'); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (err) {} }
      } else if (t.id === 'acs-flavor-search') {
        flavorQuery = t.value;
        var pos2 = t.selectionStart;
        renderPanel(true);
        var el2 = $('acs-flavor-search'); if (el2) { el2.focus(); try { el2.setSelectionRange(pos2, pos2); } catch (err) {} }
      } else if (t.id === 'acs-slow-range') {
        var v = $('acs-slow-val'); if (v) v.textContent = t.value + ' 秒';
      } else if (t.id === 'acs-mini-opacity') {
        state.settings.miniOpacity = numOr(t.value, 100); saveState();
        var mini = $('acs-mini'); if (mini) mini.style.opacity = state.settings.miniOpacity / 100;
        var ov = $('acs-mini-op-val'); if (ov) ov.textContent = t.value + '%';
      } else if (t.id === 'acs-bal-site') {
        balanceEditId = t.value; renderPanel(true);
      } else if (t.id === 'acs-bal-manualfirst') {
        var ch = findChannel(balanceEditId);
        if (ch) { ch.manualBalance.manualFirst = !!t.checked; saveState(); toast(t.checked ? '已开：以你填的余额为准。' : '已关：拉到新余额会自动更新。'); }
      } else if (t.id === 'acs-mini-scheme') {
        activateScheme(t.value);
      } else if (t.id === 'acs-import-file' && t.files && t.files[0]) {
        var reader = new hostWin.FileReader();
        reader.onload = function () {
          try {
            var obj = JSON.parse(String(reader.result));
            var summary = summarizeBackup(obj);
            importPending = { obj: obj, summary: summary };
            importMode = 'merge';
            toast('文件读好了，还没导入。先看里面有什么，再点确认。');
            renderPanel(true);
          } catch (err) {
            importPending = null;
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
        if (destroyed || doc.hidden) return;
        try {
          ensureBookmark(); ensureMenuEntry(); ensureStyle();
          var mini = $('acs-mini');
          if (mini && mini.parentNode !== doc.body) doc.body.appendChild(mini);
          probeCooldowns(false);
        } catch (e) {}
      }, 4000);
      if (hostWin.__acsHotUpdateReopen && Date.now() - hostWin.__acsHotUpdateReopen < 30000) {
        delete hostWin.__acsHotUpdateReopen;
        setTimeout(function () { try { activeTab = 'backup'; openPanel(); toast('已更新到 v' + VERSION + '，站子/方案都在。'); } catch (e) {} }, 60);
      }
      balanceTimer = setInterval(function () {
        if (destroyed || doc.hidden) return;
        try { maybeAutoBalance(); } catch (e) {}
      }, 60000);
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
      getStateRef: function () { return state; }
    }
  };
})();
