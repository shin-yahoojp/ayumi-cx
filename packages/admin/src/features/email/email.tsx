import { emailCampaignSchema, emailOverviewSchema, segmentPageSchema } from '@ayumi-cx/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { collectPages, pageQuery, useApiClient, useCursorPager } from '../../api/index.js'
import { useSession } from '../../app/session-provider.js'
import { useMessages } from '../../i18n/index.js'
import { Button, Card, PageHeader, SelectField, TextAreaField, TextField } from '../../ui/index.js'
import { emailMessages } from './messages.js'

export function EmailScreen() {
  const m = useMessages(emailMessages)
  const { can, session, meta } = useSession()
  const api = useApiClient()
  const cache = useQueryClient()
  const pager = useCursorPager()
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [segment, setSegment] = useState('')
  const list = useQuery({
    queryKey: ['email', pager.cursor],
    queryFn: ({ signal }) =>
      api.get('/email', emailOverviewSchema, { query: pageQuery(pager.cursor), signal }),
    refetchInterval: (query) =>
      query.state.data?.campaigns.some((c) => c.state === 'approved') ? 10000 : false,
  })
  const segments = useQuery({
    queryKey: ['email-segments'],
    enabled: Boolean(list.data?.from) && can('segment:read'),
    queryFn: ({ signal }) =>
      collectPages(
        (cursor) => api.get('/segments', segmentPageSchema, { query: pageQuery(cursor, 100), signal }),
        { signal },
      ),
  })
  const saved = () => cache.invalidateQueries({ queryKey: ['email'] })
  const create = useMutation({
    mutationFn: () => api.post('/email', { subject, body, segmentId: segment || null }, emailCampaignSchema),
    onSuccess: async () => {
      setSubject('')
      setBody('')
      pager.reset()
      await saved()
    },
  })
  const approve = useMutation({
    mutationFn: (id: string) => api.requestNoContent('POST', '/email/' + id + '/approve', { reauth: true }),
    onSuccess: saved,
  })
  const data = list.data
  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader title={m.title} />
      {list.isError ? (
        <p role="alert">{m.failed}</p>
      ) : !data ? (
        <p>{m.wait}</p>
      ) : !data.from ? (
        <p>{m.disabled}</p>
      ) : (
        <>
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            <div>
              <dt>{m.from}</dt>
              <dd>{data.from}</dd>
            </div>
            <div>
              <dt>{m.limit}</dt>
              <dd>{data.monthlyLimit}</dd>
            </div>
          </dl>
          {can('campaign:write') && (
            <Card title={m.newDraft}>
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  create.mutate()
                }}
              >
                <SelectField
                  label={m.target}
                  value={segment}
                  onValueChange={setSegment}
                  options={[
                    { value: '', label: m.all },
                    ...(segments.data?.items ?? []).map((s) => ({ value: s.id, label: s.name })),
                  ]}
                />
                {segments.isError && <p role="alert">{m.failed}</p>}
                <TextField
                  label={m.subject}
                  required
                  maxLength={160}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                />
                <TextAreaField
                  label={m.body}
                  required
                  maxLength={10000}
                  rows={5}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
                <Button type="submit" loading={create.isPending} disabled={!subject.trim() || !body.trim()}>
                  {m.save}
                </Button>
                {create.isError && <p role="alert">{m.failed}</p>}
              </form>
            </Card>
          )}
          <Card title={m.history}>
            {data.campaigns.length === 0 && <p>{m.empty}</p>}
            {data.campaigns.map((c) => (
              <article key={c.id} className="space-y-2 border-b border-line py-4">
                <h3 className="font-semibold">{c.subject}</h3>
                <p>
                  {m[c.state]} · {c.from} ·{' '}
                  {c.segmentId
                    ? (segments.data?.items.find((s) => s.id === c.segmentId)?.name ?? c.segmentId)
                    : m.all}
                </p>
                <p className="whitespace-pre-wrap">{c.body}</p>
                {c.state === 'draft' ? (
                  can('campaign:publish') &&
                  (meta?.approval === 'required' && session?.operator.id === c.createdBy ? (
                    <p>{m.second}</p>
                  ) : (
                    <Button disabled={approve.isPending} onClick={() => approve.mutate(c.id)}>
                      {m.approve}
                    </Button>
                  ))
                ) : (
                  <dl className="grid grid-cols-2 gap-1">
                    {(['accepted', 'rejected', 'unknown', 'skipped'] as const).map((k) => (
                      <div key={k}>
                        <dt>{m[k]}</dt>
                        <dd>{c[k]}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </article>
            ))}
            {approve.isError && <p role="alert">{m.failed}</p>}
            {(pager.hasPrevious || data.nextCursor) && (
              <div className="mt-3 flex gap-2">
                <Button disabled={!pager.hasPrevious} onClick={pager.previous}>
                  {m.previous}
                </Button>
                <Button disabled={!data.nextCursor} onClick={() => pager.next(data.nextCursor)}>
                  {m.next}
                </Button>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  )
}
