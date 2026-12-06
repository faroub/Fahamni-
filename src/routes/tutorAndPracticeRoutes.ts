import type express from 'express';
import type { RouteDependencies } from './aiRouteHelpers.ts';
import { registerTutorRoutes } from './tutorRoutes.ts';
import { registerPracticeRoutes } from './practiceRoutes.ts';

export function registerTutorAndPracticeRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  registerTutorRoutes(app, deps);
  registerPracticeRoutes(app, deps);
}
