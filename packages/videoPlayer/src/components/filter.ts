import type { Editor } from '../index'
import { IFilterTrackItem, TIME_CONFIG } from '@clipwiz/shared'
import VideoContext from '../videocontext';
import { loadCubeLut } from '../utils/cubeLut.js'

export interface FilterEffect {
  effectNode: any
  startTime: number  // 秒
  endTime: number    // 秒
  active: boolean
  /** LUT 纹理加载完成前不接入渲染，避免画面闪成空纹理 */
  ready: boolean
  routedNodes: Map<any, number>  // node -> 原始 zIndex
}

/**
 * 3D LUT 调色：LUT 以 (N×N)×N 的 2D 纹理传入（见 utils/cubeLut.ts），
 * 片元着色器手动做三线性插值（纹理为 NEAREST 采样），与导出端 ffmpeg lut3d interp=trilinear 一致。
 * 纹理上传时开启了 UNPACK_FLIP_Y，所以第 g 行对应 v = 1 - (g + 0.5) / N。
 */
const LUT_FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D u_image;
uniform sampler2D u_lut;
uniform float u_size;
varying vec2 v_texCoord;

vec3 lutAt(vec3 idx) {
  float x = (idx.r + idx.b * u_size + 0.5) / (u_size * u_size);
  float y = 1.0 - (idx.g + 0.5) / u_size;
  return texture2D(u_lut, vec2(x, y)).rgb;
}

void main() {
  vec4 color = texture2D(u_image, v_texCoord);
  vec3 p = clamp(color.rgb, 0.0, 1.0) * (u_size - 1.0);
  vec3 i0 = floor(p);
  vec3 i1 = min(i0 + 1.0, vec3(u_size - 1.0));
  vec3 f = p - i0;
  vec3 c00 = mix(lutAt(vec3(i0.r, i0.g, i0.b)), lutAt(vec3(i1.r, i0.g, i0.b)), f.r);
  vec3 c10 = mix(lutAt(vec3(i0.r, i1.g, i0.b)), lutAt(vec3(i1.r, i1.g, i0.b)), f.r);
  vec3 c01 = mix(lutAt(vec3(i0.r, i0.g, i1.b)), lutAt(vec3(i1.r, i0.g, i1.b)), f.r);
  vec3 c11 = mix(lutAt(vec3(i0.r, i1.g, i1.b)), lutAt(vec3(i1.r, i1.g, i1.b)), f.r);
  vec3 c0 = mix(c00, c10, f.g);
  vec3 c1 = mix(c01, c11, f.g);
  gl_FragColor = vec4(mix(c0, c1, f.b), color.a);
}
`

const createLutEffect = (editor: Editor, cubeUrl: string, filter: FilterEffect) => {
  // VideoContext 只在创建节点时识别 Image 类型的属性并分配纹理单元，所以先放一个空 Image，加载完再赋 src
  const lutImage = new Image()
  // d.ts 里的 EffectNode 没有声明 setProperty，运行时由 VideoContext 提供
  const effectNode: any = editor.videoCtx.effect({
    title: 'LUT',
    description: '3D LUT color grading',
    vertexShader: VideoContext.DEFINITIONS.MONOCHROME.vertexShader,
    fragmentShader: LUT_FRAGMENT_SHADER,
    properties: {
      u_lut: { type: 'uniform', value: lutImage },
      u_size: { type: 'uniform', value: 2 },
    },
    inputs: ['u_image'],
  })
  loadCubeLut(cubeUrl)
    .then(({ size, dataUrl }) => {
      lutImage.onload = () => {
        if (editor.isDestroyed) return
        effectNode.setProperty("u_size", size)
        filter.ready = true
        editor.draw()
      }
      lutImage.src = dataUrl
    })
    .catch((err) => console.warn('[filter] LUT 加载失败，该滤镜不生效:', cubeUrl, err))
  return effectNode
}

/**
 * 注册滤镜到 Editor，由 Editor.manageFilters() 统一在每帧调度。
 * 有 cubeUrl 时按 LUT 调色；旧数据没有 cubeUrl 时保持原来的黑白效果（导出端同样处理）。
 */
export const addFilter = (editor: Editor, _trackId: string, item: IFilterTrackItem): void => {
  const filter: FilterEffect = {
    effectNode: null,
    startTime: item.startTime / TIME_CONFIG.MILL_TIME_CONVERSION,
    endTime: item.endTime / TIME_CONFIG.MILL_TIME_CONVERSION,
    active: false,
    ready: !item.cubeUrl,
    routedNodes: new Map(),
  }
  // 不在此处 connect destination，由 manageFilters 在激活时以正确 zIndex 接入
  filter.effectNode = item.cubeUrl
    ? createLutEffect(editor, item.cubeUrl, filter)
    : editor.videoCtx.effect(VideoContext.DEFINITIONS.MONOCHROME)
  editor.filterEffects.push(filter)
}

/** 将滤镜稳定地路由到当前视频节点。effect 节点只允许一个输入。 */
export const syncFilterRoute = (
  editor: Editor,
  filter: FilterEffect,
  node: any,
): void => {
  const routedNode = filter.routedNodes.keys().next().value
  if (routedNode === node) return

  filter.effectNode.disconnect(editor.videoCtx.destination)
  filter.routedNodes.forEach((originalZIndex: number, routed: any) => {
    routed.disconnect(filter.effectNode)
    routed.connect(editor.videoCtx.destination, originalZIndex)
  })
  filter.routedNodes.clear()

  if (!node) return
  const conns: any[] = (editor.videoCtx as any)._renderGraph.getZIndexInputsForNode(editor.videoCtx.destination)
  const conn = conns.find((candidate: any) => candidate.source === node)
  // 视频节点优先使用固定 zIndex；转场中节点可能未直连 destination
  const originalZIndex = node.id && editor.videoZIndexMap.has(node.id)
    ? editor.getVideoZIndex(node.id)
    : (conn ? conn.zIndex : 0)
  node.disconnect()
  node.connect(filter.effectNode)
  filter.effectNode.connect(editor.videoCtx.destination, originalZIndex)
  filter.routedNodes.set(node, originalZIndex)
}
