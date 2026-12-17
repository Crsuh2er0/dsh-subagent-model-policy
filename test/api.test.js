import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'

const A = { provider: 'catpaw', model: 'LongCat-2.5' }
const B = { provider: 'acme', model: 'B' }
const CEILING = [B]

function makeDomain() {
  const sessions = new Map()
  let global = { defaultAllowedModels: [] }
  return {
    sessions,
    table(name) {
      assert.equal(name, 'sessions')
      return {
        get: id => sessions.get(id),
        put: async (id, value) => { sessions.set(id, value) },
        delete: async id => { sessions.delete(id) },
      }
    },
    global: { get: () => global, set: async value => { global = value } },
    close() {},
  }
}

function makeCtx(domain, state) {
  return {
    effect(fn) { fn() },
    storageDomain: { open: async () => domain },
    tools: { guard(fn) { state.guard = fn }, register() {} },
    on(name, fn) { state.listeners[name] = fn },
    get(name) {
      if (name !== 'configEditor') return undefined
      return {
        entries: () => [{ options: {
          id: 'subagent-model-selection-settings',
          config: state.ceiling === undefined
            ? { enabled: false, allowedModels: [] }
            : { enabled: true, allowedModels: state.ceiling },
        } }],
      }
    },
    agents: { get: () => undefined },
    llm: {
      listProviders: async () => [],
      listModels: async () => [],
      // Only routes listed in `state.reasoning` resolve. Any other route fails
      // loudly, which is exactly what a dropped route must never do.
      resolveModelInfo: async (provider, model) => {
        const efforts = state.reasoning[`${provider}/${model}`]
        if (efforts === undefined) throw new Error(`unknown model ${provider}/${model}`)
        return { name: model, reasoning: { efforts: efforts.map(id => ({ id, name: id })) } }
      },
    },
    systemPrompt: { section() {}, getSectionOrder: () => 0 },
    inject(_names, callback) {
      callback({
        effect(fn) { fn() },
        webServer: { register(route) { state.handler = route.handler } },
      })
    },
  }
}

function makeRequest(method, body) {
  const payload = Buffer.from(JSON.stringify(body))
  return {
    method: 'POST',
    url: `/subagent-model-policy/api/${method}`,
    headers: {
      host: '127.0.0.1:1234',
      origin: 'http://127.0.0.1:1234',
      'content-type': 'application/json',
      'content-length': String(payload.length),
    },
    async *[Symbol.asyncIterator]() { yield payload },
    destroy() {},
  }
}

function makeResponse() {
  return {
    text: '',
    writeHead() {},
    end(text) { this.text = text },
  }
}

/**
 * Mount the Host half on an in-memory domain and expose the API route and the
 * delegation guard it registered.
 */
async function createHost({ ceiling, sessions = {}, defaults = [], reasoning = {} } = {}) {
  const domain = makeDomain()
  for (const [id, allowedModels] of Object.entries(sessions)) {
    await domain.table('sessions').put(id, { allowedModels })
  }
  await domain.global.set({ defaultAllowedModels: defaults })
  const state = { ceiling, reasoning, handler: undefined, guard: undefined, listeners: {} }
  await apply(makeCtx(domain, state))
  return {
    domain,
    guard: execution => state.guard(execution),
    async emit(name, payload) { await state.listeners[name]?.(payload) },
    async call(method, body) {
      const res = makeResponse()
      await state.handler(makeRequest(method, body), res)
      return JSON.parse(res.text)
    },
  }
}

test('a stored route the ceiling dropped does not block saving another', async () => {
  const host = await createHost({ ceiling: CEILING, sessions: { s1: [A] } })
  const res = await host.call('setPolicy', { sessionId: 's1', policy: { allowedModels: [A, B] } })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.policy.allowedModels, [B])
  assert.deepEqual(res.value.dropped, [A])
  assert.deepEqual(host.domain.sessions.get('s1').allowedModels, [B])
})

test('a dropped route is not effort-validated', async () => {
  const host = await createHost({ ceiling: CEILING })
  const res = await host.call('setPolicy', {
    sessionId: 's2',
    policy: { allowedModels: [{ ...A, efforts: ['high'] }, B] },
  })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.policy.allowedModels, [B])
})

test('a write that changes nothing still reports what the ceiling removed', async () => {
  const host = await createHost({ ceiling: CEILING, sessions: { s3: [B] } })
  const res = await host.call('setPolicy', { sessionId: 's3', policy: { allowedModels: [A, B] } })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.updated, false)
  assert.deepEqual(res.value.dropped, [A])
})

test('without a ceiling nothing is dropped', async () => {
  const host = await createHost()
  const res = await host.call('setPolicy', { sessionId: 's4', policy: { allowedModels: [A, B] } })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.dropped, [])
  assert.deepEqual(res.value.policy.allowedModels, [A, B])
})

test('dropping every route keeps an explicit empty policy', async () => {
  const host = await createHost({ ceiling: [], sessions: { s5: [A] } })
  const res = await host.call('setPolicy', { sessionId: 's5', policy: { allowedModels: [A] } })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.policy, { allowedModels: [] })
})

test('the new-Session defaults reconcile the same way', async () => {
  const host = await createHost({ ceiling: CEILING, defaults: [A] })
  const res = await host.call('saveDefaults', { allowedModels: [A, B] })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.defaultAllowedModels, [B])
  assert.deepEqual(res.value.dropped, [A])
  assert.deepEqual(host.domain.global.get().defaultAllowedModels, [B])
})

