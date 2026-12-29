import ffmpeg from 'fluent-ffmpeg'
import path from 'path'
import fs from 'fs'
import { v4 as uuidv4 } from 'uuid'
import { videoQueue } from './queue.js'
import type { Job } from 'bull'
import {
  buildAtempoChain,
  buildVideoChain,
  getVideoPlacement,
  getVideoTiming,
  isImageVideoItem,
  probeHasAudio,
  toSourceMs,
} from './compositeVideo.js'
import { buildLutFilter, resolveLutFile } from './compositeFilter.js'
import {
  ITrackInfo, MATERIAL_TYPE,
  IVideoTrackItem, IAudioTrackItem, IPhotoTrackItem, IFilterTrackItem,
  resolveTransitionBetweenItems,
} from '@clipwiz/shared'

// Map effectId → internal effect type used by buildAlphaExpr
const EFFECT_TYPE_MAP: Record<string, string> = {
  CROSSFADE:       'fade',
  DREAMFADE:       'fade',
  HORIZONTAL_WIPE: 'wipeleft',
  VERTICAL_WIPE:   'wipeup',
  STAR_WIPE:       'radial',
  STATIC_DISSOLVE: 'dissolve',
  RANDOM_DISSOLVE: 'dissolve',
}

function getEffectType(effectId?: string): string {
  return (effectId && EFFECT_TYPE_MAP[effectId.toUpperCase()]) ?? 'fade'
}

/**
 * Build a `blend=all_expr` string for the transition between two clips.
 *
 * The blend filter takes two inputs:
 *   Input 1 (A) = outgoing clip  (trim to exactly transitionDur, PTS from 0)
 *   Input 2 (B) = incoming clip  (trim to exactly transitionDur, PTS from 0)
 *
 * `progress` is a 0→1 FFmpeg expression.  In blend, T = PTS of first input in seconds.
 * When both inputs are trimmed to [0, transitionDur], progress = T / transitionDur.
 *
 * Corresponds to VideoContext GLSL (A = u_image_a = outgoing, B = u_image_b = incoming):
 *  fade     → crossfade:   result = A*(1-p)+B*p               (CROSSFADE / DREAMFADE)
 *  wipeleft → horizontal wipe, incoming reveals left→right     (HORIZONTAL_WIPE)
 *  wipeup   → vertical wipe, incoming reveals top→bottom       (VERTICAL_WIPE)
 *  radial   → 8-blade star wipe, exact GLSL triangle port      (STAR_WIPE)
 *  dissolve → static noise dissolve matching VideoContext hash  (STATIC/RANDOM_DISSOLVE)
 */
function buildBlendExpr(effectType: string, progress: string): string {
  switch (effectType) {
    case 'wipeleft':
      // GLSL: if(texCoord.x > mix) show A (outgoing) else show B (incoming)
      return `if(lt(X/W,${progress}),B,A)`
    case 'wiperight':
      return `if(gt(X/W,1-${progress}),B,A)`
    case 'wipeup':
      // GLSL: if(texCoord.y > mix) show A else show B
      return `if(lt(Y/H,${progress}),B,A)`
    case 'wipedown':
      return `if(gt(Y/H,1-${progress}),B,A)`
    case 'radial': {
      // 8-blade star wipe — direct translation of the VideoContext STAR_WIPE GLSL shader.
      //
      // GLSL: 8 isosceles triangles at 45° intervals, rotating around the frame centre.
      // Each triangle (blade i) has vertices (relative to centre, scale = mix):
      //   p0 = (0, +0.5m)   p1 = (0, -0.5m)   p2 = (2m, 0)
      //
      // Pixel (dx,dy) is inside blade i if (after rotating by −α_i):
      //   rx = dx·cos(α_i) + dy·sin(α_i)
      //   ry = −dx·sin(α_i) + dy·cos(α_i)
      //   rx > 0  AND  p > rx/2 + 2·|ry|
      // (derived from the GLSL sign()/pointInTriangle() cross-product test)
      //
      // Special cases (from GLSL): p < 0.01 → show outgoing (A), p > 0.99 → show incoming (B)
      const dx = '(X/W-0.5)'
      const dy = '(Y/H-0.5)'
      const p = progress
      // cos(π/4)/2 ≈ 0.3536,  2·sin(π/4) ≈ 1.4142
      const blades = [
        // i=0  α=0      cos=1,      sin=0
        `gt(${dx},0)*gt(${p},${dx}/2+2*abs(${dy}))`,
        // i=1  α=π/4    cos=0.7071, sin=0.7071
        `gt(${dx}+${dy},0)*gt(${p},(${dx}+${dy})*0.3536+1.4142*abs(${dy}-${dx}))`,
        // i=2  α=π/2    cos=0,      sin=1
        `gt(${dy},0)*gt(${p},${dy}/2+2*abs(${dx}))`,
        // i=3  α=3π/4   cos=-0.7071,sin=0.7071
        `gt(${dy}-${dx},0)*gt(${p},(${dy}-${dx})*0.3536+1.4142*abs(${dy}+${dx}))`,
        // i=4  α=π      cos=-1,     sin=0
        `gt(-(${dx}),0)*gt(${p},-(${dx})/2+2*abs(${dy}))`,
        // i=5  α=5π/4   cos=-0.7071,sin=-0.7071
        `gt(-(${dx}+${dy}),0)*gt(${p},-(${dx}+${dy})*0.3536+1.4142*abs(${dx}-${dy}))`,
        // i=6  α=3π/2   cos=0,      sin=-1
        `gt(-(${dy}),0)*gt(${p},-(${dy})/2+2*abs(${dx}))`,
        // i=7  α=7π/4   cos=0.7071, sin=-0.7071
        `gt(${dx}-${dy},0)*gt(${p},(${dx}-${dy})*0.3536+1.4142*abs(${dx}+${dy}))`,
      ]
      return `if(gt(${p},0.99),B,if(lt(${p},0.01),A,if(gt(${blades.join('+')},0),B,A)))`
    }
    case 'dissolve':
      // Matches VideoContext RANDOM_DISSOLVE rand() hash shader
      return `if(lte(frac(sin(X/W*12.9898+Y/H*78.233)*43758.5453),${progress}),B,A)`
    case 'fade':
    default:
      // CROSSFADE GLSL: color_a*(1-mix) + color_b*mix
      return `A*(1-${progress})+B*${progress}`
  }
}

