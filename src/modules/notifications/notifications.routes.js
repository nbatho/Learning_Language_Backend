import { Router } from 'express';

export const notificationsRouter = Router();

// Tùy chọn, token thiết bị, outbox nhắc học, quiet hours, chống trùng và hủy nhắc.
// Add real endpoints with authenticate/authorize/validate as appropriate.
// Router is intentionally empty: unfinished business operations must not return fake success.
// Example: router.get('/:id', authenticate(verifyAccessToken), validate(detailSchema), controller.detail);
