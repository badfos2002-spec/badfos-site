// In-memory stand-in for the slice of the Firestore Admin API that the
// payment-verified routes and lib/meta-purchase.ts use: collection(name).doc(id)
// get/update, collection(name).where(...).limit(n).get(), and runTransaction.
// TICKET-045 added, additively: the '>' operator and transaction.get(query).
// TICKET-046D added, additively: 'array-contains-any', with Firestore's 1..30 limit.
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

  /**
   * TICKET-045 — the operator used to be ignored, because every consumer passed
   * '=='. '>' is now honoured so that `where('locker.lockId', '>', 0)` behaves
   * like Firestore, where a range filter EXCLUDES documents that do not carry
   * the field at all — which is exactly "orders that hold a locker". Every
   * other operator still compares for equality, as before.
   */
  function matches(d: Data, field: string, op: string, value: unknown) {
    const actual = getPath(d, field)
    if (op === '>') {
      return actual !== undefined && (actual as number) > (value as number)
    }
    // TICKET-046 — 'array-contains' is how "who owes a code on this lock" is
    // asked: Firestore cannot query a sub-field of an array element, so the
    // lockIds of lockerPendingDeletes are kept in a parallel array of numbers
    // (R3). A document without the field matches nothing, as in Firestore.
    if (op === 'array-contains') {
      return Array.isArray(actual) && actual.includes(value)
    }
    // TICKET-046D — 'array-contains-any' is how "which of THESE locks owes a code"
    // is asked in one query instead of one per lock. R63: Firestore rejects a list
    // longer than 30, and a fake that accepts 31 happily would be green with no
    // contact with the behaviour it claims to stand in for — so it refuses too,
    // here, where there are eight locks and it costs nothing to put the wall up.
    if (op === 'array-contains-any') {
      if (!Array.isArray(value)) {
        throw new Error('array-contains-any needs an array')
      }
      if (value.length === 0 || value.length > 30) {
        throw new Error(
          `array-contains-any takes 1..30 values, got ${value.length}`
        )
      }
      return Array.isArray(actual) && value.some((v) => actual.includes(v))
    }
    return actual === value
  }

  function query(name: string, field: string, op: string, value: unknown) {
    const build = (max: number) => ({
      // TICKET-045 — marks the object as a query for transaction.get(), which
      // takes a DocumentReference or a Query and cannot tell them apart otherwise.
      __query: true as const,
      limit: (n: number) => build(n),
      async get() {
        const docs = [...col(name).entries()]
          .filter(([, d]) => matches(d, field, op, value))
          .slice(0, max)
          .map(([id]) => snap(name, id))
        return { docs, empty: docs.length === 0, size: docs.length }
      },
    })
    return build(Infinity)
  }

  const collection = (name: string) => ({
    doc: (id: string) => docRef(name, id),
    where: (field: string, op: string, value: unknown) => query(name, field, op, value),
  })

  // Serialise: a transaction body runs only after the previous one committed.
  let chain: Promise<unknown> = Promise.resolve()
  async function runTransaction<T>(fn: (t: unknown) => Promise<T>): Promise<T> {
    const run = chain.then(async () => {
      txStarts++
      const pending: { name: string; id: string; patch: Data }[] = []
      const t = {
        async get(ref: { id: string } | { name?: string }) {
          // TICKET-045 — a Query as well as a DocumentReference: the locker
          // occupancy check is a query read INSIDE the transaction, which is
          // what makes "two orders can never hold one locker" true.
          if ((ref as { __query?: boolean }).__query) {
            return await (ref as unknown as { get(): Promise<unknown> }).get()
          }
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
