import { useEffect, useMemo, useRef, useState } from 'react'
import { Input, Tooltip, message } from 'antd'
import { SearchOutlined, PlusOutlined, DeleteOutlined } from '@ant-design/icons'
import { MATERIAL_TYPE } from '@clipwiz/shared'
import type { ISubtitleTrackItem } from '@clipwiz/shared'
import { useEditorStore } from '../../store/editorStore'
import { collectSubtitles, eventBus, formatTimecode, matchKeyword } from '../../utils'
import type { SubtitleEntry } from '../../utils'

/** 新插入字幕的默认时长（ms） */
const NEW_SUBTITLE_MS = 2000
/** 距离视频结尾不足该时长时不再插入（ms） */
const MIN_SUBTITLE_MS = 100

type Entry = SubtitleEntry<ISubtitleTrackItem>

/** 长篇剪辑风格的字幕列表：按时间排序展示全部字幕，支持搜索、定位、改文案、插入与删除 */
const SubtitleList = () => {
  const trackInfo = useEditorStore((s) => s.trackInfo)
  const selectedActionId = useEditorStore((s) => s.selectedActionId)
  const { setSelectedAction, updateTrackItemById, addTrackItem, deleteTrackItem, splitTrackItemAt } = useEditorStore()
  const [keyword, setKeyword] = useState('')
  // 仅在列表内点选/插入时聚焦编辑框；从时间轴选中时不抢焦点（否则 Delete 快捷键会落到输入框里）
  const [focusId, setFocusId] = useState<string | null>(null)
  const activeRowRef = useRef<HTMLDivElement>(null)

  const entries = useMemo(
    () => collectSubtitles<ISubtitleTrackItem>(trackInfo?.tracks ?? []),
    [trackInfo],
  )
  const fps = trackInfo?.fps ?? 25

  // 选中项变化（例如在时间轴点选字幕）时滚动到可见区域
  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedActionId])

  const select = ({ trackId, item }: Entry) => {
    setSelectedAction(trackId, item.id)
    setFocusId(item.id)
    eventBus.emit('video:seek', item.startTime / 1000)
  }

  const updateText = (id: string, text: string) => {
    updateTrackItemById(id, { text })
    eventBus.emit('subtitle:update', { id, patch: { text } })
  }

  const selectById = (id: string | null) => {
    const tracks = useEditorStore.getState().trackInfo?.tracks ?? []
    const created = collectSubtitles<ISubtitleTrackItem>(tracks).find((e) => e.item.id === id)
    if (created) select(created)
  }

  /** 后面已到视频结尾时，把当前字幕从中间一分为二，后半段作为新字幕 */
  const insertBySplit = ({ trackId, item }: Entry) => {
    const newId = splitTrackItemAt(trackId, item.id, (item.startTime + item.endTime) / 2)
    if (!newId) {
      message.info('当前字幕过短，无法在此后插入字幕')
      return
    }
    updateText(newId, '新字幕')
    selectById(newId)
  }

  const insertAfter = (entry: Entry) => {
    const { item } = entry
    const total = trackInfo?.duration ?? 0
    const startTime = item.endTime
    if (total - startTime < MIN_SUBTITLE_MS) {
      insertBySplit(entry)
      return
    }
    const endTime = Math.min(total, startTime + NEW_SUBTITLE_MS)
    // 沿用当前字幕的样式；id 与时间字段由新片段重新生成
    const { id: _id, startTime: _s, endTime: _e, duration: _d, ...style } = item
    const newId = addTrackItem(MATERIAL_TYPE.SUBTITLE, {
      ...style,
      text: '新字幕',
      startTime,
      endTime,
      duration: endTime - startTime,
    })
    selectById(newId)
  }

  const remove = (entry: Entry, index: number) => {
    // 删除当前选中的字幕后选中相邻一条，避免面板直接切回草稿参数
    const neighbor = entries[index + 1] ?? entries[index - 1]
    deleteTrackItem(entry.item.id)
    if (entry.item.id === selectedActionId && neighbor) {
      setSelectedAction(neighbor.trackId, neighbor.item.id)
    }
  }

  const visible = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => matchKeyword(entry.item.text, keyword))

  return (
    <div className="subtitle-list">
      <div className="subtitle-list__search">
        <Input
          size="small"
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索字幕"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>
      <div className="subtitle-list__rows">
        {visible.map(({ entry, index }) => {
          const { item } = entry
          const active = item.id === selectedActionId
          const timeRange = `${formatTimecode(item.startTime / 1000, fps)} - ${formatTimecode(item.endTime / 1000, fps)}`
          return (
            <div
              key={item.id}
              ref={active ? activeRowRef : undefined}
              className={`subtitle-list__row ${active ? 'is-active' : ''}`}
              onClick={() => !active && select(entry)}
            >
              <span className="subtitle-list__index">{index + 1}</span>
              <div className="subtitle-list__text">
                {active ? (
                  <Input.TextArea
                    autoFocus={focusId === item.id}
                    variant="borderless"
                    autoSize={{ minRows: 1, maxRows: 4 }}
                    value={item.text}
                    onChange={(e) => updateText(item.id, e.target.value)}
                  />
                ) : (
                  <span title={timeRange}>{item.text || '（空字幕）'}</span>
                )}
                <span className="subtitle-list__time">{timeRange}</span>
              </div>
              <div className="subtitle-list__actions" onClick={(e) => e.stopPropagation()}>
                <Tooltip title="在此后插入字幕" mouseEnterDelay={0.4}>
                  <button type="button" aria-label="在此后插入字幕" onClick={() => insertAfter(entry)}>
                    <PlusOutlined />
                  </button>
                </Tooltip>
                <Tooltip title="删除字幕" mouseEnterDelay={0.4}>
                  <button
                    type="button"
                    className="is-danger"
                    aria-label="删除字幕"
                    onClick={() => remove(entry, index)}
                  >
                    <DeleteOutlined />
                  </button>
                </Tooltip>
              </div>
            </div>
          )
        })}
        {visible.length === 0 && (
          <div className="subtitle-list__empty">{entries.length === 0 ? '暂无字幕' : '没有匹配的字幕'}</div>
        )}
      </div>
    </div>
  )
}

export default SubtitleList
