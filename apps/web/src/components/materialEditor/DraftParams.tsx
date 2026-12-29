import type { ITrackInfo } from '@clipwiz/shared'
import { FieldRow, Section } from './FieldRow'
import { formatAspectRatio, formatTimecode } from '../../utils'

interface Props {
  projectTitle: string
  trackInfo: ITrackInfo | null
}

const DEFAULT_FPS = 25

const Value = ({ children }: { children: string | number }) => (
  <span className="material-editor__field-value" title={String(children)}>{children}</span>
)

/** 未选中任何素材时展示的草稿（项目）参数 */
const DraftParams = ({ projectTitle, trackInfo }: Props) => {
  const fps = trackInfo?.fps ?? DEFAULT_FPS
  const width = trackInfo?.width ?? 0
  const height = trackInfo?.height ?? 0
  const tracks = trackInfo?.tracks ?? []
  const clipCount = tracks.reduce((sum, t) => sum + t.children.length, 0)

  return (
    <div className="material-editor">
      <div className="material-editor__header">
        <span className="material-editor__title">草稿参数</span>
      </div>
      <div className="material-editor__body">
        <div className="material-editor__fields">
          <Section title="草稿信息" />
          <FieldRow label="草稿名称"><Value>{projectTitle || '未命名'}</Value></FieldRow>
          <FieldRow label="时长"><Value>{formatTimecode((trackInfo?.duration ?? 0) / 1000, fps)}</Value></FieldRow>
          <FieldRow label="轨道数"><Value>{tracks.length}</Value></FieldRow>
          <FieldRow label="片段数"><Value>{clipCount}</Value></FieldRow>

          <Section title="画面设置" />
          <FieldRow label="比例"><Value>{width && height ? formatAspectRatio(width, height) : '-'}</Value></FieldRow>
          <FieldRow label="分辨率"><Value>{width && height ? `${width} × ${height}` : '-'}</Value></FieldRow>
          <FieldRow label="帧率"><Value>{`${fps.toFixed(2)} 帧/秒`}</Value></FieldRow>
        </div>
        <div className="material-editor__hint">选中轨道中的素材后可在此编辑属性</div>
      </div>
    </div>
  )
}

export default DraftParams
