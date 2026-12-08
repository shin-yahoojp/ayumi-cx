;(() => {
  const root = globalThis.document.documentElement
  try {
    const stored = globalThis.localStorage.getItem('ayumi.admin.theme')
    if (stored === 'light' || stored === 'dark') root.setAttribute('data-theme', stored)
  } catch {
    root.removeAttribute('data-theme')
  }
})()
