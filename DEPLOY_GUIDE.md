# 峰之莊園・正式上線與 LINE 串接手冊

## 線上資源與專案結構
- **公開網站（GitHub Pages）**：https://fenghsu0407.github.io/feng-manor/
- **GitHub 專案**：https://github.com/fenghsu0407/feng-manor
- `docs/`：公開網站靜態檔（`index.html`、`styles.css`、`app.js`、`config.js`、`assets/`）
- `gas/Code.gs`：Google Apps Script 後端（接 Google Sheets、防併發超賣、14:00 截單、10 分鐘限時撤銷、爸爸改價／配送設定、LINE 推播與免費關鍵字回覆）

---

## 步驟一：啟用 Google Apps Script 後端（約 3 分鐘）

雲端 Google Sheets「峰之莊園營運資料庫」與 7 張分頁已建置完成，只需將後端程式發布成 Web App：

1. 開啟雲端試算表「**峰之莊園營運資料庫**」→ 上方選單 **擴充功能 → Apps Script**。
2. 清空預設程式碼，貼上雲端資料夾內最新版 `Code.gs.txt`（或本專案 `gas/Code.gs`）的全部內容，按儲存（`Ctrl+S`）。
3. 切回試算表的 **`config`** 分頁，先修改敏感與帳務資訊：
   - `B5`～`B7`（`BANK_NAME`、`BANK_ACCOUNT`、`BANK_HOLDER`）：改為實際匯款銀行、帳號、戶名。
   - `B12`（`DAD_ACCESS_KEY`）、`B13`（`ADMIN_ACCESS_KEY`）：改為只有你們知道的英文數字密碼。
4. 回到 Apps Script，點右上角 **部署 → 新增部署作業**：
   - 類型：**網頁應用程式**
   - 執行身分：**我**
   - 誰可以存取：**所有人**
   - 按「**部署**」（首次需授權存取自己的試算表），複製產生的 **Web 應用程式網址**（`https://script.google.com/macros/s/.../exec`）。
5. 將該 `exec` 網址填入 `docs/config.js` 的 `GAS_API_URL` 並推送至 GitHub `main` 分支（等待約 1 分鐘 GitHub Pages 更新）。
   - 更新後，公開網站會自動從「範例預覽模式」切換為「正式連線模式」，並自動對公開訪客隱藏頂部預覽切換列。

> 提醒：以後若有修改 `Code.gs`，務必在 Apps Script「部署 → 管理部署作業」點編輯 → 選「建立新版本」重新部署才會生效。

---

## 步驟二：角色專屬入口（立即可用）

接上 `GAS_API_URL` 後，三個角色使用同一公開網域、依參數與權限分流：

- **公開訂購頁（掛上 Google Maps 商家「網站」與 LINE 圖文選單）**：
  `https://fenghsu0407.github.io/feng-manor/`
- **峰爸果園工作台（設為爸爸手機主畫面捷徑，或接 LINE LIFF）**：
  `https://fenghsu0407.github.io/feng-manor/?mode=dad&key=你的B12密碼`
  - 功能：單日動態採收報量（`− / +1 / +3 / +5`，10 分鐘誤按撤銷）、調整今日時價（`−50 / −10 / +10 / +50`）、修改常溫／冷藏運費與配送公告、填物流單號並一鍵出貨通知。
- **管理者對帳後台（你的手機書籤）**：
  `https://fenghsu0407.github.io/feng-manor/?mode=admin&key=你的B13密碼`
  - 功能：轉帳核銷（亮綠燈給爸爸看）、一鍵複製即時庫存推播文案、檢視訂單與候補名單。

---

## 步驟三：建立 LINE 官方帳號並串接（約 5 分鐘，隨時可接）

系統在未填 Token 前以 `LINE_DRY_RUN = TRUE` 運作（先記在 `line_logs` 不實際發送）。辦好 LINE 官方帳號後依序操作：

