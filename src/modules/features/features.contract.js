import { bool, get, object, optional, patch } from '../../shared/contract.js';
import { FEATURE_CODES } from './feature-catalog.js';

// Also used by the courses contract for Language.capabilities and Course.featureFlags.
export const featureFlags = object(Object.fromEntries(FEATURE_CODES.map((code) => [code, optional(bool)])));

export const routes = [
  get('/courses/:courseId', 'getAvailableFeatures', 'Chức năng khả dụng của khóa', { data: featureFlags }),
  patch('/languages/:languageCode', 'updateLanguageFeatures', 'Cập nhật chức năng của ngôn ngữ', {
    roles: ['content_admin'],
    body: featureFlags,
    data: featureFlags,
  }),
  patch('/courses/:courseId', 'updateCourseFeatures', 'Cập nhật chức năng của khóa', {
    roles: ['content_admin'],
    body: featureFlags,
    data: featureFlags,
  }),
];
