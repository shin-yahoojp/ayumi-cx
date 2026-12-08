import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { ApiClientContext } from '../api/index.js'
import { LanguageProvider, type Language } from '../i18n/index.js'
import { ToastProvider } from '../ui/index.js'
import { ReauthProvider } from './reauth.js'
import type { ConsoleRuntime } from './runtime.js'
import { SessionProvider } from './session-provider.js'

export function AppProviders({
  runtime,
  language,
  children,
}: {
  runtime: ConsoleRuntime
  language?: Language
  children: ReactNode
}) {
  return (
    <LanguageProvider {...(language ? { initial: language } : {})}>
      <QueryClientProvider client={runtime.queryClient}>
        <ApiClientContext value={runtime.client}>
          <ToastProvider>
            <SessionProvider bridge={runtime.bridge}>
              <ReauthProvider bridge={runtime.bridge}>{children}</ReauthProvider>
            </SessionProvider>
          </ToastProvider>
        </ApiClientContext>
      </QueryClientProvider>
    </LanguageProvider>
  )
}
