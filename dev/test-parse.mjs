import { parseAnswer, parseModelRequest } from '../lib/vlm.js'

const answers = [
  '{"c":"文档","p":0,"t":"表格"}',
  '这是一张人物照片，画面中有一位女性。',
  '```json\n{"c":"建筑","p":0,"t":"大楼"}\n```',
  '完全无法判断',
  '',
]
for (const a of answers) console.log(JSON.stringify(a).padEnd(46), '→', JSON.stringify(parseAnswer(a)))

const requests = ['', 'auto', '你自己', '当前的模型', '关掉', '本地', '本地7b', 'lmstudio', '换成qwen2.5vl:7b', '用 3b']
for (const r of requests) console.log(JSON.stringify(r).padEnd(20), '→', JSON.stringify(parseModelRequest(r)))