test('the guard still refuses an explicit route outside the ceiling', async () => {
  const host = await createHost({ ceiling: CEILING, sessions: { s6: [A] } })
  const agent = {
    id: 's6',
    session: { requestHeader: () => ({ config: { provider: B.provider, model: B.model } }) },
    options: {},
  }
  const denial = host.guard({ name: 'subagent', agent, arguments: { provider: A.provider, model: A.model } })
  assert.ok(denial)
  assert.match(denial.reason, /deployment/)
})

test('an inherited parent route stays usable even when the ceiling drops it', async () => {
  // The reason a seeded policy is not pruned against the ceiling: inheritance
  // is deliberately exempt from it, so pruning could only make it stricter.
  const host = await createHost({ ceiling: [], sessions: { s7: [A] } })
  const agent = {
    id: 's7',
    session: { requestHeader: () => ({ config: { provider: A.provider, model: A.model } }) },
    options: {},
  }
  assert.equal(host.guard({ name: 'subagent', agent, arguments: {} }), undefined)
})

test('the new-Session defaults keep reasoning-effort narrowing', async () => {
  const host = await createHost({ reasoning: { 'acme/B': ['low', 'high'] } })
  const narrowed = { ...B, efforts: ['high'] }
  const res = await host.call('saveDefaults', { allowedModels: [narrowed] })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.defaultAllowedModels, [narrowed])
  assert.deepEqual((await host.call('defaults', {})).value.defaultAllowedModels, [narrowed])
  assert.deepEqual(host.domain.global.get().defaultAllowedModels, [narrowed])
})

test('a default effort the model does not advertise is refused', async () => {
  // A distinct stored default makes a partial write detectable: without it,
  // "still empty" would also hold if the refused save had written half a route.
  const host = await createHost({ defaults: [A], reasoning: { 'acme/B': ['low', 'high'] } })
  const res = await host.call('saveDefaults', { allowedModels: [{ ...B, efforts: ['ultra'] }] })
  assert.equal(res.ok, false, JSON.stringify(res))
  assert.match(res.error.message, /does not offer reasoning effort "ultra"/)
  assert.deepEqual(host.domain.global.get().defaultAllowedModels, [A])
})

test('a new Session is seeded with the default effort narrowing', async () => {
  const host = await createHost({ defaults: [{ ...B, efforts: ['high'] }] })
  await host.emit('agent/created', {
    agent: { session: { id: 'fresh', header: { origin: 'user' }, firstLiveSeq: 0 } },
  })
  const seeded = host.domain.sessions.get('fresh').allowedModels
  assert.deepEqual(seeded, [{ ...B, efforts: ['high'] }])
  // The seeded row must own its effort array: a later edit to it must not
  // rewrite the defaults every other new Session is copied from.
  seeded[0].efforts.push('low')
  assert.deepEqual(host.domain.global.get().defaultAllowedModels, [{ ...B, efforts: ['high'] }])
})

test('an empty effort list survives storage and seeding', async () => {
  // `[]` is not "unset": it means the model may not be given an explicit
  // effort at all. It must round-trip through the defaults and the seed.
  const host = await createHost({ reasoning: { 'acme/B': ['low', 'high'] } })
  const cleared = { ...B, efforts: [] }
  const res = await host.call('saveDefaults', { allowedModels: [cleared] })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.defaultAllowedModels, [cleared])
  assert.deepEqual((await host.call('defaults', {})).value.defaultAllowedModels, [cleared])
  await host.emit('agent/created', {
    agent: { session: { id: 'no-effort', header: { origin: 'user' }, firstLiveSeq: 0 } },
  })
  assert.deepEqual(host.domain.sessions.get('no-effort').allowedModels, [cleared])
})

test('a dropped default route is not effort-validated', async () => {
  // A is outside the ceiling and carries an effort no model here advertises.
  // Dropping it must happen before effort validation, exactly as in setPolicy.
  const host = await createHost({ ceiling: CEILING })
  const res = await host.call('saveDefaults', {
    allowedModels: [{ ...A, efforts: ['high'] }, B],
  })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.value.defaultAllowedModels, [B])
  assert.deepEqual(res.value.dropped, [A])
})

test('a seeded default effort is enforced by the delegation guard', async () => {
  const host = await createHost({ defaults: [{ ...B, efforts: ['high'] }] })
  await host.emit('agent/created', {
    agent: { session: { id: 'seeded', header: { origin: 'user' }, firstLiveSeq: 0 } },
  })
  const agent = {
    id: 'seeded',
    session: { requestHeader: () => ({ config: { provider: B.provider, model: B.model, reasoningEffort: 'low' } }) },
    options: {},
  }
  const explicit = host.guard({
    name: 'subagent',
    agent,
    arguments: { provider: B.provider, model: B.model, reasoning_effort: 'low' },
  })
  assert.ok(explicit)
  assert.match(explicit.reason, /reasoning effort "low" is not allowed/)
  const inherited = host.guard({ name: 'subagent', agent, arguments: {} })
  assert.ok(inherited)
  assert.match(inherited.reason, /inherit reasoning effort "low"/)
  assert.equal(
    host.guard({
      name: 'subagent',
      agent,
      arguments: { provider: B.provider, model: B.model, reasoning_effort: 'high' },
    }),
    undefined,
  )
})

test('the defaults write response is detached from durable state', async () => {
  const host = await createHost({ reasoning: { 'acme/B': ['low', 'high'] } })
  const res = await host.call('saveDefaults', { allowedModels: [{ ...B, efforts: ['high'] }] })
  assert.equal(res.ok, true, JSON.stringify(res))
  res.value.defaultAllowedModels[0].efforts.push('low')
  res.value.defaultAllowedModels[0].model = 'mutated'
  assert.deepEqual(host.domain.global.get().defaultAllowedModels, [{ ...B, efforts: ['high'] }])
})
