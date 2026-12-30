/**
 * 峰之莊園（台中東勢・百香果、四季豆自產自銷）
 * Google Apps Script 後端 API（方案 A：零月費、Google Sheets 資料庫）
 *
 * 核心特色：
 * 1. LockService 併發鎖定，防止搶購超賣與多端同時寫入衝突
 * 2. 依日期管理單日採收帳本（daily_harvest），後端以差額（delta）原子更新總庫存
 * 3. 10 分鐘限時誤按撤銷（逾時自動鎖定，改由單日 ± 微調）
 * 4. 宅配每日截單時間（預設 14:00）自動判斷「今日出貨」或「明日出貨」
 * 5. LINE Messaging API 自動通知模組（支援 LINE_DRY_RUN 預覽模式）
 */

const UNDO_WINDOW_MS = 10 * 60 * 1000; // 10 分鐘限時撤銷
const TIMEZONE = 'Asia/Taipei';

const SHEET_NAMES = {
  CONFIG: 'config',
  PRODUCTS: 'products',
  ORDERS: 'orders',
  DAILY_HARVEST: 'daily_harvest',
  INVENTORY_LOGS: 'inventory_logs',
  WAITLIST: 'waitlist',
  LINE_LOGS: 'line_logs'
};

/**
 * 【第一次安裝時執行一次】
 * 自動建立所有分頁、欄位標題與原型範例資料（可隨時在試算表內自行修改價格與規則）
 */
function setupSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  initSheetIfEmpty_(ss, SHEET_NAMES.CONFIG,
    ['key', 'value', 'description'],
    [
      ['SHOP_NAME', '峰之莊園《百香果、四季豆自產自銷》', '商店名稱'],
      ['CUTOFF_HOUR', '14', '宅配每日截單小時（24小時制，預設 14 表示 14:00）'],
      ['CUTOFF_MINUTE', '0', '宅配每日截單分鐘（預設 0）'],
      ['BANK_NAME', '台中東勢農會（代碼 619）', '匯款銀行（請改為實際銀行）'],
      ['BANK_ACCOUNT', '0012-3456-7890-12（範例帳號）', '匯款帳號（請改為實際帳號）'],
      ['BANK_HOLDER', '峰之莊園（範例戶名）', '匯款戶名'],
      ['AMBIENT_FEE', '130', '常溫宅配運費'],
      ['AMBIENT_FREE_THRESHOLD', '1500', '常溫宅配免運門檻'],
      ['CHILLED_FEE', '180', '冷藏宅配運費'],
      ['CHILLED_FREE_THRESHOLD', '2000', '冷藏宅配免運門檻'],
      ['DAD_ACCESS_KEY', generateRandomKey_(), '爸爸操作端網址金鑰（自動產生隨機值，建議移至指令碼屬性 Script Properties）'],
      ['ADMIN_ACCESS_KEY', generateRandomKey_(), '管理者後台網址金鑰（自動產生隨機值，建議移至指令碼屬性 Script Properties）'],
      ['DAD_LINE_USER_IDS', '', '爸爸的 LINE User ID 白名單（多筆以逗號分隔，接 LIFF 後免金鑰直入）'],
      ['ADMIN_LINE_USER_IDS', '', '管理者的 LINE User ID 白名單（多筆以逗號分隔）'],
      ['LINE_CHANNEL_ACCESS_TOKEN', '', 'LINE Official Account Messaging API Channel Access Token（建議移至 Script Properties）'],
      ['LIFF_CHANNEL_ID', '', 'LINE Login Channel ID（啟用 LIFF 免金鑰直入時必填，供後端驗證 ID Token 簽章）'],
      ['LINE_WEBHOOK_SECRET', '', '自訂 LINE Webhook 驗證密鑰（於 Webhook URL 加上 ?webhook_token=密鑰，建議移至 Script Properties）'],
      ['LINE_DRY_RUN', 'TRUE', 'TRUE = 僅記錄於 line_logs 不實際發送；正式啟用請改 FALSE'],
      ['PUBLIC_ORDER_URL', 'https://fenghsu0407.github.io/feng-manor/', '公開訂購網址（推播文案用）'],
      ['LAST_HARVEST_UPDATE', '', '最後產量更新時間（系統自動寫入）'],
      ['THEME_STYLE', 'kraft', '頁面風格：kraft（風格A牛皮紙箱）／retro（風格B老水果行）／mist（風格C山城晨霧）'],
      ['TITLE_FONT', 'serif', '標題字體：serif（思源宋體）／kai（霞鶩文楷手寫感）／rounded（溫潤圓體）／sans（思源黑體）'],
      ['BODY_FONT', 'sans', '說明內文字體：sans（思源黑體）／rounded（溫潤圓體）／serif（思源宋體）／kai（霞鶩文楷手寫感）'],
      ['BRAND_SLOGAN', '東勢半山腰・草生完熟，等果實自己長甜', '品牌主標語（1 句精華）'],
      ['BRAND_STORY', '退休公務員峰爸自家果園｜種給家人吃，多出限量實惠分享', '品牌極簡介紹（1 行重點）'],
      ['SEASONAL_NOTICE', '季節蔬果不定時限量上架，賣完等下批長大', '不定時限量提示（留空即隱藏）'],
      ['HONEST_NOTE', '露天草生微風疤不影響甜度・碰傷拍照傳 LINE 補寄', '頁尾一句話保證'],
      ['HERO_IMAGE_URL', '', '首頁手繪主視覺圖網址（選填，支援貼 Google Drive 分享連結）'],
      ['SHIPPING_NOTICE', '當日 14:00 前訂單原則當日採收寄出；東勢現場自取／鄰近親送請於備註填寫方便時段。', '配送與自取公告（峰爸可於操作端直接修改）'],
      ['SHOP_ADDRESS', '42350臺中市東勢區東關路六段1168巷122號', '果園自取與 Google 地圖導航地址'],
      ['SHOP_MAPS_URL', 'https://maps.app.goo.gl/85FWXE1vL1o57oy49', 'Google 地圖精準導航短網址'],
      ['SHOP_PHONE', '0922-498591', '果園聯絡電話（峰爸）']
    ]
  );

  initSheetIfEmpty_(ss, SHEET_NAMES.PRODUCTS,
    ['product_id', 'crop', 'name', 'spec', 'unit', 'price', 'stock', 'temp_type', 'note', 'active', 'updated_at', 'image_url', 'tagline', 'description', 'storage_tip'],
    [
      ['pf-top-5', '百香果', '特級大果百香果（5斤禮盒）', '約 5 台斤（25–30 顆）', '箱', 580, 12, 'ambient', '送禮首選', 'TRUE', nowIso_(), '', '峰爸親選大果・香氣飽滿', '在藤完熟落網・不催熟 | 手工擦拭挑果・不噴有害農藥 | 自產直寄・比市價實惠', '常溫放 2–3 天微皺最甜'],
      ['pf-std-5', '百香果', '家庭號優級百香果（5斤裝）', '約 5 台斤（中大果混裝）', '箱', 450, 8, 'ambient', '自家吃最划算', 'TRUE', nowIso_(), '', '同園同日現採・一樣甜香', '中大果混裝・甜度香氣相同 | 微風疤屬自然現象・安心享用', '開箱置陰涼通風處'],
      ['pf-big-10', '百香果', '團購分享箱百香果（10斤裝）', '約 10 台斤', '箱', 850, 0, 'ambient', '單斤最省', 'TRUE', nowIso_(), '', '大家庭・辦公室團購首選', '10 斤大份量・適合泡茶分箱 | 限量現採・售完等下批長大', '平鋪通風處可放 5–7 天'],
      ['bean-3', '四季豆', '東勢鮮採嫩四季豆（3斤裝）', '3 台斤', '份', 260, 10, 'chilled', '建議冷藏／自取', 'TRUE', nowIso_(), '', '清晨手摘・脆嫩無老絲', '露水未乾現採・剔除老莢 | 草生種植・清炒涼拌皆鮮甜', '包紙巾冷藏・3–4 天最佳'],
      ['bean-5', '四季豆', '東勢鮮採嫩四季豆（5斤家庭組）', '5 台斤', '份', 400, 4, 'chilled', '限量供應', 'TRUE', nowIso_(), '', '家庭合購・產地直送鮮脆', '當日現採・無中盤壓傷 | 依採摘量限量釋出', '吃不完可川燙 1 分鐘冷凍']
    ]
  );

  initSheetIfEmpty_(ss, SHEET_NAMES.ORDERS,
    [
      'order_id', 'created_at', 'ship_date', 'ship_batch_label', 'customer_name', 'phone',
      'line_user_id', 'items_json', 'shipping_type', 'shipping_label', 'address',
      'payment_method', 'last5', 'payment_verified', 'subtotal', 'shipping_fee', 'total',
      'status', 'note', 'updated_at', 'tracking_info'
    ],
    []
  );

  initSheetIfEmpty_(ss, SHEET_NAMES.DAILY_HARVEST,
    ['harvest_date', 'product_id', 'reported_qty', 'updated_at'],
    []
  );

  initSheetIfEmpty_(ss, SHEET_NAMES.INVENTORY_LOGS,
    ['inv_log_id', 'harvest_date', 'time_str', 'timestamp_ms', 'mode', 'summary', 'deltas_json', 'reverted'],
    []
  );

  initSheetIfEmpty_(ss, SHEET_NAMES.WAITLIST,
    ['waitlist_id', 'created_at', 'product_id', 'product_name', 'customer_name', 'phone', 'line_user_id', 'qty', 'notified', 'notified_at'],
    []
  );

  initSheetIfEmpty_(ss, SHEET_NAMES.LINE_LOGS,
    ['log_id', 'sent_at', 'type', 'target', 'line_user_id', 'content', 'status'],
    []
  );

  return { ok: true, message: '所有工作表已初始化完成' };
}

