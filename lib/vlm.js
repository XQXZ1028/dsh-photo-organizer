/**
 * Local VLM adapter. Discovers an ollama or OpenAI-compatible endpoint on
 * localhost, picks the best vision model, then classifies 480px previews.
 * Everything is optional: any failure degrades to heuristics, never to an error.
 */

export const TAXONOMY = ['人物', '风景', '美食', '动物', '建筑', '文档', '活动', '物品', '其他']

const PREF = [
  /qwen3[._-]?vl/i,
  /qwen2[._]5[._-]?vl/i,
  /qwen2[._-]?vl/i,
  /qwen.*vl/i,
  /internvl/i,
  /minicpm[._-]?v/i,
  /glm[._-]?4[._\d]*v/i,
  /llava/i,
  /gemma3/i,
  /moondream/i,
  /phi[._-]?4/i,
  /vision/i,
]
const VISIONY = /(vl|vision|llava|minicpm-v|moondream|gemma3|internvl|glm-4.*v|pixtral|nanollava)/i

export const PROMPT = `你是照片分类器。只看这张图，只输出紧凑JSON，不要解释：
{"c":"分类","p":人脸数量,"t":"一句话描述不超过12字"}
c 只能取其中之一: 人物,风景,美食,动物,建筑,文档,活动,物品,其他
判定优先级: 屏幕截图/聊天记录/网页/表格/纯文字界面→文档; 清晰人脸是主体→人物; 山水天空自然风光→风景; 食物饮品餐具→美食; 猫狗鸟虫等→动物; 建筑内外景街景→建筑; 多人聚会婚礼展览演出→活动; 商品静物物件→物品; 其余→其他。`

