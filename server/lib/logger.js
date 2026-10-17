// @ts-check
import pino from 'pino';
import { config } from '../config.js';

export const logger = pino({
  level: config.logLevel,
  base: { service: 'infotype' },
  redact: {
    paths: ['req.headers.cookie', 'req.headers.authorization', '*.password', '*.appPassword', '*.apiKey', '*.tokens', '*.access_token', '*.refresh_token'],
    censor: '[redacted]',
  },
});
