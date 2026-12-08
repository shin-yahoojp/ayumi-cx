import type { DocumentStore, StoredDocument } from '../../src/kernel/ports/document-store.js'

export interface ScannableStore extends DocumentStore {
  dump(): Promise<StoredDocument<unknown>[]>
}

export function createScannableStore(inner: DocumentStore): ScannableStore {
  const partitions = new Set<string>()
  return {
    get: (pk, sk) => inner.get(pk, sk),
    async put(doc, condition) {
      partitions.add(doc.pk)
      return inner.put(doc, condition)
    },
    delete: (pk, sk, condition) => inner.delete(pk, sk, condition),
    query: (pk, options) => inner.query(pk, options),
    async increment(pk, sk, deltas, options) {
      partitions.add(pk)
      return inner.increment(pk, sk, deltas, options)
    },
    async batchPut(docs) {
      for (const doc of docs) partitions.add(doc.pk)
      return inner.batchPut(docs)
    },
    batchDelete: (keys) => inner.batchDelete(keys),
    close: () => inner.close(),
    async dump() {
      const documents: StoredDocument<unknown>[] = []
      for (const pk of partitions) {
        let cursor: string | undefined
        for (;;) {
          const page = await inner.query<unknown>(pk, {
            limit: 1000,
            ...(cursor === undefined ? {} : { cursor }),
          })
          documents.push(...page.items)
          if (page.cursor === null) break
          cursor = page.cursor
        }
      }
      return documents
    },
  }
}
