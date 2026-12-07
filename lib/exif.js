/**
 * Tiny, dependency-free metadata reader: EXIF date / camera / GPS / orientation
 * for JPEG, PNG (eXIf + tEXt) and WEBP, plus pixel dimensions for all three.
 * Every accessor is bounds-checked; any malformed file yields `{}`.
 */

const DATE_TAGS = new Set([0x9003, 0x9004, 0x0132])

function u16(b, o, le) {
  return le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]
}
function u32(b, o, le) {
  return le
    ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
    : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
}

function ascii(b, o, len) {
  let s = ''
  for (let i = 0; i < len && o + i < b.length; i++) {
    const c = b[o + i]
    if (c === 0) break
    s += c >= 32 && c < 127 ? String.fromCharCode(c) : ''
  }
  return s.trim()
}

function parseExifDate(raw) {
  if (!raw || typeof raw !== 'string') return null
  const m = /^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m.map(Number)
  if (y < 1980 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const t = Date.UTC(y, mo - 1, d, h, mi, s)
  return Number.isFinite(t) ? t : null
}

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }

function readEntryValue(b, le, type, count, valueOrOffset, entryOffset) {
  const size = (TYPE_SIZE[type] || 1) * count
  const at = size <= 4 ? entryOffset + 8 : valueOrOffset
  if (at < 0 || at + size > b.length) return null
  switch (type) {
    case 2:
      return ascii(b, at, count)
    case 3:
      return u16(b, at, le)
    case 4:
      return u32(b, at, le)
    case 5:
    case 10: {
      const num = type === 5 ? u32(b, at, le) : u32(b, at, le) | 0
      const den = type === 5 ? u32(b, at + 4, le) : u32(b, at + 4, le) | 0
      return den ? num / den : 0
    }
    default:
      return null
  }
}

function walkIfd(b, le, ifdOffset, out, depth) {
  if (depth > 3 || ifdOffset <= 0 || ifdOffset + 2 > b.length) return
  const count = u16(b, ifdOffset, le)
  if (count > 512) return
  for (let i = 0; i < count; i++) {
    const e = ifdOffset + 2 + i * 12
    if (e + 12 > b.length) return
    const tag = u16(b, e, le)
    const type = u16(b, e + 2, le)
    const n = u32(b, e + 4, le)
    const value = readEntryValue(b, le, type, n, u32(b, e + 8, le), e)
    if (value === null) continue
    if (DATE_TAGS.has(tag) && !out.date) out.date = parseExifDate(value)
    else if (tag === 0x0112 && out.orientation === undefined) out.orientation = value
    else if (tag === 0x010f && out.make === undefined) out.make = String(value).slice(0, 40)
    else if (tag === 0x0110 && out.model === undefined) out.model = String(value).slice(0, 40)
    else if (tag === 0xa002 && out.w === undefined) out.w = value
    else if (tag === 0xa003 && out.h === undefined) out.h = value
    else if (tag === 0x8825 && !out.__gpsParsed) {
      out.__gpsParsed = true
      try {
        const gps = {}
        walkGps(b, le, value, gps)
        out.gps = gps
      } catch {
        /* ignore */
      }
    } else if (tag === 0x8769) walkIfd(b, le, value, out, depth + 1)
  }
}

function walkGps(b, le, ifdOffset, out) {
  if (ifdOffset <= 0 || ifdOffset + 2 > b.length) return
  const count = u16(b, ifdOffset, le)
  const found = {}
  for (let i = 0; i < count && i < 64; i++) {
    const e = ifdOffset + 2 + i * 12
    if (e + 12 > b.length) break
    const tag = u16(b, e, le)
    const type = u16(b, e + 2, le)
    const n = u32(b, e + 4, le)
    if (tag === 0x0001 || tag === 0x0003) {
      const v = readEntryValue(b, le, 2, Math.min(n, 4), u32(b, e + 8, le), e)
      if (typeof v === 'string') found[tag === 0x0001 ? 'latRef' : 'lonRef'] = v
    } else if (tag === 0x0002 || tag === 0x0004) {
      const at = u32(b, e + 8, le)
      if (type === 5 && n >= 3 && at + 24 <= b.length) {
        const parts = [0, 1, 2].map((k) => {
          const num = u32(b, at + k * 8, le)
          const den = u32(b, at + k * 8 + 4, le)
          return den ? num / den : 0
        })
        found[tag === 0x0002 ? 'lat' : 'lon'] = parts[0] + parts[1] / 60 + parts[2] / 3600
      } else if (type === 5 && n === 1) {
        const num = u32(b, at, le)
        const den = u32(b, at + 4, le)
        found[tag === 0x0002 ? 'lat' : 'lon'] = den ? num / den : 0
      }
    }
  }
  if (typeof found.lat === 'number' && typeof found.lon === 'number') {
    out.lat = found.latRef === 'S' ? -found.lat : found.lat
    out.lon = found.lonRef === 'W' ? -found.lon : found.lon
  }
}

