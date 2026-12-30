(() => {
  'use strict';

  const CONFIG = window.FENG_MANOR_CONFIG || {};
  const API_URL = String(CONFIG.GAS_API_URL || '').trim();
  const LIFF_ID = String(CONFIG.LIFF_ID || '').trim();
  const IS_DEMO = !API_URL;
  const UNDO_WINDOW_MS = 10 * 60 * 1000;
  const DEMO_STORAGE_KEY = 'feng_manor_prod_demo_v1';

  const urlParams = new URLSearchParams(window.location.search);
  let activeMode = urlParams.get('mode') || 'customer';
  const accessKey = urlParams.get('key') || '';
  if (accessKey && window.history && typeof window.history.replaceState === 'function') {
    const cleanParams = new URLSearchParams(window.location.search);
    cleanParams.delete('key');
    const cleanSearch = cleanParams.toString();
    const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash || ''}`;
    window.history.replaceState(null, '', cleanUrl);
  }
  let lineUserId = '';
  let lineIdToken = '';
  let lineDisplayName = '';

  let data = null;
  let busy = false;
  let cart = {};
  let cropFilter = '全部';
  let customerShipping = 'ambient';
  let customerPayment = 'transfer';
  let customerForm = {
    name: '',
    phone: '',
    address: '',
    last5: '',
    note: ''
  };
  let customerFormErrors = {};
  let customerFormServerError = '';
  let dadTodayDraft = {};
  let dadPriceDraft = {};
  let dadPriceInputText = {};
  let orderTrackingDraft = {};
  let dadTab = 'harvest';          // 'harvest' | 'orders' | 'settings'
  let dadOrderSubTab = 'pending';  // 'pending' | 'shipped'
  let dadConfirmDeduct = null;     // { productId, mode: 'one' | 'zero' }
  let showHarvestHistory = false;
  let showLimitedAddPanel = false;
  let dadLimitedDraft = { name: '', qty: 3, unit: '把', price: 80, priceText: '80' };
  let dadConfirmArchive = null;    // productId
  let catStripScrollLeft = 0;

  // ==================== 日期與工具 ====================
  function getDateKey(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatDateLabel(dateKey) {
    if (!dateKey) return '';
    const todayKey = (data && data.todayKey) || getDateKey(0);
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const wk = ['日', '一', '二', '三', '四', '五', '六'][dt.getDay()];
    return `${m}/${String(d).padStart(2, '0')} 週${wk}${dateKey === todayKey ? '（今日）' : ''}`;
  }

  function formatNT(n) {
    return `NT$ ${Number(n || 0).toLocaleString('zh-TW')}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // 台灣手機 10 碼防掉前導 0（相容 Google 試算表舊數字格式 9xxxxxxxx 自動補回 09xxxxxxxx）
  function formatDisplayPhone(raw) {
    let s = String(raw ?? '').trim().replace(/^'+/, '');
    if (!s) return '';
    const digits = s.replace(/[\s\-()（）]/g, '');
    if (/^9\d{8}$/.test(digits)) {
      return s.startsWith('9') ? `0${s}` : `0${digits}`;
    }
    if (/^09\d{8}$/.test(digits)) {
      return s;
    }
    return s;
  }

  function formatLast5Display(raw) {
    const s = String(raw ?? '').trim().replace(/^'+/, '');
    if (!s) return '';
    if (/^\d{1,5}$/.test(s)) return s.padStart(5, '0');
    return s;
  }

  function syncStorefrontLayout(w, h) {
    const svgEl = document.getElementById('r3-storefront-svg');
    const boardEl = document.getElementById('r3-left-signboard');
    const lanternEl = document.getElementById('r3-right-lantern');
    if (!svgEl || !w || !h) return;

    const rect = svgEl.getBoundingClientRect();
    const svgElW = rect.width > 0 ? rect.width : Math.min(w, 700);
    const svgElH = rect.height > 0 ? rect.height : h;
    const ratio = svgElW / svgElH;

    // 1. 修長手機自動擴展 viewBox 高度，保護至少 670 SVG 單位水平可視寬度（防左右木牌、燈籠與農夫被夾扁）
    const MIN_VIS_W = 670;
    let vbH = 1200;
    if (1200 * ratio < MIN_VIS_W) {
      vbH = Math.min(1520, MIN_VIS_W / ratio);
    }
    const vbY = (1200 - vbH) * 0.48;
    svgEl.setAttribute('viewBox', `0 ${vbY.toFixed(1)} 900 ${vbH.toFixed(1)}`);

    // 2. 反算鐵窗花內緣（69/900 與 831/900）與 SVG 畫布邊界在 SVG 座標系中的安全範圍
    const svgScale = Math.max(svgElW / 900, svgElH / vbH);
    const ironLeftPx = w * (69 / 900);
    const ironRightPx = w * (831 / 900);
    const svgLeftPx = (w - svgElW) / 2;
    const svgRightPx = svgLeftPx + svgElW;

    const leftBoundPx = Math.max(svgLeftPx, ironLeftPx);
    const rightBoundPx = Math.min(svgRightPx, ironRightPx);

    const leftBoundSvg = 450 + (leftBoundPx - w / 2) / svgScale;
    const rightBoundSvg = 450 + (rightBoundPx - w / 2) / svgScale;

    // 實體螢幕像素淨空：距鐵窗至少 8px、距中央門框（x=280 / 620）至少 7px
    const padIronSvg = 8 / svgScale;
    const padDoorSvg = 7 / svgScale;

    // 3. 左側直排木牌（含陰影寬 101 × 高 224）：自動置中並依可用走廊等比縮放
    if (boardEl) {
      const BOARD_W = 101;
      const BOARD_H = 224;
      const lSafeL = leftBoundSvg + padIronSvg;
      const lSafeR = 280 - padDoorSvg;
      const lAvail = Math.max(24, lSafeR - lSafeL);
      const bScale = Math.min(1, lAvail / BOARD_W);
      const bScaledW = BOARD_W * bScale;
      const bScaledH = BOARD_H * bScale;

      const lCenterX = (lSafeL + lSafeR) / 2;
      const desiredBX = lCenterX - bScaledW / 2;
      let bX;
      if (lAvail > BOARD_W + 70) {
        const maxDesktopLeft = 280 - 46 - bScaledW;
        bX = Math.min(lSafeR - bScaledW, Math.max(lSafeL, Math.min(maxDesktopLeft, Math.max(148, desiredBX))));
      } else {
        bX = Math.min(lSafeR - bScaledW, Math.max(lSafeL, desiredBX));
      }
      const bY = 442 + (BOARD_H - bScaledH) * 0.25;
      boardEl.setAttribute('transform', `translate(${bX.toFixed(1)} ${bY.toFixed(1)}) scale(${bScale.toFixed(3)})`);
    }

    // 4. 右側紙燈籠（多邊形 x=10..94 寬 84、中線 52、吊繩頂端 y=-64 釘於遮雨棚下緣 y=382）
    if (lanternEl) {
      const LANTERN_W = 84;
      const rSafeL = 620 + padDoorSvg;
      const rSafeR = rightBoundSvg - padIronSvg;
      const rAvail = Math.max(24, rSafeR - rSafeL);
      const lScale = Math.min(1, rAvail / LANTERN_W);
      const lScaledW = LANTERN_W * lScale;
      const rCenterX = (rSafeL + rSafeR) / 2;
      const targetCenterX = rAvail > LANTERN_W + 70
        ? Math.min(rSafeR - lScaledW / 2, Math.max(rSafeL + lScaledW / 2, 688))
        : rCenterX;
      const lX = targetCenterX - 52 * lScale;
      const lY = 382 + 64 * lScale;
      lanternEl.setAttribute('transform', `translate(${lX.toFixed(1)} ${lY.toFixed(1)}) scale(${lScale.toFixed(3)})`);
    }
  }

  // 自動偵測裝置螢幕比例與動態視窗高度（支援短手機、橫向手機、平板與寬螢幕）
  let viewportRaf = 0;
  function syncViewportMetrics() {
    const vv = window.visualViewport;
    const w = Math.round(vv ? vv.width : window.innerWidth);
    const h = Math.round(vv ? vv.height : window.innerHeight);
    if (h > 0) {
      document.documentElement.style.setProperty('--app-h', `${h}px`);
    }
    let bucket = 'mobile';
    if (w > h && h <= 540) bucket = 'landscape';
    else if (h <= 680 && w < 900) bucket = 'compact';
    else if (w >= 1180) bucket = 'wide';
    else if (w >= 900) bucket = 'desktop';
    else if (w >= 640) bucket = 'tablet';
    document.documentElement.dataset.viewport = bucket;
    syncStorefrontLayout(w, h);
  }

  function initViewportWatcher() {
    syncViewportMetrics();
    const schedule = () => {
      if (viewportRaf) return;
      viewportRaf = requestAnimationFrame(() => {
        viewportRaf = 0;
        syncViewportMetrics();
      });
    };
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('orientationchange', schedule, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', schedule, { passive: true });
    }
  }

  // 商店標題自動優雅分行（如「峰之莊園《百香果、四季豆自產自銷》」分為兩行，手機不生硬斷字）
  function renderShopTitleHtml(rawName) {
    const text = String(rawName || '峰之莊園').trim();
    const bookMatch = text.match(/^([^《（|｜]+?)\s*(《.+》|（.+）)$/);
    if (bookMatch) {
      return `<span class="shop-title-main">${escapeHtml(bookMatch[1].trim())}</span><span class="shop-title-sub">${escapeHtml(bookMatch[2].trim())}</span>`;
    }
    const pipeMatch = text.match(/^([^|｜]+?)[|｜]\s*(.+)$/);
    if (pipeMatch) {
      return `<span class="shop-title-main">${escapeHtml(pipeMatch[1].trim())}</span><span class="shop-title-sub">${escapeHtml(pipeMatch[2].trim())}</span>`;
    }
    return `<span class="shop-title-main">${escapeHtml(text)}</span>`;
  }

  // 訂購表單欄位驗證（保留原本已填資料，逐欄標記錯誤訊息）
  function validateCustomerForm(cartInfo) {
    const errors = {};
    const name = String(customerForm.name || '').trim();
    const phoneRaw = String(customerForm.phone || '').trim();
    const phoneDigits = phoneRaw.replace(/[\s\-()（）]/g, '');
    const address = String(customerForm.address || '').trim();
    const last5 = String(customerForm.last5 || '').trim();

    if (!name) {
      errors.name = '請填寫收件人姓名';
    } else if (name.length < 2) {
      errors.name = '收件人姓名請至少輸入 2 個字';
    }

    if (!phoneRaw) {
      errors.phone = '請填寫聯絡手機或市話號碼';
    } else if (!/^(09\d{8}|0[2-8]\d{7,8})$/.test(phoneDigits)) {
      errors.phone = '號碼格式不正確，請輸入 10 碼手機（例：0912-345-678）或含區碼市話';
    }

    if (!address) {
      errors.address = customerShipping === 'pickup'
        ? '請填寫預計自取時間或鄰近親送地點'
        : '請填寫完整宅配收件地址';
    } else if (customerShipping !== 'pickup' && address.length < 6) {
      errors.address = '宅配地址過短，請填寫完整縣市、區、路與門牌號碼';
    } else if (customerShipping === 'pickup' && address.length < 2) {
      errors.address = '請填寫明確的自取時段或地點（例如：下午 4 點果園自取）';
    }

    if (customerPayment === 'transfer' && last5 && !/^\d{5}$/.test(last5)) {
      errors.last5 = '轉帳後五碼須為剛好 5 位數字（若尚未轉帳可先留空）';
    }

    const fieldOrder = [
      { key: 'name', id: 'cust-name' },
      { key: 'phone', id: 'cust-phone' },
      { key: 'address', id: 'cust-address' },
      { key: 'last5', id: 'cust-last5' }
    ];
    const firstHit = fieldOrder.find(f => errors[f.key]);
    return {
      valid: Object.keys(errors).length === 0 && cartInfo.totalQty > 0,
      errors,
      firstFieldId: firstHit ? firstHit.id : null
    };
  }


  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(window.__fmToast);
    window.__fmToast = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function execCommandCopy(text) {
    const prevActive = document.activeElement;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('aria-hidden', 'true');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.width = '2em';
    ta.style.height = '2em';
    ta.style.padding = '0';
    ta.style.border = '0';
    ta.style.opacity = '0.01';
    ta.style.fontSize = '16px';
    document.body.appendChild(ta);
    let ok = false;
    try {
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, text.length);
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    } finally {
      document.body.removeChild(ta);
      if (prevActive && typeof prevActive.focus === 'function') {
        try { prevActive.focus({ preventScroll: true }); } catch (_) {}
      }
    }
    return ok;
  }

  function openCopyFallbackModal(text) {
    const modal = document.getElementById('copy-fallback-modal');
    const inp = document.getElementById('copy-fallback-input');
    if (!modal || !inp) return;
    inp.value = text;
    modal.classList.remove('hidden');
    setTimeout(() => {
      inp.focus();
      inp.select();
      inp.setSelectionRange(0, text.length);
    }, 20);
  }

  async function copyTextReliably(text, successMsg) {
    let copied = execCommandCopy(text);
    if (!copied && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (_) {
        copied = false;
      }
    }
    if (copied) {
      showToast(successMsg);
    } else {
      openCopyFallbackModal(text);
    }
    return copied;
  }

  function calcLocalShipSchedule(cutoffHour = 14, cutoffMinute = 0, shippingType = 'ambient') {
    const today = getDateKey(0);
    const tomorrow = getDateKey(1);
    if (shippingType === 'pickup') {
      return { shipDate: today, label: `${today.slice(5).replace('-', '/')} 自取／親送`, pastCutoff: false };
    }
    const now = new Date();
    const past = now.getHours() > cutoffHour || (now.getHours() === cutoffHour && now.getMinutes() >= cutoffMinute);
    const hhmm = `${String(cutoffHour).padStart(2, '0')}:${String(cutoffMinute).padStart(2, '0')}`;
    return past
      ? { shipDate: tomorrow, label: `明日出貨（${tomorrow.slice(5).replace('-', '/')}，已逾 ${hhmm} 截單）`, pastCutoff: true }
      : { shipDate: today, label: `今日出貨（${today.slice(5).replace('-', '/')}，${hhmm} 前截單）`, pastCutoff: false };
  }

  // ==================== 本機預覽資料庫（未設定 GAS_API_URL 時啟用） ====================
  function createDemoStore() {
    const today = getDateKey(0);
    const yesterday = getDateKey(-1);
    const shipDemo = calcLocalShipSchedule(14, 0, 'ambient');
    return {
      todayKey: today,
      shop: {
        name: '峰之莊園《百香果、四季豆自產自銷》',
        lastHarvestUpdate: `${today.slice(5).replace('-', '/')} 07:30 已更新`,
        themeStyle: 'kraft',
        titleFont: 'serif',
        bodyFont: 'sans',
        brandSlogan: '東勢半山腰・草生完熟，等果實自己長甜',
        brandStory: '退休公務員峰爸自家果園｜種給家人吃，多出限量實惠分享',
        seasonalNotice: '季節蔬果不定時限量上架，賣完等下批長大',
        honestNote: '露天草生微風疤不影響甜度・碰傷拍照傳 LINE 補寄',
        heroImageUrl: '',
        shippingNotice: '當日 14:00 前訂單原則當日採收寄出；東勢自取／親送請備註方便時段。',
        cutoffHour: 14,
        cutoffMinute: 0,
        currentCourierBatch: shipDemo,
        publicOrderUrl: window.location.origin + window.location.pathname,
        bankInfo: {
          bank: '台中東勢農會（代碼 619）',
          account: '0012-3456-7890-12（範例帳號）',
          holder: '峰之莊園（範例戶名）'
        },
        shippingRules: {
          ambient: { label: '常溫宅配（黑貓 / 郵局）', fee: 130, freeThreshold: 1500 },
          chilled: { label: '冷藏宅配（保鮮推薦）', fee: 180, freeThreshold: 2000 },
          pickup:  { label: '東勢現場自取 / 鄰近親送', fee: 0, freeThreshold: 0 }
        }
      },
      products: [
        { id: 'pf-top-5', crop: '百香果', name: '特級大果百香果（5斤禮盒）', spec: '約 5 台斤（25–30 顆）', unit: '箱', price: 580, stock: 12, temp: 'ambient', note: '送禮首選', imageUrl: '', tagline: '峰爸親選大果・香氣飽滿', description: '在藤完熟落網・不催熟 | 手工擦拭挑果・不噴有害農藥 | 自產直寄・比市價實惠', storageTip: '常溫放 2–3 天微皺最甜' },
        { id: 'pf-std-5', crop: '百香果', name: '家庭號優級百香果（5斤裝）', spec: '約 5 台斤（中大果混裝）', unit: '箱', price: 450, stock: 8, temp: 'ambient', note: '自家吃最划算', imageUrl: '', tagline: '同園同日現採・一樣甜香', description: '中大果混裝・甜度香氣相同 | 微風疤屬自然現象・安心享用', storageTip: '開箱置陰涼通風處' },
        { id: 'pf-big-10', crop: '百香果', name: '團購分享箱百香果（10斤裝）', spec: '約 10 台斤', unit: '箱', price: 850, stock: 0, temp: 'ambient', note: '單斤最省', imageUrl: '', tagline: '大家庭・辦公室團購首選', description: '10 斤大份量・適合泡茶分箱 | 限量現採・售完等下批長大', storageTip: '平鋪通風處可放 5–7 天' },
        { id: 'bean-3', crop: '四季豆', name: '東勢鮮採嫩四季豆（3斤裝）', spec: '3 台斤', unit: '份', price: 260, stock: 10, temp: 'chilled', note: '建議冷藏／自取', imageUrl: '', tagline: '清晨手摘・脆嫩無老絲', description: '露水未乾現採・剔除老莢 | 草生種植・清炒涼拌皆鮮甜', storageTip: '包紙巾冷藏・3–4 天最佳' },
        { id: 'bean-5', crop: '四季豆', name: '東勢鮮採嫩四季豆（5斤家庭組）', spec: '5 台斤', unit: '份', price: 400, stock: 4, temp: 'chilled', note: '限量供應', imageUrl: '', tagline: '家庭合購・產地直送鮮脆', description: '當日現採・無中盤壓傷 | 依採摘量限量釋出', storageTip: '吃不完可川燙 1 分鐘冷凍' }
      ],
      dailyHarvest: {
        [yesterday]: { 'pf-top-5': 10, 'pf-std-5': 6, 'pf-big-10': 2, 'bean-3': 8, 'bean-5': 4 },
        [today]: { 'pf-top-5': 5, 'pf-std-5': 4, 'pf-big-10': 0, 'bean-3': 6, 'bean-5': 0 }
      },
      orders: [
        {
          id: 'FM-DEMO-001', createdAt: '今日 08:15', shipDate: today, shipBatchLabel: shipDemo.label,
          customerName: '陳雅婷', phone: '0912-345-678',
          items: [{ productId: 'pf-top-5', name: '特級大果百香果（5斤禮盒）', qty: 2, price: 580, unit: '箱' }],
          shippingType: 'ambient', shippingLabel: '常溫宅配（黑貓 / 郵局）',
          address: '台中市北屯區文心路四段 188 號 5 樓',
          paymentMethod: 'transfer', last5: '48219', paymentVerified: true,
          subtotal: 1160, shippingFee: 130, total: 1290, status: 'pending', note: '下午收件較方便'
        },
        {
          id: 'FM-DEMO-002', createdAt: '今日 09:05', shipDate: today, shipBatchLabel: shipDemo.label,
          customerName: '王小華', phone: '0933-510-902',
          items: [{ productId: 'pf-top-5', name: '特級大果百香果（5斤禮盒）', qty: 3, price: 580, unit: '箱' }],
          shippingType: 'ambient', shippingLabel: '常溫宅配（黑貓 / 郵局）',
          address: '新北市板橋區文化路一段 99 號',
          paymentMethod: 'transfer', last5: '73901', paymentVerified: false,
          subtotal: 1740, shippingFee: 0, total: 1740, status: 'pending', note: ''
        }
      ],
      waitlist: [
        { id: 'WL-1', createdAt: '昨日 19:20', productId: 'pf-big-10', productName: '團購分享箱百香果（10斤裝）', name: '林美惠', phone: '0955-120-334', qty: 2, notified: false },
        { id: 'WL-2', createdAt: '今日 07:50', productId: 'pf-big-10', productName: '團購分享箱百香果（10斤裝）', name: '黃先生', phone: '0966-789-112', qty: 1, notified: false }
      ],
      harvestLogs: [
        {
          id: 'HL-INIT', date: today, time: '07:30', timestamp: Date.now() - 30 * 60 * 1000, mode: 'daily_adjust',
          summary: '特級大果百香果 +5 箱、家庭號優級百香果 +4 箱、嫩四季豆(3斤) +6 份',
          deltas: [
            { productId: 'pf-top-5', name: '特級大果百香果（5斤禮盒）', delta: 5, unit: '箱' },
            { productId: 'pf-std-5', name: '家庭號優級百香果（5斤裝）', delta: 4, unit: '箱' },
            { productId: 'bean-3', name: '東勢鮮採嫩四季豆（3斤裝）', delta: 6, unit: '份' }
          ],
          reverted: false
        }
      ],
      lineLogs: [
        { id: 'LOG-1', time: '今日 08:15', type: 'order', target: '陳雅婷（0912-345-678）', content: '【峰之莊園｜訂單確認 FM-DEMO-001】感謝訂購，總金額 NT$1,290。', status: 'DRY_RUN' }
      ]
    };
  }

  function loadDemoStore() {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return createDemoStore();
  }

  function saveDemoStore(store) {
    try { localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(store)); } catch (_) {}
  }

  // ==================== API 通訊層（自動切換 GAS / Demo） ====================
  async function apiGetBootstrap() {
    if (!IS_DEMO) {
      const qs = new URLSearchParams({
        action: 'getBootstrap',
        mode: activeMode,
        key: accessKey,
        lineIdToken: lineIdToken
      });
      const res = await fetch(`${API_URL}?${qs.toString()}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '載入資料失敗');
      return json;
    }

    const store = loadDemoStore();
    const waitlistCounts = {};
    store.waitlist.filter(w => !w.notified).forEach(w => {
      waitlistCounts[w.productId] = (waitlistCounts[w.productId] || 0) + 1;
    });
    store.shop.currentCourierBatch = calcLocalShipSchedule(store.shop.cutoffHour, store.shop.cutoffMinute, 'ambient');
    return {
      ok: true,
      serverNowMs: Date.now(),
      todayKey: getDateKey(0),
      roleAuthorized: true,
      permissions: { dad: true, admin: true },
      shop: store.shop,
      products: store.products,
      waitlistCounts,
      waitlistTotal: Object.values(waitlistCounts).reduce((a, b) => a + b, 0),
      orders: store.orders,
      dailyHarvest: store.dailyHarvest,
      harvestLogs: store.harvestLogs,
      waitlist: store.waitlist.filter(w => !w.notified),
      lineLogs: store.lineLogs
    };
  }

  async function apiPost(action, payload = {}) {
    if (!IS_DEMO) {
      const res = await fetch(API_URL, {
        method: 'POST',
        // 使用 text/plain 避免 GAS Web App 觸發 CORS OPTIONS preflight
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, accessKey, lineUserId, lineIdToken, ...payload })
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失敗');
      return json;
    }
    return handleDemoPost(action, payload);
  }

  function handleDemoPost(action, payload) {
    const store = loadDemoStore();
    const today = getDateKey(0);
    const nowHM = `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}`;

    if (action === 'createOrder') {
      const items = [];
      let subtotal = 0;
      for (const req of payload.items || []) {
        const p = store.products.find(x => x.id === req.productId);
        if (!p || req.qty <= 0) continue;
        if (req.qty > p.stock) throw new Error(`「${p.name}」僅剩 ${p.stock} ${p.unit}`);
        p.stock -= req.qty;
        subtotal += req.qty * p.price;
        items.push({ productId: p.id, name: p.name, qty: req.qty, price: p.price, unit: p.unit });
      }
      if (!items.length) throw new Error('請選擇訂購品項');
      const rule = store.shop.shippingRules[payload.shippingType || 'ambient'];
      const shippingFee = (rule.fee > 0 && (rule.freeThreshold <= 0 || subtotal < rule.freeThreshold)) ? rule.fee : 0;
      const total = subtotal + shippingFee;
      const sched = calcLocalShipSchedule(store.shop.cutoffHour, store.shop.cutoffMinute, payload.shippingType);
      const id = `FM-DEMO-${String(store.orders.length + 1).padStart(3, '0')}`;
      const itemsText = items.map(i => `${i.name} × ${i.qty}`).join('、');

      const normalizedPhone = formatDisplayPhone(payload.phone);
      const normalizedLast5 = formatLast5Display(payload.last5);
      store.orders.unshift({
        id, createdAt: `今日 ${nowHM}`, shipDate: sched.shipDate, shipBatchLabel: sched.label,
        customerName: payload.customerName, phone: normalizedPhone, items,
        shippingType: payload.shippingType, shippingLabel: rule.label, address: payload.address,
        paymentMethod: payload.paymentMethod, last5: normalizedLast5,
        paymentVerified: payload.paymentMethod === 'cash',
        subtotal, shippingFee, total, status: 'pending', note: payload.note || ''
      });
      const linePreview = `【${store.shop.name}｜訂單確認 ${id}】\n${payload.customerName} 您好！\n訂購品項：${itemsText}\n配送方式：${rule.label}\n預計批次：${sched.label}\n總金額：NT$${total}`;
      store.lineLogs.unshift({ id: `LOG-${Date.now()}`, time: `今日 ${nowHM}`, type: 'order', target: `${payload.customerName}（${normalizedPhone}）`, content: linePreview, status: 'DRY_RUN' });
      saveDemoStore(store);
      return { ok: true, order: { id, shipBatchLabel: sched.label, subtotal, shippingFee, total, itemsText, linePreview } };
    }

    if (action === 'joinWaitlist') {
      const p = store.products.find(x => x.id === payload.productId);
      store.waitlist.unshift({
        id: `WL-${Date.now()}`, createdAt: `今日 ${nowHM}`, productId: payload.productId,
        productName: p ? p.name : payload.productId, name: payload.name, phone: formatDisplayPhone(payload.phone), qty: payload.qty || 1, notified: false
      });
      saveDemoStore(store);
      return { ok: true };
    }

    if (action === 'adjustDailyHarvest') {
      if (!store.dailyHarvest[today]) store.dailyHarvest[today] = {};
      const todayMap = store.dailyHarvest[today];
      const deltas = [];
      const restocked = [];
      for (const p of store.products) {
        if (typeof payload.targets[p.id] !== 'number') continue;
        const oldVal = Number(todayMap[p.id] || 0);
        const newVal = Math.max(0, Math.floor(payload.targets[p.id]));
        const diff = newVal - oldVal;
        if (diff === 0) continue;
        if (diff < 0 && p.stock + diff < 0) throw new Error(`「${p.name}」已有客人訂走，無法下修這麼多`);
        if (p.stock === 0 && diff > 0) restocked.push(p.id);
        p.stock += diff;
        todayMap[p.id] = newVal;
        deltas.push({ productId: p.id, name: p.name, delta: diff, unit: p.unit, newToday: newVal });
      }
      if (deltas.length) {
        const summary = deltas.map(d => `${d.name} ${d.delta > 0 ? '+' + d.delta : d.delta} ${d.unit}（今日累計 ${d.newToday}）`).join('、');
        store.harvestLogs.unshift({ id: `HL-${Date.now()}`, date: today, time: nowHM, timestamp: Date.now(), mode: 'daily_adjust', summary, deltas, reverted: false });
        store.shop.lastHarvestUpdate = `${today.slice(5).replace('-', '/')} ${nowHM} 已更新`;
        let notifiedCount = 0;
        if (restocked.length) {
          store.waitlist.forEach(w => {
            if (!w.notified && restocked.includes(w.productId)) { w.notified = true; notifiedCount++; }
          });
        }
        saveDemoStore(store);
        return { ok: true, changed: true, notifiedCount };
      }
      return { ok: true, changed: false, notifiedCount: 0 };
    }

    if (action === 'revertHarvestLog') {
      const log = store.harvestLogs.find(x => x.id === payload.invLogId);
      if (!log || log.reverted) throw new Error('無可撤銷的紀錄');
      if (log.date !== today || Date.now() - log.timestamp > UNDO_WINDOW_MS) {
        throw new Error('已逾 10 分鐘時限，請改由上方 − / + 微調');
      }
      for (const d of log.deltas) {
        const p = store.products.find(x => x.id === d.productId);
        if (p && d.delta > 0 && p.stock - d.delta < 0) throw new Error(`「${p.name}」已有客人下單，無法整筆撤銷`);
      }
      if (!store.dailyHarvest[today]) store.dailyHarvest[today] = {};
      log.deltas.forEach(d => {
        const p = store.products.find(x => x.id === d.productId);
        if (p) p.stock = Math.max(0, p.stock - d.delta);
        if (log.mode === 'daily_adjust') {
          store.dailyHarvest[today][d.productId] = Math.max(0, Number(store.dailyHarvest[today][d.productId] || 0) - d.delta);
        }
      });
      log.reverted = true;
      store.shop.lastHarvestUpdate = `${today.slice(5).replace('-', '/')} ${nowHM} 已撤銷誤按`;
      saveDemoStore(store);
      return { ok: true };
    }

    if (action === 'deductStock') {
      const p = store.products.find(x => x.id === payload.productId);
      if (!p || p.stock <= 0) return { ok: true };
      const qty = payload.mode === 'zero' ? p.stock : 1;
      p.stock = Math.max(0, p.stock - qty);
      store.harvestLogs.unshift({
        id: `HL-${Date.now()}`, date: today, time: nowHM, timestamp: Date.now(), mode: 'deduct',
        summary: payload.mode === 'zero' ? `售完歸零：${p.name} -${qty} ${p.unit}` : `現場扣數：${p.name} -1 ${p.unit}`,
        deltas: [{ productId: p.id, name: p.name, delta: -qty, unit: p.unit }], reverted: false
      });
      saveDemoStore(store);
      return { ok: true };
    }

    if (action === 'updateProductPrices') {
      const prices = payload.prices || {};
      store.products.forEach(p => {
        if (typeof prices[p.id] === 'number' && prices[p.id] > 0) {
          p.price = Math.floor(prices[p.id]);
        }
      });
      saveDemoStore(store);
      return { ok: true };
    }

    if (action === 'updateShippingSettings') {
      const s = payload.shipping || {};
      if (typeof s.ambientFee === 'number') store.shop.shippingRules.ambient.fee = Math.max(0, Math.floor(s.ambientFee));
      if (typeof s.ambientFree === 'number') store.shop.shippingRules.ambient.freeThreshold = Math.max(0, Math.floor(s.ambientFree));
      if (typeof s.chilledFee === 'number') store.shop.shippingRules.chilled.fee = Math.max(0, Math.floor(s.chilledFee));
      if (typeof s.chilledFree === 'number') store.shop.shippingRules.chilled.freeThreshold = Math.max(0, Math.floor(s.chilledFree));
      if (typeof s.cutoffHour === 'number') store.shop.cutoffHour = Math.min(23, Math.max(0, Math.floor(s.cutoffHour)));
      if (typeof s.shippingNotice === 'string') store.shop.shippingNotice = s.shippingNotice.trim();
      saveDemoStore(store);
      return { ok: true };
    }

    if (action === 'addLimitedProduct') {
      const name = String(payload.name || '').trim();
      const unit = String(payload.unit || '份').trim() || '份';
      const qty = Math.floor(Number(payload.qty || 0));
      const price = Math.floor(Number(payload.price || 0));
      if (!name) throw new Error('請輸入限量蔬果名稱');
      if (!qty || qty < 1) throw new Error('數量須大於等於 1');
      if (!price || price < 10) throw new Error('價格須大於等於 10 元');

      const pid = 'lim-' + Date.now();
      store.products.push({
        id: pid,
        crop: '限量蔬果',
        name,
        spec: '',
        unit,
        price,
        stock: qty,
        temp: 'chilled',
        note: '峰爸今早順手採・超少量釋出',
        imageUrl: '',
        tagline: '',
        description: '',
        storageTip: ''
      });
      if (!store.dailyHarvest[today]) store.dailyHarvest[today] = {};
      store.dailyHarvest[today][pid] = qty;
      store.harvestLogs.unshift({
        id: `HL-${Date.now()}`, date: today, time: nowHM, timestamp: Date.now(), mode: 'limited_add',
        summary: `限量上架：${name} +${qty} ${unit}（NT$${price}）`,
        deltas: [{ productId: pid, name, delta: qty, unit }], reverted: false
      });
      store.shop.lastHarvestUpdate = `${today.slice(5).replace('-', '/')} ${nowHM} 限量上架`;
      saveDemoStore(store);
      return { ok: true, productId: pid, name };
    }

    if (action === 'archiveLimitedProduct') {
      const idx = store.products.findIndex(p => p.id === payload.productId && p.crop === '限量蔬果');
      if (idx === -1) throw new Error('找不到該限量蔬果品項');
      store.products.splice(idx, 1);
      saveDemoStore(store);
      return { ok: true };
    }

    if (action === 'updateOrderStatus') {
      const o = store.orders.find(x => x.id === payload.orderId);
      if (o) {
        o.status = payload.status;
        if (payload.trackingInfo) o.trackingInfo = String(payload.trackingInfo).trim();
        if (payload.status === 'shipped') {
          const trackLine = o.trackingInfo ? `\n配送資訊／單號：${o.trackingInfo}` : '';
          store.lineLogs.unshift({ id: `LOG-${Date.now()}`, time: `今日 ${nowHM}`, type: 'shipped', target: `${o.customerName}（${o.phone}）`, content: `【${store.shop.name}｜出貨通知 ${o.id}】您的新鮮農產已出貨！${trackLine}`, status: 'DRY_RUN' });
        }
      }
      saveDemoStore(store);
      return { ok: true };
    }

    if (action === 'verifyPayment') {
      const o = store.orders.find(x => x.id === payload.orderId);
      if (o) {
        o.paymentVerified = true;
        store.lineLogs.unshift({ id: `LOG-${Date.now()}`, time: `今日 ${nowHM}`, type: 'payment', target: `${o.customerName}（${o.phone}）`, content: `【${store.shop.name}｜收款確認 ${o.id}】已確認收到 NT$${o.total}。`, status: 'DRY_RUN' });
      }
      saveDemoStore(store);
      return { ok: true };
    }

    throw new Error('未知操作');
  }

  // ==================== LINE LIFF 初始化（選配） ====================
  async function initLiffIfConfigured() {
    if (!LIFF_ID) return;
    try {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
      await window.liff.init({ liffId: LIFF_ID });
      if (window.liff.isLoggedIn()) {
        const prof = await window.liff.getProfile();
        lineUserId = prof.userId || '';
        lineIdToken = (typeof window.liff.getIDToken === 'function' ? window.liff.getIDToken() : '') || '';
        lineDisplayName = prof.displayName || '';
      }
    } catch (_) {
      // LIFF 非強制，於外部瀏覽器開啟仍可正常使用
    }
  }

  // ==================== 資料同步與計算 ====================
  function getSavedTodayQty(pid) {
    const today = (data && data.todayKey) || getDateKey(0);
    return Number((data && data.dailyHarvest && data.dailyHarvest[today] && data.dailyHarvest[today][pid]) || 0);
  }

  function normalizeDigits(raw) {
    return String(raw ?? '')
      .replace(/[\uFF10-\uFF19]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFF10 + 48))
      .replace(/[^\d]/g, '');
  }

  function getDadPriceState(p) {
    const rawText = dadPriceInputText[p.id] !== undefined
      ? String(dadPriceInputText[p.id])
      : String(dadPriceDraft[p.id] ?? p.price);
    if (rawText === '') {
      return {
        rawText,
        num: NaN,
        isValid: false,
        errorMsg: '請輸入價格（不可空白）',
        isChanged: true,
        diff: 0,
        warnMsg: ''
      };
    }
    const num = Number(rawText);
    if (!Number.isInteger(num) || num <= 0) {
      return {
        rawText,
        num,
        isValid: false,
        errorMsg: '價格須為大於 0 的整數',
        isChanged: true,
        diff: 0,
        warnMsg: ''
      };
    }
    if (num > 99999) {
      return {
        rawText,
        num,
        isValid: false,
        errorMsg: '價格超過 99,999 元，請確認是否多打了 0',
        isChanged: true,
        diff: 0,
        warnMsg: ''
      };
    }
    const isChanged = num !== p.price;
    const diff = num - p.price;
    let warnMsg = '';
    if (isChanged && (num < 10 || (p.price > 0 && (num >= p.price * 3 || num <= p.price / 3)))) {
      warnMsg = '與原價差距較大，送出前請再確認金額';
    }
    return { rawText, num, isValid: true, errorMsg: '', isChanged, diff, warnMsg };
  }

  function syncDadDraft(force = false) {
    if (!data) return;
    data.products.forEach(p => {
      if (force || typeof dadTodayDraft[p.id] !== 'number') {
        dadTodayDraft[p.id] = getSavedTodayQty(p.id);
      }
      if (force || typeof dadPriceDraft[p.id] !== 'number') {
        dadPriceDraft[p.id] = p.price;
        dadPriceInputText[p.id] = String(p.price);
      } else if (dadPriceInputText[p.id] === undefined) {
        dadPriceInputText[p.id] = String(dadPriceDraft[p.id]);
      }
    });
  }

  function calcCart() {
    let subtotal = 0;
    let totalQty = 0;
    let hasChilled = false;
    const items = [];
    (data.products || []).forEach(p => {
      const qty = Math.min(cart[p.id] || 0, p.stock);
      if (qty > 0) {
        subtotal += qty * p.price;
        totalQty += qty;
        if (p.temp === 'chilled') hasChilled = true;
        items.push({ productId: p.id, name: p.name, qty, price: p.price, unit: p.unit });
      }
    });
    const rule = data.shop.shippingRules[customerShipping];
    const shippingFee = (totalQty > 0 && rule.fee > 0 && (rule.freeThreshold <= 0 || subtotal < rule.freeThreshold)) ? rule.fee : 0;
    return { items, subtotal, totalQty, shippingFee, total: subtotal + shippingFee, hasChilled, rule };
  }

  // ==================== 路線 3 莫蘭迪橘全站 SVG 圖示與雙場景穿門狀態機 ====================
  const CUST_SVG = {
    all: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 10 L19 10 L17.5 19 C17.3 19.8 16.6 20.5 15.8 20.5 L8.2 20.5 C7.4 20.5 6.7 19.8 6.5 19 Z"/><path d="M9 10 L11.5 4.5"/><path d="M15 10 L12.5 4.5"/><path d="M3.5 10 L20.5 10"/></svg>`,
    passionTab: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="#FAF7F2" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="5.2" style="fill: var(--mustard-yellow);"/><circle cx="10.4" cy="10.8" r="1" fill="#2C2A29"/><circle cx="13.6" cy="11.2" r="1" fill="#2C2A29"/><circle cx="12" cy="13.8" r="1" fill="#2C2A29"/></svg>`,
    beanTab: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 17 C6 9, 12 5, 19 5 C17 12, 11 17, 4 17 Z" style="fill: var(--mustard-yellow);" fill-opacity="0.38" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M8 19 C11 13, 15 10, 21 10 C19 15, 14 19, 8 19 Z" fill="#FAF7F2" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
    limitedTab: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 20 L12 10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 12 C8 12, 5.5 9.5, 5.5 6 C9 6, 12 8.5, 12 12 Z" style="fill: var(--mustard-yellow);" stroke="currentColor" stroke-width="1.7"/><path d="M12 10 C12 6.5, 15 4, 18.5 4 C18.5 7.5, 15.5 10, 12 10 Z" fill="#FAF7F2" stroke="currentColor" stroke-width="1.7"/></svg>`,
    leaf: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19 C5 10, 11 5, 20 5 C19 14, 14 19, 5 19 Z"/><path d="M5 19 C9 15, 13 11, 17 8"/></svg>`,
    chilled: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="3" x2="12" y2="21"/><line x1="4.2" y1="7.5" x2="19.8" y2="16.5"/><line x1="19.8" y1="7.5" x2="4.2" y2="16.5"/></svg>`,
    ambient: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><line x1="12" y1="3" x2="12" y2="5.5"/><line x1="12" y1="18.5" x2="12" y2="21"/><line x1="3" y1="12" x2="5.5" y2="12"/><line x1="18.5" y1="12" x2="21" y2="12"/></svg>`,
    tag: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12 L12 20 L3 11 V3 H11 Z"/><circle cx="7.5" cy="7.5" r="1.4" fill="currentColor"/></svg>`,
    tip: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18 H15"/><path d="M10 21 H14"/><path d="M12 3 A6 6 0 0 0 8.5 13.8 C9.2 14.4 9.5 15 9.5 15.8 H14.5 C14.5 15 14.8 14.4 15.5 13.8 A6 6 0 0 0 12 3 Z"/></svg>`,
    ledger: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="1.5"/><line x1="8.5" y1="8.5" x2="15.5" y2="8.5"/><line x1="8.5" y1="12.5" x2="15.5" y2="12.5"/><line x1="8.5" y1="16.5" x2="12.5" y2="16.5"/></svg>`,
    truck: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="6" width="12.5" height="10"/><path d="M15 9 H19 L21.5 12.5 V16 H15 Z"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/></svg>`,
    user: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20 C5.5 16, 8.2 14, 12 14 C15.8 14, 18.5 16, 19 20"/></svg>`,
    phone: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="2"/><line x1="11" y1="17.5" x2="13" y2="17.5"/></svg>`,
    pin: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21 C12 21 19 14.6 19 9.5 A7 7 0 0 0 5 9.5 C5 14.6 12 21 12 21 Z"/><circle cx="12" cy="9.5" r="2.2"/></svg>`,
    card: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="1.5"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="7" y1="14.5" x2="11" y2="14.5"/></svg>`,
    copy: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="1.5"/><path d="M5 15 H4 A1.5 1.5 0 0 1 2.5 13.5 V4 A1.5 1.5 0 0 1 4 2.5 H13.5 A1.5 1.5 0 0 1 15 4 V5"/></svg>`,
    note: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20 H8 L19 9 L15 5 L4 16 Z"/><line x1="13" y1="7" x2="17" y2="11"/></svg>`,
    bell: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8 A6 6 0 0 0 6 8 C6 14 4 16 4 16 L20 16 C20 16 18 14 18 8"/><path d="M10.3 20 A2 2 0 0 0 13.7 20"/></svg>`,
    warn: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="var(--retro-red)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 L21.5 19.5 L2.5 19.5 Z" fill="#FFF4F3"/><line x1="12" y1="9.5" x2="12" y2="14"/><circle cx="12" cy="16.8" r="0.9" fill="var(--retro-red)"/></svg>`,
    warnCurrent: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 L21.5 19.5 L2.5 19.5 Z"/><line x1="12" y1="9.5" x2="12" y2="14"/><circle cx="12" cy="16.8" r="0.9" fill="currentColor"/></svg>`,
    check: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
    checkSm: `<svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
    box: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8 L12 3 L3 8 V16 L12 21 L21 16 Z"/><polyline points="3 8 12 13 21 8"/><line x1="12" y1="13" x2="12" y2="21"/></svg>`,
    clipboard: `<svg class="ui-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="4" width="14" height="17" rx="1.5"/><path d="M9 4 V2.5 H15 V4"/><line x1="8.5" y1="10" x2="15.5" y2="10"/><line x1="8.5" y1="14" x2="15.5" y2="14"/></svg>`
  };

  function renderProductPlaceholderSvg(crop) {
    if (String(crop || '').includes('豆')) {
      return `
        <svg viewBox="0 0 120 90" fill="none" aria-hidden="true">
          <rect width="120" height="90" fill="#E6E0D4"/>
          <polygon points="18,68 48,26 92,16 64,58" fill="#2B5B44" fill-opacity="0.34" stroke="#2C2A29" stroke-width="2.2" stroke-linejoin="round"/>
          <polygon points="34,74 64,36 102,28 74,66" style="fill: var(--mustard-yellow);" fill-opacity="0.42" stroke="#2C2A29" stroke-width="2.2" stroke-linejoin="round"/>
          <circle cx="52" cy="40" r="3.4" fill="#FAF7F2" stroke="#2C2A29" stroke-width="1.5"/>
          <circle cx="66" cy="31" r="3.4" fill="#FAF7F2" stroke="#2C2A29" stroke-width="1.5"/>
          <circle cx="79" cy="25" r="3.1" fill="#FAF7F2" stroke="#2C2A29" stroke-width="1.5"/>
        </svg>
      `;
    }
    return `
      <svg viewBox="0 0 120 90" fill="none" aria-hidden="true">
        <rect width="120" height="90" fill="#E6E0D4"/>
        <polygon points="44,18 66,32 64,58 44,70 24,58 22,32" style="fill: var(--retro-red);" stroke="#2C2A29" stroke-width="2.2" stroke-linejoin="round"/>
        <polygon points="44,18 66,32 64,58 44,70" fill="#2C2A29" fill-opacity="0.12"/>
        <circle cx="76" cy="50" r="22" style="fill: var(--retro-red);" stroke="#2C2A29" stroke-width="2.2"/>
        <circle cx="76" cy="50" r="17" fill="#FAF7F2"/>
        <circle cx="76" cy="50" r="13.5" style="fill: var(--mustard-yellow);"/>
        <circle cx="71" cy="46" r="1.7" fill="#2C2A29"/><circle cx="80" cy="45" r="1.7" fill="#2C2A29"/>
        <circle cx="76" cy="53" r="1.7" fill="#2C2A29"/><circle cx="71" cy="56" r="1.6" fill="#2C2A29"/>
        <circle cx="81" cy="56" r="1.6" fill="#2C2A29"/>
      </svg>
    `;
  }

  // ==================== 路線 3 雙場景穿門引擎（預熱 GPU 圖層・零停頓・防連點鎖・無 Hash 變動） ====================
  const R3_SCENES = Object.freeze({
    STOREFRONT: 'STOREFRONT',
    ENTERING_ORCHARD: 'ENTERING_ORCHARD',
    ORCHARD: 'ORCHARD',
    RETURNING_STOREFRONT: 'RETURNING_STOREFRONT'
  });
  const R3_DEFAULT_ADDRESS = '42350臺中市東勢區東關路六段1168巷122號';
  let r3Scene = R3_SCENES.STOREFRONT;
  let r3StageInitialized = false;

  const r3ReducedMotionQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : { matches: false };

  function r3IsTransitioning() {
    return r3Scene === R3_SCENES.ENTERING_ORCHARD || r3Scene === R3_SCENES.RETURNING_STOREFRONT;
  }

  function r3NextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function r3WaitAnimation(targetEl, expectedMs) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (targetEl) targetEl.removeEventListener('animationend', onAnimEnd);
        clearTimeout(timerId);
        resolve();
      };
      const onAnimEnd = (ev) => {
        if (ev.target === targetEl) finish();
      };
      if (targetEl) targetEl.addEventListener('animationend', onAnimEnd);
      const timerId = setTimeout(finish, expectedMs + 80);
    });
  }

  function r3SyncDockAndSceneDOM(animatePortalFlip = false) {
    document.body.dataset.scene = r3Scene;
    const orchardEl = document.getElementById('scene-orchard');
    const storefrontEl = document.getElementById('scene-storefront');
    const portalBtn = document.getElementById('r3-btn-portal');
    const portalLabel = document.getElementById('r3-btn-portal-label');
    const midBtn = document.getElementById('r3-btn-middle');
    const midLabel = document.getElementById('r3-btn-middle-label');
    const midBadge = document.getElementById('r3-mid-badge');

    const orchardVisible = r3Scene !== R3_SCENES.STOREFRONT;
    const orchardInteractive = r3Scene === R3_SCENES.ORCHARD;
    const isOrchardTarget = r3Scene === R3_SCENES.ORCHARD || r3Scene === R3_SCENES.ENTERING_ORCHARD;
    const transitioning = r3IsTransitioning();

    if (orchardEl) {
      orchardEl.classList.toggle('is-visible', orchardVisible);
      orchardEl.classList.toggle('is-interactive', orchardInteractive);
      orchardEl.setAttribute('aria-hidden', orchardInteractive ? 'false' : 'true');
    }
    if (storefrontEl) {
      storefrontEl.setAttribute('aria-hidden', r3Scene === R3_SCENES.STOREFRONT ? 'false' : 'true');
    }
    if (portalBtn && portalLabel) {
      portalBtn.disabled = transitioning;
      portalBtn.setAttribute('aria-busy', transitioning ? 'true' : 'false');
      portalBtn.classList.toggle('is-return-mode', isOrchardTarget);
      const nextText = isOrchardTarget ? '回店面' : '產品';
      if (animatePortalFlip && !r3ReducedMotionQuery.matches) {
        portalBtn.classList.remove('is-flipping');
        requestAnimationFrame(() => portalBtn.classList.add('is-flipping'));
        setTimeout(() => { portalLabel.textContent = nextText; }, 140);
      } else {
        portalBtn.classList.remove('is-flipping');
        portalLabel.textContent = nextText;
      }
    }

    const totalQty = data ? calcCart().totalQty : 0;
    if (midBtn && midLabel && midBadge) {
      midBtn.hidden = !isOrchardTarget;
      midLabel.textContent = '去結帳';
      midBadge.textContent = String(totalQty);
      midBtn.classList.toggle('is-checkout-ready', isOrchardTarget && totalQty > 0);
    }
  }

  async function r3EnterOrchard() {
    if (r3IsTransitioning() || r3Scene !== R3_SCENES.STOREFRONT) return;
    const orchardEl = document.getElementById('scene-orchard');
    const scrollEl = document.getElementById('r3-orchard-scroll');
    const storefrontEl = document.getElementById('scene-storefront');
    storefrontEl?.classList.remove('is-door-hovered');
    if (scrollEl) scrollEl.scrollTop = 0;

    // 預熱果園圖層 1 幀：先完成版面合成再啟動動畫，杜絕第 1 幀掉幀與停頓感
    if (orchardEl && !r3ReducedMotionQuery.matches) {
      orchardEl.classList.add('is-prewarming');
      await r3NextFrame();
    }

    r3Scene = R3_SCENES.ENTERING_ORCHARD;
    r3SyncDockAndSceneDOM(true);
    const dur = r3ReducedMotionQuery.matches ? 260 : 1300;
    await r3WaitAnimation(orchardEl, dur);

    orchardEl?.classList.remove('is-prewarming');
    r3Scene = R3_SCENES.ORCHARD;
    r3SyncDockAndSceneDOM(false);
  }

  async function r3ReturnStorefront() {
    if (r3IsTransitioning() || r3Scene !== R3_SCENES.ORCHARD) return;
    const storefrontEl = document.getElementById('scene-storefront');
    const scrollEl = document.getElementById('r3-orchard-scroll');

    if (storefrontEl && !r3ReducedMotionQuery.matches) {
      storefrontEl.classList.add('is-prewarming');
      await r3NextFrame();
    }

    r3Scene = R3_SCENES.RETURNING_STOREFRONT;
    r3SyncDockAndSceneDOM(true);
    const dur = r3ReducedMotionQuery.matches ? 260 : 750;
    await r3WaitAnimation(storefrontEl, dur);

    storefrontEl?.classList.remove('is-prewarming');
    if (scrollEl) scrollEl.scrollTop = 0;
    r3Scene = R3_SCENES.STOREFRONT;
    r3SyncDockAndSceneDOM(false);
  }

  const R3_DEFAULT_MAPS_URL = 'https://maps.app.goo.gl/85FWXE1vL1o57oy49';
  const R3_DEFAULT_PHONE = '0922-498591';

  function getShopAddress() {
    return (data && data.shop && String(data.shop.address || '').trim()) || R3_DEFAULT_ADDRESS;
  }

  function getShopMapsUrl() {
    return (data && data.shop && String(data.shop.mapsUrl || '').trim()) || R3_DEFAULT_MAPS_URL;
  }

  function getShopPhone() {
    const raw = (data && data.shop && String(data.shop.phone || '').trim()) || R3_DEFAULT_PHONE;
    return formatDisplayPhone(raw) || R3_DEFAULT_PHONE;
  }

  function initRoute3StageOnce() {
    if (r3StageInitialized) return;
    r3StageInitialized = true;

    const storefrontEl = document.getElementById('scene-storefront');
    const doorBtn = document.getElementById('r3-door-hotspot');
    const portalBtn = document.getElementById('r3-btn-portal');
    const midBtn = document.getElementById('r3-btn-middle');
    const lineBtn = document.getElementById('r3-btn-line');
    const footerCopyBtn = document.getElementById('r3-footer-copy-addr');

    const setHovered = (v) => storefrontEl?.classList.toggle('is-door-hovered', v);
    doorBtn?.addEventListener('mouseenter', () => setHovered(true));
    doorBtn?.addEventListener('mouseleave', () => setHovered(false));
    doorBtn?.addEventListener('focus', () => setHovered(true));
    doorBtn?.addEventListener('blur', () => setHovered(false));
    doorBtn?.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse') setHovered(true);
    });
    doorBtn?.addEventListener('click', () => r3EnterOrchard());

    portalBtn?.addEventListener('click', () => {
      if (r3IsTransitioning()) return;
      if (r3Scene === R3_SCENES.STOREFRONT) r3EnterOrchard();
      else r3ReturnStorefront();
    });

    midBtn?.addEventListener('click', () => {
      if (r3Scene !== R3_SCENES.ORCHARD) return;
      document.getElementById('r3-order-ledger')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (data && calcCart().totalQty === 0) showToast('請先挑選上方蔬果數量');
    });

    lineBtn?.addEventListener('click', () => {
      const lineUrl = data && data.shop && String(data.shop.lineUrl || '').trim();
      if (lineUrl) {
        window.open(lineUrl, '_blank', 'noopener,noreferrer');
      } else {
        showToast('請直接回到與峰之莊園的 LINE 對話視窗聯繫喔！');
      }
    });

    footerCopyBtn?.addEventListener('click', () => {
      const addr = getShopAddress();
      copyTextReliably(addr, `已複製地址：${addr}`);
    });

    r3SyncDockAndSceneDOM(false);
    syncViewportMetrics();
  }

  function syncRoute3ShellMeta() {
    if (!data) return;
    const totalStock = (data.products || []).reduce((s, p) => s + Number(p.stock || 0), 0);
    const sealEl = document.getElementById('r3-storefront-stock-seal');
    if (sealEl) {
      sealEl.classList.toggle('is-soldout', totalStock <= 0);
      sealEl.innerHTML = totalStock > 0
        ? `${CUST_SVG.all}<span>今日現貨</span><span class="tabular" style="font-size:1rem;">${totalStock}</span><span>箱／份</span>`
        : `${CUST_SVG.bell}<span>本批已完售・點入登記候補</span>`;
    }
    const shipSched = calcLocalShipSchedule(data.shop.cutoffHour, data.shop.cutoffMinute, customerShipping);
    const timeEl = document.getElementById('r3-orchard-update-time');
    if (timeEl) {
      timeEl.textContent = `${data.shop.lastHarvestUpdate || '今日現採'} ・ ${shipSched.label}`;
    }
    const honestEl = document.getElementById('r3-footer-honest-note');
    if (honestEl) {
      honestEl.textContent = `安心保證：${data.shop.honestNote || '露天草生微風疤不影響甜度・碰傷拍照傳 LINE 補寄'}`;
    }
    const addr = getShopAddress();
    const mapsUrl = getShopMapsUrl();
    const shopPhone = getShopPhone();
    const telHref = `tel:${shopPhone.replace(/[^\d+]/g, '')}`;
    const addrEl = document.getElementById('r3-footer-addr-text');
    if (addrEl) {
      addrEl.textContent = `地址：${addr}`;
    }
    const plaqueLink = document.getElementById('r3-metal-plaque');
    if (plaqueLink) {
      plaqueLink.setAttribute('href', mapsUrl);
      plaqueLink.setAttribute('aria-label', `開啟 Google 地圖：${addr}`);
    }
    const footerMapLink = document.getElementById('r3-footer-map-link');
    if (footerMapLink) {
      footerMapLink.setAttribute('href', mapsUrl);
    }
    const homeCallSeal = document.getElementById('r3-home-call-seal');
    if (homeCallSeal) {
      homeCallSeal.setAttribute('href', telHref);
      homeCallSeal.setAttribute('aria-label', `直接撥打聯絡峰爸 ${shopPhone}`);
    }
    const footerCallBtn = document.getElementById('r3-footer-call-btn');
    if (footerCallBtn) {
      footerCallBtn.setAttribute('href', telHref);
      footerCallBtn.setAttribute('aria-label', `直接撥打峰爸聯絡電話 ${shopPhone}`);
    }
    const footerPhoneInline = document.querySelector('.footer-phone-inline');
    if (footerPhoneInline) {
      footerPhoneInline.setAttribute('href', telHref);
      footerPhoneInline.textContent = shopPhone;
    }
    r3SyncDockAndSceneDOM(false);
  }

  // ==================== 視角 1：公開訂購頁（路線 3 莫蘭迪橘果園目錄＋完整出貨傳票） ====================
  function renderCustomerView() {
    if (!customerForm.name && lineDisplayName) {
      customerForm.name = lineDisplayName;
    }

    const c = calcCart();
    const extraCrops = Array.from(new Set(
      data.products.map(p => p.crop).filter(cr => cr && cr !== '百香果' && cr !== '四季豆' && cr !== '限量蔬果')
    ));
    const cropTabs = ['全部', '百香果', '四季豆', ...extraCrops, '限量蔬果'];
    if (!cropTabs.includes(cropFilter)) cropFilter = '全部';

    const limitedProducts = data.products.filter(p => p.crop === '限量蔬果');
    const limitedInStockCount = limitedProducts.reduce((s, p) => s + Number(p.stock || 0), 0);
    const regularProducts = data.products.filter(p => p.crop !== '限量蔬果');

    const showLimitedSection = (cropFilter === '全部' || cropFilter === '限量蔬果') && limitedProducts.length > 0;
    const visibleRegular = cropFilter === '限量蔬果'
      ? []
      : cropFilter === '全部'
        ? regularProducts
        : regularProducts.filter(p => p.crop === cropFilter);

    const shipSched = calcLocalShipSchedule(data.shop.cutoffHour, data.shop.cutoffMinute, customerShipping);
    const errs = customerFormErrors || {};
    const errCount = Object.keys(errs).length;

    const getCatIcon = (key) => {
      if (key === '全部') return CUST_SVG.all;
      if (key === '百香果') return CUST_SVG.passionTab;
      if (key === '四季豆') return CUST_SVG.beanTab;
      if (key === '限量蔬果') return CUST_SVG.limitedTab;
      return CUST_SVG.leaf;
    };

    return `
      <!-- 精簡 3 枚手繪小農標章橫帶（純識別說明，不加按鈕框防誤點） -->
      <div class="orchard-trust-strip" aria-label="峰之莊園農作特色">
        <span class="trust-mark">${CUST_SVG.leaf}<span>草生無毒</span></span>
        <span class="trust-sep" aria-hidden="true">·</span>
        <span class="trust-mark">${CUST_SVG.ambient}<span>清晨現採</span></span>
        <span class="trust-sep" aria-hidden="true">·</span>
        <span class="trust-mark">${CUST_SVG.truck}<span>東勢產地直寄</span></span>
      </div>

      <!-- 絲滑橫移復古分類頁籤列（每顆皆附手繪 SVG） -->
      <div class="orchard-cat-wrap">
        <nav id="cust-cat-strip" class="orchard-cat-strip" role="tablist" aria-label="鮮果與限量蔬果分類">
          ${cropTabs.map(f => {
            const label = f === '全部' ? '全部鮮果' : f;
            const showLimitedBadge = f === '限量蔬果' && limitedInStockCount > 0;
            return `
              <button type="button" role="tab" aria-selected="${cropFilter === f ? 'true' : 'false'}" data-filter="${escapeHtml(f)}" class="crop-filter orchard-cat-tab ${cropFilter === f ? 'is-active' : ''}">
                ${getCatIcon(f)}
                <span>${escapeHtml(label)}</span>
                ${showLimitedBadge ? `<span class="orchard-cat-badge tabular">${limitedInStockCount}</span>` : ''}
              </button>
            `;
          }).join('')}
        </nav>
      </div>

      <div class="orchard-main-grid" id="products-section">
        <!-- 左／上欄：限量蔬果手寫原木菜牌＋手作紙本獎狀產品卡 -->
        <div class="product-list">
          ${showLimitedSection ? `
            <section class="limited-wood-board" aria-label="峰爸順手採限量蔬果區">
              <span class="wood-nail is-left" aria-hidden="true"></span>
              <span class="wood-nail is-right" aria-hidden="true"></span>
              <div class="limited-board-head">
                <h2 class="limited-board-title">${CUST_SVG.limitedTab}<span>峰爸順手採・限量蔬果菜牌</span></h2>
                <span class="limited-kicker-tag">今早順手採</span>
              </div>
              ${limitedProducts.map(p => {
                const inCart = Math.min(cart[p.id] || 0, p.stock);
                const soldOut = p.stock <= 0;
                const extraText = [p.tagline, p.spec, p.description].filter(Boolean).join('・');
                return `
                  <div class="limited-item-row">
                    <div class="limited-item-meta">
                      <div class="limited-item-name">
                        <span>${escapeHtml(p.name)}</span>
                        <span class="status-rubber-stamp ${soldOut ? 'is-soldout' : ''} tabular" style="transform:none;">
                          ${CUST_SVG.tag}<span>${soldOut ? '已搶光' : `僅剩 ${p.stock} ${p.unit}`}</span>
                        </span>
                      </div>
                      ${extraText ? `<div class="limited-item-desc">${escapeHtml(extraText)}</div>` : ''}
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                      <span class="stamp-price-tag is-compact" style="margin:0;">
                        <span class="stamp-price-num" style="font-size:0.96rem;">${formatNT(p.price)}</span>
                      </span>
                      ${soldOut ? `
                        <button type="button" data-wl="${p.id}" class="open-wl retro-action-btn is-sm">${CUST_SVG.bell}<span>排隊</span></button>
                      ` : `
                        <div class="qty-stepper" style="gap:5px;">
                          <button type="button" data-dec="${p.id}" class="cart-dec qty-btn" style="width:34px;height:34px;" ${inCart <= 0 ? 'disabled' : ''}>−</button>
                          <span class="qty-val">${inCart}</span>
                          <button type="button" data-inc="${p.id}" class="cart-inc qty-btn is-add" style="width:34px;height:34px;" ${inCart >= p.stock ? 'disabled' : ''}>＋</button>
                        </div>
                      `}
                    </div>
                  </div>
                `;
              }).join('')}
            </section>
          ` : ''}

          ${cropFilter === '限量蔬果' && limitedProducts.length === 0 ? `
            <div class="limited-wood-board" style="text-align:center;padding:22px 14px;">
              <span class="wood-nail is-left" aria-hidden="true"></span>
              <span class="wood-nail is-right" aria-hidden="true"></span>
              <div style="display:inline-flex;align-items:center;justify-content:center;gap:6px;font-weight:900;">
                ${CUST_SVG.limitedTab}
                <span>今天暫無順手採限量蔬菜，可以先看看上方的百香果與四季豆喔！</span>
              </div>
            </div>
          ` : ''}

          ${visibleRegular.map((p, idx) => {
            const inCart = Math.min(cart[p.id] || 0, p.stock);
            const soldOut = p.stock <= 0;
            const wlCnt = (data.waitlistCounts && data.waitlistCounts[p.id]) || 0;
            const isBean = String(p.crop || '').includes('豆');
            const stickerLabel = isBean ? '清晨手摘' : (String(p.crop || '').includes('百香') ? '完熟酸甜' : '產地鮮採');
            const bulletItems = String(p.description || '')
              .split(/\r?\n|\|/)
              .map(s => s.trim())
              .filter(Boolean);
            const photoHtml = p.imageUrl
              ? `<img src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.name)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><span style="display:none;width:100%;height:100%;">${renderProductPlaceholderSvg(p.crop)}</span>`
              : renderProductPlaceholderSvg(p.crop);

            return `
              <article class="product-cert-card ${idx % 2 === 0 ? 'tilt-a' : 'tilt-b'}">
                <div class="cert-washi-corner ${idx % 2 === 0 ? 'is-kraft' : 'is-gingham'}" aria-hidden="true"></div>
                <div class="product-top-flex">
                  <div class="product-photo-frame">
                    <span class="photo-washi-tape" aria-hidden="true"></span>
                    <div class="product-photo-inner">${photoHtml}</div>
                    <div class="product-photo-caption">${escapeHtml(p.crop)}・現採</div>
                    <span class="photo-crop-sticker ${isBean ? 'is-bean' : 'is-passion'}">${stickerLabel}</span>
                  </div>
                  <div class="product-info-col">
                    <div class="product-tags-row">
                      <span class="temp-tag">${p.temp === 'chilled' ? `${CUST_SVG.chilled}<span>冷藏／自取</span>` : `${CUST_SVG.ambient}<span>常溫可寄</span>`}</span>
                      <span class="status-rubber-stamp ${soldOut ? 'is-soldout' : ''} tabular">
                        ${CUST_SVG.tag}<span>${soldOut ? '本批完售' : `開採剩 ${p.stock} ${p.unit}`}</span>
                      </span>
                    </div>
                    <h2 class="product-name">${escapeHtml(p.name)}</h2>
                    ${p.tagline ? `<div class="product-tagline">${escapeHtml(p.tagline)}</div>` : ''}
                    <div class="product-spec tabular">${escapeHtml(p.spec)}${p.note ? ` ・ ${escapeHtml(p.note)}` : ''}</div>
                    <div class="stamp-price-tag">
                      <span class="stamp-price-num">${formatNT(p.price)}</span>
                      <span class="stamp-price-unit">/ ${escapeHtml(p.unit)}</span>
                    </div>
                  </div>
                </div>

                ${bulletItems.length > 0 ? `
                  <ul class="product-bullets">
                    ${bulletItems.map(line => `<li>${escapeHtml(line)}</li>`).join('')}
                  </ul>
                ` : ''}

                ${p.storageTip ? `
                  <div class="product-storage-note">${CUST_SVG.tip} <strong>賞味提醒：</strong>${escapeHtml(p.storageTip)}</div>
                ` : ''}

                <div class="product-buy-row">
                  ${soldOut ? `
                    <span class="product-buy-hint tabular">${wlCnt > 0 ? `${wlCnt} 人排隊等下批` : '售完等下批長大'}</span>
                    <button type="button" data-wl="${p.id}" class="open-wl retro-action-btn is-sm">${CUST_SVG.bell}<span>登記開採通知</span></button>
                  ` : `
                    <span class="product-buy-hint tabular">${inCart > 0 ? `已選 ${inCart} ${p.unit}（${formatNT(inCart * p.price)}）` : '點右側選購數量'}</span>
                    <div class="qty-stepper">
                      <button type="button" data-dec="${p.id}" class="cart-dec qty-btn" ${inCart <= 0 ? 'disabled' : ''}>−</button>
                      <span class="qty-val">${inCart}</span>
                      <button type="button" data-inc="${p.id}" class="cart-inc qty-btn is-add" ${inCart >= p.stock ? 'disabled' : ''}>＋</button>
                    </div>
                  `}
                </div>
              </article>
            `;
          }).join('')}
        </div>

        <!-- 右／下欄：果園手寫出貨傳票（老式帳本打孔撕邊＋百香果切面印章，完整保留既有欄位與驗證） -->
        <aside id="r3-order-ledger" class="order-ledger-card" aria-label="果園訂購單與付款">
          <div class="ledger-perforation" aria-hidden="true">
            <span></span><span></span><span></span><span></span><span></span><span></span><span></span>
          </div>
          <div class="ledger-head">
            <h2 style="display:inline-flex;align-items:center;gap:6px;">${CUST_SVG.passionTab}<span>果園訂購傳票</span></h2>
            <span class="tabular" style="display:inline-flex;align-items:center;gap:4px;font-size:0.84rem;font-weight:800;color:var(--window-green);">${CUST_SVG.all}<span>已選 ${c.totalQty} 件</span></span>
          </div>

          <div class="ledger-summary-box">
            ${c.items.length === 0 ? `
              <div style="text-align:center;color:var(--ink-muted);padding:6px 0;">請先從上方／左側挑選現採蔬果數量</div>
            ` : `
              ${c.items.map(i => `
                <div class="ledger-line">
                  <span>${escapeHtml(i.name)} × <strong class="tabular">${i.qty}</strong></span>
                  <strong class="tabular">${formatNT(i.qty * i.price)}</strong>
                </div>
              `).join('')}
              <hr class="ledger-divider" />
              <div class="ledger-line" style="color:var(--ink-muted);font-size:0.82rem;">
                <span style="display:inline-flex;align-items:center;gap:4px;">${CUST_SVG.truck}<span>運費（${escapeHtml(c.rule.label)}）</span></span>
                <span class="tabular">${c.shippingFee === 0 ? '免運' : formatNT(c.shippingFee)}</span>
              </div>
              ${c.rule.freeThreshold > 0 && c.shippingFee > 0 ? `
                <div class="free-ship-nudge tabular">${CUST_SVG.tip} 再加購 ${formatNT(c.rule.freeThreshold - c.subtotal)} 即達滿額免運</div>
              ` : ''}
              <div class="ledger-total-row">
                <span>合計金額</span>
                <span class="ledger-total-amt">${formatNT(c.total)}</span>
              </div>
            `}
          </div>

          <form id="order-form" class="order-form" novalidate>
            <div class="field-group">
              <span class="field-label">${CUST_SVG.truck}<span>1. 配送方式（<span class="tabular">${escapeHtml(shipSched.label)}</span>）</span></span>
              ${Object.entries(data.shop.shippingRules).map(([k, r]) => `
                <label class="option-choice ${customerShipping === k ? 'is-active' : ''}">
                  <span style="display:inline-flex;align-items:center;gap:7px;">
                    <input type="radio" name="shipping" value="${k}" ${customerShipping === k ? 'checked' : ''} class="ship-radio" />
                    <span>${escapeHtml(r.label)}</span>
                  </span>
                  <span class="tabular" style="font-size:0.78rem;color:var(--ink-muted);flex-shrink:0;">
                    ${r.fee === 0 ? '免運' : `NT$${r.fee}（滿${r.freeThreshold}免運）`}
                  </span>
                </label>
              `).join('')}
              ${c.hasChilled && customerShipping === 'ambient' ? `
                <div style="display:inline-flex;align-items:center;gap:5px;font-size:0.78rem;font-weight:700;color:var(--retro-red);">${CUST_SVG.warn}<span>提醒：四季豆建議選冷藏宅配或現場自取。</span></div>
              ` : ''}
              ${data.shop.shippingNotice ? `
                <div style="font-size:0.76rem;color:var(--ink-muted);line-height:1.5;">${escapeHtml(data.shop.shippingNotice)}</div>
              ` : ''}
            </div>

            <div class="field-grid-2">
              <div class="field-group" data-field-wrap="name">
                <label class="field-label ${errs.name ? 'has-error' : ''}" for="cust-name">
                  ${errs.name ? CUST_SVG.warn : CUST_SVG.user}<span>收件人姓名 *</span>
                </label>
                <input id="cust-name" data-form-key="name" type="text" value="${escapeHtml(customerForm.name)}" placeholder="林小明" class="retro-input ${errs.name ? 'input-error' : ''}" aria-invalid="${errs.name ? 'true' : 'false'}" autocomplete="name" />
                ${errs.name ? `<div class="field-error-msg field-error" role="alert">${CUST_SVG.warn}<span>${escapeHtml(errs.name)}</span></div>` : ''}
              </div>
              <div class="field-group" data-field-wrap="phone">
                <label class="field-label ${errs.phone ? 'has-error' : ''}" for="cust-phone">
                  ${errs.phone ? CUST_SVG.warn : CUST_SVG.phone}<span>聯絡手機 *</span>
                </label>
                <input id="cust-phone" data-form-key="phone" type="tel" value="${escapeHtml(customerForm.phone)}" placeholder="0912-345-678" class="retro-input ${errs.phone ? 'input-error' : ''}" aria-invalid="${errs.phone ? 'true' : 'false'}" autocomplete="tel" />
                ${errs.phone ? `<div class="field-error-msg field-error" role="alert">${CUST_SVG.warn}<span>${escapeHtml(errs.phone)}</span></div>` : ''}
              </div>
            </div>

            <div class="field-group" data-field-wrap="address">
              <label class="field-label ${errs.address ? 'has-error' : ''}" for="cust-address">
                ${errs.address ? CUST_SVG.warn : CUST_SVG.pin}<span>${customerShipping === 'pickup' ? '自取時間／鄰近親送地點 *' : '宅配收件地址 *'}</span>
              </label>
              <input id="cust-address" data-form-key="address" type="text" value="${escapeHtml(customerForm.address)}" placeholder="${customerShipping === 'pickup' ? '例如：今日下午 4 點果園自取' : '請輸入完整縣市、區、路與門牌'}" class="retro-input ${errs.address ? 'input-error' : ''}" aria-invalid="${errs.address ? 'true' : 'false'}" autocomplete="street-address" />
              ${errs.address ? `<div class="field-error-msg field-error" role="alert">${CUST_SVG.warn}<span>${escapeHtml(errs.address)}</span></div>` : ''}
            </div>

            <div class="field-group">
              <span class="field-label">${CUST_SVG.card}<span>2. 付款方式</span></span>
              <div class="field-grid-2">
                <label class="option-choice ${customerPayment === 'transfer' ? 'is-active' : ''}">
                  <span style="display:inline-flex;align-items:center;gap:6px;">
                    <input type="radio" name="payment" value="transfer" ${customerPayment === 'transfer' ? 'checked' : ''} class="pay-radio" />
                    <span>銀行轉帳</span>
                  </span>
                </label>
                <label class="option-choice ${customerPayment === 'cash' ? 'is-active' : ''}">
                  <span style="display:inline-flex;align-items:center;gap:6px;">
                    <input type="radio" name="payment" value="cash" ${customerPayment === 'cash' ? 'checked' : ''} class="pay-radio" />
                    <span>自取／付現</span>
                  </span>
                </label>
              </div>

              ${customerPayment === 'transfer' ? `
                <div class="bank-info-box">
                  <div><strong>匯款銀行：</strong>${escapeHtml(data.shop.bankInfo.bank)}</div>
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span><strong>帳號：</strong><span class="tabular">${escapeHtml(data.shop.bankInfo.account)}</span></span>
                    <button type="button" id="copy-bank" class="retro-action-btn is-sm is-secondary">${CUST_SVG.copy}<span>複製帳號</span></button>
                  </div>
                  <div class="field-group" data-field-wrap="last5">
                    <label class="field-label ${errs.last5 ? 'has-error' : ''}" for="cust-last5">
                      ${errs.last5 ? CUST_SVG.warn : CUST_SVG.card}<span>轉帳後五碼（選填，可加速對帳）</span>
                    </label>
                    <input id="cust-last5" data-form-key="last5" type="tel" inputmode="numeric" maxlength="5" value="${escapeHtml(customerForm.last5)}" placeholder="例如：12345" class="retro-input ${errs.last5 ? 'input-error' : ''}" aria-invalid="${errs.last5 ? 'true' : 'false'}" />
                    ${errs.last5 ? `<div class="field-error-msg field-error" role="alert">${CUST_SVG.warn}<span>${escapeHtml(errs.last5)}</span></div>` : ''}
                  </div>
                </div>
              ` : ''}
            </div>

            <div class="field-group">
              <label class="field-label" for="cust-note">${CUST_SVG.note}<span>備註（選填）</span></label>
              <input id="cust-note" data-form-key="note" type="text" class="retro-input" value="${escapeHtml(customerForm.note)}" placeholder="例如：週末收件、送禮用" />
            </div>

            ${errCount > 0 ? `
              <div class="form-error-banner" role="alert">
                ${CUST_SVG.warn}
                <span>有 ${errCount} 個欄位填寫有誤，請修正紅框處後再送出。</span>
              </div>
            ` : customerFormServerError ? `
              <div class="form-error-banner" role="alert">
                ${CUST_SVG.warn}
                <span>${escapeHtml(customerFormServerError)}</span>
              </div>
            ` : ''}

            <button type="submit" class="retro-action-btn is-full" ${busy || c.totalQty === 0 ? 'disabled' : ''}>
              ${busy
                ? `${CUST_SVG.check}<span>送出中...</span>`
                : c.totalQty === 0
                  ? `${CUST_SVG.all}<span>請先挑選農產數量</span>`
                  : `${CUST_SVG.check}<span>送出訂單・<span class="tabular">${formatNT(c.total)}</span></span>`}
            </button>
          </form>
        </aside>
      </div>
    `;
  }

  // ==================== 視角 2：峰爸專屬工作台（分頁分流、今日產量防呆、專屬訂單明細頁） ====================
  function renderDadView() {
    if (!data.roleAuthorized) {
      return `<div class="card stack-sm" style="text-align:center;padding:36px 20px;">
        <h2 class="title-lg">需要爸爸專屬入口權限</h2>
        <p class="text-sm muted">請從 LINE 專屬按鈕進入，或確認網址中的 key 參數是否與試算表 config 分頁的 DAD_ACCESS_KEY 相符。</p>
      </div>`;
    }

    syncDadDraft();
    const todayKey = data.todayKey || getDateKey(0);
    const todayLabel = formatDateLabel(todayKey);
    const pending = (data.orders || []).filter(o => o.status !== 'shipped');
    const shipped = (data.orders || []).filter(o => o.status === 'shipped');
    const totalTodaySaved = data.products.reduce((s, p) => s + getSavedTodayQty(p.id), 0);
    const totalCurrentStock = data.products.reduce((s, p) => s + Number(p.stock || 0), 0);

    const changes = [];
    data.products.forEach(p => {
      const saved = getSavedTodayQty(p.id);
      const draft = dadTodayDraft[p.id];
      const diff = draft - saved;
      if (diff !== 0) changes.push({ p, saved, draft, diff });
    });

    const nowMs = Date.now();
    const latestUndoable = (data.harvestLogs || []).find(hl =>
      hl.date === todayKey && !hl.reverted && typeof hl.timestamp === 'number' && (nowMs - hl.timestamp) <= UNDO_WINDOW_MS
    );

    const logsByDate = {};
    (data.harvestLogs || []).slice(0, 12).forEach(hl => {
      const dk = hl.date || todayKey;
      if (!logsByDate[dk]) logsByDate[dk] = [];
      logsByDate[dk].push(hl);
    });
    const sortedDates = Object.keys(logsByDate).sort((a, b) => b.localeCompare(a));

    // 今日已輸入品項彙整（防呆清楚對照）
    const todayReportedItems = data.products
      .map(p => ({ p, qty: getSavedTodayQty(p.id) }))
      .filter(x => x.qty > 0);

    // 待出貨商品總計清單（訂單明細頁用）
    const pendingItemTotals = {};
    pending.forEach(o => {
      (o.items || []).forEach(it => {
        const key = `${it.name}||${it.unit || '箱'}`;
        if (!pendingItemTotals[key]) {
          pendingItemTotals[key] = { name: it.name, unit: it.unit || '箱', qty: 0 };
        }
        pendingItemTotals[key].qty += Number(it.qty || 0);
      });
    });
    const pendingSummaryList = Object.values(pendingItemTotals);
    const limitedProducts = (data.products || []).filter(p => p.crop === '限量蔬果');

    const buildPriceFeedbackHtml = (p, st) => {
      if (!st.isValid) {
        return `<div class="dad-price-err text-xs inline-icon-label">${CUST_SVG.warnCurrent}<span>${escapeHtml(st.errorMsg)}</span></div>`;
      }
      if (st.isChanged) {
        return `
          <div class="dad-price-ok text-xs tabular">原價 ${formatNT(p.price)} → 新價 ${formatNT(st.num)}（${st.diff > 0 ? '+' + st.diff : st.diff} 元）</div>
          ${st.warnMsg ? `<div class="dad-price-warn text-xs inline-icon-label">${CUST_SVG.warnCurrent}<span>${escapeHtml(st.warnMsg)}</span></div>` : ''}
        `;
      }
      return '';
    };

    const buildPriceSummaryHtml = (invalidItems, changedItems) => {
      if (invalidItems.length > 0) {
        return `
          <div class="dad-price-change-summary is-error">
            <div class="text-sm inline-icon-label" style="font-weight:800;color:var(--danger);">
              ${CUST_SVG.warnCurrent}
              <span>有 ${invalidItems.length} 項價格填寫有誤，請先修正紅框處再儲存</span>
            </div>
          </div>
        `;
      }
      if (changedItems.length > 0) {
        return `
          <div class="dad-price-change-summary">
            <div class="text-xs" style="font-weight:800;color:var(--primary);margin-bottom:4px;">即將更新以下價格（儲存後公開訂購頁立即同步）：</div>
            <div class="stack-sm" style="gap:2px;">
              ${changedItems.map(({ p, st }) => `
                <div class="row-between text-sm tabular">
                  <span>• ${escapeHtml(p.name)}</span>
                  <strong style="color:var(--primary);">${formatNT(p.price)} → ${formatNT(st.num)}</strong>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }
      return '';
    };

    const renderPriceEditorSection = ({ title, showRefreshBtn = false }) => {
      const states = data.products.map(p => ({ p, st: getDadPriceState(p) }));
      const invalidItems = states.filter(x => !x.st.isValid);
      const changedItems = states.filter(x => x.st.isValid && x.st.isChanged);
      const canSave = !busy && invalidItems.length === 0 && changedItems.length > 0;
      const summaryHtml = buildPriceSummaryHtml(invalidItems, changedItems);
      const saveBtnHtml = busy
        ? '儲存中...'
        : invalidItems.length > 0
          ? '請先修正上方紅框價格'
          : changedItems.length > 0
            ? `<span class="inline-icon-label">${CUST_SVG.check}<span>確認更新網站價格（共 ${changedItems.length} 項）</span></span>`
            : '各水果價格已同步（輸入新價即可儲存）';

      return `
        <section class="card stack-md">
          <div class="row-between" style="align-items:flex-start;">
            <div class="stack-sm" style="gap:4px;">
              <h2 class="title-lg inline-icon-label">${CUST_SVG.tag}<span>${escapeHtml(title)}</span></h2>
              <p class="text-xs muted">可直接點數字框輸入各水果單價，或點加減鈕微調；儲存後公開訂購頁立即更新。</p>
            </div>
            ${showRefreshBtn ? `<button type="button" id="btn-refresh" class="btn-sm" style="flex-shrink:0;" ${busy ? 'disabled' : ''}>重新整理</button>` : ''}
          </div>

          <div class="stack-sm">
            ${states.map(({ p, st }) => {
              const cardCls = !st.isValid ? 'is-error' : st.isChanged ? 'is-changed' : '';
              return `
                <div class="surface-soft stack-sm dad-price-card ${cardCls}" data-price-card="${p.id}" style="gap:8px;">
                  <div class="row-between" style="gap:8px;align-items:center;">
                    <div class="row" style="gap:6px;flex-wrap:wrap;min-width:0;">
                      <strong class="title-md">${escapeHtml(p.name)}</strong>
                      ${p.crop === '限量蔬果' ? '<span class="badge badge-warning">限量</span>' : ''}
                    </div>
                    <div class="row" style="gap:6px;flex-shrink:0;">
                      <span class="text-xs muted tabular">原價 ${formatNT(p.price)} / ${escapeHtml(p.unit)}</span>
                      <button type="button" data-price-reset="${p.id}" class="dad-price-reset btn-sm ${st.isChanged || !st.isValid ? '' : 'hidden'}" style="min-height:30px;padding:2px 8px;" ${busy ? 'disabled' : ''}>還原原價</button>
                    </div>
                  </div>

                  <div class="dad-price-input-row">
                    <span class="dad-price-prefix">NT$</span>
                    <input
                      type="text"
                      inputmode="numeric"
                      pattern="[0-9]*"
                      maxlength="5"
                      autocomplete="off"
                      class="dad-price-input tabular"
                      data-price-input="${p.id}"
                      value="${escapeHtml(st.rawText)}"
                      aria-label="${escapeHtml(p.name)} 價格（新台幣）"
                      ${busy ? 'disabled' : ''}
                    />
                    <span class="dad-price-unit">/ ${escapeHtml(p.unit)}</span>
                  </div>

                  <div class="dad-price-quick-row">
                    <button type="button" data-price-adj="${p.id}" data-delta="-50" class="dad-price-adj btn-md" ${busy ? 'disabled' : ''}>−50</button>
                    <button type="button" data-price-adj="${p.id}" data-delta="-10" class="dad-price-adj btn-md" ${busy ? 'disabled' : ''}>−10</button>
                    <button type="button" data-price-adj="${p.id}" data-delta="10" class="dad-price-adj btn-primary btn-md" ${busy ? 'disabled' : ''}>+10</button>
                    <button type="button" data-price-adj="${p.id}" data-delta="50" class="dad-price-adj btn-soft btn-md" ${busy ? 'disabled' : ''}>+50</button>
                  </div>

                  <div class="dad-price-feedback" data-price-feedback="${p.id}">
                    ${buildPriceFeedbackHtml(p, st)}
                  </div>
                </div>
              `;
            }).join('')}
          </div>

          <div id="dad-price-summary" class="${summaryHtml ? '' : 'hidden'}">${summaryHtml}</div>

          <button type="button" id="btn-save-prices" class="btn-primary btn-dad btn-full" ${canSave ? '' : 'disabled'}>
            ${saveBtnHtml}
          </button>
        </section>
      `;
    };

    const renderHarvestTab = () => `
      <!-- 今日已輸入總覽（一眼看清今天已經輸入了多少） -->
      <section class="card stack-sm" style="border-color:var(--primary);border-width:1.5px;">
        <div class="row-between">
          <div class="row" style="gap:8px;">
            <strong class="title-md inline-icon-label">${CUST_SVG.clipboard}<span>今日產量回報狀態</span></strong>
            <span class="badge badge-primary">${escapeHtml(todayLabel)}</span>
          </div>
          <button type="button" id="btn-refresh" class="btn-sm" ${busy ? 'disabled' : ''}>重新整理</button>
        </div>
        ${todayReportedItems.length === 0 ? `
          <div class="surface-soft text-sm muted">今日尚未輸入新採產量（目前網站尚有總庫存 <strong class="tabular" style="color:var(--text);">${totalCurrentStock}</strong> 箱/份）。</div>
        ` : `
          <div class="surface-soft stack-sm" style="gap:6px;background:#edf5ef;border-color:#bdd9c6;">
            <div class="text-sm" style="font-weight:800;color:var(--primary);">
              今天已輸入合計：<span class="tabular" style="font-size:1.1rem;">${totalTodaySaved}</span> 箱/份
            </div>
            <div class="dad-today-summary-list">
              ${todayReportedItems.map(x => `
                <span class="badge badge-success tabular">${escapeHtml(x.p.name)}：今日 ${x.qty} ${x.p.unit}</span>
              `).join('')}
            </div>
          </div>
        `}
      </section>

      <!-- ① 今日新採產量輸入 -->
      <section class="card stack-md">
        <div class="stack-sm" style="gap:4px;">
          <h1 class="title-lg">① 輸入今日產量</h1>
          <p class="text-xs muted">早午分批採收直接往上加，系統會自動把「新增的數量」加到網站總庫存。</p>
        </div>

        <div class="stack-sm">
          ${data.products.map(p => {
            const saved = getSavedTodayQty(p.id);
            const draft = dadTodayDraft[p.id];
            const diff = draft - saved;
            const minAllowed = Math.max(0, saved - p.stock);
            const wlCnt = (data.waitlistCounts && data.waitlistCounts[p.id]) || 0;

            return `
              <div class="surface-soft stack-sm" style="border-color:${diff !== 0 ? 'var(--primary)' : 'var(--border)'};border-width:${diff !== 0 ? '2px' : '1px'};">
                <div class="row-between" style="align-items:flex-start;">
                  <div class="row" style="gap:6px;flex-wrap:wrap;">
                    <strong class="title-md">${escapeHtml(p.name)}</strong>
                    <span class="badge tabular">${formatNT(p.price)} / ${escapeHtml(p.unit)}</span>
                    ${wlCnt > 0 ? `<span class="badge badge-warning">${wlCnt} 人排隊</span>` : ''}
                  </div>
                  ${diff !== 0 ? `<button type="button" data-reset-item="${p.id}" class="dad-reset-item btn-sm" style="min-height:30px;padding:2px 10px;">取消調整</button>` : ''}
                </div>

                <!-- 雙數據防呆對照：清楚區分「今日已輸入」與「網站總庫存」 -->
                <div class="dad-metric-pair">
                  <div class="dad-metric-box highlight-today">
                    <span class="dad-metric-label">今日已輸入產量</span>
                    <div class="dad-metric-val tabular" style="color:var(--primary);">
                      ${saved} ${p.unit}
                      ${diff !== 0 ? `<span class="text-sm" style="color:${diff > 0 ? 'var(--primary)' : 'var(--warning)'};"> → ${draft} ${p.unit}</span>` : ''}
                    </div>
                  </div>
                  <div class="dad-metric-box">
                    <span class="dad-metric-label">網站可賣總庫存</span>
                    <div class="dad-metric-val tabular">
                      ${p.stock} ${p.unit}
                      ${diff !== 0 ? `<span class="text-sm" style="color:${diff > 0 ? 'var(--primary)' : 'var(--warning)'};"> → ${p.stock + diff} ${p.unit}</span>` : ''}
                    </div>
                  </div>
                </div>

                <div class="dad-ctrl-grid">
                  <button type="button" data-adj="${p.id}" data-delta="-1" class="dad-adj btn-square-dad" ${draft <= minAllowed ? 'disabled' : ''}>−</button>
                  <div class="qty-big tabular" style="color:${diff !== 0 ? 'var(--primary)' : draft > 0 ? 'var(--text)' : 'var(--muted)'};">${draft}</div>
                  <button type="button" data-adj="${p.id}" data-delta="1" class="dad-adj btn-primary btn-square-dad">+1</button>
                  <button type="button" data-adj="${p.id}" data-delta="3" class="dad-adj btn-soft btn-dad">+3</button>
                  <button type="button" data-adj="${p.id}" data-delta="5" class="dad-adj btn-soft btn-dad">+5</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <button type="button" id="btn-dad-save" class="btn-primary btn-dad btn-full" ${busy || changes.length === 0 ? 'disabled' : ''}>
          ${busy ? '儲存中...' : changes.length > 0 ? `<span class="inline-icon-label">${CUST_SVG.check}<span>確認儲存今日產量（${changes.map(c => `${c.p.crop}${c.diff > 0 ? '+' + c.diff : c.diff}`).join('、')}）</span></span>` : '已同步（點上方 − / + 調整今日產量）'}
        </button>

        ${latestUndoable ? (() => {
          const remainMin = Math.max(1, Math.ceil((UNDO_WINDOW_MS - (nowMs - latestUndoable.timestamp)) / 60000));
          return `
            <div class="surface-soft row-between text-sm" style="border-color:var(--warning);background:var(--warning-bg);">
              <span><strong class="tabular">${escapeHtml(latestUndoable.time)}</strong> ${escapeHtml(latestUndoable.summary)}</span>
              <button type="button" data-revert="${latestUndoable.id}" class="btn-revert btn-sm" ${busy ? 'disabled' : ''}>誤按撤銷（剩 ${remainMin} 分）</button>
            </div>
          `;
        })() : ''}
      </section>

      <!-- ② 輸入各水果今日價格（直接鍵盤輸入＋快捷微調） -->
      ${renderPriceEditorSection({ title: '② 輸入各水果今日價格', showRefreshBtn: false })}

      <!-- ③ 現場客人購買／調整總庫存（防呆區，不影響今日產量紀錄） -->
      <section class="card stack-md">
        <div class="stack-sm" style="gap:4px;">
          <h2 class="title-lg">③ 現場客人買走・調整總庫存</h2>
          <div class="seasonal-note" style="margin-top:2px;">
            <strong>防呆提醒：</strong>現場有客人直接來買時從這裡扣「網站總庫存」，<strong>不會改動上方「今日已輸入產量」</strong>，方便您清楚核對今天採收總數（誤按 10 分內也可撤銷）。
          </div>
        </div>

        <div class="stack-sm">
          ${data.products.map(p => {
            const savedToday = getSavedTodayQty(p.id);
            const isConfirming = dadConfirmDeduct && dadConfirmDeduct.productId === p.id;
            const confirmMode = isConfirming ? dadConfirmDeduct.mode : '';
            return `
              <div class="surface-soft stack-sm" style="gap:8px;">
                <div class="row-between">
                  <div class="stack-sm" style="gap:2px;">
                    <strong class="text-sm">${escapeHtml(p.name)}</strong>
                    <div class="row text-xs muted tabular" style="gap:10px;">
                      <span>今日已輸入：<strong style="color:var(--primary);">${savedToday}</strong> ${p.unit}</span>
                      <span>網站總庫存：<strong style="color:var(--text);">${p.stock}</strong> ${p.unit}</span>
                    </div>
                  </div>
                  <div class="row" style="gap:6px;flex-shrink:0;">
                    <button type="button" data-ask-deduct="${p.id}" data-mode="one" class="btn-ask-deduct btn-sm" ${busy || p.stock <= 0 ? 'disabled' : ''}>現場 −1</button>
                    <button type="button" data-ask-deduct="${p.id}" data-mode="zero" class="btn-ask-deduct btn-danger btn-sm" ${busy || p.stock <= 0 ? 'disabled' : ''}>售完歸零</button>
                  </div>
                </div>

                ${isConfirming ? `
                  <div class="dad-confirm-bar">
                    <div class="text-sm inline-icon-label" style="font-weight:800;color:var(--danger);">
                      ${CUST_SVG.warnCurrent}
                      <span>${confirmMode === 'zero'
                        ? `確定將「${escapeHtml(p.name)}」總庫存歸零（一次扣 ${p.stock} ${p.unit}）？`
                        : `確定從「${escapeHtml(p.name)}」總庫存扣 1 ${p.unit}？（總庫存 ${p.stock} → ${Math.max(0, p.stock - 1)} ${p.unit}）`}</span>
                    </div>
                    <div class="grid-2" style="grid-template-columns:1fr 1fr;gap:8px;">
                      <button type="button" id="btn-cancel-deduct" class="btn-md">取消</button>
                      <button type="button" data-confirm-deduct="${p.id}" data-mode="${confirmMode}" class="btn-confirm-deduct btn-danger btn-md" ${busy ? 'disabled' : ''}>
                        ${busy ? '處理中...' : `<span class="inline-icon-label">${CUST_SVG.checkSm}<span>${confirmMode === 'zero' ? '確定歸零' : '確定扣 1'}</span></span>`}
                      </button>
                    </div>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>

        <hr class="divider" />
        <div>
          <button type="button" id="toggle-history" class="btn-sm inline-icon-label">
            <svg class="ui-svg-icon is-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${showHarvestHistory ? '<polyline points="6 9 12 15 18 9"/>' : '<polyline points="9 6 15 12 9 18"/>'}</svg>
            <span>檢視採收與扣數紀錄（${sortedDates.length} 天）</span>
          </button>
          ${showHarvestHistory && sortedDates.length > 0 ? `
            <div class="stack-sm" style="margin-top:10px;">
              ${sortedDates.map(dk => {
                const dayMap = (data.dailyHarvest && data.dailyHarvest[dk]) || {};
                const daySum = Object.values(dayMap).reduce((a, b) => a + Number(b || 0), 0);
                return `
                  <div class="surface-soft stack-sm text-xs" style="gap:6px;">
                    <div class="row-between" style="font-weight:700;">
                      <span>${escapeHtml(formatDateLabel(dk))}</span>
                      <span class="muted tabular">當日採收合計 ${daySum} 箱/份</span>
                    </div>
                    ${logsByDate[dk].map(hl => `
                      <div class="row-between ${hl.reverted ? 'muted' : ''}" style="${hl.reverted ? 'text-decoration:line-through;opacity:0.6;' : ''}">
                        <span><strong class="tabular">${escapeHtml(hl.time)}</strong> ${escapeHtml(hl.summary)}</span>
                        ${hl.reverted ? '<span>已撤銷</span>' : ''}
                      </div>
                    `).join('')}
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}
        </div>
      </section>

      <!-- ④ 順手採・臨時限量蔬果上架（填菜名／數量／單位／價格立即開賣，詳細介紹之後試算表補齊） -->
      <section class="card stack-md">
        <div class="row-between" style="align-items:flex-start;">
          <div class="stack-sm" style="gap:4px;">
            <h2 class="title-lg">④ 順手採・臨時限量蔬果上架</h2>
            <p class="text-xs muted">填菜名、數量與單位就會立刻上架到公開頁「限量蔬果」區；照片與介紹可之後從 Google 試算表補填。</p>
          </div>
          <button type="button" id="toggle-limited-add" class="btn-md ${showLimitedAddPanel ? '' : 'btn-primary'}" style="flex-shrink:0;">
            ${showLimitedAddPanel ? '收合表單' : '＋ 臨時加菜'}
          </button>
        </div>

        ${showLimitedAddPanel ? `
          <div class="surface-soft stack-md">
            <div>
              <label class="field-label" for="lim-name">蔬果名稱 *</label>
              <input id="lim-name" type="text" placeholder="例如：高山高麗菜、山苦瓜、紅心芭樂" value="${escapeHtml(dadLimitedDraft.name || '')}" />
            </div>

            <div>
              <span class="field-label">採收上架數量（與單位）</span>
              <div class="dad-ctrl-grid" style="grid-template-columns:46px minmax(44px,1fr) 1fr 1fr 1fr;">
                <button type="button" data-lim-qty="-1" class="dad-lim-qty btn-square-dad" ${(dadLimitedDraft.qty || 1) <= 1 ? 'disabled' : ''}>−</button>
                <div class="qty-big tabular" style="color:var(--primary);">${dadLimitedDraft.qty || 1}</div>
                <button type="button" data-lim-qty="1" class="dad-lim-qty btn-primary btn-square-dad">+1</button>
                <button type="button" data-lim-qty="2" class="dad-lim-qty btn-soft btn-dad">+2</button>
                <button type="button" data-lim-qty="3" class="dad-lim-qty btn-soft btn-dad">+3</button>
              </div>
            </div>

            <div>
              <span class="field-label">販售單位</span>
              <div class="dad-chip-group">
                ${['把', '顆', '袋', '斤', '份'].map(u => `
                  <button type="button" data-lim-unit="${u}" class="dad-lim-unit dad-chip-btn ${dadLimitedDraft.unit === u ? 'active' : ''}">${u}</button>
                `).join('')}
              </div>
            </div>

            ${(() => {
              const limPriceText = dadLimitedDraft.priceText !== undefined ? String(dadLimitedDraft.priceText) : String(dadLimitedDraft.price || 80);
              const limPriceNum = Number(limPriceText);
              const limPriceValid = limPriceText !== '' && Number.isInteger(limPriceNum) && limPriceNum >= 10 && limPriceNum <= 99999;
              return `
            <div class="stack-sm" style="gap:8px;">
              <div class="row-between">
                <label class="field-label" for="lim-price-input" style="margin-bottom:0;">參考單價（可自由輸入）</label>
                <strong id="lim-price-display" class="title-md tabular" style="color:${limPriceValid ? 'var(--primary)' : 'var(--danger)'};">${limPriceValid ? `NT$ ${limPriceNum} / ${escapeHtml(dadLimitedDraft.unit || '把')}` : '請輸入單價'}</strong>
              </div>
              <div class="dad-price-input-row">
                <span class="dad-price-prefix">NT$</span>
                <input
                  id="lim-price-input"
                  type="text"
                  inputmode="numeric"
                  pattern="[0-9]*"
                  maxlength="5"
                  autocomplete="off"
                  class="dad-price-input tabular ${limPriceValid ? '' : 'is-error'}"
                  value="${escapeHtml(limPriceText)}"
                  aria-label="限量蔬果單價（新台幣）"
                />
                <span class="dad-price-unit">/ ${escapeHtml(dadLimitedDraft.unit || '把')}</span>
              </div>
              <div id="lim-price-error" class="dad-price-err text-xs inline-icon-label ${limPriceValid ? 'hidden' : ''}">${CUST_SVG.warnCurrent}<span>價格須為 10 ～ 99,999 元整數</span></div>
              <div class="dad-chip-group">
                ${[50, 80, 100, 150].map(pr => `
                  <button type="button" data-lim-price-set="${pr}" class="dad-lim-price dad-chip-btn ${limPriceValid && limPriceNum === pr ? 'active' : ''}">$${pr}</button>
                `).join('')}
                <button type="button" data-lim-price-delta="-10" class="dad-lim-price dad-chip-btn">−$10</button>
                <button type="button" data-lim-price-delta="10" class="dad-lim-price dad-chip-btn">+$10</button>
              </div>
            </div>`;
            })()}

            <button type="button" id="btn-add-limited" class="btn-primary btn-dad btn-full" ${busy ? 'disabled' : ''}>
              ${busy ? '上架處理中...' : `<span class="inline-icon-label">${CUST_SVG.check}<span>立即上架到「限量蔬果」區</span></span>`}
            </button>
          </div>
        ` : ''}

        ${limitedProducts.length > 0 ? `
          <div class="stack-sm">
            <div class="text-xs muted" style="font-weight:700;">目前已上架的限量蔬果（${limitedProducts.length} 項）</div>
            ${limitedProducts.map(lp => {
              const hasAdminDetail = Boolean(lp.imageUrl || lp.description || lp.spec);
              const isConfirmingArch = dadConfirmArchive === lp.id;
              return `
                <div class="surface-soft stack-sm" style="gap:8px;">
                  <div class="row-between" style="align-items:flex-start;">
                    <div class="stack-sm" style="gap:3px;">
                      <div class="row" style="gap:6px;">
                        <strong class="text-sm">${escapeHtml(lp.name)}</strong>
                        <span class="badge ${hasAdminDetail ? 'badge-success' : 'badge-warning'}">${hasAdminDetail ? '已補齊介紹' : '待試算表補圖文'}</span>
                      </div>
                      <div class="row text-xs muted tabular" style="gap:10px;">
                        <span>單價：<strong style="color:var(--text);">${formatNT(lp.price)}</strong> / ${escapeHtml(lp.unit)}</span>
                        <span>剩餘庫存：<strong style="color:var(--primary);">${lp.stock}</strong> ${escapeHtml(lp.unit)}</span>
                      </div>
                    </div>
                    <button type="button" data-ask-archive="${lp.id}" class="btn-ask-archive btn-danger btn-sm" style="flex-shrink:0;" ${busy ? 'disabled' : ''}>下架</button>
                  </div>

                  ${isConfirmingArch ? `
                    <div class="dad-confirm-bar">
                      <div class="text-sm inline-icon-label" style="font-weight:800;color:var(--danger);">
                        ${CUST_SVG.warnCurrent}
                        <span>確定將「${escapeHtml(lp.name)}」從網站下架？（試算表資料會保留，不會刪除歷史訂單）</span>
                      </div>
                      <div class="grid-2" style="grid-template-columns:1fr 1fr;gap:8px;">
                        <button type="button" id="btn-cancel-archive" class="btn-md">取消</button>
                        <button type="button" data-confirm-archive="${lp.id}" class="btn-confirm-archive btn-danger btn-md" ${busy ? 'disabled' : ''}>
                          ${busy ? '下架中...' : `<span class="inline-icon-label">${CUST_SVG.checkSm}<span>確定下架</span></span>`}
                        </button>
                      </div>
                    </div>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>
        ` : `
          <div class="surface-soft text-xs muted">目前沒有臨時上架的限量蔬果；有零星採收時可點右上角「＋ 臨時加菜」。</div>
        `}
      </section>
    `;

    const renderOrdersTab = () => `
      <section class="card stack-md">
        <div class="row-between">
          <h1 class="title-lg inline-icon-label">${CUST_SVG.box}<span>訂單明細專區</span></h1>
          <button type="button" id="btn-refresh" class="btn-sm" ${busy ? 'disabled' : ''}>重新整理</button>
        </div>

        <div class="dad-order-subtabs">
          <button type="button" data-order-subtab="pending" class="dad-order-subtab btn-md ${dadOrderSubTab === 'pending' ? 'btn-primary' : ''}">
            待裝箱／待出貨（${pending.length}）
          </button>
          <button type="button" data-order-subtab="shipped" class="dad-order-subtab btn-md ${dadOrderSubTab === 'shipped' ? 'btn-primary' : ''}">
            已完成出貨（${shipped.length}）
          </button>
        </div>

        ${dadOrderSubTab === 'pending' ? `
          ${pendingSummaryList.length > 0 ? `
            <div class="surface-soft stack-sm" style="gap:6px;background:#edf5ef;border-color:#bdd9c6;">
              <div class="text-sm inline-icon-label" style="font-weight:800;color:var(--primary);">${CUST_SVG.clipboard}<span>所有待出貨商品總計（備貨用）</span></div>
              <div class="stack-sm" style="gap:4px;">
                ${pendingSummaryList.map(s => `
                  <div class="row-between text-sm">
                    <strong>• ${escapeHtml(s.name)}</strong>
                    <span class="badge badge-primary tabular">共 ${s.qty} ${escapeHtml(s.unit)}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}

          ${pending.length === 0 ? `
            <div class="surface-soft" style="text-align:center;padding:30px;">
              <strong style="color:var(--success);">目前沒有待出貨訂單</strong>
            </div>
          ` : `
            <div class="stack-md">
              ${pending.map(o => {
                const phoneText = formatDisplayPhone(o.phone);
                const last5Text = formatLast5Display(o.last5);
                return `
                <article class="surface-soft stack-sm" style="border-width:1.5px;">
                  <!-- 訂購人資訊 -->
                  <div class="row-between" style="align-items:flex-start;">
                    <div class="stack-sm" style="gap:3px;">
                      <div class="row" style="gap:8px;">
                        <span class="badge">訂購人</span>
                        <strong class="title-lg">${escapeHtml(o.customerName)}</strong>
                      </div>
                      <div class="text-sm">
                        電話：<a class="dad-phone-link tabular" href="tel:${escapeHtml(phoneText.replace(/[^\d+]/g, ''))}">${escapeHtml(phoneText)}</a>
                      </div>
                      <div class="text-xs muted tabular">${escapeHtml(o.id)} ・ ${escapeHtml(o.shipBatchLabel || '')}</div>
                    </div>
                    <div style="text-align:right;">
                      ${o.paymentMethod === 'cash'
                        ? `<span class="badge">收現 ${formatNT(o.total)}</span>`
                        : o.paymentVerified
                          ? `<span class="badge badge-success inline-icon-label">${CUST_SVG.checkSm}<span>已收款</span></span>`
                          : `<span class="badge badge-warning">待對帳（${escapeHtml(last5Text || '未填')}）</span>`}
                    </div>
                  </div>

                  <!-- 訂購商品明細（專屬清晰區塊） -->
                  <div class="card stack-sm" style="padding:12px;gap:8px;">
                    <div class="text-xs muted" style="font-weight:700;">訂購商品明細</div>
                    ${o.items.map(it => `
                      <div class="row-between" style="align-items:center;">
                        <div class="stack-sm" style="gap:1px;">
                          <strong class="title-md">• ${escapeHtml(it.name)}</strong>
                          ${it.price ? `<span class="text-xs muted tabular">${formatNT(it.price)} / ${escapeHtml(it.unit || '箱')}</span>` : ''}
                        </div>
                        <span class="badge badge-primary tabular" style="font-size:0.95rem;padding:5px 12px;">× ${it.qty} ${escapeHtml(it.unit || '箱')}</span>
                      </div>
                    `).join('')}
                    <hr class="divider-dashed" />
                    <div class="row-between text-sm">
                      <span class="muted">含運費總計（運費 ${o.shippingFee > 0 ? formatNT(o.shippingFee) : '免運'}）</span>
                      <strong class="title-md tabular">${formatNT(o.total)}</strong>
                    </div>
                  </div>

                  <!-- 配送與備註 -->
                  <div class="text-sm stack-sm" style="gap:6px;">
                    <div class="row-between" style="align-items:flex-start;">
                      <span style="flex:1;min-width:180px;"><strong>${escapeHtml(o.shippingLabel)}</strong>：${escapeHtml(o.address)}</span>
                      <button type="button" data-copy-addr="${escapeHtml(`${o.customerName} ${phoneText} ${o.address}`)}" class="btn-copy-addr btn-sm" style="flex-shrink:0;">複製寄件</button>
                    </div>
                    ${o.note ? `<div class="seasonal-note" style="padding:6px 10px;"><strong>客人備註：</strong>${escapeHtml(o.note)}</div>` : ''}
                  </div>

                  <div>
                    <label class="field-label" style="margin-bottom:4px;">物流單號／配送備註（出貨時會一起發 LINE 給客人）</label>
                    <input
                      type="text"
                      class="order-tracking-input"
                      data-track-order="${escapeHtml(o.id)}"
                      value="${escapeHtml(orderTrackingDraft[o.id] ?? o.trackingInfo ?? '')}"
                      placeholder="${o.shippingType === 'pickup' ? '例：已備妥，下午 4 點可到果園取貨' : '例：黑貓宅急便 1234-5678-9012'}"
                    />
                  </div>

                  <div class="grid-2" style="grid-template-columns:1fr 1fr;gap:8px;">
                    ${o.status === 'pending'
                      ? `<button type="button" data-pack="${o.id}" class="btn-pack btn-dad" ${busy ? 'disabled' : ''}><span class="inline-icon-label">${CUST_SVG.box}<span>已裝箱</span></span></button>`
                      : `<button type="button" class="btn-soft btn-dad" disabled><span class="inline-icon-label">${CUST_SVG.checkSm}<span>已裝箱完成</span></span></button>`}
                    <button type="button" data-ship="${o.id}" class="btn-ship btn-success btn-dad" ${busy ? 'disabled' : ''}><span class="inline-icon-label">${CUST_SVG.truck}<span>已出貨</span></span></button>
                  </div>
                </article>
              `;
              }).join('')}
            </div>
          `}
        ` : `
          ${shipped.length === 0 ? `
            <div class="surface-soft text-sm muted" style="text-align:center;padding:28px;">尚無已完成出貨的訂單</div>
          ` : `
            <div class="stack-sm">
              ${shipped.map(o => {
                const phoneText = formatDisplayPhone(o.phone);
                return `
                <article class="surface-soft stack-sm text-sm" style="gap:6px;">
                  <div class="row-between">
                    <div>
                      <strong class="title-md">${escapeHtml(o.customerName)}</strong>
                      <span class="text-xs muted tabular" style="margin-left:6px;">${escapeHtml(phoneText)}</span>
                    </div>
                    <span class="badge badge-success inline-icon-label">${CUST_SVG.checkSm}<span>已出貨</span></span>
                  </div>
                  <div class="text-xs muted tabular">${escapeHtml(o.id)} ・ ${escapeHtml(o.shippingLabel)} ・ ${formatNT(o.total)}</div>
                  <div class="card" style="padding:8px 10px;">
                    ${o.items.map(i => `<div class="row-between text-sm"><span>• ${escapeHtml(i.name)}</span><strong class="tabular">× ${i.qty} ${escapeHtml(i.unit || '箱')}</strong></div>`).join('')}
                  </div>
                  ${o.trackingInfo ? `<div class="text-xs muted">配送資訊：${escapeHtml(o.trackingInfo)}</div>` : ''}
                </article>
              `;
              }).join('')}
            </div>
          `}
        `}
      </section>
    `;

    const renderSettingsTab = () => {
      return `
        ${renderPriceEditorSection({ title: '調整各水果今日價格', showRefreshBtn: true })}

        <section class="card stack-md">
          <h2 class="title-lg inline-icon-label">${CUST_SVG.truck}<span>配送資訊與運費設定</span></h2>
          <form id="dad-shipping-form" class="stack-sm">
            <div class="grid-2">
              <div>
                <label class="field-label" for="ship-amb-fee">常溫宅配運費（NT$）</label>
                <input id="ship-amb-fee" type="tel" value="${data.shop.shippingRules.ambient.fee}" />
              </div>
              <div>
                <label class="field-label" for="ship-amb-free">常溫免運門檻（NT$，0=不免運）</label>
                <input id="ship-amb-free" type="tel" value="${data.shop.shippingRules.ambient.freeThreshold}" />
              </div>
              <div>
                <label class="field-label" for="ship-chl-fee">冷藏宅配運費（NT$）</label>
                <input id="ship-chl-fee" type="tel" value="${data.shop.shippingRules.chilled.fee}" />
              </div>
              <div>
                <label class="field-label" for="ship-chl-free">冷藏免運門檻（NT$）</label>
                <input id="ship-chl-free" type="tel" value="${data.shop.shippingRules.chilled.freeThreshold}" />
              </div>
            </div>
            <div>
              <label class="field-label" for="ship-cutoff">每日宅配截單時間（24 小時制，例：14 代表 14:00）</label>
              <input id="ship-cutoff" type="tel" value="${data.shop.cutoffHour}" />
            </div>
            <div>
              <label class="field-label" for="ship-notice">配送／自取公告（顯示於訂購頁）</label>
              <input id="ship-notice" type="text" value="${escapeHtml(data.shop.shippingNotice || '')}" placeholder="例：週日黑貓休配，順延週一寄出" />
            </div>
            <button type="submit" class="btn-primary btn-dad btn-full" ${busy ? 'disabled' : ''}>
              ${busy ? '儲存中...' : `<span class="inline-icon-label">${CUST_SVG.check}<span>儲存配送與運費設定</span></span>`}
            </button>
          </form>
        </section>
      `;
    };

    return `
      <div class="stack-md">
        <!-- 專屬分頁導覽列（手機固定頂部，一鍵切換產量／訂單明細／價格配送） -->
        <nav class="dad-tabs" aria-label="峰爸工作台分頁">
          <button type="button" data-dad-tab="harvest" class="dad-tab-btn ${dadTab === 'harvest' ? 'active' : ''}">
            <span class="inline-icon-label">${CUST_SVG.leaf}<span>產量庫存</span></span>
          </button>
          <button type="button" data-dad-tab="orders" class="dad-tab-btn ${dadTab === 'orders' ? 'active' : ''}">
            <span class="row" style="gap:4px;justify-content:center;">
              <span class="inline-icon-label">${CUST_SVG.box}<span>訂單明細</span></span>
              ${pending.length > 0 ? `<span class="dad-tab-badge tabular">${pending.length}</span>` : ''}
            </span>
          </button>
          <button type="button" data-dad-tab="settings" class="dad-tab-btn ${dadTab === 'settings' ? 'active' : ''}">
            <span class="inline-icon-label">${CUST_SVG.tag}<span>價格配送</span></span>
          </button>
        </nav>

        <!-- 頂部 3 項即時速覽 -->
        <section class="grid-3">
          <button type="button" data-dad-tab="orders" class="card" style="padding:12px;text-align:left;width:100%;">
            <div class="text-xs muted">待出貨訂單</div>
            <div class="title-xl tabular" style="margin-top:3px;color:${pending.length > 0 ? 'var(--warning)' : 'var(--success)'};">${pending.length} <span class="text-xs muted">筆</span></div>
          </button>
          <div class="card" style="padding:12px;">
            <div class="text-xs muted">${escapeHtml(todayLabel.split(' ')[0])} 已輸入</div>
            <div class="title-xl tabular" style="margin-top:3px;color:var(--primary);">${totalTodaySaved} <span class="text-xs muted">箱/份</span></div>
          </div>
          <div class="card" style="padding:12px;">
            <div class="text-xs muted">網站總庫存</div>
            <div class="title-xl tabular" style="margin-top:3px;">${totalCurrentStock} <span class="text-xs muted">箱/份</span></div>
          </div>
        </section>

        ${dadTab === 'orders' ? renderOrdersTab() : dadTab === 'settings' ? renderSettingsTab() : renderHarvestTab()}
      </div>
    `;
  }

  // ==================== 視角 3：管理者對帳與自動文案 ====================
  function renderAdminView() {
    if (!data.roleAuthorized) {
      return `<div class="card stack-sm" style="text-align:center;padding:36px 20px;">
        <h2 class="title-lg">需要管理者權限</h2>
        <p class="text-sm muted">請確認網址 key 參數是否符合 config 分頁的 ADMIN_ACCESS_KEY。</p>
      </div>`;
    }

    const unverified = (data.orders || []).filter(o => o.paymentMethod === 'transfer' && !o.paymentVerified);
    const inStockLines = data.products.filter(p => p.stock > 0).map(p => `• ${p.name}：NT$${p.price}（剩 ${p.stock} ${p.unit}）`);
    const pubUrl = data.shop.publicOrderUrl || window.location.origin + window.location.pathname;
    const lineCopy = inStockLines.length
      ? `【${data.shop.name}｜今日現採上架】\n東勢新鮮手摘分級上架囉：\n\n${inStockLines.join('\n')}\n\n→ 直接線上訂購（即時看庫存免等電話）：\n${pubUrl}`
      : `【${data.shop.name}｜今日現貨已完售】\n感謝支持！可點網址登記下一批開採通知：\n${pubUrl}`;

    return `
      <div class="stack-lg">
        <header class="card row-between">
          <div>
            <h1 class="title-lg">管理者快速對帳與推播文案</h1>
            <p class="text-xs muted">核對網銀入帳後五碼點一下，爸爸端立即亮綠燈「已收款」。</p>
          </div>
          <button type="button" id="btn-refresh" class="btn-sm" ${busy ? 'disabled' : ''}>重新整理</button>
        </header>

        <section class="card stack-md">
          <div class="row-between">
            <h2 class="title-md">待核對轉帳訂單</h2>
            <span class="badge ${unverified.length ? 'badge-danger' : 'badge-success'} tabular">${unverified.length} 筆待對帳</span>
          </div>
          ${unverified.length === 0 ? `
            <div class="surface-soft text-sm muted">目前所有轉帳訂單皆已完成對帳。</div>
          ` : `
            <div class="stack-sm">
              ${unverified.map(o => {
                const phoneText = formatDisplayPhone(o.phone);
                const last5Text = formatLast5Display(o.last5);
                return `
                <div class="surface-soft row-between">
                  <div class="text-sm">
                    <strong>${escapeHtml(o.customerName)}</strong>（${escapeHtml(o.id)}）— <strong class="tabular">${formatNT(o.total)}</strong>
                    <div class="text-xs muted">手機：<strong class="tabular" style="color:var(--text);">${escapeHtml(phoneText)}</strong> ・ 後五碼：<strong class="tabular" style="color:var(--text);">${escapeHtml(last5Text || '尚未填寫')}</strong> ・ ${escapeHtml(o.createdAt)}</div>
                  </div>
                  <button type="button" data-verify="${o.id}" class="btn-verify btn-success btn-md" ${busy ? 'disabled' : ''}><span class="inline-icon-label">${CUST_SVG.checkSm}<span>確認收款</span></span></button>
                </div>
              `;
              }).join('')}
            </div>
          `}
        </section>

        <section class="card stack-sm">
          <div class="row-between">
            <h2 class="title-md">即時庫存推播文案（LINE / Google Maps 適用）</h2>
            <button type="button" id="copy-broadcast" class="btn-sm">一鍵複製</button>
          </div>
          <pre id="broadcast-text" class="copy-pre">${escapeHtml(lineCopy)}</pre>
        </section>

        <section class="card stack-sm">
          <h2 class="title-md">最近 LINE 通知紀錄</h2>
          ${!(data.lineLogs && data.lineLogs.length) ? `<div class="surface-soft text-xs muted">尚無通知紀錄</div>` : `
            <div class="stack-sm">
              ${data.lineLogs.slice(0, 15).map(l => `
                <div class="surface-soft text-xs stack-sm" style="gap:4px;">
                  <div class="row-between">
                    <span><strong>${escapeHtml(l.target)}</strong> <span class="badge">${escapeHtml(l.status || '')}</span></span>
                    <span class="muted tabular">${escapeHtml(l.time)}</span>
                  </div>
                  <div class="muted" style="white-space:pre-wrap;">${escapeHtml(l.content)}</div>
                </div>
              `).join('')}
            </div>
          `}
        </section>
      </div>
    `;
  }

  // ==================== 動態風格與 Google Fonts 按需載入 ====================
  const FONT_GOOGLE_SPEC = {
    serif: 'Noto+Serif+TC:wght@500;700;900',
    kai: 'LXGW+WenKai+TC:wght@400;700',
    rounded: 'Zen+Maru+Gothic:wght@500;700',
    sans: 'Noto+Sans+TC:wght@400;700;800'
  };
  const loadedFontKeys = new Set();

  function loadGoogleFontIfNeeded(fontKey) {
    const spec = FONT_GOOGLE_SPEC[fontKey];
    if (!spec || loadedFontKeys.has(fontKey)) return;
    loadedFontKeys.add(fontKey);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${spec}&display=swap`;
    document.head.appendChild(link);
  }

  function applyAppearance() {
    document.documentElement.classList.toggle('r3-lock', activeMode === 'customer');
    if (!data || !data.shop) {
      document.body.className = `mode-${activeMode}`;
      return;
    }
    const theme = ['kraft', 'retro', 'mist'].includes(data.shop.themeStyle) ? data.shop.themeStyle : 'kraft';
    const titleFont = FONT_GOOGLE_SPEC[data.shop.titleFont] ? data.shop.titleFont : 'serif';
    const bodyFont = FONT_GOOGLE_SPEC[data.shop.bodyFont] ? data.shop.bodyFont : 'sans';

    document.body.className = `theme-${theme} title-font-${titleFont} body-font-${bodyFont} mode-${activeMode}`;

    // 爸爸端鎖定系統高清晰黑體，其餘角色按需載入 Google Fonts
    if (activeMode !== 'dad') {
      loadGoogleFontIfNeeded(titleFont);
      loadGoogleFontIfNeeded(bodyFont);
    }
  }

  // ==================== 渲染與事件綁定 ====================
  function render() {
    applyAppearance();
    updateDemoBar();
    const root = document.getElementById('app');
    if (activeMode === 'customer') {
      initRoute3StageOnce();
    }
    if (!data) return;

    if (activeMode === 'dad') {
      root.innerHTML = renderDadView();
      bindDadEvents();
    } else if (activeMode === 'admin') {
      root.innerHTML = renderAdminView();
      bindAdminEvents();
    } else {
      const scrollEl = document.getElementById('r3-orchard-scroll');
      const prevScrollTop = scrollEl ? scrollEl.scrollTop : 0;
      const dirEl = document.getElementById('r3-orchard-directory');
      if (dirEl) {
        dirEl.innerHTML = renderCustomerView();
      }
      syncRoute3ShellMeta();
      bindCustomerEvents();
      if (scrollEl) scrollEl.scrollTop = prevScrollTop;
    }
  }

  function updateDemoBar() {
    const bar = document.getElementById('demo-bar');
    if (!IS_DEMO) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    bar.querySelectorAll('[data-demo-role]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.demoRole === activeMode);
    });
    if (data && data.shop) {
      const tf = document.getElementById('demo-title-font');
      const bf = document.getElementById('demo-body-font');
      if (tf) tf.value = data.shop.titleFont || 'serif';
      if (bf) bf.value = data.shop.bodyFont || 'sans';
    }
  }

  async function refreshData(forceResetDraft = false) {
    busy = true;
    render();
    try {
      data = await apiGetBootstrap();
      if (activeMode === 'dad') syncDadDraft(forceResetDraft);
    } catch (err) {
      showToast(err.message || '讀取失敗');
    } finally {
      busy = false;
      render();
    }
  }

  function bindCustomerEvents() {
    const openWaitlistFor = (prod) => {
      if (!prod) return;
      document.getElementById('wl-prod-id').value = prod.id;
      document.getElementById('wl-prod-label').textContent = prod.name;
      const qtyInp = document.getElementById('wl-qty');
      if (qtyInp) qtyInp.value = '1';
      document.querySelectorAll('.wl-qty-ticket').forEach(b => {
        b.classList.toggle('is-selected', b.dataset.wlQty === '1');
      });
      document.getElementById('waitlist-modal').classList.remove('hidden');
    };

    document.getElementById('hero-jump-products')?.addEventListener('click', () => {
      document.getElementById('products-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.getElementById('hero-jump-products-mobile')?.addEventListener('click', () => {
      const targetProd = (data.products || []).find(p => p.stock <= 0) || (data.products || [])[0];
      if (targetProd) {
        openWaitlistFor(targetProd);
      } else {
        document.getElementById('products-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });

    const catStrip = document.getElementById('cust-cat-strip');
    let stripDragSuppressClick = false;
    if (catStrip) {
      catStrip.scrollLeft = catStripScrollLeft;
      catStrip.addEventListener('scroll', () => {
        catStripScrollLeft = catStrip.scrollLeft;
      }, { passive: true });

      let dragging = false;
      let startX = 0;
      let startLeft = 0;
      let moved = false;
      catStrip.addEventListener('pointerdown', e => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        if (e.button !== 0) return;
        dragging = true;
        moved = false;
        stripDragSuppressClick = false;
        startX = e.clientX;
        startLeft = catStrip.scrollLeft;
      });
      catStrip.addEventListener('pointermove', e => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        if (Math.abs(dx) > 4) {
          moved = true;
          stripDragSuppressClick = true;
        }
        if (moved) {
          catStrip.scrollLeft = startLeft - dx;
          catStripScrollLeft = catStrip.scrollLeft;
        }
      });
      const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
          setTimeout(() => { stripDragSuppressClick = false; }, 60);
        }
      };
      catStrip.addEventListener('pointerup', endDrag);
      catStrip.addEventListener('pointercancel', endDrag);
      catStrip.addEventListener('pointerleave', endDrag);
    }

    document.querySelectorAll('.crop-filter').forEach(btn => {
      btn.addEventListener('click', () => {
        if (stripDragSuppressClick) return;
        if (catStrip) catStripScrollLeft = catStrip.scrollLeft;
        cropFilter = btn.dataset.filter;
        render();
        requestAnimationFrame(() => {
          const nextStrip = document.getElementById('cust-cat-strip');
          const activeTab = nextStrip?.querySelector('.orchard-cat-tab.is-active');
          if (activeTab) {
            activeTab.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            setTimeout(() => {
              const latestStrip = document.getElementById('cust-cat-strip');
              if (latestStrip) catStripScrollLeft = latestStrip.scrollLeft;
            }, 220);
          }
        });
      });
    });
    document.querySelectorAll('.cart-inc').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.inc;
        const p = data.products.find(x => x.id === id);
        if (!p) return;
        cart[id] = Math.min((cart[id] || 0) + 1, p.stock);
        render();
      });
    });
    document.querySelectorAll('.cart-dec').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.dec;
        cart[id] = Math.max(0, (cart[id] || 0) - 1);
        render();
      });
    });
    document.querySelectorAll('.ship-radio').forEach(r => {
      r.addEventListener('change', e => {
        customerShipping = e.target.value;
        delete customerFormErrors.address;
        render();
      });
    });
    document.querySelectorAll('.pay-radio').forEach(r => {
      r.addEventListener('change', e => {
        customerPayment = e.target.value;
        if (customerPayment !== 'transfer') delete customerFormErrors.last5;
        render();
      });
    });

    // 即時保留所有表單輸入，且修改錯誤欄位時即時清除紅框（不重繪整頁、不收起手機鍵盤）
    document.querySelectorAll('#order-form [data-form-key]').forEach(inp => {
      inp.addEventListener('input', () => {
        const key = inp.dataset.formKey;
        customerForm[key] = inp.value;
        if (customerFormErrors[key]) {
          delete customerFormErrors[key];
          inp.classList.remove('input-error');
          inp.setAttribute('aria-invalid', 'false');
          const wrap = inp.closest('[data-field-wrap]');
          if (wrap) {
            const lbl = wrap.querySelector('.field-label');
            if (lbl) {
              lbl.classList.remove('has-error');
            }
            const errEl = wrap.querySelector('.field-error');
            if (errEl) errEl.remove();
          }
          if (Object.keys(customerFormErrors).length === 0) {
            document.querySelector('#order-form .form-error-banner')?.remove();
          }
        }
        if (customerFormServerError) {
          customerFormServerError = '';
        }
      });
    });

    const copyBank = document.getElementById('copy-bank');
    if (copyBank) {
      copyBank.addEventListener('click', () => {
        const acct = data.shop.bankInfo.account;
        copyTextReliably(acct, `已複製匯款帳號：${acct}`);
      });
    }
    document.querySelectorAll('.open-wl').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = data.products.find(x => x.id === btn.dataset.wl);
        openWaitlistFor(p);
      });
    });
    const form = document.getElementById('order-form');
    if (form) {
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const c = calcCart();
        if (!c.items.length || busy) return;

        // 同步當下 DOM 數值（涵蓋手機自動填入情境）
        document.querySelectorAll('#order-form [data-form-key]').forEach(inp => {
          customerForm[inp.dataset.formKey] = inp.value;
        });

        const check = validateCustomerForm(c);
        if (!check.valid) {
          customerFormErrors = check.errors;
          customerFormServerError = '';
          render();
          if (check.firstFieldId) {
            const targetEl = document.getElementById(check.firstFieldId);
            if (targetEl) {
              targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
              targetEl.focus({ preventScroll: true });
            }
          }
          showToast('請檢查紅框標示的欄位');
          return;
        }

        customerFormErrors = {};
        customerFormServerError = '';
        busy = true;
        render();
        try {
          const res = await apiPost('createOrder', {
            items: c.items.map(i => ({ productId: i.productId, qty: i.qty })),
            customerName: customerForm.name.trim(),
            phone: formatDisplayPhone(customerForm.phone),
            address: customerForm.address.trim(),
            shippingType: customerShipping,
            paymentMethod: customerPayment,
            last5: customerPayment === 'transfer' ? formatLast5Display(customerForm.last5) : '',
            note: customerForm.note.trim()
          });
          cart = {};
          customerForm = {
            name: lineDisplayName || '',
            phone: '',
            address: '',
            last5: '',
            note: ''
          };
          customerFormErrors = {};
          customerFormServerError = '';
          data = await apiGetBootstrap();
          document.getElementById('om-title').textContent = `訂單編號：${res.order.id}`;
          document.getElementById('om-summary').innerHTML = `
            <div><strong>品項：</strong>${escapeHtml(res.order.itemsText)}</div>
            <div><strong>預計批次：</strong>${escapeHtml(res.order.shipBatchLabel)}</div>
            <div><strong>總金額：</strong><span class="tabular" style="font-weight:900;color:var(--retro-red);">${formatNT(res.order.total)}</span></div>
          `;
          document.getElementById('om-line-preview').textContent = res.order.linePreview;
          document.getElementById('order-modal').classList.remove('hidden');
        } catch (err) {
          const msg = err.message || '下單失敗，請檢查欄位後再試';
          customerFormServerError = msg;
          if (/姓名/.test(msg)) customerFormErrors.name = msg;
          if (/手機|電話/.test(msg)) customerFormErrors.phone = msg;
          if (/地址|自取/.test(msg)) customerFormErrors.address = msg;
          if (/後五碼/.test(msg)) customerFormErrors.last5 = msg;
          showToast(msg);
        } finally {
          busy = false;
          render();
        }
      });
    }
  }

  function bindDadEvents() {
    document.getElementById('btn-refresh')?.addEventListener('click', () => refreshData(true));

    document.querySelectorAll('[data-dad-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.dadTab;
        if (!nextTab) return;
        dadTab = nextTab;
        dadConfirmDeduct = null;
        dadConfirmArchive = null;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    document.querySelectorAll('.dad-order-subtab').forEach(btn => {
      btn.addEventListener('click', () => {
        dadOrderSubTab = btn.dataset.orderSubtab || 'pending';
        render();
      });
    });

    document.querySelectorAll('.dad-adj').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.adj;
        const delta = Number(btn.dataset.delta);
        const p = data.products.find(x => x.id === id);
        if (!p) return;
        const saved = getSavedTodayQty(id);
        const minAllowed = Math.max(0, saved - p.stock);
        dadTodayDraft[id] = Math.max(minAllowed, (dadTodayDraft[id] ?? saved) + delta);
        render();
      });
    });
    document.querySelectorAll('.dad-reset-item').forEach(btn => {
      btn.addEventListener('click', () => {
        dadTodayDraft[btn.dataset.resetItem] = getSavedTodayQty(btn.dataset.resetItem);
        render();
      });
    });
    document.getElementById('btn-dad-save')?.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      render();
      try {
        const res = await apiPost('adjustDailyHarvest', { targets: { ...dadTodayDraft } });
        data = await apiGetBootstrap();
        syncDadDraft(true);
        showToast(res.notifiedCount > 0 ? `已儲存並通知 ${res.notifiedCount} 位排隊客人` : '已儲存今日產量（10 分內可撤銷）');
      } catch (err) {
        showToast(err.message || '儲存失敗');
      } finally {
        busy = false;
        render();
      }
    });
    document.querySelectorAll('.btn-revert').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        render();
        try {
          await apiPost('revertHarvestLog', { invLogId: btn.dataset.revert });
          data = await apiGetBootstrap();
          syncDadDraft(true);
          dadConfirmDeduct = null;
          showToast('已撤銷誤按異動');
        } catch (err) {
          showToast(err.message || '撤銷失敗');
        } finally {
          busy = false;
          render();
        }
      });
    });

    document.getElementById('toggle-history')?.addEventListener('click', () => { showHarvestHistory = !showHarvestHistory; render(); });

    // 現場扣總庫存：兩段式防呆確認
    document.querySelectorAll('.btn-ask-deduct').forEach(btn => {
      btn.addEventListener('click', () => {
        const productId = btn.dataset.askDeduct;
        const mode = btn.dataset.mode === 'zero' ? 'zero' : 'one';
        if (dadConfirmDeduct && dadConfirmDeduct.productId === productId && dadConfirmDeduct.mode === mode) {
          dadConfirmDeduct = null;
        } else {
          dadConfirmDeduct = { productId, mode };
        }
        render();
      });
    });
    document.getElementById('btn-cancel-deduct')?.addEventListener('click', () => {
      dadConfirmDeduct = null;
      render();
    });
    document.querySelectorAll('.btn-confirm-deduct').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        const productId = btn.dataset.confirmDeduct;
        const mode = btn.dataset.mode === 'zero' ? 'zero' : 'one';
        busy = true;
        render();
        try {
          await apiPost('deductStock', { productId, mode });
          dadConfirmDeduct = null;
          data = await apiGetBootstrap();
          syncDadDraft(false);
          showToast(mode === 'zero' ? '已將該品項總庫存歸零（不影響今日產量紀錄）' : '已從總庫存現場扣 1（不影響今日產量紀錄）');
        } catch (err) {
          showToast(err.message || '調整庫存失敗');
        } finally {
          busy = false;
          render();
        }
      });
    });

    const updateDadPriceDom = () => {
      const states = data.products.map(p => ({ p, st: getDadPriceState(p) }));
      const invalidItems = states.filter(x => !x.st.isValid);
      const changedItems = states.filter(x => x.st.isValid && x.st.isChanged);

      states.forEach(({ p, st }) => {
        const card = document.querySelector(`[data-price-card="${p.id}"]`);
        if (card) {
          card.classList.toggle('is-error', !st.isValid);
          card.classList.toggle('is-changed', st.isValid && st.isChanged);
        }
        const resetBtn = document.querySelector(`[data-price-reset="${p.id}"]`);
        if (resetBtn) {
          resetBtn.classList.toggle('hidden', !(st.isChanged || !st.isValid));
        }
        const fb = document.querySelector(`[data-price-feedback="${p.id}"]`);
        if (fb) {
          if (!st.isValid) {
            fb.innerHTML = `<div class="dad-price-err text-xs inline-icon-label">${CUST_SVG.warnCurrent}<span>${escapeHtml(st.errorMsg)}</span></div>`;
          } else if (st.isChanged) {
            fb.innerHTML = `
              <div class="dad-price-ok text-xs tabular">原價 ${formatNT(p.price)} → 新價 ${formatNT(st.num)}（${st.diff > 0 ? '+' + st.diff : st.diff} 元）</div>
              ${st.warnMsg ? `<div class="dad-price-warn text-xs inline-icon-label">${CUST_SVG.warnCurrent}<span>${escapeHtml(st.warnMsg)}</span></div>` : ''}
            `;
          } else {
            fb.innerHTML = '';
          }
        }
      });

      const summaryEl = document.getElementById('dad-price-summary');
      if (summaryEl) {
        if (invalidItems.length > 0) {
          summaryEl.classList.remove('hidden');
          summaryEl.innerHTML = `
            <div class="dad-price-change-summary is-error">
              <div class="text-sm inline-icon-label" style="font-weight:800;color:var(--danger);">
                ${CUST_SVG.warnCurrent}
                <span>有 ${invalidItems.length} 項價格填寫有誤，請先修正紅框處再儲存</span>
              </div>
            </div>
          `;
        } else if (changedItems.length > 0) {
          summaryEl.classList.remove('hidden');
          summaryEl.innerHTML = `
            <div class="dad-price-change-summary">
              <div class="text-xs" style="font-weight:800;color:var(--primary);margin-bottom:4px;">即將更新以下價格（儲存後公開訂購頁立即同步）：</div>
              <div class="stack-sm" style="gap:2px;">
                ${changedItems.map(({ p, st }) => `
                  <div class="row-between text-sm tabular">
                    <span>• ${escapeHtml(p.name)}</span>
                    <strong style="color:var(--primary);">${formatNT(p.price)} → ${formatNT(st.num)}</strong>
                  </div>
                `).join('')}
              </div>
            </div>
          `;
        } else {
          summaryEl.classList.add('hidden');
          summaryEl.innerHTML = '';
        }
      }

      const saveBtn = document.getElementById('btn-save-prices');
      if (saveBtn) {
        const canSave = !busy && invalidItems.length === 0 && changedItems.length > 0;
        saveBtn.disabled = !canSave;
        saveBtn.innerHTML = busy
          ? '儲存中...'
          : invalidItems.length > 0
            ? '請先修正上方紅框價格'
            : changedItems.length > 0
              ? `<span class="inline-icon-label">${CUST_SVG.check}<span>確認更新網站價格（共 ${changedItems.length} 項）</span></span>`
              : '各水果價格已同步（輸入新價即可儲存）';
      }
    };

    document.querySelectorAll('.dad-price-input').forEach(inp => {
      inp.addEventListener('input', () => {
        const id = inp.dataset.priceInput;
        if (!id) return;
        const cleaned = normalizeDigits(inp.value);
        if (inp.value !== cleaned) inp.value = cleaned;
        dadPriceInputText[id] = cleaned;
        if (cleaned !== '') {
          const num = Number(cleaned);
          if (Number.isInteger(num) && num > 0 && num <= 99999) {
            dadPriceDraft[id] = num;
          }
        }
        updateDadPriceDom();
      });
    });

    document.querySelectorAll('.dad-price-reset').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.priceReset;
        const p = data.products.find(x => x.id === id);
        if (!p) return;
        dadPriceDraft[id] = p.price;
        dadPriceInputText[id] = String(p.price);
        render();
      });
    });

    document.querySelectorAll('.dad-price-adj').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.priceAdj;
        const delta = Number(btn.dataset.delta);
        const p = data.products.find(x => x.id === id);
        if (!p) return;
        const st = getDadPriceState(p);
        const base = st.isValid ? st.num : p.price;
        const next = Math.min(99999, Math.max(10, base + delta));
        dadPriceDraft[id] = next;
        dadPriceInputText[id] = String(next);
        render();
      });
    });

    document.getElementById('btn-save-prices')?.addEventListener('click', async () => {
      if (busy) return;
      const states = data.products.map(p => ({ p, st: getDadPriceState(p) }));
      const firstInvalid = states.find(x => !x.st.isValid);
      if (firstInvalid) {
        updateDadPriceDom();
        showToast(`${firstInvalid.p.name}：${firstInvalid.st.errorMsg}`);
        document.querySelector(`[data-price-input="${firstInvalid.p.id}"]`)?.focus();
        return;
      }
      const pricesPayload = {};
      states.forEach(({ p, st }) => {
        pricesPayload[p.id] = st.num;
      });
      busy = true; render();
      try {
        await apiPost('updateProductPrices', { prices: pricesPayload });
        data = await apiGetBootstrap();
        syncDadDraft(true);
        showToast('已更新網站各水果價格');
      } catch (err) {
        showToast(err.message || '更新價格失敗');
      } finally {
        busy = false; render();
      }
    });

    document.getElementById('dad-shipping-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (busy) return;
      busy = true; render();
      try {
        await apiPost('updateShippingSettings', {
          shipping: {
            ambientFee: Number(document.getElementById('ship-amb-fee').value || 0),
            ambientFree: Number(document.getElementById('ship-amb-free').value || 0),
            chilledFee: Number(document.getElementById('ship-chl-fee').value || 0),
            chilledFree: Number(document.getElementById('ship-chl-free').value || 0),
            cutoffHour: Number(document.getElementById('ship-cutoff').value || 14),
            shippingNotice: document.getElementById('ship-notice').value.trim()
          }
        });
        data = await apiGetBootstrap();
        showToast('已更新配送資訊與運費設定');
      } catch (err) {
        showToast(err.message || '更新配送設定失敗');
      } finally {
        busy = false; render();
      }
    });

    document.querySelectorAll('.order-tracking-input').forEach(inp => {
      inp.addEventListener('input', () => {
        orderTrackingDraft[inp.dataset.trackOrder] = inp.value;
      });
    });

    document.querySelectorAll('.btn-copy-addr').forEach(btn => {
      btn.addEventListener('click', () => {
        copyTextReliably(btn.dataset.copyAddr || '', '已複製寄件資訊');
      });
    });
    document.querySelectorAll('.btn-pack').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        busy = true; render();
        try {
          const oid = btn.dataset.pack;
          await apiPost('updateOrderStatus', { orderId: oid, status: 'packed', trackingInfo: (orderTrackingDraft[oid] || '').trim() });
          data = await apiGetBootstrap();
          showToast('已標記裝箱完成');
        } catch (err) { showToast(err.message); } finally { busy = false; render(); }
      });
    });
    document.querySelectorAll('.btn-ship').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        busy = true; render();
        try {
          const oid = btn.dataset.ship;
          await apiPost('updateOrderStatus', { orderId: oid, status: 'shipped', trackingInfo: (orderTrackingDraft[oid] || '').trim() });
          data = await apiGetBootstrap();
          showToast('已出貨並發送含配送資訊的 LINE 通知');
        } catch (err) { showToast(err.message); } finally { busy = false; render(); }
      });
    });

    // ④ 臨時限量蔬果上架與下架（爸爸端）
    document.getElementById('toggle-limited-add')?.addEventListener('click', () => {
      showLimitedAddPanel = !showLimitedAddPanel;
      render();
    });
    document.getElementById('lim-name')?.addEventListener('input', e => {
      dadLimitedDraft.name = e.target.value;
    });
    document.querySelectorAll('.dad-lim-qty').forEach(btn => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.limQty || 0);
        dadLimitedDraft.qty = Math.max(1, Number(dadLimitedDraft.qty || 1) + delta);
        render();
      });
    });
    document.querySelectorAll('.dad-lim-unit').forEach(btn => {
      btn.addEventListener('click', () => {
        dadLimitedDraft.unit = btn.dataset.limUnit || '把';
        render();
      });
    });
    document.getElementById('lim-price-input')?.addEventListener('input', e => {
      const inp = e.target;
      const cleaned = normalizeDigits(inp.value);
      if (inp.value !== cleaned) inp.value = cleaned;
      dadLimitedDraft.priceText = cleaned;
      const num = Number(cleaned);
      const valid = cleaned !== '' && Number.isInteger(num) && num >= 10 && num <= 99999;
      if (valid) {
        dadLimitedDraft.price = num;
      }
      inp.classList.toggle('is-error', !valid);
      document.getElementById('lim-price-error')?.classList.toggle('hidden', valid);
      const disp = document.getElementById('lim-price-display');
      if (disp) {
        disp.textContent = valid ? `NT$ ${num} / ${dadLimitedDraft.unit || '把'}` : '請輸入單價';
        disp.style.color = valid ? 'var(--primary)' : 'var(--danger)';
      }
      document.querySelectorAll('.dad-lim-price[data-lim-price-set]').forEach(btn => {
        btn.classList.toggle('active', valid && Number(btn.dataset.limPriceSet) === num);
      });
    });
    document.querySelectorAll('.dad-lim-price').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.limPriceSet !== undefined) {
          dadLimitedDraft.price = Math.min(99999, Math.max(10, Number(btn.dataset.limPriceSet || 80)));
        } else if (btn.dataset.limPriceDelta !== undefined) {
          const curText = dadLimitedDraft.priceText !== undefined ? String(dadLimitedDraft.priceText) : String(dadLimitedDraft.price || 80);
          const curNum = Number(curText);
          const base = (curText !== '' && Number.isInteger(curNum) && curNum >= 10) ? curNum : Number(dadLimitedDraft.price || 80);
          dadLimitedDraft.price = Math.min(99999, Math.max(10, base + Number(btn.dataset.limPriceDelta || 0)));
        }
        dadLimitedDraft.priceText = String(dadLimitedDraft.price);
        render();
      });
    });
    document.getElementById('btn-add-limited')?.addEventListener('click', async () => {
      if (busy) return;
      const nameInp = document.getElementById('lim-name');
      if (nameInp) dadLimitedDraft.name = nameInp.value;
      const name = (dadLimitedDraft.name || '').trim();
      if (!name) {
        showToast('請先輸入蔬果名稱');
        nameInp?.focus();
        return;
      }
      const priceInp = document.getElementById('lim-price-input');
      if (priceInp) dadLimitedDraft.priceText = normalizeDigits(priceInp.value);
      const priceText = String(dadLimitedDraft.priceText ?? dadLimitedDraft.price ?? '');
      const priceNum = Number(priceText);
      if (priceText === '' || !Number.isInteger(priceNum) || priceNum < 10 || priceNum > 99999) {
        showToast('單價須為 10 ～ 99,999 元整數');
        priceInp?.classList.add('is-error');
        document.getElementById('lim-price-error')?.classList.remove('hidden');
        priceInp?.focus();
        return;
      }
      busy = true;
      render();
      try {
        await apiPost('addLimitedProduct', {
          name,
          qty: Math.max(1, Number(dadLimitedDraft.qty || 1)),
          unit: dadLimitedDraft.unit || '把',
          price: priceNum
        });
        dadLimitedDraft = { name: '', qty: 3, unit: '把', price: 80, priceText: '80' };
        showLimitedAddPanel = false;
        data = await apiGetBootstrap();
        syncDadDraft(false);
        showToast(`已上架「${name}」到公開頁限量蔬果區`);
      } catch (err) {
        const msg = err.message || '上架失敗';
        if (/未知的動作/.test(msg)) {
          showToast('請先到 Google Apps Script 管理部署作業更新新版 Code.gs');
        } else {
          showToast(msg);
        }
      } finally {
        busy = false;
        render();
      }
    });
    document.querySelectorAll('.btn-ask-archive').forEach(btn => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.askArchive;
        dadConfirmArchive = dadConfirmArchive === pid ? null : pid;
        render();
      });
    });
    document.getElementById('btn-cancel-archive')?.addEventListener('click', () => {
      dadConfirmArchive = null;
      render();
    });
    document.querySelectorAll('.btn-confirm-archive').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        const productId = btn.dataset.confirmArchive;
        busy = true;
        render();
        try {
          await apiPost('archiveLimitedProduct', { productId });
          dadConfirmArchive = null;
          data = await apiGetBootstrap();
          syncDadDraft(false);
          showToast('已將該限量蔬果從公開頁下架');
        } catch (err) {
          const msg = err.message || '下架失敗';
          if (/未知的動作/.test(msg)) {
            showToast('請先到 Google Apps Script 管理部署作業更新新版 Code.gs');
          } else {
            showToast(msg);
          }
        } finally {
          busy = false;
          render();
        }
      });
    });
  }

  function bindAdminEvents() {
    document.getElementById('btn-refresh')?.addEventListener('click', () => refreshData(false));
    document.querySelectorAll('.btn-verify').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        busy = true; render();
        try {
          await apiPost('verifyPayment', { orderId: btn.dataset.verify });
          data = await apiGetBootstrap();
          showToast('已確認收款，爸爸端已同步亮綠燈');
        } catch (err) { showToast(err.message); } finally { busy = false; render(); }
      });
    });
    document.getElementById('copy-broadcast')?.addEventListener('click', () => {
      const txt = document.getElementById('broadcast-text').textContent;
      copyTextReliably(txt, '已複製推播文案');
    });
  }

  // ==================== 全域彈窗與啟動 ====================
  document.getElementById('wl-close').addEventListener('click', () => {
    document.getElementById('waitlist-modal').classList.add('hidden');
  });
  document.getElementById('om-close').addEventListener('click', () => {
    document.getElementById('order-modal').classList.add('hidden');
  });
  document.getElementById('om-close-x')?.addEventListener('click', () => {
    document.getElementById('order-modal').classList.add('hidden');
  });
  document.getElementById('om-copy-line')?.addEventListener('click', () => {
    const txt = document.getElementById('om-line-preview')?.textContent || '';
    if (!txt) return;
    copyTextReliably(txt, '已複製 LINE 確認訊息');
  });
  document.getElementById('copy-fallback-close')?.addEventListener('click', () => {
    document.getElementById('copy-fallback-modal')?.classList.add('hidden');
  });
  document.getElementById('copy-fallback-select')?.addEventListener('click', () => {
    const inp = document.getElementById('copy-fallback-input');
    if (!inp) return;
    inp.focus();
    inp.select();
    inp.setSelectionRange(0, inp.value.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    if (ok) {
      document.getElementById('copy-fallback-modal')?.classList.add('hidden');
      showToast('已複製到剪貼簿');
    } else {
      showToast('文字已全選，請直接按 Ctrl+C / ⌘C 複製');
    }
  });
  document.querySelectorAll('.wl-qty-ticket').forEach(btn => {
    btn.addEventListener('click', () => {
      const q = String(btn.dataset.wlQty || '1');
      const qtyInp = document.getElementById('wl-qty');
      if (qtyInp) qtyInp.value = q;
      document.querySelectorAll('.wl-qty-ticket').forEach(b => {
        b.classList.toggle('is-selected', b === btn);
      });
    });
  });
  document.getElementById('wl-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      await apiPost('joinWaitlist', {
        productId: document.getElementById('wl-prod-id').value,
        name: document.getElementById('wl-name').value.trim(),
        phone: formatDisplayPhone(document.getElementById('wl-phone').value),
        qty: Number(document.getElementById('wl-qty').value)
      });
      document.getElementById('wl-form').reset();
      document.getElementById('wl-qty').value = '1';
      document.querySelectorAll('.wl-qty-ticket').forEach(b => {
        b.classList.toggle('is-selected', b.dataset.wlQty === '1');
      });
      document.getElementById('waitlist-modal').classList.add('hidden');
      data = await apiGetBootstrap();
      showToast('已登記下一批開採通知');
    } catch (err) {
      showToast(err.message || '登記失敗');
    } finally {
      busy = false;
      render();
    }
  });

  document.querySelectorAll('[data-demo-role]').forEach(btn => {
    btn.addEventListener('click', async () => {
      activeMode = btn.dataset.demoRole;
      await refreshData(true);
    });
  });
  document.getElementById('demo-reset-btn').addEventListener('click', async () => {
    localStorage.removeItem(DEMO_STORAGE_KEY);
    cart = {};
    dadTodayDraft = {};
    await refreshData(true);
    showToast('已重設範例資料');
  });

  ['demo-title-font', 'demo-body-font'].forEach(elId => {
    document.getElementById(elId)?.addEventListener('change', e => {
      const store = loadDemoStore();
      if (elId === 'demo-title-font') store.shop.titleFont = e.target.value;
      if (elId === 'demo-body-font') store.shop.bodyFont = e.target.value;
      saveDemoStore(store);
      if (data && data.shop) {
        data.shop.titleFont = store.shop.titleFont;
        data.shop.bodyFont = store.shop.bodyFont;
      }
      render();
    });
  });

  (async function boot() {
    initViewportWatcher();
    await initLiffIfConfigured();
    await refreshData(true);
  })();
})();
