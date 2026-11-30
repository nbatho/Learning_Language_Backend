// Gathers every module contract. Key order = mount order in routes/index.js and order in OpenAPI.
// Each module declares its own routes and response schemas in `modules/<name>/<name>.contract.js`.
import * as auth from '../modules/auth/auth.contract.js';
import * as users from '../modules/users/users.contract.js';
import * as courses from '../modules/courses/courses.contract.js';
import * as features from '../modules/features/features.contract.js';
import * as lessons from '../modules/lessons/lessons.contract.js';
import * as exercises from '../modules/exercises/exercises.contract.js';
import * as vocabulary from '../modules/vocabulary/vocabulary.contract.js';
import * as reviews from '../modules/reviews/reviews.contract.js';
import * as grammar from '../modules/grammar/grammar.contract.js';
import * as handwriting from '../modules/handwriting/handwriting.contract.js';
import * as practice from '../modules/practice/practice.contract.js';
import * as pronunciation from '../modules/pronunciation/pronunciation.contract.js';
import * as assessments from '../modules/assessments/assessments.contract.js';
import * as games from '../modules/games/games.contract.js';
import * as planner from '../modules/planner/planner.contract.js';
import * as notifications from '../modules/notifications/notifications.contract.js';
import * as progress from '../modules/progress/progress.contract.js';
import * as chat from '../modules/chat/chat.contract.js';

export { requestSchema } from './request-schema.js';

const modules = {
  auth, users, courses, features, lessons, exercises, vocabulary, reviews, grammar,
  handwriting, practice, pronunciation, assessments, games, planner, notifications, progress, chat,
};

export const contracts = Object.fromEntries(Object.entries(modules).map(([name, contract]) => [name, contract.routes]));

export const dataSchemas = {};
for (const [name, contract] of Object.entries(modules)) {
  for (const [schemaName, schema] of Object.entries(contract.schemas ?? {})) {
    if (dataSchemas[schemaName]) throw new Error(`Schema ${schemaName} is declared twice (again in ${name})`);
    dataSchemas[schemaName] = schema;
  }
}
