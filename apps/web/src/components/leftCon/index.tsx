import { useState } from 'react'
import { Input } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { PANEL_TABS } from './config'
import './index.less'

const LeftCon = () => {
  const [activeTab, setActiveTab] = useState(PANEL_TABS[0].key)
  // 访问过的 Tab 保持挂载，切换回来时不丢失已加载的列表和播放状态
  const [visitedTabs, setVisitedTabs] = useState<string[]>([PANEL_TABS[0].key])
  const [categoryByTab, setCategoryByTab] = useState<Record<string, string>>({})
  const [keywordByTab, setKeywordByTab] = useState<Record<string, string>>({})

  const tab = PANEL_TABS.find((t) => t.key === activeTab) ?? PANEL_TABS[0]
  const activeCategory = categoryByTab[tab.key] ?? tab.categories[0].key
  const categoryLabel = tab.categories.find((c) => c.key === activeCategory)?.label

  const switchTab = (key: string) => {
    setActiveTab(key)
    setVisitedTabs((prev) => (prev.includes(key) ? prev : [...prev, key]))
  }

  return (
    <div className="left-con">
      <div className="left-con__tabs" role="tablist">
        {PANEL_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={t.key === activeTab}
            className={`left-con__tab ${t.key === activeTab ? 'is-active' : ''}`}
            onClick={() => switchTab(t.key)}
          >
            <span className="left-con__tab-icon">{t.icon}</span>
            <span className="left-con__tab-label">{t.label}</span>
          </button>
        ))}
      </div>

      <div className="left-con__body">
        <nav className="left-con__nav" aria-label={`${tab.label}分类`}>
          {tab.categories.map((c) => (
            <button
              key={c.key}
              type="button"
              className={`left-con__nav-item ${c.key === activeCategory ? 'is-active' : ''}`}
              onClick={() => setCategoryByTab((prev) => ({ ...prev, [tab.key]: c.key }))}
            >
              {c.label}
            </button>
          ))}
        </nav>

        <div className="left-con__main">
          <div className="left-con__search">
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder={tab.searchPlaceholder}
              value={keywordByTab[tab.key] ?? ''}
              onChange={(e) => setKeywordByTab((prev) => ({ ...prev, [tab.key]: e.target.value }))}
            />
          </div>
          <div className="left-con__section-title">{categoryLabel}</div>
          <div className="left-con__content">
            {PANEL_TABS.filter((t) => visitedTabs.includes(t.key)).map(({ key, List, categories }) => (
              <div key={key} className="left-con__pane" hidden={key !== activeTab}>
                <List
                  category={categoryByTab[key] ?? categories[0].key}
                  keyword={keywordByTab[key] ?? ''}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

export default LeftCon