const uploadDir = process.env.UPLOAD_DIR || './uploads'
const outputDir = path.join(uploadDir, 'output')

// 确保输出目录存在
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir, { recursive: true })
}

// 设置 FFmpeg 路径
if (process.env.FFMPEG_PATH) {
  ffmpeg.setFfmpegPath(process.env.FFMPEG_PATH)
}
if (process.env.FFPROBE_PATH) {
  ffmpeg.setFfprobePath(process.env.FFPROBE_PATH)
}

export interface VideoInfo {
  duration: number
  width: number
  height: number
  format: string
  bitrate: number
}

class VideoProcessor {
  // 获取视频信息
  async getVideoInfo(fileId: string): Promise<VideoInfo> {
    return new Promise((resolve, reject) => {
      const inputPath = this.getFilePath(fileId)

      ffmpeg.ffprobe(inputPath, (err, metadata) => {
        if (err) {
          return reject(err)
        }

        const videoStream = metadata.streams.find(s => s.codec_type === 'video')

        if (!videoStream) {
          return reject(new Error('视频流未找到'))
        }

        resolve({
          duration: metadata.format.duration || 0,
          width: videoStream.width || 0,
          height: videoStream.height || 0,
          format: metadata.format.format_name || '',
          bitrate: metadata.format.bit_rate || 0
        })
      })
    })
  }

  // 裁剪视频
  async trimVideo(fileId: string, startTime: number, endTime: number) {
    const job = await videoQueue.add({
      operation: 'trim',
      fileId,
      startTime,
      endTime
    })
    return job
  }

  // 合并视频
  async mergeVideos(fileIds: string[]) {
    const job = await videoQueue.add({
      operation: 'merge',
      fileIds
    })
    return job
  }

  // 添加水印
  async addWatermark(fileId: string, text: string, position = 'topright') {
    const job = await videoQueue.add({
      operation: 'watermark',
      fileId,
      text,
      position
    })
    return job
  }

  // 视频转码
  async transcodeVideo(fileId: string, format: string, resolution?: string) {
    const job = await videoQueue.add({
      operation: 'transcode',
      fileId,
      format,
      resolution
    })
    return job
  }

  private getFilePath(fileId: string): string {
    // 尝试找到匹配的文件
    const files = fs.readdirSync(uploadDir)
    const file = files.find(f => f.startsWith(fileId))

    if (!file) {
      throw new Error(`文件不存在: ${fileId}`)
    }

    return path.join(uploadDir, file)
  }

  private getOutputPath(extension: string): string {
    return path.join(outputDir, `${uuidv4()}.${extension}`)
  }
}

// 处理视频任务
export async function processVideoJob(job: Job): Promise<any> {
  const { operation } = job.data
  const processor = new VideoProcessor()
  console.log('33', operation);
  switch (operation) {
    case 'trim':
      return await processTrim(job, processor)
    case 'merge':
      return await processMerge(job, processor)
    case 'watermark':
      return await processWatermark(job, processor)
    case 'transcode':
      return await processTranscode(job, processor)
    case 'composite': // 合成视频
      return await processComposite(job, processor)
    default:
      throw new Error(`未知操作: ${operation}`)
  }
}

