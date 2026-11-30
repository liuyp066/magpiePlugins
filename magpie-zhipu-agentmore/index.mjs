import { createHash, randomUUID } from "node:crypto"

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
          // Group active positive score grants by expiry time
          let totalGranted = 0
          const expiryBuckets = new Map() // expired_at (sec) -> sum of score
          for (const rec of records) {
            const sc = Number(rec?.score ?? 0)
            const exp = Number(rec?.expired_at ?? 0)
            if (sc > 0 && exp > nowSec) {
              totalGranted += sc
              // Group into same-hour bucket so grants from same task batch merge cleanly
              const bucketExp = exp
              expiryBuckets.set(bucketExp, (expiryBuckets.get(bucketExp) || 0) + sc)
            }
          }

          const limit = Math.max(leftScore, round(totalGranted) || leftScore || 6700)
          const usedAmount = round(Math.max(0, limit - leftScore))
          const usedPct = limit > 0 ? Math.max(0, Math.min(100, (usedAmount / limit) * 100)) : 0

          // Find soonest expiring batch
          const sortedExpiries = [...expiryBuckets.entries()].sort((a, b) => a[0] - b[0])
          const soonest = sortedExpiries[0] // [expSec, amount]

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

          // Add sub-windows for each distinct expiry tier (e.g. 今日登录 24h, 邀请奖励 30天, 任务奖励 365天)
          const tierMap = new Map() // label -> { score, expSec }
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
          label: "使用 chatglm_refresh_token 登录智谱清言 (AgentMore)",
          prompts: [
            {
              key: "token",
              message: "请输入 agentmore.chatglm.cn Cookie 中的 chatglm_refresh_token (或 chatglm_token)",
              placeholder: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
              required: true,
            },
          ],
          authorize: async (inputs) => {
            const rawToken = String(inputs?.token || "").trim()
            return {
              url: "",
              instructions: "正在验证智谱清言 Token...",
              method: "auto",
              opened: true,
              callback: async () => {
                if (!rawToken) return { type: "failed", error: "Token 不能为空" }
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
              },
            }
          },
        },
      ],
    },
  }
}

export default ZhipuAgentMorePlugin
