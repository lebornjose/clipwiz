import { create } from 'zustand'
import type { ITrackInfo, IVideoTrackItem, ITrack } from '@clipwiz/shared'
import { MATERIAL_TYPE, resolveTransitionBetweenItems } from '@clipwiz/shared'
import { insertItemIntoFreeTrack, splitTrackItem, isSoundTrack, isTrackMuted, setTrackMuted } from '../utils/track'

/** 撤销栈最大深度 */
const HISTORY_LIMIT = 50
/** 属性面板连续编辑（如拖动滑块）在该时间窗口内合并为一步撤销 */
const LIVE_EDIT_MERGE_MS = 800

const genId = () => Math.random().toString(36).slice(2, 10)

export interface VideoMaterialPayload {
  url: string
  type: 'video' | 'image'
  duration?: number // ms
  name?: string
  width?: number
  height?: number
  materialId?: string
}

interface EditorState {
  trackInfo: ITrackInfo | null
  /** Incremented each time trackInfo is committed (drag end / delete / load). VideoPlayer watches this. */
  trackInfoVersion: number
  selectedActionId: string | null
  selectedTrackId: string | null
  selectedTransitionKey: string | null
  /** Current playback time in seconds */
  currentTime: number
  /** 撤销 / 重做栈（仅记录 trackInfo 快照） */
  past: ITrackInfo[]
  future: ITrackInfo[]

  /** 加载项目时使用：替换 trackInfo 并清空撤销历史 */
  loadTrackInfo: (info: ITrackInfo) => void
  setTrackInfo: (info: ITrackInfo) => void
  setSelectedActionId: (id: string | null) => void
  setSelectedAction: (trackId: string, actionId: string) => void
  setSelectedTransitionKey: (key: string | null) => void
  setCurrentTime: (time: number) => void
  toggleTrackVisibility: (trackId: string) => void
  /** 切换视频/音乐/音效轨道的静音状态（作用于轨道内全部片段） */
  toggleTrackMute: (trackId: string) => void
  deleteTrack: (trackId: string) => void
  deleteSelectedAction: () => void
  /** 按 id 删除片段，删空的轨道一并移除 */
  deleteTrackItem: (id: string) => void
  deleteSelectedTransition: () => void
  /** 删除当前选中的转场或片段 */
  deleteSelection: () => void
  updateTrackItemById: (id: string, patch: Record<string, any>) => void
  updateSelectedTransition: (patch: Record<string, any>) => void
  /** 添加片段并返回新片段 id（无项目时返回 null） */
  addTrackItem: (trackType: MATERIAL_TYPE, item: Record<string, any>) => string | null
  addTextMaterial: (item: Record<string, any>) => void
  addVideoMaterial: (payload: VideoMaterialPayload) => void
  undo: () => void
  redo: () => void
  /** 在当前播放时间处拆分选中片段，成功返回 true */
  splitSelectedAction: () => boolean
  /** 在 timeMs 处拆分指定片段，成功返回后段的新 id */
  splitTrackItemAt: (trackId: string, itemId: string, timeMs: number) => string | null
}

type StoreSet = (
  partial: Partial<EditorState> | ((state: EditorState) => Partial<EditorState>),
) => void

const pushHistory = (past: ITrackInfo[], snapshot: ITrackInfo | null) =>
  snapshot ? [...past, snapshot].slice(-HISTORY_LIMIT) : past

/**
 * 包装 zustand 的 set：凡是提交了新协议（trackInfoVersion 变化）的更新，
 * 都把旧 trackInfo 压入撤销栈并清空重做栈。撤销/重做/加载自行管理栈，不经过这里。
 */
const withHistory = (rawSet: StoreSet, get: () => EditorState): StoreSet => (partial) => {
  const prev = get()
  const next = typeof partial === 'function' ? partial(prev) : partial
  const isCommit = 'trackInfoVersion' in next && 'trackInfo' in next && !('past' in next)
  if (!isCommit) {
    rawSet(next)
    return
  }
  rawSet({ ...next, past: pushHistory(prev.past, prev.trackInfo), future: [] })
}

/** 给 store 注入带撤销记录的 set；第三个参数 rawSet 供撤销/重做/加载直接写入 */
const historyMiddleware =
  (initializer: (set: StoreSet, get: () => EditorState, rawSet: StoreSet) => EditorState) =>
  (rawSet: StoreSet, get: () => EditorState) =>
    initializer(withHistory(rawSet, get), get, rawSet)

