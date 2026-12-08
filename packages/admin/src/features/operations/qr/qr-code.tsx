import { useMemo } from 'react'
import { encodeQr, type QrMatrix } from './encoder.js'

const QUIET_ZONE = 4

export function qrPath(matrix: QrMatrix): string {
  const parts: string[] = []
  matrix.modules.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      if (!row[x]) {
        x++
        continue
      }
      const start = x
      while (x < row.length && row[x]) x++
      parts.push(`M${start + QUIET_ZONE} ${y + QUIET_ZONE}h${x - start}v1h${start - x}z`)
    }
  })
  return parts.join('')
}

export function QrCode({ text, label }: { text: string; label: string }) {
  const matrix = useMemo(() => encodeQr(text), [text])
  const extent = matrix.size + QUIET_ZONE * 2
  return (
    <div className="w-fit rounded-lg bg-white p-3 ring-1 ring-line">
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${extent} ${extent}`}
        shapeRendering="crispEdges"
        className="block h-56 w-56"
        data-qr-version={matrix.version}
      >
        <rect width={extent} height={extent} fill="#ffffff" />
        <path d={qrPath(matrix)} fill="#000000" />
      </svg>
    </div>
  )
}
