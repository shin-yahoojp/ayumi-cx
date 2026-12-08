import { afterAll, beforeAll } from 'vitest'
import { createDynamoStore } from '../../src/drivers/dynamodb.js'
import { describeDocumentStore } from '../support/store-contract.js'
import { startLocalDynamo } from './dynalite-server.js'
import type { LocalDynamo } from './dynalite-server.js'

const TABLE = 'ayumi-test-data'
let local: LocalDynamo

beforeAll(async () => {
  local = await startLocalDynamo()
  await local.createTable(TABLE)
})

afterAll(async () => {
  await local.stop()
})

describeDocumentStore('dynamodb (dynalite)', ({ clock }) =>
  createDynamoStore({
    client: local.client(),
    table: TABLE,
    clock,
    ownsClient: true,
    sleep: () => Promise.resolve(),
  }),
)
