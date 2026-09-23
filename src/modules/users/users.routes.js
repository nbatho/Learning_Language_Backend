import { Router } from 'express';

export const usersRouter = Router();

// Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh.
// Add real endpoints with authenticate/authorize/validate as appropriate.
// Router is intentionally empty: unfinished business operations must not return fake success.
// Example: router.get('/:id', authenticate(verifyAccessToken), validate(detailSchema), controller.detail);
