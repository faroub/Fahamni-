import type express from 'express';
import { applyPdfSecurityHeaders, sanitizePdfFilename } from '../db/documents.ts';
import { getConversationForPdfExport } from '../db/tutor.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { generateTutorConversationPdfBuffer } from '../services/tutorPdfExportService.ts';
import { handleApiRouteError } from './routeErrorHandler.ts';

export function registerTutorPdfAndAttachmentRoutes(
  app: express.Express,
  deps: { requireAuth: express.RequestHandler }
): void {
  const { requireAuth } = deps;

  app.get(
    '/api/tutor/conversations/:id/export-pdf',
    requireAuth,
    async (req: AuthRequest, res) => {
      const convId = Number(req.params.id);
      if (!Number.isInteger(convId) || convId <= 0) {
        return res.status(400).json({ error: 'Invalid conversation ID.' });
      }

      try {
        const data = await getConversationForPdfExport(req.account!.uid, convId);
        if (!data) {
          return res.status(404).json({ error: 'Conversation not found.' });
        }

        const pdfBuffer = await generateTutorConversationPdfBuffer({
          account: req.account!,
          conversation: data.conversation,
          messages: data.messages,
        });

        const downloadName = sanitizePdfFilename(
          `fahamni-tutor-${data.conversation.subjectName}-${data.conversation.title}`
        );

        applyPdfSecurityHeaders(res, {
          disposition: 'attachment',
          filename: downloadName,
          contentLength: pdfBuffer.length,
          cacheMode: 'no-store',
        });
        return res.send(pdfBuffer);
      } catch (error) {
        return handleApiRouteError(
          res,
          req,
          error,
          'Unable to export conversation as PDF.'
        );
      }
    }
  );
}
