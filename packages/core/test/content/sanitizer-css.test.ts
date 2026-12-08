import { describe, expect, it } from 'vitest'
import { sanitizeContent } from '../../src/content/index.js'
import type { Removal } from '../../src/model/primitives.js'
import { ASSET_ORIGIN, PIXEL, POLICY, checkStylesheet } from './helpers.js'

function css(input: string): string {
  const out = sanitizeContent({ html: '', css: input }, POLICY)
  expect(checkStylesheet(out.css)).toEqual([])
  expect(sanitizeContent({ html: '', css: out.css }, POLICY).css).toBe(out.css)
  return out.css
}

function removed(input: string): Removal[] {
  return sanitizeContent({ html: '', css: input }, POLICY).removed.css
}

function style(input: string): string {
  const out = sanitizeContent(
    { html: `<p style="${input.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">x</p>`, css: '' },
    POLICY,
  )
  const match = /^<p(?: style="([^"]*)")?>x<\/p>$/.exec(out.html)
  expect(match).not.toBeNull()
  return (match?.[1] ?? '')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replaceAll('&gt;', '>')
    .replaceAll('&#39;', "'")
}

describe('selectors', () => {
  it.each([
    ['p{color:red}', 'p{color:red}'],
    ['*{color:red}', '*{color:red}'],
    ['P.Lead#Intro{color:red}', 'p.Lead#Intro{color:red}'],
    ['.a.b , .c{color:red}', '.a.b,.c{color:red}'],
    ['div   p{color:red}', 'div p{color:red}'],
    ['div>p{color:red}', 'div>p{color:red}'],
    ['div  >  p + a ~ b{color:red}', 'div>p+a~b{color:red}'],
    ['[title]{color:red}', '[title]{color:red}'],
    ['a[href="x"]{color:red}', 'a[href="x"]{color:red}'],
    ["a[data-kind = 'x y']{color:red}", 'a[data-kind="x y"]{color:red}'],
    ['a[lang|=en]{color:red}', 'a[lang|="en"]{color:red}'],
    [
      'a[class~=x][href^=https][href$=".pdf"][href*=doc]{color:red}',
      'a[class~="x"][href^="https"][href$=".pdf"][href*="doc"]{color:red}',
    ],
    ['a:hover{color:red}', 'a:hover{color:red}'],
    [
      'a:HOVER:focus:focus-visible:focus-within:active:visited:link:any-link{color:red}',
      'a:hover:focus:focus-visible:focus-within:active:visited:link:any-link{color:red}',
    ],
    ['li:first-child:last-child:only-child{color:red}', 'li:first-child:last-child:only-child{color:red}'],
    [
      'p:first-of-type:last-of-type:only-of-type:empty{color:red}',
      'p:first-of-type:last-of-type:only-of-type:empty{color:red}',
    ],
    [
      'button:disabled:enabled:checked:target{color:red}',
      'button:disabled:enabled:checked:target{color:red}',
    ],
    ['li:nth-child( 2n + 1 ){color:red}', 'li:nth-child(2n+1){color:red}'],
    ['li:nth-child(odd){color:red}', 'li:nth-child(odd){color:red}'],
    ['li:nth-last-child(EVEN){color:red}', 'li:nth-last-child(even){color:red}'],
    ['li:nth-of-type(-n+3){color:red}', 'li:nth-of-type(-n+3){color:red}'],
    ['li:nth-last-of-type(3){color:red}', 'li:nth-last-of-type(3){color:red}'],
    ['li:nth-child(2n-1){color:red}', 'li:nth-child(2n-1){color:red}'],
    ['li:nth-child(n){color:red}', 'li:nth-child(n){color:red}'],
    ['a:not(.x):not( b , i ){color:red}', 'a:not(.x):not(b,i){color:red}'],
    ['a:is(.x > b){color:red}', 'a:is(.x>b){color:red}'],
    [':where(p, li) a{color:red}', ':where(p,li) a{color:red}'],
    ['p::before{content:"x"}', 'p::before{content:"x"}'],
    ['p:after{content:"x"}', 'p::after{content:"x"}'],
    ['li::marker{color:red}', 'li::marker{color:red}'],
    ['p::first-line{color:red}', 'p::first-line{color:red}'],
    ['p::first-letter{color:red}', 'p::first-letter{color:red}'],
    ['p::selection{color:red}', 'p::selection{color:red}'],
    ['a:hover::before{content:"x"}', 'a:hover::before{content:"x"}'],
    ['.日本語{color:red}', '.日本語{color:red}'],
  ])('keeps %s', (input, expected) => {
    expect(css(input)).toBe(expected)
  })

  it.each([
    ['html{color:red}'],
    ['body{color:red}'],
    ['html body p{color:red}'],
    ['script{display:block}'],
    ['iframe{display:block}'],
    ['custom-element{color:red}'],
    [':root{color:red}'],
    [':host{color:red}'],
    [':host(.x){color:red}'],
    [':host-context(body){color:red}'],
    ['p:has(a){color:red}'],
    ['p:not(:has(a)){color:red}'],
    ['::slotted(p){color:red}'],
    ['::part(x){color:red}'],
    ['#ayumi-box{display:none}'],
    ['#AYUMI-close{display:none}'],
    ['.ayumi-anything{color:red}'],
    ['[id=ayumi-close]{display:none}'],
    ['[id^="ayumi-"]{display:none}'],
    ['[data-ayumi-s]{color:red}'],
    ['p #ayumi-content{color:red}'],
    ['p, #ayumi-root{color:red}'],
    ['a:not(#ayumi-x){color:red}'],
    ['p > {color:red}'],
    ['> p{color:red}'],
    ['p >> a{color:red}'],
    ['p || a{color:red}'],
    ['svg|a{color:red}'],
    ['*|*{color:red}'],
    ['&{color:red}'],
    ['p,{color:red}'],
    [',p{color:red}'],
    ['{color:red}'],
    ['p::before:hover{color:red}'],
    ['p::before a{color:red}'],
    ['a:not(p::before){color:red}'],
    ['p::backdrop{color:red}'],
    ['p::-webkit-scrollbar{width:0}'],
    ['p:fullscreen{color:red}'],
    ['a:nth-child(2n of .x){color:red}'],
    ['a:nth-child(2.5n){color:red}'],
    ['a:nth-child(1e3){color:red}'],
    ['a:nth-child(){color:red}'],
    ['a:nth-child(n + ){color:red}'],
    ['a:is(){color:red}'],
    ['a:not(:not(:not(:not(:not(b))))){color:red}'],
    ['a[href=x i]{color:red}'],
    ['a[href="a"b]{color:red}'],
    ['a[=x]{color:red}'],
    ['a[href==x]{color:red}'],
    ['a[href="x\\"y"]{color:red}'],
    ['a[hr\\65 f]{color:red}'],
    ['.a\\:b{color:red}'],
    ['\\68tml{color:red}'],
    ['#123{color:red}'],
    ['a/**/b{color:red}'],
    ['a b c d !{color:red}'],
    ['a;b{color:red}'],
    ['a(b){color:red}'],
    ['@x{color:red}'],
    ['100%{color:red}'],
  ])('removes the rule %j', (input) => {
    expect(css(input)).toBe('')
  })

  it('removes the whole rule when one selector of the list is not allowed', () => {
    expect(css('p, html, a{color:red} b{color:blue}')).toBe('b{color:blue}')
    expect(removed('p, html{color:red}')).toEqual([{ kind: 'rule', name: 'selector', count: 1 }])
  })

  it('drops rules nested inside style rules and keeps the declarations around them', () => {
    expect(
      css('p{color:red; a{color:blue} top:1px; &:hover{left:0} @media screen{left:1px} bottom:2px}'),
    ).toBe('p{color:red;top:1px;bottom:2px}')
    expect(removed('p{a{color:blue}}')).toEqual([{ kind: 'rule', name: 'nested-rule', count: 1 }])
  })
})

