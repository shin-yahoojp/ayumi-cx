import { createHash } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { expect, test, type Frame, type Page } from '@playwright/test'
import { startApi, type ApiProcess } from '../support/api-process.js'
import { signInWithPassword } from '../support/console.js'
import { violationsOf, watchContext } from '../support/watch.js'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const check = Buffer.alloc(4)
  check.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, check])
}

function solidPng(width: number, height: number, text?: string): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, 0x80)])
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    ...(text === undefined ? [] : [chunk('tEXt', Buffer.from(`Comment\u0000${text}`, 'latin1'))]),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const BANNER = solidPng(24, 12)
const BANNER_ID = createHash('sha256').update(BANNER).digest('hex')

let api: ApiProcess

test.beforeAll(async () => {
  api = await startApi({ mfa: 'optional', approval: 'off', allowedOrigin: 'https://shop.example.com' })
})

test.afterAll(async () => {
  await api.stop()
})

async function loadedWidth(frame: Frame | Page, selector: string): Promise<number> {
  return frame
    .locator(selector)
    .first()
    .evaluate(async (element) => {
      const image = element as HTMLImageElement
      if (!image.complete)
        await new Promise((resolve) => image.addEventListener('load', resolve, { once: true }))
      return image.naturalWidth
    })
}

async function previewFrameWithImage(page: Page, url: string): Promise<Frame> {
  let found: Frame | undefined
  await expect
    .poll(async () => {
      for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue
        const count = await frame
          .locator(`img[src="${url}"]`)
          .count()
          .catch(() => 0)
        if (count > 0) {
          found = frame
          return true
        }
      }
      return false
    })
    .toBe(true)
  if (!found) throw new Error('no preview frame shows the image')
  return found
}

test('images: upload, insert into a message and see it in the live preview', async ({ browser }) => {
  const context = await browser.newContext()
  const watch = await watchContext(context, [api.origin])
  const page = await context.newPage()
  const imageUrl = `${api.origin}/images/${BANNER_ID}.png`

  await test.step('the owner signs in and opens the images', async () => {
    await signInWithPassword(page, api.origin, api.owner)
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible()
    await page.getByRole('link', { name: 'Images' }).click()
    await expect(page.getByRole('heading', { name: 'Images', level: 1 })).toBeVisible()
    await expect(page.getByText('No images yet')).toBeVisible()
  })

  await test.step('a file with location data is refused before it is sent, the banner is uploaded', async () => {
    await page.getByLabel('Upload images').setInputFiles([
      { name: 'trip.png', mimeType: 'image/png', buffer: solidPng(4, 4, 'GPSLatitude 35.6') },
      { name: 'banner.png', mimeType: 'image/png', buffer: BANNER },
    ])
    const results = page.getByRole('list', { name: 'Upload results' })
    await expect(results.getByRole('listitem')).toHaveText([
      'trip.png: the file contains location (GPS) data. Save a copy without the location and upload that copy.',
      'banner.png: uploaded.',
    ])
    const table = page.getByRole('table', { name: 'Images' })
    const thumbnail = table.getByRole('img', { name: 'banner.png' })
    await expect(thumbnail).toHaveAttribute('src', imageUrl)
    expect(await loadedWidth(page, `img[src="${imageUrl}"]`)).toBe(24)
  })

  await test.step('the image is served with its own headers, and a query string is not found', async () => {
    const response = await page.request.get(imageUrl)
    expect(response.status()).toBe(200)
    expect(Buffer.from(await response.body()).equals(BANNER)).toBe(true)
    const headers = response.headers()
    expect(headers['content-type']).toBe('image/png')
    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'; sandbox")
    expect(headers['cross-origin-resource-policy']).toBe('cross-origin')
    expect(headers['set-cookie']).toBeUndefined()
    expect((await page.request.get(`${imageUrl}?v=2`)).status()).toBe(404)
  })

  await test.step('the image goes into a new message at the cursor and the server keeps it', async () => {
    await page.goto(`${api.origin}/admin/#/campaigns/new`)
    await page
      .getByRole('dialog', { name: 'Templates' })
      .getByRole('button', { name: 'Start from blank' })
      .click()
    await expect(page.getByRole('heading', { name: 'New campaign', level: 1 })).toBeVisible()
    await page.getByRole('textbox', { name: /^Name/ }).fill('Winter banner')
    await page.getByRole('textbox', { name: 'Share of visitors (%)' }).fill('100')
    await page.getByRole('button', { name: 'Insert image' }).click()
    const picker = page.getByRole('dialog', { name: 'Insert an image' })
    await picker.getByRole('textbox', { name: /Text that describes the image/ }).fill('Winter sale')
    await picker.getByRole('button', { name: 'Insert banner.png' }).click()
    await expect(picker).toBeHidden()
    await expect(page.getByRole('textbox', { name: 'HTML of Variant A', exact: true })).toHaveText(
      `<img src="${imageUrl}" alt="Winter sale" width="24" height="12" style="max-width:100%;height:auto">`,
    )
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.waitForURL(/#\/campaigns\/cmp_[A-Za-z0-9_-]+$/)
    await expect(page.getByText('The server removed nothing.')).toBeVisible()
  })

  await test.step('the live preview shows the image', async () => {
    const frame = await previewFrameWithImage(page, imageUrl)
    expect(await loadedWidth(frame, `img[src="${imageUrl}"]`)).toBe(24)
  })

  expect(await violationsOf(page)).toEqual([])
  expect(watch.foreignRequests).toEqual([])
  expect(watch.pageErrors).toEqual([])
  expect(watch.dialogs).toEqual([])
  await context.close()
})
