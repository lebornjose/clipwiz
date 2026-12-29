const DEFAULT_FPS = 25

/** 秒 -> MM:SS:FF 时间码（FF 为帧序号） */
export const formatTimecode = (seconds: number, fps = DEFAULT_FPS): string => {
  const safe = Math.max(0, seconds)
  const mins = Math.floor(safe / 60)
  const secs = Math.floor(safe % 60)
  const frames = Math.floor((safe % 1) * fps)
  return [mins, secs, frames].map((n) => n.toString().padStart(2, '0')).join(':')
}

const gcd = (a: number, b: number): number => {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y !== 0) {
    const t = y
    y = x % y
    x = t
  }
  return x || 1
}

/** 宽高 -> 最简比例文本，例如 1920x1080 -> "16:9" */
export const formatAspectRatio = (width: number, height: number): string => {
  const ratio = gcd(width, height)
  return `${width / ratio}:${height / ratio}`
}