describe('at-rules', () => {
  it.each([
    ['@media screen{p{color:red}}', '@media screen{p{color:red}}'],
    [
      '@MEDIA Screen AND (Min-Width: 600PX){p{color:red}}',
      '@media screen and (min-width:600px){p{color:red}}',
    ],
    ['@media not print{p{color:red}}', '@media not print{p{color:red}}'],
    [
      '@media only screen and (max-width:40em) and (orientation:landscape){p{color:red}}',
      '@media only screen and (max-width:40em) and (orientation:landscape){p{color:red}}',
    ],
    ['@media (min-width:0) , print{p{color:red}}', '@media (min-width:0),print{p{color:red}}'],
    ['@media (prefers-color-scheme:dark){p{color:red}}', '@media (prefers-color-scheme:dark){p{color:red}}'],
    [
      '@media (prefers-reduced-motion:reduce) and (hover:hover) and (pointer:coarse){p{color:red}}',
      '@media (prefers-reduced-motion:reduce) and (hover:hover) and (pointer:coarse){p{color:red}}',
    ],
    ['@media not (hover:none){p{color:red}}', '@media not (hover:none){p{color:red}}'],
    [
      '@media (height:10vh) and (min-height:1rem) and (max-height:99.5px) and (width:3cm){p{color:red}}',
      '@media (height:10vh) and (min-height:1rem) and (max-height:99.5px) and (width:3cm){p{color:red}}',
    ],
    ['@media{p{color:red}}', '@media all{p{color:red}}'],
    [
      '@media screen{@media (min-width:1px){p{color:red}}}',
      '@media screen{@media (min-width:1px){p{color:red}}}',
    ],
    ['@supports (display:grid){p{display:grid}}', '@supports (display:grid){p{display:grid}}'],
    ['@supports not (display:grid){p{float:left}}', '@supports not (display:grid){p{float:left}}'],
    [
      '@supports (display:grid) and (gap:1px){p{gap:1px}}',
      '@supports (display:grid) and (gap:1px){p{gap:1px}}',
    ],
    [
      '@supports (display:grid) or (display:flex) or (float:left){p{color:red}}',
      '@supports (display:grid) or (display:flex) or (float:left){p{color:red}}',
    ],
    [
      '@supports ((display:grid) and (not (float:left))){p{color:red}}',
      '@supports ((display:grid) and (not (float:left))){p{color:red}}',
    ],
    ['@keyframes fade{from{opacity:0}to{opacity:1}}', '@keyframes fade{from{opacity:0}to{opacity:1}}'],
    [
      '@keyframes Slide_in-2{ 0% , 50.5% {top:0} FROM{left:0} 100%{top:1px}}',
      '@keyframes Slide_in-2{0%,50.5%{top:0}from{left:0}100%{top:1px}}',
    ],
    ['@media screen{@keyframes k{to{opacity:1}}}', '@media screen{@keyframes k{to{opacity:1}}}'],
  ])('keeps %s', (input, expected) => {
    expect(css(input)).toBe(expected)
  })

  it.each([
    ['@import url("https://example.org/x.css");'],
    ['@import "https://example.org/x.css" screen;'],
    ['@charset "utf-7";'],
    ['@namespace svg url(http://www.w3.org/2000/svg);'],
    ['@font-face{font-family:x;src:url(https://example.org/f.woff2)}'],
    ['@page{margin:0}'],
    ['@layer a{p{color:red}}'],
    ['@container (min-width:1px){p{color:red}}'],
    ['@property --x{syntax:"*";inherits:true}'],
    ['@scope (p){a{color:red}}'],
    ['@starting-style{p{color:red}}'],
    ['@document url(https://example.org/){p{color:red}}'],
    ['@-webkit-keyframes k{to{opacity:1}}'],
    ['@unknown-thing{p{color:red}}'],
    ['@media tv{p{color:red}}'],
    ['@media screen and (min-width >= 600px){p{color:red}}'],
    ['@media (400px <= width <= 700px){p{color:red}}'],
    ['@media (hover){p{color:red}}'],
    ['@media (color){p{color:red}}'],
    ['@media (min-resolution:2dppx){p{color:red}}'],
    ['@media (min-width:calc(1px + 2px)){p{color:red}}'],
    ['@media (min-width:5){p{color:red}}'],
    ['@media (orientation:sideways){p{color:red}}'],
    ['@media screen or (hover:hover){p{color:red}}'],
    ['@media only (hover:hover){p{color:red}}'],
    ['@media screen and(min-width:1px){p{color:red}}'],
    ['@media screen, tv{p{color:red}}'],
    ['@media screen;'],
    ['@supports (behavior:url(x)){p{color:red}}'],
    ['@supports (display:grid) and (display:flex) or (float:left){p{color:red}}'],
    ['@supports selector(:has(a)){p{color:red}}'],
    ['@supports (background:url(https://example.org/x.png)){p{color:red}}'],
    ['@supports display:grid{p{color:red}}'],
    ['@keyframes ayumi-in{to{opacity:1}}'],
    ['@keyframes AYUMI-x{to{opacity:1}}'],
    ['@keyframes "quoted"{to{opacity:1}}'],
    ['@keyframes none{to{opacity:1}}'],
    ['@keyframes 1st{to{opacity:1}}'],
    [`@keyframes ${'k'.repeat(65)}{to{opacity:1}}`],
    ['@keyframes a b{to{opacity:1}}'],
    ['@keyframes k{middle{opacity:1}}'],
    ['@keyframes k{120%{opacity:1}}'],
    ['@keyframes k{-1%{opacity:1}}'],
    ['@keyframes k{p{opacity:1}}'],
  ])('removes %j', (input) => {
    expect(css(input)).toBe('')
  })

  it('reports removed at-rules by name', () => {
    expect(removed('@import "x"; @font-face{src:url(x)} @whatever-this-is{a{b:c}}')).toEqual([
      { kind: 'rule', name: '@import', count: 1 },
      { kind: 'rule', name: '@font-face', count: 1 },
      { kind: 'rule', name: '@other', count: 1 },
    ])
  })

  it('limits rules to 2,000 and at-rule nesting to 8', () => {
    const many = sanitizeContent({ html: '', css: 'p{top:0}'.repeat(2100) }, POLICY)
    expect(many.css).toBe('p{top:0}'.repeat(2000))
    expect(many.removed.css).toContainEqual({ kind: 'limit', name: 'css-rules', count: 100 })
    const nest = (depth: number): string => '@media screen{'.repeat(depth) + 'p{top:0}' + '}'.repeat(depth)
    expect(css(nest(8))).toBe(nest(8))
    expect(css(nest(9))).toBe('')
    expect(removed(nest(9))).toContainEqual({ kind: 'limit', name: 'css-nesting', count: 1 })
  })

  it('ignores HTML comment delimiters at the top level and unterminated input', () => {
    expect(css('<!-- p{color:red} -->')).toBe('p{color:red}')
    expect(css('p{color:red')).toBe('p{color:red}')
    expect(css('p{color:"red')).toBe('p{color:"red"}')
    expect(css('@media screen{p{color:red')).toBe('@media screen{p{color:red}}')
    expect(css('p{color:red}}} a{top:0}')).toBe('p{color:red}')
  })
})

