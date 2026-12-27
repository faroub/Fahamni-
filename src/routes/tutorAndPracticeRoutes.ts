import type express from 'express';
import type { GoogleGenAI } from '@google/genai';
import type { appendConversationExchange } from '../db/tutor.ts';
import { registerTutorConversationRoutes } from './tutorConversationRoutes.ts';
import { registerTutorSolveRoutes } from './tutorSolveRoutes.ts';
import { registerTutorArtifactRoutes } from './tutorArtifactRoutes.ts';
import { registerTutorPdfAndAttachmentRoutes } from './tutorPdfAndAttachmentRoutes.ts';
import { registerPracticeExerciseRoutes } from './practiceExerciseRoutes.ts';
import { registerMockExamSessionRoutes } from './mockExamSessionRoutes.ts';

import type { GeminiModelsClient } from './aiRouteHelpers.ts';

export interface RouteDependencies {
  requireAuth: express.RequestHandler;
  requireAdmin: express.RequestHandler;
  resolveAiClient: () => GeminiModelsClient;
}

/**
 * Public (client-facing) representation of a persisted AI message, mirroring the
 * `DbMessage` shape consumed by the AI Tutor view.
 */
export type PublicTutorMessage = NonNullable<
  Awaited<ReturnType<typeof appendConversationExchange>>
>['userMessage'];

export type PersistedTutorExchange = {
  conversationId: number;
  userMessageId: number;
  assistantMessageId: number;
  conversationTitle: string;
  messageCount: number;
  userMessage?: PublicTutorMessage;
  assistantMessage?: PublicTutorMessage;
};

export function registerTutorAndPracticeRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  registerTutorConversationRoutes(app, deps);
  registerTutorSolveRoutes(app, deps);
  registerTutorArtifactRoutes(app, deps);
  registerTutorPdfAndAttachmentRoutes(app, deps);
  registerPracticeExerciseRoutes(app, deps);
  registerMockExamSessionRoutes(app, deps);
}
