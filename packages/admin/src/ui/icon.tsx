import type { ReactNode } from 'react'
import { cx } from './cx.js'

const ICON_PATHS = {
  dashboard: (
    <>
      <rect x="2.5" y="2.5" width="4.5" height="6" rx="1.2" />
      <rect x="9" y="2.5" width="4.5" height="3.5" rx="1.2" />
      <rect x="2.5" y="10.5" width="4.5" height="3" rx="1.2" />
      <rect x="9" y="8" width="4.5" height="5.5" rx="1.2" />
    </>
  ),
  campaign: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <rect x="5" y="7" width="6" height="4" rx="1" />
      <path d="M5 4.8h2.5" />
    </>
  ),
  segment: (
    <>
      <circle cx="6" cy="8" r="3.6" />
      <circle cx="10" cy="8" r="3.6" />
    </>
  ),
  event: (
    <>
      <path d="M1.8 8.5h2.6l1.6-4.5 2.6 8 1.7-5 .8 1.5h3.1" />
    </>
  ),
  profile: (
    <>
      <circle cx="8" cy="5.4" r="2.6" />
      <path d="M3 13.5c.3-2.6 2.3-4 5-4s4.7 1.4 5 4" />
    </>
  ),
  team: (
    <>
      <circle cx="6" cy="5.6" r="2.3" />
      <path d="M1.8 13.2c.2-2.3 1.9-3.7 4.2-3.7s4 1.4 4.2 3.7" />
      <path d="M10.6 3.6a2.2 2.2 0 0 1 0 4.2M12 9.8c1.3.5 2.1 1.7 2.3 3.4" />
    </>
  ),
  key: (
    <>
      <circle cx="5.2" cy="10.8" r="2.7" />
      <path d="M7.2 8.8 13.2 2.8M11 5l1.8 1.8M9.2 6.8l1.3 1.3" />
    </>
  ),
  audit: (
    <>
      <path d="M4 2.5h6l2.5 2.5v8.5h-8.5z" />
      <path d="M6.2 7.2h3.6M6.2 9.6h3.6M6.2 12h2" />
    </>
  ),
  settings: (
    <>
      <path d="M2.5 5h5.5M11.5 5h2M2.5 11h2M8 11h5.5" />
      <circle cx="9.7" cy="5" r="1.7" />
      <circle cx="6.2" cy="11" r="1.7" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2 13.5 13.5" />
    </>
  ),
  alert: (
    <>
      <path d="M8 2.6 14 13H2z" />
      <path d="M8 6.6v3" />
      <path d="M8 11.3v.1" />
    </>
  ),
  chevDown: (
    <>
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </>
  ),
  chevRight: (
    <>
      <path d="M6.5 4.5 10 8l-3.5 3.5" />
    </>
  ),
  chevUpDown: (
    <>
      <path d="M5 6.2 8 3.5l3 2.7M5 9.8l3 2.7 3-2.7" />
    </>
  ),
  plus: (
    <>
      <path d="M8 3.5v9M3.5 8h9" />
    </>
  ),
  check: (
    <>
      <path d="M3.5 8.3 6.6 11.3 12.5 4.8" />
    </>
  ),
  x: (
    <>
      <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />
    </>
  ),
  more: (
    <>
      <path d="M3.5 8h.1M8 8h.1M12.5 8h.1" strokeWidth="2" />
    </>
  ),
  up: (
    <>
      <path d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10" />
    </>
  ),
  down: (
    <>
      <path d="M4.5 4.5 11.5 11.5M11.5 6v5.5H6" />
    </>
  ),
  importIn: (
    <>
      <path d="M8 2.5v7.5M5 7.2l3 3 3-3M3 12.8h10" />
    </>
  ),
  table: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M2.5 6.5h11M2.5 9.8h11M6.5 6.5V13" />
    </>
  ),
  monitor: (
    <>
      <rect x="2" y="3" width="12" height="8" rx="1.5" />
      <path d="M6 13.5h4M8 11v2.5" />
    </>
  ),
  phone: (
    <>
      <rect x="4.5" y="2" width="7" height="12" rx="1.7" />
      <path d="M7.3 11.8h1.4" />
    </>
  ),
  pause: (
    <>
      <path d="M6 4v8M10 4v8" />
    </>
  ),
  chart: (
    <>
      <path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5" />
    </>
  ),
  braces: (
    <>
      <path d="M6 2.5c-1.5 0-2 .7-2 2v1.7c0 .9-.5 1.5-1.5 1.8 1 .3 1.5.9 1.5 1.8v1.7c0 1.3.5 2 2 2M10 2.5c1.5 0 2 .7 2 2v1.7c0 .9.5 1.5 1.5 1.8-1 .3-1.5.9-1.5 1.8v1.7c0 1.3-.5 2-2 2" />
    </>
  ),
  grid: (
    <>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </>
  ),
  route: (
    <>
      <circle cx="3.8" cy="12" r="1.5" />
      <circle cx="12.2" cy="4" r="1.5" />
      <path d="M5.3 12H9a2 2 0 0 0 2-2V8M12.2 5.5V6" />
    </>
  ),
  menu: (
    <>
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    </>
  ),
  qr: (
    <>
      <rect x="2.5" y="2.5" width="4" height="4" rx=".8" />
      <rect x="9.5" y="2.5" width="4" height="4" rx=".8" />
      <rect x="2.5" y="9.5" width="4" height="4" rx=".8" />
      <path d="M9.5 9.5h1.5v1.5M13.5 9.5v4h-2.5M9.5 13.5v-.5" />
    </>
  ),
  image: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <circle cx="6" cy="6.5" r="1.2" />
      <path d="m2.5 11.5 3.5-3 2.5 2 2-1.5 3 2.5" />
    </>
  ),
  page: (
    <>
      <path d="M4 2.5h5.5l2.5 2.5v8.5H4z" />
      <path d="M9.5 2.5V5H12" />
    </>
  ),
  play: (
    <>
      <path d="M5.5 3.8v8.4l6.5-4.2z" />
    </>
  ),
  spark: (
    <>
      <path d="M8 2.5v3M8 10.5v3M2.5 8h3M10.5 8h3M4.3 4.3l1.8 1.8M9.9 9.9l1.8 1.8M11.7 4.3 9.9 6.1M6.1 9.9l-1.8 1.8" />
    </>
  ),
  eye: (
    <>
      <path d="M1.8 8c1.5-2.7 3.6-4 6.2-4s4.7 1.3 6.2 4c-1.5 2.7-3.6 4-6.2 4s-4.7-1.3-6.2-4z" />
      <circle cx="8" cy="8" r="1.8" />
    </>
  ),
  pointer: (
    <>
      <path d="M4 2.8 12.5 7.5 8.8 8.8 7.5 12.5z" />
    </>
  ),
  link: (
    <>
      <path d="M6.8 9.2 9.2 6.8M7.3 4.7l1-1a2.8 2.8 0 0 1 4 4l-1 1M8.7 11.3l-1 1a2.8 2.8 0 0 1-4-4l1-1" />
    </>
  ),
  app: (
    <>
      <rect x="3" y="3" width="10" height="10" rx="2.5" />
      <path d="M6 8h4" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2 1.3" />
    </>
  ),
  people: (
    <>
      <circle cx="8" cy="5.4" r="2.6" />
      <path d="M3 13.5c.3-2.6 2.3-4 5-4s4.7 1.4 5 4" />
    </>
  ),
  bolt: (
    <>
      <path d="M9 2 4 9h3.5L7 14l5-7H8.5z" />
    </>
  ),
  calendar: (
    <>
      <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" />
      <path d="M2.5 6.8h11M5.5 2.2v2.3M10.5 2.2v2.3" />
    </>
  ),
  split: (
    <>
      <path d="M2.5 8h3.5l3-4h4.5M6 8l3 4h4.5" />
    </>
  ),
  target: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="2.3" />
    </>
  ),
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 3.5V3a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 7.3v3.4M8 5.2v.1" />
    </>
  ),
  wrap: (
    <>
      <path d="M2.5 4h11M2.5 8h8.5a2 2 0 0 1 0 4H8.5M10 10.5 8.5 12l1.5 1.5M2.5 12h3" />
    </>
  ),
  trash: (
    <>
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5" />
      <path d="M4.5 4.5l.6 8.2a1 1 0 0 0 1 .8h3.8a1 1 0 0 0 1-.8l.6-8.2M7 7v4M9 7v4" />
    </>
  ),
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof ICON_PATHS
export type IconSize = 12 | 14 | 16 | 20

export const ICON_NAMES = Object.keys(ICON_PATHS) as readonly IconName[]

const SIZE_CLASSES: Record<IconSize, string> = {
  12: 'size-3',
  14: 'size-3.5',
  16: 'size-4',
  20: 'size-5',
}

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName
  size?: IconSize
  className?: string
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx('shrink-0', SIZE_CLASSES[size], className)}
    >
      {ICON_PATHS[name]}
    </svg>
  )
}
