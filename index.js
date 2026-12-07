import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { organize } from './lib/pipeline.js'
import { undoLast } from './lib/apply.js'
import { resolveDir, human } from './lib/util.js'
import { parseModelRequest, parseAnswer, parseAnswerDeep, PROMPT } from './lib/vlm.js'

const AGENT_LOG = path.join(os.tmpdir(), 'dsh-photo-organizer-agent.log')

function logRaw(text, parsed) {
  try {
    const line = `${new Date().toISOString()} ${parsed ? parsed.category : 'MISS'} ${JSON.stringify(String(text).slice(0, 300))}\n`
    if (fs.existsSync(AGENT_LOG) && fs.statSync(AGENT_LOG).size > 200_000) fs.unlinkSync(AGENT_LOG)
    fs.appendFileSync(AGENT_LOG, line)
  } catch {
    /* logging is best effort */
  }
}

export const name = 'photo-organizer'
export const inject = ['tools']

const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'Compact human-readable result summary.' },
  },
  required: ['text'],
  additionalProperties: false,
}

function line(...parts) {
  return parts.filter((x) => x !== undefined && x !== null && x !== '').join(' · ')
}

function renderSummary(r) {
  if (!r.ok) return `⚠️ 整理失败: ${r.error}`
  const cats = Object.entries(r.byCategory || {})
    .filter(([k]) => k !== '重复')
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`)
  const t = r.timings || {}
  const speed = t.vlmCalls
    ? `识别 ${t.vlmCalls}张 ${Math.round((t.vlmMs || 0) / t.vlmCalls)}ms/张${t.vlmMiss ? `(空返${t.vlmMiss})` : ''}`
    : ''
  const head = `${r.dryRun ? '🧪 预览' : '✅ 已整理'} ${r.root} · ${r.total} 张 · ${human(r.ms)} · ${r.backend}${speed ? ` · ${speed}` : ''}`
  const body = cats.length ? cats.join(' · ') : '无可分类照片'
  const dup = r.dup ? `重复 ${r.dup}${r.dupNear ? `(相似 ${r.dupNear})` : ''} → 重复/` : ''
  const faces = r.faceBackend ? `人脸 ${r.faceBackend}` : ''
  const low = r.lowConfidence ? `低置信 ${r.lowConfidence} 张(可加 faces/换模型再跑)` : ''
  const fail = r.failed ? `失败 ${r.failed}` : ''
  const note = Array.isArray(r.notes) && r.notes.length ? `提示 ${r.notes.join('；')}` : ''
  const undo = r.manifest ? `回滚: photo_organize(dir:"${r.root}", undo:true)` : ''
  return [head, line(body, dup), line(faces, low, fail), note, undo].filter(Boolean).join('\n')
}

export function apply(ctx, config = {}) {
  const cfg = { language: 'zh', vlm: 'auto', concurrency: 6, nearDistance: 6, ...config }

  /**
   * "用你自己" backend: classify through the model this very chat is talking to,
   * via the Host llm service + attachment store (no HTTP, no local runtime).
   */
  async function buildAgentVlm(signal) {
    const llm = ctx.get('llm')
    const att = ctx.get('attachments')
    const adm = ctx.get('agentDefaultModel')
    if (!llm || !att) return { error: '当前 DSH 没有 llm/attachments 服务，无法用对话模型读图' }
    const sel = adm ? adm.currentSelection() : null
    if (!sel) return { error: '读不到当前对话模型，请用 model:"本地" 或 "qwen2.5vl:7b"' }
    let info = null
    try {
      info = await llm.resolveModelInfo(sel.provider, sel.model)
    } catch {
      info = null
    }
    const mods = info?.inputModalities
    if (Array.isArray(mods) && !mods.includes('image')) {
      return { error: `当前对话模型 ${sel.provider}/${sel.model} 不支持读图，改用 model:"本地"` }
    }
    return {
      kind: 'agent',
      model: `chat:${sel.provider}/${sel.model}`,
      ask: async (buf) => {
        const ref = await att.saveImage({ data: new Uint8Array(buf), mediaType: 'image/jpeg', name: 'photo-thumb.jpg' })
        let text = ''
        let extra = ''
        const types = []
        const stream = llm.stream({
          provider: sel.provider,
          model: sel.model,
          temperature: 0,
          maxTokens: Number(cfg.serveMaxTokens) || 512,
          purpose: 'photo-organize',
          messages: [{ role: 'user', content: [{ type: 'image', attachment: ref }, { type: 'text', text: PROMPT }] }],
          signal,
        })
        for await (const chunk of stream) {
          if (types.length < 6 && !types.includes(chunk.type)) types.push(chunk.type)
          if (chunk.type === 'text-delta') text += chunk.text
          else if (typeof chunk.text === 'string' && !text) text += chunk.text
          else if (chunk.type === 'reasoning-delta') extra += chunk.text ?? chunk.reasoning ?? ''
          else if (chunk.type === 'finish') break
        }
        const parsed = parseAnswer(text) || parseAnswerDeep(extra)
        logRaw(`${text}${extra ? ` ⟂reasoning⟂ ${extra}` : ''} [${types.join(',')}]`, parsed)
        if (parsed && parsed.loose) parsed.loose = undefined
        return parsed
      },
    }
  }

  ctx.tools.register({
    name: 'photo_organize',
    description:
      '整理照片目录：本地VLM+EXIF日期+感知去重+人脸分组，直接把文件移动/复制进分类子文件夹，token开销极小。' +
      '用户给出照片文件夹路径时直接调用，不要再自己遍历文件。' +
      'dir=照片目录（必填）。mode: category=按类型(默认) / date=按年月 / category+date=类型下再分月。' +
      'action: move=移动(默认) / copy=复制保留原文件。dryRun=true 只预览不改动。' +
      'faces=true 额外做insightface人脸分组(慢但能按人分文件夹)。undo=true 回滚上一次整理。' +
      'model 用来切换识别后端，可直接写用户原话（如"你自己"/"本地7b"/"关掉"）。' +
      '返回一行结果摘要，不要复述细节。',
    parameters: {
      dir: { type: 'string', required: true, description: '要整理的照片目录，绝对路径或相对会话工作目录的路径' },
      mode: { type: 'string', enum: ['category', 'date', 'category+date'], description: '目录结构，默认 category' },
      action: { type: 'string', enum: ['move', 'copy'], description: 'move 移动(默认)，copy 复制' },
      dryRun: { type: 'boolean', description: '只预览分组结果，不动文件' },
      useVlm: { type: 'boolean', description: '是否用本地VLM判类，默认 true（自动发现 ollama/openai 端点）' },
      faces: { type: 'boolean', description: '是否启用人脸检测与同人分组，默认 false' },
      model: {
        type: 'string',
        description:
          '识别后端，可直接写用户原话：省略/auto=自动选本地VLM；"你自己"/"当前模型"=用当前对话模型读图；' +
          '"关"/off=不用VLM只靠元数据；"本地"/ollama、"lmstudio"=指定端点；也可写模型名或部分名，如 qwen2.5vl:7b、7b',
      },
      undo: { type: 'boolean', description: '回滚上一次整理（按 dir 下的 _整理记录 恢复）' },
      limit: { type: 'number', description: '最多处理多少张，0 或省略=全部' },
    },
    output: {
      schema: SUMMARY_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: String(value?.text ?? '') }]
      },
    },
    async execute(args, exec) {
      let base = process.cwd()
      try {
        if (exec?.agent && ctx.workingDirectory?.ensure) {
          const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
          if (cwd) base = cwd
        }
      } catch {
        /* fall back to process cwd */
      }
      const dir = resolveDir(args?.dir, base)

      if (args?.undo) {
        const r = await undoLast({ root: dir, dryRun: Boolean(args?.dryRun) })
        const text = r.restored
          ? `↩️ 已回滚 ${r.restored} 张 → ${dir}${r.errors.length ? ` · 失败 ${r.errors.length}` : ''}`
          : `没有可回滚的记录: ${path.join(dir, '_整理记录')}`
        return { text }
      }

      const modelReq = parseModelRequest(args?.model ?? cfg.model)
      const runCfg = { ...cfg, modelRequest: modelReq }
      if (modelReq.kind === 'agent') {
        const agentVlm = await buildAgentVlm(exec?.signal)
        if (agentVlm.error) return { text: `⚠️ ${agentVlm.error}` }
        runCfg.agentVlm = agentVlm
      }

      const result = await organize({
        dir,
        mode: args?.mode || 'category',
        action: args?.action || 'move',
        dryRun: Boolean(args?.dryRun),
        useVlm: args?.useVlm !== false,
        faces: Boolean(args?.faces),
        limit: Number(args?.limit) > 0 ? Number(args.limit) : 0,
        cfg: runCfg,
        signal: exec?.signal,
      })
      return { text: renderSummary(result) }
    },
  })
}
