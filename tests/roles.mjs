import test from 'node:test'
import assert from 'node:assert/strict'
import {roles, allowed} from '../src/roles.ts'
for (const role of ['customer','restaurant','rider','admin']) {
  test(role, () => {
    for (const required of roles)
      assert.equal(allowed(role,[required]), role === required)
    assert.equal(allowed(role,[]),false)
  })
}
