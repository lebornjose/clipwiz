import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

/**
 * 滤镜 LUT 文件：ffmpeg 的 lut3d 只能读本地文件，这里按地址下载并缓存到 uploads/lut-cache。
 * 文件名取地址的哈希，只含 [0-9a-f]，可直接写进滤镜图而无需转义。
 */
const uploadDir = process.env.UPLOAD_DIR || './uploads'
const lutCacheDir = path.resolve(uploadDir, 'lut-cache')
const pending = new Map<string, Promise<string>>()

async function downloadLut(url: string, filePath: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`LUT 下载失败（${res.status}）：${url}`)
  const text = await res.text()
  if (!/LUT_3D_SIZE/i.test(text)) throw new Error(`不是有效的 3D LUT 文件：${url}`)
  fs.mkdirSync(lutCacheDir, { recursive: true })
  // 先写临时文件再改名，避免并发导出读到写了一半的文件
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, text)
  fs.renameSync(tmpPath, filePath)
  return filePath
}

export function resolveLutFile(url: string): Promise<string> {
  const hash = crypto.createHash('sha1').update(url).digest('hex')
  const filePath = path.join(lutCacheDir, `${hash}.cube`)
  if (fs.existsSync(filePath)) return Promise.resolve(filePath)
  let task = pending.get(url)
  if (!task) {
    task = downloadLut(url, filePath).finally(() => pending.delete(url))
    pending.set(url, task)
  }
  return task
}

/** 与预览端一致：三线性插值；lut3d 处理 RGB，前后显式转换像素格式 */
export function buildLutFilter(lutFile: string, startSec: number, endSec: number): string {
  return (
    `format=rgb24,lut3d=file='${lutFile}':interp=trilinear:` +
    `enable='gte(t,${startSec.toFixed(3)})*lt(t,${endSec.toFixed(3)})',format=yuv420p`
  )
}
