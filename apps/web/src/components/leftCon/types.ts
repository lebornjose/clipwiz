/** 左侧面板传给各素材列表的筛选条件 */
export interface PanelListProps {
  /** 当前二级分类 key，'all' 表示不过滤 */
  category: string
  /** 搜索关键字（按名称过滤已加载的条目） */
  keyword: string
}
