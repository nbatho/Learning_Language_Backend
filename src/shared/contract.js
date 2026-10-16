// Builders for module contracts (`modules/<name>/<name>.contract.js`).
// A contract is the single source for route, auth, validation and OpenAPI.

// JSON Schema building blocks.
export const str = (maxLength = 255) => ({ type: 'string', minLength: 1, maxLength });
export const uuid = { type: 'string', format: 'uuid' };
export const email = (maxLength = 320) => ({ type: 'string', format: 'email', maxLength });
export const dateTime = { type: 'string', format: 'date-time' };
export const date = { type: 'string', format: 'date' };
export const bool = { type: 'boolean' };
export const integer = (minimum = 0, maximum = 2147483647) => ({ type: 'integer', minimum, maximum });
export const number = (minimum = 0, maximum = 100) => ({ type: 'number', minimum, maximum });
export const values = (...enumValues) => ({ type: 'string', enum: enumValues });
export const array = (items, maxItems = 100) => ({ type: 'array', items, maxItems });
export const optional = (schema) => ({ ...schema, optional: true });
export const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
export const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

// Closed object; fields wrapped in optional() are left out of `required`.
export function object(properties = {}) {
  const clean = Object.fromEntries(Object.entries(properties).map(([key, value]) => {
    const { optional: ignored, ...schema } = value;
    return [key, schema];
  }));
  return {
    type: 'object',
    additionalProperties: false,
    properties: clean,
    required: Object.entries(properties).filter(([, value]) => !value.optional).map(([key]) => key),
  };
}

// Shapes shared by several modules.
export const language = values('en', 'zh');
export const locale = values('vi', 'en', 'zh');
export const role = values('learner', 'content_admin', 'reviewer');
export const page = (item) => object({ items: array(item), nextCursor: nullable(str(500)) });
export const receipt = object({ id: uuid, status: str(40) });
export const confirmation = object({ success: bool });
export const pageFields = { limit: optional(integer(1, 100)), cursor: optional(str(500)) };
export const pagination = object(pageFields);
export const requestId = str(128);

// Endpoint builders. Options: public, roles, status, redirect, query, body, data.
function endpoint(method, path, handler, summary, options = {}) {
  return { method, path, handler, summary, ...options };
}
export const get = (...args) => endpoint('get', ...args);
export const post = (...args) => endpoint('post', ...args);
export const patch = (...args) => endpoint('patch', ...args);
export const put = (...args) => endpoint('put', ...args);
export const del = (...args) => endpoint('delete', ...args);