function initSheetIfEmpty_(ss, name, headers, sampleRows) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    if (sampleRows && sampleRows.length > 0) {
      sheet.getRange(2, 1, sampleRows.length, headers.length).setValues(sampleRows);
    }
  }
}

// ==================== Web App Entrypoints ====================

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const action = params.action || 'getBootstrap';
    if (action === 'getBootstrap') {
      return jsonResponse_(handleGetBootstrap_(params));
    }
    return jsonResponse_({ ok: false, error: '不支援的 GET 動作：' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const bodyText = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const payload = JSON.parse(bodyText);

    // 若為 LINE Official Account Messaging API Webhook 事件，先驗證 webhook_token 後再免鎖處理 Reply 回覆
    if (payload && Array.isArray(payload.events)) {
      const webhookCfg = getConfigMap_();
      const webhookSecret = webhookCfg.LINE_WEBHOOK_SECRET || '';
      if (webhookSecret) {
        const providedToken = (e && e.parameter && e.parameter.webhook_token) || '';
        if (!safeEqual_(providedToken, webhookSecret)) {
          return jsonResponse_({ ok: false, error: 'Unauthorized webhook' });
        }
      }
      return jsonResponse_(handleLineWebhook_(payload.events, webhookCfg));
    }

    const action = payload.action;

    // 所有寫入動作一律取得 ScriptLock（最多等候 15 秒）防止併發超賣
    lock.waitLock(15000);

    let result;
    switch (action) {
      case 'createOrder':
        result = handleCreateOrder_(payload);
        break;
      case 'joinWaitlist':
        result = handleJoinWaitlist_(payload);
        break;
      case 'adjustDailyHarvest':
        assertRole_(payload, 'dad');
        result = handleAdjustDailyHarvest_(payload);
        break;
      case 'revertHarvestLog':
        assertRole_(payload, 'dad');
        result = handleRevertHarvestLog_(payload);
        break;
      case 'deductStock':
        assertRole_(payload, 'dad');
        result = handleDeductStock_(payload);
        break;
      case 'updateProductPrices':
        assertRole_(payload, 'dad');
        result = handleUpdateProductPrices_(payload);
        break;
      case 'updateShippingSettings':
        assertRole_(payload, 'dad');
        result = handleUpdateShippingSettings_(payload);
        break;
      case 'addLimitedProduct':
        assertRole_(payload, 'dad');
        result = handleAddLimitedProduct_(payload);
        break;
      case 'archiveLimitedProduct':
        assertRole_(payload, 'dad');
        result = handleArchiveLimitedProduct_(payload);
        break;
      case 'updateOrderStatus':
        assertRole_(payload, 'dad');
        result = handleUpdateOrderStatus_(payload);
        break;
      case 'verifyPayment':
        assertRole_(payload, 'admin');
        result = handleVerifyPayment_(payload);
        break;
      default:
        result = { ok: false, error: '未知的動作：' + action };
    }
    return jsonResponse_(result);
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ==================== 權限驗證與安全輔助函式 ====================

const SENSITIVE_CONFIG_KEYS_ = [
  'DAD_ACCESS_KEY',
  'ADMIN_ACCESS_KEY',
  'LINE_CHANNEL_ACCESS_TOKEN',
  'LINE_WEBHOOK_SECRET',
  'LIFF_CHANNEL_ID',
  'DAD_LINE_USER_IDS',
  'ADMIN_LINE_USER_IDS'
];

function generateRandomKey_() {
  return Utilities.getUuid().replace(/-/g, '');
}

function safeEqual_(a, b) {
  const s1 = String(a == null ? '' : a);
  const s2 = String(b == null ? '' : b);
  if (!s1 || !s2) return false;
  const maxLen = Math.max(s1.length, s2.length);
  let diff = s1.length ^ s2.length;
  for (let i = 0; i < maxLen; i++) {
    const c1 = i < s1.length ? s1.charCodeAt(i) : 0;
    const c2 = i < s2.length ? s2.charCodeAt(i) : 0;
    diff |= (c1 ^ c2);
  }
  return diff === 0;
}

function verifyLiffIdToken_(cfg, idToken) {
  const token = String(idToken || '').trim();
  const channelId = String((cfg && cfg.LIFF_CHANNEL_ID) || '').trim();
  if (!token || !channelId) return '';
  try {
    const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
      method: 'post',
      payload: {
        id_token: token,
        client_id: channelId
      },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return '';
    const data = JSON.parse(res.getContentText() || '{}');
    return data && data.sub ? String(data.sub).trim() : '';
  } catch (_) {
    return '';
  }
}

function getConfigMap_() {
  const rows = readTable_(SHEET_NAMES.CONFIG);
  const map = {};
  rows.forEach(r => {
    if (r.key) map[String(r.key).trim()] = String(r.value == null ? '' : r.value).trim();
  });
  try {
    const props = PropertiesService.getScriptProperties().getProperties();
    SENSITIVE_CONFIG_KEYS_.forEach(k => {
      if (props[k] != null && String(props[k]).trim() !== '') {
        map[k] = String(props[k]).trim();
      }
    });
  } catch (_) {}
  return map;
}

function hasRoleAccess_(cfg, role, accessKey, verifiedLineUserId) {
  const key = String(accessKey || '').trim();
  const uid = String(verifiedLineUserId || '').trim();
  const dadKey = cfg.DAD_ACCESS_KEY || '';
  const adminKey = cfg.ADMIN_ACCESS_KEY || '';
  const dadUids = (cfg.DAD_LINE_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  const adminUids = (cfg.ADMIN_LINE_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean);

  const isAdmin = safeEqual_(key, adminKey) || (uid && adminUids.indexOf(uid) !== -1);
  const isDad = isAdmin || safeEqual_(key, dadKey) || (uid && dadUids.indexOf(uid) !== -1);

  if (role === 'admin') return isAdmin;
  if (role === 'dad') return isDad;
  return true;
}

function assertRole_(payload, requiredRole) {
  const cfg = getConfigMap_();
  const verifiedUid = verifyLiffIdToken_(cfg, payload.lineIdToken);
  if (!hasRoleAccess_(cfg, requiredRole, payload.accessKey, verifiedUid)) {
    throw new Error('無權限執行此操作，請確認專屬入口金鑰或 LINE 綁定身分');
  }
}

// ==================== 業務邏輯 Handlers ====================

function handleGetBootstrap_(params) {
  const cfg = getConfigMap_();
  const mode = params.mode || 'customer';
  const accessKey = params.key || '';
  const verifiedUid = verifyLiffIdToken_(cfg, params.lineIdToken);

  const canDad = hasRoleAccess_(cfg, 'dad', accessKey, verifiedUid);
  const canAdmin = hasRoleAccess_(cfg, 'admin', accessKey, verifiedUid);

  const products = readTable_(SHEET_NAMES.PRODUCTS)
    .filter(p => String(p.active).toUpperCase() !== 'FALSE')
    .map(p => ({
      id: p.product_id,
      crop: p.crop,
      name: p.name,
      spec: p.spec,
      unit: p.unit,
      price: Number(p.price || 0),
      stock: Number(p.stock || 0),
      temp: p.temp_type || 'ambient',
      note: p.note || '',
      imageUrl: normalizeImageUrl_(p.image_url),
      tagline: String(p.tagline || '').trim(),
      description: String(p.description || '').trim(),
      storageTip: String(p.storage_tip || '').trim()
    }));

  const waitlistRaw = readTable_(SHEET_NAMES.WAITLIST);
  const waitlistCounts = {};
  waitlistRaw.forEach(w => {
    if (String(w.notified).toUpperCase() !== 'TRUE') {
      waitlistCounts[w.product_id] = (waitlistCounts[w.product_id] || 0) + 1;
    }
  });

  const cutoffInfo = calcShipSchedule_(cfg, 'ambient');

  const response = {
    ok: true,
    serverNowMs: Date.now(),
    todayKey: getDateKey_(0),
    roleAuthorized: mode === 'admin' ? canAdmin : mode === 'dad' ? canDad : true,
    permissions: { dad: canDad, admin: canAdmin },
    shop: {
      name: cfg.SHOP_NAME || '峰之莊園',
      lastHarvestUpdate: cfg.LAST_HARVEST_UPDATE || '尚未回報',
      themeStyle: cfg.THEME_STYLE || 'kraft',
      titleFont: cfg.TITLE_FONT || 'serif',
      bodyFont: cfg.BODY_FONT || 'sans',
      brandSlogan: cfg.BRAND_SLOGAN || '東勢半山腰・草生完熟，等果實自己長甜',
      brandStory: cfg.BRAND_STORY || '退休公務員峰爸自家果園｜種給家人吃，多出限量實惠分享',
      seasonalNotice: cfg.SEASONAL_NOTICE || '',
      honestNote: cfg.HONEST_NOTE || '露天草生微風疤不影響甜度・碰傷拍照傳 LINE 補寄',
      heroImageUrl: normalizeImageUrl_(cfg.HERO_IMAGE_URL),
      shippingNotice: cfg.SHIPPING_NOTICE || '',
      cutoffHour: Number(cfg.CUTOFF_HOUR || 14),
      cutoffMinute: Number(cfg.CUTOFF_MINUTE || 0),
      currentCourierBatch: cutoffInfo,
      publicOrderUrl: cfg.PUBLIC_ORDER_URL || '',
      address: cfg.SHOP_ADDRESS || '42350臺中市東勢區東關路六段1168巷122號',
      mapsUrl: cfg.SHOP_MAPS_URL || 'https://maps.app.goo.gl/85FWXE1vL1o57oy49',
      phone: cfg.SHOP_PHONE || '0922-498591',
      bankInfo: {
        bank: cfg.BANK_NAME || '',
        account: cfg.BANK_ACCOUNT || '',
        holder: cfg.BANK_HOLDER || ''
      },
      shippingRules: {
        ambient: {
          label: '常溫宅配（黑貓 / 郵局）',
          fee: Number(cfg.AMBIENT_FEE || 130),
          freeThreshold: Number(cfg.AMBIENT_FREE_THRESHOLD || 1500)
        },
        chilled: {
          label: '冷藏宅配（保鮮推薦）',
          fee: Number(cfg.CHILLED_FEE || 180),
          freeThreshold: Number(cfg.CHILLED_FREE_THRESHOLD || 2000)
        },
        pickup: {
          label: '東勢現場自取 / 鄰近親送',
          fee: 0,
          freeThreshold: 0
        }
      }
    },
    products: products,
    waitlistCounts: waitlistCounts
  };

  // 僅授權角色才回傳訂單個資、日採收帳本與推播紀錄，避免公開頁面外洩客戶資料
  if ((mode === 'dad' && canDad) || (mode === 'admin' && canAdmin)) {
    response.orders = readTable_(SHEET_NAMES.ORDERS).reverse().slice(0, 80).map(o => ({
      id: o.order_id,
      createdAt: o.created_at,
      shipDate: o.ship_date,
      shipBatchLabel: o.ship_batch_label,
      customerName: o.customer_name,
      phone: formatTaiwanPhone_(o.phone),
      items: safeJsonParse_(o.items_json, []),
      shippingType: o.shipping_type,
      shippingLabel: o.shipping_label,
      address: o.address,
      paymentMethod: o.payment_method,
      last5: formatLast5_(o.last5),
      paymentVerified: String(o.payment_verified).toUpperCase() === 'TRUE',
      subtotal: Number(o.subtotal || 0),
      shippingFee: Number(o.shipping_fee || 0),
      total: Number(o.total || 0),
      status: o.status || 'pending',
      note: o.note || '',
      trackingInfo: o.tracking_info || ''
    }));

    // 依日期整理 dailyHarvest
    const dailyHarvest = {};
    readTable_(SHEET_NAMES.DAILY_HARVEST).forEach(r => {
      const dk = normalizeDateCell_(r.harvest_date);
      if (!dailyHarvest[dk]) dailyHarvest[dk] = {};
      dailyHarvest[dk][r.product_id] = Number(r.reported_qty || 0);
    });
    response.dailyHarvest = dailyHarvest;

    response.harvestLogs = readTable_(SHEET_NAMES.INVENTORY_LOGS).reverse().slice(0, 25).map(r => ({
      id: r.inv_log_id,
      date: normalizeDateCell_(r.harvest_date),
      time: r.time_str,
      timestamp: Number(r.timestamp_ms || 0),
      mode: r.mode,
      summary: r.summary,
      deltas: safeJsonParse_(r.deltas_json, []),
      reverted: String(r.reverted).toUpperCase() === 'TRUE'
    }));

    response.waitlistTotal = Object.keys(waitlistCounts).reduce((s, k) => s + waitlistCounts[k], 0);
  }

  if (mode === 'admin' && canAdmin) {
    response.waitlist = waitlistRaw.reverse().filter(w => String(w.notified).toUpperCase() !== 'TRUE').slice(0, 50).map(w => ({
      id: w.waitlist_id,
      createdAt: w.created_at,
      productId: w.product_id,
      productName: w.product_name,
      name: w.customer_name,
      phone: formatTaiwanPhone_(w.phone),
      qty: Number(w.qty || 1)
    }));

    response.lineLogs = readTable_(SHEET_NAMES.LINE_LOGS).reverse().slice(0, 40).map(l => ({
      id: l.log_id,
      time: l.sent_at,
      type: l.type,
      target: l.target,
      content: l.content,
      status: l.status
    }));
  }

  return response;
}

function handleCreateOrder_(payload) {
  const cfg = getConfigMap_();
  const itemsReq = Array.isArray(payload.items) ? payload.items : [];
  if (itemsReq.length === 0) throw new Error('請至少選擇一項農產品');

  const customerName = String(payload.customerName || '').trim();
  const phone = formatTaiwanPhone_(payload.phone);
  const address = String(payload.address || '').trim();
  const shippingType = payload.shippingType || 'ambient';
  const paymentMethod = payload.paymentMethod || 'transfer';
  const last5 = formatLast5_(payload.last5);
  const note = String(payload.note || '').trim();
  const lineUserId = String(payload.lineUserId || '').trim();

  if (!customerName || !phone || !address) {
    throw new Error('請填寫完整的收件人姓名、手機與地址／自取時間');
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const prodSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  const prodData = prodSheet.getDataRange().getValues();
  const prodHeaders = prodData[0];
  const colIdx = indexMap_(prodHeaders);

  // 1. 驗證所有品項庫存（鎖定中，杜絕超賣）
  const validatedItems = [];
  let subtotal = 0;
  for (let i = 0; i < itemsReq.length; i++) {
    const req = itemsReq[i];
    const qty = Math.floor(Number(req.qty || 0));
    if (qty <= 0) continue;

    let rowIndex = -1;
    for (let r = 1; r < prodData.length; r++) {
      if (String(prodData[r][colIdx.product_id]) === String(req.productId)) {
        rowIndex = r;
        break;
      }
    }
    if (rowIndex === -1) throw new Error('找不到商品：' + req.productId);

    const stock = Number(prodData[rowIndex][colIdx.stock] || 0);
    const name = String(prodData[rowIndex][colIdx.name]);
    const price = Number(prodData[rowIndex][colIdx.price] || 0);
    const unit = String(prodData[rowIndex][colIdx.unit] || '箱');

    if (qty > stock) {
      throw new Error(`「${name}」目前僅剩 ${stock} ${unit}，無法訂購 ${qty} ${unit}，請重新調整數量`);
    }

    validatedItems.push({ rowIndex, productId: req.productId, name, qty, price, unit, nextStock: stock - qty });
    subtotal += qty * price;
  }

  if (validatedItems.length === 0) throw new Error('訂購數量不可為 0');

  // 2. 扣減庫存
  const nowStr = nowIso_();
  validatedItems.forEach(it => {
    prodSheet.getRange(it.rowIndex + 1, colIdx.stock + 1).setValue(it.nextStock);
    prodSheet.getRange(it.rowIndex + 1, colIdx.updated_at + 1).setValue(nowStr);
  });

  // 3. 計算運費與截單出貨批次（預設 14:00 宅配截單）
  const shipRule = getShippingRule_(cfg, shippingType);
  const shippingFee = (shipRule.fee > 0 && (shipRule.freeThreshold <= 0 || subtotal < shipRule.freeThreshold))
    ? shipRule.fee
    : 0;
  const total = subtotal + shippingFee;
  const shipSchedule = calcShipSchedule_(cfg, shippingType);

  const orderSheet = ss.getSheetByName(SHEET_NAMES.ORDERS);
  const seq = String(orderSheet.getLastRow()).padStart(3, '0');
  const dateCompact = Utilities.formatDate(new Date(), TIMEZONE, 'MMdd');
  const orderId = `FM-${dateCompact}-${seq}`;

  const cleanItems = validatedItems.map(it => ({
    productId: it.productId, name: it.name, qty: it.qty, price: it.price, unit: it.unit
  }));

  orderSheet.appendRow([
    orderId,
    nowDisplay_(),
    shipSchedule.shipDate,
    shipSchedule.label,
    customerName,
    toSheetText_(phone),
    lineUserId,
    JSON.stringify(cleanItems),
    shippingType,
    shipRule.label,
    address,
    paymentMethod,
    toSheetText_(last5),
    paymentMethod === 'cash' ? 'TRUE' : 'FALSE',
    subtotal,
    shippingFee,
    total,
    'pending',
    note,
    nowStr,
    ''
  ]);

  const itemsText = cleanItems.map(i => `${i.name} × ${i.qty}`).join('、');
  const payText = paymentMethod === 'cash'
    ? `付款方式：自取／貨到付現（NT$${total}）`
    : last5
      ? `已收到您的轉帳後五碼 ${last5}，確認入帳後將安排鮮採裝箱！`
      : `請匯款 NT$${total} 至 ${cfg.BANK_NAME || ''} ${cfg.BANK_ACCOUNT || ''}，轉帳後於 LINE 回覆後五碼即可。`;

  const lineMsg = `【${cfg.SHOP_NAME || '峰之莊園'}｜訂單確認 ${orderId}】\n${customerName} 您好！\n訂購品項：${itemsText}\n配送方式：${shipRule.label}\n預計批次：${shipSchedule.label}\n總金額：NT$${total}\n${payText}`;

  sendOrLogLineMessage_(cfg, 'order', `${customerName}（${phone}）`, lineUserId, lineMsg);

  return {
    ok: true,
    order: {
      id: orderId,
      shipDate: shipSchedule.shipDate,
      shipBatchLabel: shipSchedule.label,
      subtotal,
      shippingFee,
      total,
      itemsText,
      linePreview: lineMsg
    }
  };
}

function handleJoinWaitlist_(payload) {
  const cfg = getConfigMap_();
  const productId = String(payload.productId || '').trim();
  const name = String(payload.name || '').trim();
  const phone = formatTaiwanPhone_(payload.phone);
  const qty = Math.max(1, Math.floor(Number(payload.qty || 1)));
  const lineUserId = String(payload.lineUserId || '').trim();

  if (!productId || !name || !phone) throw new Error('請填寫稱呼與手機號碼');

  const products = readTable_(SHEET_NAMES.PRODUCTS);
  const prod = products.find(p => String(p.product_id) === productId);
  const productName = prod ? prod.name : productId;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const wlSheet = ss.getSheetByName(SHEET_NAMES.WAITLIST);
  const wlId = 'WL-' + Date.now();
  wlSheet.appendRow([wlId, nowDisplay_(), productId, productName, name, toSheetText_(phone), lineUserId, qty, 'FALSE', '']);

  const msg = `【${cfg.SHOP_NAME || '峰之莊園'}｜開採通知已登記】\n感謝登記「${productName}」× ${qty}，下次採收補貨上架時將第一時間通知您！`;
  sendOrLogLineMessage_(cfg, 'waitlist', `${name}（${phone}）`, lineUserId, msg);

  return { ok: true, waitlistId: wlId };
}

/**
 * 爸爸端：依日期單日 ± 差額原子更新
 * payload.targets: { [productId]: newTodayQty }
 */
function handleAdjustDailyHarvest_(payload) {
  const cfg = getConfigMap_();
  const targets = payload.targets || {};
  const todayKey = getDateKey_(0);
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const prodSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  const prodData = prodSheet.getDataRange().getValues();
  const pCol = indexMap_(prodData[0]);

  const dhSheet = ss.getSheetByName(SHEET_NAMES.DAILY_HARVEST);
  const dhData = dhSheet.getDataRange().getValues();
  const dhCol = indexMap_(dhData[0]);

  // 讀取今日已儲存數
  const savedTodayMap = {};
  const savedRowMap = {};
  for (let r = 1; r < dhData.length; r++) {
    if (normalizeDateCell_(dhData[r][dhCol.harvest_date]) === todayKey) {
      const pid = String(dhData[r][dhCol.product_id]);
      savedTodayMap[pid] = Number(dhData[r][dhCol.reported_qty] || 0);
      savedRowMap[pid] = r + 1;
    }
  }

  const deltas = [];
  const restockedIds = [];
  let hasPositiveAdd = false;

  // 第一階段：全部驗證（不可下修到讓網站庫存變負數）
  const updates = [];
  for (let r = 1; r < prodData.length; r++) {
    const pid = String(prodData[r][pCol.product_id]);
    if (typeof targets[pid] !== 'number') continue;

    const newToday = Math.max(0, Math.floor(targets[pid]));
    const oldToday = Number(savedTodayMap[pid] || 0);
    const diff = newToday - oldToday;
    if (diff === 0) continue;

    const curStock = Number(prodData[r][pCol.stock] || 0);
    const name = String(prodData[r][pCol.name]);
    const unit = String(prodData[r][pCol.unit] || '箱');

    if (diff < 0 && curStock + diff < 0) {
      throw new Error(`「${name}」已有客人下單，無法下修這麼多（目前網站僅剩 ${curStock} ${unit}）`);
    }

    updates.push({ rowNum: r + 1, pid, name, unit, curStock, nextStock: curStock + diff, newToday, diff });
  }

  if (updates.length === 0) {
    return { ok: true, changed: false, message: '無數量變動' };
  }

  // 第二階段：原子寫入 products 與 daily_harvest
  const nowStr = nowIso_();
  updates.forEach(u => {
    if (u.curStock === 0 && u.diff > 0) restockedIds.push(u.pid);
    if (u.diff > 0) hasPositiveAdd = true;

    prodSheet.getRange(u.rowNum, pCol.stock + 1).setValue(u.nextStock);
    prodSheet.getRange(u.rowNum, pCol.updated_at + 1).setValue(nowStr);

    if (savedRowMap[u.pid]) {
      dhSheet.getRange(savedRowMap[u.pid], dhCol.reported_qty + 1).setValue(u.newToday);
      dhSheet.getRange(savedRowMap[u.pid], dhCol.updated_at + 1).setValue(nowStr);
    } else {
      dhSheet.appendRow([todayKey, u.pid, u.newToday, nowStr]);
    }

    deltas.push({ productId: u.pid, name: u.name, delta: u.diff, unit: u.unit, newToday: u.newToday });
  });

  const summary = deltas.map(d => `${d.name} ${d.delta > 0 ? '+' + d.delta : d.delta} ${d.unit}（今日累計 ${d.newToday}）`).join('、');
  const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY_LOGS);
  const invLogId = 'HL-' + Date.now();
  const timeOnly = Utilities.formatDate(new Date(), TIMEZONE, 'HH:mm');
  invSheet.appendRow([invLogId, todayKey, timeOnly, Date.now(), 'daily_adjust', summary, JSON.stringify(deltas), 'FALSE']);

  setConfigValue_('LAST_HARVEST_UPDATE', `${todayKey.slice(5).replace('-', '/')} ${timeOnly} 已更新`);

  // 補貨通知排隊客
  let notifiedCount = 0;
  if (restockedIds.length > 0) {
    notifiedCount = notifyWaitlistForProducts_(cfg, restockedIds);
  }

  if (hasPositiveAdd) {
    const addedText = deltas.filter(d => d.delta > 0).map(d => `${d.name} +${d.delta} ${d.unit}`).join('、');
    const msg = `【${cfg.SHOP_NAME || '峰之莊園'}｜今日新採上架】峰爸剛在東勢半山腰採收上架：${addedText}！限量供應、立即前往訂購：${cfg.PUBLIC_ORDER_URL || ''}`;
    sendOrLogLineMessage_(cfg, 'harvest', '熟客開採推播', '', msg);
  }

  return { ok: true, changed: true, invLogId, notifiedCount };
}

/**
 * 10 分鐘限時誤按撤銷
 */
function handleRevertHarvestLog_(payload) {
  const invLogId = String(payload.invLogId || '').trim();
  if (!invLogId) throw new Error('缺少紀錄編號');

  const todayKey = getDateKey_(0);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY_LOGS);
  const invData = invSheet.getDataRange().getValues();
  const iCol = indexMap_(invData[0]);

  let targetRow = -1;
  for (let r = 1; r < invData.length; r++) {
    if (String(invData[r][iCol.inv_log_id]) === invLogId) {
      targetRow = r;
      break;
    }
  }
  if (targetRow === -1) throw new Error('找不到該筆異動紀錄');

  const row = invData[targetRow];
  if (String(row[iCol.reverted]).toUpperCase() === 'TRUE') {
    throw new Error('該筆紀錄已經撤銷過');
  }

  const logDate = normalizeDateCell_(row[iCol.harvest_date]);
  const ts = Number(row[iCol.timestamp_ms] || 0);
  if (logDate !== todayKey || (Date.now() - ts) > UNDO_WINDOW_MS) {
    throw new Error('已超過 10 分鐘撤銷時限，請直接用上方 − / + 微調今日數量');
  }

  const mode = String(row[iCol.mode] || '');
  const deltas = safeJsonParse_(row[iCol.deltas_json], []);

  const prodSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  const prodData = prodSheet.getDataRange().getValues();
  const pCol = indexMap_(prodData[0]);

  // 檢查撤銷後庫存不可小於 0
  const prodRows = {};
  for (let r = 1; r < prodData.length; r++) {
    prodRows[String(prodData[r][pCol.product_id])] = r;
  }
  for (let i = 0; i < deltas.length; i++) {
    const d = deltas[i];
    const rIdx = prodRows[d.productId];
    if (rIdx == null) continue;
    const curStock = Number(prodData[rIdx][pCol.stock] || 0);
    if (d.delta > 0 && curStock - d.delta < 0) {
      throw new Error(`「${d.name}」已有客人剛下單，無法整筆撤銷，請改用上方 − 微調`);
    }
  }

  const dhSheet = ss.getSheetByName(SHEET_NAMES.DAILY_HARVEST);
  const dhData = dhSheet.getDataRange().getValues();
  const dhCol = indexMap_(dhData[0]);
  const nowStr = nowIso_();

  deltas.forEach(d => {
    const rIdx = prodRows[d.productId];
    if (rIdx != null) {
      const curStock = Number(prodData[rIdx][pCol.stock] || 0);
      prodSheet.getRange(rIdx + 1, pCol.stock + 1).setValue(Math.max(0, curStock - d.delta));
      prodSheet.getRange(rIdx + 1, pCol.updated_at + 1).setValue(nowStr);
    }
    if (mode === 'daily_adjust') {
      for (let r = 1; r < dhData.length; r++) {
        if (normalizeDateCell_(dhData[r][dhCol.harvest_date]) === todayKey && String(dhData[r][dhCol.product_id]) === String(d.productId)) {
          const curQty = Number(dhData[r][dhCol.reported_qty] || 0);
          dhSheet.getRange(r + 1, dhCol.reported_qty + 1).setValue(Math.max(0, curQty - d.delta));
          dhSheet.getRange(r + 1, dhCol.updated_at + 1).setValue(nowStr);
          break;
        }
      }
    }
  });

  invSheet.getRange(targetRow + 1, iCol.reverted + 1).setValue('TRUE');
  const timeOnly = Utilities.formatDate(new Date(), TIMEZONE, 'HH:mm');
  setConfigValue_('LAST_HARVEST_UPDATE', `${todayKey.slice(5).replace('-', '/')} ${timeOnly} 已撤銷誤按`);

  return { ok: true };
}

function handleDeductStock_(payload) {
  const productId = String(payload.productId || '').trim();
  const mode = payload.mode === 'zero' ? 'zero' : 'one';
  const todayKey = getDateKey_(0);
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const prodSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  const prodData = prodSheet.getDataRange().getValues();
  const pCol = indexMap_(prodData[0]);

  let targetRow = -1;
  for (let r = 1; r < prodData.length; r++) {
    if (String(prodData[r][pCol.product_id]) === productId) {
      targetRow = r;
      break;
    }
  }
  if (targetRow === -1) throw new Error('找不到商品');

  const curStock = Number(prodData[targetRow][pCol.stock] || 0);
  if (curStock <= 0) return { ok: true, stock: 0 };

  const deductQty = mode === 'zero' ? curStock : 1;
  const nextStock = Math.max(0, curStock - deductQty);
  const name = String(prodData[targetRow][pCol.name]);
  const unit = String(prodData[targetRow][pCol.unit] || '箱');

  prodSheet.getRange(targetRow + 1, pCol.stock + 1).setValue(nextStock);
  prodSheet.getRange(targetRow + 1, pCol.updated_at + 1).setValue(nowIso_());

  const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY_LOGS);
  const timeOnly = Utilities.formatDate(new Date(), TIMEZONE, 'HH:mm');
  const summary = mode === 'zero' ? `售完歸零：${name} -${deductQty} ${unit}` : `現場扣數：${name} -1 ${unit}`;
  invSheet.appendRow([
    'HL-' + Date.now(), todayKey, timeOnly, Date.now(), 'deduct', summary,
    JSON.stringify([{ productId, name, delta: -deductQty, unit }]), 'FALSE'
  ]);

  setConfigValue_('LAST_HARVEST_UPDATE', `${todayKey.slice(5).replace('-', '/')} ${timeOnly} 現場扣數`);
  return { ok: true, stock: nextStock };
}

/**
 * 爸爸端：隨市場調整今日品項單價
 * payload.prices: { [productId]: newPrice }
 */
function handleUpdateProductPrices_(payload) {
  const prices = payload.prices || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const prodSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  const prodData = prodSheet.getDataRange().getValues();
  const pCol = indexMap_(prodData[0]);
  const nowStr = nowIso_();
  let updated = 0;

  for (let r = 1; r < prodData.length; r++) {
    const pid = String(prodData[r][pCol.product_id]);
    if (typeof prices[pid] !== 'number') continue;
    const nextPrice = Math.floor(prices[pid]);
    if (nextPrice <= 0) throw new Error('價格必須大於 0');
    const curPrice = Number(prodData[r][pCol.price] || 0);
    if (nextPrice !== curPrice) {
      prodSheet.getRange(r + 1, pCol.price + 1).setValue(nextPrice);
      prodSheet.getRange(r + 1, pCol.updated_at + 1).setValue(nowStr);
      updated++;
    }
  }
  return { ok: true, updated: updated };
}

/**
 * 爸爸端：修改配送資訊（運費、免運門檻、截單小時與配送／自取公告）
 */
function handleUpdateShippingSettings_(payload) {
  const s = payload.shipping || {};
  if (typeof s.ambientFee === 'number' && s.ambientFee >= 0) {
    setConfigValue_('AMBIENT_FEE', String(Math.floor(s.ambientFee)));
  }
  if (typeof s.ambientFree === 'number' && s.ambientFree >= 0) {
    setConfigValue_('AMBIENT_FREE_THRESHOLD', String(Math.floor(s.ambientFree)));
  }
  if (typeof s.chilledFee === 'number' && s.chilledFee >= 0) {
    setConfigValue_('CHILLED_FEE', String(Math.floor(s.chilledFee)));
  }
  if (typeof s.chilledFree === 'number' && s.chilledFree >= 0) {
    setConfigValue_('CHILLED_FREE_THRESHOLD', String(Math.floor(s.chilledFree)));
  }
  if (typeof s.cutoffHour === 'number' && s.cutoffHour >= 0 && s.cutoffHour <= 23) {
    setConfigValue_('CUTOFF_HOUR', String(Math.floor(s.cutoffHour)));
  }
  if (typeof s.shippingNotice === 'string') {
    setConfigValue_('SHIPPING_NOTICE', s.shippingNotice.trim());
  }
  return { ok: true };
}

/**
 * 爸爸端（1A）：順手採臨時限量蔬果快速上架（只需菜名、數量、單位與快速價，詳細文案由管理者在試算表補上）
 */
function handleAddLimitedProduct_(payload) {
  const cfg = getConfigMap_();
  const name = String(payload.name || '').trim();
  const unit = String(payload.unit || '份').trim() || '份';
  const qty = Math.floor(Number(payload.qty || 0));
  const price = Math.floor(Number(payload.price || 0));

  if (!name) throw new Error('請輸入限量蔬果名稱');
  if (!qty || qty < 1) throw new Error('數量須大於等於 1');
  if (!price || price < 10) throw new Error('價格須大於等於 10 元');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const prodSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  const headers = prodSheet.getDataRange().getValues()[0];
  const pCol = indexMap_(headers);
  const nowStr = nowIso_();
  const todayKey = getDateKey_(0);
  const timeOnly = Utilities.formatDate(new Date(), TIMEZONE, 'HH:mm');
  const productId = 'lim-' + Date.now();

  const row = new Array(headers.length).fill('');
  const setCell = (key, val) => {
    if (typeof pCol[key] === 'number') row[pCol[key]] = val;
  };
  setCell('product_id', productId);
  setCell('crop', '限量蔬果');
  setCell('name', name);
  setCell('spec', '');
  setCell('unit', unit);
  setCell('price', price);
  setCell('stock', qty);
  setCell('temp_type', 'chilled');
  setCell('note', '峰爸今早順手採・超少量釋出');
  setCell('active', 'TRUE');
  setCell('updated_at', nowStr);

  prodSheet.appendRow(row);

  const dhSheet = ss.getSheetByName(SHEET_NAMES.DAILY_HARVEST);
  dhSheet.appendRow([todayKey, productId, qty, nowStr]);

  const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY_LOGS);
  const summary = `限量上架：${name} +${qty} ${unit}（NT$${price}）`;
  invSheet.appendRow([
    'HL-' + Date.now(), todayKey, timeOnly, Date.now(), 'limited_add', summary,
    JSON.stringify([{ productId, name, delta: qty, unit }]), 'FALSE'
  ]);

  setConfigValue_('LAST_HARVEST_UPDATE', `${todayKey.slice(5).replace('-', '/')} ${timeOnly} 限量上架`);

  // 若已綁定管理者 LINE User ID，主動通知管理者可至試算表 products 分頁補照片與商品介紹
  const adminUids = (cfg.ADMIN_LINE_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (adminUids.length > 0) {
    const msg = `【${cfg.SHOP_NAME || '峰之莊園'}｜限量蔬果上架提醒】\n峰爸剛在限量蔬果區上架「${name}」${qty} ${unit}（NT$${price}），有空可至試算表 products 分頁補照片與商品介紹！`;
    adminUids.forEach(uid => {
      sendLinePush_(cfg, uid, 'limited_add', name, msg);
    });
  }

  return { ok: true, productId: productId, name: name };
}

/**
 * 爸爸端：下架不再販售的臨時限量蔬果（僅限 crop === '限量蔬果'，防止誤下架主力品項）
 */
function handleArchiveLimitedProduct_(payload) {
  const productId = String(payload.productId || '').trim();
  if (!productId) throw new Error('缺少商品編號');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const prodSheet = ss.getSheetByName(SHEET_NAMES.PRODUCTS);
  const prodData = prodSheet.getDataRange().getValues();
  const pCol = indexMap_(prodData[0]);

  for (let r = 1; r < prodData.length; r++) {
    if (String(prodData[r][pCol.product_id]) === productId) {
      if (String(prodData[r][pCol.crop]) !== '限量蔬果') {
        throw new Error('僅限下架「限量蔬果」品項，主力品項請用現場歸零');
      }
      prodSheet.getRange(r + 1, pCol.active + 1).setValue('FALSE');
      prodSheet.getRange(r + 1, pCol.updated_at + 1).setValue(nowIso_());
      return { ok: true };
    }
  }
  throw new Error('找不到該限量蔬果品項');
}

function handleUpdateOrderStatus_(payload) {
  const cfg = getConfigMap_();
  const orderId = String(payload.orderId || '').trim();
  const nextStatus = payload.status === 'shipped' ? 'shipped' : 'packed';
  const trackingInfo = String(payload.trackingInfo || '').trim();

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.ORDERS);
  const data = sheet.getDataRange().getValues();
  const col = indexMap_(data[0]);

  for (let r = 1; r < data.length; r++) {
    if (String(data[r][col.order_id]) === orderId) {
      sheet.getRange(r + 1, col.status + 1).setValue(nextStatus);
      sheet.getRange(r + 1, col.updated_at + 1).setValue(nowIso_());
      if (trackingInfo && typeof col.tracking_info === 'number') {
        sheet.getRange(r + 1, col.tracking_info + 1).setValue(trackingInfo);
      }

      if (nextStatus === 'shipped') {
        const customerName = String(data[r][col.customer_name]);
        const phone = formatTaiwanPhone_(data[r][col.phone]);
        const lineUserId = String(data[r][col.line_user_id] || '');
        const shippingType = String(data[r][col.shipping_type]);
        const finalTracking = trackingInfo || (typeof col.tracking_info === 'number' ? String(data[r][col.tracking_info] || '').trim() : '');
        const actionDesc = shippingType === 'pickup' ? '備妥待取／安排親送' : '裝箱完成並交付物流寄出';
        const trackingLine = finalTracking ? `\n配送資訊／單號：${finalTracking}` : '';
        const msg = `【${cfg.SHOP_NAME || '峰之莊園'}｜出貨通知 ${orderId}】\n${customerName} 您好！您的東勢新鮮農產已${actionDesc}${trackingLine}\n請留意收件與新鮮品嚐！`;
        sendOrLogLineMessage_(cfg, 'shipped', `${customerName}（${phone}）`, lineUserId, msg);
      }
      return { ok: true };
    }
  }
  throw new Error('找不到訂單：' + orderId);
}

