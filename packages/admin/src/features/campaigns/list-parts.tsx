import type { CampaignStatus, Position } from '@ayumi-cx/core'
import { cx } from '../../ui/index.js'
import { STATUS_WORD_CLASSES } from './status.js'

const MESSAGE_BOXES: Record<Position, { x: number; y: number; width: number; height: number }> = {
  center: { x: 20, y: 13, width: 32, height: 22 },
  top: { x: 6, y: 9, width: 60, height: 9 },
  bottom: { x: 6, y: 31, width: 60, height: 12 },
  'top-left': { x: 8, y: 10, width: 24, height: 13 },
  'top-right': { x: 40, y: 10, width: 24, height: 13 },
  'bottom-left': { x: 8, y: 30, width: 24, height: 13 },
  'bottom-right': { x: 40, y: 30, width: 24, height: 13 },
}

export function PositionArt({ position }: { position: Position | null }) {
  const box = position ? MESSAGE_BOXES[position] : null
  return (
    <svg
      aria-hidden="true"
      width="72"
      height="48"
      viewBox="0 0 72 48"
      className="block shrink-0 rounded-md border border-line"
    >
      <rect width="72" height="48" className="fill-subtle" />
      <rect x="6" y="4" width="22" height="2.5" rx="1.25" className="fill-line-strong" />
      <rect x="6" y="20" width="18" height="9" rx="1.5" className="fill-line" />
      <rect x="27" y="20" width="18" height="9" rx="1.5" className="fill-line" />
      <rect x="48" y="20" width="18" height="9" rx="1.5" className="fill-line" />
      {box ? (
        <>
          <rect {...box} rx="3" className="fill-raised stroke-line-strong" strokeWidth="0.75" />
          <rect
            x={box.x + 4}
            y={box.y + box.height / 2 - 1.5}
            width={Math.max(8, box.width * 0.45)}
            height="3"
            rx="1.5"
            className="fill-accent"
          />
        </>
      ) : null}
    </svg>
  )
}

function StatusShape({ status }: { status: CampaignStatus }) {
  switch (status) {
    case 'draft':
      return <circle cx="5" cy="5" r="3.5" fill="none" strokeWidth="1.4" className="stroke-line-strong" />
    case 'in_review':
      return (
        <>
          <circle cx="5" cy="5" r="3.5" fill="none" strokeWidth="1.4" className="stroke-warning" />
          <path d="M5 1.5a3.5 3.5 0 0 1 0 7z" className="fill-warning" />
        </>
      )
    case 'published':
      return <circle cx="5" cy="5" r="4" className="fill-success" />
    case 'paused':
      return (
        <>
          <rect x="2" y="1" width="2" height="8" rx="0.5" className="fill-warning" />
          <rect x="6" y="1" width="2" height="8" rx="0.5" className="fill-warning" />
        </>
      )
    case 'archived':
      return <rect x="1.5" y="4" width="7" height="2" rx="1" className="fill-line-strong" />
  }
}

export function StatusMark({ status, label }: { status: CampaignStatus; label: string }) {
  return (
    <span
      className={cx('inline-flex items-center gap-1.5 text-[13px] leading-5', STATUS_WORD_CLASSES[status])}
    >
      <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" className="shrink-0">
        <StatusShape status={status} />
      </svg>
      {label}
    </span>
  )
}

export interface SplitPart {
  basisPoints: number
  className: string
}

export function SplitBar({ parts, label }: { parts: readonly SplitPart[]; label: string }) {
  const total = parts.reduce((sum, part) => sum + part.basisPoints, 0)
  const segments = parts.map((part, index) => {
    const before = parts.slice(0, index).reduce((sum, entry) => sum + entry.basisPoints, 0)
    return {
      className: part.className,
      x: total === 0 ? 0 : (before / total) * 100,
      width: total === 0 ? 0 : (part.basisPoints / total) * 100,
      last: index === parts.length - 1,
    }
  })
  return (
    <svg
      role="img"
      aria-label={label}
      width="100"
      height="8"
      viewBox="0 0 100 8"
      preserveAspectRatio="none"
      className="block h-2 w-full overflow-hidden rounded-full"
    >
      <rect width="100" height="8" className="fill-subtle" />
      {segments.map((segment, index) =>
        segment.width === 0 ? null : (
          <rect
            key={index}
            x={segment.x}
            width={Math.max(0, segment.width - (segment.last ? 0 : 1))}
            height="8"
            className={segment.className}
          />
        ),
      )}
    </svg>
  )
}
