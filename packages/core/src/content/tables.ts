function words(text: string): string[] {
  return text.split(' ').filter((word) => word.length > 0)
}

export const ALLOWED_ELEMENTS: ReadonlySet<string> = new Set(
  words(
    'a abbr article aside b blockquote br button caption cite code col colgroup dd del details div dl dt em ' +
      'figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q s section ' +
      'small span strong sub summary sup table tbody td tfoot th thead time tr u ul',
  ),
)

export const DROPPED_WITH_CONTENT: ReadonlySet<string> = new Set(
  words(
    'script style iframe object embed form input textarea select option svg math link meta base template slot ' +
      'video audio source track canvas noscript title frame frameset applet dialog portal',
  ),
)

export const VOID_ELEMENTS: ReadonlySet<string> = new Set(['br', 'col', 'hr', 'img'])

export const RESERVED_PREFIX = 'ayumi-'

export function hasReservedName(value: string): boolean {
  return value.toLowerCase().includes(RESERVED_PREFIX)
}

export const CSS_PROPERTIES: ReadonlySet<string> = new Set(
  words(
    'width height min-width min-height max-width max-height box-sizing ' +
      'margin margin-top margin-right margin-bottom margin-left ' +
      'padding padding-top padding-right padding-bottom padding-left ' +
      'inline-size block-size min-inline-size min-block-size max-inline-size max-block-size ' +
      'margin-block margin-block-start margin-block-end margin-inline margin-inline-start margin-inline-end ' +
      'padding-block padding-block-start padding-block-end padding-inline padding-inline-start padding-inline-end ' +
      'inset inset-block inset-block-start inset-block-end inset-inline inset-inline-start inset-inline-end ' +
      'border-block border-block-start border-block-end border-inline border-inline-start border-inline-end ' +
      'border-block-color border-block-style border-block-width border-inline-color border-inline-style ' +
      'border-inline-width border-block-start-color border-block-start-style border-block-start-width ' +
      'border-block-end-color border-block-end-style border-block-end-width border-inline-start-color ' +
      'border-inline-start-style border-inline-start-width border-inline-end-color border-inline-end-style ' +
      'border-inline-end-width border-start-start-radius border-start-end-radius border-end-start-radius ' +
      'border-end-end-radius ' +
      'display float clear position top right bottom left z-index vertical-align visibility ' +
      'overflow overflow-x overflow-y overflow-wrap overflow-anchor overscroll-behavior overscroll-behavior-x ' +
      'overscroll-behavior-y scroll-behavior scroll-margin scroll-margin-top scroll-margin-right ' +
      'scroll-margin-bottom scroll-margin-left scroll-padding scroll-padding-top scroll-padding-right ' +
      'scroll-padding-bottom scroll-padding-left scroll-snap-align scroll-snap-stop scroll-snap-type ' +
      'flex flex-basis flex-direction flex-flow flex-grow flex-shrink flex-wrap order ' +
      'align-content align-items align-self justify-content justify-items justify-self ' +
      'place-content place-items place-self gap row-gap column-gap ' +
      'grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-column-end ' +
      'grid-column-start grid-row grid-row-end grid-row-start grid-template grid-template-areas ' +
      'grid-template-columns grid-template-rows ' +
      'columns column-count column-width column-fill column-span column-rule column-rule-color ' +
      'column-rule-style column-rule-width ' +
      'font font-family font-size font-style font-weight font-variant font-variant-caps font-variant-numeric ' +
      'font-variant-ligatures font-variant-east-asian font-stretch font-kerning font-feature-settings ' +
      'font-size-adjust font-synthesis font-optical-sizing ' +
      'line-height letter-spacing word-spacing text-align text-align-last text-decoration ' +
      'text-decoration-color text-decoration-line text-decoration-style text-decoration-thickness ' +
      'text-decoration-skip-ink text-underline-offset text-underline-position text-indent text-transform ' +
      'text-shadow text-overflow text-wrap text-rendering text-emphasis text-emphasis-color ' +
      'text-emphasis-style text-emphasis-position text-orientation text-combine-upright text-justify ' +
      'white-space word-break word-wrap line-break hyphens tab-size direction unicode-bidi writing-mode quotes ' +
      'color opacity accent-color caret-color color-scheme mix-blend-mode background-blend-mode ' +
      'background background-attachment background-clip background-color background-image background-origin ' +
      'background-position background-position-x background-position-y background-repeat background-size ' +
      'border border-top border-right border-bottom border-left border-color border-style border-width ' +
      'border-top-color border-top-style border-top-width border-right-color border-right-style ' +
      'border-right-width border-bottom-color border-bottom-style border-bottom-width border-left-color ' +
      'border-left-style border-left-width border-radius border-top-left-radius border-top-right-radius ' +
      'border-bottom-left-radius border-bottom-right-radius border-collapse border-spacing ' +
      'border-image border-image-source border-image-slice border-image-width border-image-outset ' +
      'border-image-repeat outline outline-color outline-offset outline-style outline-width ' +
      'box-shadow box-decoration-break ' +
      'transform transform-origin transform-style transform-box perspective perspective-origin ' +
      'backface-visibility translate rotate scale ' +
      'transition transition-delay transition-duration transition-property transition-timing-function ' +
      'transition-behavior ' +
      'animation animation-delay animation-direction animation-duration animation-fill-mode ' +
      'animation-iteration-count animation-name animation-play-state animation-timing-function ' +
      'filter backdrop-filter ' +
      'cursor pointer-events user-select touch-action resize appearance isolation will-change ' +
      'aspect-ratio object-fit object-position ' +
      'list-style list-style-image list-style-position list-style-type ' +
      'table-layout caption-side empty-cells ' +
      'content counter-increment counter-reset counter-set ' +
      '-webkit-line-clamp -webkit-box-orient -webkit-font-smoothing -webkit-text-size-adjust ' +
      '-webkit-tap-highlight-color -webkit-user-select -webkit-appearance -webkit-backdrop-filter ' +
      '-webkit-overflow-scrolling -moz-osx-font-smoothing',
  ),
)

