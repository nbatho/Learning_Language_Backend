import { Router } from 'express';
import { contracts } from './contracts.js';
import { buildRouter } from './build-router.js';
import * as auth from '../modules/auth/auth.controller.js';
import * as users from '../modules/users/users.controller.js';
import * as courses from '../modules/courses/courses.controller.js';
import * as features from '../modules/features/features.controller.js';
import * as lessons from '../modules/lessons/lessons.controller.js';
import * as exercises from '../modules/exercises/exercises.controller.js';
import * as vocabulary from '../modules/vocabulary/vocabulary.controller.js';
import * as reviews from '../modules/reviews/reviews.controller.js';
import * as grammar from '../modules/grammar/grammar.controller.js';
import * as handwriting from '../modules/handwriting/handwriting.controller.js';
import * as practice from '../modules/practice/practice.controller.js';
import * as pronunciation from '../modules/pronunciation/pronunciation.controller.js';
import * as assessments from '../modules/assessments/assessments.controller.js';
import * as games from '../modules/games/games.controller.js';
import * as planner from '../modules/planner/planner.controller.js';
import * as notifications from '../modules/notifications/notifications.controller.js';
import * as progress from '../modules/progress/progress.controller.js';
import * as chat from '../modules/chat/chat.controller.js';

const controllers = {
  auth,
  users,
  courses,
  features,
  lessons,
  exercises,
  vocabulary,
  reviews,
  grammar,
  handwriting,
  practice,
  pronunciation,
  assessments,
  games,
  planner,
  notifications,
  progress,
  chat,
};

// Each module is mounted at /api/v2/<name>; its contract maps every route to a controller function.
export function createApiRouter(verifyAccessToken) {
  const apiRouter = Router();
  for (const [name, routes] of Object.entries(contracts)) {
    apiRouter.use(`/${name}`, buildRouter({ name, routes, controller: controllers[name] }, verifyAccessToken));
  }
  return apiRouter;
}
