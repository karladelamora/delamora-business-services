import { handle } from '../../src/app.js';
export const onRequest = (c) => handle(c.request, c.env, (p) => c.waitUntil(p));
