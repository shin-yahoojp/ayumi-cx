import {
  PLATFORMS,
  deviceTypeSchema,
  explainRequestSchema,
  explainResponseSchema,
  type Campaign,
  type DeviceType,
  type ExplainRequest,
  type ExplainResponse,
  type Platform,
} from '@ayumi-cx/core'
import { useState } from 'react'
import { apiPath, useApiClient } from '../../api/index.js'
import { interpolate, useMessages } from '../../i18n/index.js'
import { Button, Dialog, ErrorState, RadioGroup, SelectField, TextField, uiMessages } from '../../ui/index.js'
import type { CampaignText } from './issues.js'
import { campaignMessages } from './messages.js'

type SubjectKind = 'visitor' | 'user'
type DeviceChoice = DeviceType | 'unspecified'

interface ExplainForm {
  subjectKind: SubjectKind
  subject: string
  platform: Platform
  device: DeviceChoice
  location: string
  target: 'live' | 'working'
}

export interface ExplainCheck {
  request: ExplainRequest | null
  problems: ReadonlySet<string>
}

export function buildExplainRequest(form: ExplainForm): ExplainCheck {
  const subject = form.subject.trim()
  const location = form.location.trim()
  const candidate = {
    subject: form.subjectKind === 'visitor' ? { visitorId: subject } : { userId: subject },
    platform: form.platform,
    ...(form.device === 'unspecified' ? {} : { deviceType: form.device }),
    location:
      form.platform === 'web'
        ? { kind: 'page', page: { url: location } }
        : { kind: 'screen', screen: { name: location } },
    target: form.target,
  }
  const parsed = explainRequestSchema.safeParse(candidate)
  if (parsed.success) return { request: parsed.data, problems: new Set() }
  return { request: null, problems: new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? ''))) }
}

function fieldError(touched: boolean, problem: boolean, empty: boolean, m: CampaignText): string | undefined {
  if (!touched || !problem) return undefined
  return empty ? m.issueRequired : m.issueFormat
}

function outcomeText(result: ExplainResponse, m: CampaignText): string {
  if (result.outcome === 'eligible') {
    if (result.arm === undefined || result.arm === 'holdout') {
      return interpolate(m.outcome_holdout, { arm: m.armHoldout })
    }
    return interpolate(m.outcome_eligible, { arm: result.arm })
  }
  const reason = result.reason ? m[`reason_${result.reason}`] : m.issueInvalid
  return interpolate(m.outcome_skipped, { reason })
}

export interface ExplainDialogProps {
  campaign: Campaign
  onClose: () => void
}

export function ExplainDialog({ campaign, onClose }: ExplainDialogProps) {
  const m = useMessages(campaignMessages)
  const ui = useMessages(uiMessages)
  const client = useApiClient()
  const [form, setForm] = useState<ExplainForm>(() => ({
    subjectKind: 'visitor',
    subject: '',
    platform: campaign.definition.targeting.platforms[0] ?? 'web',
    device: 'unspecified',
    location: '',
    target: campaign.live ? 'live' : 'working',
  }))
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [result, setResult] = useState<ExplainResponse | null>(null)
  const { request, problems } = buildExplainRequest(form)
  const armName = (arm: string) =>
    campaign.definition.variants.find((variant) => variant.id === arm)?.name ?? arm

  function change(patch: Partial<ExplainForm>) {
    setForm((current) => ({ ...current, ...patch }))
    setResult(null)
  }

  async function submit() {
    setTouched(true)
    if (!request || busy) return
    setBusy(true)
    setError(null)
    try {
      const answer = await client.post(
        apiPath`/campaigns/${campaign.id}/explain`,
        request,
        explainResponseSchema,
        {
          bodySchema: explainRequestSchema,
        },
      )
      setResult(answer.arm && answer.arm !== 'holdout' ? { ...answer, arm: armName(answer.arm) } : answer)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      size="lg"
      title={m.explainTitle}
      description={m.explainBody}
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
            {m.explainSubmit}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <RadioGroup<SubjectKind>
          legend={m.subjectKind}
          inline
          value={form.subjectKind}
          options={[
            { value: 'visitor', label: m.subject_visitor },
            { value: 'user', label: m.subject_user },
          ]}
          onChange={(subjectKind) => {
            change({ subjectKind })
          }}
        />
        <TextField
          label={form.subjectKind === 'visitor' ? m.subject_visitor : m.subject_user}
          value={form.subject}
          required
          maxLength={256}
          spellCheck={false}
          error={fieldError(touched, problems.has('subject'), form.subject.trim() === '', m)}
          onChange={(event) => {
            change({ subject: event.target.value })
          }}
        />
        <div className="grid gap-4 md:grid-cols-2">
          <SelectField<Platform>
            label={m.explainPlatform}
            value={form.platform}
            options={PLATFORMS.map((platform) => ({ value: platform, label: m[`platform_${platform}`] }))}
            onValueChange={(platform) => {
              change({ platform, location: '' })
            }}
          />
          <SelectField<DeviceChoice>
            label={m.explainDevice}
            value={form.device}
            options={[
              { value: 'unspecified', label: m.deviceUnspecified },
              ...deviceTypeSchema.options.map((type) => ({ value: type, label: m[`device_${type}`] })),
            ]}
            onValueChange={(device) => {
              change({ device })
            }}
          />
        </div>
        <TextField
          label={form.platform === 'web' ? m.locationPage : m.locationScreen}
          value={form.location}
          required
          type={form.platform === 'web' ? 'url' : 'text'}
          maxLength={2048}
          error={fieldError(touched, problems.has('location'), form.location.trim() === '', m)}
          onChange={(event) => {
            change({ location: event.target.value })
          }}
        />
        {campaign.live ? (
          <RadioGroup<'live' | 'working'>
            legend={m.explainTarget}
            inline
            value={form.target}
            options={[
              { value: 'live', label: m.target_live },
              { value: 'working', label: m.target_working },
            ]}
            onChange={(target) => {
              change({ target })
            }}
          />
        ) : null}
        <div role="status" className="text-sm text-ink">
          {result ? (
            <>
              <p className="font-semibold">{outcomeText(result, m)}</p>
              {result.detail ? (
                <p className="text-muted">{interpolate(m.explainDetail, { detail: result.detail })}</p>
              ) : null}
            </>
          ) : null}
        </div>
        {error !== null ? <ErrorState error={error} /> : null}
      </form>
    </Dialog>
  )
}
