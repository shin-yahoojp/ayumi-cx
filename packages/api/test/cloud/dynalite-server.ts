import type { AddressInfo } from 'node:net'
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import dynalite from 'dynalite'

export interface LocalDynamo {
  readonly endpoint: string
  client(): DynamoDBClient
  createTable(name: string): Promise<void>
  stop(): Promise<void>
}

export const FAKE_AWS_CREDENTIALS = { accessKeyId: 'fake-access-key', secretAccessKey: 'fake-secret-key' }

export async function startLocalDynamo(): Promise<LocalDynamo> {
  const server = dynalite({ createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const endpoint = `http://127.0.0.1:${String(port)}`
  const clients: DynamoDBClient[] = []

  function client(): DynamoDBClient {
    const created = new DynamoDBClient({
      endpoint,
      region: 'us-east-1',
      credentials: FAKE_AWS_CREDENTIALS,
      maxAttempts: 1,
    })
    clients.push(created)
    return created
  }

  async function createTable(name: string): Promise<void> {
    await client().send(
      new CreateTableCommand({
        TableName: name,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'pk', AttributeType: 'S' },
          { AttributeName: 'sk', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'sk', KeyType: 'RANGE' },
        ],
      }),
    )
  }

  async function stop(): Promise<void> {
    for (const created of clients) created.destroy()
    await new Promise<void>((resolve, reject) => {
      server.close((error?: Error | null) => {
        if (error === undefined || error === null) resolve()
        else reject(error)
      })
    })
  }

  return { endpoint, client, createTable, stop }
}
