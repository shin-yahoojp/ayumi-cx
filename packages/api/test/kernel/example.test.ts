import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { getOperator, json, parseBody } from '../../src/kernel/http/index.js'
import type { ApiModule } from '../../src/kernel/http/index.js'
import { requireOperator } from '../../src/kernel/security/index.js'
import type { ModuleDeps } from '../../src/modules/deps.js'
import { createTestApplication } from '../support/index.js'

const noteSchema = z.strictObject({ text: z.string().min(1).max(200) })

function createNotesModule(deps: ModuleDeps): ApiModule {
  return {
    name: 'notes',
    routes: [
      {
        method: 'POST',
        path: '/v1/admin/notes',
        access: requireOperator('campaign:write'),
        body: 'json',
        handler: async (c) => {
          const { text } = parseBody(c, noteSchema)
          const saved = await deps.store.put({ pk: 'note', sk: getOperator(c).operatorId, data: { text } })
          return json(c, { version: saved.version }, 201)
        },
      },
    ],
  }
}

describe('a guarded route in a module', () => {
  it('answers an operator who holds the permission and refuses everybody else', async () => {
    const test = await createTestApplication({ modules: (deps) => [createNotesModule(deps)] })
    const editor = test.operator(await test.signIn({ role: 'editor' }))
    const viewer = test.operator(await test.signIn({ role: 'viewer' }))
    const created = await editor.post('/v1/admin/notes', { text: 'hello' })
    expect([created.status, await created.json()]).toEqual([201, { version: 1 }])
    expect((await viewer.post('/v1/admin/notes', { text: 'hello' })).status).toBe(403)
    expect((await test.anonymous().post('/v1/admin/notes', { text: 'hello' })).status).toBe(401)
    expect((await editor.post('/v1/admin/notes', { text: '' })).status).toBe(400)
    expect((await editor.post('/v1/admin/notes', { text: 'a', extra: 1 })).status).toBe(400)
    expect(test.store.calls.filter((call) => call.operation === 'put' && call.pk === 'note')).toHaveLength(1)
    const denied = await test.deps.auditLog.list({ action: 'access.denied' }, { limit: 10 })
    expect(denied.items.map((entry) => entry.details)).toEqual([
      { route: 'POST /v1/admin/notes', permission: 'campaign:write' },
    ])
  })
})
