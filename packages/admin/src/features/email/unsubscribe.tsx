import { useState } from 'react'
import { unsubscribeEmail } from '../../api/client.js'
import { useMessages } from '../../i18n/index.js'
import { Button, PageHeader } from '../../ui/index.js'
import { emailMessages } from './messages.js'

export function Unsubscribe({ token }: { token: string }) {
  const m = useMessages(emailMessages)
  const [state, setState] = useState<'ready' | 'pending' | 'done' | 'failed'>('ready')
  async function stop() {
    setState('pending')
    try {
      await unsubscribeEmail(token)
      setState('done')
    } catch {
      setState('failed')
    }
  }
  return (
    <main className="mx-auto max-w-lg p-8">
      <PageHeader title={m.unsubscribe} />
      {state === 'done' ? (
        <p role="status">{m.stopped}</p>
      ) : (
        <Button loading={state === 'pending'} onClick={() => void stop()}>
          {m.confirm}
        </Button>
      )}
      {state === 'failed' && <p role="alert">{m.failed}</p>}
    </main>
  )
}
