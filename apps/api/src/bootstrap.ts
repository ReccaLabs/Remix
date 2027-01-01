import { RequestMethod } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, raw, urlencoded } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { bodyParserErrorHandler } from './common/errors/problem.filter';
import {
  rebindRequestContext,
  requestContextMiddleware,
} from './common/context/request-context.middleware';
import { API_PREFIX } from './common/validation/endpoint';
import type { AppConfig } from './config/config';

/** JSON bodies above this are rejected with 413 before any handler runs. */
export const BODY_LIMIT = '100kb';
/** 5,000 rows of up to 12 cells; the browser enforces a 5 MB file, JSON adds quoting overhead. */
export const IMPORT_BODY_LIMIT = '10mb';
/** PayHere `notify_url` (form-encoded, server to server; ADR 0008 §6). */
export const PAYHERE_NOTIFY_PATH = '/api/v1/webhooks/payhere';
/** Bunny Stream webhook (ADR 0010 §3): signed over the exact bytes, so it stays unparsed. */
export const BUNNY_WEBHOOK_PATH = '/api/v1/webhooks/bunny';
/** Zoom webhook (ADR 0011 §8): signed over the exact bytes, like Bunny's. */
export const ZOOM_WEBHOOK_PATH = '/api/v1/webhooks/zoom';
/** The import POSTs (`/api/v1/admin/imports/students/preview|commit`). */
export const IMPORT_BODY_PATH = '/api/v1/admin/imports/students';

/**
 * Everything about the HTTP layer that isn't a module: shared by `main.ts` and the e2e tests so
 * tests exercise exactly what production runs. The app must be created with
 * `{ bodyParser: false, bufferLogs: true }`.
 */
export function configureApp(app: NestExpressApplication, config: AppConfig): void {
  app.useLogger(app.get(Logger));
  app.flushLogs();

  app.disable('x-powered-by');
  // Same rule as our own forwarding logic, so `req.ip`/`req.protocol` agree with the context.
  app.set('trust proxy', (address: string) => config.trustProxy.isTrusted(address));

  // Order matters: context first (request id on every response, even body errors), then
  // security headers, then the JSON parser and its error handler, then re-enter the context.
  app.use(requestContextMiddleware(config.trustProxy));
  app.use(
    helmet({
      // JSON API: nothing may load, frame or execute from our responses.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'no-referrer' },
      xFrameOptions: { action: 'deny' },
      strictTransportSecurity: config.nodeEnv === 'production',
    }),
  );
  // The student import posts up to 5,000 mapped rows (STU-04): the two import POSTs get a larger
  // limit, parsed before the global parser (which then sees an already-read body and skips it).
  // Every other route keeps BODY_LIMIT.
  app.use(
    IMPORT_BODY_PATH,
    json({ limit: IMPORT_BODY_LIMIT, type: 'application/json', strict: true }),
  );
  // PayHere posts its notification as a form. Only that path parses form bodies (small, flat);
  // the CSRF guard still rejects forms everywhere else, and the route itself skips CSRF because
  // its signature authenticates it.
  app.use(
    PAYHERE_NOTIFY_PATH,
    urlencoded({
      limit: '8kb',
      type: 'application/x-www-form-urlencoded',
      extended: false,
      parameterLimit: 50,
    }),
  );
  // The raw bytes reach the handler, which checks the signature before anything parses them.
  app.use(BUNNY_WEBHOOK_PATH, raw({ limit: '16kb', type: 'application/json' }));
  app.use(ZOOM_WEBHOOK_PATH, raw({ limit: '32kb', type: 'application/json' }));
  // Elsewhere only JSON is parsed. Other content types leave the body empty, and the CSRF guard rejects
  // them on state-changing methods.
  app.useBodyParser('json', { limit: BODY_LIMIT, type: 'application/json', strict: true });
  app.use(bodyParserErrorHandler);
  app.use(rebindRequestContext);

  // No CORS by design (ADR 0003): every browser call is same-origin. Never call enableCors().
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });
  app.enableShutdownHooks();
}
