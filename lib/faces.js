import { spawn } from 'node:child_process'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const SCRIPT = fileURLToPath(new URL('./faces.py', import.meta.url))

/**
 * Python discovery without assuming one machine's layout: PATH shims first, then
 * the standard per-OS install homes. A missing interpreter only disables the
 * optional face-grouping stage — nothing else depends on it.
 */
function pyCandidates() {
  const home = os.homedir()
  const list = ['python', 'python3', 'py']
  if (process.platform === 'win32') {
    for (const root of [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
      for (const major of ['313', '312', '311', '310']) list.push(
        path.join(root || '', 'Programs', 'Python', `Python${major}`, 'python.exe'),
        path.join(root || '', `Python${major}`, 'python.exe'),
      )
    }
    list.push(path.join(process.env.ProgramData || '', 'miniconda3', 'python.exe'), path.join(home, 'anaconda3', 'python.exe'))
  } else {
    list.push('/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3', path.join(home, '.local', 'bin', 'python3'))
  }
  return list
}

async function works(cand) {
  return new Promise((resolve) => {
    execFile(cand, ['-c', 'import insightface, cv2, numpy'], { timeout: 20000, windowsHide: true }, (err) => resolve(!err))
  })
}

export async function findPython(preferred) {
  const list = [preferred, process.env.DSH_PHOTO_PYTHON, ...pyCandidates()].filter((x) => x && x !== 'auto')
  for (const cand of list) {
    if (await works(cand)) return cand
  }
  return null
}

/**
 * Run the face sidecar over `paths`. Streams results so long runs show progress.
 * @returns {Promise<Map<string, {count:number, embeddings:string[], boxes:number[][]}>>}
 */
export function detectFaces(python, paths, { det = 480, onEach } = {}) {
  return new Promise((resolve) => {
    const result = new Map()
    if (!paths.length) return resolve(result)
    const child = spawn(python, [SCRIPT], {
      windowsHide: true,
      env: { ...process.env, DSH_PHOTO_DET: String(det), PYTHONIOENCODING: 'utf-8' },
    })
    let buffer = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        try {
          const obj = JSON.parse(line)
          if (obj.error) continue
          const key = paths[obj.id]
          if (!key) continue
          result.set(key, { count: obj.n | 0, embeddings: obj.emb || [], boxes: obj.boxes || [] })
          onEach?.(result.size, paths.length)
        } catch {
          /* ignore malformed line */
        }
      }
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 4000) stderr = stderr.slice(-2000)
    })
    child.on('close', () => resolve(result))
    child.on('error', () => resolve(result))
    const payload = JSON.stringify(paths.map((p, id) => ({ id, path: p })))
    child.stdin.on('error', () => {})
    child.stdin.end(payload)
  })
}

function b64ToVec(b64) {
  const buf = Buffer.from(b64, 'base64')
  const out = new Float32Array(buf.length / 4)
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4)
  return out
}

function signHash(vec) {
  let hex = ''
  let nibble = 0
  for (let i = 0; i < 64; i++) {
    nibble = (nibble << 1) | (vec[i] > 0 ? 1 : 0)
    if (i % 4 === 3) {
      hex += nibble.toString(16)
      nibble = 0
    }
  }
  return hex
}

function cosine(a, b) {
  let s = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) s += a[i] * b[i]
  return s
}

/**
 * Group photos by person identity using normalized arcface embeddings.
 * @param {Array<{path:string, vecs:Float32Array[]}>} entries
 * @returns {Map<string, number>} path -> cluster id
 */
export function clusterByIdentity(entries, { threshold = 0.45, minCluster = 3 } = {}) {
  const withVec = entries.filter((e) => e.vecs.length)
  const hashes = withVec.map((e) => e.vecs.map(signHash))
  const parent = withVec.map((_, i) => i)
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const union = (a, b) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  const buckets = new Map()
  withVec.forEach((e, i) => {
    const h = hashes[i][0]
    if (!h) return
    for (let q = 0; q < 4; q++) {
      const key = `${q}:${h.slice(q * 4, q * 4 + 4)}`
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(i)
    }
  })

  const checked = new Set()
  for (const group of buckets.values()) {
    if (group.length < 2 || group.length > 600) continue
    for (let a = 0; a < group.length; a++) {
      for (let b = a + 1; b < group.length; b++) {
        const i = group[a]
        const j = group[b]
        const key = i < j ? `${i}|${j}` : `${j}|${i}`
        if (checked.has(key)) continue
        checked.add(key)
        let best = -1
        for (const va of withVec[i].vecs.slice(0, 2)) {
          for (const vb of withVec[j].vecs.slice(0, 2)) {
            const s = cosine(va, vb)
            if (s > best) best = s
            if (best >= threshold) break
          }
          if (best >= threshold) break
        }
        if (best >= threshold) union(i, j)
      }
    }
  }

  const groups = new Map()
  withVec.forEach((e, i) => {
    const root = find(i)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(e.path)
  })
  const ranked = [...groups.values()].filter((g) => g.length >= minCluster).sort((a, b) => b.length - a.length)
  const out = new Map()
  ranked.forEach((g, i) => {
    for (const p of g) out.set(p, i + 1)
  })
  return out
}

export { b64ToVec }
