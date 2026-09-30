import { z } from 'zod';
import { requestSchema } from './contracts.js';

function queryField(schema) {
  const parsed = z.fromJSONSchema(schema);
  if (schema.type === 'integer' || schema.type === 'number') {
    return z.preprocess((value) => {
      if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return value;
      return Number(value);
    }, parsed);
  }
  return parsed;
}

export function compileValidation(operation) {
  const request = requestSchema(operation);
  const queryShape = Object.fromEntries(Object.entries(request.query.properties).map(([name, field]) => {
    const schema = queryField(field);
    return [name, request.query.required.includes(name) ? schema : schema.optional()];
  }));
  return z.object({
    params: z.fromJSONSchema(request.params),
    query: z.object(queryShape).strict(),
    body: request.body ? z.fromJSONSchema(request.body) : z.unknown().optional(),
  });
}