function handleVerifyPayment_(payload) {
  const cfg = getConfigMap_();
  const orderId = String(payload.orderId || '').trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.ORDERS);
  const data = sheet.getDataRange().getValues();
  const col = indexMap_(data[0]);

  for (let r = 1; r < data.length; r++) {
    if (String(data[r][col.order_id]) === orderId) {
      sheet.getRange(r + 1, col.payment_verified + 1).setValue('TRUE');
      sheet.getRange(r + 1, col.updated_at + 1).setValue(nowIso_());

      const customerName = String(data[r][col.customer_name]);
      const phone = formatTaiwanPhone_(data[r][col.phone]);
      const lineUserId = String(data[r][col.line_user_id] || '');
      const total = Number(data[r][col.total] || 0);
      const msg = `【${cfg.SHOP_NAME || '峰之莊園'}｜收款確認 ${orderId}】\n已確認收到您的款項 NT$${total}，峰爸將依序為您鮮採裝箱！`;
      sendOrLogLineMessage_(cfg, 'payment', `${customerName}（${phone}）`, lineUserId, msg);
      return { ok: true };
    }
  }
  throw new Error('找不到訂單：' + orderId);
}

// ==================== LINE Messaging API 與工具函式 ====================

function notifyWaitlistForProducts_(cfg, productIds) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.WAITLIST);
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return 0;
  const col = indexMap_(data[0]);

  let count = 0;
  const nowStr = nowIso_();
  for (let r = 1; r < data.length; r++) {
    const pid = String(data[r][col.product_id]);
    const notified = String(data[r][col.notified]).toUpperCase() === 'TRUE';
    if (!notified && productIds.indexOf(pid) !== -1) {
      sheet.getRange(r + 1, col.notified + 1).setValue('TRUE');
      sheet.getRange(r + 1, col.notified_at + 1).setValue(nowStr);
      const name = String(data[r][col.customer_name]);
      const phone = formatTaiwanPhone_(data[r][col.phone]);
      const uid = String(data[r][col.line_user_id] || '');
      const pname = String(data[r][col.product_name]);
      const msg = `【${cfg.SHOP_NAME || '峰之莊園'}｜補貨優先通知】\n${name} 您好！您登記的「${pname}」剛採收上架囉！請直接前往下單：${cfg.PUBLIC_ORDER_URL || ''}`;
      sendOrLogLineMessage_(cfg, 'waitlist', `${name}（${phone}）`, uid, msg);
      count++;
    }
  }
  return count;
}

