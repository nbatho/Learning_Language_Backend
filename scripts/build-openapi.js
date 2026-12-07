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

// Modules still documented as 501 scaffolds (service calls notImplemented). Every other module is implemented,
// so a new module is never silently documented as missing.
const scaffoldModules = new Set();

// Per-module wording: description/forbidden/notFound/conflict override the defaults below.
const moduleDocs = {
  auth: {
    description: 'Đã triển khai. Xem docs/auth-users.md để cấu hình JWT, Google OAuth và Resend.',
  },
  users: {
    description: 'Đã triển khai. userId lấy từ token. Xóa tài khoản cần xác nhận lại bằng mật khẩu hoặc Google ID token mới; xem docs/auth-users.md.',
    forbidden: 'Thiếu vai trò, hoặc mật khẩu/tài khoản Google xác nhận không đúng khi xóa tài khoản',
  },
  courses: {
    description: 'Đã triển khai. Chỉ trả ngôn ngữ đang bật và khóa học đã phát hành; ghi danh lặp lại an toàn.',
    notFound: 'Không tìm thấy khóa học đã phát hành (gồm khóa còn nháp hoặc ngôn ngữ đã tắt)',
  },
  features: {
    description: 'Đã triển khai. Cờ tính năng hiệu lực = capability của ngôn ngữ, ghi đè bởi cờ của khóa học. Sửa cờ cần vai trò content_admin và chỉ nhận các mã tính năng đã biết.',
    notFound: 'Không tìm thấy ngôn ngữ hoặc khóa học',
  },
  exercises: {
    description: 'Đã triển khai. Server giữ khóa chấm; client gửi option ID (multiple_choice) hoặc danh sách option ID theo thứ tự (ordering). Trả lời lại phải dùng retryOfAnswerId; contentVersion phải khớp bài học. Xem docs/mobile-practice.md.',
    forbidden: 'Chưa ghi danh, chưa hoàn thành bài tiên quyết hoặc kỹ năng của bài tập đã tắt',
    notFound: 'Không tìm thấy bài học/bài tập đã phát hành, phiên luyện hoặc lượt làm của người dùng',
    conflict: 'contentVersion không khớp, câu/lượt/clientRequestId đã nộp, hoặc cần trả lời lại bằng retryOfAnswerId',
  },
  reviews: {
    description: 'Đã triển khai. Ôn tập SRS theo thẻ của người dùng; cần ghi danh khóa học và bật flashcard. Thẻ trả lời sai quay lại trong cùng phiên. Ghi kết quả kiểm tra version thẻ và clientRequestId.',
    forbidden: 'Chưa ghi danh khóa học hoặc flashcard đã tắt',
    notFound: 'Không tìm thấy khóa học, chủ đề hoặc thẻ ôn tập của người dùng',
    conflict: 'Thẻ vừa được ôn ở nơi khác, hoặc clientRequestId đã dùng cho lần ôn khác',
  },
  grammar: {
    description: 'Đã triển khai. Điểm ngữ pháp và bài tập theo ngôn ngữ đang bật grammar; hướng dẫn theo explanationLocale của người dùng.',
    forbidden: 'Ngôn ngữ đã tắt grammar',
    notFound: 'Không tìm thấy điểm ngữ pháp',
  },
  practice: {
    description: 'Đã triển khai. Đề và phiên tự luyện Writing/Speaking; ghi nhận đã luyện, không tự tạo điểm. Quyền vào bài học giống module exercises.',
    forbidden: 'Chưa ghi danh khóa học hoặc kỹ năng đã tắt',
    notFound: 'Không tìm thấy khóa học, đề tự luyện hoặc phiên luyện của người dùng',
    conflict: 'contentVersion không khớp, phiên đã hoàn thành, hoặc phiên/clientRequestId đã được ghi',
  },
  pronunciation: {
    description: 'Đã triển khai. Upload WAV qua signed URL của Supabase Storage (POST /media rồi /media/{mediaId}/complete), sau đó tạo lượt chấm. Worker riêng (npm run worker:pronunciation) chấm bằng Gemini; khi chưa cấu hình bộ chấm, lượt ở trạng thái pending và không có điểm giả.',
    forbidden: 'Phát âm đã tắt ở ngôn ngữ/khóa học',
    notFound: 'Không tìm thấy bài phát âm, file ghi âm hoặc lượt chấm của người dùng',
    conflict: 'File chưa upload, chưa sẵn sàng, đã hết hạn hoặc đã nộp; hoặc clientRequestId đã dùng cho lượt khác',
  },
  assessments: {
    description: 'Đã triển khai. Cần ghi danh và bật assessment. Bắt đầu lượt từ assignment, lấy đề qua GET /attempts/{attemptId}/content, tự lưu từng câu theo expectedVersion, rồi nộp. Phần khách quan chấm khi nộp; writing/speaking chờ người chấm (rubric). Chưa cho thi lại.',
    forbidden: 'Chưa ghi danh, assessment đã tắt hoặc thiếu vai trò',
    notFound: 'Không tìm thấy đề, assignment, lượt làm hoặc câu hỏi của người dùng',
    conflict: 'Version/clientRequestId xung đột, assignment đã đóng, đã làm, hết giờ, đã nộp hoặc chưa đến/quá hạn',
  },
  handwriting: {
    description: 'Đọc 214 bộ thủ từ database, chỉ languageCode=zh. Hướng dẫn từng nét theo order, startPoint → median → endPoint, sau đó nextOrder. Xem docs/handwriting.md.',
    notFound: 'Không tìm thấy hướng dẫn bộ thủ hoặc ngôn ngữ đã tắt',
  },
  lessons: {
    description: 'Đã triển khai. Chỉ trả bài đã phát hành trong khóa đã phát hành của ngôn ngữ đang bật (không gồm assessment_bank). Xem nội dung bài cần ghi danh, hoàn thành bài tiên quyết và kỹ năng đang bật; phát hành bài cần vai trò content_admin và expectedVersion.',
    forbidden: 'Chưa ghi danh khóa học, chưa hoàn thành bài tiên quyết hoặc kỹ năng của bài đã tắt',
    notFound: 'Không tìm thấy khóa học hoặc bài học đã phát hành (gồm khóa chưa phát hành hoặc ngôn ngữ đã tắt)',
  },
  vocabulary: {
    description: 'Đã triển khai. Chỉ trả từ, nghĩa và chủ đề thuộc import đã duyệt; nghĩa theo explanationLocale của user (ưu tiên vi). Tra từ khớp chữ, phiên âm (pinyin có dấu, tách âm tiết, số thanh, ü/v) hoặc nghĩa; danh sách phân trang bằng cursor.',
    forbidden: 'Ngôn ngữ hoặc khóa học đã tắt vocabulary, hoặc chưa ghi danh khóa học của bài',
    notFound: 'Không tìm thấy từ, chủ đề hoặc bài học (gồm nội dung chưa duyệt hoặc ngôn ngữ đã tắt)',
  },
  planner: {
    description: 'Đã triển khai. Kế hoạch theo khóa học cần ghi danh và bật tính năng planner. Ngày theo timezone kế hoạch; mỗi khoảng tối đa 31 ngày, ngày hỗ trợ 1970–2099, lập lịch tối đa 365 ngày từ hôm nay. Thao tác ghi kiểm tra version của kế hoạch hoặc scheduleVersion của task; generate/reschedule yêu cầu kế hoạch chưa tạm dừng. Trạng thái task và tiến độ được đồng bộ khi truy cập planner.',
    forbidden: 'Chưa ghi danh khóa học hoặc tính năng planner bị tắt ở ngôn ngữ/khóa học',
    notFound: 'Không tìm thấy khóa học, kế hoạch hoặc task của người dùng (gồm khóa học còn nháp)',
    conflict: 'Version/scheduleVersion đã thay đổi, trạng thái kế hoạch/task không cho phép thao tác, lịch chồng nhau hoặc tuần đích không đủ ngân sách',
  },
  games: {
    description: 'Đã triển khai. userId lấy từ token; khóa học phải đã phát hành, user đã ghi danh và tính năng games bật ở ngôn ngữ/khóa học. Server giữ đáp án, hạn giờ và tính điểm; client chỉ gửi selectedId. Lượt kết thúc được ghi vào learning_activities (kind game).',
    forbidden: 'Chưa ghi danh khóa học hoặc tính năng games bị tắt ở ngôn ngữ/khóa học (phiên đã kết thúc vẫn xem được)',
    notFound: 'Không tìm thấy khóa học đã phát hành hoặc phiên trò chơi của người dùng',
    conflict: 'clientRequestId đã dùng cho trò chơi/đáp án khác, câu đã được trả lời, phiên đã kết thúc hoặc hết giờ, hoặc khóa học chưa có chủ đề đủ 2 từ',
  },
  notifications: {
    description: 'Đã triển khai. userId lấy từ token. Nhắc học do planner tạo khi xếp/dời lịch; worker riêng (npm run worker:notifications) gửi FCM data-only, retry tối đa 3 lần. Payload data gồm eventKey, eventId, type, taskId, userId, scheduledAt, expiresAt; app tự hiển thị và chống trùng theo eventKey.',
    notFound: 'Không tìm thấy user hoặc thiết bị của người dùng',
    conflict: 'Cùng token/installationId đang được tài khoản khác đăng ký đồng thời; thử lại',
  },
  progress: {
    description: 'Đã triển khai. userId lấy từ token; khóa học phải đã phát hành và user đã ghi danh. Tiến độ khóa/bài và thống kê là dữ liệu chỉ đọc, ghi từ lessons/exercises/practice/reviews.',
    forbidden: 'Chưa ghi danh khóa học',
    notFound: 'Không tìm thấy khóa học, bài học hoặc phiên học của người dùng (gồm khóa/bài còn nháp)',
    conflict: 'clientRequestId đã dùng cho phiên khác, hoặc phiên học đã kết thúc',
  },
  chat: {
    description: 'Đã triển khai. Chatbot gia sư AI cho tiếng Trung/HSK và tiếng Anh/IELTS, lưu lịch sử hội thoại theo người dùng. Hỗ trợ quản lý nhiều phiên hội thoại (/sessions) lẫn lấy nhanh phiên hiện tại (/current), chống gửi trùng bằng clientRequestId và giới hạn lượt tin nhắn theo ngày.',
    notFound: 'Không tìm thấy ngôn ngữ, khóa học đã phát hành hoặc phiên hội thoại của người dùng',
    conflict: 'Phiên hội thoại đã lưu trữ nên không nhận tin nhắn mới, hoặc clientRequestId đã dùng cho nội dung khác',
  },
};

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
      const implemented = !scaffoldModules.has(moduleName);
      const docs = implemented ? moduleDocs[moduleName] ?? {} : undefined;
      const errors = {
        422: response('Dữ liệu đầu vào không hợp lệ', { $ref: '#/components/schemas/ErrorResponse' }),
      };
      if (!implemented) errors[501] = response('Service chưa triển khai', { $ref: '#/components/schemas/ErrorResponse' });
      if (implemented) {
        errors[401] = response('Sai thông tin xác thực hoặc token hết hạn', { $ref: '#/components/schemas/ErrorResponse' });
        errors[403] = response(docs.forbidden ?? 'Email chưa xác minh, tài khoản bị khóa hoặc thiếu quyền', { $ref: '#/components/schemas/ErrorResponse' });
        errors[404] = response(docs.notFound ?? 'Không tìm thấy tài nguyên', { $ref: '#/components/schemas/ErrorResponse' });
        errors[429] = response('Vượt giới hạn request', { $ref: '#/components/schemas/ErrorResponse' });
        errors[503] = response('Cấu hình (JWT, Google, email, Storage) còn thiếu hoặc dịch vụ ngoài không khả dụng', { $ref: '#/components/schemas/ErrorResponse' });
      }
      if (!endpoint.public) {
        errors[401] = response('Thiếu hoặc sai Bearer token', { $ref: '#/components/schemas/ErrorResponse' });
        errors[503] = response('Auth adapter chưa được cấu hình', { $ref: '#/components/schemas/ErrorResponse' });
      }
      if (endpoint.roles) errors[403] = response('Thiếu vai trò yêu cầu', { $ref: '#/components/schemas/ErrorResponse' });
      if (endpoint.method !== 'get') errors[409] = response(docs?.conflict ?? 'Xung đột version hoặc clientRequestId', { $ref: '#/components/schemas/ErrorResponse' });
      const operation = {
        tags: [moduleName],
        operationId: `${moduleName}_${endpoint.handler}`,
        summary: endpoint.summary,
        // A route's own description (limits, rules) follows the module description.
        description: [docs?.description
          ?? (implemented ? 'Đã triển khai.' : 'Hợp đồng dự kiến. Service hiện trả 501 sau khi qua xác thực và validation.'),
        endpoint.description].filter(Boolean).join('\n\n'),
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
      description: 'Auth JWT/Google OAuth 2.0, user APIs, tra từ vựng và hướng dẫn 214 bộ thủ zh đã triển khai. Kiểm tra x-implementation-status của từng operation.',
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
