import { ui as uiText, uiParts } from '../i18n'
import manifest from '../../pac-app.json'
import { chinese, SheetHeading } from '../phone/controls'
import { useEffect, useState } from 'react'
import { isSseConnected, subscribeConnectionStatus } from '../model/docs'
import { copyText } from '../model/links'
import { activeDocumentId, toggleMcpPopover, useEditor } from '../model/store'
import { Icon } from './Icon'
import { showToast } from './Toast'

const MCP_TOOLS = manifest.mcp.tools

export function McpPopover({ phone = false }: { phone?: boolean }) {
  const open = useEditor((s) => s.ui.mcpOpen)
  const [sse, setSse] = useState(() => isSseConnected())
  const [clientTab, setClientTab] = useState<'claude' | 'cursor'>('claude')

  useEffect(() => subscribeConnectionStatus(() => setSse(isSseConnected())), [])

  if (!open) return null
  const zh = phone && chinese()
  const title = zh ? '配置 MCP' : uiText("Configure MCP")

  const isEmbeddedInPac = typeof window !== 'undefined' && window.parent !== window
  const mcpUrl = new URL('mcp', document.baseURI).toString()
  const docId = activeDocumentId()
  const claudeCmd = `claude mcp add --transport http openpaper ${mcpUrl}`
  const cursorJson = JSON.stringify({ mcpServers: { openpaper: { url: mcpUrl } } }, null, 2)

  return (
    <div className="hotkeys-overlay" onClick={() => toggleMcpPopover(false)}>
      <div className={phone ? 'pd-sheet pd-operation' : 'mcp-modal'} onClick={(e) => e.stopPropagation()}
        role="dialog" aria-modal aria-label={title}>
        {phone ? <SheetHeading title={title} close={() => toggleMcpPopover(false)} /> : <header className="hotkeys-head">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className={`mcp-dot ${sse ? 'is-on' : ''}`} />
            {uiText("PAC Design MCP Server")}
          </span>
          <button autoFocus className="hotkeys-close" onClick={() => toggleMcpPopover(false)} aria-label={uiText("Close")}>
            <Icon name="close" size={14} />
          </button>
        </header>}
        <div className="mcp-body">
          <div className="mcp-meta-row">
            <span>{zh ? '实时同步 ' : uiText("Live SSE Sync:") + " "}<b>{zh ? (sse ? '已连接' : '本地模式，正在重连') : (sse ? uiText("Connected") : uiText("Local / Reconnecting"))}</b></span>
            <span>{zh ? '当前文档 ' : uiText("Active Doc ID:") + " "}<code className="mono">{docId}</code></span>
          </div>
          {isEmbeddedInPac ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px', borderRadius: 8, background: 'var(--bg-subtle, rgba(255,255,255,0.05))', border: '1px solid var(--border, rgba(255,255,255,0.1))' }}>
              <div style={{ fontSize: phone ? 15 : 12, lineHeight: 1.5 }}>
                <b>{uiText("Connected via PAC Desktop MCP")}</b>{' '}
                {uiParts("Codex, Claude Code and BOTS in PAC can read and edit this canvas using {0} or {1}.",
                  <code key="app">@PAC Design</code>, <code key="tool">pac_desktop_open</code>)}
              </div>
              <button
                className="inspector-action wide"
                onClick={() => {
                  window.parent.postMessage({ type: 'pac.app.externalMcp', appId: 'pac.paper' }, '*')
                  toggleMcpPopover(false)
                }}
              >
                {zh ? '获取外部 CLI 令牌' : uiText("Get External CLI Token (Claude Code / Codex)")}
              </button>
            </div>
          ) : (
            <>
              <div className="mcp-endpoint-row">
                <input className="chip-input mono" readOnly aria-label={zh ? 'MCP 地址' : uiText("MCP URL")} value={mcpUrl} />
                <button
                  className="ghost-button accent"
                  onClick={() => void copyText(mcpUrl).then((ok) => showToast(ok ? uiText("MCP URL copied") : uiText("Clipboard blocked")))}
                >
                  {zh ? '复制地址' : uiText("Copy URL")}
                </button>
              </div>
              <div className="toggle-group" style={{ width: phone ? '100%' : 180 }}>
                <button aria-pressed={clientTab === 'claude'} data-active={clientTab === 'claude'} onClick={() => setClientTab('claude')}>{uiText("Claude Code")}</button>
                <button aria-pressed={clientTab === 'cursor'} data-active={clientTab === 'cursor'} onClick={() => setClientTab('cursor')}>{uiText("Cursor / JSON")}</button>
              </div>
              <pre className="mcp-code">{clientTab === 'claude' ? claudeCmd : cursorJson}</pre>
              <button
                className="inspector-action wide"
                onClick={() => void copyText(clientTab === 'claude' ? claudeCmd : cursorJson).then((ok) => showToast(ok ? uiText("Config copied") : uiText("Clipboard blocked")))}
              >
                {clientTab === 'claude' ? uiText("Copy CLI command") : uiText("Copy MCP JSON")}
              </button>
            </>
          )}
          <div className="mcp-tools-head">{zh ? '可用工具' : uiText("Available Tools")} ({MCP_TOOLS.length})</div>
          <div className="mcp-tools-list">
            {MCP_TOOLS.map((t) => (
              <span key={t} className="mcp-tool-badge">{t}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
