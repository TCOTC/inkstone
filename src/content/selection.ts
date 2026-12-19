/**
 * 当前选区解析（含 Shadow DOM）。
 *
 * 选区落在影子树里时，`window.getSelection()` 给的是**被重定向到文档树**的那一份：
 * 边界挂在宿主上方的轻 DOM 节点上（例：B 站评论区是 `#commentapp` 的 0 偏移），
 * `getClientRects()` 为空、`Range#toString()` 是空串。真实位置只保存在持有选区那个
 * `ShadowRoot` 的 `getSelection()` 里（Chrome 的非标准接口）。
 * 不取那一份，工具条只能按兜底坐标摆，位置会跑到别处。
 *
 * 选区在影子树里还有第二种形态：边界停在某一棵树的轻 DOM 上，但中间跨过了嵌套的
 * 自定义组件（如 `<bili-rich-text>`，文字在它自己的影子树里）。这种范围内
 * `Range#toString()` 只剩空白，可浏览器照样把组件里的文字画成选中（三击整行就是这样），
 * 所以要按合成树重新收文本，见 `selectedText`。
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
  /** 选中文字的原文（非空白），含聚合影子树里的文字。 */
  text: string
  /** 反向选择（从后往前拖）。 */
  backward: boolean
}

/** 这些元素里的文字不算「选中文本」（和浏览器复制时一样跳过去）。 */
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'])

/** 节点在合成树里的全部文字：钻进影子树，跳过脚本与样式。 */
function composedTextUnder(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data
  if (node.nodeType === Node.ELEMENT_NODE) {
    const element = node as Element
    if (SKIP_TAGS.has(element.nodeName)) return ''
    if (element.shadowRoot) return composedTextUnder(element.shadowRoot)
  }
  let out = ''
  for (let child = node.firstChild; child; child = child.nextSibling) {
    out += composedTextUnder(child)
  }
  return out
}

/**
 * Range 的选中文本，会**穿透影子树**。
 *
 * 快路径直接用 `range.toString()`（绝大多数选区）：只有它空白时，才说明文字可能
 * 藏在嵌套的影子树里，改走合成树遍历。
 *
 * 合成树遍历的判定口径：对边界树里每个节点，用它与兄弟节点的下标组成边界点
 * `(parent, index)`，再拿 `range.comparePoint` 判「在选区前 / 在选区内 / 在选区后」：
 * - 整棵落在选区内的元素：直接收它的全部文本（含影子树）；
 * - 压着边界（边界落在它的子节点之间）的元素与文本节点：继续往下走 / 按偏移切片。
 * `comparePoint` 只认边界树里的节点，影子树里的节点不参与判定，所以不会抛错。
 */
function composedTextInRange(range: Range): string {
  const root = range.commonAncestorContainer
  if (!root || root.nodeType === Node.TEXT_NODE) return ''
  let out = ''

  const visitChildren = (parent: Node): void => {
    for (let node = parent.firstChild, index = 0; node; node = node.nextSibling, index += 1) {
      // 选区前：整棵跳过；选区后：后面的兄弟也不必再看。
      const head = range.comparePoint(parent, index)
      const tail = range.comparePoint(parent, index + 1)
      if (tail === -1) continue
      if (head === 1) return

      if (node.nodeType === Node.TEXT_NODE) {
        const text = node as Text
        const from =
          head === -1 ? (range.startContainer === text ? range.startOffset : 0) : 0
        const to =
          tail === 1 ? (range.endContainer === text ? range.endOffset : text.length) : text.length
        if (to > from) out += text.data.slice(from, to)
        continue
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue
      if (head === 0 && tail === 0) {
        out += composedTextUnder(node)
        continue
      }
      visitChildren(node)
    }
  }

  visitChildren(root)
  return out
}

/** 选区的选中文本：`range.toString()` 空白时按合成树再收一遍。 */
export function selectedText(range: Range): string {
  const direct = range.toString()
  if (direct.trim().length > 0) return direct
  if (range.collapsed) return ''
  // 合成树这条路的首尾空白是模板换行缩进，不是用户看见的选区内容。
  return composedTextInRange(range).trim()
}

/** 选区内有非空白文字：只有这样的选区才值得弹工具条。 */
function hasSelectedText(selection: ShadowSelection): boolean {
  if (selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (range.collapsed) return false
  return selectedText(range as Range).trim().length > 0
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

  const text = selectedText(range)
  if (text.trim().length === 0) return null
  return {selection, range, text, backward: isBackwardSelection(selection)}
}