// 裁剪视频处理
async function processTrim(job: Job, processor: VideoProcessor): Promise<any> {
  const { fileId, startTime, endTime } = job.data
  const inputPath = processor['getFilePath'](fileId)
  const outputPath = processor['getOutputPath']('mp4')

  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .setStartTime(startTime)
      .setDuration(endTime - startTime)
      .output(outputPath)
      .on('progress', (progress) => {
        const percent = Math.round(progress.percent || 0)
        job.progress(percent)
      })
      .on('end', () => {
        resolve({
          outputPath,
          url: `/uploads/output/${path.basename(outputPath)}`
        })
      })
      .on('error', (err) => {
        reject(err)
      })
      .run()
  })
}

// 合并视频处理
async function processMerge(job: Job, processor: VideoProcessor): Promise<any> {
  const { fileIds } = job.data
  const outputPath = processor['getOutputPath']('mp4')

  // 创建临时文件列表
  const listPath = path.join(uploadDir, `${uuidv4()}.txt`)
  const fileList = fileIds.map((id: string) => {
    const filePath = processor['getFilePath'](id)
    return `file '${filePath}'`
  }).join('\n')

  fs.writeFileSync(listPath, fileList)

  return new Promise((resolve, reject) => {
    ffmpeg()
      .input(listPath)
      .inputOptions(['-f concat', '-safe 0'])
      .outputOptions('-c copy')
      .output(outputPath)
      .on('progress', (progress) => {
        const percent = Math.round(progress.percent || 0)
        job.progress(percent)
      })
      .on('end', () => {
        // 清理临时文件
        fs.unlinkSync(listPath)
        resolve({
          outputPath,
          url: `/uploads/output/${path.basename(outputPath)}`
        })
      })
      .on('error', (err) => {
        // 清理临时文件
        if (fs.existsSync(listPath)) {
          fs.unlinkSync(listPath)
        }
        reject(err)
      })
      .run()
  })
}

// 添加水印处理
async function processWatermark(job: Job, processor: VideoProcessor): Promise<any> {
  const { fileId, text, position } = job.data
  const inputPath = processor['getFilePath'](fileId)
  const outputPath = processor['getOutputPath']('mp4')

  // 根据位置设置水印坐标
  const positions: Record<string, string> = {
    topleft: '10:10',
    topright: 'W-tw-10:10',
    bottomleft: '10:H-th-10',
    bottomright: 'W-tw-10:H-th-10'
  }

  const drawtext = `drawtext=text='${text}':fontsize=24:fontcolor=white:x=${positions[position] || positions.topright}`

  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .videoFilters(drawtext)
      .output(outputPath)
      .on('progress', (progress) => {
        const percent = Math.round(progress.percent || 0)
        job.progress(percent)
      })
      .on('end', () => {
        resolve({
          outputPath,
          url: `/uploads/output/${path.basename(outputPath)}`
        })
      })
      .on('error', (err) => {
        reject(err)
      })
      .run()
  })
}

// 转码处理
async function processTranscode(job: Job, processor: VideoProcessor): Promise<any> {
  const { fileId, format, resolution } = job.data
  const inputPath = processor['getFilePath'](fileId)
  const outputPath = processor['getOutputPath'](format)

  let command = ffmpeg(inputPath)

  if (resolution) {
    command = command.size(resolution)
  }

  return new Promise((resolve, reject) => {
    command
      .output(outputPath)
      .on('progress', (progress) => {
        const percent = Math.round(progress.percent || 0)
        job.progress(percent)
      })
      .on('end', () => {
        resolve({
          outputPath,
          url: `/uploads/output/${path.basename(outputPath)}`
        })
      })
      .on('error', (err) => {
        reject(err)
      })
      .run()
  })
}

// 合成视频处理
async function processComposite(job: Job, processor: VideoProcessor): Promise<any> {
  const { trackInfo } = job.data
  if (!trackInfo) {
    throw new Error('缺少 trackInfo，无法执行合成')
  }
  const outputPath = processor['getOutputPath']('mp4')

  // 生成FFmpeg命令
  const command = await generateCompositeCommand(trackInfo, outputPath)
  return new Promise((resolve, reject) => {
    command
      .on('progress', (progress) => {
        const percent = Math.round(progress.percent || 0)
        job.progress(percent)
      })
      .on('end', () => {
        resolve({
          outputPath,
          url: `/uploads/output/${path.basename(outputPath)}`
        })
      })
      .on('error', (err) => {
        reject(err)
      })
      .run()
  })
}


