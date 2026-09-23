import test from 'node:test';
import assert from 'node:assert/strict';
import { withTransaction } from '../src/database/transaction.js';

function fixture({ failRollback = false, failCommit = false } = {}) {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if ((failRollback && sql === 'ROLLBACK') || (failCommit && sql === 'COMMIT')) throw new Error(sql + ' failed');
    },
    release(broken) { calls.push(broken ? 'DISCARD' : 'RELEASE'); },
  };
  return { calls, client, pool: { async connect() { return client; } } };
}

test('transaction uses one client, commits and releases', async () => {
  const f = fixture();
  const result = await withTransaction(async (client) => {
    assert.equal(client, f.client);
    await client.query('WRITE_ATTEMPT');
    await client.query('WRITE_PROGRESS');
    return 42;
  }, f.pool);
  assert.equal(result, 42);
  assert.deepEqual(f.calls, ['BEGIN', 'WRITE_ATTEMPT', 'WRITE_PROGRESS', 'COMMIT', 'RELEASE']);
});

test('transaction rolls back and preserves the business error', async () => {
  const f = fixture();
  const original = new Error('write failed');
  await assert.rejects(withTransaction(async () => { throw original; }, f.pool), (error) => error === original);
  assert.deepEqual(f.calls, ['BEGIN', 'ROLLBACK', 'RELEASE']);
});

test('failed rollback discards the client exactly once', async () => {
  const f = fixture({ failRollback: true });
  const original = new Error('write failed');
  await assert.rejects(withTransaction(async () => { throw original; }, f.pool), (error) => error === original);
  assert.deepEqual(f.calls, ['BEGIN', 'ROLLBACK', 'DISCARD']);
});

test('commit failure is not reported as successful', async () => {
  const f = fixture({ failCommit: true });
  await assert.rejects(withTransaction(async () => 'result', f.pool), /COMMIT failed/);
  assert.deepEqual(f.calls, ['BEGIN', 'COMMIT', 'ROLLBACK', 'RELEASE']);
});
