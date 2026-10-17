// @ts-check
import { z } from 'zod';
import { badRequest } from './errors.js';
import { isValidDate, TIME_RE } from './dates.js';

export { z };

/**
 * Validate and return parsed data, or throw a 400 with a Korean message.
 * @template {z.ZodTypeAny} S
 * @param {S} schema
 * @param {unknown} data
 * @returns {z.infer<S>}
 */
export function parse(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue.path.join('.');
  throw badRequest(issue.message.startsWith('Expected') || issue.message.startsWith('Invalid') || issue.message.startsWith('Required') ? `입력값을 확인해 주세요${field ? ` (${field})` : ''}.` : issue.message, result.error.issues);
}

export const zDate = z.string().refine(isValidDate, '날짜 형식(YYYY-MM-DD)을 확인해 주세요.');
export const zTime = z.string().regex(TIME_RE, '시간 형식(HH:MM)을 확인해 주세요.');
/** "" or null → null; otherwise a valid time. */
export const zTimeOrNull = z.union([z.literal(''), z.null(), zTime]).transform((v) => v || null);
export const zDateOrNull = z.union([z.literal(''), z.null(), zDate]).transform((v) => v || null);
export const zUuid = z.string().uuid('잘못된 항목입니다.');
export const zUuidOrNull = z.union([z.literal(''), z.null(), zUuid]).transform((v) => v || null);
export const zText = (/** @type {number} */ max) => z.string().trim().max(max, `${max}자 이하로 입력해 주세요.`);
export const zTitle = (max = 220, label = '제목') => z.string({ required_error: `${label}을(를) 입력해 주세요.` }).trim().min(1, `${label}을(를) 입력해 주세요.`).max(max);
export const zInt = (/** @type {number} */ min, /** @type {number} */ max) => z.coerce.number().int().min(min).max(max);
export const zNum = (/** @type {number} */ min, /** @type {number} */ max) => z.coerce.number().min(min).max(max);
export const zBool = z.union([z.boolean(), z.literal('true'), z.literal('false')]).transform((v) => v === true || v === 'true');
export const zColor = z.union([z.literal(''), z.string().regex(/^#[0-9a-fA-F]{6}$/, '색상 형식을 확인해 주세요.')]);

/** Make every key optional for PATCH bodies. */
export const partial = (/** @type {z.ZodObject<any>} */ schema) => schema.partial();
