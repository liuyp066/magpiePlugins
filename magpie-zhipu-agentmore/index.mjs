import { createHash, randomUUID } from "node:crypto"
import { createServer } from "node:http"

const PROVIDER_ID = "zhipu-agentmore"
const PROVIDER_NAME = "智谱清言 AgentMore"
const BASE_URL = "https://agentmore.chatglm.cn"
const DEFAULT_ASSISTANT_ID = "65940acff94777010aa6b796"
const DEFAULT_DEVICE_ID = "00000000000000000000000000000000"
const SIGN_SECRET = "8a1317a7468aa3ad86e997d08f3f31cb"

function generateSignHeaders(deviceId = DEFAULT_DEVICE_ID) {
  const t = Date.now().toString()
  const n = t.length
  const r = t.split("").map((s) => Number(s))
  const a = (r.reduce((s, i) => s + i, 0) - r[n - 2]) % 10
  const timestamp = t.substring(0, n - 2) + a + t.substring(n - 1, n)
  const nonce = randomUUID().replace(/-/g, "")
  const requestId = randomUUID().replace(/-/g, "")
  const sign = createHash("md5").update(`${timestamp}-${nonce}-${SIGN_SECRET}`).digest("hex")

  return {
    "App-Name": "chatglm",
    "X-App-Platform": "pc",
    "X-App-Version": "0.0.1",
    "X-Device-Id": deviceId,
    "X-Nonce": nonce,
    "X-Request-Id": requestId,
    "X-Sign": sign,
    "X-Timestamp": timestamp,
  }
}

function decodeJwtPayload(jwt) {
  if (!jwt || typeof jwt !== "string") return null
  const parts = jwt.trim().split(".")
  if (parts.length !== 3) return null
  try {
    return JSON.parse(Buffer.from(parts[1], "base64").toString("utf8"))
  } catch {
    return null
  }
}

// Extracts chatglm_refresh_token or chatglm_token from raw string (cURL, cookie header, JSON, or bare JWT)
function extractTokenFromInput(raw = "") {
  const text = String(raw || "").trim()
  if (!text) return ""

  // 1. Prefer chatglm_refresh_token=... if present in cURL or Cookie string
  const refreshMatch = text.match(/chatglm_refresh_token=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)
  if (refreshMatch) return refreshMatch[1]

  // 2. Check chatglm_token=...
  const accessMatch = text.match(/chatglm_token=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)
  if (accessMatch) return accessMatch[1]

  // 3. Find all JWT-shaped tokens in text and prefer the one with type === "refresh"
  const jwts = text.match(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g)
  if (jwts && jwts.length > 0) {
    for (const candidate of jwts) {
      const p = decodeJwtPayload(candidate)
      if (p?.type === "refresh") return candidate
    }
    return jwts[0]
  }

  return text
}

async function refreshAccessToken(refreshToken, deviceId = DEFAULT_DEVICE_ID) {
  const res = await fetch(`${BASE_URL}/chatglm/user-api/user/refresh`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json;charset=utf-8",
      Authorization: `Bearer ${refreshToken}`,
      ...generateSignHeaders(deviceId),
    },
    body: JSON.stringify({}),
  })
  const data = await res.json().catch(() => ({}))
  if ((data?.status === 0 || data?.status === 200) && data?.result?.access_token) {
    const access = data.result.access_token
    const refresh = data.result.refresh_token || refreshToken
    const payload = decodeJwtPayload(access)
    const expires = payload?.exp ? payload.exp * 1000 : Date.now() + 24 * 3600 * 1000
    return { access, refresh, expires }
  }
  const err = new Error(data?.message || `Failed to refresh token (HTTP ${res.status})`)
  if (res.status === 401 || data?.status === 401) err.signIn = "expired"
  throw err
}

async function fetchUserInfo(accessToken, deviceId = DEFAULT_DEVICE_ID) {
  const res = await fetch(`${BASE_URL}/chatglm/user-api/user/info`, {
    method: "GET",
    headers: {
      "Content-Type": "application/json;charset=utf-8",
      Authorization: `Bearer ${accessToken}`,
      ...generateSignHeaders(deviceId),
    },
  })
  const data = await res.json().catch(() => ({}))
  if ((data?.status === 0 || data?.status === 200) && data?.result) {
    return data.result
  }
  const err = new Error(data?.message || `HTTP ${res.status}`)
  if (res.status === 401 || data?.status === 401) err.signIn = "expired"
  throw err
}

