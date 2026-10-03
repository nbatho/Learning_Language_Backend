import test from 'node:test';
import assert from 'node:assert/strict';
import { contracts, dataSchemas, requestSchema } from '../src/routes/contracts.js';

test('auth service preserves the seven original function exports', async () => {
  const service = await import('../src/modules/auth/auth.service.js');
  assert.deepEqual(Object.keys(service).sort(), [
    'login', 'logout', 'refreshToken', 'register', 'requestPasswordReset', 'resetPassword', 'verifyOtp',
  ].sort());
});

test('every documented route has a controller, validation schema and defined response refs', async () => {
  const methods = new Set();
  let operationCount = 0;
  for (const [moduleName, operations] of Object.entries(contracts)) {
    const controller = await import(`../src/modules/${moduleName}/${moduleName}.controller.js`);
    const { requestSchemas } = await import(`../src/modules/${moduleName}/${moduleName}.validation.js`);
    for (const operation of operations) {
      const key = `${operation.method} /api/v2/${moduleName}${operation.path}`;
      assert.ok(!methods.has(key), `duplicate ${key}`);
      methods.add(key);
      assert.equal(typeof controller[operation.handler], 'function', key);
      assert.ok(requestSchemas[operation.handler], key);
      const input = requestSchema(operation);
      for (const param of operation.path.matchAll(/:([A-Za-z][A-Za-z0-9_]*)/g)) {
        assert.ok(input.params.required.includes(param[1]), `missing path parameter ${key}`);
      }
      const scanRefs = (value) => {
        if (Array.isArray(value)) return value.forEach(scanRefs);
        if (value && typeof value === 'object') {
          if (value.$ref) assert.ok(dataSchemas[value.$ref.split('/').at(-1)], `undefined response ${value.$ref} in ${key}`);
          Object.values(value).forEach(scanRefs);
        }
      };
      scanRefs(operation.data);
      operationCount++;
    }
  }
  assert.equal(operationCount, 97);
});
