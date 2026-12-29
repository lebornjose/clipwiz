/** 名称是否包含搜索关键字（忽略大小写与首尾空格；关键字为空时视为匹配） */
export const matchKeyword = (name: string | undefined, keyword: string): boolean => {
  const kw = keyword.trim().toLowerCase()
  if (!kw) return true
  return (name ?? '').toLowerCase().includes(kw)
}
