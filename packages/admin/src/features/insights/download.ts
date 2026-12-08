const SAFE_FILE_NAME = /^[A-Za-z0-9._-]{1,128}$/
const REVOKE_DELAY_MS = 10_000

export function safeFileName(candidate: string | null, fallback: string): string {
  return candidate !== null && SAFE_FILE_NAME.test(candidate) && !candidate.startsWith('.')
    ? candidate
    : fallback
}

export function saveTextFile(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    setTimeout(() => {
      URL.revokeObjectURL(url)
    }, REVOKE_DELAY_MS)
  }
}
