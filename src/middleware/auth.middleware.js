import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bearer token is required.' } });
  }
  try {
    const payload = jwt.verify(header.slice(7), env.JWT_SECRET);
    if (!payload.sub) throw new Error('JWT subject is missing');
    req.user = { id: payload.sub, role: payload.role };
    next();
  } catch {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Token is invalid or expired.' } });
  }
}
