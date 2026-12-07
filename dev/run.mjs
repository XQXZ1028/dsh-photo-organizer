import { organize } from '../lib/pipeline.js'

const argv = process.argv.slice(2)
const dir = argv.find((a) => !a.startsWith('--'))
const flag = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : def
}
const has = (name) => argv.includes(`--${name}`)

const t0 = Date.now()
const res = await organize({
  dir,
  mode: flag('mode', 'category'),
  action: has('copy') ? 'copy' : 'move',
  dryRun: has('dry'),
  useVlm: flag('vlm', 'auto') !== 'off',
  faces: has('faces'),
  limit: Number(flag('limit', 0)),
  cfg: { vlm: flag('vlm', 'auto'), concurrency: Number(flag('conc', 4)), detSize: Number(flag('det', 480)) || undefined, cache: has('nocache') ? false : undefined },
})
const compact = { ...res, plan: undefined, items: undefined }
console.log(JSON.stringify(compact, null, 2))
console.log('wall', Date.now() - t0)