function sendOrLogLineMessage_(cfg, type, target, lineUserId, content) {
  const token = cfg.LINE_CHANNEL_ACCESS_TOKEN || '';
  const dryRun = String(cfg.LINE_DRY_RUN || 'TRUE').toUpperCase() !== 'FALSE';
  let status = 'DRY_RUN';

  if (!dryRun && token && lineUserId) {
    try {
      const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + token },
        payload: JSON.stringify({
          to: lineUserId,
          messages: [{ type: 'text', text: content }]
        }),
        muteHttpExceptions: true
      });
      status = res.getResponseCode() === 200 ? 'SENT' : 'HTTP_' + res.getResponseCode();
    } catch (e) {
      status = 'ERROR';
    }
  } else if (!dryRun && !lineUserId) {
    status = 'NO_LINE_UID';
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.LINE_LOGS);
  sheet.appendRow(['LOG-' + Date.now(), nowDisplay_(), type, target, lineUserId || '', content, status]);
}

/**
 * LINE Official Account Webhook 接收端（使用免費 Reply API，不扣每月推播額度）
 * 支援關鍵字：
 * 1. 「綁定」或「我的ID」→ 自動回覆 LINE User ID（供填入試算表 DAD_LINE_USER_IDS / ADMIN_LINE_USER_IDS）
 * 2. 「現貨」/「訂購」/「百香果」/「四季豆」→ 即時回覆今日現貨與公開訂購連結
 * 3. 純 5 位數字（例：48219）→ 記錄匯款後五碼回報至 line_logs 並回覆確認
 */
