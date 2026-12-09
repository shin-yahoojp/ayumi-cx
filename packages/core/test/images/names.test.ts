import { describe, expect, it } from 'vitest'
import { imageFileName, imageIdsIn, imagePath, parseImagePath } from '../../src/images/index.js'

const A = 'a'.repeat(64)
const B = '0123456789abcdef'.repeat(4)

describe('image names', () => {
  it('derives the file name and the path from the id and the type', () => {
    expect(imageFileName(A, 'jpeg')).toBe(`${A}.jpg`)
    expect(imagePath(B, 'webp')).toBe(`/images/${B}.webp`)
    expect(imagePath(B, 'png')).toBe(`/images/${B}.png`)
    expect(imagePath(B, 'gif')).toBe(`/images/${B}.gif`)
  })

  it('parses only the exact path of an image', () => {
    expect(parseImagePath(`/images/${A}.jpg`)).toEqual({ id: A, type: 'jpeg' })
    expect(parseImagePath(`/images/${A}.jpeg`)).toBeNull()
    expect(parseImagePath(`/images/${A.toUpperCase()}.png`)).toBeNull()
    expect(parseImagePath(`/images/${A}.png/x`)).toBeNull()
    expect(parseImagePath(`/images/${A.slice(1)}.png`)).toBeNull()
    expect(parseImagePath(`/x/images/${A}.png`)).toBeNull()
  })
})

describe('imageIdsIn', () => {
  it('finds images in HTML attributes and CSS url() whatever their origin', () => {
    const html = `<img src="https://ayumi.example.com/images/${A}.png"><img src="https://old.example.org/images/${B}.gif">`
    const css = `.x{background-image:url(https://ayumi.example.com/images/${B}.webp)}`
    expect(imageIdsIn(html, css)).toEqual([B, A].sort())
  })

  it('removes duplicates and sorts the ids', () => {
    const html = `/images/${B}.png /images/${A}.jpg /images/${B}.png`
    expect(imageIdsIn(html, '')).toEqual([B, A].sort())
  })

  it('ignores uppercase, short, long and unknown names', () => {
    const text = [
      `/images/${A.toUpperCase()}.png`,
      `/images/${A.slice(2)}.png`,
      `/images/${A}0.png`,
      `/images/${A}.svg`,
      `/image/${A}.png`,
    ].join(' ')
    expect(imageIdsIn(text, text)).toEqual([])
  })

  it('finds a name whose path is written with percent escapes', () => {
    const escaped = `https://ayumi.example.com/%69mages/${A.slice(0, 63)}%61.png`
    expect(imageIdsIn(`<img src="${escaped}">`, '')).toEqual([A])
    expect(imageIdsIn('', `url(https://ayumi.example.com/images%2F${B}%2Egif)`)).toEqual([B])
  })
})
