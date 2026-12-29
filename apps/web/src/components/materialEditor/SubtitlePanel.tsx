import { useState } from 'react'
import type { ISubtitleTrackItem } from '@clipwiz/shared'
import SubtitleList from './SubtitleList'
import SubtitleEditor from './SubtitleEditor'

const TABS = [
  { key: 'list', label: '字幕' },
  { key: 'style', label: '文本' },
] as const

type TabKey = (typeof TABS)[number]['key']

interface Props {
  item: ISubtitleTrackItem
}

/** 选中字幕时的右侧面板：「字幕」为全部字幕列表，「文本」为当前字幕的单条编辑 */
const SubtitlePanel = ({ item }: Props) => {
  const [tab, setTab] = useState<TabKey>('list')

  return (
    <div className="material-editor">
      <div className="material-editor__header material-editor__header--tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`material-editor__tab ${tab === t.key ? 'is-active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'list' ? (
        <SubtitleList />
      ) : (
        <div className="material-editor__body">
          <SubtitleEditor item={item} />
        </div>
      )}
    </div>
  )
}

export default SubtitlePanel
