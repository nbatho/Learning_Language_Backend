import { writeFile } from 'node:fs/promises';
import YAML from 'yaml';
import { contracts, dataSchemas, requestSchema } from '../src/routes/contracts.js';

const errorResponse = {
  type: 'object',
  required: ['error', 'requestId'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        details: { type: 'array', items: { type: 'object', additionalProperties: true } },
      },
    },
    requestId: { type: 'string', format: 'uuid' },
  },
};
const success = (data) => ({
  type: 'object',
  required: ['data', 'requestId'],
  properties: { data, requestId: { type: 'string', format: 'uuid' } },
});
const response = (description, schema) => ({
  description,
  content: { 'application/json': { schema } },
});

function parameters(schema, location) {
  return Object.entries(schema.properties).map(([name, field]) => ({
    name,
    in: location,
    required: location === 'path' || schema.required.includes(name),
    schema: field,
  }));
}

function buildDocument() {
  const paths = {
    '/health': {
      get: {
        tags: ['health'],
        summary: 'Process liveness',
        responses: { 200: response('Process is running', success({
          type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ok'] } },
        })) },
      },
    },
    '/health/ready': {
      get: {
        tags: ['health'],
        summary: 'Database readiness',
        responses: {
          200: response('Database is reachable', success({
            type: 'object', required: ['status', 'database'],
            properties: { status: { type: 'string', enum: ['ready'] }, database: { type: 'string', enum: ['up'] } },
          })),
          503: response('Database unavailable', { $ref: '#/components/schemas/ErrorResponse' }),
        },
      },
    },
  };
  for (const [moduleName, endpoints] of Object.entries(contracts)) {
    for (const endpoint of endpoints) {
      const path = `/api/v2/${moduleName}${endpoint.path === '/' ? '' : endpoint.path}`
        .replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}');
      const input = requestSchema(endpoint);
      const errors = {
        422: response('Dữ liệu đầu vào không hợp lệ', { $ref: '#/components/schemas/ErrorResponse' }),
        501: response('Service chưa triển khai', { $ref: '#/components/schemas/ErrorResponse' }),
      };
      if (!endpoint.public) {
        errors[401] = response('Thiếu hoặc sai Bearer token', { $ref: '#/components/schemas/ErrorResponse' });
        errors[503] = response('Auth adapter chưa được cấu hình', { $ref: '#/components/schemas/ErrorResponse' });
      }
      if (endpoint.roles) errors[403] = response('Thiếu vai trò yêu cầu', { $ref: '#/components/schemas/ErrorResponse' });
      if (endpoint.method !== 'get') errors[409] = response('Xung đột version hoặc clientRequestId', { $ref: '#/components/schemas/ErrorResponse' });
      const operation = {
        tags: [moduleName],
        operationId: `${moduleName}_${endpoint.handler}`,
        summary: endpoint.summary,
        description: 'Hợp đồng dự kiến. Service hiện trả 501 sau khi qua xác thực và validation.',
        'x-implementation-status': 'scaffold',
        security: endpoint.public ? [] : [{ bearerAuth: [] }],
        parameters: [...parameters(input.params, 'path'), ...parameters(input.query, 'query')],
        responses: {
          200: response('Kết quả khi nghiệp vụ được triển khai', success(endpoint.data)),
          ...errors,
        },
      };
      if (endpoint.roles) operation['x-required-roles'] = endpoint.roles;
      if (input.body) {
        operation.requestBody = {
          required: true,
          content: { 'application/json': { schema: input.body } },
        };
      }
      paths[path] ??= {};
      if (paths[path][endpoint.method]) throw new Error(`Duplicate route: ${endpoint.method.toUpperCase()} ${path}`);
      paths[path][endpoint.method] = operation;
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Learning Language API',
      version: '0.2.0',
      description: 'Hợp đồng FE/backend cho 100 endpoint nghiệp vụ. Routes và validation đã nối; business services còn là scaffold 501. Không dùng response 200 trong tài liệu để giả định API đang hoạt động.',
    },
    servers: [{ url: 'http://127.0.0.1:3000' }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { ...dataSchemas, ErrorResponse: errorResponse },
    },
  };
}

const document = buildDocument();
await writeFile(new URL('../docs/openapi.yaml', import.meta.url), YAML.stringify(document), 'utf8');
console.log('OpenAPI written:', Object.values(contracts).reduce((total, routes) => total + routes.length, 0), 'business operations.');