describe('declarations', () => {
  it.each([
    ['color:red', 'color:red'],
    ['COLOR : Red ! IMPORTANT', 'color:Red!important'],
    ['margin:0 auto;padding:1px 2em 3% 4rem', 'margin:0 auto;padding:1px 2em 3% 4rem'],
    ['width:calc(100% - (2 * 16px))', 'width:calc(100% - (2 * 16px))'],
    [
      'width:min(10px,5vw);height:max(1px,2px);font-size:clamp(1rem,2vw,3rem)',
      'width:min(10px,5vw);height:max(1px,2px);font-size:clamp(1rem,2vw,3rem)',
    ],
    ['color:RGB(0 0 0 / 50%)', 'color:rgb(0 0 0 / 50%)'],
    [
      'color:rgba(0,0,0,.5);background:hsl(120deg 50% 50%);border-color:hsla(1,2%,3%,.4)',
      'color:rgba(0,0,0,.5);background:hsl(120deg 50% 50%);border-color:hsla(1,2%,3%,.4)',
    ],
    [
      'color:hwb(1 2% 3%);background-color:lab(50% 1 2);outline-color:lch(1% 2 3)',
      'color:hwb(1 2% 3%);background-color:lab(50% 1 2);outline-color:lch(1% 2 3)',
    ],
    [
      'color:oklab(1 0 0);background:oklch(1 0 0);border-color:color(display-p3 1 0 0)',
      'color:oklab(1 0 0);background:oklch(1 0 0);border-color:color(display-p3 1 0 0)',
    ],
    ['color:color-mix(in srgb, red 40%, blue)', 'color:color-mix(in srgb, red 40%, blue)'],
    ['color:#FFF;background:#00ff00aa', 'color:#FFF;background:#00ff00aa'],
    ['color:var(--brand, #333)', 'color:var(--brand, #333)'],
    ['--brand: #333; --Space_2: calc(2 * 4px)', '--brand:#333;--Space_2:calc(2 * 4px)'],
    [
      'background:linear-gradient(to right, red 0%, blue 100%)',
      'background:linear-gradient(to right, red 0%, blue 100%)',
    ],
    [
      'background:radial-gradient(circle at center, red, blue),conic-gradient(red, blue)',
      'background:radial-gradient(circle at center, red, blue),conic-gradient(red, blue)',
    ],
    [
      'background-image:repeating-linear-gradient(45deg, red 0 10px, blue 10px 20px)',
      'background-image:repeating-linear-gradient(45deg, red 0 10px, blue 10px 20px)',
    ],
    [
      'background:repeating-radial-gradient(red, blue 10px),repeating-conic-gradient(red 0 25%, blue 0 50%)',
      'background:repeating-radial-gradient(red, blue 10px),repeating-conic-gradient(red 0 25%, blue 0 50%)',
    ],
    [
      'transform:translate(1px,2px) translateX(1px) translateY(2px) translateZ(0) translate3d(1px,2px,3px)',
      'transform:translate(1px,2px) translateX(1px) translateY(2px) translateZ(0) translate3d(1px,2px,3px)',
    ],
    [
      'transform:SCALE(2) scalex(1) scaleY(1) scaleZ(1) scale3d(1,1,1)',
      'transform:scale(2) scaleX(1) scaleY(1) scaleZ(1) scale3d(1,1,1)',
    ],
    [
      'transform:rotate(45deg) rotateX(1turn) rotateY(1rad) rotateZ(1grad) rotate3d(1,0,0,90deg)',
      'transform:rotate(45deg) rotateX(1turn) rotateY(1rad) rotateZ(1grad) rotate3d(1,0,0,90deg)',
    ],
    [
      'transform:skew(1deg,2deg) skewX(1deg) skewY(2deg) matrix(1,0,0,1,0,0) perspective(100px)',
      'transform:skew(1deg,2deg) skewX(1deg) skewY(2deg) matrix(1,0,0,1,0,0) perspective(100px)',
    ],
    [
      'transform:matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)',
      'transform:matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)',
    ],
    [
      'filter:blur(2px) brightness(1.2) contrast(90%) drop-shadow(0 1px 2px rgba(0,0,0,.4))',
      'filter:blur(2px) brightness(1.2) contrast(90%) drop-shadow(0 1px 2px rgba(0,0,0,.4))',
    ],
    [
      'filter:grayscale(1) hue-rotate(90deg) invert(1) opacity(.5) saturate(2) sepia(1)',
      'filter:grayscale(1) hue-rotate(90deg) invert(1) opacity(.5) saturate(2) sepia(1)',
    ],
    [
      'transition:opacity .3s cubic-bezier(.4,0,.2,1), transform 1s steps(4, end)',
      'transition:opacity .3s cubic-bezier(.4,0,.2,1), transform 1s steps(4, end)',
    ],
    [
      'display:grid;grid-template-columns:repeat(auto-fill, minmax(120px, 1fr)) fit-content(40%)',
      'display:grid;grid-template-columns:repeat(auto-fill, minmax(120px, 1fr)) fit-content(40%)',
    ],
    [
      'grid-template-columns:[full-start] 1fr [content-start content-end] 1fr [full-end]',
      'grid-template-columns:[full-start] 1fr [content-start content-end] 1fr [full-end]',
    ],
    ['grid-template-areas:"head head" "main side"', 'grid-template-areas:"head head" "main side"'],
    ['padding-top:env(safe-area-inset-top, 20px)', 'padding-top:env(safe-area-inset-top, 20px)'],
    ['animation:fade 1s ease-in-out infinite alternate', 'animation:fade 1s ease-in-out infinite alternate'],
    [
      'font-family:\'Noto Sans JP\', "Helvetica Neue", sans-serif',
      'font-family:"Noto Sans JP", "Helvetica Neue", sans-serif',
    ],
    ['font:italic 700 16px/1.5 serif', 'font:italic 700 16px/1.5 serif'],
    [
      'position:fixed;top:-10px;z-index:2147483647;inset:0',
      'position:fixed;top:-10px;z-index:2147483647;inset:0',
    ],
    [
      'margin-inline:auto;padding-block-start:1em;inset-inline-end:0;border-start-start-radius:4px',
      'margin-inline:auto;padding-block-start:1em;inset-inline-end:0;border-start-start-radius:4px',
    ],
    [
      'aspect-ratio:16 / 9;object-fit:cover;gap:8px;pointer-events:none;user-select:none;cursor:pointer',
      'aspect-ratio:16 / 9;object-fit:cover;gap:8px;pointer-events:none;user-select:none;cursor:pointer',
    ],
    [
      'box-shadow:0 1px 2px rgba(0,0,0,.2), inset 0 0 0 1px #fff;text-shadow:1px 1px 0 #000',
      'box-shadow:0 1px 2px rgba(0,0,0,.2), inset 0 0 0 1px #fff;text-shadow:1px 1px 0 #000',
    ],
    ['width:1e3px;height:+.5em;margin:-0.25rem', 'width:1e3px;height:+.5em;margin:-0.25rem'],
    [`background:url(${PIXEL})`, `background:url("${PIXEL}")`],
    [`background-image:URL( "${ASSET_ORIGIN}/bg.png" )`, `background-image:url("${ASSET_ORIGIN}/bg.png")`],
    [
      `list-style:square url('${ASSET_ORIGIN}/dot.png');--bg:url(${ASSET_ORIGIN}/v.png)`,
      `list-style:square url("${ASSET_ORIGIN}/dot.png");--bg:url("${ASSET_ORIGIN}/v.png")`,
    ],
    [
      'content:"a" attr(data-x) counter(item) counters(item, ".") open-quote close-quote',
      'content:"a" attr(data-x) counter(item) counters(item, ".") open-quote close-quote',
    ],
    ['content:none', 'content:none'],
    ['content:"it\'s > ; { } @"', 'content:"it\'s > ; { } @"'],
    ['content:\'say "hi"\'', 'content:\'say "hi"\''],
    ['content:attr(title, "none")', 'content:attr(title,"none")'],
    ['quotes:"«" "»"', 'quotes:"«" "»"'],
    [
      '-webkit-line-clamp:3;-webkit-box-orient:vertical;display:-webkit-box',
      '-webkit-line-clamp:3;-webkit-box-orient:vertical;display:-webkit-box',
    ],
  ])('keeps %s', (input, expected) => {
    expect(style(input)).toBe(expected)
    expect(css(`p{${input}}`)).toBe(`p{${expected}}`)
  })

  it.each([
    ['behavior:url(script.htc)'],
    ['-moz-binding:url(https://example.org/x.xml#x)'],
    ['-ms-filter:"progid:DXImageTransform"'],
    ['unknown-property:1'],
    ['all:initial'],
    ['src:url(https://example.org/f.woff)'],
    ['mask-image:url(https://assets.example.com/m.svg)'],
    ['clip-path:url(#clip)'],
    ['--ayumi-x:1px'],
    ['--AYUMI-secret:1'],
    ['--:1'],
    [`--${'x'.repeat(70)}:1`],
    ['color:expression(alert(1))'],
    ['width:expression(document.body.clientWidth)'],
    ['background:url(https://example.org/t.gif)'],
    ['background:url("https://example.org/t.gif")'],
    ['background:url(//assets.example.com/a.png)'],
    ['background:url(/a.png)'],
    ['background:url(a.png)'],
    ['background:url()'],
    ['background:url("")'],
    [`background:url(${ASSET_ORIGIN}/a.png, ${ASSET_ORIGIN}/b.png)`],
    [`background:url("${ASSET_ORIGIN}/a.png" "x")`],
    [`background:url(var(--u))`],
    [`background:url(${ASSET_ORIGIN}/a b.png)`],
    ['background:url(data:image/svg+xml,<svg/>)'],
    ['background:url(data:text/html;base64,AAAA)'],
    ['background:url(javascript:alert(1))'],
    ['background:image-set("https://assets.example.com/a.png" 1x)'],
    ['background:image(https://assets.example.com/a.png)'],
    ['background:src("https://assets.example.com/a.png")'],
    ['background:-webkit-image-set(url(https://assets.example.com/a.png) 1x)'],
    ['background:element(#x)'],
    ['background:paint(worklet)'],
    ['background:cross-fade(red, blue)'],
    [`color:url(${ASSET_ORIGIN}/a.png)`],
    [`filter:url(${ASSET_ORIGIN}/f.svg#f)`],
    [`content:url(${ASSET_ORIGIN}/a.png)`],
    ['content:"a" red'],
    ['content:linear-gradient(red, blue)'],
    ['content:"x" / "alt"'],
    ['content:attr(href url)'],
    ['content:attr(data-x type(*))'],
    ['content:attr(data-ayumi-s)'],
    ['color:r\\65 d'],
    ['col\\6fr:red'],
    ['color:"\\3c"'],
    ['content:"\\""'],
    ['content:"<b>"'],
    ['content:"a/*b"'],
    ['content:"both \' and \\" quotes"'],
    ['color:red /* note */'],
    ['color:/**/red'],
    ['color:red{}'],
    ['color:{red}'],
    ['color:(red;blue)'],
    ['color:<red>'],
    ['color:a > b'],
    ['color:@red'],
    ['color:@media'],
    ['color:red!'],
    ['color:!important'],
    ['color:red !important!'],
    ['color:a=b'],
    ['color:a|b'],
    ['color:a&b'],
    ['color:#'],
    ['color:1px:2px'],
    ['color:var(--ayumi-secret)'],
    ['animation-name:ayumi-in'],
    ['width:10\\70x'],
    ['width:1px2\\33'],
    ['color:'],
    [':red'],
    ['color red'],
    ['grid-template-columns:[a "b"]'],
    ['width:calc(((((((((((((1px)))))))))))))'],
  ])('removes %j', (input) => {
    expect(style(input)).toBe('')
    expect(css(`p{${input}}`)).toBe('')
  })

  it('removes only the offending declaration', () => {
    expect(css('p{color:red;background:url(https://example.org/t.gif);top:0}')).toBe('p{color:red;top:0}')
    expect(
      removed('p{color:red;background:url(https://example.org/t.gif);top:0;behavior:x;co\\6cor:red}'),
    ).toEqual([
      { kind: 'url', name: 'background', count: 1 },
      { kind: 'declaration', name: 'behavior', count: 1 },
      { kind: 'declaration', name: 'color', count: 1 },
    ])
  })

  it('never emits a backslash or < even for strange but valid input', () => {
    const out = css('p{content:"\\3c script\\3e";color:red} a::after{content:"\\\\"} b{font-family:"a\\\nb"}')
    expect(out).toBe('p{color:red}')
  })
})
