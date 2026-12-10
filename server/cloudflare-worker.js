// @ts-nocheck
// Cloudflare Workers entry point for the existing Express API.
// The Pages project remains responsible for serving the web app.
import { httpServerHandler } from 'cloudflare:node';
import { env } from 'cloudflare:workers';

/** @type {any} */ (globalThis).__INFOtypeWorkerBindings = {
  HYPERDRIVE: env.HYPERDRIVE,
  __INFOtypeWorker: true,
};

// Import only after the Worker bindings are available: config.js and pg pool
// read the Hyperdrive connection string during module initialization.
const { createApp } = await import('./app.js');
const app = createApp();

// Cloudflare's Node HTTP adapter bridges this Express listener to fetch().
app.listen(3000);

export default httpServerHandler({ port: 3000 });