async function fetchJson(url, opts, ms) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal })
    const text = await res.text()
    if (!res.ok) return { ok: false, status: res.status, text: text.slice(0, 200) }
    try {
      return { ok: true, json: JSON.parse(text) }
    } catch {
      return { ok: false, status: res.status, text: text.slice(0, 200) }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Natural-language model selection. Turns chat wording into a route request:
 *   "用你自己" / "当前模型"    → { kind: 'agent' }   (classify with the chat model)
 *   "关掉 VLM" / "off"        → { kind: 'off' }
 *   "本地" / "ollama"         → { kind: 'ollama' }
 *   "lmstudio" / "vllm"       → { kind: 'openai' }
 *   "qwen2.5vl:7b" / "7b"     → { kind: 'any', model: 'qwen2.5vl:7b' | '7b' }
 *   ""  / "auto"              → { kind: 'auto' }
 * @returns {{kind:'auto'|'off'|'agent'|'ollama'|'openai'|'any', model?:string}}
 */
export function parseModelRequest(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return { kind: 'auto' }
  if (/^(off|none|no|false)$/i.test(text) || /(关掉|关闭|禁用|停用|关了吧|不启用|不识别)/.test(text)) return { kind: 'off' }
  if (/^(auto|自动|默认|随便|default)$/i.test(text)) return { kind: 'auto' }
  if (/(你自己|用你|当前的?模型|当前对话模型|对话模型|本模型|chat\s*model|current\s*model|current|self|agent|dsh)/i.test(text)) {
    return { kind: 'agent' }
  }
  if (/(不用|别用|不要用)\s*(vlm|视觉|识别)?$/i.test(text)) return { kind: 'off' }
  let kind = 'any'
  if (/(lm\s*-?\s*studio|lmstudio|vllm|llama\.?cpp|openai|兼容)/i.test(text)) kind = 'openai'
  else if (/(本地|local|ollama)/i.test(text)) kind = 'ollama'
  const ENDPOINT = /^(lm-?studio|ollama|local|vllm|openai|llamacpp|llama\.cpp|api|vlm|vl|vision|识别|模型|backend|http\S*)$/i
  const token = text
    .replace(/[，,。；;、]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/[^\x20-\x7e]/g, '').replace(/^["'`]+|["'`]+$/g, ''))
    .find((t) => t.length >= 2 && !ENDPOINT.test(t) && !/^(use|with|to|switch|model|the|a)$/i.test(t))
  return { kind, model: token ? token.toLowerCase() : undefined }
}

function pickModel(models, want) {
  const list = models.filter(Boolean).map((m) => (typeof m === 'string' ? { name: m, vision: VISIONY.test(m) } : m))
  const names = list.map((m) => m.name)
  if (want) {
    const w = String(want).toLowerCase()
    const hit = names.find((m) => m.toLowerCase() === w) || names.find((m) => m.toLowerCase().includes(w))
    if (hit) return hit
  }
  // ollama tells us capabilities: prefer models that can actually see.
  const seeing = list.filter((m) => m.vision)
  const pool = seeing.length ? seeing.map((m) => m.name) : names
  for (const re of PREF) {
    const hit = pool.find((m) => re.test(m))
    if (hit) return hit
  }
  return (seeing.length ? seeing[0] : names.find((m) => VISIONY.test(m))) || null
}

async function probeOllama(base, want) {
  const r = await fetchJson(`${base.replace(/\/+$/, '')}/api/tags`, { method: 'GET' }, 2000)
  if (!r.ok || !r.json) return null
  const models = (r.json.models || []).map((m) => {
    const caps = Array.isArray(m.capabilities) ? m.capabilities : null
    const name = m.name || m.model
    // no capabilities field (older ollama) → fall back to the name heuristic
    return { name, vision: caps ? caps.includes('vision') : VISIONY.test(name || '') }
  })
  const name = pickModel(models, want)
  if (!name) return null
  const vision = models.find((m) => m.name === name)?.vision
  return { kind: 'ollama', url: base.replace(/\/+$/, ''), model: name, weak: !vision }
}

async function probeOpenai(base, want) {
  const root = base.replace(/\/+$/, '').replace(/\/v1$/, '')
  const r = await fetchJson(`${root}/v1/models`, { method: 'GET' }, 2000)
  if (!r.ok || !r.json) return null
  const models = (r.json.data || r.json.models || []).map((m) => m.id || m.name || m).filter(Boolean)
  const model = pickModel(models, want)
  if (!model) return null
  return { kind: 'openai', url: root, model, weak: !VISIONY.test(model) }
}

/**
 * @param {object} cfg plugin config + per-call overrides
 * @param {(msg:string)=>void} [log]
 * @param {{kind:string, model?:string}} [req] parsed model request
 * @returns {Promise<null | {kind:'ollama'|'openai'|'agent', url?:string, model:string, weak?:boolean, ask?:Function}>}
 */
export async function detectVlm(cfg = {}, log = () => {}, req = null) {
  const request = req || parseModelRequest(cfg.model ?? cfg.vlm)
  if (request.kind === 'off') return null
  if (request.kind === 'agent') {
    if (!cfg.agentVlm) {
      log('vlm: 对话模型后端不可用，回退本地端点')
    } else {
      log(`vlm: ${cfg.agentVlm.model}`)
      return cfg.agentVlm
    }
  }
  const mode = cfg.vlm ?? 'auto'
  if (mode === 'off' && request.kind === 'auto') return null
  const want = request.model
  const explicit = [cfg.vlmUrl, process.env.DSH_PHOTO_VLM_URL].filter(Boolean)
  const ollama = [cfg.ollamaUrl, process.env.DSH_PHOTO_OLLAMA, 'http://127.0.0.1:11434'].filter(Boolean)
  const openai = ['http://127.0.0.1:1234', 'http://127.0.0.1:8080', 'http://127.0.0.1:8000', 'http://127.0.0.1:11434'].filter(Boolean)
  const forcedModel = cfg.vlmModel || process.env.DSH_PHOTO_VLM_MODEL || ''

  for (const base of explicit) {
    for (const probe of [probeOllama, probeOpenai]) {
      const hit = await probe(base, want)
      if (hit) {
        if (forcedModel) hit.model = forcedModel
        log(`vlm: ${hit.kind} ${hit.model} @ ${hit.url}`)
        return hit
      }
    }
  }
  const order = request.kind === 'openai' ? [probeOpenai] : request.kind === 'ollama' ? [probeOllama] : [probeOllama, probeOpenai]
  const bases = request.kind === 'openai' ? openai : ollama
  const noteMiss = (hit) => {
    if (want && !String(hit.model).toLowerCase().includes(want)) hit.missed = want
    return hit
  }
  if (mode === 'openai') order.unshift(probeOpenai)
  for (const base of bases) {
    for (const probe of order) {
      const hit = await probe(base, want)
      if (hit) {
        if (forcedModel) hit.model = forcedModel
        log(`vlm: ${hit.kind} ${hit.model} @ ${hit.url}`)
        return noteMiss(hit)
      }
    }
  }
  return null
}

export function parseAnswer(text) {
  if (!text) return null
  const cleaned = String(text).replace(/```json|```/g, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  let obj = null
  if (start >= 0 && end > start) {
    try {
      obj = JSON.parse(cleaned.slice(start, end + 1))
    } catch {
      obj = null
    }
  }
  if (!obj) {
    // Tolerant path: some chat models answer prose instead of the requested JSON.
    const plain = String(text)
    const category = TAXONOMY.find((t) => plain.includes(t))
    if (!category) return null
    return { category, people: 0, tag: '' }
  }
  const c = String(obj.c ?? obj.category ?? '').trim()
  const category = TAXONOMY.find((t) => c === t || c.includes(t))
  if (!category) return null
  const pNum = Number(obj.p ?? obj.people ?? 0)
  const people = Number.isFinite(pNum) ? Math.max(0, Math.min(50, Math.round(pNum))) : 0
  const tag = String(obj.t ?? obj.tag ?? '').replace(/[\r\n"]/g, ' ').trim().slice(0, 12)
  return { category, people, tag }
}

async function askOllama(vlm, b64, hint, timeout, deep = false) {
  const body = {
    model: vlm.model,
    stream: false,
    format: 'json',
    keep_alive: '30m',
    options: {
      temperature: 0,
      top_p: 0.1,
      num_predict: deep ? 512 : 48,
      num_ctx: deep ? 4096 : 2048,
    },
    messages: [{ role: 'user', content: PROMPT, images: [b64] }],
  }
  const r = await fetchJson(`${vlm.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, timeout)
  if (!r.ok || !r.json) return null
  const msg = r.json.message ?? {}
  const parsed = parseAnswer(msg.content ?? r.json.response ?? '')
  if (parsed) return parsed
  const reasoning = String(msg.thinking ?? '')
  return reasoning ? parseAnswerDeep(reasoning) : null
}

async function askOpenai(vlm, b64, hint, timeout, deep = false) {
  const body = {
    model: vlm.model,
    temperature: 0,
    max_tokens: deep ? 512 : 48,
    stream: false,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: PROMPT },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
        ],
      },
    ],
  }
  const headers = { 'content-type': 'application/json' }
  const key = process.env.DSH_PHOTO_VLM_KEY
  if (key) headers.authorization = `Bearer ${key}`
  const r = await fetchJson(`${vlm.url}/v1/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }, timeout)
  if (!r.ok || !r.json) return null
  const msg = r.json.choices?.[0]?.message ?? {}
  const parsed = parseAnswer(msg.content ?? '')
  if (parsed) return parsed
  const reasoning = String(msg.reasoning_content ?? msg.reasoning ?? '')
  return reasoning ? parseAnswerDeep(reasoning) : null
}

/**
 * Reasoning-model fallback: thinking models stream their chain of thought instead
 * of a final answer. Take the LAST JSON object that carries a category, else the
 * LAST taxonomy word mentioned (a reasoning stream ends with its conclusion).
 */
export function parseAnswerDeep(text) {
  if (!text) return null
  const s = String(text)
  const hits = []
  for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
    const close = s.indexOf('}', i)
    if (close > i) hits.push(s.slice(i, close + 1))
  }
  for (let i = hits.length - 1; i >= 0; i--) {
    const parsed = parseAnswer(hits[i])
    if (parsed) return parsed
  }
  let best = null
  let bestAt = -1
  for (const t of TAXONOMY) {
    const at = s.lastIndexOf(t)
    if (at > bestAt) {
      bestAt = at
      best = t
    }
  }
  if (!best) return null
  return { category: best, people: 0, tag: '', loose: true }
}

/** One image → {category, people, tag} or null. */
export async function classify(vlm, thumbBuffer, hint, { timeout = 30000 } = {}) {
  if (vlm.kind === 'agent') {
    if (typeof vlm.ask !== 'function') return null
    let answer = null
    try {
      answer = await vlm.ask(thumbBuffer, hint)
    } catch {
      answer = null
    }
    if (answer) return answer
    return null
  }
  const b64 = thumbBuffer.toString('base64')
  const asks = vlm.kind === 'ollama' ? askOllama : askOpenai
  let answer = await asks(vlm, b64, hint, timeout)
  if (!answer) answer = await asks(vlm, b64, hint, timeout, true)
  return answer
}

/** Load the model once so the first real image is not paying cold-start cost. */
export async function warmup(vlm, { timeout = 120000 } = {}) {
  if (!vlm) return false
  if (vlm.kind === 'agent') return true
  try {
    if (vlm.kind === 'ollama') {
      const r = await fetchJson(`${vlm.url}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: vlm.model, prompt: 'hi', stream: false, keep_alive: '30m', options: { num_predict: 1, num_ctx: 512 } }),
      }, timeout)
      return Boolean(r.ok)
    }
    return true
  } catch {
    return false
  }
}
