import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readExif, readDims } from './exif.js'
import { findFfmpeg, probeImage, isImageExt, makeTmpDir, cleanTmpDir } from './media.js'
import { sha256File, groupDuplicates, pickKeeper } from './dup.js'
import { guess, isScreenshot } from './heuristics.js'
import { detectVlm, classify, warmup, TAXONOMY } from './vlm.js'
import { findPython, detectFaces, clusterByIdentity, b64ToVec } from './faces.js'
import { pool, readJson, writeJson, cacheDir } from './util.js'
import { applyPlan, undoLast } from './apply.js'

const DUP_DIR = '重复'
const CATEGORIES = TAXONOMY

async function readHead(file, bytes = 262144) {
  let handle
  try {
    handle = await fs.open(file, 'r')
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function scan(root, { skipNames, limit, signal }) {
  const out = []
  const stack = [{ dir: root, depth: 0 }]
  while (stack.length) {
    const { dir, depth } = stack.pop()
    if (signal?.aborted) break
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth >= 8) continue
        if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue
        if (skipNames.has(entry.name)) continue
        stack.push({ dir: full, depth: depth + 1 })
      } else if (entry.isFile() && isImageExt(entry.name)) {
        out.push(full)
        if (limit && out.length >= limit) return out
      }
    }
  }
  return out
}

