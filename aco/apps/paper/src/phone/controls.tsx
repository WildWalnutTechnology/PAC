import { ui as uiText } from '../i18n'
import { useEffect, useSyncExternalStore } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { PhoneIcon as Icon } from './PhoneIcon'
import { phoneLayout } from './layout'

const phone = window.matchMedia('(any-pointer: coarse)')
const subscribe = (update: () => void) => {
  phone.addEventListener('change', update)
  window.addEventListener('resize', update)
  return () => {
    phone.removeEventListener('change', update)
    window.removeEventListener('resize', update)
  }
}
export function usePhoneLayout() {
  return useSyncExternalStore(subscribe, phoneLayout)
}

export function useHostNavigation(active: boolean) {
  useEffect(() => {
    if (!active || window.parent === window) return
    const report = (active: boolean) => window.parent.postMessage({
      type: 'pac.app.phoneNavigation', appId: 'pac.paper', active,
    }, '*')
    const show = () => report(true)
    const hide = () => report(false)
    show()
    window.addEventListener('pageshow', show)
    window.addEventListener('pagehide', hide)
    return () => {
      window.removeEventListener('pageshow', show)
      window.removeEventListener('pagehide', hide)
      hide()
    }
  }, [active])
}

export function leaveLibrary() {
  if (window.parent !== window) {
    window.parent.postMessage({ type: 'pac.app.home', appId: 'pac.paper' }, '*')
  } else {
    window.history.back()
  }
}

export const chinese = () => document.documentElement.lang.startsWith('zh')
export const label = (en: string, zh: string) => chinese() ? zh : uiText(en)

type ActionProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string }
export function Circle({ icon, label, ...button }: ActionProps) {
  return <button type="button" className="pd-circle" aria-label={label} {...button}><Icon name={icon} size={22} /></button>
}

export function SheetHeading({ title, close }: { title: string; close: () => void }) {
  return <header className="pd-head pd-sheet-heading">
    <Circle icon="close" label={label('Close', '关闭')} onClick={close} />
    <h2>{title}</h2>
    <span />
  </header>
}

export function SheetActions({ done, cancel }: { done: () => void; cancel?: () => void }) {
  return <footer className="pd-sheet-actions">
    {cancel && <button type="button" onClick={cancel}>{label('Cancel', '取消')}</button>}
    <button type="button" onClick={done}>{label('Done', '完成')}</button>
  </footer>
}

export function Segments<T extends string>({ choices, current, change }: {
  choices: [T, string][]; current: T; change: (value: T) => void
}) {
  return <div className="pd-segments" role="tablist">
    {choices.map(([value, name]) =>
      <button key={value} role="tab" aria-selected={value === current} onClick={() => change(value)}>{name}</button>,
    )}
  </div>
}

export function Overlay({ children, close, dim = true }: { children: ReactNode; close: () => void; dim?: boolean }) {
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('[data-menu],.color-pop')) return
      if ((event.target as HTMLElement)?.matches('input,textarea,select')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      close()
    }
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  }, [close])
  return <>
    <button className="pd-scrim" data-dim={dim} aria-label={label('Dismiss', '收起')} onClick={close} />
    {children}
  </>
}
