# 峰之莊園（東勢百香果・四季豆）零／極低月費系統落地藍圖

## 1. 系統定位與核心原則
- **爸爸端零負擔**：大字體、大按鈕、免打字；日常只需要做兩件事——「採完點選今日箱數上架」、「裝完出貨按完成」。
- **消除客源焦慮**：公開網址直接掛在現有 Google Maps 商家頁（「峰之莊園《百香果、四季豆自產自銷，歡迎來電》」）；售完自動轉為「下一批開採通知（排隊登記）」，讓爸爸隨時看得到有多少人在等下一批。
- **管理者低維運**：你下班後只需花 1 分鐘在手機核對銀行入帳後五碼，其餘訂單確認、開採上架、出貨通知皆由系統自動處理。

---

## 2. 零／極低月費技術架構建議（兩套路線比較）

| 項目 | 方案 A：Google Sheets + Apps Script（最省心入門） | 方案 B：Cloudflare Pages + Supabase（長期最穩、擴充性最高） |
| :--- | :--- | :--- |
| **前端公開網址** | Cloudflare Pages / GitHub Pages（靜態網頁，免月費） | Cloudflare Pages / Vercel（靜態或輕量全端） |
| **資料庫** | Google Sheets（你用手機 Google 試算表 App 就能直接看帳、改價格） | Supabase PostgreSQL（免費方案支援標準關聯式資料庫與 API） |
| **後端與 LINE 串接** | Google Apps Script Web App 呼叫 LINE Messaging API | Cloudflare Workers / Supabase Edge Functions 呼叫 LINE Messaging API |
| **適合階段** | 初期快速上線、每日訂單 1–50 筆、希望直接用試算表改資料 | 熟客累積、需要精準庫存鎖定防超賣、後續串接第三方金流（綠界／藍新／LINE Pay） |
| **固定月費預估** | 網站與資料庫 NT$0；LINE 依實際群發用量採官方免費或輕用量方案 | 網站與資料庫免費額度內 NT$0；網域若不另購可用免費子網域 |

> 註：各雲端服務與 LINE 官方帳號的免費額度及方案費率可能隨時間調整，正式申請前請以各服務官方網站最新公告為準。

**實務建議**：
- 若想「這週就先讓爸爸開始收單」→ 先走 **方案 A（Google Sheets 當資料庫）**，你改價錢、查帳最直覺。
- 若預計同時搶購人潮較多（怕兩位客人同時搶最後一箱導致超賣），或接下來馬上要串接第三方金流 → 直接走 **方案 B（Supabase 資料庫交易鎖定）**。

---

## 3. 資料表結構（Google Sheets 分頁 / Supabase 資料表皆通用）

1. **`products`（農產品項與即時庫存）**
   - `product_id`, `crop`（百香果／四季豆）, `name`, `spec`, `unit`, `price`, `stock`, `temp_type`（ambient/chilled）, `updated_at`
2. **`orders`（訂單紀錄）**
   - `order_id`, `created_at`, `customer_name`, `phone`, `line_user_id`, `items_json`, `shipping_type`, `address`, `payment_method`, `last5`, `payment_verified`, `subtotal`, `shipping_fee`, `total`, `status`（pending/packed/shipped）, `note`
3. **`waitlist`（下一批開採排隊名單）**
   - `waitlist_id`, `product_id`, `customer_name`, `phone`, `line_user_id`, `qty`, `created_at`, `notified`
4. **`line_logs`（LINE 推播紀錄）**
   - `log_id`, `sent_at`, `type`, `target`, `message`, `status`
5. **`daily_harvest`（依日期記錄之單日採收帳本 — 防失憶核心）**
   - `harvest_date`（`YYYY-MM-DD`）, `product_id`, `reported_qty`, `updated_at`
   - **核心原則**：以日期為單位顯示「今日已採收 X 箱（未採顯示 0）」，爸爸隨時看得到今天到底報過幾箱，不怕忘記重複按。當日需增減時直接按 `− / +` 微調今日數字，系統僅計算差額（`delta = new_today - old_today`）對 `products.stock` 做原子加減（`stock = stock + delta`），既免心算昨日剩餘，也防併發超賣；下修時自動校驗不得低於今日已被客人訂走的數量。
6. **`inventory_logs`（採收與庫存異動流水帳 — 10 分鐘限時撤銷）**
   - `inv_log_id`, `harvest_date`, `created_at`（timestamp）, `product_id`, `delta`, `reason`（`daily_adjust` / `order_deduct` / `walkin_deduct` / `revert`）, `reverted`
   - **限時撤銷規則**：僅「今日最新一筆未撤銷且於 **10 分鐘內** 送出」的紀錄提供誤按撤銷按鈕（撤銷前同樣檢查庫存不可扣成負數）；超過 10 分鐘或跨日歷史紀錄自動鎖定，當日後續微調一律改由品項卡片上的 `− / +` 處理。

---

## 4. LINE 官方帳號建置與省費技巧（尚未建置的起步清單）

1. **建立 LINE 官方帳號（LINE Official Account）**
   - 至 LINE Official Account Manager（manager.line.biz）使用個人 LINE 帳號免費註冊「一般帳號」，名稱設定為「峰之莊園｜東勢百香果・四季豆」。
2. **開啟 Messaging API（供系統自動通知用）**
   - 在官方帳號後台設定中啟用 Messaging API，取得 `Channel Access Token` 與 `Channel Secret`（妥善保存，勿公開）。
3. **節省 LINE 訊息則數的關鍵設計**
   - **Reply API（免費）vs. Push API（計入方案則數）**：客人主動在 LINE 點選「查詢今日現貨／回報後五碼」時使用 Reply API 回覆不計費；只有在爸爸主動「上架開採推播」或「出貨主動通知」時才消耗 Push 則數。
   - **LIFF（LINE Front-end Framework）**：將公開訂購頁包成 LIFF 連結放在官方帳號「圖文選單（Rich Menu）」，客人在 LINE 裡面點開直接下單，系統就能自動綁定 `line_user_id`，後續出貨自動推播完全免填 LINE ID。

---

## 5. Google Maps 商家頁導流檢核表
- **網站欄位**：填入正式上線後的「峰之莊園公開訂購網址」。
- **簡介與最新動態**：放上「24 小時線上即時看現貨與下單，不必等電話；售完可留 LINE 排隊下一批」。
- **商品頁籤**：將百香果與四季豆各規格上架到 Google 商家商品區，點擊連結直接導向訂購頁。
- **出貨箱內小卡**：每箱放一張印有「峰之莊園 LINE 官方帳號 QR Code」的小卡，讓第一次買的客人掃碼變回購熟客，逐步建立穩定客源。
