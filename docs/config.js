/**
 * 峰之莊園前端設定檔
 * 1. 部署完 Google Apps Script 後，將 Web App 網址貼入 GAS_API_URL。
 * 2. 尚未填入 GAS_API_URL 前，系統會自動以「本機範例預覽模式」運作，方便離線測試。
 * 3. 申請完 LINE LIFF 後，將 LIFF ID 填入 LIFF_ID，即可在 LINE 內自動識別爸爸與客人身分。
 */
window.FENG_MANOR_CONFIG = {
  GAS_API_URL: 'https://script.google.com/macros/s/AKfycbyl9hN_XLPgkposupzDR1dLmPVPME7fosjzUju9soGIY6AOe0idhys-FZmAvgRBZhWl9g/exec',
  LIFF_ID: ''      // 例如：'2001234567-AbCdEfGh'（選填，待建立 LINE LIFF 後再填入）
};
