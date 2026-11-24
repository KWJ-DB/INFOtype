import 'express-session';

declare module 'express-session' {
  interface SessionData {
    userId: string;
    csrfToken: string;
    /** ms timestamp of the last passkey check (sign-in or step-up). */
    verifiedAt?: number;
    /** When a passkey check was last made, for saves that need a fresh check each time (used up by the save). */
    freshAt?: number;
    freshVia?: 'passkey' | 'face';
    faceFails?: number;
    device?: string;
    loginAt?: number;
    via?: string;
    qrUntil?: number;
    webauthn: { challenge: string; mode: 'authentication' | 'registration'; replace?: boolean };
    oauthState: { provider: string; state: string };
  }
  // Routes behind requireAuth always have a user id; narrowing here keeps call sites tidy.
  interface Session {
    userId: string;
  }
}
