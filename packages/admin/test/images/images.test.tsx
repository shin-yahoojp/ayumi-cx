import { sanitizeContent, type Image } from '@ayumi-cx/core'
import { EditorView } from '@codemirror/view'
import { render, screen, waitFor, within } from '@testing-library/react'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { CodeEditor, type CodeEditorHandle } from '../../src/features/campaigns/code-editor.js'
import { imageName } from '../../src/features/images/image-files.js'
import { altProblem, imageSnippet } from '../../src/features/images/image-snippet.js'
import { stubReferences } from '../campaigns/fixtures.js'
import { apiError, json, noContent, renderWithApp, type FakeApi } from '../support/index.js'

const ORIGIN = 'https://measure.example.com'
const OPERATOR_ID = 'opr_01j9k2m3n4p5q6r7s8t9v0w1x2'
const CAMPAIGN_ONE = 'cmp_01j9k2m3n4p5q6r7s8t9v0w1a1'
const CAMPAIGN_TWO = 'cmp_01j9k2m3n4p5q6r7s8t9v0w1a2'

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function chunk(type: string, data: readonly number[]): number[] {
  return [
    ...be32(data.length),
    ...Array.from(type, (character) => character.charCodeAt(0)),
    ...data,
    0,
    0,
    0,
    0,
  ]
}

function png(options: { width?: number; height?: number; text?: string } = {}): Uint8Array {
  const header = [...be32(options.width ?? 2), ...be32(options.height ?? 2), 8, 6, 0, 0, 0]
  const text =
    options.text === undefined
      ? []
      : chunk(
          'tEXt',
          Array.from(`Comment\u0000${options.text}`, (character) => character.charCodeAt(0)),
        )
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk('IHDR', header),
    ...text,
    ...chunk('IDAT', [0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01]),
    ...chunk('IEND', []),
  ])
}

function file(bytes: Uint8Array, name: string, type = 'image/png'): File {
  return new File([new Uint8Array(bytes)], name, { type })
}

function makeImage(index: number, overrides: Partial<Image> = {}): Image {
  const id = index.toString(16).padStart(64, '0')
  return {
    id,
    name: `Banner ${String(index)}`,
    type: 'png',
    state: 'stored',
    bytes: 2048,
    width: 640,
    height: 320,
    url: `${ORIGIN}/images/${id}.png`,
    createdAt: '2026-12-01T09:00:00.000Z',
    createdBy: OPERATOR_ID,
    ...overrides,
  }
}

function page(items: readonly Image[], maxTotalBytes = 104_857_600) {
  return {
    items,
    nextCursor: null,
    usage: { count: items.length, bytes: items.reduce((sum, image) => sum + image.bytes, 0) },
    limits: {
      maxFileBytes: 2_097_152,
      maxSide: 4096,
      maxPixels: 8_388_608,
      maxCount: 500,
      maxTotalBytes,
      types: ['png', 'jpeg', 'gif', 'webp'],
    },
  }
}

function serveList(api: FakeApi, items: readonly Image[], maxTotalBytes?: number) {
  api.on('GET', '/images', json(page(items, maxTotalBytes)))
}

function uploadInput(): HTMLInputElement {
  return screen.getByLabelText('Upload images')
}