function handleLineWebhook_(events, existingCfg) {
  const cfg = existingCfg || getConfigMap_();
  const token = cfg.LINE_CHANNEL_ACCESS_TOKEN || '';
  const pubUrl = cfg.PUBLIC_ORDER_URL || '';

  events.slice(0, 20).forEach(ev => {
    if (!ev || ev.type !== 'message' || !ev.message || ev.message.type !== 'text') return;
    const text = String(ev.message.text || '').trim().slice(0, 500);
    const userId = String((ev.source && ev.source.userId) || '').trim().slice(0, 64);
    const replyToken = ev.replyToken || '';
    if (!replyToken) return;

    let replyText = '';
    if (/^(綁定|我的id|我的ID|id|ID|管理|工作台)$/.test(text)) {
      const isAdmin = hasRoleAccess_(cfg, 'admin', '', userId);
      const isDad = hasRoleAccess_(cfg, 'dad', '', userId);
      const roleHint = isAdmin
        ? '目前身分：管理者（已綁定）'
        : isDad
          ? '目前身分：峰爸果園端（已綁定）'
          : '目前尚未綁定角色，請將下方 User ID 貼到試算表 config 分頁的 DAD_LINE_USER_IDS 或 ADMIN_LINE_USER_IDS：';
      const dadLink = pubUrl ? `${pubUrl}${pubUrl.indexOf('?') === -1 ? '?' : '&'}mode=dad` : '';
      const adminLink = pubUrl ? `${pubUrl}${pubUrl.indexOf('?') === -1 ? '?' : '&'}mode=admin` : '';
      replyText = `【峰之莊園｜帳號綁定資訊】\n${roleHint}\n${userId}`;
      if (isDad && dadLink) replyText += `\n\n🌿 峰爸操作端：${dadLink}`;
      if (isAdmin && adminLink) replyText += `\n🔧 管理者對帳：${adminLink}`;
    } else if (/(現貨|訂購|購買|怎麼買|百香果|四季豆|價格|多少錢)/.test(text)) {
      const prods = readTable_(SHEET_NAMES.PRODUCTS)
        .filter(p => String(p.active).toUpperCase() !== 'FALSE' && Number(p.stock || 0) > 0);
      const lines = prods.map(p => `• ${p.name}：NT$${p.price}（剩 ${p.stock} ${p.unit}）`);
      replyText = lines.length > 0
        ? `【${cfg.SHOP_NAME || '峰之莊園'}｜今日現貨】\n${lines.join('\n')}\n\n👉 線上直接下單：\n${pubUrl || '（公開網址建置中）'}`
        : `【${cfg.SHOP_NAME || '峰之莊園'}】\n本批現貨已完售，歡迎點下方網址登記「下一批開採通知」，下次熟果採收第一時間通知您：\n${pubUrl || ''}`;
    } else if (/^\d{5}$/.test(text)) {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      ss.getSheetByName(SHEET_NAMES.LINE_LOGS).appendRow([
        'LOG-' + Date.now(), nowDisplay_(), 'transfer_report', 'LINE 後五碼回報', userId, `客人回報匯款後五碼：${text}`, 'RECEIVED'
      ]);
      replyText = `已收到您回報的匯款帳號後五碼「${text}」！管理者核對入帳後將透過 LINE 通知您，謝謝支持峰爸的草生果園。`;
    }

    if (replyText && token) {
      replyLineMessage_(token, replyToken, replyText);
    }
  });

  return { ok: true };
}

