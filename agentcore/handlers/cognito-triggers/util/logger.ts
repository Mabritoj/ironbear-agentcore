import { AsyncLocalStorage } from 'async_hooks';

type Level = 'INFO' | 'WARN' | 'ERROR';
export type Meta = Record<string, unknown>;

/**
 * The current request's correlation ID. A web layer starts it once per
 * request with runWithCorrelationId; it then follows every await and
 * Promise.all branch of that request, so code at any depth logs
 * under it without being passed it.
 */
const requestContext = new AsyncLocalStorage<{ correlationId: string }>();

/** Runs `fn` as one request: every log line written during it carries `correlationId`. */
export function runWithCorrelationId<T>(correlationId: string, fn: () => Promise<T>): Promise<T> {
  return requestContext.run({ correlationId }, fn);
}

/** The correlation ID of the request in progress, or undefined outside one. */
export function currentCorrelationId(): string | undefined {
  return requestContext.getStore()?.correlationId;
}

function write(level: Level, message: string, service: string, meta?: Meta) {
  const correlationId = currentCorrelationId();
  console.log(
    JSON.stringify({
      level,
      message,
      service,
      ...(correlationId ? { correlationId } : {}),
      timestamp: new Date().toISOString(),
      // Last, so an explicit correlationId (code running outside a request) wins.
      ...meta,
    }),
  );
}

export interface ServiceLogger {
  info(message: string, meta?: Meta): void;
  warning(message: string, meta?: Meta): void;
  error(message: string, meta?: Meta): void;
}

/**
 * Module-scope logger, created once at cold start. Each line carries the current request's
 * correlation ID automatically (see runWithCorrelationId).
 */
export function createLogger(service: string): ServiceLogger {
  return {
    info: (message, meta) => write('INFO', message, service, meta),
    warning: (message, meta) => write('WARN', message, service, meta),
    error: (message, meta) => write('ERROR', message, service, meta),
  };
}

/**
 * End-to-end tracing. Each layer writes an entry and a finish line, so one
 * correlation ID shows the whole path in order. Finish lines add `outcome`
 * (ok | error) and `durationMs`. The error itself is logged once, by the web
 * layer.
 */
export type Layer = 'web' | 'orchestrator';

function started(logger: ServiceLogger, layer: Layer, step: string): number {
  logger.info(`${step} started`, { layer, step, phase: 'start' });
  return Date.now();
}

function finished(logger: ServiceLogger, layer: Layer, step: string, startedAt: number, error?: unknown): void {
  logger.info(`${step} finished`, {
    layer,
    step,
    phase: 'end',
    outcome: error === undefined ? 'ok' : 'error',
    durationMs: Date.now() - startedAt,
    ...(error === undefined ? {} : errorFields(error)),
  });
}

function errorFields(error: unknown): Meta {
  return { errorName: (error as Error)?.name, errorMessage: (error as Error)?.message };
}

/** Wraps an async function so each call writes an entry and a finish line. Stays an async function. */
export function traceAsync<A extends unknown[], R>(
  logger: ServiceLogger,
  layer: Layer,
  step: string,
  fn: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    const startedAt = started(logger, layer, step);
    try {
      const result = await fn(...args);
      finished(logger, layer, step, startedAt);
      return result;
    } catch (error) {
      finished(logger, layer, step, startedAt, error);
      throw error;
    }
  };
}

/**
 * The web layer's entry and finish lines for one request: "Request started"
 * (with `fields`, e.g. method and path) and "Request completed" (with the
 * duration and `summarize(result)`, e.g. the status; it may set
 * `outcome: 'error'` for a 5xx response).
 */
export async function traceRequest<T>(
  logger: ServiceLogger,
  fields: Meta,
  fn: () => Promise<T>,
  summarize: (result: T) => Meta = () => ({}),
): Promise<T> {
  logger.info('Request started', { layer: 'web', step: 'request', phase: 'start', ...fields });
  const startedAt = Date.now();
  try {
    const result = await fn();
    logger.info('Request completed', {
      layer: 'web',
      step: 'request',
      phase: 'end',
      outcome: 'ok',
      durationMs: Date.now() - startedAt,
      ...summarize(result),
    });
    return result;
  } catch (error) {
    logger.info('Request completed', {
      layer: 'web',
      step: 'request',
      phase: 'end',
      outcome: 'error',
      durationMs: Date.now() - startedAt,
      ...errorFields(error),
    });
    throw error;
  }
}

/** Shared by the web layer and the orchestrator. */
export const logger = createLogger('cognito-triggers');