describe('Images: list', () => {
  it('shows the usage, a thumbnail from the image URL and the details of each image', async () => {
    const { api } = renderWithApp('/images', { role: 'editor' })
    serveList(api, [makeImage(1), makeImage(2, { state: 'pending' })])
    const table = await screen.findByRole('table', { name: 'Images' })
    const thumbnail = within(table).getByRole('img', { name: 'Banner 1' })
    expect(thumbnail).toHaveAttribute('src', `${ORIGIN}/images/${'0'.repeat(63)}1.png`)
    expect(thumbnail).toHaveAttribute('loading', 'lazy')
    expect(within(table).queryByRole('img', { name: 'Banner 2' })).not.toBeInTheDocument()
    expect(within(table).getByText('Processing has not finished')).toBeInTheDocument()
    expect(within(table).getAllByText('PNG, 640 × 320 pixels')).toHaveLength(2)
    expect(within(table).getAllByText('2 KiB')).toHaveLength(2)
    expect(screen.getAllByRole('status').some((node) => node.textContent.includes('2 of 500 files'))).toBe(
      true,
    )
    expect(uploadInput()).toHaveAttribute('accept', 'image/png,image/jpeg,image/gif,image/webp')
    expect(
      screen.getByText(/Anyone who knows the address of an uploaded image can see it/),
    ).toBeInTheDocument()
    expect(screen.getByText(/Files that contain location \(GPS\) data are refused/)).toBeInTheDocument()
  })

  it('offers neither upload nor deletion to an operator who can only read', async () => {
    const { api, user } = renderWithApp('/images', { permissions: ['campaign:read'] })
    serveList(api, [makeImage(1)])
    const table = await screen.findByRole('table', { name: 'Images' })
    expect(screen.queryByLabelText('Upload images')).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: 'Actions for Banner 1' }))
    expect(screen.getByRole('menuitem', { name: 'Copy address' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('says that upload is turned off when the total is 0', async () => {
    const { api } = renderWithApp('/images', { role: 'editor' })
    serveList(api, [], 0)
    expect(await screen.findByText('Uploading images is turned off in this environment.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Upload images')).not.toBeInTheDocument()
    expect(screen.getByText('No images yet')).toBeInTheDocument()
  })
})

describe('Images: upload', () => {
  it('checks every file before sending, sends the good ones one by one and reports each result', async () => {
    const { api, user } = renderWithApp('/images', { role: 'editor' })
    serveList(api, [])
    api.once('POST', '/images', json({ image: makeImage(1, { name: 'good.png' }), created: true }, 201))
    api.once('POST', '/images', json({ image: makeImage(2, { name: 'again.png' }), created: false }))
    await screen.findByText('No images yet')
    await user.upload(uploadInput(), [
      file(png(), 'good.png'),
      file(png({ text: 'GPSLatitude 35.6' }), 'trip.png'),
      file(Uint8Array.from([0x42, 0x4d, 0, 0, 0, 0]), 'old.png'),
      file(png({ width: 5000 }), 'wide.png'),
      file(png({ text: 'second' }), 'again.png'),
    ])
    const results = await screen.findByRole('list', { name: 'Upload results' })
    await waitFor(() => {
      expect(within(results).getAllByRole('listitem')).toHaveLength(5)
    })
    const lines = within(results)
      .getAllByRole('listitem')
      .map((item) => item.textContent)
    expect(lines).toEqual([
      'good.png: uploaded.',
      'trip.png: the file contains location (GPS) data. Save a copy without the location and upload that copy.',
      'old.png: only PNG, JPEG, GIF and WebP files can be uploaded.',
      'wide.png: the picture is too big: at most 4,096 pixels on each side and 8,388,608 pixels in all.',
      'again.png: the same image is already uploaded.',
    ])
    const sent = api.requestsTo('POST', '/images').map((request) => (request.body as { name: string }).name)
    expect(sent).toEqual(['good.png', 'again.png'])
  })

  it('refuses a file larger than one file may be without reading it', async () => {
    const { api, user } = renderWithApp('/images', { role: 'editor' })
    serveList(api, [])
    await screen.findByText('No images yet')
    await user.upload(uploadInput(), file(new Uint8Array(2_097_153), 'huge.png'))
    expect(await screen.findByText('huge.png: the file is larger than 2 MiB.')).toBeInTheDocument()
    expect(api.requestsTo('POST', '/images')).toHaveLength(0)
  })

  it('explains the refusals of the server in plain words', async () => {
    const { api, user } = renderWithApp('/images', { role: 'editor' })
    serveList(api, [])
    api.once(
      'POST',
      '/images',
      apiError(400, 'validation_failed', { details: [{ path: 'data', message: 'location' }] }),
    )
    api.once('POST', '/images', apiError(409, 'limit_exceeded'))
    api.once(
      'POST',
      '/images',
      apiError(409, 'image_in_use', { details: [{ path: 'campaigns', message: CAMPAIGN_ONE }] }),
    )
    api.once('POST', '/images', apiError(503, 'unavailable'))
    await screen.findByText('No images yet')
    await user.upload(uploadInput(), [
      file(png({ text: '1' }), 'one.png'),
      file(png({ text: '2' }), 'two.png'),
      file(png({ text: '3' }), 'three.png'),
      file(png({ text: '4' }), 'four.png'),
    ])
    const results = await screen.findByRole('list', { name: 'Upload results' })
    await waitFor(() => {
      expect(within(results).getAllByRole('listitem')).toHaveLength(4)
    })
    expect(within(results).getByText(/^one\.png: the file contains location/)).toBeInTheDocument()
    expect(
      within(results).getByText(/^two\.png: the number of images or their total size/),
    ).toBeInTheDocument()
    expect(
      within(results).getByText(/^three\.png: this image was deleted while messages still used it/),
    ).toBeInTheDocument()
    expect(within(results).getByText(/^four\.png: the image is still being processed/)).toBeInTheDocument()
  })
})

describe('Images: deletion', () => {
  it('deletes after a confirmation that says how long copies can remain', async () => {
    const { api, user } = renderWithApp('/images', { role: 'editor' })
    serveList(api, [makeImage(1)])
    api.on('DELETE', '/images/:id', noContent())
    const table = await screen.findByRole('table', { name: 'Images' })
    await user.click(within(table).getByRole('button', { name: 'Actions for Banner 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete Banner 1?' })
    expect(within(dialog).getByText(/up to a day/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Image deleted.')).toBeInTheDocument()
    const [request] = api.requestsTo('DELETE', '/images/:id')
    expect(request?.path).toBe(`/images/${'0'.repeat(63)}1`)
    expect(request?.query.has('force')).toBe(false)
  })

  it('lists the campaigns that use the image and offers no forced deletion without campaign:archive', async () => {
    const { api, user } = renderWithApp('/images', { permissions: ['campaign:read', 'campaign:write'] })
    serveList(api, [makeImage(1)])
    api.on(
      'DELETE',
      '/images/:id',
      apiError(409, 'image_in_use', { details: [{ path: 'campaigns', message: CAMPAIGN_ONE }] }),
    )
    const table = await screen.findByRole('table', { name: 'Images' })
    await user.click(within(table).getByRole('button', { name: 'Actions for Banner 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Banner 1 is used by messages' })
    expect(within(dialog).getByRole('link', { name: CAMPAIGN_ONE })).toHaveAttribute(
      'href',
      `/campaigns/${CAMPAIGN_ONE}`,
    )
    expect(within(dialog).queryByRole('button', { name: 'Delete anyway' })).not.toBeInTheDocument()
  })

  it('deletes an image in use with force=true for an operator who also holds campaign:archive', async () => {
    const { api, user } = renderWithApp('/images', {
      permissions: ['campaign:read', 'campaign:write', 'campaign:archive'],
    })
    serveList(api, [makeImage(1)])
    api.once(
      'DELETE',
      '/images/:id',
      apiError(409, 'image_in_use', {
        details: [
          { path: 'campaigns', message: CAMPAIGN_ONE },
          { path: 'campaigns', message: CAMPAIGN_TWO },
        ],
      }),
    )
    api.once('DELETE', '/images/:id', noContent())
    const table = await screen.findByRole('table', { name: 'Images' })
    await user.click(within(table).getByRole('button', { name: 'Actions for Banner 1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Banner 1 is used by messages' })
    expect(within(dialog).getAllByRole('link')).toHaveLength(2)
    expect(within(dialog).getByText(/The campaigns keep running/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Delete anyway' }))
    expect(await screen.findByText('Image deleted.')).toBeInTheDocument()
    const requests = api.requestsTo('DELETE', '/images/:id')
    expect(requests.map((request) => request.query.get('force'))).toEqual([null, 'true'])
  })
})

describe('Images: inserting into the HTML editor', () => {
  it('builds an element that the sanitizer keeps whole, with the size and the escaped alternative text', () => {
    const image = makeImage(1)
    const snippet = imageSnippet(image, ' A "big" <sale> & more ')
    expect(snippet).toBe(
      `<img src="${image.url}" alt="A &quot;big&quot; &lt;sale&gt; &amp; more" width="640" height="320" style="max-width:100%;height:auto">`,
    )
    const result = sanitizeContent(
      { html: imageSnippet(image, 'Winter sale'), css: '' },
      { assetOrigins: [ORIGIN], linkSchemes: ['https'], allowHttpLinks: false },
    )
    expect(result.removed.html).toEqual([])
    expect(result.html).toContain(image.url)
  })

  it('refuses alternative text that is too long or holds a placeholder', () => {
    expect(altProblem('')).toBeNull()
    expect(altProblem('x'.repeat(201))).toBe('too_long')
    expect(altProblem('Hello {{ profile.name }}')).toBe('placeholder')
    expect(altProblem('a\u0007b')).toBe('control')
  })

  it('names an upload after its file, without control characters and within the limit', () => {
    expect(imageName(' spring\u0000.png ')).toBe('spring.png')
    expect(imageName('\u0001')).toBe('image')
    expect(imageName('x'.repeat(130))).toHaveLength(120)
  })

  it('inserts text at the cursor and reports whether it fit', () => {
    const handle = createRef<CodeEditorHandle>()
    const onChange = vi.fn()
    render(
      <CodeEditor
        label="HTML"
        language="html"
        value="<p>a</p>"
        onChange={onChange}
        maxLength={30}
        handle={handle}
      />,
    )
    const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'HTML' }))
    view?.dispatch({ selection: { anchor: 3 } })
    expect(handle.current?.insertAtCursor('<b>')).toBe(true)
    expect(onChange).toHaveBeenLastCalledWith('<p><b>a</p>')
    expect(handle.current?.insertAtCursor('x'.repeat(40))).toBe(false)
    expect(view?.state.doc.toString()).toBe('<p><b>a</p>')
  })

  it('opens the list only when asked and puts the chosen image at the cursor of the HTML', async () => {
    const { api, user } = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(api)
    serveList(api, [makeImage(1), makeImage(2, { state: 'deleting' })])
    await user.click(await screen.findByRole('button', { name: 'Start from blank' }))
    await screen.findByRole('heading', { level: 1, name: /New campaign/ })
    expect(api.requestsTo('GET', '/images')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Insert image' }))
    const dialog = await screen.findByRole('dialog', { name: 'Insert an image' })
    expect(within(dialog).queryByRole('button', { name: 'Insert Banner 2' })).not.toBeInTheDocument()
    await user.type(
      within(dialog).getByRole('textbox', { name: /Text that describes the image/ }),
      'Winter sale',
    )
    await user.click(await within(dialog).findByRole('button', { name: 'Insert Banner 1' }))
    expect(screen.queryByRole('dialog', { name: 'Insert an image' })).not.toBeInTheDocument()
    const html = EditorView.findFromDOM(screen.getByRole('textbox', { name: 'HTML of Variant A' }))
    expect(html?.state.doc.toString()).toBe(imageSnippet(makeImage(1), 'Winter sale'))
  })

  it('shows the plain reason when a save names an image that is not stored', async () => {
    const { api, user } = renderWithApp('/campaigns/new', { role: 'editor' })
    stubReferences(api)
    api.on(
      'POST',
      '/campaigns',
      apiError(400, 'validation_failed', { details: [{ path: 'images', message: 'a'.repeat(64) }] }),
    )
    await user.click(await screen.findByRole('button', { name: 'Start from blank' }))
    await user.type(await screen.findByRole('textbox', { name: /^Name/ }), 'Winter')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(
      await screen.findByText(/The content uses an image that is not saved in this environment/),
    ).toBeInTheDocument()
  })
})
