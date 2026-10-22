import { z } from 'zod';
import { language, object, role, str, uuid } from '../shared/contract.js';

// Path params are inferred from the route path: `:languageCode`, `:role`, `:character`, everything else is a UUID.
const paramSchemas = { languageCode: language, role, character: str(10) };

export function requestSchema(contract) {
  const params = Object.fromEntries([...contract.path.matchAll(/:([A-Za-z][A-Za-z0-9_]*)/g)]
    .map(([, name]) => [name, paramSchemas[name] ?? uuid]));
  return {
    params: object(params),
    query: contract.query ?? object(),
    body: contract.body,
  };
}

// Query strings arrive as text; numeric fields are converted before validation.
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

export function compileValidation(contract) {
  const request = requestSchema(contract);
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