function monthKey(ms) {
  const d = new Date(ms)
  return { year: String(d.getFullYear()), month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
}

function createQueue() {
  const items = []
  const waiters = []
  let closed = false
  return {
    push(value) {
      if (waiters.length) waiters.shift()({ value })
      else items.push(value)
    },
    close() {
      closed = true
      while (waiters.length) waiters.shift()({ done: true })
    },
    take() {
      if (items.length) return Promise.resolve({ value: items.shift() })
      if (closed) return Promise.resolve({ done: true })
      return new Promise((resolve) => waiters.push(resolve))
    },
  }
}

/**
 * Organize a photo directory. Never throws for per-file problems; returns a
 * stats object the tool renders as a one-line-ish summary.
 */
export async function organize(options) {
  const started = Date.now()
  const cfg = options.cfg || {}
  const root = path.resolve(options.dir)
  const stat = await fs.stat(root).catch(() => null)
  if (!stat || !stat.isDirectory()) return { ok: false, error: `目录不存在: ${root}` }

  const signal = options.signal
  const categories = [...CATEGORIES, ...String(options.categories || '').split(/[,，;；\s]+/).filter(Boolean)]
  const skipNames = new Set([...categories, DUP_DIR, '_整理记录'])
  const concurrency = Math.max(1, Number(cfg.concurrency) || 6)

  // ---- 1. scan + headers ---------------------------------------------------
  const files = await scan(root, { skipNames, limit: options.limit, signal })
  const items = files.map((p) => ({
    path: p,
    name: path.basename(p),
    size: 0,
    mtimeMs: 0,
    exif: {},
    w: 0,
    h: 0,
    dhash: null,
    thumb: null,
    category: null,
    why: '',
    conf: 0,
  }))
  await pool(items, 24, async (item) => {
    const st = await fs.stat(item.path).catch(() => null)
    if (!st) return
    item.size = st.size
    item.mtimeMs = st.mtimeMs
    const head = await readHead(item.path)
    if (head) {
      item.exif = readExif(head) || {}
      const dims = readDims(head)
      if (dims) {
        item.w = dims.w
        item.h = dims.h
      }
      item.kind = path.extname(item.name).slice(1).toLowerCase()
      item.screenshot = isScreenshot(item.name, item.exif, item.w, item.h)
      const g = guess(item)
      if (g) item.preliminary = g
      item.needsVlm = !(g && g.category === '文档')
    }
  })
  const scanMs = Date.now() - started

  // ---- 2. backends ---------------------------------------------------------
  // ffmpeg is discovered first on purpose: no ffmpeg means no thumbnail, and a VLM
  // fed no pixels is a pure round-trip cost. Degrade loudly instead of silently.
  const ffmpeg = await findFfmpeg(cfg.ffmpeg)
  const notes = []
  if (!ffmpeg) notes.push('未找到 ffmpeg → 仅元数据模式（无缩略图/无感知去重/不调VLM）')
  const vlmWanted = options.useVlm !== false && (cfg.vlm ?? 'auto') !== 'off'
  const vlm = vlmWanted && ffmpeg ? await detectVlm(cfg, () => {}, cfg.modelRequest).catch(() => null) : null
  if (vlmWanted && ffmpeg && !vlm) notes.push('无本地VLM响应（ollama/lmstudio端点）→ 仅启发式分类')
  const tmpDir = ffmpeg ? await makeTmpDir('run') : null
  const faceInfo = { backend: null }

  // ---- 4. probe + classify, overlapped ------------------------------------
  const queue = createQueue()
  const warm = vlm ? warmup(vlm).catch(() => false) : Promise.resolve(false)
  const cacheFile = vlm && cfg.cache !== false ? path.join(cacheDir(), `vlm2-${vlm.model.replace(/[^\w.-]+/g, '_')}.json`) : null
  const cache = cacheFile ? await readJson(cacheFile, {}) : {}
  const useCache = cfg.cache !== false
  let cacheDirty = 0
  let vlmCalls = 0
  let vlmMiss = 0
  let vlmMs = 0
  let cacheLock = Promise.resolve()
  const saveCache = () => {
    if (!cacheFile || !cacheDirty) return Promise.resolve()
    cacheLock = cacheLock.then(() => writeJson(cacheFile, cache).catch(() => {}))
    cacheDirty = 0
    return cacheLock
  }

  const classifyOne = async (item) => {
    const key = `${item.size}:${Math.round(item.mtimeMs)}`
    const hit = useCache ? cache[key] : null
    let answer = hit && hit.c && TAXONOMY.includes(hit.c) ? { category: hit.c, people: hit.p || 0, tag: hit.t || '' } : null
    if (!answer && item.thumb) {
      const buf = await fs.readFile(item.thumb).catch(() => null)
      if (buf) {
        const t = Date.now()
        answer = await classify(vlm, buf, '', { timeout: Number(cfg.vlmTimeout) || 30000 })
        vlmCalls++
        vlmMs += Date.now() - t
        if (!answer) vlmMiss++
        if (answer) {
          cache[key] = { c: answer.category, p: answer.people, t: answer.tag }
          cacheDirty++
          if (cacheDirty >= 30) await saveCache()
        }
      }
    }
    if (answer) {
      item.category = answer.category
      item.people = answer.people
      item.tag = answer.tag
      item.conf = 0.85
      item.why = 'vlm'
    } else if (item.preliminary) {
      item.category = item.preliminary.category
      item.why = item.preliminary.why
      item.conf = 0.5
    } else {
      item.category = '其他'
      item.why = 'vlm失败'
      item.conf = 0.2
    }
  }

  const workers = vlm
    ? Array.from({ length: Math.min(concurrency, 8) }, async () => {
        await warm
        for (;;) {
          const next = await queue.take()
          if (next.done) return
          await classifyOne(next.value).catch(() => {})
        }
      })
    : []

  await pool(items, concurrency, async (item) => {
    if (signal?.aborted) return
    if (ffmpeg) {
      const res = await probeImage(ffmpeg, item.path, { wantThumb: Boolean(vlm), tmpDir })
      item.dhash = res.dhash
      item.thumb = res.thumb
      if (!res.ok) item.probeError = res.error
    }
    if (vlm && item.needsVlm !== false) {
      queue.push(item)
      return
    }
    if (!vlm) {
      if (item.preliminary) {
        item.category = item.preliminary.category
        item.why = item.preliminary.why
        item.conf = 0.5
      } else {
        item.category = '其他'
        item.why = '无VLM'
        item.conf = 0.2
      }
      return
    }
    // VLM available but the heuristic already proved this one is a screenshot.
    item.category = item.preliminary.category
    item.why = item.preliminary.why
    item.conf = 0.9
  })
  queue.close()
  const drainStart = Date.now()
  await Promise.all(workers)
  await saveCache()
  const classifyMs = Date.now() - drainStart
  const probeMs = Date.now() - started - scanMs

  // ---- 5. faces: only where people can be, so mixed libraries stay fast ----
  if (options.faces) {
    const want = items.filter((it) => it.category === '人物' || it.category === '其他' || it.category === '活动')
    const python = want.length ? await findPython(cfg.python) : null
    if (!python) faceInfo.backend = want.length ? 'unavailable' : null
    else {
      const found = await detectFaces(python, want.map((it) => it.path), { det: Number(cfg.detSize) || 480 })
      for (const item of want) {
        const f = found.get(item.path)
        if (!f) continue
        item.faces = { count: f.count, boxes: f.boxes }
        if (f.embeddings.length) item.vecs = f.embeddings.map(b64ToVec)
      }
      faceInfo.backend = `insightface(${found.size}/${want.length})`
    }
  }

  // ---- 5. duplicate clusters ----------------------------------------------
  const bySize = new Map()
  items.forEach((it, i) => {
    if (!it.size) return
    if (!bySize.has(it.size)) bySize.set(it.size, [])
    bySize.get(it.size).push(i)
  })
  const hashJobs = [...bySize.values()].filter((g) => g.length > 1).flat()
  await pool(hashJobs, 8, async (i) => {
    items[i].hash = await sha256File(items[i].path).catch(() => null)
  })

  const { exact, near } = groupDuplicates(items, { nearDistance: Number(cfg.nearDistance) || 6 })
  const clusters = [
    ...exact.map((members) => ({ kind: 'exact', members })),
    ...near.map((members) => ({ kind: 'near', members })),
  ]
  for (const { kind, members } of clusters) {
    const uniq = [...new Set(members)]
    if (uniq.length < 2) continue
    const keeper = pickKeeper(uniq, items)
    for (const i of uniq) {
      if (i === keeper) continue
      items[i].category = DUP_DIR
      items[i].dupKind = kind
      items[i].why = kind === 'exact' ? '重复' : '相似'
    }
  }

  // ---- 6. identity groups -------------------------------------------------
  for (const item of items) {
    if (item.category === '其他' && item.faces?.count > 0 && !item.people) {
      item.category = '人物'
      item.why = `人脸x${item.faces.count}`
      item.conf = 0.6
    }
  }
  const identity = new Map()
  if (faceInfo.backend && faceInfo.backend !== 'unavailable') {
    const entries = items.filter((it) => it.category === '人物' && it.vecs?.length).map((it) => ({ path: it.path, vecs: it.vecs }))
    if (entries.length >= 3) {
      const groups = clusterByIdentity(entries, {
        threshold: Number(cfg.faceThreshold) || 0.45,
        minCluster: Number(cfg.faceMinCluster) || 3,
      })
      for (const [p, id] of groups) identity.set(p, id)
    }
  }

  // ---- 7. build + apply plan ----------------------------------------------
  const mode = options.mode || 'category'
  const plan = []
  const byCategory = {}
  for (const item of items) {
    const cat = item.category || '其他'
    const stamp = item.exif?.date || item.mtimeMs || Date.now()
    const { year, month } = monthKey(stamp)
    let destDir
    if (cat === DUP_DIR) destDir = item.dupKind === 'near' ? path.join(root, DUP_DIR, '相似') : path.join(root, DUP_DIR)
    else if (mode === 'date') destDir = path.join(root, year, month)
    else {
      destDir = path.join(root, cat)
      const gid = identity.get(item.path)
      if (gid) destDir = path.join(destDir, `人物${String(gid).padStart(2, '0')}`)
      else if (item.faces?.count > 1) destDir = path.join(destDir, '合影')
      if (mode === 'category+date') destDir = path.join(destDir, month)
    }
    plan.push({ src: item.path, destDir })
    byCategory[cat] = (byCategory[cat] || 0) + 1
  }

  const applied = await applyPlan({
    root,
    items: plan,
    action: options.action === 'copy' ? 'copy' : 'move',
    dryRun: Boolean(options.dryRun),
    signal,
  })

  if (tmpDir) await cleanTmpDir(tmpDir)

  return {
    ok: true,
    root,
    total: items.length,
    dup: byCategory[DUP_DIR] || 0,
    dupNear: items.filter((it) => it.dupKind === 'near').length,
    moved: applied.moves.length,
    failed: applied.errors.length,
    byCategory,
    mode,
    action: options.action === 'copy' ? 'copy' : 'move',
    dryRun: Boolean(options.dryRun),
    backend: vlm
      ? `${vlm.kind === 'agent' ? '对话模型' : vlm.kind}:${vlm.model.replace(/^chat:/, '')}${vlm.missed ? `(未装"${vlm.missed}")` : ''}`
      : ffmpeg
        ? 'heuristic'
        : 'metadata-only',
    faceBackend: faceInfo.backend,
    notes,
    lowConfidence: items.filter((it) => it.conf <= 0.5 && it.category !== DUP_DIR).length,
    manifest: applied.manifest,
    errors: applied.errors.slice(0, 5),
    timings: { scanMs, probeMs, classifyMs, vlmCalls, vlmMiss, vlmMs, totalMs: Date.now() - started },
    ms: Date.now() - started,
  }
}

export { undoLast }
export { CATEGORIES }
