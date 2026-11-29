import test from 'node:test';
import assert from 'node:assert/strict';
import { contracts, dataSchemas, requestSchema } from '../src/routes/contracts.js';
import { compileValidation } from '../src/routes/request-schema.js';

test('every documented route has a controller, service function, validation schema and defined response refs', async () => {
  const methods = new Set();
  let operationCount = 0;
  for (const [moduleName, operations] of Object.entries(contracts)) {
    const controller = await import(`../src/modules/${moduleName}/${moduleName}.controller.js`);
    const service = await import(`../src/modules/${moduleName}/${moduleName}.service.js`);
    // Controllers expose exactly the routes of the contract, nothing more.
    assert.deepEqual(Object.keys(controller).sort(), operations.map((operation) => operation.handler).sort(), moduleName);
    for (const operation of operations) {
      const key = `${operation.method} /api/v2/${moduleName}${operation.path}`;
      assert.ok(!methods.has(key), `duplicate ${key}`);
      methods.add(key);
      assert.equal(typeof controller[operation.handler], 'function', key);
      assert.equal(typeof service[operation.handler], 'function', key);
      assert.ok(compileValidation(operation), key);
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
  assert.equal(operationCount, 113);
});

test('pronunciation media upload requires consent and an allowed audio file', () => {
  const operation = contracts.pronunciation.find((item) => item.handler === 'createMedia');
  const schema = compileValidation(operation);
  const body = { contentType: 'audio/wav', sizeBytes: 2048, durationMs: 3000, consent: true, clientRequestId: 'req-1' };
  const parse = (override) => schema.safeParse({ params: {}, query: {}, body: { ...body, ...override } });
  assert.equal(parse({}).success, true);
  assert.equal(parse({ consent: false }).success, false);
  assert.equal(parse({ contentType: 'audio/mp4' }).success, false);
  // 30 s is the pronunciation limit, checked by the service; assessment recordings may last up to 5 minutes.
  assert.equal(parse({ durationMs: 300001 }).success, false);
  assert.equal(parse({ durationMs: 120000, purpose: 'assessment' }).success, true);
  assert.equal(parse({ purpose: 'other' }).success, false);
  assert.equal(parse({ sizeBytes: 10485761 }).success, false);
  assert.equal(parse({ durationMs: 0 }).success, false);
});