interface AudioSlot {
  sourceUrl: string
  startMs: number  // 在时间轴上的起始位置（ms）
  timelineDurationMs: number // 在时间轴上的持续时长（ms）
  fromMs: number   // 在源音频中的裁剪起点（ms）
  toMs: number     // 在源音频中的裁剪终点（ms）
  playRate: number // 播放倍率
  repeat: boolean  // 是否需要循环补齐
  volume: number   // 音量 0-1
  fadeIn: number   // 淡入时长（ms）
  fadeOut: number  // 淡出时长（ms）
  /** 复用已有输入（视频原声直接取视频输入的音轨）；为空时单独添加音频输入 */
  inputIndex?: number
}

function msToSec(ms: number): string {
  return (ms / 1000).toFixed(3)
}

function itemInputIdx(item: IVideoTrackItem, map: Map<string, number>): number {
  const idx = map.get(item.id)
  if (idx === undefined) throw new Error(`Video item ${item.id} not found in input map`)
  return idx
}

function photoInputNeedsLoop(url: string): boolean {
  // 静态图片需要循环输入到整段时长；gif/webp/视频容器可直接按原时间线裁剪
  return /\.(png|jpe?g|bmp|tiff?|webp)(\?.*)?$/i.test(url)
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

type IPagMattePhotoTrackItem = IPhotoTrackItem & {
  colorUrl?: string
  alphaUrl?: string
}

function isPagMattePhoto(item: IPhotoTrackItem): item is IPagMattePhotoTrackItem {
  const desc = String(item?.desc || '')
  const format = String((item as any)?.format || '')
  return desc.startsWith('pag-matte-') || format === 'pagMatte' || !!(item as IPagMattePhotoTrackItem).alphaUrl
}

// 与预览端 packages/videoPlayer 的 filter.ts 保持一致：
// 有 cubeUrl 的滤镜按 3D LUT 调色；旧数据没有 cubeUrl 时映射到 VideoContext 的 MONOCHROME
// （inputMix 默认 [0.4, 0.6, 0.2]，outputMix 默认 [1, 1, 1]；shader: mono = r*0.4 + g*0.6 + b*0.2）
const MONOCHROME_INPUT_MIX = [0.4, 0.6, 0.2] as const

interface FilterSlot {
  startSec: number
  endSec: number
  cubeUrl?: string
}

function normalizeFilterSlots(trackInfo: ITrackInfo, durationMs: number): FilterSlot[] {
  const slots: FilterSlot[] = []
  trackInfo.tracks
    .filter((track) => track.trackType === MATERIAL_TYPE.FILTER && !track.hide)
    .forEach((track) => {
      ;(track.children as IFilterTrackItem[]).forEach((item) => {
        if (item.hide) return
        const startMs = Math.max(0, toFiniteNumber(item.startTime, 0))
        const endMs = Math.min(durationMs, toFiniteNumber(item.endTime, startMs))
        if (endMs <= startMs) return
        slots.push({ startSec: startMs / 1000, endSec: endMs / 1000, cubeUrl: item.cubeUrl })
      })
    })
  return slots.sort((a, b) => a.startSec - b.startSec)
}

function buildMonochromeFilter(slot: FilterSlot): string {
  const [r, g, b] = MONOCHROME_INPUT_MIX
  const row = (prefix: 'r' | 'g' | 'b') => `${prefix}r=${r}:${prefix}g=${g}:${prefix}b=${b}`
  // 预览区间为 [start, end)；colorchannelmixer 仅支持 RGB 像素格式，前后显式转换
  return (
    `format=rgb24,colorchannelmixer=${row('r')}:${row('g')}:${row('b')}:` +
    `enable='gte(t,${slot.startSec.toFixed(3)})*lt(t,${slot.endSec.toFixed(3)})',format=yuv420p`
  )
}

function normalizeInputSource(source: string): string {
  if (!source) return source

  // 前端可能传入 /uploads/xxx，服务端直接映射到本地文件，避免走 HTTP 拉取到错误内容
  if (source.startsWith('/uploads/')) {
    const rel = source.replace(/^\/uploads\//, '')
    return path.resolve(uploadDir, rel)
  }
  if (source.startsWith('uploads/')) {
    const rel = source.replace(/^uploads\//, '')
    return path.resolve(uploadDir, rel)
  }

  return source
}

function normalizeAudioSlots(trackInfo: ITrackInfo): AudioSlot[] {
  const slots: AudioSlot[] = []
  const audioTrackTypes = [MATERIAL_TYPE.BGM_AUDIO, MATERIAL_TYPE.SOUND_AUDIO, MATERIAL_TYPE.ORAL_AUDIO]
  const audioTracks = trackInfo.tracks.filter(
    (track) => audioTrackTypes.includes(track.trackType as any) && !track.hide
  )

  audioTracks.forEach((track) => {
    track.children.forEach((item) => {
      const audioItem = item as IAudioTrackItem
      const volume = audioItem.volume ?? 1
      if (audioItem.muted || audioItem.hide || !audioItem.url || volume <= 0) return

      // 与预览一致：VideoContext 倍率上限为 4；atempo 超出 0.5~2 时由 buildAtempoChain 串联
      const playRate = Math.max(0.1, Math.min(4, audioItem.playRate ?? 1))
      const startMs = Math.max(0, audioItem.startTime)
      const endMs = Math.max(startMs, audioItem.endTime)
      const fromMs = Math.max(0, audioItem.fromTime ?? 0)
      const timelineDurationMs = endMs - startMs
      const sourceDurationMs = Math.max(1, (audioItem.toTime ?? (fromMs + timelineDurationMs)) - fromMs)
      const fadeMax = Math.floor(timelineDurationMs / 2)
      const outputDurationAfterRate = sourceDurationMs / playRate
      const repeat = outputDurationAfterRate < timelineDurationMs

      if (timelineDurationMs <= 0) return

      slots.push({
        sourceUrl: audioItem.url,
        startMs,
        timelineDurationMs,
        fromMs,
        toMs: fromMs + sourceDurationMs,
        playRate,
        repeat,
        volume,
        fadeIn: Math.min(audioItem.fadeIn ?? 0, fadeMax),
        fadeOut: Math.min(audioItem.fadeOut ?? 0, fadeMax),
      })
    })
  })

  return slots
}

/**
 * 视频原声：与预览一致，按片段音量播放（未设置时为 1），静音/隐藏的片段不出声。
 * 只为探测到音轨的素材生成，避免引用不存在的 [n:a]。
 */
function buildVideoAudioSlots(
  videoItems: IVideoTrackItem[],
  itemToInputIdx: Map<string, number>,
  hasAudio: Map<string, boolean>,
): AudioSlot[] {
  return videoItems.flatMap((item) => {
    const volume = item.volume ?? 1
    if (isImageVideoItem(item) || item.muted || volume <= 0 || !hasAudio.get(item.id)) return []
    const timing = getVideoTiming(item)
    const timelineDurationMs = timing.tlEndMs - timing.tlStartMs
    if (timelineDurationMs <= 0) return []
    return [{
      sourceUrl: item.url!,
      startMs: timing.tlStartMs,
      timelineDurationMs,
      fromMs: timing.srcStartMs,
      toMs: timing.srcEndMs,
      playRate: timing.rate,
      repeat: false,
      volume,
      fadeIn: 0,
      fadeOut: 0,
      inputIndex: itemInputIdx(item, itemToInputIdx),
    }]
  })
}

interface VideoSegment {
  label: string
  startMs: number
  /** 叠放层级：越大越在上层（按轨道顺序，与预览的 zIndex 规则一致） */
  layer: number
}

interface CanvasSpec {
  width: number
  height: number
  fps: number
}

interface TransitionWindow {
  startMs: number
  endMs: number
  effectId?: string
}

/** 相邻片段间的转场窗口，与预览一致：从后一段的 startTime 到前一段的 endTime */
function getTransitionWindow(prev: IVideoTrackItem, next: IVideoTrackItem): TransitionWindow | null {
  const resolved = resolveTransitionBetweenItems(prev, next)
  if (!resolved) return null
  const startMs = getVideoTiming(next).tlStartMs
  const endMs = Math.min(prev.endTime, getVideoTiming(prev).tlEndMs, getVideoTiming(next).tlEndMs)
  if (endMs <= startMs) return null
  return { startMs, endMs, effectId: resolved.transition.effectId }
}

/**
 * 生成所有视频轨道的画面段：
 * 每个片段去掉两侧转场窗口后作为普通段输出，转场窗口内用 blend 混合前后两段。
 * 片段的变速、素材区间、缩放与位移都按预览端规则计算（见 compositeVideo.ts）。
 */
function buildVideoSegments(
  videoTracks: ITrackInfo['tracks'],
  itemToInputIdx: Map<string, number>,
  filters: string[],
  canvas: CanvasSpec,
): VideoSegment[] {
  const segments: VideoSegment[] = []
  let seq = 0
  const chain = (item: IVideoTrackItem, fromTlMs: number, toTlMs: number, tlOffset: boolean, forceRgba = false) => {
    const timing = getVideoTiming(item)
    const label = `v${seq++}`
    filters.push(buildVideoChain({
      inputIndex: itemInputIdx(item, itemToInputIdx),
      srcStartMs: toSourceMs(timing, fromTlMs),
      srcEndMs: toSourceMs(timing, toTlMs),
      rate: timing.rate,
      timelineStartMs: tlOffset ? fromTlMs : null,
      ...canvas,
      placement: getVideoPlacement(item, canvas.width, canvas.height),
      forceRgba,
      label,
    }))
    return label
  }

  // 预览端反转轨道后依次分配递增 zIndex：数组最后一条视频轨道在最下层
  ;[...videoTracks].reverse().forEach((track, layer) => {
    const items = (track.children as IVideoTrackItem[])
      .filter((item) => !item.hide && !!item.url)
      .sort((a, b) => a.startTime - b.startTime)
    const windows = items.map((item, i) => (i + 1 < items.length ? getTransitionWindow(item, items[i + 1]) : null))

    items.forEach((item, i) => {
      const timing = getVideoTiming(item)
      const normalStart = windows[i - 1]?.endMs ?? timing.tlStartMs
      const normalEnd = windows[i]?.startMs ?? timing.tlEndMs
      if (normalEnd - normalStart > 1) {
        segments.push({ label: chain(item, normalStart, normalEnd, true), startMs: normalStart, layer })
      }

      const win = windows[i]
      if (!win) return
      const next = items[i + 1]
      const { width, height } = canvas
      const rgba = !getVideoPlacement(item, width, height).identity || !getVideoPlacement(next, width, height).identity
      const a = chain(item, win.startMs, win.endMs, false, rgba)
      const b = chain(next, win.startMs, win.endMs, false, rgba)
      const durSec = ((win.endMs - win.startMs) / 1000).toFixed(3)
      // blend 中 T 为第一路输入的 PTS（从 0 开始），progress = T / 转场时长
      const blendExpr = buildBlendExpr(getEffectType(win.effectId), `min(1,max(0,T/${durSec}))`)
      const label = `vt${seq++}`
      filters.push(`[${a}][${b}]blend=all_expr='${blendExpr}',setpts=PTS+${msToSec(win.startMs)}/TB[${label}]`)
      segments.push({ label, startMs: win.startMs, layer })
    })
  })
  return segments
}

// 生成合成命令
async function generateCompositeCommand(trackInfo: ITrackInfo, outputPath: string): Promise<ffmpeg.FfmpegCommand> {
  const width = Math.max(2, Math.floor(trackInfo.width || 1280))
  const height = Math.max(2, Math.floor(trackInfo.height || 720))
  const durationMs = Math.max(1, Math.floor(trackInfo.duration || 10000))
  const durationSec = msToSec(durationMs)
  const fps = Math.max(1, Math.floor(trackInfo.fps || 25))
  const photoTracks = trackInfo.tracks.filter(
    (t) => t.trackType === MATERIAL_TYPE.PHOTO && !t.hide
  )
  // 叠放顺序与预览一致：轨道数组越靠前（时间轴界面越靠上）越在上层，同一轨道内后面的片段在上
  const photoItems: IPhotoTrackItem[] = []
  ;[...photoTracks].reverse().forEach((track) => {
    const items = (track.children as IPhotoTrackItem[]).filter((item) => !item.hide && !!item.url)
    photoItems.push(...items)
  })

  // Collect all video items per track (preserving track adjacency for transition detection)
  const videoTracks = trackInfo.tracks.filter(
    (t) => t.trackType === MATERIAL_TYPE.VIDEO && !t.hide
  )
  const allVideoItems: IVideoTrackItem[] = []
  videoTracks.forEach((track) => {
    const items = (track.children as IVideoTrackItem[]).filter((item) => !item.hide && !!item.url)
    allVideoItems.push(...items)
  })

  if (allVideoItems.length === 0) {
    throw new Error('当前未找到可导出的有效视频轨道片段')
  }

  // Build ffmpeg command: all video inputs first, then audio inputs
  let command = ffmpeg()
  allVideoItems.forEach((item) => {
    command = command.input(normalizeInputSource(item.url!))
    // 视频轨道里的图片需要循环输入，才能铺满片段时长
    if (isImageVideoItem(item)) command = command.inputOptions(['-loop 1'])
  })
  // Map each item to its ffmpeg input index
  const itemToInputIdx = new Map(allVideoItems.map((item, i) => [item.id, i]))
  const hasAudioEntries = await Promise.all(
    allVideoItems.map(async (item) => [
      item.id,
      !isImageVideoItem(item) && await probeHasAudio(normalizeInputSource(item.url!)),
    ] as const),
  )
  const audioSlots = [
    ...buildVideoAudioSlots(allVideoItems, itemToInputIdx, new Map(hasAudioEntries)),
    ...normalizeAudioSlots(trackInfo),
  ]
  const photoInputMap = new Map<IPhotoTrackItem, { colorIdx: number; alphaIdx?: number }>()
  let nextInputIdx = allVideoItems.length
  photoItems.forEach((item) => {
    if (isPagMattePhoto(item)) {
      const colorUrl = item.colorUrl || item.url
      const alphaUrl = item.alphaUrl
      if (!colorUrl || !alphaUrl) {
        throw new Error(`PAG matte item ${item.id} 缺少 colorUrl 或 alphaUrl`)
      }
      command = command.input(normalizeInputSource(colorUrl))
      const colorIdx = nextInputIdx++
      command = command.input(normalizeInputSource(alphaUrl))
      const alphaIdx = nextInputIdx++
      photoInputMap.set(item, { colorIdx, alphaIdx })
    } else {
      const normalizedUrl = normalizeInputSource(item.url!)
      command = command.input(normalizedUrl)
      if (photoInputNeedsLoop(normalizedUrl)) {
        command = command.inputOptions(['-loop 1'])
      }
      photoInputMap.set(item, { colorIdx: nextInputIdx++ })
    }
  })
  audioSlots.forEach((slot) => {
    if (slot.inputIndex !== undefined) return
    command = command.input(normalizeInputSource(slot.sourceUrl))
    slot.inputIndex = nextInputIdx++
  })

  const filters: string[] = []
  filters.push(`color=c=black:s=${width}x${height}:d=${durationSec}[base]`)

  const overlaySegments = buildVideoSegments(videoTracks, itemToInputIdx, filters, { width, height, fps })

  // Sort segments by timeline start, then build the overlay chain.
  // 每段都已摆放成画布大小；带缩放/位移的段为 rgba，画布外区域透明，下层可见
  overlaySegments.sort((a, b) => a.layer - b.layer || a.startMs - b.startMs)
  let currentVideoLabel = '[base]'
  overlaySegments.forEach(({ label }, index) => {
    const nextLabel = index === overlaySegments.length - 1 ? '[vout]' : `[vo${index}]`
    filters.push(`${currentVideoLabel}[${label}]overlay=eof_action=pass:shortest=0${nextLabel}`)
    currentVideoLabel = nextLabel
  })

  // 处理滤镜轨道：只作用于视频层，在贴图/字幕/花字叠加之前应用（与预览一致，预览只给 VIDEO 节点加滤镜）
  const filterSlots = normalizeFilterSlots(trackInfo, durationMs)
  const lutFiles = await Promise.all(filterSlots.map((slot) => (slot.cubeUrl ? resolveLutFile(slot.cubeUrl) : null)))
  filterSlots.forEach((slot, idx) => {
    const nextLabel = `[vf${idx}]`
    const lutFile = lutFiles[idx]
    const chain = lutFile ? buildLutFilter(lutFile, slot.startSec, slot.endSec) : buildMonochromeFilter(slot)
    filters.push(`${currentVideoLabel}${chain}${nextLabel}`)
    currentVideoLabel = nextLabel
  })

  // 处理贴图轨道（始终覆盖在视频层之上）
  // 支持开始/结束时间、缩放、位移。位移坐标系与前端一致：中心为(0,0)。
  photoItems
    .forEach((item, idx) => {
      const inputInfo = photoInputMap.get(item)
      if (!inputInfo) return
      const itemStart = toFiniteNumber(item.startTime, 0)
      const itemEnd = toFiniteNumber(item.endTime, itemStart)
      const startSec = Math.max(0, itemStart / 1000)
      const endSec = Math.min(durationMs, Math.max(itemStart, itemEnd)) / 1000
      if (endSec <= startSec) return

      const rawScaleX = toFiniteNumber(item.transform?.scale?.[0], 1)
      const rawScaleY = toFiniteNumber(item.transform?.scale?.[1], rawScaleX)
      const scaleX = Math.max(0.01, rawScaleX)
      const scaleY = Math.max(0.01, rawScaleY)
      const translateX = toFiniteNumber(item.transform?.translate?.[0], 0)
      const translateY = toFiniteNumber(item.transform?.translate?.[1], 0)

      // Keep export behavior consistent with web preview:
      // VideoContext applies transform on a full-canvas quad, not on sticker's own bbox.
      // So photo base size must be timeline canvas size.
      const baseW = width
      const baseH = height
      const outW = Math.max(2, Math.round(baseW * scaleX))
      const outH = Math.max(2, Math.round(baseH * scaleY))

      const x = Math.round((width - outW) / 2 + translateX)
      // Web preview uses a centered coordinate system where positive Y moves upward.
      // FFmpeg overlay uses top-left origin where positive Y moves downward, so invert it.
      const y = Math.round((height - outH) / 2 - translateY)

      console.log('[composite][photo-debug]', {
        id: item.id,
        materialId: item.materialId,
        startTime: itemStart,
        endTime: itemEnd,
        sourceUrl: item.url,
        colorUrl: (item as IPagMattePhotoTrackItem).colorUrl,
        alphaUrl: (item as IPagMattePhotoTrackItem).alphaUrl,
        sourceWidth: item.width,
        sourceHeight: item.height,
        scaleX,
        scaleY,
        translateX,
        translateY,
        outW,
        outH,
        x,
        y,
      })

      const pv = `pv${idx}`
      const pt = `pt${idx}`
      const nextLabel = `[po${idx}]`

      if (isPagMattePhoto(item)) {
        if (inputInfo.alphaIdx === undefined) return
        const pc = `pc${idx}`
        const pa = `pa${idx}`
        filters.push(
          `[${inputInfo.colorIdx}:v]scale=${baseW}:${baseH}:force_original_aspect_ratio=decrease:flags=lanczos,` +
          `pad=${baseW}:${baseH}:(ow-iw)/2:(oh-ih)/2:color=black,` +
          `format=rgb24[${pc}]`
        )
        filters.push(
          `[${inputInfo.alphaIdx}:v]scale=${baseW}:${baseH}:force_original_aspect_ratio=decrease:flags=lanczos,` +
          `pad=${baseW}:${baseH}:(ow-iw)/2:(oh-ih)/2:color=black,` +
          `format=gray[${pa}]`
        )
        filters.push(`[${pc}][${pa}]alphamerge,format=rgba,scale=${outW}:${outH}:flags=lanczos[${pv}]`)
      } else {
        filters.push(
          `[${inputInfo.colorIdx}:v]scale=${baseW}:${baseH}:force_original_aspect_ratio=decrease:flags=lanczos,` +
          `pad=${baseW}:${baseH}:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba,` +
          `scale=${outW}:${outH}:flags=lanczos[${pv}]`
        )
      }
      // 使用 trim + setpts 显式对齐到时间轴，避免仅靠 overlay enable 带来的提前显示问题
      filters.push(
        `[${pv}]trim=start=0:end=${(endSec - startSec).toFixed(3)},` +
        `setpts=PTS-STARTPTS+${startSec.toFixed(3)}/TB[${pt}]`
      )
      filters.push(
        `${currentVideoLabel}[${pt}]overlay=x=${x}:y=${y}:eof_action=pass:shortest=0${nextLabel}`
      )
      currentVideoLabel = nextLabel
    })

  const finalVideoLabel = currentVideoLabel

  // 处理音频：视频原声 + 音乐/音效轨道
  const audioOutLabels: string[] = []

  audioSlots.forEach((slot, i) => {
    const inputIndex = slot.inputIndex!
    const label = `a${i}`
    const timelineDurationSec = (slot.timelineDurationMs / 1000)
    const segDurationSec = timelineDurationSec.toFixed(3)

    let filterChain = `[${inputIndex}:a]atrim=start=${msToSec(slot.fromMs)}:end=${msToSec(slot.toMs)}`

    buildAtempoChain(slot.playRate).forEach((tempo) => { filterChain += `,${tempo}` })

    if (slot.repeat) {
      filterChain += `,aloop=loop=-1:size=2147483647`
    }

    filterChain += `,asetpts=PTS-STARTPTS`

    if (slot.volume !== 1) {
      filterChain += `,volume=${slot.volume}`
    }
    if (slot.fadeIn > 0) {
      filterChain += `,afade=t=in:st=0:d=${msToSec(slot.fadeIn)}`
    }
    if (slot.fadeOut > 0) {
      const fadeStart = Math.max(0, parseFloat(segDurationSec) - slot.fadeOut / 1000).toFixed(3)
      filterChain += `,afade=t=out:st=${fadeStart}:d=${msToSec(slot.fadeOut)}`
    }

    // 固定输出到时间轴区间长度，再延迟到 startMs
    filterChain += `,atrim=end=${segDurationSec},adelay=${slot.startMs}|${slot.startMs}[${label}]`

    filters.push(filterChain)
    audioOutLabels.push(`[${label}]`)
  })

  // 混音
  let hasAudio = false
  if (audioOutLabels.length === 1) {
    // 只有一路音频，直接重命名标签
    filters[filters.length - 1] = filters[filters.length - 1].replace(`[a0]`, '[aout]')
    audioOutLabels[0] = '[aout]'
    hasAudio = true
  } else if (audioOutLabels.length > 1) {
    filters.push(`${audioOutLabels.join('')}amix=inputs=${audioOutLabels.length}:duration=longest:normalize=0[aout]`)
    hasAudio = true
  }

  const outputOptions = [
    '-map', finalVideoLabel,
    ...(hasAudio ? ['-map', '[aout]'] : []),
    '-t', durationSec,
    '-r', `${fps}`,
    '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '23',
    '-movflags', '+faststart',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : ['-an'])
  ]

  command = command.complexFilter(filters).output(outputPath).outputOptions(outputOptions)

  const filterStr = filters.join(';\n  ')
  console.log('[composite] complex filter:\n  ' + filterStr)

  command.on('start', (commandLine) => {
    console.log('[composite] ffmpeg command:', commandLine)
  })
  command.on('stderr', (line: string) => {
    // Only log actual errors, not the normal progress lines
    if (/Error|Invalid|Cannot|No such|failed|undefined/i.test(line)) {
      console.error('[composite] ffmpeg stderr:', line)
    }
  })

  return command
}

export const videoProcessor = new VideoProcessor()
