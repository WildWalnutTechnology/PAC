import { ui as uiText } from '../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { copyText } from '../model/links'
import { remotePublicShare } from '../model/remote'
import type { PublicShareState } from '../model/remote'
import { activeDocumentId } from '../model/store'
import { label, SheetHeading } from '../phone/controls'
import { Icon } from './Icon'
import { showToast } from './Toast'

const OPEN_EVENT = 'paper-public-share'
export const openPublicShare = () => window.dispatchEvent(new Event(OPEN_EVENT))

const usable = (a: PublicShareState['address']) => !!a.url && a.state === 'ready'

/** Lets people outside this computer view the file through its own domain, without signing in. */
export function PublicShare({ phone }: { phone: boolean }) {
  const [file, setFile] = useState<string | null>(null)
  useEffect(() => {
    const open = () => setFile(activeDocumentId())
    window.addEventListener(OPEN_EVENT, open)
    return () => window.removeEventListener(OPEN_EVENT, open)
  }, [])
  return file ? <ShareDialog key={file} file={file} phone={phone} close={() => setFile(null)} /> : null
}

function ShareDialog({ file, phone, close }: { file: string; phone: boolean; close: () => void }) {
  // The desktop editor is English throughout; the phone layout follows the system language.
  const text = (en: string, zh: string) => (phone ? label(en, zh) : uiText(en))
  const [share, setShare] = useState<PublicShareState | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  // Chosen before a domain exists. Kept in this dialog only, so nothing goes public later unnoticed.
  const [wanted, setWanted] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => dialog.current?.focus(), [])

  const load = useCallback(() => remotePublicShare(file)
    .then((next) => { setShare(next); setFailed(false) }, () => setFailed(true)), [file])
  useEffect(() => void load(), [load])

  const save = useCallback(async (open: boolean) => {
    setBusy(true)
    try {
      setShare(await remotePublicShare(file, open))
      if (!open) showToast(phone ? label('Stopped sharing', '已停止分享，原链接已失效') : uiText("Stopped sharing. The old link no longer works"))
    } catch {
      showToast(phone ? label('Could not save. Try again', '设置失败，请重试') : uiText("Could not save. Try again"))
      void load()
    } finally {
      setWanted(false)
      setBusy(false)
    }
  }, [file, load, phone])

  const waiting = !!share && (wanted || !!share.token) && !usable(share.address)
  useEffect(() => {
    if (!waiting && !failed) return
    const timer = setInterval(() => { if (!document.hidden) void load() }, 4000)
    return () => clearInterval(timer)
  }, [waiting, failed, load])
  useEffect(() => {
    if (wanted && !busy && share && !share.token && usable(share.address)) void save(true)
  }, [wanted, busy, share, save])

  const address = share?.address
  const link = share?.token && address?.url ? `${address.url}?share=${share.token}` : ''
  const title = text('Share to web', '全网可看')
  const who = text('Anyone with the link', '互联网上获得链接的人')
  return (
    <div className="hotkeys-overlay" onClick={close}>
      <div ref={dialog} tabIndex={-1} className={phone ? 'pd-sheet pd-operation pd-public' : 'html-modal public-modal'}
        role="dialog" aria-modal aria-label={title} onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          // Canvas shortcuts must not act on the design behind this dialog.
          event.stopPropagation()
          if (event.key === 'Escape') close()
        }}>
        {phone ? <SheetHeading title={title} close={close} /> : <header className="hotkeys-head">
          <span>{title}</span>
          <button className="hotkeys-close" onClick={close} aria-label={uiText("Close")}><Icon name="close" size={14} /></button>
        </header>}
        <div className="html-modal-body public-body">
          {!share || !address ? <p>{failed ? text('Could not read the sharing settings. Retrying…', '未能读取分享设置，正在重试') : text('Loading…', '正在读取…')}</p> : <>
            <label className="public-row">
              <span>{who}</span>
              <select aria-label={who} disabled={busy} value={share.token || wanted ? 'view' : 'none'}
                onChange={(event) => {
                  if (event.target.value === 'none') {
                    setWanted(false)
                    if (share.token) void save(false)
                  } else if (usable(address)) void save(true)
                  else setWanted(true)
                }}>
                <option value="none">{text('No access', '不可访问')}</option>
                <option value="view">{text('Can view', '可查看')}</option>
              </select>
            </label>
            {(wanted || share.token) && !usable(address) && <div className="public-domain" role="status">
              <strong>{address.state === 'pending' ? text('Setting up the domain', '域名正在生效，请稍候') : address.state === 'error' ? text('The domain of this computer is not working', '这台电脑的域名暂时不可用')
                : text('Set up a domain for this computer first', '需要先为这台电脑设置域名')}</strong>
              <p>{address.state === 'pending' ? text('The link will appear here when the domain is ready.', '域名生效后，这里会自动给出链接。') : address.state === 'error' ? text('Check the domain on the computer page of the website. The link works again once it recovers.', '请在官网的电脑页面检查域名设置。恢复后公开链接就能打开。')
                : address.setupUrl ? text('People open the link on that domain without signing in. The link appears here once the domain is set.', '别人通过这个域名打开链接，不用登录。设置好后，这里会自动给出链接。')
                  : text('Set it on the computer page of the website, then come back here.', '请在官网「我的电脑」里设置域名，再回到这里。')}</p>
              {address.state !== 'pending' && address.setupUrl && <a className="ghost-button accent" href={address.setupUrl} target="_blank" rel="noreferrer">
                {address.state === 'error' ? text('Check domain', '检查域名') : text('Set up domain', '设置域名')}</a>}
            </div>}
            {link && usable(address) && <>
              <div className="public-row">
                <input readOnly value={link} aria-label={text('Public link', '公开链接')} onFocus={(event) => event.target.select()} />
                <button className="ghost-button accent" onClick={async () => {
                  showToast(await copyText(link) ? text('Public link copied', '已复制公开链接') : text('Copy the link by hand', '请手动复制链接'))
                }}>{text('Copy', '复制')}</button>
              </div>
              <p>{uiText("Viewing needs no sign-in. Visitors cannot edit.")}{' '}
              {text('All pages and hidden layers are included. Comments are not.', '所有页面和隐藏的图层都会一起公开，评论不会。')}</p>
            </>}
          </>}
        </div>
      </div>
    </div>
  )
}
