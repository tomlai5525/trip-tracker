# 日本之旅行程（PWA）

- `trip.json`：行程資料，朋友部機會自動載入新版。
- `index.html`、`app.js`、`style.css`：頁面。
- `sw.js`：離線快取。改咗頁面檔案之後，將入面嘅 `VERSION` 加一。
- `manifest.webmanifest`、`icons/`、`screenshots/`：安裝做 app 用。
- `worker/worker.js`：讀車飛用嘅 Cloudflare Worker（用 Workers AI，唔使 API key），唔使放上 GitHub Pages 都得，但放埋喺 repo 都冇問題（入面冇 key）。

編輯：喺網址後面加 `#edit`，㩒「編輯行程」，填 GitHub 資料同 token；要用讀車飛就再填 Worker 網址同密碼。
