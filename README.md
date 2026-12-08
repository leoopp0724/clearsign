# 看懂再簽 ClearSign｜合約 × 估價單 雙核透視鏡

簽名或掏錢前 30 秒先照一下：結合 **隱私個資遮罩**、**AI 條文／報價白話拆解**、**台灣法規確定性規則庫**、**安全必換 vs 可延後砍價試算器**，以及**一鍵切換生活／職場 PM 模式**的實戰型 AI 防坑工具。

> 本系統為文件條文翻譯、報價拆解與公開法規提醒工具，無法取代正式律師諮詢或第三方鑑定；遇消費爭議請撥 1950 消保專線，勞資疑問請洽勞動部 1955。

## 檔案結構

```text
index.html          單頁前端（隱私遮罩畫筆、雙核解析、TW_RULES 規則庫、砍價試算器、協商腳本卡）
api/analyze.js      Vercel 後端中轉站（支援圖片 OCR 與文字貼上，Key 隱藏於環境變數）
vercel.json         Vercel 設定（函式逾時 60 秒與安全標頭）
assets/             Logo、首頁插圖、4 張寫實測試樣張（租屋合約、機車估價、裝潢混合、PM 委外）
```

## 模型與四種連線模式

* 雲端採用 Google `gemini-4-hydrogen`（失敗自動備援 `gemini-3.8-flash`），並自動過濾模型內部思考區塊（`thought: true`），確保 JSON 解析穩定。
* 右上角「開發測試設定」支援：`自動判斷（預設）`、`雲端後端 /api/analyze`、`本機暫存 Key`、`內建模擬展示模式（免網免 Key 上台保底）`。

## Vercel 部署 3 步驟

1. 登入 [Vercel](https://vercel.com/new) 匯入本 GitHub 儲存庫（Framework Preset 選 `Other`）。
2. 在 **Environment Variables** 新增 `GEMINI_API_KEY`（貼上 Google AI Studio 免費 Key）。
3. 點擊 **Deploy**，開啟網址確認右上角亮綠燈「雲端 AI」即上線完成。
