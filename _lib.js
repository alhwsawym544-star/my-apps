// أدوات مشتركة للدوال الخلفية (الملفات التي تبدأ بـ _ لا تُنشر كمسارات في Vercel)
const hits = new Map();
const WINDOW_MS = 60_000;

export function getIp(req) {
  return String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
}

// حد بسيط للطلبات لكل IP؛ كافٍ لحماية المفتاح من الإساءة العابرة
export function rateLimited(ip, max = 10) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 500) {
    for (const [k, v] of hits) if (!v.some(t => now - t < WINDOW_MS)) hits.delete(k);
  }
  return recent.length > max;
}

export async function callOpenAI({ instructions, input, maxTokens = 700, json = false }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const upstream = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
        instructions,
        input,
        max_output_tokens: maxTokens,
        store: false,
        ...(json ? { text: { format: { type: "json_object" } } } : {})
      })
    });
    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      console.error("OpenAI API error:", upstream.status, payload?.error?.message);
      return { ok: false, status: upstream.status, text: "" };
    }
    const text = (payload.output || [])
      .flatMap(item => item.content || [])
      .filter(part => part.type === "output_text")
      .map(part => part.text)
      .join("\n")
      .trim();
    return { ok: true, status: 200, text };
  } finally {
    clearTimeout(timer);
  }
}
