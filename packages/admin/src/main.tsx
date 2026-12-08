import './schema-config.js'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/app.js'
import { createConsoleRuntime } from './app/runtime.js'
import { applyTheme, readStoredTheme } from './app/theme.js'
import './styles.css'

applyTheme(readStoredTheme())

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <StrictMode>
      <App runtime={createConsoleRuntime()} />
    </StrictMode>,
  )
}
