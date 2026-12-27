import type express from 'express';
import {
  createConversation,
  deleteConversation,
  getDailyAiUsage,
  getConversationWithMessages,
  listUserConversations,
  setMessageFeedback,
  updateConversation,
} from '../db/tutor.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { handleApiRouteError } from './routeErrorHandler.ts';
import {
  createConversationSchema,
  feedbackSchema,
  updateConversationSchema,
} from './apiSchemas.ts';

export function registerTutorConversationRoutes(
  app: express.Express,
  deps: { requireAuth: express.RequestHandler }
): void {
  const { requireAuth } = deps;

  app.get('/api/tutor/usage', requireAuth, async (req: AuthRequest, res) => {
    try {
      const usage = await getDailyAiUsage(req.account!);
      return res.json({ usage });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to fetch AI usage.');
    }
  });

  app.get('/api/tutor/conversations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const savedOnly = req.query.savedOnly === 'true';
      const subject = typeof req.query.subject === 'string' ? req.query.subject : undefined;
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const limit =
        rawLimit !== undefined && Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
      const cursorUpdatedAt =
        typeof req.query.cursorUpdatedAt === 'string' && req.query.cursorUpdatedAt.trim()
          ? req.query.cursorUpdatedAt.trim()
          : undefined;
      const rawCursorId =
        typeof req.query.cursorId === 'string' ? Number(req.query.cursorId) : undefined;
      const cursorId =
        rawCursorId !== undefined && Number.isInteger(rawCursorId) && rawCursorId > 0
          ? rawCursorId
          : undefined;

      const [page, usage] = await Promise.all([
        listUserConversations(req.account!.uid, {
          savedOnly,
          subject,
          limit,
          cursorUpdatedAt,
          cursorId,
        }),
        getDailyAiUsage(req.account!),
      ]);
      return res.json({
        conversations: page.conversations,
        pagination: page.pagination,
        usage,
      });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to load conversations.');
    }
  });

  app.post('/api/tutor/conversations', requireAuth, async (req: AuthRequest, res) => {
    const parsed = createConversationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid conversation parameters.',
      });
    }

    try {
      const shortName = req.account!.fullName.split(' ')[0] || '';
      const result = await createConversation(req.account!.uid, {
        ...parsed.data,
        dialect: parsed.data.dialect ?? req.account!.preferredLang,
        studentShortName: shortName,
      });
      return res.status(201).json(result);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create conversation.');
    }
  });

  app.get('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }

    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
    const limit =
      rawLimit !== undefined && Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
    const rawBefore =
      typeof req.query.beforeMessageId === 'string'
        ? Number(req.query.beforeMessageId)
        : undefined;
    const beforeMessageId =
      rawBefore !== undefined && Number.isInteger(rawBefore) && rawBefore > 0
        ? rawBefore
        : undefined;

    try {
      const data = await getConversationWithMessages(req.account!.uid, convId, {
        limit,
        beforeMessageId,
      });
      if (!data) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      return res.json(data);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to load conversation.');
    }
  });

  app.patch('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }

    const parsed = updateConversationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid update fields.',
      });
    }

    try {
      const updated = await updateConversation(req.account!.uid, convId, parsed.data);
      if (!updated) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      return res.json({ conversation: updated });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to update conversation.');
    }
  });

  app.delete('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }

    try {
      const deleted = await deleteConversation(req.account!.uid, convId);
      if (!deleted) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      return res.json({ deleted: true, id: convId });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to delete conversation.');
    }
  });

  app.post(
    '/api/tutor/messages/:messageId/feedback',
    requireAuth,
    async (req: AuthRequest, res) => {
      const messageId = Number(req.params.messageId);
      if (!Number.isInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: 'Invalid message ID.' });
      }

      const parsed = feedbackSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid feedback rating.' });
      }

      try {
        const updated = await setMessageFeedback(req.account!.uid, messageId, parsed.data.rating);
        if (!updated) {
          return res.status(404).json({ error: 'Message not found.' });
        }
        return res.json({ message: updated });
      } catch (error) {
        return handleApiRouteError(res, req, error, 'Unable to record feedback.');
      }
    }
  );
}
