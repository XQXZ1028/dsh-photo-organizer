import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** Run `fn` over `items` with at most `size` in flight, preserving order. */
export async function pool(items, size, fn) {
  const out = new Array(items.length)
  let next = 0
  const width = Math.max(1, Math.min(size | 0 || 4, items.length || 1))
  const workers = new Array(width).fill(0).map(async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      try {
        out[i] = await fn(items[i], i)
      } catch (error) {
        out[i] = { __error: error instanceof Error ? error.message : String(error) }
      }
    }
  })
  await Promise.all(workers)
  return out
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

export async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value))
  await fs.rename(tmp, file)
}

export function cacheDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(base, 'dsh', 'cache', 'photo-organizer')
}

export function human(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  const m = Math.floor(ms / 60000)
  return `${m}m${Math.round((ms - m * 60000) / 1000)}s`
}

const BAD = /[<>:"|?*\u0000-\u001f]/g
export function safeSegment(name, max = 60) {
  const s = String(name).replace(BAD, '_').replace(/[\s.]+$/g, '').slice(0, max)
  return s || '_'
}

export async function pathExists(p) {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

/** Resolve a user-supplied path: absolute, `~`, or relative to a base. */
export function resolveDir(input, base) {
  let p = String(input || '').trim().replace(/^["']|["']$/g, '')
  if (!p) p = '.'
  if (p === '~') p = os.homedir()
  else if (p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(2))
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(base || process.cwd(), p)
}
