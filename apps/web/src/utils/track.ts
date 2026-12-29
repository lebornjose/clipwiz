import type { ITrack } from '@clipwiz/shared'
import { MATERIAL_TYPE } from '@clipwiz/shared'

interface TimeRange {
  startTime: number
  endTime: number
}

/** 两个 [start, end) 区间是否重叠（首尾相接不算重叠） */
export const isTimeRangeOverlap = (a: TimeRange, b: TimeRange): boolean =>
  a.startTime < b.endTime && b.startTime < a.endTime

/** 轨道在给定时间区间内是否已有素材 */
export const isTrackOccupied = (track: ITrack, range: TimeRange): boolean =>
  (track.children as TimeRange[]).some((child) => isTimeRangeOverlap(child, range))

/**
 * 把素材放进同类型轨道：从上往下找第一条在该时间区间内空闲的轨道；
 * 都被占用（或没有同类型轨道）时新建一条轨道放在最上方。
 */
export const insertItemIntoFreeTrack = (
  tracks: ITrack[],
  trackType: MATERIAL_TYPE,
  item: TimeRange & Record<string, unknown>,
  genTrackId: () => string,
): ITrack[] => {
  const freeTrack = tracks.find((t) => t.trackType === trackType && !isTrackOccupied(t, item))
  if (freeTrack) {
    return tracks.map((t) =>
      t.trackId === freeTrack.trackId ? { ...t, children: [...(t.children as unknown[]), item] } : t,
    ) as ITrack[]
  }
  const newTrack = { trackId: genTrackId(), trackType, hide: false, children: [item] } as unknown as ITrack
  return [newTrack, ...tracks]
}

/** 拆分时两段各自至少保留的时长（ms），避免产生过短的碎片 */
const MIN_SPLIT_PIECE_MS = 40

interface SplittableItem extends TimeRange {
  id: string
  fromTime?: number
  toTime?: number
  playRate?: number
  transitionIn?: unknown
  transitionOut?: unknown
  [key: string]: unknown
}

/**
 * 在 splitTimeMs 处把轨道中的指定片段一分为二。
 * - 带素材内时间（fromTime/toTime）的片段按 playRate 换算源素材切点
 * - 入场转场保留在前段，出场转场保留在后段
 * 切点不在片段内部（或任一段过短）时返回 null。
 */
export const splitTrackItem = (
  tracks: ITrack[],
  trackId: string,
  itemId: string,
  splitTimeMs: number,
  genItemId: () => string,
): ITrack[] | null => {
  const track = tracks.find((t) => t.trackId === trackId)
  const children = (track?.children ?? []) as unknown as SplittableItem[]
  const index = children.findIndex((c) => c.id === itemId)
  if (!track || index < 0) return null

  const item = children[index]
  const t = Math.round(splitTimeMs)
  if (t - item.startTime < MIN_SPLIT_PIECE_MS || item.endTime - t < MIN_SPLIT_PIECE_MS) return null

  // duration 与拖拽/缩放后的约定一致：等于片段在时间轴上的长度
  const head: SplittableItem = { ...item, endTime: t, duration: t - item.startTime, transitionOut: undefined }
  const tail: SplittableItem = {
    ...item,
    id: genItemId(),
    startTime: t,
    duration: item.endTime - t,
    transitionIn: undefined,
  }
  if (typeof item.fromTime === 'number' && typeof item.toTime === 'number') {
    const sourceCut = item.fromTime + (t - item.startTime) * (item.playRate ?? 1)
    head.toTime = sourceCut
    tail.fromTime = sourceCut
  }

  const nextChildren = [...children.slice(0, index), head, tail, ...children.slice(index + 1)]
  return tracks.map((tr) => (tr.trackId === trackId ? { ...tr, children: nextChildren } : tr)) as ITrack[]
}

