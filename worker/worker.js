/**
 * 讀車飛同收據 Worker（Cloudflare Workers AI 版，唔使任何 API key）
 *
 * 要喺 Cloudflare 設定：
 *   Bindings：加一個 Workers AI binding，變數名叫 AI
 *   Variables and Secrets：
 *     APP_SECRET      Secret  自己諗一串長密碼，網頁設定要填同一串
 *     ALLOWED_ORIGIN  Text    你嘅 GitHub Pages 網域，例如 https://yourname.github.io
 *     MODEL           Text    （可以唔設）預設 @cf/meta/llama-4-scout-17b-16e-instruct
 *                             讀得唔準可以試 @cf/google/gemma-4-26b-a4b-it
 */
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": origin || "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-App-Key",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
      status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
    });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!okOrigin) return json({ error: "origin_not_allowed" }, 403);
    if (!env.APP_SECRET || request.headers.get("X-App-Key") !== env.APP_SECRET) return json({ error: "unauthorized" }, 401);
    if (!env.AI) return json({ error: "missing_ai_binding", status: "冇 AI binding" }, 502);

    let body;
    try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
    const image = body && body.image;
    if (typeof image !== "string" || image.length < 100 || image.length > 8_000_000) return json({ error: "bad_image" }, 400);
    const mediaType = ["image/jpeg", "image/png", "image/webp"].includes(body.mediaType) ? body.mediaType : "image/jpeg";
    const days = Array.isArray(body.days)
      ? body.days.slice(0, 40).map((d) => `${String(d.date).slice(0, 10)} ${String(d.title || "").slice(0, 40)}`).join("\n")
      : "";

    const prompt = `呢張相係用戶為日本旅行影低嘅：交通票（新幹線、JR、近鐵、私鐵、機場鐵路、巴士、機票，包括電子票截圖）、門票或酒店等預約確認、收據、發票、價錢牌或者餐牌。
請讀出資料，只回覆一個 JSON 物件，唔好有任何其他文字，唔好用 Markdown。

重要規則：
1. 只要係買食物或者飲品嘅收據（餐廳、拉麵店、麺屋、壽司、快餐、咖啡店、居酒屋、便利店買嘢食），"kind" 一定要填 "food"，唔好填 "receipt"。
2. 收據上面通常印住時間（例如 12:40），一定要填入 "depart_time"。
3. "amount" 一定係「合計」嗰個數，唔係「お預り」亦唔係「お釣り」。
4. "note" 只可以用繁體中文寫一兩句簡單總結，唔好抄錄或者音譯相入面嘅日文；睇唔清就寫短啲，唔好估。
5. 漢字照相入面寫，唔好改字（例如「勝尾寺」唔好寫成「勝尾寿」）。

欄位：
- "kind": "ticket"（交通票、機票）、"booking"（門票、酒店、活動嘅預約或付款確認）、"food"（餐廳、快餐店、咖啡店、居酒屋、拉麵店、便利店買嘢食或者飲品嘅收據）、"receipt"（其他收據、發票）、"price_tag"（價錢牌）、"menu"（餐牌）或者 "other"
- "readable": 認到金額或者車次先係 true；張相矇或者乜都認唔到就 false
- "date": 日期（乘車日、使用日或者收據日期），格式 YYYY-MM-DD。冇寫年份就按下面嘅行程日子推斷。冇就 null
- "depart_time": 開車時間 "HH:MM"；收據就填收據上面嘅時間；冇就 null
- "arrive_time": 到達時間 "HH:MM"，冇就 null
- "from": 出發站，用漢字（例如 名古屋）；唔係交通票就 null
- "to": 到達站，用漢字（例如 大阪難波）；唔係交通票就 null
- "train": 列車名同車次，列車名用英文寫（例如 "Hinotori 61號"、"Kodama 862"、"Rapi:t β 32號"）；冇就 null
- "car": 車廂（例如 "3號車"），冇就 null
- "seat": 座位（例如 "5A"），自由席就寫 "自由席"，冇就 null
- "name": 店名、景點名或者主要買咗嘅嘢，保留原文（日文照寫，唔好翻譯）；交通票就 null。"food" 就寫餐廳名加分店名，唔寫食咗咩（例如 "McDonald's 道頓堀店"、"一蘭 難波店"、"すき家 心斎橋店"）；收據冇印分店就只寫餐廳名
- "amount": 要俾或者已經俾嘅總金額（連稅嘅合計、総額、合計、total），用數字同主單位：日圓係円數（例如 3600），港幣係元（例如 63.31）。唔好攞單件價、找續、お預り、現金投入額或者卡號。認唔清就 null
- "currency": "JPY" 或者 "HKD"。¥、円、日本店舖收據係 JPY；HK$ 或者香港收據係 HKD
- "paid": 收據、發票、付款確認、已經買咗嘅車飛係 true；價錢牌、餐牌、報價、未買嘅嘢係 false
- "operator": 鐵路、巴士公司或者店舖集團，冇就 null
- "title": 一行標題。交通票例如 "近鐵 Hinotori 名古屋 → 大阪難波"；"food" 同 name 一樣，寫餐廳名加分店名；其他用店名或者景點名
- "note": 一兩句香港粵語總結。交通票寫車次、車廂座位同價錢；"food" 只寫總數；其他收據寫買咗咩同總數；價錢牌或者餐牌寫件貨同價錢
- "warnings": 陣列，用香港粵語列出睇唔清或者唔肯定嘅地方；冇就 []

行程日子：
${days}`;

    let text = "";
    try {
      const out = await env.AI.run(env.MODEL || "@cf/meta/llama-4-scout-17b-16e-instruct", {
        messages: [
          { role: "system", content: "你係一個讀日本旅行車飛、收據同價錢牌嘅助手，只會回覆 JSON。" },
          { role: "user", content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:${mediaType};base64,${image}` } },
          ] },
        ],
        max_tokens: 1024,
        temperature: 0.1,
      });
      const r = out && (out.response ?? out.choices?.[0]?.message?.content ?? out.result?.response);
      text = typeof r === "string" ? r : JSON.stringify(r ?? "");
    } catch (e) {
      return json({ error: "upstream_error", status: String(e && e.message || e).slice(0, 120) }, 502);
    }

    let ticket = null;
    try { ticket = JSON.parse(text.replace(/```json|```/g, "").trim()); } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) { try { ticket = JSON.parse(m[0]); } catch {} }
    }
    if (!ticket || typeof ticket !== "object") return json({ error: "unreadable" }, 422);

    // 只留預期嘅欄位，全部轉做文字或數字
    const pick = {};
    for (const k of ["kind", "date", "depart_time", "arrive_time", "from", "to", "train", "car", "seat", "name", "currency", "operator", "title", "note"]) {
      pick[k] = ticket[k] == null ? null : String(ticket[k]).slice(0, 300);
    }
    const amt = Number(String(ticket.amount ?? "").replace(/[^\d.]/g, ""));
    pick.amount = ticket.amount != null && amt > 0 && amt <= 10_000_000 ? amt : null;
    if (pick.currency !== "HKD") pick.currency = "JPY";
    pick.paid = ticket.paid === true || ticket.paid === "true";
    pick.readable = ticket.readable !== false && ticket.readable !== "false";
    pick.warnings = Array.isArray(ticket.warnings) ? ticket.warnings.slice(0, 6).map((w) => String(w).slice(0, 200)) : [];
    return json({ ticket: pick });
  },
};
