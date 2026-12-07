import { promises as fs } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { findFfmpeg, makeTmpDir } from '../lib/media.js'
import { detectVlm } from '../lib/vlm.js'
import { pool } from '../lib/util.js'

const PROMPT = `你是照片分类器。只看这张图，只输出紧凑JSON，不要解释：
{"c":"分类","p":人脸数量,"t":"一句话描述不超过12字"}
c 只能取其中之一: 人物,风景,美食,动物,建筑,文档,活动,物品,其他
判定优先级: 屏幕截图/聊天记录/网页/表格/纯文字界面→文档; 清晰人脸是主体→人物; 山水天空自然风光→风景; 食物饮品餐具→美食; 猫狗鸟虫等→动物; 建筑内外景街景→建筑; 多人聚会婚礼展览演出→活动; 商品静物物件→物品; 其余→其他。`

const files = process.argv.slice(2)
const ffmpeg = await findFfmpeg()
const tmpDir = await makeTmpDir('bench')
const vlm = await detectVlm({ vlm: 'auto' })

function thumb(size, src, out) {
  return new Promise((resolve) => {
    execFile(ffmpeg, ['-v', 'error', '-y', '-i', src, '-vf', `scale=${size}:-2`, '-q:v', '4', '-frames:v', '1', out], { timeout: 20000 }, () => resolve(out))
  })
}

async function ask(model, b64, size) {
  const t0 = Date.now()
  const res = await fetch(`${vlm.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      keep_alive: '30m',
      options: { temperature: 0, num_predict: 48, num_ctx: 2048 },
      messages: [{ role: 'user', content: PROMPT, images: [b64] }],
    }),
  })
  const json = await res.json()
  return { ms: Date.now() - t0, out: json.message?.content, ev: json.eval_count, prompt: json.prompt_eval_count }
}

for (const size of [448, 336, 256]) {
  const thumbs = []
  for (const f of files) {
    const out = path.join(tmpDir, `${size}-${path.basename(f)}.jpg`)
    await thumb(size, f, out)
    thumbs.push({ f, b64: (await fs.readFile(out)).toString('base64') })
  }
  for (const conc of [1, 4]) {
    const t0 = Date.now()
    const results = await pool(thumbs, conc, (t) => ask(vlm.model, t.b64, size))
    const total = Date.now() - t0
    const out = results.map((r, i) => `${path.basename(thumbs[i].f).slice(0, 14)}=${JSON.parse(r.out || '{}').c}`).join(' ')
    console.log(`size=${size} conc=${conc} total=${total}ms avg=${Math.round(total / results.length)}ms ev=${results.map((r) => r.ev).join(',')} ${out}`)
  }
}
await fs.rm(tmpDir, { recursive: true, force: true })