/** 带声音、支持轨道级静音的轨道类型 */
const SOUND_TRACK_TYPES: string[] = [MATERIAL_TYPE.VIDEO, MATERIAL_TYPE.BGM_AUDIO, MATERIAL_TYPE.SOUND_AUDIO]

interface MutableSoundItem {
  muted?: boolean
  volume?: number
}

export const isSoundTrack = (track: ITrack): boolean => SOUND_TRACK_TYPES.includes(track.trackType)

/** 轨道内所有片段都已静音时视为轨道静音 */
export const isTrackMuted = (track: ITrack): boolean => {
  const children = track.children as MutableSoundItem[]
  return children.length > 0 && children.every((c) => !!c.muted)
}

/** 切换轨道静音：把轨道内全部片段的 muted 设为同一个值 */
export const setTrackMuted = (tracks: ITrack[], trackId: string, muted: boolean): ITrack[] =>
  tracks.map((t) =>
    t.trackId === trackId
      ? { ...t, children: (t.children as MutableSoundItem[]).map((c) => ({ ...c, muted })) }
      : t,
  ) as ITrack[]

/**
 * 播放器 SDK 初始化音视频节点时只读取 volume、不读取 muted，
 * 这里把静音片段的音量置 0 后再交给播放器（不修改原协议）。
 */
export const applyMutedVolume = (tracks: ITrack[]): ITrack[] =>
  tracks.map((t) => {
    if (!isSoundTrack(t)) return t
    const children = t.children as MutableSoundItem[]
    if (!children.some((c) => c.muted)) return t
    return { ...t, children: children.map((c) => (c.muted ? { ...c, volume: 0 } : c)) }
  }) as ITrack[]

export interface SubtitleEntry<T> {
  trackId: string
  item: T
}

/** 汇总所有字幕轨道中的字幕，按开始时间排序（多条字幕轨道合并成一个列表） */
export const collectSubtitles = <T extends TimeRange>(tracks: ITrack[]): SubtitleEntry<T>[] =>
  tracks
    .filter((t) => t.trackType === MATERIAL_TYPE.SUBTITLE)
    .flatMap((t) => (t.children as unknown as T[]).map((item) => ({ trackId: t.trackId, item })))
    .sort((a, b) => a.item.startTime - b.item.startTime)

/**
 * 交给预览播放器前去掉隐藏的轨道和片段（与导出端规则一致）。
 * 播放器 SDK 不读取轨道级 hide，片段级 hide 也只对声音生效，所以在这里统一过滤。
 */
export const removeHiddenTracks = (tracks: ITrack[]): ITrack[] =>
  tracks
    .filter((t) => !t.hide)
    .map((t) => {
      const children = t.children as Array<{ hide?: boolean }>
      return children.some((c) => c.hide) ? ({ ...t, children: children.filter((c) => !c.hide) } as ITrack) : t
    })

interface SourceTimedItem {
  fromTime?: number
  toTime?: number
  playRate?: number
}

/** 拖动左边缘后片段最少保留的素材时长（ms） */
const MIN_TRIM_SOURCE_MS = 40

/**
 * 拖动片段左边缘时同步素材入点：左边缘右移 Δ（时间轴 ms），入点后移 Δ × playRate；
 * 向左拉长时入点不能早于素材开头，此时返回被限制后的时间轴起点。
 * 片段没有素材时间（如花字、贴纸）时返回 null。
 */
export const trimSourceFromLeft = (
  item: SourceTimedItem,
  oldStartMs: number,
  newStartMs: number,
): { fromTime: number; startMs: number } | null => {
  if (typeof item.fromTime !== 'number' || typeof item.toTime !== 'number') return null
  const rate = item.playRate && item.playRate > 0 ? item.playRate : 1
  const maxFrom = Math.max(0, item.toTime - MIN_TRIM_SOURCE_MS)
  const fromTime = Math.min(maxFrom, Math.max(0, item.fromTime + (newStartMs - oldStartMs) * rate))
  return { fromTime, startMs: oldStartMs + (fromTime - item.fromTime) / rate }
}
