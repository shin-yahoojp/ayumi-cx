import type { Layout, Position } from '../model/primitives.js'
import { escapeAttribute } from './html-tree.js'

const POSITIONS: readonly Position[] = [
  'center',
  'top',
  'bottom',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]

export const FRAME_CSS =
  ':host{all:initial}' +
  '#ayumi-root{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;box-sizing:border-box;' +
  'display:flex;align-items:center;justify-content:center;' +
  'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);' +
  'pointer-events:none;font:16px/1.5 system-ui,sans-serif;color:#111;text-align:left;direction:ltr;' +
  'animation:ayumi-in .2s}' +
  '#ayumi-root[data-position^=top]{align-items:flex-start}' +
  '#ayumi-root[data-position^=bottom]{align-items:flex-end}' +
  '#ayumi-root[data-position$=left]{justify-content:flex-start}' +
  '#ayumi-root[data-position$=right]{justify-content:flex-end}' +
  '#ayumi-backdrop{position:absolute;top:0;right:0;bottom:0;left:0;background:rgba(0,0,0,.5);pointer-events:auto}' +
  '#ayumi-box{position:relative;box-sizing:border-box;display:flex;flex-direction:column;flex:none;' +
  'width:560px;max-width:calc(100% - 32px);max-height:calc(100% - 32px);margin:16px;' +
  'contain:layout paint;overflow:auto;pointer-events:auto;outline:0}' +
  '#ayumi-root[data-position*="-"]>#ayumi-box{width:380px}' +
  '#ayumi-root[data-position=top]>#ayumi-box,#ayumi-root[data-position=bottom]>#ayumi-box' +
  '{width:100%;max-width:100%;max-height:50%;margin:0}' +
  '#ayumi-content{position:relative;z-index:0;isolation:isolate;display:block;flex:0 1 auto;min-height:0;' +
  'overflow:auto}' +
  '#ayumi-close{position:absolute;top:0;right:0;z-index:1;box-sizing:border-box;width:44px;height:44px;' +
  'margin:0;padding:0;border:0;border-radius:50%;' +
  'background:radial-gradient(circle,rgba(0,0,0,.65) 14px,transparent 15px);color:#fff;' +
  'font:20px/44px system-ui,sans-serif;text-align:center;cursor:pointer;-webkit-appearance:none;appearance:none}' +
  '#ayumi-close:focus-visible{outline:3px solid #fff;outline-offset:-8px}' +
  '@keyframes ayumi-in{from{opacity:0}}' +
  '@media (prefers-reduced-motion:reduce){#ayumi-root{animation:none}}'

export interface FrameOptions {
  readonly layout: Layout
  readonly label: string | undefined
  readonly backdrop: boolean
  readonly inner: string
}

export function normalizeLayout(layout: Layout): Layout {
  const position: unknown = layout.position
  const found = POSITIONS.find((candidate) => candidate === position)
  if (found === undefined) throw new TypeError('unknown layout position')
  const flags: { backdrop: unknown; dismissOnBackdrop: unknown; closeButton: unknown } = layout
  const normalized: Layout = {
    position: found,
    backdrop: flags.backdrop === true,
    dismissOnBackdrop: flags.dismissOnBackdrop === true,
    closeButton: flags.closeButton !== false,
  }
  if (normalized.backdrop && !normalized.closeButton && !normalized.dismissOnBackdrop) {
    throw new TypeError('a modal message needs a way out')
  }
  return normalized
}

export function buildFrame(options: FrameOptions): string {
  const { layout, label } = options
  const modal = layout.backdrop
  let box = `<div id="ayumi-box" role="${modal ? 'dialog' : 'region'}"`
  if (modal) box += ' aria-modal="true"'
  if (label !== undefined && label !== '') box += ` aria-label="${escapeAttribute(label)}"`
  box += ' tabindex="-1">'
  if (layout.closeButton) box += '<button id="ayumi-close" type="button" aria-label="Close">×</button>'
  box += `<div id="ayumi-content">${options.inner}</div></div>`
  return (
    `<div id="ayumi-root" data-position="${layout.position}" data-modal="${modal ? 'true' : 'false'}">` +
    (modal && options.backdrop ? '<div id="ayumi-backdrop"></div>' : '') +
    `${box}</div>`
  )
}
