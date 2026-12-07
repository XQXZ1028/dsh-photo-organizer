import { promises as fs } from 'node:fs'
import { detectVlm, classify } from '../lib/vlm.js'
import { probeImage, findFfmpeg, makeTmpDir } from '../lib/media.js'

const files = process.argv.slice(2)
const ffmpeg = await findFfmpeg()
const tmpDir = await makeTmpDir('dbg')
const vlm = await detectVlm({ vlm: 'auto' })
console.log('vlm', vlm)

for (const f of files) {
  const r = await probeImage(ffmpeg, f, { wantThumb: true, tmpDir })
  if (!r.thumb) {
    console.log('no thumb', f, r.error)
    continue
  }
  const buf = await fs.readFile(r.thumb)
  const t0 = Date.now()
  // raw request to see exactly what the model says
  const body = {
    model: vlm.model,
    stream: false,
    format: 'json',
    keep_alive: '30m',
    options: { temperature: 0, num_predict: 48, num_ctx: 2048 },
    messages: [
      {
        role: 'user',
        content: `你是照片分类器。只看这张图，只输出紧凑JSON，不要解释：
{"c":"分类","p":人脸数量,"t":"一句话描述不超过12字"}
c 只能取其中之一: 人物,风景,美食,动物,建筑,文档,活动,物品,其他
判定优先级: 屏幕截图/聊天记录/网页/表格/纯文字界面→文档; 清晰人脸是主体→人物; 山水天空自然风光→风景; 食物饮品餐具→美食; 猫狗鸟虫等→动物; 建筑内外景街景→建筑; 多人聚会婚礼展览演出→活动; 商品静物物件→物品; 其余→其他。`,
        images: [buf.toString('base64')],
      },
    ],
  }
  const res = await fetch(`${vlm.url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json()
  console.log('---', f.split(/[\\/]/).pop())
  console.log('raw:', JSON.stringify(json.message?.content))
  console.log('parsed:', JSON.stringify(await classify(vlm, buf, '')))
  console.log('ms per image:', Date.now() - t0, 'thumbBytes', buf.length)
}
await fs.rm(tmpDir, { recursive: true, force: true })