function replyLineMessage_(token, replyToken, text) {
  try {
    UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({
        replyToken: replyToken,
        messages: [{ type: 'text', text: text }]
      }),
      muteHttpExceptions: true
    });
  } catch (_) {}
}

function calcShipSchedule_(cfg, shippingType) {
  const today = getDateKey_(0);
  const tomorrow = getDateKey_(1);
  if (shippingType === 'pickup') {
    return { shipDate: today, label: `${today.slice(5).replace('-', '/')} 自取／親送` };
  }
  const cutoffHour = Number(cfg.CUTOFF_HOUR || 14);
  const cutoffMin = Number(cfg.CUTOFF_MINUTE || 0);
  const now = new Date();
  const curH = Number(Utilities.formatDate(now, TIMEZONE, 'H'));
  const curM = Number(Utilities.formatDate(now, TIMEZONE, 'm'));
  const pastCutoff = (curH > cutoffHour) || (curH === cutoffHour && curM >= cutoffMin);
  const hhmm = `${String(cutoffHour).padStart(2, '0')}:${String(cutoffMin).padStart(2, '0')}`;
  if (pastCutoff) {
    return { shipDate: tomorrow, label: `明日出貨（${tomorrow.slice(5).replace('-', '/')}，已逾 ${hhmm} 截單）`, pastCutoff: true };
  }
  return { shipDate: today, label: `今日出貨（${today.slice(5).replace('-', '/')}，${hhmm} 前截單）`, pastCutoff: false };
}