export const URL_PROPERTIES: ReadonlySet<string> = new Set(
  words('background background-image border-image border-image-source list-style list-style-image cursor'),
)

function canonicalNames(text: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  for (const name of words(text)) map.set(name.toLowerCase(), name)
  return map
}

export const CSS_FUNCTIONS: ReadonlyMap<string, string> = canonicalNames(
  'rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix var calc min max clamp ' +
    'linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient ' +
    'repeating-conic-gradient translate translateX translateY translateZ translate3d scale scaleX scaleY ' +
    'scaleZ scale3d rotate rotateX rotateY rotateZ rotate3d skew skewX skewY matrix matrix3d perspective ' +
    'blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia cubic-bezier ' +
    'steps minmax repeat fit-content env counter counters',
)

export const CONTENT_KEYWORDS: ReadonlySet<string> = new Set(['none', 'normal', 'open-quote', 'close-quote'])
export const CONTENT_FUNCTIONS: ReadonlySet<string> = new Set(['attr', 'counter', 'counters'])

export const PSEUDO_CLASSES: ReadonlySet<string> = new Set(
  words(
    'hover focus focus-visible focus-within active visited link any-link first-child last-child only-child ' +
      'first-of-type last-of-type only-of-type empty disabled enabled checked target',
  ),
)

export const NTH_PSEUDO_CLASSES: ReadonlySet<string> = new Set(
  words('nth-child nth-last-child nth-of-type nth-last-of-type'),
)

export const SELECTOR_LIST_PSEUDO_CLASSES: ReadonlySet<string> = new Set(['not', 'is', 'where'])

export const PSEUDO_ELEMENTS: ReadonlySet<string> = new Set(
  words('before after marker first-line first-letter selection'),
)

export const LEGACY_PSEUDO_ELEMENTS: ReadonlySet<string> = new Set(
  words('before after first-line first-letter'),
)

export const MEDIA_TYPES: ReadonlySet<string> = new Set(['all', 'screen', 'print'])

export const MEDIA_LENGTH_FEATURES: ReadonlySet<string> = new Set(
  words('width height min-width max-width min-height max-height'),
)

export const MEDIA_LENGTH_UNITS: ReadonlySet<string> = new Set(
  words('px em rem ch ex vw vh vmin vmax cm mm in pt pc'),
)

export const MEDIA_KEYWORD_FEATURES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['orientation', new Set(['portrait', 'landscape'])],
  ['prefers-color-scheme', new Set(['light', 'dark'])],
  ['prefers-reduced-motion', new Set(['reduce', 'no-preference'])],
  ['hover', new Set(['none', 'hover'])],
  ['pointer', new Set(['none', 'coarse', 'fine'])],
])

export const KNOWN_AT_RULES: ReadonlySet<string> = new Set(
  words(
    'import font-face charset namespace page layer container property counter-style font-feature-values ' +
      'font-palette-values scope starting-style document viewport position-try view-transition media supports ' +
      'keyframes -webkit-keyframes -moz-keyframes -moz-document',
  ),
)

export const RESERVED_KEYFRAME_NAMES: ReadonlySet<string> = new Set(
  words('none initial inherit unset revert revert-layer default'),
)

export const CSS_UNITS: ReadonlySet<string> = new Set(
  words(
    'px em rem ex ch cap ic lh rlh vw vh vi vb vmin vmax svw svh lvw lvh dvw dvh cqw cqh cqi cqb cqmin cqmax ' +
      'cm mm q in pt pc deg grad rad turn s ms hz khz dpi dpcm dppx x fr',
  ),
)
