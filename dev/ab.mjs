#!/usr/bin/env node
/**
 * A/B bench: run the production classifier against several local models on the
 * same thumbnails, and score the answers against a ground-truth file.
 *
 *   node dev/ab.mjs --dir DIR --truth truth.json [--models a,b,c] [--conc 4]
 *                   [--size 448] [--limit N] [--out out.json]
 *
 * truth.json: { "<basename>": ["人物"] }  — an array = any of these counts as correct.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { classify, warmup, TAXONOMY } from '../lib/vlm.js'

const FF = fs.existsSync('C:\\Program Files\\WinGet\\Links\\ffmpeg.exe')
  ? 'C:\\Program Files\\WinGet\\Links\\ffmpeg.exe'
  : 'ffmpeg'
const OLLAMA = 'http://127.0.0.1:11434'
const EXTS = /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|avif)$/i

function argv() {
  const out = { models: '', dir: '', truth: '', conc: 0, size: 448, limit: 0, out: '' }
  const a = process.argv.slice(2)
  for (let i = 0; i < a.length; i++) {
    const k = a[i]
    if (!k.startsWith('--')) continue
    const v = a[i + 1]
    if (k === '--dir') out.dir = v
    else if (k === '--truth') out.truth = v
    else if (k === '--models') out.models = v
    else if (k === '--out') out.out = v
    else if (k === '--conc') out.conc = Number(v) || 0
    else if (k === '--size') out.size = Number(v) || 448
    else if (k === '--limit') out.limit = Number(v) || 0
    if (!k.startsWith('--')) continue
    i++
  }
  return out
}

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else if (EXTS.test(e.name)) acc.push(p)
  }
  return acc
}

function thumb(src, dst, size) {
  return new Promise((res) => {
    const p = spawn(FF, ['-v', 'error', '-y', '-i', src, '-vf', `scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=lanczos`, '-q:v', '4', '-frames:v', '1', dst], { windowsHide: true })
    p.on('error', () => res(false))
    p.on('close', (c) => res(c === 0 && fs.existsSync(dst)))
  })
}

async function pool(items, conc, fn) {
  const out = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(conc, items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return out
}

const opt = argv()
const dir = path.resolve(opt.dir || 'C:\\Users\\ABC\\Pictures')
const models = (opt.models || 'qwen2.5vl:3b,qwen3-vl:4b-instruct').split(',').map((s) => s.trim()).filter(Boolean)
const truthPath = opt.truth ? path.resolve(opt.truth) : ''
const truth = truthPath && fs.existsSync(truthPath) ? JSON.parse(fs.readFileSync(truthPath, 'utf8')) : {}
const tmp = path.join(os.tmpdir(), 'dsh-photo-ab')
fs.rmSync(tmp, { recursive: true, force: true })
fs.mkdirSync(tmp, { recursive: true })

let files = walk(dir).sort()
if (opt.limit > 0) files = files.slice(0, opt.limit)
if (!files.length) {
  console.error('no images in', dir)
  process.exit(2)
}

console.log(`images: ${files.length}  dir: ${dir}`)
const thumbs = []
for (const f of files) {
  const dst = path.join(tmp, `${thumbs.length}.jpg`)
  const ok = await thumb(f, dst, opt.size)
  thumbs.push(ok ? { file: f, base: path.basename(f), buf: fs.readFileSync(dst) } : null)
}
const usable = thumbs.filter(Boolean)
console.log(`thumbs ok: ${usable.length}  size: ${opt.size}px  avg ${Math.round(usable.reduce((s, t) => s + t.buf.length, 0) / usable.length / 1024)}KB\n`)

const report = []
for (const model of models) {
  const vlm = { kind: 'ollama', url: OLLAMA, model, weak: false }
  const t0 = Date.now()
  const ok = await warmup(vlm, { timeout: 600000 })
  const loadMs = Date.now() - t0
  const conc = opt.conc || (model.includes('9b') ? 2 : 4)
  const t1 = Date.now()
  const rows = await pool(usable, conc, async (t) => {
    const s = Date.now()
    let ans = null
    try {
      ans = await classify(vlm, t.buf, '', { timeout: 300000 })
    } catch (e) {
      ans = { category: 'ERR', people: 0, tag: String(e && e.message).slice(0, 40) }
    }
    return { base: t.base, ms: Date.now() - s, c: ans?.category ?? 'MISS', p: ans?.people ?? 0, t: ans?.tag ?? '' }
  })
  const totalMs = Date.now() - t1
  const answered = rows.filter((r) => r.c !== 'MISS' && r.c !== 'ERR').length
  const msCall = rows.reduce((s, r) => s + r.ms, 0) / rows.length
  const scored = rows.map((r) => {
    const want = truth[r.base]
    const hit = !want ? null : want.includes(r.c)
    return { ...r, want: want ? want.join('/') : '', hit }
  })
  const judged = scored.filter((r) => r.hit !== null)
  const acc = judged.length ? judged.filter((r) => r.hit).length / judged.length : null
  report.push({ model, loadMs, conc, totalMs, msCall, answered, acc, judged: judged.length, rows: scored })
  console.log(`${model}`)
  console.log(`  load ${(loadMs / 1000).toFixed(1)}s · ${(msCall).toFixed(0)}ms/call · wall ${(totalMs / 1000).toFixed(1)}s · conc ${conc} · answered ${answered}/${rows.length}` +
    (acc === null ? '' : ` · acc ${(acc * 100).toFixed(0)}% (${judged.filter((r) => r.hit).length}/${judged.length})`))
  if (truthPath) {
    for (const r of scored) console.log(`   ${r.hit === null ? ' ? ' : r.hit ? ' ✓ ' : ' ✗ '} ${r.c.padEnd(4)} ${r.base.slice(-38).padEnd(38)} ${r.want}  (${r.ms}ms)`)
  } else {
    console.log('   ' + scored.map((r) => `${r.base.slice(-20)}=${r.c}`).join('  '))
  }
  console.log('')
}

if (opt.out) {
  const outPath = path.resolve(opt.out)
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(report, null, 1))
  console.log('report →', outPath)
}
