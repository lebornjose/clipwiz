import { Editor } from '@clipwiz/videoPlayer'
import { useEffect, useRef, useState } from 'react'
import VideoControls from './VideoControls'
import './index.less'
import { eventBus, formatAspectRatio, applyMutedVolume, removeHiddenTracks } from '../../utils'
import { useEditorStore } from '../../store/editorStore'
import type { Transform, IAudioTrackItem, ISubtitleTrackItem, ITextTrackItem } from '@clipwiz/shared'


const VideoPlayer = () => {
  const editorRef = useRef<Editor | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const isPlayingRef = useRef(false)
  // 播放器最新时间（秒）；重建 Editor 时用它恢复进度，保持与时间轴游标一致
  const currentTimeRef = useRef(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)
  const [isMuted, setIsMuted] = useState(false)
  // 预览画布 WebGL 上下文丢失后递增，重新挂载一个新的 <canvas> 并重建 Editor
  const [canvasKey, setCanvasKey] = useState(0)

  const { trackInfo, trackInfoVersion } = useEditorStore()

  // Wire time:update once (editorRef is always current via ref)
  useEffect(() => {
    const onTimeUpdate = (time: number) => {
      editorRef.current?.seek(time)
    }
    eventBus.on('time:update', onTimeUpdate)
    return () => eventBus.off('time:update', onTimeUpdate)
  }, [])

  useEffect(() => {
    const onTransformUpdate = ({ id, transform }: { id: string; transform: Transform }) => {
      editorRef.current?.setNodeTransform(id, transform)
    }
    eventBus.on('transform:update', onTransformUpdate)
    return () => eventBus.off('transform:update', onTransformUpdate)
  }, [])

  useEffect(() => {
    const onAudioUpdate = ({ id, patch }: { id: string; patch: Partial<IAudioTrackItem> }) => {
      editorRef.current?.setAudioNodeProps(id, patch)
    }
    eventBus.on('audio:update', onAudioUpdate)
    return () => eventBus.off('audio:update', onAudioUpdate)
  }, [])

  useEffect(() => {
    const onSubtitleUpdate = ({ id, patch }: { id: string; patch: Partial<ISubtitleTrackItem> }) => {
      editorRef.current?.setSubtitleNodeProps(id, patch)
    }
    eventBus.on('subtitle:update', onSubtitleUpdate)
    return () => eventBus.off('subtitle:update', onSubtitleUpdate)
  }, [])

  useEffect(() => {
    const onTextUpdate = ({ id, patch }: { id: string; patch: Partial<ITextTrackItem> }) => {
      editorRef.current?.setTextNodeProps(id, patch)
    }
    eventBus.on('text:update', onTextUpdate)
    return () => eventBus.off('text:update', onTextUpdate)
  }, [])

  // Reinitialize editor whenever the committed protocol version changes
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !trackInfo) return

    // Destroy previous editor
    editorRef.current?.destroy()
    editorRef.current = null

    if (isPlayingRef.current) eventBus.emit('video:pause')
    isPlayingRef.current = false
    setIsPlaying(false)
    const totalDuration = trackInfo.duration / 1000
    const resumeTime = Math.max(0, Math.min(currentTimeRef.current, totalDuration))
    setDuration(totalDuration)

    // Spread tracks into a new array so the Editor's in-place .reverse() call
    // does not mutate the shared store object.
    // removeHiddenTracks：隐藏的轨道/片段不进入预览（与导出一致）。
    // applyMutedVolume：SDK 不读取 muted，静音片段以音量 0 交给播放器。
    const editor = new Editor({
      canvas,
      trackInfo: { ...trackInfo, tracks: applyMutedVolume(removeHiddenTracks(trackInfo.tracks)) },
      setState: () => { /* intentionally empty */ },
      setProgress: (time: number) => {
        currentTimeRef.current = time
        setCurrentTime(time)
        if (isPlayingRef.current && time >= totalDuration) {
          isPlayingRef.current = false
          setIsPlaying(false)
          eventBus.emit('video:pause')
        }
      },
    })

    editorRef.current = editor
    // 编辑后重建 Editor 时停留在原来的时间点，而不是回到 0（否则播放器与时间轴游标错位）
    editor.seek(resumeTime)
    // 兜底：上下文被浏览器回收（如 WebGL 上下文数量超限）时，换一个新 canvas 重建，避免一直黑屏
    const onContextLost = (event: Event) => {
      event.preventDefault()
      console.warn('[VideoPlayer] WebGL context lost, rebuilding editor')
      if (isPlayingRef.current) eventBus.emit('video:pause')
      setCanvasKey((key) => key + 1)
    }
    canvas.addEventListener('webglcontextlost', onContextLost)
    return () => {
      canvas.removeEventListener('webglcontextlost', onContextLost)
      editor.destroy()
      if (editorRef.current === editor) editorRef.current = null
    }
  }, [trackInfoVersion, canvasKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // 播放/暂停
  const togglePlay = () => {
    if (!editorRef.current) return

    if (isPlaying) {
      isPlayingRef.current = false
      editorRef.current.pause()
      eventBus.emit('video:pause')
    } else {
      isPlayingRef.current = true
      // 若已播放到末尾，先将时间轴游标归零，再开始播放
      if (currentTime >= duration) {
        setCurrentTime(0)
        eventBus.emit('video:seek', 0)
      }
      editorRef.current.play()
      eventBus.emit('video:play')
    }
    setIsPlaying(!isPlaying)
  }

  // 音量控制
  const handleVolumeChange = (value: number) => {
    if (!editorRef.current) return
    setVolume(value)
    editorRef.current.setVolume(value)
    if (value === 0) {
      setIsMuted(true)
    } else {
      setIsMuted(false)
    }
  }

  // 静音切换
  const toggleMute = () => {
    if (!editorRef.current) return

    if (isMuted) {
      setIsMuted(false)
      setVolume(1)
      editorRef.current.setVolume(1)
    } else {
      setIsMuted(true)
      editorRef.current.setVolume(0)
    }
  }

  // 进度条拖动
  const handleProgressChange = (value: number) => {
    if (!editorRef.current) return
    setCurrentTime(value)
    editorRef.current.seek(value)
    eventBus.emit('video:seek', value);
    // editorRef.current.setProcess(value)
  }

  const width = trackInfo?.width ?? 1280
  const height = trackInfo?.height ?? 720
  const aspectRatioLabel = formatAspectRatio(width, height)

  return (
    <div className='video-player-container'>
      <div className='video-player-header'>
        <span className='video-player-header__title'>播放器</span>
        <span className='video-player-header__meta'>{`${width} × ${height}`}</span>
      </div>
      <div className='video-wrapper'>
        <div className='video-stage'>
          <div
            className='video-frame'
            style={{ aspectRatio: `${width} / ${height}` }}
          >
            <canvas
              key={canvasKey}
              ref={canvasRef}
              className='video-canvas'
              width={width}
              height={height}
            />
          </div>
        </div>

        <VideoControls
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={duration}
          volume={volume}
          isMuted={isMuted}
          aspectRatioLabel={aspectRatioLabel}
          onPlayPause={togglePlay}
          onProgressChange={handleProgressChange}
          onVolumeChange={handleVolumeChange}
          onToggleMute={toggleMute}
        />
      </div>
    </div>
  )
}

export default VideoPlayer