let lastLiveEditAt = 0

/** 属性面板的实时编辑不提交版本号，这里按时间窗口合并后记录一次快照 */
const recordLiveEdit = (get: () => EditorState): Partial<EditorState> => {
  const now = Date.now()
  const merge = now - lastLiveEditAt < LIVE_EDIT_MERGE_MS
  lastLiveEditAt = now
  if (merge) return {}
  const { past, trackInfo } = get()
  return { past: pushHistory(past, trackInfo), future: [] }
}

export const useEditorStore = create<EditorState>(historyMiddleware((set, get, rawSet) => ({
  trackInfo: null,
  trackInfoVersion: 0,
  selectedActionId: null,
  selectedTrackId: null,
  selectedTransitionKey: null,
  currentTime: 0,
  past: [],
  future: [],

  loadTrackInfo: (info) =>
    rawSet((state) => ({
      trackInfo: info,
      trackInfoVersion: state.trackInfoVersion + 1,
      past: [],
      future: [],
      selectedActionId: null,
      selectedTrackId: null,
      selectedTransitionKey: null,
    })),

  undo: () => {
    const { past, future, trackInfo } = get()
    if (past.length === 0 || !trackInfo) return
    rawSet((state) => ({
      trackInfo: past[past.length - 1],
      trackInfoVersion: state.trackInfoVersion + 1,
      past: past.slice(0, -1),
      future: [trackInfo, ...future].slice(0, HISTORY_LIMIT),
      selectedActionId: null,
      selectedTrackId: null,
      selectedTransitionKey: null,
    }))
  },

  redo: () => {
    const { past, future, trackInfo } = get()
    if (future.length === 0 || !trackInfo) return
    rawSet((state) => ({
      trackInfo: future[0],
      trackInfoVersion: state.trackInfoVersion + 1,
      past: pushHistory(past, trackInfo),
      future: future.slice(1),
      selectedActionId: null,
      selectedTrackId: null,
      selectedTransitionKey: null,
    }))
  },

  toggleTrackMute: (trackId) => {
    const { trackInfo } = get()
    const track = trackInfo?.tracks.find((t) => t.trackId === trackId)
    if (!trackInfo || !track || !isSoundTrack(track)) return
    set((state) => ({
      trackInfo: { ...trackInfo, tracks: setTrackMuted(trackInfo.tracks, trackId, !isTrackMuted(track)) },
      trackInfoVersion: state.trackInfoVersion + 1,
    }))
  },

  deleteSelection: () => {
    if (get().selectedTransitionKey) get().deleteSelectedTransition()
    else get().deleteSelectedAction()
  },

  splitSelectedAction: () => {
    const { selectedTrackId, selectedActionId, currentTime } = get()
    if (!selectedTrackId || !selectedActionId) return false
    return get().splitTrackItemAt(selectedTrackId, selectedActionId, currentTime * 1000) !== null
  },

  splitTrackItemAt: (trackId, itemId, timeMs) => {
    const { trackInfo } = get()
    if (!trackInfo) return null
    const tailId = genId()
    const newTracks = splitTrackItem(trackInfo.tracks, trackId, itemId, timeMs, () => tailId)
    if (!newTracks) return null
    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks },
      trackInfoVersion: state.trackInfoVersion + 1,
    }))
    return tailId
  },

  setTrackInfo: (info) =>
    set((state) => ({
      trackInfo: info,
      trackInfoVersion: state.trackInfoVersion + 1,
    })),

  setSelectedActionId: (id) => set({ selectedActionId: id, selectedTrackId: null, selectedTransitionKey: null }),

  setSelectedAction: (trackId, actionId) => set({ selectedActionId: actionId, selectedTrackId: trackId, selectedTransitionKey: null }),

  setSelectedTransitionKey: (key) => set({ selectedTransitionKey: key, selectedActionId: null, selectedTrackId: null }),

  setCurrentTime: (time) => set({ currentTime: time }),

  toggleTrackVisibility: (trackId) => {
    const { trackInfo } = get()
    if (!trackInfo) return
    const newTracks = trackInfo.tracks.map((track) =>
      track.trackId === trackId ? { ...track, hide: !track.hide } : track
    )
    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks },
      trackInfoVersion: state.trackInfoVersion + 1,
    }))
  },

  deleteTrack: (trackId) => {
    const { trackInfo } = get()
    if (!trackInfo) return
    const newTracks = trackInfo.tracks.filter((track) => track.trackId !== trackId)
    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks },
      trackInfoVersion: state.trackInfoVersion + 1,
      selectedActionId: null,
      selectedTrackId: null,
      selectedTransitionKey: null,
    }))
  },

  deleteSelectedAction: () => {
    const { selectedActionId } = get()
    if (selectedActionId) get().deleteTrackItem(selectedActionId)
  },

  deleteTrackItem: (id) => {
    const { trackInfo, selectedActionId } = get()
    if (!trackInfo) return
    const newTracks = trackInfo.tracks
      .map((track) => ({
        ...track,
        children: (track.children as any[]).filter((child) => child.id !== id),
      }))
      // Remove tracks that became empty after deletion
      .filter((track) => track.children.length > 0) as ITrackInfo['tracks']
    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks },
      trackInfoVersion: state.trackInfoVersion + 1,
      ...(selectedActionId === id ? { selectedActionId: null, selectedTrackId: null } : {}),
    }))
  },

  deleteSelectedTransition: () => {
    const { trackInfo, selectedTransitionKey } = get()
    if (!trackInfo || !selectedTransitionKey) return

    const newTracks = trackInfo.tracks.map((track) => {
      if (track.trackType !== MATERIAL_TYPE.VIDEO) return track

      const children = [...track.children] as IVideoTrackItem[]
      let overlapMs = 0
      let overlapStartIdx = -1

      for (let i = 0; i < children.length - 1; i++) {
        const resolved = resolveTransitionBetweenItems(children[i], children[i + 1])
        if (resolved && resolved.key === selectedTransitionKey) {
          overlapMs = children[i].endTime - children[i + 1].startTime
          overlapStartIdx = i + 1
          children[i] = { ...children[i], transitionOut: undefined }
          children[i + 1] = { ...children[i + 1], transitionIn: undefined }
          break
        }
      }

      // Shift clips from overlapStartIdx onwards to close the gap left by the removed overlap
      if (overlapStartIdx >= 0 && overlapMs > 0) {
        for (let i = overlapStartIdx; i < children.length; i++) {
          children[i] = {
            ...children[i],
            startTime: children[i].startTime + overlapMs,
            endTime: children[i].endTime + overlapMs,
          }
        }
      }

      return { ...track, children }
    })

    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks as ITrackInfo['tracks'] },
      trackInfoVersion: state.trackInfoVersion + 1,
      selectedTransitionKey: null,
    }))
  },

  updateTrackItemById: (id, patch) => {
    const { trackInfo } = get()
    if (!trackInfo) return
    const newTracks = trackInfo.tracks.map((track) => ({
      ...track,
      children: (track.children as any[]).map((child) =>
        child.id === id ? { ...child, ...patch } : child
      ),
    }))
    set({ ...recordLiveEdit(get), trackInfo: { ...trackInfo, tracks: newTracks as ITrackInfo['tracks'] } })
  },

  addTrackItem: (trackType, item) => {
    const { trackInfo, currentTime } = get()
    if (!trackInfo) return null
    const currentTimeMs = Math.max(0, Math.floor(currentTime * 1000))
    const pointerStartTrackTypes = new Set([MATERIAL_TYPE.PHOTO, MATERIAL_TYPE.FILTER, MATERIAL_TYPE.BGM_AUDIO, MATERIAL_TYPE.SOUND_AUDIO])
    const defaultStartTime = pointerStartTrackTypes.has(trackType) ? currentTimeMs : 0
    const explicitStartTime = typeof item.startTime === 'number' ? item.startTime : undefined
    const startTime = explicitStartTime ?? defaultStartTime
    const explicitDuration = typeof item.duration === 'number' ? item.duration : undefined
    const explicitEndTime = typeof item.endTime === 'number' ? item.endTime : undefined
    const duration = explicitDuration ?? Math.max(0, trackInfo.duration - startTime)
    const endTime = explicitEndTime ?? Math.min(trackInfo.duration, startTime + duration)
    const newItem = {
      id: genId(),
      hide: false,
      ...item,
      startTime,
      endTime,
      duration,
    }
    // 同类型轨道在素材区间内都有内容时自动新建轨道（置顶），否则放进第一条空闲轨道
    const newTracks = insertItemIntoFreeTrack(trackInfo.tracks, trackType, newItem, genId)
    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks },
      trackInfoVersion: state.trackInfoVersion + 1,
    }))
    return newItem.id
  },

  addTextMaterial: (item) => {
    const { trackInfo, currentTime } = get()
    if (!trackInfo) return

    const startTime = Math.max(0, Math.floor(currentTime * 1000))
    const maxDuration = Math.max(1, trackInfo.duration - startTime)
    const duration = Math.min(2000, maxDuration)
    const endTime = startTime + duration

    const textItem = {
      id: genId(),
      hide: false,
      format: MATERIAL_TYPE.TEXT,
      startTime,
      endTime,
      duration,
      text: '',
      ...item,
    }

    // 与其他素材一致：按整个区间判断占用，占用时新建花字轨道并置顶
    const newTracks = insertItemIntoFreeTrack(trackInfo.tracks, MATERIAL_TYPE.TEXT, textItem, genId)

    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks },
      trackInfoVersion: state.trackInfoVersion + 1,
    }))
  },

  addVideoMaterial: (payload) => {
    const { trackInfo, currentTime } = get()
    if (!trackInfo) return

    const currentTimeMs = currentTime * 1000
    const itemDuration = payload.type === 'image' ? 2000 : (payload.duration ?? 2000)
    const format = payload.type === 'image' ? MATERIAL_TYPE.IMAGE : MATERIAL_TYPE.VIDEO

    const isVideo = payload.type === 'video'
    const baseItem = {
      id: genId(),
      hide: false,
      url: payload.url,
      format,
      title: payload.name,
      materialId: payload.materialId,
      duration: itemDuration,
      width: payload.width ?? 1920,
      height: payload.height ?? 1080,
      startTime: 0,
      endTime: itemDuration,
    }
    const newItem = (
      isVideo
        ? { ...baseItem, fromTime: 0, toTime: itemDuration, volume: 1, playRate: 1, needCut: 0 }
        : baseItem
    ) as IVideoTrackItem

    const videoTracks = trackInfo.tracks.filter((t) => t.trackType === MATERIAL_TYPE.VIDEO)
    const isOccupied = videoTracks.some((t) =>
      (t.children as IVideoTrackItem[]).some(
        (c) => c.startTime <= currentTimeMs && c.endTime > currentTimeMs
      )
    )

    let newTracks: ITrack[]
    if (isOccupied || videoTracks.length === 0) {
      // Current time is occupied or no video track exists — create a new video track, clip starts at 0
      const newTrack = {
        trackId: genId(),
        trackType: MATERIAL_TYPE.VIDEO,
        hide: false,
        children: [newItem],
      } as ITrack
      newTracks = [...trackInfo.tracks, newTrack]
    } else {
      // Append after the last clip in the first video track
      const firstVideoTrack = videoTracks[0]
      const clips = firstVideoTrack.children as IVideoTrackItem[]
      const maxEnd = clips.reduce((m, c) => Math.max(m, c.endTime), 0)
      const positioned: IVideoTrackItem = {
        ...newItem,
        startTime: maxEnd,
        endTime: maxEnd + itemDuration,
      }
      newTracks = trackInfo.tracks.map((t) =>
        t.trackId === firstVideoTrack.trackId
          ? { ...t, children: [...(t.children as IVideoTrackItem[]), positioned] }
          : t
      ) as ITrack[]
    }

    set((state) => ({
      trackInfo: { ...trackInfo, tracks: newTracks },
      trackInfoVersion: state.trackInfoVersion + 1,
    }))
  },

  updateSelectedTransition: (patch) => {
    const { trackInfo, selectedTransitionKey } = get()
    if (!trackInfo || !selectedTransitionKey) return
    const newTracks = trackInfo.tracks.map((track) => {
      if (track.trackType !== MATERIAL_TYPE.VIDEO) return track
      const children = (track.children as IVideoTrackItem[]).map((child) => {
        const updated = { ...child }
        if (child.transitionOut) {
          const key = resolveTransitionBetweenItems(child, child)?.key ??
            [...(child.transitionOut.layerList || [])].sort().join('_')
          if (key === selectedTransitionKey) {
            updated.transitionOut = { ...child.transitionOut, ...patch }
          }
        }
        if (child.transitionIn) {
          const key = [...(child.transitionIn.layerList || [])].sort().join('_')
          if (key === selectedTransitionKey) {
            updated.transitionIn = { ...child.transitionIn, ...patch }
          }
        }
        return updated
      })
      return { ...track, children }
    })
    set({ ...recordLiveEdit(get), trackInfo: { ...trackInfo, tracks: newTracks as ITrackInfo['tracks'] } })
  },
})))
