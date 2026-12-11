import { createApp } from '../server.ts';
import { validateStartupEnvironment } from '../src/lib/envConfig.ts';

let expressAppPromise: Promise<any> | null = null;

async function getExpressApp() {
  if (!expressAppPromise) {
    const runtimeConfig = validateStartupEnvironment({ requireDistIndex: false });
    expressAppPromise = createApp({ mountFrontend: false, runtimeConfig }).then((res) => res.app);
  }
  return expressAppPromise;
}

export default async function handler(req: any, res: any) {
  try {
    const app = await getExpressApp();
    return app(req, res);
  } catch (err: any) {
    console.error('[vercel-serverless] Failed to initialize Express app:', err);
    res.status(500).json({
      error: 'Server initialization error on Vercel serverless.',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}