1. **免費建立官方帳號**：至 [LINE Official Account Manager](https://manager.line.biz/) 登入個人 LINE，建立「峰之莊園｜東勢百香果・四季豆」。
2. **啟用 Messaging API 並取得 Token**：
   - 官方帳號後台右上角 **設定 → Messaging API → 啟用 Messaging API**（建立 Provider 與 Channel）。
   - 關閉不必要的「自動回應訊息」（建議在「回應設定」開啟 **Webhook**）。
   - 前往 [LINE Developers Console](https://developers.line.biz/console/) 進入該 Messaging API Channel → **Messaging API** 分頁：
     - **Webhook URL**：貼入步驟一的 GAS Web App 網址（`https://script.google.com/macros/s/.../exec`），按下 **Verify** 並開啟 **Use webhook**。
     - **Channel access token (long-lived)**：按下 Issue 發行，**直接貼入試算表 `config!B16`**（切勿公開張貼），並將 `config!B17`（`LINE_DRY_RUN`）改為 `FALSE`。
3. **10 秒自動綁定你與峰爸的 LINE User ID**：
   - 你和峰爸加入官方帳號好友後，各自在聊天室傳送「**`綁定`**」（或「`我的ID`」）。
   - 系統會透過免費 Reply API 自動回覆各自的 `U...` 格式 LINE User ID。
   - 將峰爸的 ID 貼入試算表 `config!B14`（`DAD_LINE_USER_IDS`），將你的 ID 貼入 `config!B15`（`ADMIN_LINE_USER_IDS`）。
4. **客人免費自助關鍵字（不扣 LINE 免費 Push 額度）**：
   - 客人在官方帳號傳送「`現貨`」、「`訂購`」、「`百香果`」、「`價格`」，會即時回傳當日剩餘庫存與公開訂購連結。
   - 客人直接傳送「純 5 位數字」（匯款後五碼），系統自動記錄於 `line_logs` 方便對帳。
5. **進階選配：讓爸爸從 LINE 圖文選單一鍵免帳密進入（LIFF）**：
   - 在 LINE Developers Console 同一個 Provider 下新增 **LINE Login Channel** → 新增 **LIFF App**：
     - Size：`Full`
     - Endpoint URL：`https://fenghsu0407.github.io/feng-manor/?mode=dad`
   - 取得公開的 `LIFF ID`（例如 `2001234567-AbCdEfGh`），填入 `docs/config.js` 的 `LIFF_ID` 並推送更新。
   - 之後爸爸點 LINE 選單即可自動驗證白名單 `config!B14` 免輸金鑰進入；一般客人圖文選單則直接開 `https://fenghsu0407.github.io/feng-manor/`（或設定客人用 LIFF 綁定出貨推播）。

---

## 步驟四：資安強化與正式上線必做設定（強烈建議）

為避免公開專案或網址紀錄導致後台金鑰與顧客資料外洩，更新本專案程式碼後請依序完成以下設定：

1. **立即更換既有預設金鑰**：
   - 若試算表 `config` 分頁的 `DAD_ACCESS_KEY`（`B12`）或 `ADMIN_ACCESS_KEY`（`B13`）仍為舊版預設值，請立刻改為高強度隨機字串（建議 20 碼以上英文數字混合）。
2. **將敏感設定移至指令碼屬性（`Script Properties`，優先於試算表讀取）**：
   - 開啟 Apps Script → 左側齒輪 **專案設定** → **指令碼屬性（Script Properties）**，可新增下列同名鍵覆寫試算表設定（避免試算表不小心分享出去時連帶外洩金鑰）：
     - `DAD_ACCESS_KEY`
     - `ADMIN_ACCESS_KEY`
     - `LINE_CHANNEL_ACCESS_TOKEN`
     - `LINE_WEBHOOK_SECRET`
     - `LIFF_CHANNEL_ID`
     - `DAD_LINE_USER_IDS`
     - `ADMIN_LINE_USER_IDS`
3. **保護 LINE Webhook 端點（防止偽造事件）**：
   - 由於 Google Apps Script Web App 平台不開放讀取 HTTP 請求標頭（無法直接取得 `X-Line-Signature`），本系統改採自訂 URL 驗證密鑰：
   - 先設定 `LINE_WEBHOOK_SECRET`（一組隨機長字串），並將 LINE Developers Console 的 **Webhook URL** 設為：
     `https://script.google.com/macros/s/<部署ID>/exec?webhook_token=<你的LINE_WEBHOOK_SECRET>`
   - 未帶正確 `webhook_token` 的請求將被直接拒絕，不會寫入 `line_logs`。
4. **啟用 LIFF ID Token 後端驗簽（若使用 LIFF 免金鑰直入）**：
   - 若設定了 `docs/config.js` 的 `LIFF_ID`，請一併在 Script Properties 填入該 LINE Login Channel 的 **`LIFF_CHANNEL_ID`**（純數字 Channel ID）。
   - 後端只會接受經 `https://api.line.me/oauth2/v2.1/verify` 驗簽通過的 `lineIdToken`，不再直接信任未驗簽的 `lineUserId`。
5. **前端網址列自動隱藏金鑰**：
   - 開啟 `?mode=admin&key=...` 或 `?mode=dad&key=...` 後，前端會在記憶體保留本次連線金鑰並立即從網址列移除 `key` 參數，降低截圖與 Referer 外洩風險。
6. **重新部署才會生效**：
   - 更新 `gas/Code.gs` 後，請務必到 Apps Script「**部署 → 管理部署作業 → 編輯 → 建立新版本**」重新發佈。
