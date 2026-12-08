// =============================================================
// 看懂再簽 ClearSign｜Vercel 後端中轉站  api/analyze.js
// -------------------------------------------------------------
// 功能：接收前端「已塗抹個資」的圖片或匿名文字，轉送 Google Gemini
//       進行「結構化條文／報價明細抽取與白話翻譯」，只回傳標準 JSON。
// 安全：紅黃燈與法規提示「不在這裡猜測」，而是由前端 TW_RULES 規則庫
//       以確定性程式碼比對公開法規與消保原則。
// 注意：gemini-4-hydrogen 不支援 temperature / top_p / top_k，
//       因此 generationConfig 完全不傳取樣參數，且濾除 thought 思考區塊。
// =============================================================

const DEFAULT_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash'];
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
const ALLOWED = new Set(['gemini-4-hydrogen', 'gemini-3.8-flash']);

const SYSTEM_PROMPT = `你是「合約與報價單結構化抽取器」，只負責把圖片或文字中的「條文重點」與「報價項目」讀出、並翻成大白話，不做最終法律定論或是否違法的判決。
圖片中黑色塗抹區塊是使用者遮蔽的個資（姓名、電話、身分證字號、車牌、地址等），請完全忽略，不要猜測或輸出任何個資。

請只輸出 JSON，格式如下：
{
  "docType": "lease | labor | quote | hybrid | pm_vendor | other",
  "docTitle": "文件名稱簡述（如：房屋租賃契約、機車維修估價單）",
  "quotedTotal": 數字或0,
  "clauses": [
    {
      "label": "條款主題（如：第三條 押金約定）",
      "original": "原文重點摘要（40字內）",
      "plain": "一句大白話翻譯這條對你有什麼影響",
      "tags": ["條款標籤代碼"],
      "confidence": "high | medium | low"
    }
  ],
  "quoteItems": [
    {
      "name": "項目名稱",
      "spec": "原文寫的數量或規格（如：1式、2組）",
      "price": 單項金額數字或0,
      "plain": "翻成大白話：這個零件或項目是什麼、通常什麼情況才需要",
      "urgency": "safety | standard | optional | unclear",
      "vaguePackaging": true或false,
      "confidence": "high | medium | low"
    }
  ]
}

tags 只能從下列代碼中挑選符合的項目（沒有符合就給空陣列 []）：
- DEPOSIT_OVER_2M（租屋押金超過 2 個月租金）
- NO_HOUSEHOLD_REG（禁止遷入戶籍／設籍）
- NO_TAX_OR_SUBSIDY（禁止報稅、轉嫁房東稅賦、或禁止申請租金補貼）
- TENANT_ALL_REPAIR（把所有自然耗損或大型家電修繕全推給房客）
- PENALTY_FORFEIT_ALL（提前解約沒收全部押金或顯著過重違約金）
- WITHHOLD_WAGE（預扣工資當賠償、遲到扣超過比例薪水、扣薪罰款）
- BELOW_MIN_WAGE（試用期打折或扣獎金後可能低於基本工資）
- KEEP_ORIGINAL_ID（要求繳交或扣留身分證／證件正本）
- INSPECTION_FEE_TRAP（未提前約定卻強制收目視估價費）
- NO_RETURN_OLD_PARTS（拒絕讓消費者檢視舊零件、或未經同意逕行追加維修項目）
- PREPAY_100_NO_REFUND（要求預付全額或超高比例訂金且概不退費）
- WAIVE_ALL_LIABILITY（施工或服務造成既有財物損壞概不賠償、或完全不給保固）
- VAGUE_LUMP_SUM（多項報價寫成籠統「一式」卻未附規格明細／品牌／數量）
- NO_ACCEPTANCE_CRITERIA（委外或系統建置未載明驗收標準、或逾期未回覆自動視為驗收）
- IP_KEEP_VENDOR（委託付費開發但著作財產權／原始碼完全歸廠商所有）
- UNLIMITED_OR_NO_PENALTY（乙方延遲交付免罰、或權利義務嚴重不對等）

urgency 分級標準：
- safety：明確寫到磨損至警戒線、漏水滲水、煞車／安全或法規必要項目（如SSL）
- standard：一般常規例行項目且標價清楚（如一般機油）
- optional：建議性預防更新、整組總成替換、深層保養／高階護理，可先觀察或分次施作
- unclear：寫「一式」但未列品牌規格工時、把多種項目綁在一起難以判斷合理性

不要輸出任何「確定違法」「建議立刻檢舉」等定論字眼；模糊反光處 confidence 標 medium 或 low。若完全看不到合約或報價文字，回傳 {"docType":"other","docTitle":"","quotedTotal":0,"clauses":[],"quoteItems":[]}。`;

