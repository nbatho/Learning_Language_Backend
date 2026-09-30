import { contracts } from '../../routes/contracts.js';
import { compileValidation } from '../../routes/compile-validation.js';

// Cùng định nghĩa request được dùng để xuất OpenAPI.
export const requestSchemas = Object.fromEntries(contracts.pronunciation.map((operation) => [
  operation.handler, compileValidation(operation),
]));
