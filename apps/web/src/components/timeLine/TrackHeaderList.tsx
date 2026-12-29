import type { ReactNode, RefObject, UIEvent } from 'react'
import {
  VideoCameraOutlined,
  AudioOutlined,
  FileImageOutlined,
  FileTextOutlined,
  FontSizeOutlined,
  FilterOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  SoundOutlined,
  MutedOutlined,
} from '@ant-design/icons'
import { MATERIAL_TYPE } from '@clipwiz/shared'
import type { ITrack } from '@clipwiz/shared'
import { useEditorStore } from '../../store/editorStore'
import { isSoundTrack, isTrackMuted } from '../../utils'

interface TrackMeta {
  icon: ReactNode
  label: string
  className: string
}

const TRACK_META: Record<string, TrackMeta> = {
  [MATERIAL_TYPE.VIDEO]: { icon: <VideoCameraOutlined />, label: '视频', className: 'video-item' },
  [MATERIAL_TYPE.BGM_AUDIO]: { icon: <AudioOutlined />, label: '音乐', className: 'bgm-item' },
  [MATERIAL_TYPE.SOUND_AUDIO]: { icon: <AudioOutlined />, label: '音效', className: 'bgm-item' },
  [MATERIAL_TYPE.PHOTO]: { icon: <FileImageOutlined />, label: '贴纸', className: 'photo-item' },
  [MATERIAL_TYPE.SUBTITLE]: { icon: <FileTextOutlined />, label: '字幕', className: 'subtitle-item' },
  [MATERIAL_TYPE.TEXT]: { icon: <FontSizeOutlined />, label: '花字', className: 'text-item' },
  [MATERIAL_TYPE.FILTER]: { icon: <FilterOutlined />, label: '滤镜', className: 'filter-item' },
}

interface Props {
  tracks: ITrack[]
  listRef: RefObject<HTMLDivElement>
  onScroll: (e: UIEvent<HTMLDivElement>) => void
}

/** 时间轴左侧轨道头：类型图标、名称、静音（视频/音乐/音效）与显隐开关，与右侧轨道行逐行对齐 */
const TrackHeaderList = ({ tracks, listRef, onScroll }: Props) => {
  const toggleTrackVisibility = useEditorStore((s) => s.toggleTrackVisibility)
  const toggleTrackMute = useEditorStore((s) => s.toggleTrackMute)
  const selectedTrackId = useEditorStore((s) => s.selectedTrackId)

  return (
    <div ref={listRef} onScroll={onScroll} className="timeline-list">
      {tracks.map((track) => {
        const meta = TRACK_META[track.trackType]
        const muted = isTrackMuted(track)
        const classes = [
          'timeline-list-item',
          meta?.className ?? '',
          track.hide ? 'is-hidden' : '',
          track.trackId === selectedTrackId ? 'is-selected' : '',
        ].join(' ')
        return (
          <div key={track.trackId} className={classes}>
            <span className="timeline-list-item__icon">{meta?.icon}</span>
            <span className="timeline-list-item__label">{meta?.label}</span>
            {isSoundTrack(track) ? (
              <button
                type="button"
                className={`timeline-list-item__action ${muted ? 'is-active' : ''}`}
                aria-label={muted ? '取消静音' : '静音'}
                aria-pressed={muted}
                title={muted ? '取消静音' : '静音'}
                onClick={() => toggleTrackMute(track.trackId)}
              >
                {muted ? <MutedOutlined /> : <SoundOutlined />}
              </button>
            ) : (
              // 占位，保证各行的显隐按钮纵向对齐
              <span className="timeline-list-item__action-placeholder" />
            )}
            <button
              type="button"
              className="timeline-list-item__action"
              aria-label={track.hide ? '显示轨道' : '隐藏轨道'}
              title={track.hide ? '显示轨道' : '隐藏轨道'}
              onClick={() => toggleTrackVisibility(track.trackId)}
            >
              {track.hide ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            </button>
          </div>
        )
      })}
    </div>
  )
}

export default TrackHeaderList
