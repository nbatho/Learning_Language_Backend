import { contracts } from '../../routes/contracts.js';
import { compileValidation } from '../../routes/compile-validation.js';

// Cùng định nghĩa request được dùng để xuất OpenAPI.
export const requestSchemas = Object.fromEntries(contracts.auth.map((operation) => [
  operation.handler, compileValidation(operation),
]));

// bcrypt limits input to 72 bytes, including multi-byte Vietnamese characters.
for (const [handler, field] of [['register', 'password'], ['resetPassword', 'newPassword']]) {
  requestSchemas[handler] = requestSchemas[handler].superRefine((request, ctx) => {
    if (Buffer.byteLength(request.body[field], 'utf8') > 72) {
      ctx.addIssue({ code: 'custom', path: ['body', field], message: 'Password must not exceed 72 UTF-8 bytes.' });
    }
  });
}
