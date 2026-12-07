import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.gif', '.heic', '.heif', '.avif', '.jfif'])
export function isImageExt(name) {
  return EXTS.has(path.extname(name).toLowerCase())
}

/**
 * Cross-platform ffmpeg discovery. A published plugin cannot assume one user's
 * install path, so probe PATH first, then the usual per-OS homes. Whatever is not
 * found simply leaves the plugin in metadata-only mode (see pipeline `notes`).
 */
function ffmpegCandidates() {
  const home = os.homedir()
  const list = ['ffmpeg']
  if (process.platform === 'win32') {
    list.push(
      'ffmpeg.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
      'C:\\Program Files\\WinGet\\Links\\ffmpeg.exe',
      'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
      'C:\\ffmpeg\\bin\\ffmpeg.exe',
      path.join(home, 'scoop', 'shims', 'ffmpeg.exe'),
    )
  } else if (process.platform === 'darwin') {
    list.push('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg')
  } else {
    list.push('/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/snap/bin/ffmpeg', path.join(home, '.local', 'bin', 'ffmpeg'))
  }
  return list
}

async function ffmpegWorks(cand) {
  return new Promise((resolve) => {
    execFile(cand, ['-version'], { timeout: 8000, windowsHide: true }, (err, stdout) => {
      resolve(!err && /ffmpeg version/i.test(String(stdout || '')))
    })
  })
}

export async function findFfmpeg(preferred) {
  // An explicit path (tool config or env) is authoritative: if the user points at a
  // specific binary, silently using a different one hides real setup mistakes.
  const explicit = [preferred, process.env.DSH_PHOTO_FFMPEG].find((x) => x && x !== 'auto')
  if (explicit) return (await ffmpegWorks(explicit)) ? explicit : null
  for (const cand of ffmpegCandidates()) {
    if (await ffmpegWorks(cand)) return cand
  }
  return null
}

function run(file, args, timeout) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, encoding: 'buffer', maxBuffer: 8 << 20, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ err, stdout, stderr })
    })
  })
}

/** 8x8 difference hash from a 9x8 grayscale frame. */
export function dhashFromGray(gray) {
  if (!gray || gray.length < 72) return null
  let hex = ''
  for (let y = 0; y < 8; y++) {
    let nibble = 0
    for (let x = 0; x < 8; x++) {
      const bit = gray[y * 9 + x] > gray[y * 9 + x + 1] ? 1 : 0
      nibble = (nibble << 1) | bit
      if (x % 4 === 3) {
        hex += nibble.toString(16)
        nibble = 0
      }
    }
  }
  return hex
}

const POP = new Uint8Array(16)
for (let i = 1; i < 16; i++) POP[i] = POP[i >> 1] + (i & 1)

export function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return 64
  let d = 0
  for (let i = 0; i < a.length; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    if (x) d += POP[x]
  }
  return d
}

/**
 * One ffmpeg process per image: writes a 9x8 grayscale frame to stdout and,
 * when `wantThumb`, a 480px JPEG preview to a temp file.
 * @returns {Promise<{ok:boolean, dhash?:string, thumb?:string, error?:string}>}
 */
export async function probeImage(ffmpeg, src, { wantThumb = false, tmpDir, timeout = 25000 } = {}) {
  const thumb = wantThumb ? path.join(tmpDir, `${path.basename(src).replace(/[^\w.-]/g, '_')}.${process.hrtime.bigint()}.t.jpg`) : null
  const args = ['-v', 'error', '-nostdin', '-y', '-i', src, '-map', '0:v:0', '-vf', 'scale=9:8:flags=area,format=gray', '-f', 'rawvideo', 'pipe:1']
  if (thumb) args.push('-map', '0:v:0', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease:flags=bicubic', '-frames:v', '1', '-q:v', '4', thumb)
  let out = await run(ffmpeg, args, timeout)
  if (out.err && String(out.stderr || '').length && !out.stdout.length) {
    // retry once after the decoder warms nothing: some formats need a seekable output
    out = await run(ffmpeg, args, timeout)
  }
  const gray = out.stdout && out.stdout.length >= 72 ? out.stdout.subarray(0, 72) : null
  const ok = Boolean(gray) && (!thumb || (await exists(thumb)))
  return {
    ok,
    dhash: ok ? dhashFromGray(gray) : null,
    thumb: ok && thumb ? thumb : null,
    error: ok ? undefined : String(out.stderr || out.err?.message || 'ffmpeg failed').slice(0, 200).replace(/\s+/g, ' '),
  }
}

async function exists(p) {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

export async function makeTmpDir(tag) {
  const dir = path.join(os.tmpdir(), 'dsh-photo', `${tag}-${process.pid}-${Date.now().toString(36)}`)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

export async function cleanTmpDir(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}
