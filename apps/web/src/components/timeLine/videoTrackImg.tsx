import { ColumnWidthOutlined } from '@ant-design/icons';
import { MATERIAL_TYPE } from '@clipwiz/shared';
import { TimelineVideoActionData } from './convert';
import { CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
interface VideoTrackImgProps {
  videoTrackItem: TimelineVideoActionData | null;
  selectedTransitionKey?: string | null;
  onTransitionClick?: (key: string, e: React.MouseEvent) => void;
  // 时间轴每秒对应的像素宽度（随缩放变化）
  pixelsPerSecond?: number;
}
const getTransitionBadge = (videoTrackItem: TimelineVideoActionData | null) => {
  const transitionMeta = videoTrackItem?._transitionMeta
  const transitionSide = videoTrackItem?._transitionSide
  if (!transitionMeta || !transitionSide) return null
  return {
    key: transitionMeta.key,
    label: transitionMeta.transition.alias || transitionMeta.transition.name || '转场',
    duration: `${(transitionMeta.duration / 1000).toFixed(2)}s`,
    placement: transitionSide,
  }
}
const MIN_THUMBNAILS = 1
const MAX_THUMBNAILS = 400
const DEFAULT_PIXELS_PER_SECOND = 160
const DEFAULT_STRIP_HEIGHT = 56
const DEFAULT_ASPECT = 1.6
const MIN_ASPECT = 0.4
const MAX_ASPECT = 2.5
const SNAPSHOT_HEIGHT = 100
// 取帧时间对齐粒度：对齐后缩放切换时 URL 可复用，命中浏览器缓存
const SNAP_MS = 200
const FRAME_MS = 40
const appendOssSnapshotProcess = (url: string, tMs: number, width: number, height: number): string => {
  const joiner = url.includes('?') ? '&' : '?'
  return `${url}${joiner}x-oss-process=video/snapshot,t_${Math.max(0, Math.round(tMs))},w_${width},h_${height}`
}
const getAspect = (item: TimelineVideoActionData | null): number => {
  const w = item?.width ?? 0
  const h = item?.height ?? 0
  if (!(w > 0) || !(h > 0)) return DEFAULT_ASPECT
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, w / h))
}
// 监听元素实际尺寸，拖拽改长度时宽度实时变化
const useElementSize = <T extends HTMLElement>() => {
  const ref = useRef<T | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}
export const VideoTrackImg = ({
  videoTrackItem,
  selectedTransitionKey,
  onTransitionClick,
  pixelsPerSecond = DEFAULT_PIXELS_PER_SECOND,
}: VideoTrackImgProps) => {
  const [stripRef, stripSize] = useElementSize<HTMLDivElement>()
  const url = videoTrackItem?.url || '';
  const isImage = videoTrackItem?.format === MATERIAL_TYPE.IMAGE;
  const timelineDurationMs = Math.max(0, (videoTrackItem?.endTime ?? 0) - (videoTrackItem?.startTime ?? 0))
  const sourceFromMs = Math.max(0, videoTrackItem?.fromTime ?? 0)
  const sourceToMs = Math.max(sourceFromMs, videoTrackItem?.toTime ?? sourceFromMs + timelineDurationMs)
  const playRate = Math.max(0.01, videoTrackItem?.playRate ?? 1)
  const aspect = getAspect(videoTrackItem)
  const pxPerMs = Math.max(0.001, pixelsPerSecond) / 1000
  // 片段实际像素宽度：优先取 DOM 实测值，未挂载时按时长估算
  const stripWidth = stripSize.width || timelineDurationMs * pxPerMs
  const stripHeight = stripSize.height || DEFAULT_STRIP_HEIGHT
  // 每张缩略图宽度固定（高度 × 素材宽高比），超过上限时才放宽
  const thumbnailCount = videoTrackItem
    ? Math.min(MAX_THUMBNAILS, Math.max(MIN_THUMBNAILS, Math.ceil(stripWidth / (stripHeight * aspect))))
    : 0
  const thumbWidth = Math.max(stripHeight * aspect, stripWidth / MAX_THUMBNAILS)
  const thumbnails = useMemo(() => {
    if (!url || !thumbnailCount) return []
    if (isImage) return Array.from({ length: thumbnailCount }, () => url)
    // 轨道上可见时长会消耗 sourceRange 的一部分（受 playRate 影响），不能超过 toTime
    const consumedSourceMs = Math.max(0, sourceToMs - sourceFromMs)
    const thumbMs = thumbWidth / pxPerMs
    // 单张覆盖时长不足对齐粒度时退化为按帧对齐，避免相邻多张取到同一帧
    const snapMs = thumbMs >= SNAP_MS ? SNAP_MS : FRAME_MS
    const snapshotWidth = Math.round(SNAPSHOT_HEIGHT * aspect)
    return Array.from({ length: thumbnailCount }, (_, index) => {
      // 取每个格子的“中心时刻”，再映射为素材时间
      const timelineSampleMs = (index + 0.5) * thumbMs
      const consumedSampleMs = Math.min(consumedSourceMs, timelineSampleMs * playRate)
      const snapshotTimeMs = Math.round((sourceFromMs + consumedSampleMs) / snapMs) * snapMs
      return appendOssSnapshotProcess(url, snapshotTimeMs, snapshotWidth, SNAPSHOT_HEIGHT)
    })
  }, [aspect, isImage, playRate, pxPerMs, sourceFromMs, sourceToMs, thumbWidth, thumbnailCount, url])
  const transitionBadge = getTransitionBadge(videoTrackItem)
  const isTransitionSelected = transitionBadge ? transitionBadge.key === selectedTransitionKey : false
  const stripStyle = { '--thumb-width': `${thumbWidth}px` } as CSSProperties
  return (
    <div className='effect-item-video'>
      <div className='effect-item-video-strip' style={stripStyle} ref={stripRef}>
        {thumbnails.map((thumbnailUrl, index) => (
          <img
            src={thumbnailUrl}
            key={index}
            alt={`frame-${index}`}
            loading='lazy'
            draggable={false}
          />
        ))}
      </div>
      <div className='effect-item-video-overlay'>
        <span className='effect-item-video-title'>
          {videoTrackItem?.title || videoTrackItem?.id || '视频片段'}
        </span>
      </div>
      {transitionBadge && (
        <div
          className={`effect-item-transition-chip effect-item-transition-chip--${transitionBadge.placement}${isTransitionSelected ? ' effect-item-transition-chip--selected' : ''}`}
          title={`${transitionBadge.label} · ${transitionBadge.duration}`}
          onClick={(e) => {
            e.stopPropagation()
            onTransitionClick?.(transitionBadge.key, e)
          }}
        >
          <ColumnWidthOutlined />
          <span>{transitionBadge.label}</span>
          <em>{transitionBadge.duration}</em>
        </div>
      )}
    </div>
  )
}