async function fetchScoreRecords(accessToken, deviceId = DEFAULT_DEVICE_ID) {
  const res = await fetch(`${BASE_URL}/chatglm/member-api/member/score_record?page=1&page_size=50`, {
    method: "GET",
    headers: {
      "Content-Type": "application/json;charset=utf-8",
      Authorization: `Bearer ${accessToken}`,
      ...generateSignHeaders(deviceId),
    },
  })
  const data = await res.json().catch(() => ({}))
  if ((data?.status === 0 || data?.status === 200) && Array.isArray(data?.result?.list)) {
    return data.result.list
  }
  return []
}

async function verifyAndBuildAuth(rawInput) {
  const rawToken = extractTokenFromInput(rawInput)
  if (!rawToken) return { type: "failed", error: "未检测到有效的智谱清言 Token" }

  const payload = decodeJwtPayload(rawToken)
  const deviceId = payload?.device_id || randomUUID().replace(/-/g, "")
  let access = rawToken
  let refresh = rawToken
  let expires = payload?.exp ? payload.exp * 1000 : Date.now() + 24 * 3600 * 1000

  if (payload?.type === "refresh") {
    const renewed = await refreshAccessToken(rawToken, deviceId)
    access = renewed.access
    refresh = renewed.refresh
    expires = renewed.expires
  }

  const info = await fetchUserInfo(access, deviceId)
  return {
    type: "success",
    access,
    refresh,
    expires,
    accountId: info?.profile?.nickname?.show_value || info?.nickname || payload?.sub || "智谱用户",
    uid: info?._id || payload?.uid || "",
    deviceId,
  }
}

