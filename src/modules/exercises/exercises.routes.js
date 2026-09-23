import { Router } from 'express';

export const exercisesRouter = Router();

// Nhận đáp án, chấm khách quan, lời giải; lưu attempt và tiến độ trong cùng transaction.
// Add real endpoints with authenticate/authorize/validate as appropriate.
// Router is intentionally empty: unfinished business operations must not return fake success.
// Example: router.get('/:id', authenticate(verifyAccessToken), validate(detailSchema), controller.detail);
