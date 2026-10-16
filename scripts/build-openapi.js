import { writeFile } from 'node:fs/promises';
import YAML from 'yaml';
import { contracts, dataSchemas, requestSchema } from '../src/routes/contracts.js';
import { ERROR_CODES } from '../src/shared/errors/app-error.js';

const errorResponse = {
  type: 'object',
  required: ['error', 'requestId'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', enum: Object.values(ERROR_CODES) },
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
      const implemented = ['auth', 'users', 'handwriting'].includes(moduleName);
      const errors = {
        422: response('Dữ liệu đầu vào không hợp lệ', { $ref: '#/components/schemas/ErrorResponse' }),
      };
      if (!implemented) errors[501] = response('Service chưa triển khai', { $ref: '#/components/schemas/ErrorResponse' });
      if (implemented) {
        errors[401] = response('Sai thông tin xác thực hoặc token hết hạn', { $ref: '#/components/schemas/ErrorResponse' });
        errors[403] = response('Email chưa xác minh, tài khoản bị khóa hoặc thiếu quyền', { $ref: '#/components/schemas/ErrorResponse' });
        errors[404] = response(moduleName === 'handwriting' ? 'Không tìm thấy hướng dẫn bộ thủ hoặc ngôn ngữ đã tắt' : 'Không tìm thấy user', { $ref: '#/components/schemas/ErrorResponse' });
        errors[429] = response('Vượt giới hạn request', { $ref: '#/components/schemas/ErrorResponse' });
        errors[503] = response('JWT, Google hoặc email chưa cấu hình hoặc dịch vụ không khả dụng', { $ref: '#/components/schemas/ErrorResponse' });
      }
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
        description: moduleName === 'handwriting' ? 'Đọc 214 bộ thủ từ database, chỉ languageCode=zh. Hướng dẫn từng nét theo order, startPoint → median → endPoint, sau đó nextOrder. Xem docs/handwriting.md.'
          : implemented ? 'Đã triển khai. Xem docs/auth-users.md để cấu hình JWT, Google OAuth và Resend.' : 'Hợp đồng dự kiến. Service hiện trả 501 sau khi qua xác thực và validation.',
        'x-implementation-status': implemented ? 'implemented' : 'scaffold',
        security: endpoint.public ? [] : [{ bearerAuth: [] }],
        parameters: [...parameters(input.params, 'path'), ...parameters(input.query, 'query')],
        responses: {
          [endpoint.redirect ? 302 : endpoint.status ?? 200]: endpoint.redirect
            ? { description: 'Chuyển hướng tới Google; lưu cookie HttpOnly để xác minh callback.', headers: { Location: { schema: { type: 'string', format: 'uri' } } } }
            : response(implemented ? 'Thành công' : 'Kết quả khi nghiệp vụ được triển khai', success(endpoint.data)),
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
      version: '0.3.0',
      description: 'Auth JWT/Google OAuth 2.0, user APIs và hướng dẫn 214 bộ thủ zh đã triển khai. Kiểm tra x-implementation-status của từng operation.',
    },
    servers: [{ url: '/' }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { ...dataSchemas, ErrorResponse: errorResponse },
    },
  };
}

const document = buildDocument();
await writeFile(new URL('../docs/openapi.yaml', import.meta.url), YAML.stringify(document, { aliasDuplicateObjects: false }), 'utf8');
console.log('OpenAPI written:', Object.values(contracts).reduce((total, routes) => total + routes.length, 0), 'business operations.');
