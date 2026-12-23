import test from 'node:test';
import assert from 'node:assert/strict';
import { current, stamp } from '../tools/stamp.mjs';

test('метки версий в index.html соответствуют файлам', () => {
  assert.equal(current(), stamp(current()), 'Файлы изменились: запустите npm run stamp');
});

test('значки в index.html не повторяются', () => {
  const ids = [...current().matchAll(/<symbol id="([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(ids, [...new Set(ids)]);
});
