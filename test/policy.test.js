import assert from 'node:assert/strict'
import test from 'node:test'

import { splitByCeiling } from '../src/policy.js'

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
