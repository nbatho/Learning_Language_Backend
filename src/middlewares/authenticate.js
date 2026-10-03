import { AppError } from '../shared/errors/app-error.js';

// verifyAccessToken must verify signature, expiry, issuer and audience with the chosen auth provider.
// It returns { id, roles: [] }; never use an unverified JWT decode as authentication.
export function authenticate(verifyAccessToken) {
  return async (req, res, next) => {
    const match = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') ?? '');
    if (!match) throw new AppError(401, 'UNAUTHENTICATED', 'A Bearer access token is required.');
    if (!verifyAccessToken) throw new AppError(503, 'AUTH_NOT_CONFIGURED', 'Authentication provider is not configured.');
    const identity = await verifyAccessToken(match[1]);
    if (!identity || typeof identity.id !== 'string' || !identity.id) {
      throw new AppError(401, 'INVALID_TOKEN', 'Access token is invalid or expired.');
    }
    req.user = { id: identity.id, roles: Array.isArray(identity.roles) ? identity.roles : [],
      ...(typeof identity.sessionId === 'string' ? { sessionId: identity.sessionId } : {}) };
    next();
  };
}

export function authorize(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    if (!allowedRoles.some((role) => req.user.roles.includes(role))) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission for this action.');
    }
    next();
  };
}