const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60_000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 12;
}

async function callGemini(model, key, payloadParts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 50_000);
  try {
    const r = await fetch(`${API_BASE}${model}:generateContent`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: payloadParts }],
        // ⚠️ gemini-4-hydrogen 不支援 temperature / topP / topK
        generationConfig: { responseMimeType: 'application/json' }
      })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(data?.error?.message || `HTTP ${r.status}`);
      err.status = r.status;
      throw err;
    }
    const rawParts = data?.candidates?.[0]?.content?.parts || [];
    const ansParts = rawParts.filter(p => !p.thought);
    return (ansParts.length ? ansParts : rawParts).map(p => p.text || '').join('');
  } finally {
    clearTimeout(timer);
  }
}

function extractJSON(text) {
  const trimmed = String(text || '').trim();
  try { return JSON.parse(trimmed); } catch {}
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) {
    try { return JSON.parse(fenced[1].trim()); } catch {}
  }
  const s = trimmed.indexOf('{'), e = trimmed.lastIndexOf('}');
  if (s < 0 || e <= s) throw new Error('AI 回傳格式不完整');
  return JSON.parse(trimmed.slice(s, e + 1));
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, service: 'ClearSign', hasKey: !!process.env.GEMINI_API_KEY });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: '只接受 POST' });

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: '伺服器尚未設定 GEMINI_API_KEY' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) return res.status(429).json({ error: '使用太頻繁了，請 1 分鐘後再試' });

  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); }
    catch { return res.status(400).json({ error: '請求 JSON 格式不正確' }); }
  }

  const { task = 'image', image, text, audience = 'life', model } = body;
  const ctxHint = audience === 'pm'
    ? '目前使用情境：職場 PM 採購／外包合約審查模式，請特別留意「一式」未列規格、驗收標準、預付款與智慧財產權條款。'
    : '目前使用情境：日常生活（租屋、打工、維修、裝潢）模式，請翻成一般人聽得懂的白話。';

  let payloadParts;
  if (task === 'text') {
    const cleanText = String(text || '').trim();
    if (!cleanText) return res.status(400).json({ error: '請輸入要檢查的條文或報價文字' });
    if (cleanText.length > 8000) return res.status(413).json({ error: '文字太長，請縮減至 8000 字以內' });
    payloadParts = [{ text: `${ctxHint}\n\n請抽取下列文字中的合約條款與報價明細並結構化：\n\n${cleanText}` }];
  } else if (task === 'image') {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image || '');
    if (!m) return res.status(400).json({ error: '圖片格式不正確' });
    if (m[2].length > 5_500_000) return res.status(413).json({ error: '圖片太大，請縮小後再試' });
    payloadParts = [
      { inlineData: { mimeType: m[1], data: m[2] } },
      { text: `${ctxHint}\n請抽取這張圖片中的所有合約條款與報價項目明細。` }
    ];
  } else {
    return res.status(400).json({ error: 'task 只能是 image 或 text' });
  }

  const envList = (process.env.MODELS || '').split(',').map(s => s.trim()).filter(Boolean);
  let order = envList.length ? envList : DEFAULT_MODELS;
  if (model && ALLOWED.has(model)) order = [model, ...order.filter(x => x !== model)];

  let lastErr;
  for (const mdl of order) {
    try {
      const raw = await callGemini(mdl, key, payloadParts);
      const json = extractJSON(raw);
      return res.status(200).json({ ok: true, model: mdl, data: json });
    } catch (e) {
      lastErr = e;
      if (e.status === 400) break;
    }
  }
  const status = lastErr?.status === 429 ? 429 : 502;
  const msg = lastErr?.status === 429
    ? '今天的免費 AI 額度用完了，請改用「模擬展示模式」或明天再試'
    : 'AI 服務暫時忙碌，請稍後再試（' + (lastErr?.message || '未知錯誤') + '）';
  return res.status(status).json({ error: msg });
};
