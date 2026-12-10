import { createApp } from '../server.ts';

let expressAppPromise: Promise<any> | null = null;

async function getExpressApp() {
  if (!expressAppPromise) {
    expressAppPromise = createApp({ mountFrontend: false }).then((res) => res.app);
  }
  return expressAppPromise;
}

export default async function handler(req: any, res: any) {
  try {
    const app = await getExpressApp();
    return app(req, res);
  } catch (err) {
    console.error('[vercel-serverless] Failed to initialize Express app:', err);
    res.status(500).json({ error: 'Server initialization error on Vercel serverless.' });
  }
}
