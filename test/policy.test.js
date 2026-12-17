import assert from 'node:assert/strict'
import test from 'node:test'

import { cloneRoutes, effortsFor, splitByCeiling, validateInherited, validateSelection } from '../src/policy.js'

const A = { provider: 'catpaw', model: 'LongCat-2.5' }
const B = { provider: 'acme', model: 'B' }

test('without a ceiling every route is kept', () => {
  const routes = [A, B]
  const { kept, dropped } = splitByCeiling(routes, undefined)
  assert.deepEqual(kept, routes)
  assert.deepEqual(dropped, [])
})

test('an empty ceiling drops every route', () => {
  const { kept, dropped } = splitByCeiling([A, B], [])
  assert.deepEqual(kept, [])
  assert.deepEqual(dropped, [A, B])
})

test('a route is kept exactly when the ceiling lists provider and model', () => {
  const C = { provider: 'acme', model: 'C' }
  const { kept, dropped } = splitByCeiling([A, B, C], [B])
  assert.deepEqual(kept, [B])
  assert.deepEqual(dropped, [A, C])
})

test('provider and model must both match', () => {
  const { kept, dropped } = splitByCeiling(
    [B],
    [{ provider: 'acme', model: 'other' }, { provider: 'other', model: 'B' }],
  )
  assert.deepEqual(kept, [])
  assert.equal(dropped.length, 1)
})

test('a surviving route keeps its effort narrowing unchanged', () => {
  const route = { provider: 'acme', model: 'B', efforts: ['high'] }
  const { kept } = splitByCeiling([route], [B])
  assert.equal(kept.length, 1)
  assert.equal(kept[0], route)
  assert.deepEqual(kept[0].efforts, ['high'])
})

test('cloneRoutes detaches every effort list', () => {
  const route = { ...A, efforts: ['high'] }
  const copy = cloneRoutes([route, B])
  assert.deepEqual(copy, [route, B])
  assert.notEqual(copy[0], route)
  assert.notEqual(copy[0].efforts, route.efforts)
  assert.equal(Object.hasOwn(copy[1], 'efforts'), false)
  // An empty list is a limit ("no explicit effort"), not an absent one.
  assert.deepEqual(cloneRoutes([{ ...B, efforts: [] }])[0].efforts, [])
})

test('an empty effort list stays a limit, not an absent one', () => {
  assert.deepEqual(effortsFor({ allowedModels: [{ ...B, efforts: [] }] }, B.provider, B.model), [])
  assert.equal(effortsFor({ allowedModels: [B] }, B.provider, B.model), undefined)
})

test('cloneRoutes fails closed on a malformed effort list', () => {
  for (const malformed of ['oops', null, 42]) {
    assert.deepEqual(cloneRoutes([{ ...B, efforts: malformed }])[0].efforts, [])
  }
})

test('a configured policy enforces its effort list on explicit selection', () => {
  const policy = { allowedModels: [{ ...B, efforts: ['low', 'high'] }] }
  assert.deepEqual(
    validateSelection(policy, undefined, { provider: B.provider, model: B.model, reasoning_effort: 'high' }),
    { provider: B.provider, model: B.model, reasoningEffort: 'high' },
  )
  assert.throws(
    () => validateSelection(policy, undefined, { provider: B.provider, model: B.model, reasoning_effort: 'max' }),
    /reasoning effort "max" is not allowed/,
  )
})

test('an empty effort list refuses every explicit effort', () => {
  const policy = { allowedModels: [{ ...B, efforts: [] }] }
  assert.throws(
    () => validateSelection(policy, undefined, { provider: B.provider, model: B.model, reasoning_effort: 'low' }),
    /may not be given an explicit reasoning effort/,
  )
  // Omitting the effort is still an ordinary route selection.
  assert.deepEqual(
    validateSelection(policy, undefined, { provider: B.provider, model: B.model }),
    { provider: B.provider, model: B.model },
  )
})

test('a configured policy also constrains the inherited effort', () => {
  const policy = { allowedModels: [{ ...B, efforts: ['high'] }] }
  assert.doesNotThrow(() => validateInherited(policy, { ...B, reasoningEffort: 'high' }))
  assert.throws(() => validateInherited(policy, { ...B, reasoningEffort: 'low' }), /inherit reasoning effort "low"/)
  assert.throws(() => validateInherited(policy, { provider: 'other', model: 'X' }), /does not allow/)
})

test('an unconfigured policy keeps the shipped parent-route rule', () => {
  assert.deepEqual(
    validateSelection(null, { ...B }, { provider: B.provider, model: B.model, reasoning_effort: 'ultra' }),
    { provider: B.provider, model: B.model, reasoningEffort: 'ultra' },
  )
  assert.throws(
    () => validateSelection(null, { ...B }, { provider: 'other', model: 'X' }),
    /limited to the parent route/,
  )
})

test('inheritance advice never suggests an impossible explicit selection', () => {
  // `[]` forbids every explicit effort, so "pass reasoning_effort" cannot work.
  // With no other route that admits an effort, "select another route" is
  // impossible too and must not be suggested.
  assert.throws(
    () => validateInherited({ allowedModels: [{ ...B, efforts: [] }] }, { ...B, reasoningEffort: 'low' }),
    error => /allows no explicit reasoning effort on that route/.test(error.message)
      && !/select another allowed route/.test(error.message),
  )
  // With a second route that admits an effort, that suggestion is real.
  assert.throws(
    () => validateInherited(
      { allowedModels: [{ ...B, efforts: [] }, { provider: 'acme', model: 'C' }] },
      { ...B, reasoningEffort: 'low' },
    ),
    /select another allowed route explicitly/,
  )
  // An empty allowlist makes naming a route impossible too.
  assert.throws(
    () => validateInherited({ allowedModels: [] }, B),
    /configure the policy before delegating/,
  )
})
