import { useSyncExternalStore } from 'react'

export interface MenuItem {
  type: 'item'
  label: string
  zh?: string
  hotkey?: string
  disabled?: boolean
  checked?: boolean
  phoneToggle?: boolean
  submenu?: boolean
  onSelect: () => void
}

export interface MenuSeparator {
  type: 'separator'
  phoneGroup?: [string, string]
}

export type MenuEntry = MenuItem | MenuSeparator

export interface MenuState {
  title?: string
  x: number
  y: number
  items: MenuEntry[]
}

let menu: MenuState | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function openMenu(x: number, y: number, items: MenuEntry[], title?: string) {
  menu = { x, y, items, title }
  emit()
}

export function closeMenu() {
  if (!menu) return
  menu = null
  emit()
}

export function useMenuState() {
  return useSyncExternalStore(subscribe, () => menu)
}


/** Reuse the desktop menu order, action callbacks and enablement on the phone.
 * A named separator starts a group that ends at the next separator. */
export function phoneGroups(entries: MenuEntry[], enter: (title: [string, string], group: MenuEntry[]) => void) {
  const items: MenuEntry[] = []
  let group: MenuEntry[] | undefined
  for (const entry of entries) {
    if (entry.type === 'separator') {
      group = undefined
      const title = entry.phoneGroup
      if (title) {
        const children: MenuEntry[] = []
        group = children
        items.push({ type: 'item', label: title[0], zh: title[1], submenu: true, onSelect: () => enter(title, children) })
      } else if (items.length && items.at(-1)?.type !== 'separator') items.push(entry)
    } else (group ?? items).push(entry)
  }
  return items
}
