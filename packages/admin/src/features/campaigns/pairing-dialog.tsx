import { previewCodeSchema, previewRequestSchema, previewResponseSchema, type Campaign } from '@ayumi-cx/core'
import { useState } from 'react'
import { apiPath, useApiClient } from '../../api/index.js'
import { interpolate, useFormatters, useMessages } from '../../i18n/index.js'
import { Button, Dialog, ErrorState, Notice, SelectField, TextField, uiMessages } from '../../ui/index.js'
import { campaignMessages } from './messages.js'

export function normalizePreviewCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase()
}

export interface PairingDialogProps {
  campaign: Campaign
  unsaved: boolean
  onClose: () => void
}

export function PairingDialog({ campaign, unsaved, onClose }: PairingDialogProps) {
  const m = useMessages(campaignMessages)
  const ui = useMessages(uiMessages)
  const format = useFormatters()
  const client = useApiClient()
  const variants = campaign.definition.variants
  const [variantId, setVariantId] = useState(variants[0]?.id ?? '')
  const [code, setCode] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [expiresAt, setExpiresAt] = useState<string | null>(null)
  const normalized = normalizePreviewCode(code)
  const codeValid = previewCodeSchema.safeParse(normalized).success
  const variantName = variants.find((variant) => variant.id === variantId)?.name ?? ''

  async function submit() {
    setTouched(true)
    if (!codeValid || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await client.post(
        apiPath`/campaigns/${campaign.id}/preview`,
        { variantId, code: normalized },
        previewResponseSchema,
        { bodySchema: previewRequestSchema },
      )
      setExpiresAt(result.expiresAt)
      setCode('')
      setTouched(false)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      title={m.pairTitle}
      description={m.pairBody}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {ui.close}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              void submit()
            }}
          >
            {m.pairSubmit}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {unsaved ? <Notice tone="warning">{m.pairUnsaved}</Notice> : null}
        <SelectField
          label={m.pairVariant}
          value={variantId}
          options={variants.map((variant) => ({ value: variant.id, label: variant.name }))}
          onValueChange={setVariantId}
        />
        <TextField
          label={m.pairCode}
          hint={m.pairCodeHint}
          value={code}
          maxLength={16}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="characters"
          required
          error={touched && !codeValid ? m.pairCodeInvalid : undefined}
          onChange={(event) => {
            setCode(event.target.value)
          }}
        />
        {expiresAt ? (
          <p role="status" className="text-sm text-success">
            {interpolate(m.pairDone, { variant: variantName, time: format.dateTime(expiresAt) })}
          </p>
        ) : null}
        {error !== null ? <ErrorState error={error} /> : null}
      </form>
    </Dialog>
  )
}
