import type { ComponentType, ReactNode } from 'react'
import {
  VideoCameraOutlined,
  AudioOutlined,
  FileImageOutlined,
  FontSizeOutlined,
  SwapOutlined,
  FilterOutlined,
} from '@ant-design/icons'
import MaterialList from './material'
import AudioList from './audio'
import PhotoList from './photo'
import FilterList from './filter'
import TransitionList from './transition'
import TextList from './text'
import type { PanelListProps } from './types'

export interface PanelCategory {
  key: string
  label: string
}

export interface PanelTab {
  key: string
  label: string
  icon: ReactNode
  searchPlaceholder: string
  categories: PanelCategory[]
  List: ComponentType<PanelListProps>
}

/** 左侧素材面板：一级 Tab 与各自的二级分类 */
export const PANEL_TABS: PanelTab[] = [
  {
    key: 'material',
    label: '素材',
    icon: <VideoCameraOutlined />,
    searchPlaceholder: '搜索素材名称',
    categories: [
      { key: 'all', label: '全部素材' },
      { key: 'video', label: '视频' },
      { key: 'image', label: '图片' },
    ],
    List: MaterialList,
  },
  {
    key: 'audio',
    label: '音效',
    icon: <AudioOutlined />,
    searchPlaceholder: '搜索音效名称',
    categories: [
      { key: 'all', label: '全部音效' },
      { key: 'preset', label: '推荐音效' },
      { key: 'user', label: '我的上传' },
    ],
    List: AudioList,
  },
  {
    key: 'text',
    label: '花字',
    icon: <FontSizeOutlined />,
    searchPlaceholder: '搜索花字名称',
    categories: [{ key: 'all', label: '全部花字' }],
    List: TextList,
  },
  {
    key: 'photo',
    label: '贴纸',
    icon: <FileImageOutlined />,
    searchPlaceholder: '搜索贴纸名称',
    categories: [{ key: 'all', label: '全部贴纸' }],
    List: PhotoList,
  },
  {
    key: 'filter',
    label: '滤镜',
    icon: <FilterOutlined />,
    searchPlaceholder: '搜索滤镜名称',
    categories: [{ key: 'all', label: '全部滤镜' }],
    List: FilterList,
  },
  {
    key: 'transition',
    label: '转场',
    icon: <SwapOutlined />,
    searchPlaceholder: '搜索转场名称',
    categories: [{ key: 'all', label: '全部转场' }],
    List: TransitionList,
  },
]
