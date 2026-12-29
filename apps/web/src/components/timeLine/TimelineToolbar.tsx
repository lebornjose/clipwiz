import type { ReactNode } from 'react'
import { Button, Tooltip, message } from 'antd'
import {
  UndoOutlined,
  RedoOutlined,
  ScissorOutlined,
  DeleteOutlined,
  DeleteRowOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  MinusOutlined,
  PlusOutlined,
} from '@ant-design/icons'
import { useEditorStore } from '../../store/editorStore'

export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 4
const ZOOM_STEP = 0.25

interface ToolButtonProps {
  title: string
  icon: ReactNode
  disabled?: boolean
  danger?: boolean
  onClick: () => void
}

const ToolButton = ({ title, icon, disabled, danger, onClick }: ToolButtonProps) => (
  <Tooltip title={title} mouseEnterDelay={0.4}>
    <Button
      type="text"
      size="small"
      aria-label={title}
      className={`timeline-tool-btn ${danger ? 'is-danger' : ''}`}
      icon={icon}
      disabled={disabled}
      onClick={onClick}
    />
  </Tooltip>
)

interface Props {
  zoomLevel: number
  onZoomChange: (zoom: number) => void
}

/** 时间轴顶部工具栏：撤销/重做、拆分/删除片段、轨道操作、缩放 */
const TimelineToolbar = ({ zoomLevel, onZoomChange }: Props) => {
  const {
    trackInfo,
    past,
    future,
    undo,
    redo,
    selectedActionId,
    selectedTrackId,
    selectedTransitionKey,
    splitSelectedAction,
    deleteSelection,
    deleteTrack,
    toggleTrackVisibility,
  } = useEditorStore()

  const selectedTrack = trackInfo?.tracks.find((t) => t.trackId === selectedTrackId)
  const hasSelection = !!selectedActionId || !!selectedTransitionKey

  const handleSplit = () => {
    if (!splitSelectedAction()) message.info('请将播放指针移到选中片段内部再拆分')
  }

  return (
    <div className="timeline-function-bar">
      <div className="timeline-tool-group">
        <ToolButton title="撤销 (Ctrl+Z)" icon={<UndoOutlined />} disabled={past.length === 0} onClick={undo} />
        <ToolButton title="重做 (Ctrl+Shift+Z)" icon={<RedoOutlined />} disabled={future.length === 0} onClick={redo} />
      </div>
      <span className="timeline-tool-divider" />
      <div className="timeline-tool-group">
        <ToolButton
          title="拆分 (Ctrl+B)"
          icon={<ScissorOutlined />}
          disabled={!selectedActionId || !selectedTrackId}
          onClick={handleSplit}
        />
        <ToolButton title="删除选中 (Delete)" icon={<DeleteOutlined />} disabled={!hasSelection} onClick={deleteSelection} />
      </div>
      <span className="timeline-tool-divider" />
      <div className="timeline-tool-group">
        <ToolButton
          title={selectedTrack?.hide ? '显示选中轨道' : '隐藏选中轨道'}
          icon={selectedTrack?.hide ? <EyeInvisibleOutlined /> : <EyeOutlined />}
          disabled={!selectedTrackId}
          onClick={() => selectedTrackId && toggleTrackVisibility(selectedTrackId)}
        />
        <ToolButton
          title="删除选中轨道"
          icon={<DeleteRowOutlined />}
          danger
          disabled={!selectedTrackId}
          onClick={() => selectedTrackId && deleteTrack(selectedTrackId)}
        />
      </div>

      <div className="timeline-zoom-control" aria-label="轨道缩放">
        <ToolButton
          title="缩小轨道"
          icon={<MinusOutlined />}
          disabled={zoomLevel <= MIN_ZOOM}
          onClick={() => onZoomChange(zoomLevel - ZOOM_STEP)}
        />
        <input
          className="timeline-zoom-slider"
          type="range"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={ZOOM_STEP}
          value={zoomLevel}
          aria-label={`轨道缩放 ${Math.round(zoomLevel * 100)}%`}
          onChange={(event) => onZoomChange(Number(event.target.value))}
        />
        <span className="timeline-zoom-value" aria-live="polite">{`${zoomLevel}x`}</span>
        <ToolButton
          title="放大轨道"
          icon={<PlusOutlined />}
          disabled={zoomLevel >= MAX_ZOOM}
          onClick={() => onZoomChange(zoomLevel + ZOOM_STEP)}
        />
      </div>
    </div>
  )
}

export default TimelineToolbar
