import './schema-config.js'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/app.js'
import { createConsoleRuntime } from './app/runtime.js'
import { applyTheme, readStoredTheme } from './app/theme.js'
import { Unsubscribe } from './features/email/unsubscribe.js'
import { LanguageProvider } from './i18n/index.js'
import './styles.css'

applyTheme(readStoredTheme())

const container = document.getElementById('root')
if (container) {
  const prefix = '#/email-unsubscribe/'
  const token = window.location.hash.startsWith(prefix) ? window.location.hash.slice(prefix.length) : null
  if (token !== null) window.history.replaceState(null, '', window.location.pathname)
  createRoot(container).render(
    <StrictMode>
      {token !== null ? (
        <LanguageProvider>
          <Unsubscribe token={token} />
        </LanguageProvider>
      ) : (
        <App runtime={createConsoleRuntime()} />
      )}
    </StrictMode>,
  )
}
