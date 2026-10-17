import 'express-session';

declare module 'express-session' {
  interface SessionData {
    userId: string;
    csrfToken: string;
    /** ms timestamp of the last passkey check (sign-in or step-up). */
    verifiedAt?: number;
    webauthn: { challenge: string; mode: 'authentication' | 'registration' };
    oauthState: { provider: string; state: string };
  }
  // Routes behind requireAuth always have a user id; narrowing here keeps call sites tidy.
  interface Session {
    userId: string;
  }
}
