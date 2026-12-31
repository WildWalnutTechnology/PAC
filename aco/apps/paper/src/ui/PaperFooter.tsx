import { ui as uiText } from '../i18n'
import { useRef } from 'react'
import { Icon } from './Icon'

export function PaperFooter() {
  const news = useRef<HTMLDialogElement>(null)
  return (
    <footer className="left-footer">
      <button onClick={() => news.current?.showModal()}>{uiText("What’s new")}</button>
      <span>•</span>
      <a href="https://www.pac.computer/feedback" target="_blank" rel="noreferrer">{uiText("Feedback")}</a>
      <dialog ref={news} className="news-card" onClick={(e) => { if (e.target === e.currentTarget) news.current?.close() }}>
        <section>
          <button className="icon-button" aria-label={uiText("Close")} onClick={() => news.current?.close()}><Icon name="close" /></button>
          <strong>{uiText("What’s new in PAC Design")}</strong>
          <p>{uiText("Switch between your dashboard and open files using the tabs above.")}</p>
          <p>{uiText("Try ideas in Scratchpad, or start a blank file and draw directly on the canvas.")}</p>
          {window.matchMedia('(any-pointer: coarse)').matches ? (
            <p>{uiText("Drag with one finger to draw or move a layer. Use two fingers to pan and zoom. Double-tap text to edit it.")}</p>
          ) : (
            <p>{uiText("Press ⌘F to find layers. Right-click the rectangle tool for more shapes.")}</p>
          )}
        </section>
      </dialog>
    </footer>
  )
}