function parseTiff(b) {
  const out = {}
  try {
    if (b.length < 8) return out
    let le
    if (b[0] === 0x49 && b[1] === 0x49) le = true
    else if (b[0] === 0x4d && b[1] === 0x4d) le = false
    else return out
    const magic = u16(b, 2, le)
    if (magic !== 42) return out
    walkIfd(b, le, u32(b, 4, le), out, 0)
    if (!out.date && out.date !== 0) out.date = null
  } catch {
    /* ignore */
  }
  return out
}

function jpegExif(b) {
  let p = 2
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) {
      p++
      continue
    }
    const marker = b[p + 1]
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2
      continue
    }
    if (marker === 0xda || marker === 0xd9) return null
    const size = u16(b, p + 2, false)
    if (size < 2) return null
    if (marker === 0xe1 && b.toString('latin1', p + 4, p + 8) === 'Exif') {
      return b.subarray(p + 10, p + 2 + size)
    }
    p += 2 + size
  }
  return null
}

function pngChunks(b) {
  const out = { exif: null, text: {} }
  let p = 8
  while (p + 8 <= b.length) {
    const len = u32(b, p, false)
    const type = b.toString('latin1', p + 4, p + 8)
    const data = p + 8
    if (data + len > b.length) break
    if (type === 'eXIf') out.exif = b.subarray(data, data + len)
    else if (type === 'tEXt' || type === 'iTXt') {
      const raw = b.toString('latin1', data, data + len)
      const zero = raw.indexOf('\u0000')
      if (zero > 0) {
        const key = raw.slice(0, zero).toLowerCase()
        if (key.includes('creation') || key.includes('date') || key.includes('time')) {
          out.text[key] = raw.slice(zero + 1).replace(/\u0000/g, ' ').trim()
        }
      }
    } else if (type === 'IEND') break
    p = data + len + 4
  }
  return out
}

function webpExif(b) {
  let p = 12
  while (p + 8 <= b.length) {
    const four = b.toString('latin1', p, p + 4)
    const len = u32(b, p + 4, true)
    const data = p + 8
    if (four === 'EXIF') {
      const head = b.toString('latin1', data, data + 6)
      return b.subarray(head === 'Exif\u0000\u0000' ? data + 6 : data, Math.min(data + len, b.length))
    }
    p = data + len + (len & 1)
  }
  return null
}

/** Pixel dimensions straight from headers (no decode). */
export function readDims(b) {
  try {
    if (b[0] === 0xff && b[1] === 0xd8) {
      let p = 2
      while (p + 9 <= b.length) {
        if (b[p] !== 0xff) {
          p++
          continue
        }
        const m = b[p + 1]
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
          p += 2
          continue
        }
        if (m === 0xda || m === 0xd9) break
        const size = u16(b, p + 2, false)
        if (size < 2) break
        const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc
        if (isSof) return { h: u16(b, p + 5, false), w: u16(b, p + 7, false) }
        p += 2 + size
      }
      return null
    }
    if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG' && b.length >= 24) {
      return { w: u32(b, 16, false), h: u32(b, 20, false) }
    }
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
      const four = b.toString('latin1', 12, 16)
      if (four === 'VP8X' && b.length >= 30) {
        const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16))
        const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16))
        return { w, h }
      }
      if (four === 'VP8 ' && b.length >= 30) {
        return { w: u16(b, 26, true) & 0x3fff, h: u16(b, 28, true) & 0x3fff }
      }
      if (four === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
        const b1 = b[21]
        const b2 = b[22]
        const b3 = b[23]
        const b4 = b[24]
        return { w: 1 + (((b2 & 0x3f) << 8) | b1), h: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)) }
      }
    }
  } catch {
    /* ignore */
  }
  return null
}

/** @returns {{date:number|null, make?:string, model?:string, orientation?:number, gps?:{lat:number,lon:number}}} */
export function readExif(b) {
  const out = {}
  try {
    if (b[0] === 0xff && b[1] === 0xd8) {
      const t = jpegExif(b)
      if (t) Object.assign(out, parseTiff(t))
    } else if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') {
      const { exif, text } = pngChunks(b)
      if (exif) Object.assign(out, parseTiff(exif))
      if (!out.date && text) {
        for (const v of Object.values(text)) {
          const d = parseExifDate(v)
          if (d) {
            out.date = d
            break
          }
        }
      }
    } else if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
      const t = webpExif(b)
      if (t) Object.assign(out, parseTiff(t))
    }
  } catch {
    /* ignore */
  }
  delete out.__gpsParsed
  if (!out.date) out.date = null
  return out
}
