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
