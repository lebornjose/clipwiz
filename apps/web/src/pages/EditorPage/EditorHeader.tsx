import { useState } from 'react'
import { Button, Input, Layout, Tooltip } from 'antd'
import {
  ScissorOutlined,
  DownloadOutlined,
  ArrowLeftOutlined,
  SaveOutlined,
} from '@ant-design/icons'

interface Props {
  title: string
  saving: boolean
  /** 最近一次保存成功的时间，未保存过为 null */
  lastSavedAt: Date | null
  onTitleChange: (title: string) => void
  onTitleCommit: () => void
  onBack: () => void
  onSave: () => void
  onExport: () => void
}

const formatClock = (date: Date) =>
  [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')

/** 编辑页顶栏：左侧返回与保存状态，中间项目名称，右侧保存/导出 */
const EditorHeader = ({
  title,
  saving,
  lastSavedAt,
  onTitleChange,
  onTitleCommit,
  onBack,
  onSave,
  onExport,
}: Props) => {
  const [editing, setEditing] = useState(false)

  const commit = () => {
    setEditing(false)
    onTitleCommit()
  }

  return (
    <Layout.Header className="app-header">
      <div className="header-left">
        <Tooltip title="返回首页">
          <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={onBack} />
        </Tooltip>
        <ScissorOutlined />
        <span className="header-brand">ClipWiz</span>
        <span className="header-status">
          {saving ? '保存中...' : lastSavedAt ? `${formatClock(lastSavedAt)} 已保存` : ''}
        </span>
      </div>

      <div className="header-center">
        {editing ? (
          <Input
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
            onBlur={commit}
            onPressEnter={commit}
            size="small"
            autoFocus
            style={{ width: 200 }}
          />
        ) : (
          <span className="editor-page__title" onClick={() => setEditing(true)} title="点击编辑标题">
            {title}
          </span>
        )}
      </div>

      <div className="header-right">
        <Button icon={<SaveOutlined />} size="small" loading={saving} onClick={onSave}>
          保存
        </Button>
        <Button icon={<DownloadOutlined />} type="primary" size="small" onClick={onExport}>
          导出视频
        </Button>
      </div>
    </Layout.Header>
  )
}

export default EditorHeader
