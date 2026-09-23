import { notImplemented } from '../../shared/errors/app-error.js';

// Mã feature nằm trong feature-catalog.js; trạng thái nằm trong language.capabilities/course.feature_flags.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('features');
}
