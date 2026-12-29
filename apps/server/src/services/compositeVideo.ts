import ffmpeg from 'fluent-ffmpeg'
import { MATERIAL_TYPE } from '@clipwiz/shared'
import type { IVideoTrackItem } from '@clipwiz/shared'

/**
 * 导出端的视频片段计算，全部对齐预览端 packages/videoPlayer 的行为：
 * - 时间：components/video.ts 按 fromTime 起播、playbackRate 变速，
 *   在 min((toTime - fromTime) / playRate + startTime, endTime) 处停止
 * - 画面：VideoContext 把视频铺满画布后整体缩放（0.1~2）并按裁剪空间偏移（-1~1），
 *   偏移量 = translate / (素材宽或高 / 2)，Y 轴向上为正
 */

/** 预览端 VideoContext 的播放倍率上限 */
const MAX_PLAY_RATE = 4
const MIN_PLAY_RATE = 0.1
const MIN_SCALE = 0.1
const MAX_SCALE = 2

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const finite = (value: unknown, fallback: number) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}
const sec = (ms: number) => (ms / 1000).toFixed(3)
/** yuv420p 编码要求宽高为偶数 */
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

export const isImageVideoItem = (item: IVideoTrackItem): boolean => item.format === MATERIAL_TYPE.IMAGE

export interface VideoTiming {
  rate: number
  /** 素材内实际使用的区间（ms） */
  srcStartMs: number
  srcEndMs: number
  /** 时间轴上实际可见的区间（ms） */
  tlStartMs: number
  tlEndMs: number
}

export function getVideoTiming(item: IVideoTrackItem): VideoTiming {
  const tlStartMs = Math.max(0, finite(item.startTime, 0))
  const tlDurationMs = Math.max(0, finite(item.endTime, tlStartMs) - tlStartMs)
  if (isImageVideoItem(item)) {
    // 图片没有素材时间：按 1 倍速铺满时间轴区间
    return { rate: 1, srcStartMs: 0, srcEndMs: tlDurationMs, tlStartMs, tlEndMs: tlStartMs + tlDurationMs }
  }
  const rate = clamp(finite(item.playRate, 1) || 1, MIN_PLAY_RATE, MAX_PLAY_RATE)
  const srcStartMs = Math.max(0, finite(item.fromTime, 0))
  const rawSrcEnd = finite(item.toTime, srcStartMs + tlDurationMs * rate)
  const srcAvailableMs = Math.max(0, rawSrcEnd - srcStartMs)
  const consumedMs = Math.min(srcAvailableMs, tlDurationMs * rate)
  return {
    rate,
    srcStartMs,
    srcEndMs: srcStartMs + consumedMs,
    tlStartMs,
    tlEndMs: tlStartMs + consumedMs / rate,
  }
}

/** 时间轴时刻 -> 素材时刻（ms） */
export const toSourceMs = (timing: VideoTiming, timelineMs: number): number =>
  timing.srcStartMs + (timelineMs - timing.tlStartMs) * timing.rate

export interface VideoPlacement {
  identity: boolean
  scaledW: number
  scaledH: number
  crop: { w: number; h: number; x: number; y: number }
  pad: { x: number; y: number }
}

/** 计算视频片段在画布上的位置：缩放后的画面先裁掉画布外的部分，再透明填充回画布大小 */
export function getVideoPlacement(item: IVideoTrackItem, width: number, height: number): VideoPlacement {
  const scale = clamp(finite(item.transform?.scale?.[0], 1), MIN_SCALE, MAX_SCALE)
  const halfSrcW = finite(item.width, width) / 2 || width / 2
  const halfSrcH = finite(item.height, height) / 2 || height / 2
  const offsetX = clamp(finite(item.transform?.translate?.[0], 0) / halfSrcW, -1, 1)
  const offsetY = clamp(finite(item.transform?.translate?.[1], 0) / halfSrcH, -1, 1)

  const scaledW = even(width * scale)
  const scaledH = even(height * scale)
  // 左上角在画布上的坐标；裁剪空间 Y 向上，画布像素 Y 向下
  const left = Math.round((width - scaledW) / 2 + (offsetX * width) / 2)
  const top = Math.round((height - scaledH) / 2 - (offsetY * height) / 2)
  const identity = scaledW === width && scaledH === height && left === 0 && top === 0

  const cropX = Math.max(0, -left)
  const cropY = Math.max(0, -top)
  const cropW = Math.max(2, Math.min(scaledW, width - left) - cropX)
  const cropH = Math.max(2, Math.min(scaledH, height - top) - cropY)
  return {
    identity,
    scaledW,
    scaledH,
    crop: { w: cropW, h: cropH, x: cropX, y: cropY },
    pad: { x: Math.max(0, left), y: Math.max(0, top) },
  }
}

interface VideoChainOptions {
  inputIndex: number
  srcStartMs: number
  srcEndMs: number
  rate: number
  /** 输出 PTS 的时间轴起点；为空表示从 0 开始（转场混合段使用） */
  timelineStartMs: number | null
  fps: number
  width: number
  height: number
  placement: VideoPlacement
  /** 转场两侧需要相同像素格式时强制转为 rgba */
  forceRgba?: boolean
  label: string
}

/** 生成一段视频的滤镜链：裁剪素材区间 -> 变速 -> 对齐时间轴 -> 统一帧率 -> 摆放到画布 */
export function buildVideoChain(o: VideoChainOptions): string {
  const speed = o.rate === 1 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${o.rate.toFixed(4)}`
  const offset = o.timelineStartMs === null ? '' : `+${sec(o.timelineStartMs)}/TB`
  const { placement: p, width: W, height: H } = o
  const place = p.identity
    ? `scale=${W}:${H},setsar=1${o.forceRgba ? ',format=rgba' : ''}`
    : `scale=${p.scaledW}:${p.scaledH},setsar=1,format=rgba,` +
      `crop=${p.crop.w}:${p.crop.h}:${p.crop.x}:${p.crop.y},` +
      `pad=${W}:${H}:${p.pad.x}:${p.pad.y}:color=black@0`
  return (
    `[${o.inputIndex}:v]trim=start=${sec(o.srcStartMs)}:end=${sec(o.srcEndMs)},` +
    `setpts=${speed}${offset},fps=${o.fps},${place}[${o.label}]`
  )
}

/** atempo 单个滤镜只支持 0.5~2，超出范围时串联多个 */
export function buildAtempoChain(rate: number): string[] {
  if (!(rate > 0) || Math.abs(rate - 1) < 1e-4) return []
  const parts: number[] = []
  let rest = rate
  while (rest < 0.5) {
    parts.push(0.5)
    rest /= 0.5
  }
  while (rest > 2) {
    parts.push(2)
    rest /= 2
  }
  parts.push(rest)
  return parts.map((p) => `atempo=${p.toFixed(4)}`)
}

/** 探测素材是否带音轨；探测失败按无音轨处理，避免引用不存在的 [n:a] 导致整次导出失败 */
export function probeHasAudio(source: string): Promise<boolean> {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(source, (err, metadata) => {
      if (err) {
        console.warn('[composite] ffprobe failed, treat as no audio:', source, err.message)
        resolve(false)
        return
      }
      resolve(metadata.streams.some((s) => s.codec_type === 'audio'))
    })
  })
}
