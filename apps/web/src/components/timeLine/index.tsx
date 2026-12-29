import { Timeline, TimelineState } from '@xzdarcy/react-timeline-editor';
import {
  AudioOutlined,
  FileImageOutlined,
  FileTextOutlined,
  FontSizeOutlined,
  FilterOutlined,
} from '@ant-design/icons';
import {
  MATERIAL_TYPE,
  IVideoTrackItem,
  IAudioTrackItem,
  IPhotoTrackItem,
  ISubtitleTrackItem,
  ITextTrackItem,
  IFilterTrackItem,
} from '@clipwiz/shared';
import { convertTrackInfoToTimelineRow, convertTimelineRowsToTrackInfo } from './convert';
import './index.less';
import { CustomTimelineAction, CustomTimelineRow, mockEffect } from './mock';
import { useRef, useState, useEffect } from 'react';
import { VideoTrackImg } from './videoTrackImg';
import { eventBus, trimSourceFromLeft } from '../../utils';
import { useEditorStore } from '../../store/editorStore';
import TimelineToolbar, { MIN_ZOOM, MAX_ZOOM } from './TimelineToolbar';
import TrackHeaderList from './TrackHeaderList';


const TimeLine = () => {
  const timelineState = useRef<TimelineState | null>(null);
  const domRef = useRef<HTMLDivElement | null>(null);

  const {
    trackInfo,
    trackInfoVersion,
    setTrackInfo,
    setSelectedActionId,
    setSelectedAction,
    selectedTransitionKey,
    setSelectedTransitionKey,
    setCurrentTime,
    selectedActionId,
  } = useEditorStore();

  const [editorData, setEditorData] = useState<CustomTimelineRow[]>(() =>
    trackInfo ? convertTrackInfoToTimelineRow(trackInfo) : []
  );
  const [zoomLevel, setZoomLevel] = useState(1);

  const updateZoom = (nextZoom: number) => {
    setZoomLevel(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom)));
  };

  // Re-derive editorData whenever the committed protocol changes (load / delete / external update)
  useEffect(() => {
    if (!trackInfo) return;
    setEditorData(convertTrackInfoToTimelineRow(trackInfo));
  }, [trackInfoVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const timelineContainerRef = useRef<HTMLDivElement | null>(null);

  // DOM event delegation: click on .timeline-editor-action -> add active class
  useEffect(() => {
    const container = timelineContainerRef.current;
    if (!container) return;

    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // 工具栏与轨道头按钮的点击不能清空选中态，否则按钮在 onClick 前已被禁用
      if (target.closest('.timeline-function-bar, .timeline-list-item__action')) return;
      const actionEl = target.closest('.timeline-editor-action') as HTMLElement | null;

      // Remove old active
      container.querySelectorAll('.timeline-editor-action--active').forEach((el) => el.classList.remove('timeline-editor-action--active'));

      if (actionEl) {
        actionEl.classList.add('timeline-editor-action--active');
        const actionContent = actionEl.querySelector('[data-action-id]') as HTMLElement | null;
        const actionId = actionContent?.dataset.actionId;
        const trackId = actionContent?.dataset.trackId;
        if (actionId && trackId) {
          setSelectedAction(trackId, actionId);
        } else if (actionId) {
          setSelectedActionId(actionId);
        }
      } else {
        setSelectedActionId(null);
      }
    };

    container.addEventListener('click', handleClick);
    return () => container.removeEventListener('click', handleClick);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 选中态也可能来自时间轴以外（如右侧字幕列表），这里按 store 同步高亮
  useEffect(() => {
    const container = timelineContainerRef.current;
    if (!container) return;
    container.querySelectorAll('.timeline-editor-action').forEach((el) => {
      const id = (el.querySelector('[data-action-id]') as HTMLElement | null)?.dataset.actionId;
      el.classList.toggle('timeline-editor-action--active', !!selectedActionId && id === selectedActionId);
    });
  }, [selectedActionId, editorData]);

  // Timeline engine event wiring
  useEffect(() => {
    const onPause = () => timelineState.current?.pause();
    const onPlay = () => {
      if (!trackInfo) return;
      timelineState.current?.play({ endTime: trackInfo.duration / 1000 } as any);
    };
    const onSeek = (time: number) => timelineState.current?.setTime(time);

    eventBus.on('video:pause', onPause);
    eventBus.on('video:play', onPlay);
    eventBus.on('video:seek', onSeek);

    if (timelineState.current) {
      timelineState.current.listener.on('afterSetTime', ({ time }: { time: number }) => {
        eventBus.emit('time:update', time);
        setCurrentTime(time);
      });
    }

    return () => {
      eventBus.off('video:pause', onPause);
      eventBus.off('video:play', onPlay);
      eventBus.off('video:seek', onSeek);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const commitToStore = (
    rows: CustomTimelineRow[],
    clearVideoTransitions = false,
    sourcePatch: { id: string; fromTime: number } | null = null,
  ) => {
    if (!trackInfo) return;
    const converted = convertTimelineRowsToTrackInfo(rows, trackInfo);
    // 拖动左边缘裁剪时同步素材入点（convert 只更新时间轴上的起止时间）
    const newInfo = !sourcePatch ? converted : {
      ...converted,
      tracks: converted.tracks.map((track) => ({
        ...track,
        children: (track.children as any[]).map((child) =>
          child.id === sourcePatch.id ? { ...child, fromTime: sourcePatch.fromTime } : child
        ),
      })) as typeof converted.tracks,
    };
    if (!clearVideoTransitions) {
      setTrackInfo(newInfo);
      return;
    }
    setTrackInfo({
      ...newInfo,
      tracks: newInfo.tracks.map((track) => {
        if (track.trackType !== MATERIAL_TYPE.VIDEO) return track;
        return {
          ...track,
          children: (track.children as IVideoTrackItem[]).map((child) => ({
            ...child,
            transitionIn: undefined,
            transitionOut: undefined,
          })),
        };
      }) as typeof newInfo.tracks,
    });
  };

  /**
   * After a video clip is moved or resized, sort all clips by start time and
   * close every gap/overlap so that clip[i].end === clip[i+1].start for all i.
   * Each clip's duration is preserved; only its position shifts.
   * The first clip (leftmost) keeps its current start position as the anchor.
   */
  const normalizeVideoTrack = (
    rows: CustomTimelineRow[],
    changedRowId: string,
  ): CustomTimelineRow[] => {
    return rows.map((row) => {
      if (row.id !== changedRowId) return row;
      if (!row.actions.some((a) => a.effectId === MATERIAL_TYPE.VIDEO)) return row;

      const sorted = [...row.actions].sort((a, b) => a.start - b.start);

      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        const duration = curr.end - curr.start;
        sorted[i] = { ...curr, start: prev.end, end: prev.end + duration };
      }

      return { ...row, actions: sorted };
    });
  };

  if (!trackInfo) return null;

  return (
    <div
      ref={timelineContainerRef}
      className="time-line"
    >
      <TimelineToolbar zoomLevel={zoomLevel} onZoomChange={updateZoom} />
      <div className="timeline-editor-area">
        <TrackHeaderList
          tracks={trackInfo.tracks}
          listRef={domRef}
          onScroll={(e) => {
            timelineState.current?.setScrollTop((e.target as HTMLDivElement).scrollTop);
          }}
        />

        <Timeline
        ref={timelineState}
        autoScroll={true}
        style={{ width: '100%', height: '100%' }}
        onScroll={({ scrollTop }) => { if (domRef.current) domRef.current.scrollTop = scrollTop; }}
        scale={1 / zoomLevel}
        scaleSplitCount={25}
        getScaleRender={(seconds) => {
          const fps = trackInfo.fps || 25;
          return zoomLevel < 1
            ? `${Math.round(seconds * fps)}f`
            : `${Number(seconds.toFixed(2))}s`;
        }}
        editorData={editorData}
        effects={mockEffect}
        onChange={(data) => {
          setEditorData(data as CustomTimelineRow[]);
        }}
        onActionMoveEnd={({ row, action, start, end }) => {
          const patched = editorData.map((r) =>
            r.id !== row.id
              ? r
              : {
                  ...r,
                  actions: r.actions.map((a) =>
                    a.id !== action.id ? a : { ...a, start, end }
                  ),
                }
          );
          const updated = normalizeVideoTrack(patched, row.id);
          setEditorData(updated);
          commitToStore(updated, true);
        }}
        onActionResizeEnd={({ row, action, start, end, dir }) => {
          let nextStart = start;
          let sourcePatch: { id: string; fromTime: number } | null = null;
          if (dir === 'left') {
            const item = (trackInfo.tracks.find((t) => t.trackId === row.id)?.children as any[] | undefined)
              ?.find((c) => c.id === action.id);
            const trimmed = item ? trimSourceFromLeft(item, item.startTime, start * 1000) : null;
            if (trimmed) {
              nextStart = trimmed.startMs / 1000;
              sourcePatch = { id: action.id, fromTime: trimmed.fromTime };
            }
          }
          const patched = editorData.map((r) =>
            r.id !== row.id
              ? r
              : {
                  ...r,
                  actions: r.actions.map((a) =>
                    a.id !== action.id ? a : { ...a, start: nextStart, end }
                  ),
                }
          );
          const updated = normalizeVideoTrack(patched, row.id);
          setEditorData(updated);
          commitToStore(updated, true, sourcePatch);
        }}
        onClickAction={undefined}
        onClickRow={undefined}
        getActionRender={(action) => {
          const trackItem = (action as CustomTimelineAction).data as
            | IVideoTrackItem
            | IAudioTrackItem
            | IPhotoTrackItem
            | null;
          const effectId = action.effectId as string;

          const trackId = ((action as CustomTimelineAction).data as any)?._trackId as string | undefined;
          const actionAttrs = { 'data-action-id': action.id, 'data-track-id': trackId };

          const renderers: Record<string, () => React.ReactNode> = {
            [MATERIAL_TYPE.VIDEO]: () => (
              <div className="action-content" {...actionAttrs}>
                <VideoTrackImg
                  videoTrackItem={trackItem as IVideoTrackItem} pixelsPerSecond={160 * zoomLevel}
                  selectedTransitionKey={selectedTransitionKey}
                  onTransitionClick={(key) => setSelectedTransitionKey(key)}
                />
              </div>
            ),
            [MATERIAL_TYPE.BGM_AUDIO]: () => (
              <div className="effect-item-audio action-content" {...actionAttrs}>
                <AudioOutlined />
                {(trackItem as IAudioTrackItem)?.title}
              </div>
            ),
            [MATERIAL_TYPE.SOUND_AUDIO]: () => (
              <div className="effect-item-audio action-content" {...actionAttrs}>
                <AudioOutlined />
                {(trackItem as IAudioTrackItem)?.title}
              </div>
            ),
            [MATERIAL_TYPE.PHOTO]: () => (
              <div className="effect-item-photo action-content" {...actionAttrs}>
                <FileImageOutlined />
                {(trackItem as IPhotoTrackItem)?.desc || '图片'}
              </div>
            ),
            [MATERIAL_TYPE.SUBTITLE]: () => (
              <div className="effect-item-subtitle action-content" {...actionAttrs}>
                <FileTextOutlined />
                {(trackItem as unknown as ISubtitleTrackItem)?.text || '字幕'}
              </div>
            ),
            [MATERIAL_TYPE.TEXT]: () => (
              <div className="effect-item-text action-content" {...actionAttrs}>
                <FontSizeOutlined />
                {(trackItem as unknown as ITextTrackItem)?.text || '文本'}
              </div>
            ),
            [MATERIAL_TYPE.FILTER]: () => (
              <div className="effect-item-filter action-content" {...actionAttrs}>
                <FilterOutlined />
                {(trackItem as unknown as IFilterTrackItem)?.name || '滤镜'}
              </div>
            ),
          };

          return renderers[effectId]?.() || null;
        }}
        />
      </div>
    </div>
  );
};

export default TimeLine;
