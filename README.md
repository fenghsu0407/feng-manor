# 峰之莊園｜台中東勢百香果・四季豆自產自銷

退休公務員「峰爸」於台中東勢半山腰經營的自產自銷小農果園（草生栽培、不噴有害農藥、季節限量現採）之線上訂購與果園即時管理系統。

## 公開網址（GitHub Pages）
- 公開訂購頁：https://fenghsu0407.github.io/feng-manor/
- 峰爸果園工作台：`https://fenghsu0407.github.io/feng-manor/?mode=dad&key=<DAD_ACCESS_KEY>`
- 管理者對帳後台：`https://fenghsu0407.github.io/feng-manor/?mode=admin&key=<ADMIN_ACCESS_KEY>`

> 尚未填入 `docs/config.js` 的 `GAS_API_URL` 前，網站會自動以「本機範例預覽模式」顯示（方便試看客人端／爸爸端／管理者端）；填入 Google Apps Script 網址後即正式接通 Google Sheets 並自動對公開訪客隱藏後台切換列。

## 系統架構（零月費方案）
- **前端（`docs/`）**：純靜態 HTML / CSS / JS，部署於 GitHub Pages（無建置依賴）。
- **資料庫（Google Sheets）**：`config`、`products`、`orders`、`daily_harvest`、`inventory_logs`、`waitlist`、`line_logs` 7 張分頁。
- **後端與 LINE Webhook（`gas/Code.gs`）**：Google Apps Script Web App，負責防超賣鎖定（`LockService`）、每日 `14:00` 宅配截單自動分批、10 分鐘限時採收撤銷、LINE Messaging API 自動推播與免費關鍵字回覆。

## 文件
- 系統架構說明：[ARCHITECTURE.md](./ARCHITECTURE.md)
- 上線與 LINE 官方帳號串接手冊：[DEPLOY_GUIDE.md](./DEPLOY_GUIDE.md)
