# 正覺無人機挑戰賽網上計分

裁判各用 A、B、C 站網址入分，電視用成績顯示網址。老師在管理畫面控制正式比賽何時開放，也可在「派發網址／QR Code」選擇對應的示範或正式比賽 QR Code，讓裁判用 iPad 相機掃描。示範和正式比賽分開儲存。

- A 站勾選 G1、G2 及有效終點降落。
- B 站填吹箱得分，確認有否有效返回 H。
- C 站分別選擇 L1、L2、H 的 10、5 或 0 分。
- 三站都輸入實測秒數，再核對畫面計算的總分及完成狀態。

## 網站及資料

GitHub Pages 從 `docs/` 發布頁面。瀏覽器以 HTTPS 連到 Cloudflare Worker，成績由 D1 保存。管理員、裁判及電視各有獨立連結。帶有入場代碼的網址只交給對應使用者。

管理頁在瀏覽器內使用 [QR Code Generator 2.0.4](https://github.com/kazuhikoarase/qrcode-generator) 將現有網址轉成 QR Code。套件隨網站發布，授權載於 `docs/vendor/qrcode-LICENSE.txt`。

部署時以 Wrangler 套用 `schema.sql`，再發布 Worker。以下環境資料由部署者提供：

- `EVENT_JSON` 存該次比賽的隊號、學校、校內隊次和各站限時。
- `SCORE_KEYS_JSON` 存管理員代碼及兩組 A、B、C、TV 代碼。
- `CORS_ORIGIN` 為 GitHub Pages 的來源。
- `docs/config.js` 指定 Worker 網址。

開賽前在示範模式試入分及核對電視。正式比賽由管理員開放後，再使用正式網址入分。
