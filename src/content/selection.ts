/**
 * 当前选区解析（含 Shadow DOM）。
 *
 * 选区落在影子树里时，`window.getSelection()` 给的是**被重定向到文档树**的那一份：
 * 边界挂在宿主上方的轻 DOM 节点上（例：B 站评论区是 `#commentapp` 的 0 偏移），
 * `getClientRects()` 为空、`Range#toString()` 是空串。真实位置只保存在持有选区那个
 * `ShadowRoot` 的 `getSelection()` 里（Chrome 的非标准接口）。
 * 不取那一份，工具条只能按兜底坐标摆，位置会跑到别处。
 */
import {isBackwardSelection} from './geometry'

/** 选区对象里解析用到的部分。DOM `Selection` 与测试替身都满足。 */
export interface ShadowSelection {
  readonly rangeCount: number
  getRangeAt(index: number): ShadowRange
  toString(): string
}

/** 选区 Range 里解析用到的部分。 */
export interface ShadowRange {
  readonly collapsed: boolean
  toString(): string
}

/** 影子树搜索用到的最小接口：`Element` / `ShadowRoot` 与测试替身都满足。 */
export interface ShadowRootLike {
  getSelection?(): ShadowSelection | null
  readonly children: ArrayLike<ShadowHostLike>
}

export interface ShadowHostLike {
  readonly shadowRoot: ShadowRootLike | null
  readonly children: ArrayLike<ShadowHostLike>
}

export interface ActiveSelection {
  /** 承载选区的那个 `Selection`（选区在影子树里时就是那个影子根的）。清选区要用它。 */
  selection: Selection
  /** 选区真实落点的 Range（不是被重定向的文档级范围）。 */
  range: Range
  /** 选中文字的原文（非空白）。 */
  text: string
  /** 反向选择（从后往前拖）。 */
  backward: boolean
}

/** 选区内有非空白文字：只有这样的选区才值得弹工具条。 */
function hasSelectedText(selection: ShadowSelection): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (range.collapsed) return false
  return range.toString().trim().length > 0
}

function pushChildren(stack: ShadowHostLike[], children: ArrayLike<ShadowHostLike>): void {
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const child = children[i]
    if (child) stack.push(child)
  }
}

/**
 * 在 `host` 的子树里（同时钻 open shadow root）找真正持有选区的 `ShadowRoot`。
 *
 * 选区只在最内层那个影子根上是非折叠的，外层影子根的 `getSelection()` 都是空选区，
 * 所以沿树走一圈找到就返回。用显式栈而不是递归：深页面的 DOM 层级可能很深。
 */
export function findShadowSelectionIn(host: ShadowHostLike): ShadowSelection | null {
  const stack: ShadowHostLike[] = [host]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) continue
    const root = current.shadowRoot
    if (root) {
      const selection = root.getSelection?.() ?? null
      if (selection && hasSelectedText(selection)) return selection
      pushChildren(stack, root.children)
    }
    pushChildren(stack, current.children)
  }
  return null
}

/**
 * 文档级选区被重定向后没有矩形：真正那份在 startContainer 所在元素下面的某个影子树里。
 */
function shadowSelectionOf(range: Range): ShadowSelection | null {
  const node = range.startContainer
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  if (!element) return null
  return findShadowSelectionIn(element as unknown as ShadowHostLike)
}

/**
 * 读当前选区，没有可用的选区时返回 null。
 *
 * 正常选区直接用 `window.getSelection()`；文档级范围没有矩形时再看影子树
 * （个别 `display: contents` 也会没有矩形：找不到影子选区就退回原样，行为与以前一致）。
 */
export function activeSelection(): ActiveSelection | null {
  const doc = window.getSelection()
  if (!doc || doc.rangeCount === 0) return null

  let selection: Selection = doc
  let range: Range = doc.getRangeAt(0)
  if (range.getClientRects().length === 0) {
    const shadow = shadowSelectionOf(range)
    if (shadow) {
      selection = shadow as unknown as Selection
      range = selection.getRangeAt(0)
    }
  }

  const text = selection.toString()
  if (text.trim().length === 0) return null
  return {selection, range, text, backward: isBackwardSelection(selection)}
}
