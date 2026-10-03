import * as controller from './auth.controller.js';
import { env } from '../../config/env.js';
import { requestSchemas } from './auth.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createAuthRouter(verifyAccessToken, config = env) {
  return buildModuleRouter('auth', controller, requestSchemas, verifyAccessToken, createGoogleOAuthTransport(config));
}

// HTTP cookie/redirect handling stays in routes; controllers only call service and sendData.

const cookieName = 'learning_google_state';

function readStateCookie(header = '') {
  const cookie = header.split(';').map((value) => value.trim()).find((value) => value.startsWith(`${cookieName}=`));
  if (!cookie) return undefined;
  try {
    const state = decodeURIComponent(cookie.slice(cookieName.length + 1));
    return /^[A-Za-z0-9_-]{64}$/.test(state) ? state : undefined;
  } catch {
    return undefined;
  }
}

function createGoogleOAuthTransport(config) {
  const cookieOptions = { httpOnly: true, secure: config.NODE_ENV === 'production',
    sameSite: 'lax', path: '/api/v2/auth/google/callback' };
  return {
    beforeHandler: {
      googleCallback(req, res, next) {
        req.validated = { ...req.validated, oauthState: readStateCookie(req.get('cookie')) };
        res.clearCookie(cookieName, cookieOptions);
        next();
      },
    },
    responseHandlers: {
      googleAuthorize(res, { state, authorizationUrl }) {
        res.cookie(cookieName, state, { ...cookieOptions, maxAge: 10 * 60 * 1000 });
        return res.redirect(302, authorizationUrl);
      },
    },
  };
}
