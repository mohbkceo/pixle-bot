import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { AppError, loginSchema, type AdminRole } from '../shared';
import { AdminSession, AdminUser, randomToken, sha256, verifyPassword } from '../database';
import type { Runtime } from '../infra';
import { h, ok, parse } from './http';

export const SESSION_COOKIE = 'nb_session';

export interface AdminPrincipal {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
}

declare module 'express-serve-static-core' {
  interface Request {
    admin?: AdminPrincipal;
  }
}

const ROLE_RANK: Record<AdminRole, number> = { viewer: 1, admin: 2, owner: 3 };

/** Loads the admin from the session cookie. Tokens are stored hashed (SHA-256) and expire server-side. */
export function authenticate() {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = req.cookies?.[SESSION_COOKIE];
      if (typeof token !== 'string' || token.length < 20) throw new AppError('UNAUTHENTICATED', 'Please sign in');
      const session = await AdminSession.findOne({ tokenHash: sha256(token), expiresAt: { $gt: new Date() } }).lean();
      if (!session) throw new AppError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.');
      const admin = await AdminUser.findById(session.adminId).lean();
      if (!admin || admin.disabled) throw new AppError('UNAUTHENTICATED', 'Account unavailable');
      req.admin = { id: String(admin._id), email: admin.email, name: admin.name, role: admin.role as AdminRole };
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** Mutations require at least `admin`; `viewer` accounts are read-only. */
export function requireRole(min: AdminRole) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.admin || ROLE_RANK[req.admin.role] < ROLE_RANK[min]) return next(new AppError('FORBIDDEN', 'You do not have permission for this action'));
    next();
  };
}

/** CSRF defence: cookies are SameSite=Strict, and state-changing requests must carry a custom header. */
export function csrfGuard() {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.get('x-requested-with') !== 'nb-admin') return next(new AppError('FORBIDDEN', 'Missing request header'));
    next();
  };
}

export function readOnlyUnlessAdmin() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    return requireRole('admin')(req, res, next);
  };
}

export function authRouter(rt: Runtime): Router {
  const r = Router();
  const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}`,
    handler: (_req, res) => res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Try again in 15 minutes.' } }),
  });

  r.post(
    '/login',
    loginLimiter,
    h(async (req, res) => {
      const { email, password } = parse(loginSchema, req.body);
      const admin = await AdminUser.findOne({ email }).lean();
      // Always run a hash comparison to keep timing similar for unknown emails.
      const valid = await verifyPassword(password, admin?.passwordHash ?? 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA');
      if (!admin || !valid || admin.disabled) throw new AppError('INVALID_CREDENTIALS', 'Incorrect email or password');
      const token = randomToken();
      const ttlMs = rt.config.SESSION_TTL_HOURS * 3600_000;
      await AdminSession.create({ tokenHash: sha256(token), adminId: admin._id, expiresAt: new Date(Date.now() + ttlMs), ip: req.ip ?? null, userAgent: req.get('user-agent')?.slice(0, 200) ?? null });
      await AdminUser.updateOne({ _id: admin._id }, { $set: { lastLoginAt: new Date() } });
      await rt.store.audit({ actorId: String(admin._id), action: 'auth.login', targetType: 'admin', targetId: String(admin._id) }, new Date());
      res.cookie(SESSION_COOKIE, token, { httpOnly: true, secure: rt.config.COOKIE_SECURE, sameSite: 'strict', maxAge: ttlMs, path: '/' });
      ok(res, { id: String(admin._id), email: admin.email, name: admin.name, role: admin.role });
    }),
  );

  r.post(
    '/logout',
    h(async (req, res) => {
      const token = req.cookies?.[SESSION_COOKIE];
      if (typeof token === 'string') await AdminSession.deleteOne({ tokenHash: sha256(token) });
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      ok(res, { signedOut: true });
    }),
  );

  r.get(
    '/me',
    authenticate(),
    h(async (req, res) => ok(res, req.admin)),
  );
  return r;
}
