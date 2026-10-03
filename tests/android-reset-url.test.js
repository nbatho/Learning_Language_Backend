import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnv } from '../src/config/env.js';
import { createMailer } from '../src/integrations/auth-providers.js';

test('only the exact Android reset URL is accepted alongside HTTPS', () => {
  assert.equal(parseEnv({ NODE_ENV: 'production', PASSWORD_RESET_URL: 'learninglanguage://auth/reset-password' }).PASSWORD_RESET_URL,
    'learninglanguage://auth/reset-password');
  for (const url of ['learninglanguage://other/reset-password', 'learninglanguage://auth/other',
    'learninglanguage://auth/reset-password?token=predefined', 'other://auth/reset-password',
    'learninglanguage://user@auth/reset-password', 'http://example.com/reset']) {
    assert.throws(() => parseEnv({ PASSWORD_RESET_URL: url }), /PASSWORD_RESET_URL/);
  }
  assert.throws(() => parseEnv({ GOOGLE_REDIRECT_URI: 'learninglanguage://auth/reset-password' }), /GOOGLE_REDIRECT_URI/);
  assert.equal(parseEnv({ PASSWORD_RESET_URL: 'https://app.example.com/reset' }).PASSWORD_RESET_URL, 'https://app.example.com/reset');
});

test('reset email appends the token to the Android deep link', async () => {
  let message;
  const mailer = createMailer({ RESEND_API_KEY: 'test-key', RESEND_FROM: 'test@example.com',
    PASSWORD_RESET_URL: 'learninglanguage://auth/reset-password' }, {
    client: { emails: { send: async (body) => { message = body; return { data: { id: 'test-email' }, error: null }; } } },
  });
  await mailer.sendPasswordReset({ email: 'learner@example.com', token: 'test-token' });
  assert.match(message.text, /learninglanguage:\/\/auth\/reset-password\?token=test-token/);
});
