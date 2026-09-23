import { z } from 'zod';

// Example schema for an ID-based endpoint; add operation-specific body/query schemas.
export const detailSchema = z.object({
  params: z.object({ id: z.uuid() }),
});
