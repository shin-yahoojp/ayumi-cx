import type { AuthenticationResponseJSON } from '@ayumi-cx/core'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import {
  PasskeyPromptError,
  fetchSession,
  isApiError,
  passkeyProof,
  passkeysAvailable,
  queryKeys,
  reauthenticate,
  useApiClient,
} from '../api/index.js'
import { useMessages } from '../i18n/index.js'
import { Button, Dialog, TextField, describeError, uiMessages } from '../ui/index.js'
import { shellMessages } from './messages.js'
import type { SessionBridge } from './runtime.js'
import { useSession } from './session-provider.js'

type Outcome = (confirmed: boolean) => void

function ReauthForm({ onDone }: { onDone: Outcome }) {
  const messages = useMessages(shellMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const queryClient = useQueryClient()
  const { session, endSession } = useSession()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const needsCode = session?.operator.mfaEnrolled === true
  const passkeyOffered = needsCode && session.operator.secondFactors.passkeys > 0 && passkeysAvailable()
  const [useCode, setUseCode] = useState(!passkeyOffered)
  const withPasskey = passkeyOffered && !useCode

  async function handleFailure(caught: unknown) {
    if (caught instanceof PasskeyPromptError) {
      setError(messages.reauthPasskeyCancelled)
      return
    }
    if (isApiError(caught) && caught.status === 401) {
      const current = await fetchSession(client).catch(() => null)
      if (current === null) {
        endSession('expired')
        onDone(false)
        return
      }
      setError(withPasskey ? messages.reauthPasskeyFailed : messages.reauthFailed)
      return
    }
    setError(describeError(caught, ui))
  }

  async function secondFactor(): Promise<{ code?: string; passkey?: AuthenticationResponseJSON }> {
    if (withPasskey) return { passkey: await passkeyProof(client, { access: 'public', reauth: false }) }
    return needsCode && code.trim() ? { code: code.trim() } : {}
  }

  async function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await reauthenticate(client, { password, ...(await secondFactor()) })
      await queryClient.invalidateQueries({ queryKey: queryKeys.session })
      onDone(true)
    } catch (caught) {
      setPassword('')
      await handleFailure(caught)
      setBusy(false)
      passwordRef.current?.focus()
    }
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onDone(false)
      }}
      dismissible={!busy}
      title={messages.reauthTitle}
      description={messages.reauthBody}
      initialFocusRef={passwordRef}
    >
      <form
        onSubmit={(event) => {
          void submit(event)
        }}
        className="flex flex-col gap-4"
      >
        <TextField
          ref={passwordRef}
          label={messages.reauthPassword}
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => {
            setPassword(event.target.value)
          }}
        />
        {needsCode && !withPasskey ? (
          <TextField
            label={messages.reauthCode}
            autoComplete="one-time-code"
            inputMode="text"
            required
            maxLength={40}
            value={code}
            onChange={(event) => {
              setCode(event.target.value)
            }}
          />
        ) : null}
        {passkeyOffered ? (
          <div>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setUseCode((current) => !current)
                setCode('')
                setError(null)
              }}
            >
              {withPasskey ? messages.reauthUseCode : messages.reauthUsePasskey}
            </Button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm font-semibold text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            disabled={busy}
            onClick={() => {
              onDone(false)
            }}
          >
            {ui.cancel}
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={password.length === 0}>
            {withPasskey ? messages.reauthPasskey : messages.reauthSubmit}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

export function ReauthProvider({ bridge, children }: { bridge: SessionBridge; children: ReactNode }) {
  const [resolver, setResolver] = useState<{ resolve: Outcome } | null>(null)
  const pending = useRef<Promise<boolean> | null>(null)

  useEffect(() => {
    bridge.setReauthHandler(() => {
      if (pending.current) return pending.current
      const prompt = new Promise<boolean>((resolve) => {
        setResolver({ resolve })
      }).finally(() => {
        pending.current = null
      })
      pending.current = prompt
      return prompt
    })
    return () => {
      bridge.setReauthHandler(null)
    }
  }, [bridge])

  useEffect(() => {
    return () => {
      resolver?.resolve(false)
    }
  }, [resolver])

  return (
    <>
      {children}
      {resolver ? (
        <ReauthForm
          onDone={(confirmed) => {
            resolver.resolve(confirmed)
            setResolver(null)
          }}
        />
      ) : null}
    </>
  )
}
