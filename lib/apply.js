import { promises as fs } from 'node:fs'
import path from 'node:path'
import { safeSegment } from './util.js'

/** Resolve a non-colliding destination path: `a.jpg` → `a (2).jpg`. */
async function uniquePath(dir, name, used) {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let n = 1; n < 10000; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`
    const full = path.join(dir, candidate)
    const key = full.toLowerCase()
    if (used.has(key)) continue
    try {
      await fs.access(full)
      continue
    } catch {
      used.add(key)
      return full
    }
  }
  const fallback = path.join(dir, `${stem}-${Date.now()}${ext}`)
  used.add(fallback.toLowerCase())
  return fallback
}

async function moveFile(from, to) {
  try {
    await fs.rename(from, to)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    await fs.copyFile(from, to)
    await fs.unlink(from)
  }
}

/**
 * Execute a plan. Every successful transfer is appended to a manifest so a
 * single call can roll the whole run back.
 * @param {{root:string, items:Array<{src:string, destDir:string}>, action:'move'|'copy', dryRun:boolean, onProgress?:Function, signal?:AbortSignal}} opts
 */
export async function applyPlan({ root, items, action, dryRun, onProgress, signal }) {
  const used = new Set()
  const moves = []
  const errors = []
  let done = 0

  for (const item of items) {
    if (signal?.aborted) break
    try {
      if (!dryRun) await fs.mkdir(item.destDir, { recursive: true })
      const to = dryRun ? path.join(item.destDir, path.basename(item.src)) : await uniquePath(item.destDir, path.basename(item.src), used)
      if (!dryRun) {
        if (action === 'copy') await fs.copyFile(item.src, to)
        else await moveFile(item.src, to)
      }
      moves.push({ from: item.src, to })
    } catch (error) {
      errors.push({ src: item.src, error: error instanceof Error ? error.message : String(error) })
    }
    done++
    if (onProgress && done % 25 === 0) onProgress(done, items.length)
  }

  let manifest = null
  if (!dryRun && moves.length) {
    const dir = path.join(root, '_整理记录')
    await fs.mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    manifest = path.join(dir, `${stamp}-${action}.json`)
    await fs.writeFile(manifest, JSON.stringify({ at: new Date().toISOString(), action, root, moves }, null, 1))
  }
  return { moves, errors, manifest }
}

/** Remove directories that undo just emptied (deepest first), never the root. */
async function pruneEmptyDirs(root, dirs, keep) {
  const targets = new Set()
  for (const dir of dirs) {
    let cur = dir
    while (cur && cur !== root && cur.startsWith(root) && !keep.has(cur)) {
      targets.add(cur)
      cur = path.dirname(cur)
    }
  }
  for (const dir of [...targets].sort((a, b) => b.length - a.length)) {
    await fs.rmdir(dir).catch(() => {})
  }
}

/** Roll back the most recent (not-yet-undone) manifest under `root/_整理记录`. */
export async function undoLast({ root, dryRun }) {
  const dir = path.join(root, '_整理记录')
  const files = (await fs.readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).sort()
  if (!files.length) return { restored: 0, errors: [], manifest: null }
  const file = path.join(dir, files[files.length - 1])
  const data = JSON.parse(await fs.readFile(file, 'utf8'))
  const used = new Set()
  let restored = 0
  const errors = []
  const movedFrom = data.moves || []
  for (const m of [...movedFrom].reverse()) {
    try {
      await fs.access(m.to)
      const back = await uniquePath(path.dirname(m.from), path.basename(m.from), used)
      if (!dryRun) {
        await fs.mkdir(path.dirname(back), { recursive: true })
        await moveFile(m.to, back)
      }
      restored++
    } catch (error) {
      errors.push({ to: m.to, error: error instanceof Error ? error.message : String(error) })
    }
  }
  if (!dryRun) {
    await pruneEmptyDirs(root, movedFrom.map((m) => path.dirname(m.to)), new Set([dir]))
    await fs.rename(file, `${file}.undone`)
  }
  return { restored, errors, manifest: file }
}

export function categoryDirName(cat) {
  return safeSegment(cat, 24)
}
