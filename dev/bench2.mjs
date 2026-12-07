// Honest throughput bench: distinct images only (no ollama prefix-cache reuse).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { findFfmpeg, makeTmpDir } from '../lib/media.js'
import { detectVlm, PROMPT } from '../lib/vlm.js'
import { pool } from '../lib/util.js'

const dir = process.argv[2]
const count = Number(process.argv[3] || 8)
const files = (await fs.readdir(dir)).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort().slice(20, 20 + count).map((f) => path.join(dir, f))
if (!files.length) throw new Error(`no images in ${dir}`)
const ffmpeg = await findFfmpeg()
const tmpDir = await makeTmpDir('bench2')
const vlm = await detectVlm({ vlm: 'auto' })
console.log('model', vlm.model)

function thumb(size, src, out) {
  return new Promise((resolve) => {
    execFile(ffmpeg, ['-v', 'error', '-y', '-i', src, '-vf', `scale=${size}:-2`, '-q:v', '5', '-frames:v', '1', out], { timeout: 20000 }, () => resolve(out))
  })
}

async function ask(b64) {
  const t0 = Date.now()
  const res = await fetch(`${vlm.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: vlm.model,
      stream: false,
      format: 'json',
      keep_alive: '30m',
      options: { temperature: 0, num_predict: 40, num_ctx: 2048 },
      messages: [{ role: 'user', content: PROMPT, images: [b64] }],
    }),
  })
  const json = await res.json()
  return { ms: Date.now() - t0, c: (() => { try { return JSON.parse(json.message?.content || '{}').c } catch { return '?' } })(), pt: json.prompt_eval_count, ev: json.eval_count, load: json.load_duration ? Math.round(json.load_duration / 1e6) : 0 }
}

for (const size of [448, 336, 224]) {
  const thumbs = []
  for (const f of files) {
    const out = path.join(tmpDir, `${size}-${path.basename(f)}.jpg`)
    await thumb(size, f, out)
    thumbs.push({ f, b64: (await fs.readFile(out)).toString('base64') })
  }
  for (const conc of [1, 4, 8]) {
    const t0 = Date.now()
    const rs = await pool(thumbs, conc, (t) => ask(t.b64))
    const total = Date.now() - t0
    console.log(`size=${size} conc=${conc} n=${rs.length} total=${total}ms per=${Math.round(total / rs.length)}ms pt=${rs[0].pt} ev=${rs[0].ev} load=${rs.map((r) => r.load).join('/')} ${rs.map((r) => r.c).join('')}`)
  }
}
await fs.rm(tmpDir, { recursive: true, force: true })
