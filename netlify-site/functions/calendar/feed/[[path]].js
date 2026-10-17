import { proxyToBackend } from '../../_proxy.js';

export const onRequest = (context) => proxyToBackend(context);
