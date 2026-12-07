import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { hamming } from './media.js'

export async function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const s = createReadStream(file)
    s.on('data', (c) => h.update(c))
    s.on('end', () => resolve(h.digest('hex')))
    s.on('error', reject)
  })
}

class UnionFind {
  constructor() {
    this.parent = new Map()
  }
  find(x) {
    if (!this.parent.has(x)) this.parent.set(x, x)
    let root = x
    while (this.parent.get(root) !== root) root = this.parent.get(root)
    let cur = x
    while (this.parent.get(cur) !== root) {
      const next = this.parent.get(cur)
      this.parent.set(cur, root)
      cur = next
    }
    return root
  }
  union(a, b) {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent.set(rb, ra)
  }
}

/**
 * Duplicate clusters over `items` (index based).
 * - exact: same byte size AND same sha256.
 * - near: 64-bit dHash distance <= nearDistance, regardless of size.
 * Both are merged into connected components so one file never lands in two
 * clusters; a component whose members all share a sha256 is `exact`.
 * @param items Array<{size:number, hash?:string|null, dhash?:string|null, w?:number, h?:number}>
 * @returns {{exact: number[][], near: number[][]}}
 */
export function groupDuplicates(items, { nearDistance = 6 } = {}) {
  const uf = new UnionFind()

  // exact: size-prefiltered sha256
  const bySize = new Map()
  items.forEach((it, i) => {
    if (!it.size) return
    if (!bySize.has(it.size)) bySize.set(it.size, [])
    bySize.get(it.size).push(i)
  })
  for (const idx of bySize.values()) {
    if (idx.length < 2) continue
    const buckets = new Map()
    for (const i of idx) {
      const hash = items[i].hash
      if (!hash) continue
      if (!buckets.has(hash)) buckets.set(hash, [])
      buckets.get(hash).push(i)
    }
    for (const group of buckets.values()) {
      if (group.length < 2) continue
      for (let k = 1; k < group.length; k++) uf.union(group[0], group[k])
    }
  }

  // near: dHash quarters as cheap candidates, then full Hamming distance
  const quarters = new Map()
  items.forEach((it, i) => {
    const h = it.dhash
    if (!h) return
    for (let q = 0; q < 4; q++) {
      const key = `${q}:${h.slice(q * 4, q * 4 + 4)}`
      if (!quarters.has(key)) quarters.set(key, [])
      quarters.get(key).push(i)
    }
  })
  const seen = new Set()
  for (const group of quarters.values()) {
    if (group.length < 2 || group.length > 400) continue
    for (let a = 0; a < group.length; a++) {
      for (let b = a + 1; b < group.length; b++) {
        const i = group[a]
        const j = group[b]
        const key = i < j ? `${i}|${j}` : `${j}|${i}`
        if (seen.has(key)) continue
        seen.add(key)
        if (hamming(items[i].dhash, items[j].dhash) <= nearDistance) uf.union(i, j)
      }
    }
  }

  const components = new Map()
  for (const x of uf.parent.keys()) {
    const root = uf.find(x)
    if (!components.has(root)) components.set(root, [])
    components.get(root).push(x)
  }

  const exact = []
  const near = []
  for (const members of components.values()) {
    if (members.length < 2) continue
    const hashes = new Set(members.map((i) => items[i].hash).filter(Boolean))
    const allHashed = members.every((i) => items[i].hash)
    if (allHashed && hashes.size === 1) exact.push(members)
    else near.push(members)
  }
  return { exact, near }
}

const COPY_ISH = /(^|\s)(copy|副本|复件|复制)([-_ ]|$)|(^|\s)copy[-_ ]of([-_ ]|$)|[（(]\d+[）)]$|\s-\s\d+$/i

/** Keep the best copy of a duplicate cluster: original before "copy of", then pixels, then bytes. */
export function pickKeeper(indices, items) {
  const score = (it) => {
    const stem = path.basename(it.path).replace(/\.[^.]+$/, '')
    return {
      copy: COPY_ISH.test(stem) ? 1 : 0,
      px: -((it.w || 0) * (it.h || 0)),
      bytes: -(it.size || 0),
      age: it.mtimeMs || 0,
    }
  }
  return [...indices]
    .map((i) => ({ i, s: score(items[i]) }))
    .sort((a, b) => a.s.copy - b.s.copy || a.s.px - b.s.px || a.s.bytes - b.s.bytes || a.s.age - b.s.age || String(items[a.i].path).localeCompare(String(items[b.i].path)))
    .map((x) => x.i)[0]
}
