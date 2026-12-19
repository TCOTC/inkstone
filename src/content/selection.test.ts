import assert from 'node:assert/strict'
import test from 'node:test'

import {
  findShadowSelectionIn,
  type ShadowHostLike,
  type ShadowRange,
  type ShadowRootLike,
  type ShadowSelection
} from './selection'

function range(text: string, collapsed = false): ShadowRange {
  return {collapsed, toString: () => text}
}

function selection(...ranges: ShadowRange[]): ShadowSelection {
  return {
    rangeCount: ranges.length,
    getRangeAt: (index) => {
      const picked = ranges[index]
      if (!picked) throw new RangeError('out of range')
      return picked
    },
    toString: () => ranges.map((item) => item.toString()).join('')
  }
}

function shadowRoot(
  children: ShadowHostLike[],
  selected: ShadowSelection | null = null
): ShadowRootLike {
  return {getSelection: () => selected, children}
}

function host(
  children: ShadowHostLike[] = [],
  shadow: ShadowRootLike | null = null
): ShadowHostLike {
  return {shadowRoot: shadow, children}
}

test('findShadowSelectionIn：跳过外层的空选区，取最内层持有文字的那个影子根', () => {
  const deep = shadowRoot([], selection(range('做出来吧')))
  const middle = shadowRoot([host([], deep)], selection(range('', true)))
  const outer = shadowRoot([host([], middle)], selection(range('', true)))
  const found = findShadowSelectionIn(host([], outer))
  assert.equal(found?.toString(), '做出来吧')
})

test('findShadowSelectionIn：轻 DOM 子节点里的宿主也会被找到', () => {
  const tree = host([host(), host([], shadowRoot([], selection(range('ok'))))])
  assert.equal(findShadowSelectionIn(tree)?.toString(), 'ok')
})

test('findShadowSelectionIn：空选区与只选空白的影子根都不算', () => {
  const tree = host(
    [],
    shadowRoot(
      [
        host([], shadowRoot([], selection(range('x', true)))),
        host([], shadowRoot([], selection(range('   '))))
      ],
      selection(range('外层', true))
    )
  )
  assert.equal(findShadowSelectionIn(tree), null)
})

test('findShadowSelectionIn：没有影子树、或影子根没有 getSelection 时返回 null', () => {
  assert.equal(findShadowSelectionIn(host()), null)
  assert.equal(findShadowSelectionIn(host([], {children: []})), null)
})

test('findShadowSelectionIn：层级很深也不会爆栈', () => {
  let node = host([], shadowRoot([], selection(range('deep'))))
  for (let i = 0; i < 20000; i += 1) node = host([node])
  assert.equal(findShadowSelectionIn(node)?.toString(), 'deep')
})
