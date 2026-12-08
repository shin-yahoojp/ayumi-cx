import type { Content, ContentPolicy, ProfileProperties } from '../model/primitives.js'
import { renderPreviewParts } from './compile.js'
import { FRAME_CSS, buildFrame } from './frame.js'

const PREVIEW_PAGE_CSS =
  'html,body{margin:0;padding:0;min-height:100%}' +
  'body{background:#e8eaed linear-gradient(135deg,#f3f4f6 25%,#e2e5e9 25%,#e2e5e9 50%,#f3f4f6 50%,#f3f4f6 75%,#e2e5e9 75%) 0 0/24px 24px}'

export function renderPreviewDocument(
  content: Content,
  sampleProfile: ProfileProperties,
  policy: ContentPolicy,
): string {
  const parts = renderPreviewParts(content, sampleProfile, policy)
  const author = `<template shadowrootmode="open"><style>${parts.css}</style>${parts.html}</template>`
  const frame = buildFrame({ layout: parts.layout, label: parts.label, backdrop: true, inner: author })
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="' +
    `default-src 'none'; img-src ${parts.imageSources}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">` +
    `<style>${PREVIEW_PAGE_CSS}</style></head>` +
    `<body><div id="ayumi-host"><template shadowrootmode="open"><style>${FRAME_CSS}</style>${frame}</template></div>` +
    '</body></html>'
  )
}
