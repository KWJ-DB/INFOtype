// @ts-check

/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {{ code?: string, details?: unknown }} [extra]
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = extra.code;
    this.details = extra.details;
  }
}

/** @param {string} m @param {unknown} [details] */
export const badRequest = (m, details) => new HttpError(400, m, { code: 'BAD_REQUEST', details });
export const unauthorized = (m = '로그인이 필요합니다.') => new HttpError(401, m, { code: 'AUTH_REQUIRED' });
export const forbidden = (m = '권한이 없습니다.') => new HttpError(403, m, { code: 'FORBIDDEN' });
export const notFound = (m = '항목을 찾을 수 없습니다.') => new HttpError(404, m, { code: 'NOT_FOUND' });
export const conflict = (/** @type {string} */ m) => new HttpError(409, m, { code: 'CONFLICT' });
export const unavailable = (/** @type {string} */ m) => new HttpError(503, m, { code: 'NOT_CONFIGURED' });
export const upstream = (/** @type {string} */ m) => new HttpError(502, m, { code: 'UPSTREAM' });
