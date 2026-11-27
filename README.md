# 日本旅遊手帖

原生 HTML、CSS、JavaScript，無前端套件或 CDN。行程、票券、日文大字卡與本機記帳在首次離線快取完成後可離線使用。試算表同步與地圖連結需要網路。

## 本機預覽

在本資料夾執行。檢查使用 Python 3 和 Node.js 24，網站本身無需安裝依賴。

```sh
node scripts/check-sync.mjs
python3 scripts/check.py --stage _site
python3 -m http.server 8000 --bind 127.0.0.1 --directory _site
```

瀏覽 [localhost:8000](http://localhost:8000/)。看見「已可離線使用」後即可斷線測試。發布至 HTTPS 後，在 iPhone 用 Safari 開啟，點「分享」→「加入主畫面」，再從主畫面開啟一次並等快取完成。

## 旅遊原檔與備份

在 iPhone 從主畫面開啟 App 後，選擇「設定與備份」→「匯入 JSON」。匯入的行程、票券、記帳和旅途資料儲存在這台裝置。匯出 JSON 也會包含本機已設定的試算表網址與同步金鑰，請自行保管該檔案。

原始 `tsuhsianti-proportional.ttf` 的通用授權未涵蓋網頁嵌入。本專案採用由 Noto Sans TC 轉換而成的 Trip Sans TC WOFF2，依 SIL Open Font License 1.1 隨附授權文件。日文大字卡優先使用 iOS 系統日文字型。[justfont 通用授權](https://store.justfont.com/universal-contract) · [Noto Sans TC 原始檔與授權](https://github.com/google/fonts/tree/main/ofl/notosanstc)

`python3 scripts/generate-icons.py` 可重新生成三張 PNG。檔案內容改變後重新執行封裝，封裝以所有靜態檔案的內容生成新版快取識別碼。App 顯示更新提示後，使用者可選擇何時重新載入。

## Google 試算表

1. 在目標試算表選擇「擴充功能 → Apps Script」。貼上 `apps-script/Code.gs`，或在 App 設定點「複製 Apps Script」。
2. 在 Apps Script「專案設定 → 指令碼屬性」新增 `API_KEY`，使用一組長隨機金鑰，例如用 `openssl rand -hex 32` 產生。
3. 部署為「網頁應用程式」，執行身分選自己，存取權選「任何人」，再將以 `/exec` 結尾的網址加上 `?key=你的金鑰`，貼到 App 設定。既有部署請更新為新版。
4. 首次點「同步試算表」會讀取遠端明細和匯率。預設讀取「設定」分頁的 B1（1 CAD 可兌多少 JPY），該分頁不存在時使用 110。若現有工作簿把匯率放在 C4，可設定指令碼屬性 `RATE_SHEET` 為實際分頁名稱，`RATE_CELL` 為 `C4`。

同名的三個記帳分頁沿用舊同步的 A–J 欄。第一列是欄名，K、L 欄供 App 記錄 ID 和刪除狀態。個人的預載旅費作為本機起點，新增或編輯才會排入同步。試算表中沒有 ID 的既有資料會匯入為獨立記錄。App 會先把變更存到本機，確認試算表寫入成功後才移除待同步項目。

## GitHub Pages

在新建的空 GitHub repo 進入「Settings → Pages」，Source 選「GitHub Actions」。將 `OWNER/REPO` 改成該 repo：

```sh
git init -b main
git add . && git commit -m "Build offline Japan trip PWA"
git remote add origin git@github.com:OWNER/REPO.git
git push -u origin main
```

Workflow 只上傳檢查過的靜態檔案，Git 也會忽略旅遊原檔和私人備份。部署完成後從 Pages 頁面取得 `https://OWNER.github.io/REPO/`。[GitHub Pages 自訂工作流說明](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