function getShippingRule_(cfg, type) {
  if (type === 'chilled') {
    return { label: '冷藏宅配（保鮮推薦）', fee: Number(cfg.CHILLED_FEE || 180), freeThreshold: Number(cfg.CHILLED_FREE_THRESHOLD || 2000) };
  }
  if (type === 'pickup') {
    return { label: '東勢現場自取 / 鄰近親送', fee: 0, freeThreshold: 0 };
  }
  return { label: '常溫宅配（黑貓 / 郵局）', fee: Number(cfg.AMBIENT_FEE || 130), freeThreshold: Number(cfg.AMBIENT_FREE_THRESHOLD || 1500) };
}

function readTable_(sheetName) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(h => String(h).trim());
  const rows = [];
  for (let r = 1; r < values.length; r++) {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = values[r][i]; });
    rows.push(obj);
  }
  return rows;
}

function setConfigValue_(key, value) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.CONFIG);
  const data = sheet.getDataRange().getValues();
  for (let r = 1; r < data.length; r++) {
    if (String(data[r][0]).trim() === key) {
      sheet.getRange(r + 1, 2).setValue(value);
      return;
    }
  }
  sheet.appendRow([key, value, '']);
}

function indexMap_(headers) {
  const m = {};
  headers.forEach((h, i) => { m[String(h).trim()] = i; });
  return m;
}

