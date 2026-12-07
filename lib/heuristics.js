import path from 'node:path'

const SHOT_NAME = /(screenshot|screen[ _-]?shot|snipaste|截图|截屏|屏幕快照|qq截图|微信截图|wx_camera_|image[-_]?20\d{6}|explorer\.exe)/i
const SCREEN_SIDES = new Set([
  720, 750, 828, 854, 960, 1024, 1080, 1125, 1136, 1170, 1179, 1242, 1260, 1280, 1290, 1334, 1440, 1560, 1600, 1680,
  1792, 1800, 1920, 2048, 2160, 2208, 2340, 2400, 2436, 2532, 2556, 2622, 2688, 2732, 2778, 2796, 2880, 3024, 3088,
  3200, 3440, 3840,
])
const CAMERA_MAKE = /(canon|nikon|sony|fujifilm|panasonic|olympus|leica|pentax|hasselblad|dji|gopro|apple|samsung|xiaomi|huawei|oppo|vivo|honor|oneplus|realme|redmi|meizu|google|motorola)/i

/**
 * Cheap, deterministic guess from filename / EXIF / dimensions / face count.
 * @returns {{category:string, why:string}|null} null means "needs VLM"
 */
export function guess(item) {
  const name = path.basename(item.path)
  const ext = path.extname(name).toLowerCase()
  const make = item.exif?.make || ''
  const hasExifDate = Boolean(item.exif?.date)
  const w = item.w || 0
  const h = item.h || 0
  const long = Math.max(w, h)
  const short = Math.min(w, h)
  const ratio = short ? long / short : 0

  if (item.kind === 'gif') return { category: '其他', why: '动画gif' }

  // 1. Filename is a dead giveaway for screenshots.
  if (SHOT_NAME.test(name) && !CAMERA_MAKE.test(make)) return { category: '文档', why: '文件名=截图' }

  // 2. No capture metadata at all + a screen-sized PNG = screenshot / export.
  //    (JPEG/WEBP photos legitimately use 1080x1920, so those are never guessed here.)
  if (!hasExifDate && !make && ext === '.png') {
    const screenish = SCREEN_SIDES.has(short) || SCREEN_SIDES.has(long)
    if (screenish && ratio >= 1.2 && ratio <= 2.6) return { category: '文档', why: '无EXIF+屏幕尺寸PNG' }
  }

  // 3. Verified faces beat everything else for people photos.
  if (item.faces && item.faces.count > 0 && !item.screenshot) return { category: '人物', why: `人脸x${item.faces.count}` }

  // 4. Camera originals without faces stay undecided for the VLM.
  return null
}

export function isScreenshot(name, exif, w, h) {
  const ext = path.extname(name).toLowerCase()
  const make = exif?.make || ''
  if (SHOT_NAME.test(name) && !CAMERA_MAKE.test(make)) return true
  if (exif?.date || make) return false
  if (ext !== '.png') return false
  const long = Math.max(w || 0, h || 0)
  const short = Math.min(w || 0, h || 0)
  if (!short) return false
  const ratio = long / short
  return (SCREEN_SIDES.has(short) || SCREEN_SIDES.has(long)) && ratio >= 1.2 && ratio <= 2.6
}
