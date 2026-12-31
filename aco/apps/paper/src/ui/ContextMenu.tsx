import { ui as uiText } from '../i18n'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { chinese, Circle, label, usePhoneLayout } from '../phone/controls'
import { PhoneIcon } from '../phone/PhoneIcon'
import { closeMenu, phoneGroups, useMenuState, type MenuItem, type MenuState } from './menuStore'

const MARGIN = 8

function actionableIndexes(menu: MenuState) {
  const out: number[] = []
  menu.items.forEach((entry, index) => {
    if (entry.type === 'item' && !entry.disabled) out.push(index)
  })
  return out
}

export function ContextMenu() {
  const root = useMenuState()
  const phone = usePhoneLayout()
  const translate = phone && chinese()
  const ref = useRef<HTMLDivElement>(null)
  const [branch, setBranch] = useState<{ parent: MenuState; page: MenuState }>()
  const start = useMemo(() => {
    if (!root || !phone) return root
    const items = phoneGroups(root.items, ([en, zh], children) => {
      setBranch({ parent: root, page: { ...root, title: label(en, zh), items: children } })
    })
    return { ...root, items }
  }, [root, phone])
  const nested = branch && branch.parent === root
  const menu = nested ? branch.page : start
  const parentScroll = useRef(0)
  const activeRef = useRef(-1)
  const [active, setActive] = useState(-1)
  const [placed, setPlaced] = useState<{ menu: MenuState; x: number; y: number } | null>(null)

  const position = placed && placed.menu === menu ? placed : null
  const phoneOpen = phone && !!menu
  const highlight = useCallback((index: number) => {
    activeRef.current = index
    setActive(index)
  }, [])

  useLayoutEffect(() => {
    if (!phoneOpen) return
    const trigger = document.activeElement
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected &&
        (document.activeElement === document.body || document.activeElement?.closest('.pd-menu, .pd-menu-dismiss'))) {
        trigger.focus({ preventScroll: true })
      }
      parentScroll.current = 0
    }
  }, [phoneOpen])

  useLayoutEffect(() => {
    highlight(-1)
    if (!menu) return
    const el = ref.current
    if (!el) return
    el.scrollTop = nested ? 0 : parentScroll.current
    if (!nested) parentScroll.current = 0
    if (phone) {
      el.focus({ preventScroll: true })
      return
    }
    // menu-pop starts scaled down. Use the full layout box so the final
    // rows of a scrollable menu remain inside the viewport after it expands.
    const x = Math.max(MARGIN, Math.min(menu.x, window.innerWidth - el.offsetWidth - MARGIN))
    const y = Math.max(MARGIN, Math.min(menu.y, window.innerHeight - el.offsetHeight - MARGIN))
    setPlaced({ menu, x, y })
    el.focus({ preventScroll: true })
  }, [menu, phone, nested, highlight])

  useEffect(() => {
    if (!menu) return
    const onPointerDown = (event: PointerEvent) => {
      if (phone || ref.current?.contains(event.target as Node)) return
      closeMenu()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (phone && event.key === 'Tab') {
        const controls = ref.current?.closest('.pd-menu')?.querySelectorAll<HTMLButtonElement>('button:enabled')
        if (!controls?.length) return
        const first = controls[0]
        const last = controls[controls.length - 1]
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const next = event.shiftKey ? last : first
          next.focus()
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (nested) setBranch(undefined)
        else closeMenu()
        return
      }
      const indexes = actionableIndexes(menu)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (indexes.length === 0) return
        const at = indexes.indexOf(activeRef.current)
        const next =
          event.key === 'ArrowDown'
            ? indexes[(at + 1) % indexes.length]
            : indexes[at < 0 ? indexes.length - 1 : (at - 1 + indexes.length) % indexes.length]
        const button = ref.current?.children[next]
        if (phone && button instanceof HTMLButtonElement) button.focus({ preventScroll: true })
        highlight(next)
        button?.scrollIntoView({ block: 'nearest' })
        return
      }
      if (event.key === 'Enter' && (!phone || ref.current?.contains(event.target as Node))) {
        const entry = menu.items[activeRef.current]
        if (entry?.type === 'item' && !entry.disabled) {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (!entry.submenu) closeMenu()
          else parentScroll.current = ref.current?.scrollTop ?? 0
          entry.onSelect()
        }
      }
    }
    const onDismiss = () => closeMenu()
    const onWheel = (event: WheelEvent) => {
      if (!ref.current?.contains(event.target as Node)) closeMenu()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('wheel', onWheel, true)
    if (!phone) window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
    }
  }, [menu, phone, nested, highlight])

  if (!menu) return null

  const run = (item: MenuItem) => {
    if (item.disabled) return
    if (!item.submenu) closeMenu()
    else parentScroll.current = ref.current?.scrollTop ?? 0
    item.onSelect()
  }

  const popup = (
    <div
      ref={ref}
      className="menu-popup"
      role="menu"
      tabIndex={-1}
      data-menu
      onBlur={phone ? () => highlight(-1) : undefined}
      onPointerDown={phone ? () => highlight(-1) : undefined}
      style={phone ? undefined : {
        left: position?.x ?? menu.x,
        top: position?.y ?? menu.y,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      {menu.items.map((entry, index) => {
        if (entry.type === 'separator') {
          return <div key={`sep-${index}`} className="menu-separator" role="separator" />
        }
        const title = entry.submenu ? label(entry.label, entry.zh ?? entry.label) :
          translate ? entry.zh ?? entry.label : entry.label
        const toggle = phone && entry.phoneToggle
        return (
          <button
            key={`item-${index}`}
            type="button"
            className="menu-item"
            role={toggle ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={toggle ? !!entry.checked : undefined}
            data-checked={phone && entry.checked || undefined}
            aria-label={title}
            aria-haspopup={entry.submenu ? 'menu' : undefined}
            data-active={active === index}
            disabled={entry.disabled}
            onFocus={phone ? (event) => {
              if (!event.currentTarget.matches(':focus-visible')) return
              highlight(index)
            } : undefined}
            onPointerMove={phone ? (event) => {
              if (event.pointerType !== 'mouse' || entry.disabled || activeRef.current === index) return
              highlight(index)
            } : undefined}
            onPointerLeave={phone ? (event) => {
              if (event.pointerType !== 'mouse' || activeRef.current !== index) return
              highlight(-1)
            } : undefined}
            onMouseEnter={() => {
              if (phone) return
              highlight(index)
            }}
            onMouseLeave={() => {
              if (phone) return
              highlight(-1)
            }}
            onClick={() => run(entry)}
          >
            {toggle ? <span aria-hidden="true" className="pd-toggle" /> :
              <span className="menu-check">{entry.checked ? '✓' : ''}</span>}
            <span className="menu-label">{title}</span>
            {entry.submenu && <PhoneIcon name="chevron-right" />}
            {entry.hotkey && <span className="menu-hotkey">{entry.hotkey}</span>}
          </button>
        )
      })}
    </div>
  )
  if (phone) {
    const title = menu.title ?? label('Actions', '操作')
    return createPortal(<>
      <button className="pd-scrim pd-menu-dismiss" data-dim="true" aria-label={label('Dismiss', '收起')} onClick={closeMenu} />
      <section className="pd-sheet pd-menu" role="dialog" aria-modal aria-label={title}>
        <header className="pd-head pd-sheet-heading">
          {nested ? <Circle icon="chevron-left" label={label('Back', '返回')} onClick={() => setBranch(undefined)} /> : <span />}
          <h2>{title}</h2>
          <Circle icon="close" label={label('Close', '关闭')} onClick={closeMenu} />
        </header>
        {popup}
      </section>
    </>, document.body)
  }
  return createPortal(
    <>
      <button className="touch-menu-dismiss" aria-label={translate ? '关闭菜单' : uiText("Close menu")} onClick={closeMenu} />
      {popup}
    </>,
    document.body,
  )
}
