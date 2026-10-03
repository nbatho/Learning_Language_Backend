import { OAuth2Client } from 'google-auth-library';
import { Resend } from 'resend';
import jwt from 'jsonwebtoken';
import { AppError } from '../shared/errors/app-error.js';

export function createGoogleProvider(config, { client = new OAuth2Client({ clientId: config.GOOGLE_CLIENT_ID,
    clientSecret: config.GOOGLE_CLIENT_SECRET, redirectUri: config.GOOGLE_REDIRECT_URI,
    transporterOptions: { timeout: 5000, retry: false } }) } = {}) {
  const audiences = [...new Set([config.GOOGLE_CLIENT_ID, ...config.GOOGLE_CLIENT_IDS].filter(Boolean))];

  return {
    async verifyIdToken(token, nonce) {
      if (!audiences.length) throw new AppError(503, 'GOOGLE_NOT_CONFIGURED', 'Google OAuth client IDs are not configured.');
      try {
        // Decode only the algorithm; Google verifies the signature and claims below.
        if (jwt.decode(token, { complete: true })?.header.alg !== 'RS256') throw Error();
        const ticket = await client.verifyIdToken({ idToken: token, audience: audiences });
        const claims = ticket.getPayload();
        if (!claims || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255 || claims.email_verified !== true ||
          typeof claims.email !== 'string' || !claims.email || claims.email.length > 320 ||
          !Number.isInteger(claims.exp) || !Number.isInteger(claims.iat) ||
          claims.iat > Math.floor(Date.now() / 1000) + 60 ||
          claims.exp <= Math.floor(Date.now() / 1000) || (nonce && claims.nonce !== nonce)) throw Error();
        return { subject: claims.sub, email: claims.email.toLowerCase(),
          displayName: String(claims.name || claims.email.split('@')[0]).trim().slice(0, 100) || 'Google user' };
      } catch (error) {
        if (error.message?.startsWith('Failed to retrieve verification certificates:')) {
          throw new AppError(503, 'GOOGLE_UNAVAILABLE', 'Google authentication is temporarily unavailable.');
        }
        throw new AppError(401, 'INVALID_GOOGLE_TOKEN', 'Google ID token is invalid or expired.');
      }
    },
    authorizationUrl({ state, nonce, codeChallenge }) {
      this.requireCodeConfig();
      return client.generateAuthUrl({ scope: ['openid', 'email', 'profile'], state, nonce,
        code_challenge: codeChallenge, code_challenge_method: 'S256', prompt: 'select_account' });
    },
    requireCodeConfig() {
      if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET || !config.GOOGLE_REDIRECT_URI) {
        throw new AppError(503, 'GOOGLE_NOT_CONFIGURED', 'Google authorization code flow is not configured.');
      }
    },
    async exchangeCode({ code, codeVerifier, nonce }) {
      this.requireCodeConfig();
      let tokens;
      try {
        ({ tokens } = await client.getToken({ code, codeVerifier }));
      } catch (error) {
        if (error.response?.status >= 400 && error.response.status < 500) {
          throw new AppError(401, 'INVALID_GOOGLE_CODE', 'Google authorization code is invalid or expired.');
        }
        throw new AppError(503, 'GOOGLE_UNAVAILABLE', 'Google authentication is temporarily unavailable.');
      }
      if (!tokens.id_token) throw new AppError(401, 'INVALID_GOOGLE_CODE', 'Google did not return an ID token.');
      return this.verifyIdToken(tokens.id_token, nonce);
    },
  };
}

export function createMailer(config, { client } = {}) {
  function requireConfigured({ reset = false } = {}) {
    if (!config.RESEND_API_KEY || !config.RESEND_FROM || (reset && !config.PASSWORD_RESET_URL)) {
      throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email delivery is not configured.');
    }
  }
  async function send(message) {
    requireConfigured();
    try {
      client ??= new Resend(config.RESEND_API_KEY);
      const { data, error } = await client.emails.send({ from: config.RESEND_FROM, ...message },
        { signal: AbortSignal.timeout(10000) });
      if (error || !data?.id) throw Error('Email provider rejected the request.');
    } catch {
      throw new AppError(503, 'EMAIL_UNAVAILABLE', 'Email could not be delivered. Please try again later.');
    }
  }
  return {
    requireConfigured,
    sendVerification({ email, code }) {
      return send({ to: email, subject: 'Learning Language — Xác minh email',
        text: `Mã xác minh email của bạn: ${code}\nMã có hiệu lực trong 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.` });
    },
    sendPasswordReset({ email, token }) {
      requireConfigured({ reset: true });
      const url = new URL(config.PASSWORD_RESET_URL);
      url.searchParams.set('token', token);
      return send({ to: email, subject: 'Learning Language — Đặt lại mật khẩu',
        text: `Đặt lại mật khẩu tại: ${url.toString()}\nLiên kết có hiệu lực trong 15 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.` });
    },
  };
}
