/**
 * .cube（Adobe/Resolve 3D LUT）解析与纹理化。
 *
 * WebGL1 没有 3D 纹理，这里把 N×N×N 的 LUT 展开成一张 (N×N) × N 的 2D 图：
 *   像素 (x = r + b × N, y = g) 存放输入颜色 (r, g, b) 对应的输出颜色。
 * .cube 数据行的顺序是 r 变化最快、其次 g、最后 b，正好按行写入。
 */

export interface CubeLut {
  size: number
  /** 长度为 size³ × 3，取值已按 DOMAIN 归一化到 0~1 */
  data: Float32Array
}

export function parseCubeLut(text: string): CubeLut {
  let size = 0
  let domainMin = [0, 0, 0]
  let domainMax = [1, 1, 1]
  const values: number[] = []

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    const keyword = parts[0].toUpperCase()
    if (keyword === 'LUT_3D_SIZE') {
      size = parseInt(parts[1], 10)
    } else if (keyword === 'DOMAIN_MIN') {
      domainMin = parts.slice(1, 4).map(Number)
    } else if (keyword === 'DOMAIN_MAX') {
      domainMax = parts.slice(1, 4).map(Number)
    } else if (/^[-+.\d]/.test(parts[0]) && parts.length >= 3) {
      values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]))
    }
    // TITLE、LUT_1D_SIZE 等其余关键字忽略
  }

  if (!(size >= 2) || values.length < size * size * size * 3) {
    throw new Error(`无效的 3D LUT：size=${size}，数据 ${values.length / 3} 行`)
  }
  const data = new Float32Array(size * size * size * 3)
  for (let i = 0; i < data.length; i++) {
    const c = i % 3
    const range = domainMax[c] - domainMin[c] || 1
    data[i] = Math.min(1, Math.max(0, (values[i] - domainMin[c]) / range))
  }
  return { size, data }
}

/** 把 LUT 画到 (N×N) × N 的画布上，返回 PNG data URL（供 Image 作为着色器纹理） */
export function cubeLutToDataUrl({ size, data }: CubeLut): string {
  const canvas = document.createElement('canvas')
  canvas.width = size * size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建 LUT 画布')
  const image = ctx.createImageData(size * size, size)
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const src = ((b * size + g) * size + r) * 3
        const dst = (g * size * size + b * size + r) * 4
        image.data[dst] = Math.round(data[src] * 255)
        image.data[dst + 1] = Math.round(data[src + 1] * 255)
        image.data[dst + 2] = Math.round(data[src + 2] * 255)
        image.data[dst + 3] = 255
      }
    }
  }
  ctx.putImageData(image, 0, 0)
  return canvas.toDataURL('image/png')
}

export interface LoadedLut {
  size: number
  dataUrl: string
}

const lutCache = new Map<string, Promise<LoadedLut>>()

/** 下载并解析 .cube，同一地址只请求一次 */
export function loadCubeLut(url: string): Promise<LoadedLut> {
  let pending = lutCache.get(url)
  if (!pending) {
    pending = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`LUT 下载失败：${res.status}`)
        return res.text()
      })
      .then((text) => {
        const lut = parseCubeLut(text)
        return { size: lut.size, dataUrl: cubeLutToDataUrl(lut) }
      })
    // 失败后允许下次重试
    pending.catch(() => lutCache.delete(url))
    lutCache.set(url, pending)
  }
  return pending
}
