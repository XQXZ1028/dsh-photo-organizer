// Verifies organize → undo round trip incl. empty-dir pruning, without any VLM.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { organize, undoLast } from '../lib/pipeline.js'

const src = process.argv[2]
const root = process.argv[3]

await fs.rm(root, { recursive: true, force: true })
await fs.mkdir(path.join(root, 'in', 'sub'), { recursive: true })
const files = (await fs.readdir(src)).slice(0, 3)
let n = 0
for (const f of files) {
  const from = path.join(src, f)
  const st = await fs.stat(from).catch(() => null)
  if (!st?.isFile()) continue
  await fs.copyFile(from, path.join(root, 'in', n % 2 ? 'sub' : '', `p${n++}${path.extname(f)}`))
}
await fs.writeFile(path.join(root, 'in', 'note.txt'), 'untouched')

const before = (await fs.readdir(path.join(root, 'in'), { recursive: true })).filter((p) => p.includes('.')).sort()
const run = await organize({ dir: path.join(root, 'in'), cfg: { vlm: 'off', concurrency: 2 }, useVlm: false })
console.log('run:', JSON.stringify({ total: run.total, moved: run.moved, byCategory: run.byCategory, ms: run.ms }))
const after = (await fs.readdir(path.join(root, 'in'), { recursive: true })).filter((p) => p.includes('.')).sort()
console.log('after move:', after.join(' | '))

const undo = await undoLast({ root: path.join(root, 'in'), dryRun: false })
console.log('undo:', JSON.stringify({ restored: undo.restored, errors: undo.errors.length }))
const back = (await fs.readdir(path.join(root, 'in'), { recursive: true })).filter((p) => p.includes('.')).sort()
console.log('restored equal:', JSON.stringify(before) === JSON.stringify(back), back.join(' | '))
const dirs = (await fs.readdir(path.join(root, 'in'), { recursive: true, withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
console.log('leftover dirs:', dirs.join(',') || '(none)')
