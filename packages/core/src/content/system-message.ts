import { PLATFORMS } from '../model/limits.js'
import type { AppContent, Content, Layout, Platform, WebContent } from '../model/primitives.js'
import { compileContent, renderAppContent, renderWebContent } from './compile.js'

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
const CODE_UNITS = 10
const NO_ASSETS = { assetOrigins: [], linkSchemes: [], allowHttpLinks: false }

const PAIRING_CSS =
  '.card{box-sizing:border-box;padding:16px 56px 16px 16px;background:#111827;color:#f9fafb;' +
  'font:14px/1.5 system-ui,sans-serif;text-align:center}' +
  '.title{margin:0;font-size:13px;opacity:.85}' +
  '.code{margin:6px 0;font:700 28px/1.2 ui-monospace,monospace;letter-spacing:.08em}' +
  '.help{margin:0;font-size:13px;opacity:.85}'

const PREVIEW_CSS =
  '.mark{box-sizing:border-box;padding:10px 52px 10px 14px;border-radius:10px;background:#111827;' +
  'color:#f9fafb;font:13px/1.5 system-ui,sans-serif}' +
  '.mark p{margin:0}.help{opacity:.85}'

function formatCode(code: string): string {
  if (typeof code !== 'string' || code.length !== CODE_UNITS) throw new RangeError('invalid preview code')
  for (const unit of code) {
    if (!CODE_ALPHABET.includes(unit)) throw new RangeError('invalid preview code')
  }
  return `${code.slice(0, 5)}-${code.slice(5)}`
}

function pairingContent(code: string): Content {
  return {
    html:
      '<div class="card"><p class="title">Preview pairing code <span lang="ja">プレビュー用のコード</span></p>' +
      `<p class="code">${formatCode(code)}</p>` +
      '<p class="help">Enter this code on the campaign page of the Ayumi console to preview on this device. ' +
      'Close this message to leave preview mode.</p>' +
      '<p class="help" lang="ja">Ayumi の管理画面のお知らせのページでこのコードを入力すると、' +
      'この端末でプレビューできます。閉じるとプレビューモードを終了します。</p></div>',
    css: PAIRING_CSS,
    layout: { position: 'top', backdrop: false, dismissOnBackdrop: false, closeButton: true },
    label: 'Ayumi preview pairing',
  }
}

function markerContent(): Content {
  return {
    html:
      '<div class="mark"><p>Preview mode <span lang="ja">プレビュー中</span></p>' +
      '<p class="help">Close to leave. <span lang="ja">閉じると終了します。</span></p></div>',
    css: PREVIEW_CSS,
    layout: { position: 'bottom-left', backdrop: false, dismissOnBackdrop: false, closeButton: true },
    label: 'Ayumi preview mode',
  }
}

export function renderSystemMessage(
  kind: 'pairing' | 'preview',
  code: string,
  platform: Platform,
): { layout: Layout; content: WebContent | AppContent } {
  if (!PLATFORMS.includes(platform)) throw new TypeError('unknown platform')
  const requested: string = kind
  if (requested !== 'pairing' && requested !== 'preview') throw new TypeError('unknown system message')
  const content = kind === 'pairing' ? pairingContent(code) : markerContent()
  const compiled = compileContent(content, NO_ASSETS)
  const rendered = platform === 'web' ? renderWebContent(compiled, {}) : renderAppContent(compiled, {})
  if (!rendered.ok) throw new Error('system message failed to render')
  return { layout: content.layout, content: rendered.content }
}
