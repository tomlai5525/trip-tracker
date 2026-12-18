/**
 * 讀車飛 Worker（Cloudflare Workers AI 版，唔使 Anthropic 或者任何 API key）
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
      "Access-Control-Allow-Origin": okOrigin ? origin : (allowed[0] || "null"),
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

    const prompt = `相入面應該係一張日本交通票（新幹線、JR、近鐵、私鐵、機場鐵路、巴士），亦可能係電子票截圖或者機票。
請讀出資料，只回覆一個 JSON 物件，唔好有任何其他文字，唔好用 Markdown。

欄位：
- "is_ticket": 係咪車飛或交通票（true/false）
- "date": 乘車日期，格式 YYYY-MM-DD。票上通常只有月日，年份按下面嘅行程日子推斷。讀唔到就 null
- "depart_time": 開車時間 "HH:MM"，冇就 null
- "arrive_time": 到達時間 "HH:MM"，冇就 null
- "from": 出發站，用漢字（例如 名古屋）
- "to": 到達站，用漢字（例如 大阪難波）
- "train": 列車名同車次（例如 "Hinotori 61號"、"Kodama 862"），冇就 null
- "car": 車廂（例如 "3號車"），冇就 null
- "seat": 座位（例如 "5A"），自由席就寫 "自由席"，冇就 null
- "price": 價錢（例如 "¥5,690"），冇就 null
- "operator": 鐵路或巴士公司（例如 "近鐵"、"JR東海"）
- "title": 一行標題，格式例如 "近鐵 Hinotori 名古屋 → 大阪難波"
- "note": 一兩句香港粵語，總結車次、車廂座位、價錢同要留意嘅嘢，例如 "Hinotori 61號，3號車 5A，¥5,690。"
- "warnings": 陣列，用香港粵語列出睇唔清或者唔肯定嘅地方；冇就 []

行程日子：
${days}`;

    let text = "";
    try {
      const out = await env.AI.run(env.MODEL || "@cf/meta/llama-4-scout-17b-16e-instruct", {
        messages: [
          { role: "system", content: "你係一個讀日本交通票嘅助手，只會回覆 JSON。" },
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

    // 只留預期嘅欄位，全部轉做文字
    const pick = {};
    for (const k of ["date", "depart_time", "arrive_time", "from", "to", "train", "car", "seat", "price", "operator", "title", "note"]) {
      pick[k] = ticket[k] == null ? null : String(ticket[k]).slice(0, 300);
    }
    pick.is_ticket = ticket.is_ticket !== false;
    pick.warnings = Array.isArray(ticket.warnings) ? ticket.warnings.slice(0, 6).map((w) => String(w).slice(0, 200)) : [];
    return json({ ticket: pick });
  },
};