// Local browser sign-in guide page with bookmarklet & auto-extracting input
function startBrowserLoginServer() {
  return new Promise((resolve, reject) => {
    let settled = false
    let resolveToken
    let rejectToken
    const tokenPromise = new Promise((res, rej) => {
      resolveToken = res
      rejectToken = rej
    })

    const server = createServer(async (req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*")
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
      res.setHeader("Access-Control-Allow-Headers", "*")

      if (req.method === "OPTIONS") {
        res.writeHead(204)
        res.end()
        return
      }

      const u = new URL(req.url, "http://127.0.0.1")

      if (u.pathname === "/callback") {
        let token = u.searchParams.get("token") || ""
        if (req.method === "POST") {
          let body = ""
          for await (const chunk of req) body += chunk
          try {
            const parsed = JSON.parse(body)
            token = parsed.token || parsed.cookie || body
          } catch {
            token = body
          }
        }
        const extracted = extractTokenFromInput(token)
        if (!extracted || !extracted.startsWith("eyJ")) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" })
          res.end(JSON.stringify({ ok: false, error: "未识别到有效的 JWT Token，请确保已登录 agentmore.chatglm.cn" }))
          return
        }
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        res.end(JSON.stringify({ ok: true }))
        if (!settled) {
          settled = true
          resolveToken(extracted)
          setTimeout(() => server.close(), 1000)
        }
        return
      }

      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      const consoleSnippet = `fetch("http://127.0.0.1:${port}/callback",{method:"POST",body:document.cookie}).then(()=>alert("✅ 已自动发送至 Magpie，请回到 Magpie 查看！"))`

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      res.end(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>登录智谱清言 (AgentMore) - Magpie 授权向导</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f5f7fb; color: #1f2329; margin: 0; padding: 36px 16px; }
    .card { max-width: 660px; margin: 0 auto; background: #fff; border-radius: 14px; padding: 28px 32px; box-shadow: 0 8px 28px rgba(0,0,0,0.06); }
    h2 { margin-top: 0; font-size: 20px; display: flex; align-items: center; gap: 8px; }
    .step { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px 18px; margin-bottom: 16px; }
    .step-title { font-weight: 600; margin-bottom: 8px; color: #0f172a; }
    .btn { display: inline-block; background: #4f46e5; color: #fff; text-decoration: none; padding: 9px 18px; border-radius: 8px; font-weight: 500; font-size: 14px; border: none; cursor: pointer; }
    .btn:hover { background: #4338ca; }
    .btn-outline { background: #eef2ff; color: #4f46e5; border: 1px solid #c7d2fe; }
    code { background: #1e293b; color: #38bdf8; padding: 10px 12px; border-radius: 8px; display: block; font-size: 12px; word-break: break-all; margin: 8px 0; user-select: all; }
    textarea { width: 100%; box-sizing: border-box; height: 80px; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; font-family: monospace; font-size: 12px; margin-top: 8px; }
    .status { margin-top: 12px; font-size: 14px; font-weight: 500; }
  </style>
</head>
<body>
  <div class="card">
    <h2>🚀 智谱清言 (AgentMore) 账号一键接入 Magpie</h2>
    <div class="step">
      <div class="step-title">第一步：在浏览器打开并登录智谱清言网页版</div>
      <a class="btn" href="https://agentmore.chatglm.cn/" target="_blank">👉 点此打开 agentmore.chatglm.cn 登录账号</a>
    </div>

    <div class="step">
      <div class="step-title">第二步（方式 A - 极速自动回传）：在智谱清言网页按 F12 -> Console (控制台) 粘贴运行</div>
      <div style="font-size:13px;color:#475569;">复制下方命令，在已登录的 <b>agentmore.chatglm.cn</b> 页面按 <b>F12</b> 打开控制台 (Console) 粘贴并回车，即可全自动识别并回传给 Magpie：</div>
      <code id="cmd">${consoleSnippet.replace(/</g, "&lt;")}</code>
      <button class="btn btn-outline" onclick="navigator.clipboard.writeText(document.getElementById('cmd').innerText);this.innerText='✅ 已复制命令，去智谱网页 F12 Console 粘贴回车即可'">📋 一键复制自动提取命令</button>
    </div>

    <div class="step">
      <div class="step-title">第二步（方式 B - 智能识别粘贴）：随便粘贴 Cookie / cURL / Token</div>
      <div style="font-size:13px;color:#475569;">你也可以把抓包的整段 <b>cURL</b>、整段 <b>Cookie</b> 或 <b>chatglm_refresh_token</b> 随便粘在下面，系统会自动提取出长效 refresh_token：</div>
      <textarea id="raw" placeholder="在此粘贴 cURL、document.cookie 或 chatglm_refresh_token..."></textarea>
      <div style="margin-top:10px;">
        <button class="btn" onclick="submitToken()">✅ 自动识别并完成登录</button>
      </div>
      <div id="msg" class="status"></div>
    </div>
  </div>
  <script>
    async function submitToken() {
      const val = document.getElementById('raw').value.trim();
      const msg = document.getElementById('msg');
      if (!val) { msg.style.color = '#dc2626'; msg.innerText = '请先粘贴内容'; return; }
      const res = await fetch('/callback', { method: 'POST', body: val });
      const data = await res.json();
      if (data.ok) {
        msg.style.color = '#16a34a';
        msg.innerText = '🎉 识别成功！已自动绑定到 Magpie，你可以关闭此页面了。';
      } else {
        msg.style.color = '#dc2626';
        msg.innerText = '❌ ' + (data.error || '识别失败');
      }
    }
  </script>
</body>
</html>`)
    })

    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve({
        url: `http://127.0.0.1:${port}`,
        waitForToken: (signal) =>
          new Promise((res, rej) => {
            if (signal?.aborted) {
              server.close()
              return rej(new Error("登录已取消"))
            }
            signal?.addEventListener(
              "abort",
              () => {
                settled = true
                server.close()
                rej(new Error("登录已取消"))
              },
              { once: true },
            )
            tokenPromise.then(res, rej)
          }),
      })
    })
  })
}

const MODELS = {
  "glm-5.3": {
    id: "glm-5.3",
    name: "GLM-5.3",
    limit: { context: 128000, output: 16384 },
    reasoning: true,
    temperature: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    variants: {
      low: {},
      high: {},
      max: {},
    },
  },
  "glm-5.3-max": {
    id: "glm-5.3-max",
    name: "GLM-5.3 (极致推理)",
    limit: { context: 128000, output: 32768 },
    reasoning: true,
    temperature: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    variants: {
      max: {},
    },
  },
  "glm-5.3-flash": {
    id: "glm-5.3-flash",
    name: "GLM-5.3-Flash (低耗积分)",
    limit: { context: 128000, output: 16384 },
    reasoning: true,
    temperature: true,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    variants: {
      low: {},
      high: {},
      max: {},
    },
  },
}

function parseModelAndEffort(requestedModel = "glm-5.3", requestedEffort = "") {
  const m = String(requestedModel).toLowerCase()
  let selected_model = "glm-5.3"
  let reasoning_effort = "high"

  if (m.includes("flash")) {
    selected_model = "glm-5.3-flash"
  } else {
    selected_model = "glm-5.3"
  }

  if (requestedEffort && ["low", "high", "max"].includes(requestedEffort)) {
    reasoning_effort = requestedEffort
  } else if (m.endsWith("-max")) {
    reasoning_effort = "max"
  } else if (m.endsWith("-low") || m.endsWith("-fast")) {
    reasoning_effort = "low"
  } else {
    reasoning_effort = "high"
  }

  return { selected_model, reasoning_effort }
}

function buildPromptFromMessages(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) return "你好"
  if (messages.length === 1) {
    const content = messages[0].content
    return typeof content === "string"
      ? content
      : Array.isArray(content)
      ? content.map((c) => c.text || "").join("\n")
      : String(content || "")
  }
  const parts = []
  for (const msg of messages) {
    const role = msg.role === "system" ? "System" : msg.role === "assistant" ? "Assistant" : "User"
    const text =
      typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
        ? msg.content.map((c) => c.text || "").join("\n")
        : String(msg.content || "")
    if (msg.role === "system") {
      parts.push(`[System Instruction]\n${text}`)
    } else {
      parts.push(`${role}: ${text}`)
    }
  }
  return parts.join("\n\n")
}

const round = (n) => Math.round(Number(n) * 100) / 100

export async function ZhipuAgentMorePlugin() {
  return {
    config: async (config) => {
      config.provider ??= {}
      const was = config.provider[PROVIDER_ID] ?? {}
      config.provider[PROVIDER_ID] = {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: `${BASE_URL}/v1`,
        ...was,
        models: { ...MODELS, ...(was.models ?? {}) },
      }
    },
    provider: {
      id: PROVIDER_ID,
      async models(provider) {
        return provider.models
      },
    },
    auth: {
      provider: PROVIDER_ID,
      refreshLead: 10 * 60 * 1000,
      async refresh(auth) {
        const refreshToken = auth?.refresh
        if (!refreshToken) return undefined
        const renewed = await refreshAccessToken(refreshToken, auth?.deviceId || DEFAULT_DEVICE_ID)
        return {
          ...auth,
          access: renewed.access,
          refresh: renewed.refresh,
          expires: renewed.expires,
        }
      },
      async usage(getAuth) {
        const auth = await getAuth()
        if (!auth?.access) return { error: "未登录", signIn: "expired" }
        try {
          const deviceId = auth.deviceId || DEFAULT_DEVICE_ID
          const [info, records] = await Promise.all([
            fetchUserInfo(auth.access, deviceId),
            fetchScoreRecords(auth.access, deviceId),
          ])
          const leftScore = round(info?.member_info?.left_score ?? 0)
          const nickname = info?.profile?.nickname?.show_value || info?.nickname || auth.accountId || "智谱用户"
          const rule = info?.member_info?.score_rule || "清言积分"

          const nowSec = Math.floor(Date.now() / 1000)
          let totalGranted = 0
          const expiryBuckets = new Map()
          for (const rec of records) {
            const sc = Number(rec?.score ?? 0)
            const exp = Number(rec?.expired_at ?? 0)
            if (sc > 0 && exp > nowSec) {
              totalGranted += sc
              expiryBuckets.set(exp, (expiryBuckets.get(exp) || 0) + sc)
            }
          }

          const limit = Math.max(leftScore, round(totalGranted) || leftScore || 6700)
          const usedAmount = round(Math.max(0, limit - leftScore))
          const usedPct = limit > 0 ? Math.max(0, Math.min(100, (usedAmount / limit) * 100)) : 0

          const sortedExpiries = [...expiryBuckets.entries()].sort((a, b) => a[0] - b[0])
          const soonest = sortedExpiries[0]

          const mainWindow = {
            name: "总积分",
            used: usedPct,
            amount: usedAmount,
            limit,
            unit: "credits",
          }

          if (soonest) {
            const soonestIso = new Date(soonest[0] * 1000).toISOString()
            const soonestScore = Math.min(leftScore, round(soonest[1]))
            mainWindow.resetsAt = soonestIso
            mainWindow.runsOutAt = soonestIso
            mainWindow.runsOut = soonestScore
          }

          const windows = [mainWindow]

          const tierMap = new Map()
          for (const rec of records) {
            const sc = Number(rec?.score ?? 0)
            const exp = Number(rec?.expired_at ?? 0)
            if (sc <= 0 || exp <= nowSec) continue
            const daysLeft = Math.ceil((exp - nowSec) / 86400)
            const label =
              daysLeft <= 1
                ? "今日签到积分 (24h到期)"
                : daysLeft <= 31
                ? `邀请奖励 (${daysLeft}天后到期)`
                : `任务奖励 (${daysLeft}天后到期)`
            const prev = tierMap.get(label)
            tierMap.set(label, {
              score: (prev?.score || 0) + sc,
              expSec: prev ? Math.min(prev.expSec, exp) : exp,
            })
          }

          for (const [label, tier] of tierMap.entries()) {
            const iso = new Date(tier.expSec * 1000).toISOString()
            const s = round(tier.score)
            windows.push({
              name: label,
              used: 0,
              amount: 0,
              limit: s,
              unit: "credits",
              resetsAt: iso,
              runsOutAt: iso,
              runsOut: s,
              aside: true,
            })
          }

          return {
            plan: rule,
            user: nickname,
            signIn: "kept",
            windows,
          }
        } catch (e) {
          return {
            error: e?.message ?? String(e),
            signIn: e?.signIn === "expired" ? "expired" : "kept",
          }
        }
      },
      async checkin(getAuth) {
        const auth = await getAuth()
        if (!auth?.access) return { outcome: "failed", message: "未登录" }
        try {
          const res = await fetch(`${BASE_URL}/chatglm/member-api/member/daily_login_score`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json;charset=utf-8",
              Authorization: `Bearer ${auth.access}`,
              ...generateSignHeaders(auth.deviceId || DEFAULT_DEVICE_ID),
            },
          })
          const data = await res.json().catch(() => ({}))
          const credit = Number(data?.result?.score ?? 200)
          if (data?.status === 0 || data?.status === 200) {
            return { outcome: "claimed", credit, message: "每日登录积分领取成功" }
          }
          if (data?.status === 10001 || String(data?.message).includes("已领取")) {
            return { outcome: "done", credit, message: data?.message || "今日已领取" }
          }
          return { outcome: "failed", message: data?.message || `HTTP ${res.status}` }
        } catch (e) {
          return { outcome: "failed", message: e?.message ?? String(e) }
        }
      },
      loader: async (getAuth) => {
        const a0 = await getAuth()
        if (!a0?.access) return {}
        return {
          baseURL: `${BASE_URL}/v1`,
          apiKey: "agentmore",
          async fetch(input, init = {}) {
            const auth = (await getAuth()) || a0
            const r0 = input instanceof Request ? input : null
            let body = init.body ?? (r0 ? await r0.text() : undefined)
            if (body instanceof ArrayBuffer) body = new TextDecoder().decode(body)
            else if (ArrayBuffer.isView(body))
              body = new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))

            let reqData = {}
            try {
              reqData = JSON.parse(body || "{}")
            } catch {}

            const requestedModel = reqData.model || "glm-5.3"
            const isStream = Boolean(reqData.stream)
            const requestedEffort = reqData.reasoning_effort || reqData.reasoningEffort || ""
            const { selected_model, reasoning_effort } = parseModelAndEffort(requestedModel, requestedEffort)
            const promptText = buildPromptFromMessages(reqData.messages)
            const deviceId = auth.deviceId || DEFAULT_DEVICE_ID

            const upstreamBody = {
              assistant_id: DEFAULT_ASSISTANT_ID,
              conversation_id: "",
              chat_type: "user_chat",
              meta_data: {
                cogview: { rm_label_watermark: true },
                is_test: false,
                input_question_type: "xxxx",
                channel: "",
                chat_mode: "",
                reasoning_effort,
                selected_model,
                is_networking: false,
                platform: "pc",
              },
              messages: [
                {
                  role: "user",
                  content: [{ type: "text", text: promptText }],
                },
              ],
            }

            const upstreamHeaders = {
              Accept: "text/event-stream",
              "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
              Authorization: `Bearer ${auth.access}`,
              "Cache-Control": "no-cache",
              "Content-Type": "application/json",
              Cookie: `chatglm_token=${auth.access}; chatglm_refresh_token=${auth.refresh || ""}`,
              Origin: BASE_URL,
              Referer: `${BASE_URL}/`,
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
              ...generateSignHeaders(deviceId),
            }

            const upstreamRes = await fetch(`${BASE_URL}/chatglm/backend-api/assistant/stream`, {
              method: "POST",
              headers: upstreamHeaders,
              body: JSON.stringify(upstreamBody),
              signal: init.signal ?? r0?.signal,
            })

            if (!upstreamRes.ok) {
              const errText = await upstreamRes.text()
              return new Response(
                JSON.stringify({
                  error: {
                    message: `AgentMore error (${upstreamRes.status}): ${errText}`,
                    type: "upstream_error",
                    code: upstreamRes.status,
                  },
                }),
                {
                  status: upstreamRes.status,
                  headers: { "Content-Type": "application/json" },
                },
              )
            }

            const completionId = `chatcmpl-${randomUUID().replace(/-/g, "")}`
            const created = Math.floor(Date.now() / 1000)
            const encoder = new TextEncoder()
            const decoder = new TextDecoder("utf-8")

            if (isStream) {
              const stream = new ReadableStream({
                async start(controller) {
                  const pushChunk = (delta, finish_reason = null) => {
                    const frame = {
                      id: completionId,
                      object: "chat.completion.chunk",
                      created,
                      model: requestedModel,
                      choices: [{ index: 0, delta, finish_reason }],
                    }
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`))
                  }

                  pushChunk({ role: "assistant", content: "" })

                  let fullContent = ""
                  let fullThought = ""
                  let buffer = ""

                  try {
                    for await (const chunk of upstreamRes.body) {
                      buffer += decoder.decode(chunk, { stream: true })
                      const lines = buffer.split("\n")
                      buffer = lines.pop() || ""

                      for (const line of lines) {
                        const trimmed = line.trim()
                        if (!trimmed.startsWith("data:")) continue
                        const jsonStr = trimmed.slice(5).trim()
                        if (!jsonStr || jsonStr === "[DONE]") continue

                        try {
                          const event = JSON.parse(jsonStr)
                          const parts = event.parts || []
                          const isIncremental = event.meta_data && event.meta_data.if_increase_push === true

                          for (const part of parts) {
                            if (part.role !== "assistant" || !Array.isArray(part.content)) continue
                            for (const item of part.content) {
                              if (item.type === "think" && item.think) {
                                let deltaThink = ""
                                if (isIncremental) {
                                  deltaThink = item.think
                                  fullThought += deltaThink
                                } else if (item.think.length > fullThought.length) {
                                  deltaThink = item.think.slice(fullThought.length)
                                  fullThought = item.think
                                }
                                if (deltaThink) pushChunk({ reasoning_content: deltaThink })
                              } else if (item.type === "text" && typeof item.text === "string") {
                                let deltaText = ""
                                if (isIncremental) {
                                  deltaText = item.text
                                  fullContent += deltaText
                                } else if (item.text.length > fullContent.length && part.status !== "finish") {
                                  deltaText = item.text.slice(fullContent.length)
                                  fullContent = item.text
                                } else if (!fullContent && item.text) {
                                  deltaText = item.text
                                  fullContent = item.text
                                }
                                if (deltaText) pushChunk({ content: deltaText })
                              }
                            }
                          }
                        } catch {}
                      }
                    }
                    pushChunk({}, "stop")
                    controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                    controller.close()
                  } catch (err) {
                    controller.error(err)
                  }
                },
              })

              return new Response(stream, {
                status: 200,
                headers: {
                  "Content-Type": "text/event-stream; charset=utf-8",
                  "Cache-Control": "no-cache",
                  "X-Magpie-Sign-In": "kept",
                },
              })
            }

            // Non-streaming
            let fullContent = ""
            let fullThought = ""
            let buffer = ""

            for await (const chunk of upstreamRes.body) {
              buffer += decoder.decode(chunk, { stream: true })
              const lines = buffer.split("\n")
              buffer = lines.pop() || ""
              for (const line of lines) {
                const trimmed = line.trim()
                if (!trimmed.startsWith("data:")) continue
                const jsonStr = trimmed.slice(5).trim()
                if (!jsonStr || jsonStr === "[DONE]") continue
                try {
                  const event = JSON.parse(jsonStr)
                  const parts = event.parts || []
                  const isIncremental = event.meta_data && event.meta_data.if_increase_push === true
                  for (const part of parts) {
                    if (part.role !== "assistant" || !Array.isArray(part.content)) continue
                    for (const item of part.content) {
                      if (item.type === "think" && item.think) {
                        if (isIncremental) fullThought += item.think
                        else if (item.think.length > fullThought.length) fullThought = item.think
                      } else if (item.type === "text" && typeof item.text === "string") {
                        if (isIncremental) fullContent += item.text
                        else if (item.text.length > fullContent.length) fullContent = item.text
                      }
                    }
                  }
                } catch {}
              }
            }

            return new Response(
              JSON.stringify({
                id: completionId,
                object: "chat.completion",
                created,
                model: requestedModel,
                choices: [
                  {
                    index: 0,
                    message: {
                      role: "assistant",
                      content: fullContent,
                      ...(fullThought ? { reasoning_content: fullThought } : {}),
                    },
                    finish_reason: "stop",
                  },
                ],
                usage: {
                  prompt_tokens: promptText.length,
                  completion_tokens: fullContent.length,
                  total_tokens: promptText.length + fullContent.length,
                },
              }),
              {
                status: 200,
                headers: {
                  "Content-Type": "application/json; charset=utf-8",
                  "X-Magpie-Sign-In": "kept",
                },
              },
            )
          },
        }
      },
      methods: [
        {
          type: "oauth",
          label: "在浏览器打开智谱清言登录向导 (自动识别 Token)",
          authorize: async () => {
            const srv = await startBrowserLoginServer()
            return {
              url: srv.url,
              instructions: "已在浏览器打开智谱清言登录向导，按页面提示一键回传即可自动完成登录...",
              method: "auto",
              callback: async (_code, { signal } = {}) => {
                const rawToken = await srv.waitForToken(signal)
                return verifyAndBuildAuth(rawToken)
              },
            }
          },
        },
        {
          type: "oauth",
          label: "直接粘贴 cURL / Cookie / chatglm_refresh_token 登录",
          prompts: [
            {
              key: "token",
              message: "直接粘贴整段 cURL、Cookie 或 chatglm_refresh_token（自动识别提取）",
              placeholder: "支持直接粘贴 Copy as cURL、document.cookie 或 eyJhbGci...",
              required: true,
            },
          ],
          authorize: async (inputs) => {
            const rawInput = String(inputs?.token || "").trim()
            return {
              url: "",
              instructions: "正在自动提取并验证智谱清言 Token...",
              method: "auto",
              opened: true,
              callback: async () => verifyAndBuildAuth(rawInput),
            }
          },
        },
      ],
    },
  }
}

export default ZhipuAgentMorePlugin
