import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldDenyRead } from './sample-guard.mjs';

test('oversized read is denied when ceiling check is active', () => {
  const res = shouldDenyRead(32768, 20480);
  assert.equal(res.deny, true);
});

test('small read passes cleanly', () => {
  const res = shouldDenyRead(1024, 20480);
  assert.equal(res.deny, false);
});