function getDateKey_(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
}

function normalizeDateCell_(val) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, TIMEZONE, 'yyyy-MM-dd');
  }
  return String(val || '').trim().slice(0, 10);
}

function nowIso_() {
  return Utilities.formatDate(new Date(), TIMEZONE, "yyyy-MM-dd'T'HH:mm:ss+08:00");
}

function nowDisplay_() {
  return Utilities.formatDate(new Date(), TIMEZONE, 'MM/dd HH:mm');
}

function safeJsonParse_(str, fallback) {
  try { return JSON.parse(str); } catch (_) { return fallback; }
}

/**
 * 自動把 Google Drive 圖片分享網址（/file/d/<ID>/view）轉為可直接於網頁 <img> 顯示的縮圖網址
 */
function normalizeImageUrl_(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  const m = url.match(/drive\.google\.com\/file\/d\/([^/]+)/i) || url.match(/[?&]id=([^&]+)/i);
  if (m && url.indexOf('drive.google.com') !== -1) {
    return 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w1000';
  }
  return url;
}

/**
 * 台灣 10 碼手機／市話防吞 0 格式化：
 * 若試算表曾將 09xxxxxxxx 轉存為 9 碼數字 9xxxxxxxx，自動補回開頭 0；寫入時以純文字保護。
 */
function formatTaiwanPhone_(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).replace(/^'+/, '').trim();
  if (!s) return '';
  if (/^9\d{8}$/.test(s)) return '0' + s;
  return s;
}

function formatLast5_(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).replace(/^'+/, '').trim();
  if (!s) return '';
  if (/^\d{1,5}$/.test(s)) return s.padStart(5, '0');
  return s;
}

function toSheetText_(val) {
  const s = String(val === null || val === undefined ? '' : val).replace(/^'+/, '').trim();
  return s ? "'" + s : '';
}


