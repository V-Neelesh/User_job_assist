import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { type ConsentType, hasConsent } from '../services/consent.service.ts';

export function requireConsent(type: ConsentType): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required', details: [] },
      });
      return;
    }

    hasConsent(userId, type)
      .then((granted) => {
        if (!granted) {
          res.status(403).json({
            success: false,
            error: {
              message: `User consent required for ${type}`,
              details: [{ code: 'CONSENT_REQUIRED', consentType: type }],
            },
          });
          return;
        }
        next();
      })
      .catch(next);
  };
}
