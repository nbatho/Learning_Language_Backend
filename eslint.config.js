import js from '@eslint/js';
import globals from 'globals';

// Minimal rules for Node ESM: real mistakes only (undefined names, unused code, unreachable code).
// Formatting stays with Prettier (npm run format).
export default [
  { ignores: ['node_modules/', '.npm-cache/', 'data/', 'coverage/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2025,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      // Parameters are not checked: every service takes { user, input } and every repository takes params by
      // convention, used or not. Unused variables inside bodies are still errors.
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
    },
  },
];
