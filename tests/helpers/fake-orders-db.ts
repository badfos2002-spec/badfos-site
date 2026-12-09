// In-memory stand-in for the slice of the Firestore Admin API that the
// payment-verified routes and lib/meta-purchase.ts use: collection(name).doc(id)
// get/update, collection(name).where(...).limit(n).get(), and runTransaction.
// Not a test file — imported by meta-purchase-*.test.ts.
//
// Two properties the tests depend on and a naive fake would not have:
//  1. runTransaction is SERIALISED on a promise chain and its writes are applied
//     only at commit — otherwise the "two concurrent confirmations" test proves
//     nothing, because both transactions would read the pre-claim document.
//  2. update() interprets dotted field paths ('metaPurchaseSentAt.sentAt') and
//     the FieldValue.delete() sentinel — otherwise "the claim is released"
//     cannot be observed.
import { FieldValue } from 'firebase-admin/firestore'

type Data = Record<string, unknown>

function setPath(obj: Data, path: string, value: unknown) {
  const parts = path.split('.')
  let cur: Data = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const next = cur[parts[i]]
    cur[parts[i]] = next && typeof next === 'object' ? { ...(next as Data) } : {}
    cur = cur[parts[i]] as Data
  }
  cur[parts[parts.length - 1]] = value
}

function deletePath(obj: Data, path: string) {
  const parts = path.split('.')
  let cur: Data = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const next = cur[parts[i]]
    if (!next || typeof next !== 'object') return
    cur[parts[i]] = { ...(next as Data) }
    cur = cur[parts[i]] as Data
  }
  delete cur[parts[parts.length - 1]]
}

/**
 * Deep-copies plain objects and arrays and passes everything else through BY
 * REFERENCE. `structuredClone` was wrong here: it strips the prototype off a
 * Firestore Timestamp, so `paidAt.toMillis` vanished and the fake handed the
 * code a plain `{_seconds}` bag that the real Admin SDK never returns —
 * event_time silently fell back to now and a fresh claim looked unclaimed.
 */
function clone<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clone) as unknown as T
  if (v && typeof v === 'object') {
    if (Object.getPrototypeOf(v) !== Object.prototype) return v
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) as T
  }
  return v
}

function getPath(obj: Data | undefined, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Data)[k] : undefined), obj)
}

export function createFakeOrdersDb(seed: Record<string, Record<string, Data>> = {}) {
  const store = new Map<string, Map<string, Data>>()
  for (const [col, docs] of Object.entries(seed)) {
    store.set(col, new Map(Object.entries(docs).map(([id, d]) => [id, clone(d)])))
  }
  const col = (name: string) => {
    if (!store.has(name)) store.set(name, new Map())
    return store.get(name)!
  }

  /** every update() / transaction write that landed, in order */
  const writes: { collection: string; id: string; patch: Data }[] = []
  /** how many transaction bodies started — the concurrency test reads this */
  let txStarts = 0

  function snap(name: string, id: string) {
    const data = col(name).get(id)
    return {
      id,
      ref: docRef(name, id),
      exists: data !== undefined,
      data: () => (data ? clone(data) : undefined),
      get: (path: string) => getPath(data, path),
    }
  }

  function apply(name: string, id: string, patch: Data) {
    const cur = col(name).get(id)
    if (!cur) throw new Error(`NOT_FOUND ${name}/${id}`)
    const next = clone(cur)
    for (const [k, v] of Object.entries(patch)) {
      if (v instanceof FieldValue) deletePath(next, k)
      else setPath(next, k, v)
    }
    col(name).set(id, next)
    writes.push({ collection: name, id, patch })
  }

  function docRef(name: string, id: string) {
    return {
      id,
      // which collection this ref belongs to — transaction.update() needs it so
      // a coupon write cannot silently land in `orders`
      __col: name,
      async get() {
        return snap(name, id)
      },
      async update(patch: Data) {
        apply(name, id, patch)
      },
    }
  }

  function query(name: string, field: string, value: unknown) {
    const build = (max: number) => ({
      limit: (n: number) => build(n),
      async get() {
        const docs = [...col(name).entries()]
          .filter(([, d]) => getPath(d, field) === value)
          .slice(0, max)
          .map(([id]) => snap(name, id))
        return { docs, empty: docs.length === 0, size: docs.length }
      },
    })
    return build(Infinity)
  }

  const collection = (name: string) => ({
    doc: (id: string) => docRef(name, id),
    where: (field: string, _op: string, value: unknown) => query(name, field, value),
  })

  // Serialise: a transaction body runs only after the previous one committed.
  let chain: Promise<unknown> = Promise.resolve()
  async function runTransaction<T>(fn: (t: unknown) => Promise<T>): Promise<T> {
    const run = chain.then(async () => {
      txStarts++
      const pending: { name: string; id: string; patch: Data }[] = []
      const t = {
        async get(ref: { id: string } | { name?: string }) {
          const r = ref as { id: string; __col?: string }
          return snap(r.__col ?? 'orders', r.id)
        },
        update(ref: { id: string }, patch: Data) {
          const r = ref as { id: string; __col?: string }
          pending.push({ name: r.__col ?? 'orders', id: r.id, patch })
        },
      }
      const result = await fn(t)
      for (const w of pending) apply(w.name, w.id, w.patch)
      return result
    })
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  return {
    db: { collection, runTransaction },
    store,
    writes,
    orders: () => col('orders'),
    order: (id: string) => col('orders').get(id),
    txStarts: () => txStarts,
  }
}
