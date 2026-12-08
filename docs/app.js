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
  let lineUserId = '';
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
  let orderTrackingDraft = {};
  let dadTab = 'harvest';          // 'harvest' | 'orders' | 'settings'
  let dadOrderSubTab = 'pending';  // 'pending' | 'shipped'
  let dadConfirmDeduct = null;     // { productId, mode: 'one' | 'zero' }
  let showHarvestHistory = false;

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
        lineUserId: lineUserId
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
        body: JSON.stringify({ action, accessKey, lineUserId, ...payload })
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

      store.orders.unshift({
        id, createdAt: `今日 ${nowHM}`, shipDate: sched.shipDate, shipBatchLabel: sched.label,
        customerName: payload.customerName, phone: payload.phone, items,
        shippingType: payload.shippingType, shippingLabel: rule.label, address: payload.address,
        paymentMethod: payload.paymentMethod, last5: payload.last5 || '',
        paymentVerified: payload.paymentMethod === 'cash',
        subtotal, shippingFee, total, status: 'pending', note: payload.note || ''
      });
      const linePreview = `【${store.shop.name}｜訂單確認 ${id}】\n${payload.customerName} 您好！\n訂購品項：${itemsText}\n配送方式：${rule.label}\n預計批次：${sched.label}\n總金額：NT$${total}`;
      store.lineLogs.unshift({ id: `LOG-${Date.now()}`, time: `今日 ${nowHM}`, type: 'order', target: `${payload.customerName}（${payload.phone}）`, content: linePreview, status: 'DRY_RUN' });
      saveDemoStore(store);
      return { ok: true, order: { id, shipBatchLabel: sched.label, subtotal, shippingFee, total, itemsText, linePreview } };
    }

    if (action === 'joinWaitlist') {
      const p = store.products.find(x => x.id === payload.productId);
      store.waitlist.unshift({
        id: `WL-${Date.now()}`, createdAt: `今日 ${nowHM}`, productId: payload.productId,
        productName: p ? p.name : payload.productId, name: payload.name, phone: payload.phone, qty: payload.qty || 1, notified: false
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

  function syncDadDraft(force = false) {
    if (!data) return;
    data.products.forEach(p => {
      if (force || typeof dadTodayDraft[p.id] !== 'number') {
        dadTodayDraft[p.id] = getSavedTodayQty(p.id);
      }
      if (force || typeof dadPriceDraft[p.id] !== 'number') {
        dadPriceDraft[p.id] = p.price;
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

  // ==================== 階段一：首屏手繪繪本風百香果 SVG 裝飾 ====================
  function renderHeroVineTopRightSvg() {
    return `
      <svg class="hero-vine-tr" viewBox="0 0 180 135" fill="none" aria-hidden="true">
        <g class="hero-vine-sway">
          <!-- 主藤蔓手繪弧線 -->
          <path d="M174 4 C146 14, 128 32, 102 40 C82 46, 62 34, 42 42" stroke="#3A2E28" stroke-width="2" stroke-linecap="round"/>
          <path d="M138 22 C144 48, 154 68, 146 96" stroke="#3A2E28" stroke-width="1.8" stroke-linecap="round"/>
          <!-- 百香果招牌螺旋捲鬚 -->
          <path d="M98 40 C86 52, 92 66, 102 64 C110 62, 108 52, 99 54 C92 56, 94 74, 82 78" stroke="#3E5C46" stroke-width="1.6" stroke-linecap="round"/>
          <path d="M58 39 C48 26, 36 28, 38 36 C40 42, 48 40, 45 33" stroke="#3E5C46" stroke-width="1.4" stroke-linecap="round"/>
          <!-- 百香果三裂葉（微錯位套色印刷感） -->
          <g transform="translate(106 10) rotate(12)">
            <path d="M18 22 C6 18, 2 8, 10 4 C15 1, 20 8, 22 12 C24 4, 30 -1, 36 4 C42 9, 36 20, 29 22 C37 22, 43 28, 38 34 C33 40, 23 34, 21 28 C17 34, 9 37, 5 31 C1 26, 9 22, 18 22 Z" fill="#3E5C46" fill-opacity="0.26" transform="translate(2.5 2)"/>
            <path d="M18 22 C6 18, 2 8, 10 4 C15 1, 20 8, 22 12 C24 4, 30 -1, 36 4 C42 9, 36 20, 29 22 C37 22, 43 28, 38 34 C33 40, 23 34, 21 28 C17 34, 9 37, 5 31 C1 26, 9 22, 18 22 Z" stroke="#3A2E28" stroke-width="1.6" stroke-linejoin="round"/>
            <path d="M21 24 L29 8 M21 24 L11 10 M21 24 L33 31" stroke="#3E5C46" stroke-width="1.1" stroke-linecap="round"/>
          </g>
          <!-- 右垂小葉 -->
          <g transform="translate(148 56) rotate(-18)">
            <path d="M4 12 C10 2, 22 2, 24 12 C18 18, 10 18, 4 12 Z" fill="#3E5C46" fill-opacity="0.24" transform="translate(2 1.5)"/>
            <path d="M4 12 C10 2, 22 2, 24 12 C18 18, 10 18, 4 12 Z" stroke="#3A2E28" stroke-width="1.4" stroke-linejoin="round"/>
          </g>
          <!-- 手繪百香果花（淡米瓣＋紫紅副花冠＋金黃花蕊） -->
          <g transform="translate(118 68)">
            <ellipse cx="26" cy="24" rx="20" ry="18" fill="#FFFDF7" stroke="#3A2E28" stroke-width="1.5" stroke-dasharray="3 2"/>
            <circle cx="26" cy="24" r="13" fill="#6B2D5C" fill-opacity="0.18"/>
            <path d="M26 9 L26 39 M11 24 L41 24 M15 13 L37 35 M37 13 L15 35" stroke="#6B2D5C" stroke-width="1.4" stroke-linecap="round"/>
            <circle cx="26" cy="24" r="6" fill="#E8A838" stroke="#3A2E28" stroke-width="1.4"/>
            <circle cx="26" cy="24" r="2.2" fill="#3E5C46"/>
          </g>
          <!-- 垂掛小百香果實 -->
          <g transform="translate(60 40)">
            <ellipse cx="14" cy="18" rx="11" ry="12.5" fill="#6B2D5C" fill-opacity="0.24" transform="translate(2 2)"/>
            <ellipse cx="14" cy="18" rx="11" ry="12.5" stroke="#3A2E28" stroke-width="1.6"/>
            <path d="M10 12 C11 10, 14 9, 16 10" stroke="#FFFDF7" stroke-width="1.4" stroke-linecap="round"/>
            <path d="M14 5 C14 2, 16 0, 18 1" stroke="#3E5C46" stroke-width="1.5" stroke-linecap="round"/>
          </g>
        </g>
      </svg>
    `;
  }

  function renderHeroVineBottomLeftSvg() {
    return `
      <svg class="hero-vine-bl" viewBox="0 0 110 74" fill="none" aria-hidden="true">
        <path d="M4 66 C20 58, 34 44, 58 46 C72 47, 82 54, 94 48" stroke="#3E5C46" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M62 46 C68 34, 80 34, 78 42 C76 47, 68 46, 70 40" stroke="#3E5C46" stroke-width="1.3" stroke-linecap="round"/>
        <!-- 手繪小剖面百香果 -->
        <g transform="translate(12 18)">
          <circle cx="20" cy="20" r="15" fill="#6B2D5C" fill-opacity="0.22" transform="translate(2 2)"/>
          <circle cx="20" cy="20" r="15" stroke="#3A2E28" stroke-width="1.5"/>
          <circle cx="20" cy="20" r="11.5" fill="#FFFDF7"/>
          <circle cx="20" cy="20" r="9.5" fill="#E8A838" fill-opacity="0.65"/>
          <circle cx="17" cy="17" r="1.4" fill="#3A2E28"/>
          <circle cx="23" cy="18" r="1.4" fill="#3A2E28"/>
          <circle cx="19" cy="23" r="1.4" fill="#3A2E28"/>
          <circle cx="24" cy="23" r="1.3" fill="#3A2E28"/>
          <circle cx="16" cy="22" r="1.2" fill="#3A2E28"/>
        </g>
      </svg>
    `;
  }

  function renderHeroEmblemSvg() {
    return `
      <svg viewBox="0 0 100 104" fill="none" role="img" aria-label="峰之莊園手繪百香果徽章">
        <rect width="100" height="104" rx="4" fill="#FAF5EB"/>
        <!-- 東勢半山腰手繪山稜（淡葉綠錯位套色） -->
        <path d="M0 78 Q24 56 48 70 T100 64 L100 104 L0 104 Z" fill="#3E5C46" fill-opacity="0.22"/>
        <path d="M0 84 Q30 68 62 78 T100 74" stroke="#3E5C46" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M4 75 Q26 57 48 70 T96 63" stroke="#3A2E28" stroke-width="1.4" stroke-linecap="round"/>
        <!-- 晨光小太陽點綴 -->
        <circle cx="79" cy="20" r="7" fill="#E8A838" fill-opacity="0.35"/>
        <circle cx="79" cy="20" r="4" fill="#E8A838"/>
        <!-- 整顆熟成百香果（後方） -->
        <g transform="translate(12 16)">
          <ellipse cx="26" cy="30" rx="20" ry="22" fill="#6B2D5C" fill-opacity="0.82" transform="translate(2 2)"/>
          <ellipse cx="26" cy="30" rx="20" ry="22" stroke="#3A2E28" stroke-width="2"/>
          <path d="M18 19 C20 15, 26 14, 30 16" stroke="#FAF5EB" stroke-width="2" stroke-linecap="round" opacity="0.8"/>
          <!-- 小枝梗與葉 -->
          <path d="M26 8 C26 2, 32 0, 36 4" stroke="#3A2E28" stroke-width="1.8" stroke-linecap="round"/>
          <path d="M25 8 C16 2, 10 6, 14 13 C18 15, 23 12, 25 8 Z" fill="#3E5C46" stroke="#3A2E28" stroke-width="1.5" stroke-linejoin="round"/>
        </g>
        <!-- 剖開的百香果切面（前方：紫紅外皮＋米白內囊＋金黃果肉與黑籽） -->
        <g transform="translate(40 36)">
          <circle cx="24" cy="24" r="20" fill="#6B2D5C" stroke="#3A2E28" stroke-width="2"/>
          <circle cx="24" cy="24" r="16" fill="#FFFDF7"/>
          <circle cx="24" cy="24" r="13.2" fill="#E8A838" transform="translate(0.8 0.8)"/>
          <ellipse cx="19" cy="20" rx="1.7" ry="2.2" transform="rotate(-18 19 20)" fill="#3A2E28"/>
          <ellipse cx="27" cy="18" rx="1.6" ry="2.2" transform="rotate(20 27 18)" fill="#3A2E28"/>
          <ellipse cx="24" cy="25" rx="1.7" ry="2.1" transform="rotate(8 24 25)" fill="#3A2E28"/>
          <ellipse cx="18" cy="28" rx="1.6" ry="2.1" transform="rotate(32 18 28)" fill="#3A2E28"/>
          <ellipse cx="29" cy="28" rx="1.6" ry="2.2" transform="rotate(-24 29 28)" fill="#3A2E28"/>
          <ellipse cx="23" cy="32" rx="1.5" ry="2" transform="rotate(-8 23 32)" fill="#3A2E28"/>
        </g>
        <!-- 底部手寫小字感落款線 -->
        <path d="M22 93 L78 93" stroke="#C8B79E" stroke-width="1.2" stroke-dasharray="3 3" stroke-linecap="round"/>
      </svg>
    `;
  }

  function renderDirectFarmStampSvg() {
    return `
      <svg class="stamp-direct-postage" viewBox="0 0 92 92" fill="none" role="img" aria-label="自家果園直送復古郵票">
        <defs>
          <mask id="fm-postage-mask">
            <rect x="4" y="4" width="84" height="84" rx="2" fill="#fff"/>
            <circle cx="14" cy="4" r="3.4" fill="#000"/><circle cx="26" cy="4" r="3.4" fill="#000"/><circle cx="38" cy="4" r="3.4" fill="#000"/><circle cx="50" cy="4" r="3.4" fill="#000"/><circle cx="62" cy="4" r="3.4" fill="#000"/><circle cx="74" cy="4" r="3.4" fill="#000"/>
            <circle cx="14" cy="88" r="3.4" fill="#000"/><circle cx="26" cy="88" r="3.4" fill="#000"/><circle cx="38" cy="88" r="3.4" fill="#000"/><circle cx="50" cy="88" r="3.4" fill="#000"/><circle cx="62" cy="88" r="3.4" fill="#000"/><circle cx="74" cy="88" r="3.4" fill="#000"/>
            <circle cx="4" cy="16" r="3.4" fill="#000"/><circle cx="4" cy="28" r="3.4" fill="#000"/><circle cx="4" cy="40" r="3.4" fill="#000"/><circle cx="4" cy="52" r="3.4" fill="#000"/><circle cx="4" cy="64" r="3.4" fill="#000"/><circle cx="4" cy="76" r="3.4" fill="#000"/>
            <circle cx="88" cy="16" r="3.4" fill="#000"/><circle cx="88" cy="28" r="3.4" fill="#000"/><circle cx="88" cy="40" r="3.4" fill="#000"/><circle cx="88" cy="52" r="3.4" fill="#000"/><circle cx="88" cy="64" r="3.4" fill="#000"/><circle cx="88" cy="76" r="3.4" fill="#000"/>
          </mask>
        </defs>
        <g mask="url(#fm-postage-mask)">
          <rect x="4" y="4" width="84" height="84" fill="#FFFDF7"/>
          <rect x="4" y="4" width="84" height="84" stroke="#6B2D5C" stroke-width="2.2"/>
          <rect x="11" y="11" width="70" height="70" rx="2" fill="#FAF5EB" stroke="#6B2D5C" stroke-width="1.6"/>
          <rect x="14.5" y="14.5" width="63" height="63" rx="1" stroke="#6B2D5C" stroke-width="0.9" stroke-dasharray="2.5 2"/>
          <!-- 小百香果與山稜點綴 -->
          <circle cx="46" cy="26" r="6.5" fill="#6B2D5C"/>
          <circle cx="46" cy="26" r="4.2" fill="#E8A838"/>
          <circle cx="44.8" cy="25" r="0.8" fill="#3A2E28"/>
          <circle cx="47.4" cy="25.4" r="0.8" fill="#3A2E28"/>
          <circle cx="46" cy="27.6" r="0.8" fill="#3A2E28"/>
          <text x="46" y="48" text-anchor="middle" fill="#6B2D5C" font-size="11.5" font-weight="800" letter-spacing="1.5">自家果園</text>
          <text x="46" y="64" text-anchor="middle" fill="#6B2D5C" font-size="13" font-weight="900" letter-spacing="2.5">直送</text>
          <text x="46" y="74" text-anchor="middle" fill="#3E5C46" font-size="6.8" font-weight="700" letter-spacing="1">DONGSHI</text>
        </g>
      </svg>
    `;
  }

  // ==================== 視角 1：公開訂購頁 ====================
  function renderCustomerView() {
    if (!customerForm.name && lineDisplayName) {
      customerForm.name = lineDisplayName;
    }

    const c = calcCart();
    const totalStock = data.products.reduce((s, p) => s + p.stock, 0);
    // 動態依 Google Sheets products.crop 自動產生分類按鈕（隨時加新蔬果免改程式）
    const cropCategories = ['全部', ...Array.from(new Set(data.products.map(p => p.crop).filter(Boolean)))];
    if (!cropCategories.includes(cropFilter)) cropFilter = '全部';

    const list = cropFilter === '全部' ? data.products : data.products.filter(p => p.crop === cropFilter);
    const shipSched = calcLocalShipSchedule(data.shop.cutoffHour, data.shop.cutoffMinute, customerShipping);
    const heroHeadline = '把東勢山城的陽光，裝進每一顆酸甜裡。';
    const heroSubHeadline = '峰之莊園｜自家果園現採・百香果與四季豆直送餐桌';
    const heroStory = '在台中東勢的山坡上，父親親手照料每一株百香果與四季豆。不催熟、不經盤商，只把剛摘下來的那份山風與新鮮，直接寄到你家。';
    const seasonalNotice = String(data.shop.seasonalNotice || '').trim();
    const customHeroImg = String(data.shop.heroImageUrl || '').trim();
    const errs = customerFormErrors || {};
    const errCount = Object.keys(errs).length;

    return `
      <div class="stack-lg">
        <!-- 階段一 Prototype：復古紙感手作繪本風首屏主視覺 -->
        <header class="hero-poster stack-md">
          <div class="hero-washi-top" aria-hidden="true"></div>
          ${renderHeroVineTopRightSvg()}
          ${renderHeroVineBottomLeftSvg()}

          <div class="hero-stage-grid">
            <div class="stack-sm" style="gap:12px;flex:1;min-width:0;">
              <div class="hero-brand-col">
                <div class="hero-emblem-wrap">
                  <span class="hero-emblem-tape" aria-hidden="true"></span>
                  <div class="hero-emblem-frame">
                    ${customHeroImg
                      ? `<img src="${escapeHtml(customHeroImg)}" alt="峰之莊園主視覺" />`
                      : renderHeroEmblemSvg()}
                  </div>
                </div>

                <div class="stack-sm" style="gap:7px;min-width:0;flex:1;">
                  <div class="hero-headline-wrap">
                    <h1 class="hero-main-headline">${escapeHtml(heroHeadline)}</h1>
                    <span class="stamp-dongshi-oval">東勢山城現採</span>
                  </div>
                  <div class="hero-sub-headline">${escapeHtml(heroSubHeadline)}</div>
                </div>
              </div>

              <!-- 品牌小故事＋徽章 2「自家果園直送」鋸齒復古郵票 -->
              <div class="hero-story-row">
                <p class="hero-story-copy">${escapeHtml(heroStory)}</p>
                ${renderDirectFarmStampSvg()}
              </div>
            </div>

            <!-- 當日現採小票根＋木頭印章按壓感 CTA -->
            <div class="hero-ticket">
              <div class="stack-sm" style="gap:6px;">
                <div class="hero-ticket-top">
                  <span class="hero-status-pill ${totalStock > 0 ? 'in-stock' : 'sold-out'} tabular">
                    ${totalStock > 0 ? '<span class="hero-status-dot" aria-hidden="true"></span>' : ''}
                    ${totalStock > 0 ? `今日現貨 ${totalStock} 箱/份` : '本批完售・等下批'}
                  </span>
                </div>
                <div class="text-xs" style="color:var(--passion-plum);font-weight:800;">
                  ${escapeHtml(data.shop.currentCourierBatch.label)}
                </div>
                <div class="text-xs muted">
                  更新：${escapeHtml(data.shop.lastHarvestUpdate)}
                </div>
              </div>

              <hr class="hero-ticket-divider" />

              <button type="button" id="hero-jump-products" class="btn-woodstamp">
                ${totalStock > 0 ? '👇 挑選今日現採鮮果' : '🔔 登記下批開採通知'}
              </button>
            </div>
          </div>

          <!-- 三項小農紙膠帶承諾標籤 -->
          <div class="hero-sticker-row">
            <span class="hero-sticker">🌿 草生無毒</span>
            <span class="hero-sticker">⛰ 半山腰限量</span>
            <span class="hero-sticker">🏷 比市價實惠</span>
          </div>

          ${seasonalNotice ? `
            <div class="hero-seasonal-strip">
              <span><strong>🌱 限量手札：</strong>${escapeHtml(seasonalNotice)}</span>
            </div>
          ` : ''}

          <hr class="divider-dashed" />

          <div class="hero-filter-bar">
            <div class="row" style="gap:8px;">
              ${cropCategories.map(f => `
                <button type="button" data-filter="${escapeHtml(f)}" class="crop-filter hero-filter-btn ${cropFilter === f ? 'is-active' : ''}">
                  ${f === '全部' ? '全部鮮果' : escapeHtml(f)}
                </button>
              `).join('')}
            </div>
            <span class="text-xs" style="color:var(--leaf-green);font-weight:800;">
              ● 東勢半山腰當日現採
            </span>
          </div>
        </header>

        <div class="grid-main" id="products-section">
          <section class="stack-md">
            ${list.map(p => {
              const inCart = Math.min(cart[p.id] || 0, p.stock);
              const soldOut = p.stock <= 0;
              const wlCnt = (data.waitlistCounts && data.waitlistCounts[p.id]) || 0;
              const bulletItems = String(p.description || '')
                .split(/\r?\n|\|/)
                .map(s => s.trim())
                .filter(Boolean);

              return `
                <article class="card stack-sm">
                  <div class="product-head ${p.imageUrl ? 'has-photo' : ''}">
                    ${p.imageUrl ? `
                      <div class="product-photo-frame">
                        <img src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.name)}" loading="lazy" />
                      </div>
                    ` : ''}
                    <div class="stack-sm" style="gap:5px;flex:1;min-width:0;">
                      <div class="product-top-row">
                        <div class="row" style="gap:6px;min-width:0;">
                          <span class="badge">${escapeHtml(p.crop)}</span>
                          <span class="badge">${p.temp === 'chilled' ? '冷藏／自取' : '常溫可寄'}</span>
                          ${soldOut
                            ? `<span class="badge badge-danger">本批完售</span>`
                            : `<span class="badge badge-success tabular">剩 ${p.stock} ${p.unit}</span>`}
                        </div>
                        <div class="product-price-col">
                          <div class="title-lg tabular">${formatNT(p.price)}</div>
                          <div class="text-xs muted">/ ${p.unit}</div>
                        </div>
                      </div>

                      <h2 class="title-md">${escapeHtml(p.name)}</h2>
                      ${p.tagline ? `<div class="product-tagline">${escapeHtml(p.tagline)}</div>` : ''}
                      <div class="text-xs muted">${escapeHtml(p.spec)}${p.note ? ` ・ ${escapeHtml(p.note)}` : ''}</div>
                    </div>
                  </div>

                  ${bulletItems.length > 0 ? `
                    <ul class="product-bullets">
                      ${bulletItems.map(line => `<li>${escapeHtml(line)}</li>`).join('')}
                    </ul>
                  ` : ''}

                  ${p.storageTip ? `
                    <div class="storage-note">
                      <strong>賞味：</strong>${escapeHtml(p.storageTip)}
                    </div>
                  ` : ''}

                  <hr class="divider-dashed" />
                  <div class="product-buy-bar">
                    ${soldOut ? `
                      <span class="text-xs muted">${wlCnt > 0 ? `${wlCnt} 人排隊等下批` : '售完等下批長大'}</span>
                      <button type="button" data-wl="${p.id}" class="open-wl btn-soft btn-md" style="flex-shrink:0;">登記開採通知</button>
                    ` : `
                      <span class="text-xs muted">${inCart > 0 ? `已選 ${inCart} ${p.unit}（${formatNT(inCart * p.price)}）` : '點右側選購'}</span>
                      <div class="row" style="gap:8px;flex-wrap:nowrap;flex-shrink:0;">
                        <button type="button" data-dec="${p.id}" class="cart-dec btn-md" style="width:44px;padding:0;" ${inCart <= 0 ? 'disabled' : ''}>−</button>
                        <span class="tabular" style="min-width:26px;text-align:center;font-weight:800;">${inCart}</span>
                        <button type="button" data-inc="${p.id}" class="cart-inc btn-primary btn-md" style="width:44px;padding:0;" ${inCart >= p.stock ? 'disabled' : ''}>＋</button>
                      </div>
                    `}
                  </div>
                </article>
              `;
            }).join('')}
          </section>

          <aside class="card sticky-aside stack-md">
            <div class="row-between">
              <h2 class="title-md">訂購單與付款</h2>
              <span class="text-xs muted tabular">已選 ${c.totalQty} 件</span>
            </div>

            ${c.items.length === 0 ? `
              <div class="surface-soft text-xs muted" style="text-align:center;">請先從上方／左側選擇農產數量</div>
            ` : `
              <div class="surface-soft stack-sm text-sm">
                ${c.items.map(i => `
                  <div class="row-between">
                    <span>${escapeHtml(i.name)} × ${i.qty}</span>
                    <strong class="tabular">${formatNT(i.qty * i.price)}</strong>
                  </div>
                `).join('')}
                <hr class="divider" />
                <div class="row-between text-xs muted"><span>運費</span><span class="tabular">${c.shippingFee === 0 ? '免運' : formatNT(c.shippingFee)}</span></div>
                ${c.rule.freeThreshold > 0 && c.shippingFee > 0 ? `
                  <div class="text-xs" style="color:var(--warning);font-weight:700;">再加購 ${formatNT(c.rule.freeThreshold - c.subtotal)} 即免運</div>
                ` : ''}
                <div class="row-between title-md"><span>總計</span><span class="tabular">${formatNT(c.total)}</span></div>
              </div>
            `}

            <form id="order-form" class="stack-sm" novalidate>
              <div class="stack-sm" style="gap:6px;">
                <span class="field-label" style="margin:0;">1. 配送方式（${escapeHtml(shipSched.label)}）</span>
                ${Object.entries(data.shop.shippingRules).map(([k, r]) => `
                  <label class="option-box ${customerShipping === k ? 'active' : ''}">
                    <span class="row" style="gap:8px;flex-wrap:nowrap;">
                      <input type="radio" name="shipping" value="${k}" ${customerShipping === k ? 'checked' : ''} class="ship-radio" />
                      <span>${escapeHtml(r.label)}</span>
                    </span>
                    <span class="text-xs muted tabular" style="flex-shrink:0;">${r.fee === 0 ? '免運' : `NT$${r.fee}（滿${r.freeThreshold}免運）`}</span>
                  </label>
                `).join('')}
                ${c.hasChilled && customerShipping === 'ambient' ? `
                  <div class="text-xs" style="color:var(--warning);font-weight:700;">提醒：四季豆建議選冷藏宅配或現場自取。</div>
                ` : ''}
                ${data.shop.shippingNotice ? `
                  <div class="text-xs muted">${escapeHtml(data.shop.shippingNotice)}</div>
                ` : ''}
              </div>

              <div class="grid-2">
                <div data-field-wrap="name">
                  <label class="field-label ${errs.name ? 'has-error' : ''}" for="cust-name">
                    ${errs.name ? '<span aria-hidden="true">⚠</span>' : ''}收件人姓名 *
                  </label>
                  <input id="cust-name" data-form-key="name" type="text" value="${escapeHtml(customerForm.name)}" placeholder="林小明" class="${errs.name ? 'input-error' : ''}" aria-invalid="${errs.name ? 'true' : 'false'}" autocomplete="name" />
                  ${errs.name ? `<div class="field-error" role="alert"><span class="field-error-icon">⚠</span><span>${escapeHtml(errs.name)}</span></div>` : ''}
                </div>
                <div data-field-wrap="phone">
                  <label class="field-label ${errs.phone ? 'has-error' : ''}" for="cust-phone">
                    ${errs.phone ? '<span aria-hidden="true">⚠</span>' : ''}聯絡手機 *
                  </label>
                  <input id="cust-phone" data-form-key="phone" type="tel" value="${escapeHtml(customerForm.phone)}" placeholder="0912-345-678" class="${errs.phone ? 'input-error' : ''}" aria-invalid="${errs.phone ? 'true' : 'false'}" autocomplete="tel" />
                  ${errs.phone ? `<div class="field-error" role="alert"><span class="field-error-icon">⚠</span><span>${escapeHtml(errs.phone)}</span></div>` : ''}
                </div>
              </div>

              <div data-field-wrap="address">
                <label class="field-label ${errs.address ? 'has-error' : ''}" for="cust-address">
                  ${errs.address ? '<span aria-hidden="true">⚠</span>' : ''}${customerShipping === 'pickup' ? '自取時間／鄰近親送地點 *' : '宅配收件地址 *'}
                </label>
                <input id="cust-address" data-form-key="address" type="text" value="${escapeHtml(customerForm.address)}" placeholder="${customerShipping === 'pickup' ? '例如：今日下午 4 點果園自取' : '請輸入完整縣市、區、路與門牌'}" class="${errs.address ? 'input-error' : ''}" aria-invalid="${errs.address ? 'true' : 'false'}" autocomplete="street-address" />
                ${errs.address ? `<div class="field-error" role="alert"><span class="field-error-icon">⚠</span><span>${escapeHtml(errs.address)}</span></div>` : ''}
              </div>

              <div class="stack-sm" style="gap:6px;">
                <span class="field-label" style="margin:0;">2. 付款方式</span>
                <div class="pay-grid">
                  <label class="option-box ${customerPayment === 'transfer' ? 'active' : ''}">
                    <span class="row" style="gap:6px;flex-wrap:nowrap;"><input type="radio" name="payment" value="transfer" ${customerPayment === 'transfer' ? 'checked' : ''} class="pay-radio" />銀行轉帳</span>
                  </label>
                  <label class="option-box ${customerPayment === 'cash' ? 'active' : ''}">
                    <span class="row" style="gap:6px;flex-wrap:nowrap;"><input type="radio" name="payment" value="cash" ${customerPayment === 'cash' ? 'checked' : ''} class="pay-radio" />自取／付現</span>
                  </label>
                </div>

                ${customerPayment === 'transfer' ? `
                  <div class="surface-soft stack-sm text-xs" style="gap:6px;">
                    <div><strong>匯款銀行：</strong>${escapeHtml(data.shop.bankInfo.bank)}</div>
                    <div class="row-between">
                      <span><strong>帳號：</strong><span class="tabular">${escapeHtml(data.shop.bankInfo.account)}</span></span>
                      <button type="button" id="copy-bank" class="btn-sm">複製</button>
                    </div>
                    <div data-field-wrap="last5">
                      <label class="field-label ${errs.last5 ? 'has-error' : ''}" for="cust-last5">
                        ${errs.last5 ? '<span aria-hidden="true">⚠</span>' : ''}轉帳帳號後五碼（選填，可加速對帳）
                      </label>
                      <input id="cust-last5" data-form-key="last5" type="tel" inputmode="numeric" maxlength="5" value="${escapeHtml(customerForm.last5)}" placeholder="例如：12345" class="${errs.last5 ? 'input-error' : ''}" aria-invalid="${errs.last5 ? 'true' : 'false'}" />
                      ${errs.last5 ? `<div class="field-error" role="alert"><span class="field-error-icon">⚠</span><span>${escapeHtml(errs.last5)}</span></div>` : ''}
                    </div>
                  </div>
                ` : ''}
              </div>

              <div>
                <label class="field-label" for="cust-note">備註（選填）</label>
                <input id="cust-note" data-form-key="note" type="text" value="${escapeHtml(customerForm.note)}" placeholder="例如：週末收件、送禮用" />
              </div>

              ${errCount > 0 ? `
                <div class="form-error-banner" role="alert">
                  <span>⚠</span>
                  <span>有 ${errCount} 個欄位填寫有誤，請修正紅框處後再送出。</span>
                </div>
              ` : customerFormServerError ? `
                <div class="form-error-banner" role="alert">
                  <span>⚠</span>
                  <span>${escapeHtml(customerFormServerError)}</span>
                </div>
              ` : ''}

              <button type="submit" class="btn-primary btn-dad btn-full" ${busy || c.totalQty === 0 ? 'disabled' : ''}>
                ${busy ? '送出中...' : c.totalQty === 0 ? '請先選擇農產數量' : `送出訂單・${formatNT(c.total)}`}
              </button>
            </form>
          </aside>
        </div>

        <footer class="card row-between text-xs muted">
          <span><strong style="color:var(--text);">安心保證：</strong>${escapeHtml(data.shop.honestNote || '露天草生微風疤不影響甜度・碰傷拍照傳 LINE 補寄')}</span>
          <span class="accent-text" style="font-weight:700;">📍 台中東勢・峰之莊園</span>
        </footer>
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

    const renderHarvestTab = () => `
      <!-- 今日已輸入總覽（一眼看清今天已經輸入了多少） -->
      <section class="card stack-sm" style="border-color:var(--primary);border-width:1.5px;">
        <div class="row-between">
          <div class="row" style="gap:8px;">
            <strong class="title-md">📋 今日產量回報狀態</strong>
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
                  <div class="row" style="gap:6px;">
                    <strong class="title-md">${escapeHtml(p.name)}</strong>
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
          ${busy ? '儲存中...' : changes.length > 0 ? `✔ 確認儲存今日產量（${changes.map(c => `${c.p.crop}${c.diff > 0 ? '+' + c.diff : c.diff}`).join('、')}）` : '已同步（點上方 − / + 調整今日產量）'}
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

      <!-- ② 現場客人購買／調整總庫存（防呆區，不影響今日產量紀錄） -->
      <section class="card stack-md">
        <div class="stack-sm" style="gap:4px;">
          <h2 class="title-lg">② 現場客人買走・調整總庫存</h2>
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
                    <div class="text-sm" style="font-weight:800;color:var(--danger);">
                      ${confirmMode === 'zero'
                        ? `⚠ 確定將「${escapeHtml(p.name)}」總庫存歸零（一次扣 ${p.stock} ${p.unit}）？`
                        : `⚠ 確定從「${escapeHtml(p.name)}」總庫存扣 1 ${p.unit}？（總庫存 ${p.stock} → ${Math.max(0, p.stock - 1)} ${p.unit}）`}
                    </div>
                    <div class="grid-2" style="grid-template-columns:1fr 1fr;gap:8px;">
                      <button type="button" id="btn-cancel-deduct" class="btn-md">取消</button>
                      <button type="button" data-confirm-deduct="${p.id}" data-mode="${confirmMode}" class="btn-confirm-deduct btn-danger btn-md" ${busy ? 'disabled' : ''}>
                        ${busy ? '處理中...' : confirmMode === 'zero' ? '✔ 確定歸零' : '✔ 確定扣 1'}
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
          <button type="button" id="toggle-history" class="btn-sm">${showHarvestHistory ? '▼' : '▶'} 檢視採收與扣數紀錄（${sortedDates.length} 天）</button>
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
    `;

    const renderOrdersTab = () => `
      <section class="card stack-md">
        <div class="row-between">
          <h1 class="title-lg">📦 訂單明細專區</h1>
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
              <div class="text-sm" style="font-weight:800;color:var(--primary);">📋 所有待出貨商品總計（備貨用）</div>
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
              ${pending.map(o => `
                <article class="surface-soft stack-sm" style="border-width:1.5px;">
                  <!-- 訂購人資訊 -->
                  <div class="row-between" style="align-items:flex-start;">
                    <div class="stack-sm" style="gap:3px;">
                      <div class="row" style="gap:8px;">
                        <span class="badge">訂購人</span>
                        <strong class="title-lg">${escapeHtml(o.customerName)}</strong>
                      </div>
                      <div class="text-sm">
                        電話：<a class="dad-phone-link tabular" href="tel:${escapeHtml(String(o.phone || '').replace(/[^\d+]/g, ''))}">${escapeHtml(o.phone)}</a>
                      </div>
                      <div class="text-xs muted tabular">${escapeHtml(o.id)} ・ ${escapeHtml(o.shipBatchLabel || '')}</div>
                    </div>
                    <div style="text-align:right;">
                      ${o.paymentMethod === 'cash'
                        ? `<span class="badge">收現 ${formatNT(o.total)}</span>`
                        : o.paymentVerified
                          ? `<span class="badge badge-success">✔ 已收款</span>`
                          : `<span class="badge badge-warning">待對帳（${escapeHtml(o.last5 || '未填')}）</span>`}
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
                      <button type="button" data-copy-addr="${escapeHtml(`${o.customerName} ${o.phone} ${o.address}`)}" class="btn-copy-addr btn-sm" style="flex-shrink:0;">複製寄件</button>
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
                      ? `<button type="button" data-pack="${o.id}" class="btn-pack btn-dad" ${busy ? 'disabled' : ''}>📦 已裝箱</button>`
                      : `<button type="button" class="btn-soft btn-dad" disabled>✔ 已裝箱完成</button>`}
                    <button type="button" data-ship="${o.id}" class="btn-ship btn-success btn-dad" ${busy ? 'disabled' : ''}>🚚 已出貨</button>
                  </div>
                </article>
              `).join('')}
            </div>
          `}
        ` : `
          ${shipped.length === 0 ? `
            <div class="surface-soft text-sm muted" style="text-align:center;padding:28px;">尚無已完成出貨的訂單</div>
          ` : `
            <div class="stack-sm">
              ${shipped.map(o => `
                <article class="surface-soft stack-sm text-sm" style="gap:6px;">
                  <div class="row-between">
                    <div>
                      <strong class="title-md">${escapeHtml(o.customerName)}</strong>
                      <span class="text-xs muted tabular" style="margin-left:6px;">${escapeHtml(o.phone)}</span>
                    </div>
                    <span class="badge badge-success">✔ 已出貨</span>
                  </div>
                  <div class="text-xs muted tabular">${escapeHtml(o.id)} ・ ${escapeHtml(o.shippingLabel)} ・ ${formatNT(o.total)}</div>
                  <div class="card" style="padding:8px 10px;">
                    ${o.items.map(i => `<div class="row-between text-sm"><span>• ${escapeHtml(i.name)}</span><strong class="tabular">× ${i.qty} ${escapeHtml(i.unit || '箱')}</strong></div>`).join('')}
                  </div>
                  ${o.trackingInfo ? `<div class="text-xs muted">配送資訊：${escapeHtml(o.trackingInfo)}</div>` : ''}
                </article>
              `).join('')}
            </div>
          `}
        `}
      </section>
    `;

    const renderSettingsTab = () => {
      const priceChanged = data.products.some(p => dadPriceDraft[p.id] !== p.price);
      return `
        <section class="card stack-md">
          <div class="row-between">
            <div>
              <h1 class="title-lg">🏷 調整今日價格</h1>
              <p class="text-xs muted">依市場行情隨時調整，儲存後公開網頁立即更新。</p>
            </div>
            <button type="button" id="btn-refresh" class="btn-sm" ${busy ? 'disabled' : ''}>重新整理</button>
          </div>

          <div class="stack-sm">
            ${data.products.map(p => {
              const dp = dadPriceDraft[p.id] ?? p.price;
              const changed = dp !== p.price;
              return `
                <div class="surface-soft stack-sm" style="gap:8px;border-color:${changed ? 'var(--primary)' : 'var(--border)'};border-width:${changed ? '2px' : '1px'};">
                  <div class="row-between">
                    <strong class="title-md">${escapeHtml(p.name)}</strong>
                    <span class="text-xs muted tabular">原價 ${formatNT(p.price)} / ${p.unit}</span>
                  </div>
                  <div class="dad-price-grid">
                    <button type="button" data-price-adj="${p.id}" data-delta="-50" class="dad-price-adj btn-md" style="padding:0;">−50</button>
                    <button type="button" data-price-adj="${p.id}" data-delta="-10" class="dad-price-adj btn-md" style="padding:0;">−10</button>
                    <strong class="tabular" style="text-align:center;font-size:1.12rem;color:${changed ? 'var(--primary)' : 'var(--text)'};">${formatNT(dp)}</strong>
                    <button type="button" data-price-adj="${p.id}" data-delta="10" class="dad-price-adj btn-primary btn-md" style="padding:0;">+10</button>
                    <button type="button" data-price-adj="${p.id}" data-delta="50" class="dad-price-adj btn-soft btn-md" style="padding:0;">+50</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>

          <button type="button" id="btn-save-prices" class="btn-primary btn-dad btn-full" ${busy || !priceChanged ? 'disabled' : ''}>
            ${busy ? '儲存中...' : priceChanged ? '✔ 確認更新網站價格' : '價格已同步'}
          </button>
        </section>

        <section class="card stack-md">
          <h2 class="title-lg">🚚 配送資訊與運費設定</h2>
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
              ${busy ? '儲存中...' : '✔ 儲存配送與運費設定'}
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
            <span>🌿 產量庫存</span>
          </button>
          <button type="button" data-dad-tab="orders" class="dad-tab-btn ${dadTab === 'orders' ? 'active' : ''}">
            <span class="row" style="gap:4px;justify-content:center;">
              <span>📦 訂單明細</span>
              ${pending.length > 0 ? `<span class="dad-tab-badge tabular">${pending.length}</span>` : ''}
            </span>
          </button>
          <button type="button" data-dad-tab="settings" class="dad-tab-btn ${dadTab === 'settings' ? 'active' : ''}">
            <span>🏷 價格配送</span>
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
      ? `【${data.shop.name}｜今日現採上架】\n東勢新鮮手摘分級上架囉：\n\n${inStockLines.join('\n')}\n\n👉 直接線上訂購（即時看庫存免等電話）：\n${pubUrl}`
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
              ${unverified.map(o => `
                <div class="surface-soft row-between">
                  <div class="text-sm">
                    <strong>${escapeHtml(o.customerName)}</strong>（${escapeHtml(o.id)}）— <strong class="tabular">${formatNT(o.total)}</strong>
                    <div class="text-xs muted">後五碼：<strong class="tabular" style="color:var(--text);">${escapeHtml(o.last5 || '尚未填寫')}</strong> ・ ${escapeHtml(o.createdAt)}</div>
                  </div>
                  <button type="button" data-verify="${o.id}" class="btn-verify btn-success btn-md" ${busy ? 'disabled' : ''}>✔ 確認收款</button>
                </div>
              `).join('')}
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
    if (!data || !data.shop) return;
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
    if (!data) return;

    if (activeMode === 'dad') {
      root.innerHTML = renderDadView();
      bindDadEvents();
    } else if (activeMode === 'admin') {
      root.innerHTML = renderAdminView();
      bindAdminEvents();
    } else {
      root.innerHTML = renderCustomerView();
      bindCustomerEvents();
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
    document.getElementById('hero-jump-products')?.addEventListener('click', () => {
      document.getElementById('products-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.querySelectorAll('.crop-filter').forEach(btn => {
      btn.addEventListener('click', () => { cropFilter = btn.dataset.filter; render(); });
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
              const warnSpan = lbl.querySelector('span[aria-hidden="true"]');
              if (warnSpan) warnSpan.remove();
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
        navigator.clipboard?.writeText(data.shop.bankInfo.account).catch(() => {});
        showToast('已複製匯款帳號');
      });
    }
    document.querySelectorAll('.open-wl').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = data.products.find(x => x.id === btn.dataset.wl);
        if (!p) return;
        document.getElementById('wl-prod-id').value = p.id;
        document.getElementById('wl-prod-label').textContent = p.name;
        document.getElementById('waitlist-modal').classList.remove('hidden');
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
            phone: customerForm.phone.trim(),
            address: customerForm.address.trim(),
            shippingType: customerShipping,
            paymentMethod: customerPayment,
            last5: customerPayment === 'transfer' ? customerForm.last5.trim() : '',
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
            <div><strong>總金額：</strong>${formatNT(res.order.total)}</div>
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

    document.querySelectorAll('.dad-price-adj').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.priceAdj;
        const delta = Number(btn.dataset.delta);
        const p = data.products.find(x => x.id === id);
        if (!p) return;
        dadPriceDraft[id] = Math.max(10, (dadPriceDraft[id] ?? p.price) + delta);
        render();
      });
    });

    document.getElementById('btn-save-prices')?.addEventListener('click', async () => {
      if (busy) return;
      busy = true; render();
      try {
        await apiPost('updateProductPrices', { prices: { ...dadPriceDraft } });
        data = await apiGetBootstrap();
        syncDadDraft(true);
        showToast('已更新網站今日價格');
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
        navigator.clipboard?.writeText(btn.dataset.copyAddr).catch(() => {});
        showToast('已複製寄件資訊');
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
      navigator.clipboard?.writeText(txt).catch(() => {});
      showToast('已複製推播文案');
    });
  }

  // ==================== 全域彈窗與啟動 ====================
  document.getElementById('wl-close').addEventListener('click', () => {
    document.getElementById('waitlist-modal').classList.add('hidden');
  });
  document.getElementById('om-close').addEventListener('click', () => {
    document.getElementById('order-modal').classList.add('hidden');
  });
  document.getElementById('wl-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      await apiPost('joinWaitlist', {
        productId: document.getElementById('wl-prod-id').value,
        name: document.getElementById('wl-name').value.trim(),
        phone: document.getElementById('wl-phone').value.trim(),
        qty: Number(document.getElementById('wl-qty').value)
      });
      document.getElementById('wl-form').reset();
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
    await initLiffIfConfigured();
    await refreshData(true);
  })();
})();
