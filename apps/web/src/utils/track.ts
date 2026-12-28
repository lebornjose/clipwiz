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
