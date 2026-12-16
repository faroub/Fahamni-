import { createApp } from '../server.ts';
import { validateStartupEnvironment } from '../src/lib/envConfig.ts';
import { logger, resolveOrGenerateCorrelationId } from '../src/lib/logger.ts';

let expressAppPromise: Promise<any> | null = null;

type CreateAppResult = Awaited<ReturnType<typeof createApp>>;

async function getExpressApp(): Promise<CreateAppResult['app']> {
  if (!expressAppPromise) {
    try {
      const runtimeConfig = validateStartupEnvironment({ requireDistIndex: false });
      const { app } = await createApp({ mountFrontend: false, runtimeConfig });
      expressAppPromise = Promise.resolve(app);
      return app;
    } catch (err) {
      // Reset the warm instance to allow retry on next request
      expressAppPromise = null;

      // Log detailed error through structured logger (sanitized)
      const errData = {
        name: err instanceof Error ? err.name : 'Error',
        message: err instanceof Error ? err.message : String(err),
        // Do NOT log stack traces or any other potentially sensitive data
      };
      logger.error('serverless_initialization_failed', errData);

      throw err; // Re-throw for handler to provide sanitized response
    }
  }
  return expressAppPromise;
}

export default async function handler(req: any, res: any) {
  // Generate correlation ID before any operation
  const correlationId = resolveOrGenerateCorrelationId(req);

  try {
    const app = await getExpressApp();
    return app(req, res);
  } catch (err: any) {
    // Sanitized response - never expose internal error details
    res.status(500).json({
      error: 'Service temporarily unavailable.',
      code: 'SERVICE_UNAVAILABLE',
      correlationId,
    });
  }
}
