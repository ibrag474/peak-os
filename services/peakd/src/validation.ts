import type { z } from 'zod';
import { ApiError } from './errors.ts';

export function input<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError('INVALID_REQUEST', 400);
  return parsed.data;
}
