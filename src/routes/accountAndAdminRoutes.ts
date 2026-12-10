import type express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../lib/logger.ts';
import { sanitizeActivePdfBuffer } from '../../scripts/scrape-algeria-bac-exams.ts';
import {
  createBranchByAdmin,
  createCourseByAdmin,
  createExamByAdmin,
  createExerciseByAdmin,
  createLessonByAdmin,
  createSubjectByAdmin,
  createUniversityByAdmin,
  getAdminAnalyticsOverview,
  listAdminContentCatalog,
  updateExamStatusByAdmin,
  updateStudentAccountByAdmin,
} from '../db/admin.ts';
import {
  applyPdfSecurityHeaders,
  deleteDocumentForAdmin,
  DocumentStorageError,
  generateOfficialExamPdfBuffer,
  getDocumentStreamForUser,
  getExamForPdfStream,
  incrementExamDownloadCount,
  listDocumentsForAdmin,
  reconcileOrphanedDocumentFiles,
  sanitizePdfFilename,
  uploadAndLinkExamPdf,
} from '../db/documents.ts';
import {
  bootstrapFirstAdministrator,
  completeStudentOnboarding,
  getAdminBootstrapStatus,
  IdentityError,
  recordAuditLog,
  updateStudentProfileData,
} from '../db/users.ts';
import {
  type AuthRequest,
  requireAdmin,
  requireSensitiveAdminAction,
} from '../middleware/auth.ts';
import {
  getAdminAiQuotaOverride,
  upsertAdminAiQuotaOverride,
} from '../services/aiQuotaService.ts';
import {
  AdminBootstrapRateLimitError,
  enforceAdminBootstrapRateLimits,
  extractClientIp,
} from '../services/aiSecurityService.ts';
import {
  ArchiveSyncError,
  syncExamArchiveFromManifest,
} from '../services/examArchiveSyncService.ts';
import { broadcastDailyGoalUpdate } from '../services/studyGoalService.ts';
import { handleApiRouteError } from './routeErrorHandler.ts';
import {
  handleAiRouteError,
  type RouteDependencies,
  setAiRateLimitHeaders,
} from './aiRouteHelpers.ts';
import {
  adminAiQuotaOverrideSchema,
  adminBootstrapSchema,
  adminCreateBranchSchema,
  adminCreateCourseSchema,
  adminCreateExamSchema,
  adminCreateExerciseSchema,
  adminCreateLessonSchema,
  adminCreateSubjectSchema,
  adminCreateUniversitySchema,
  adminPatchExamSchema,
  adminSyncExamArchiveSchema,
  adminPdfUploadSchema,
  adminUserPatchSchema,
  detectPrivilegedProfileFields,
  onboardingSchema,
  profileUpdateSchema,
} from './apiSchemas.ts';

export function registerAccountAndBootstrapRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth'>
): void {
  const { requireAuth } = deps;

  app.get('/api/me', requireAuth, (req: AuthRequest, res) => {
    return res.json({ account: req.account });
  });

  app.put('/api/me/onboarding', requireAuth, async (req: AuthRequest, res) => {
    const privilegedAttempt = detectPrivilegedProfileFields(req.body);
    if (privilegedAttempt.length > 0) {
      void recordAuditLog({
        actorUid: req.account!.uid,
        action: 'PRIVILEGE_ESCALATION_ATTEMPT',
        entityType: 'profile',
        entityId: req.account!.uid,
        metadata: {
          endpoint: '/api/me/onboarding',
          attemptedFields: privilegedAttempt,
        },
      });
      return res.status(403).json({
        error: 'Protected account privileges cannot be modified through onboarding.',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      });
    }

    const parsed = onboardingSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid onboarding details.',
      });
    }

    try {
      const updated = await completeStudentOnboarding(req.account!.uid, parsed.data);
      return res.json({ account: updated });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to save onboarding.');
    }
  });

  app.put('/api/me/profile', requireAuth, async (req: AuthRequest, res) => {
    const privilegedAttempt = detectPrivilegedProfileFields(req.body);
    if (privilegedAttempt.length > 0) {
      void recordAuditLog({
        actorUid: req.account!.uid,
        action: 'PRIVILEGE_ESCALATION_ATTEMPT',
        entityType: 'profile',
        entityId: req.account!.uid,
        metadata: {
          endpoint: '/api/me/profile',
          attemptedFields: privilegedAttempt,
        },
      });
      return res.status(403).json({
        error: 'Protected account fields cannot be modified through profile settings.',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      });
    }

    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid profile fields.',
      });
    }

    try {
      const updated = await updateStudentProfileData(req.account!.uid, parsed.data);
      if (parsed.data.dailyGoalMinutes !== undefined) {
        void broadcastDailyGoalUpdate(req.account!.uid);
      }
      return res.json({ account: updated });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to update profile.');
    }
  });

  // Explicit, auditable one-time first-administrator bootstrap endpoints (fail-closed)
  app.get('/api/admin/bootstrap/status', requireAuth, async (req: AuthRequest, res) => {
    try {
      const status = await getAdminBootstrapStatus();
      return res.json(status);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to check administrator bootstrap status.'
      );
    }
  });

  app.post('/api/admin/bootstrap', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rl = await enforceAdminBootstrapRateLimits({
        uid: req.account!.uid,
        ip: extractClientIp(req),
      });
      setAiRateLimitHeaders(res, rl);
    } catch (error) {
      if (error instanceof AdminBootstrapRateLimitError) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds ?? 300));
        res.setHeader('X-RateLimit-Limit', String(error.limit));
        res.setHeader('X-RateLimit-Remaining', '0');
        res.setHeader('X-RateLimit-Reset', error.resetsAtIso);
        return res.status(429).json({
          error: error.message,
          code: error.code,
          scope: error.scope,
          retryAfterSeconds: error.retryAfterSeconds ?? 300,
          resetsAtIso: error.resetsAtIso,
        });
      }
      throw error;
    }

    const headerToken =
      typeof req.headers['x-admin-bootstrap-token'] === 'string'
        ? req.headers['x-admin-bootstrap-token'].trim()
        : '';
    const rawToken =
      headerToken ||
      (typeof req.body?.bootstrapToken === 'string' ? req.body.bootstrapToken.trim() : '');

    const parsed = adminBootstrapSchema.safeParse({ bootstrapToken: rawToken });
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Bootstrap token is required.',
        code: 'BOOTSTRAP_TOKEN_REQUIRED',
      });
    }

    try {
      const account = await bootstrapFirstAdministrator({
        actorUid: req.account!.uid,
        actorEmail: req.account!.email,
        emailVerified: req.user?.email_verified === true,
        bootstrapToken: parsed.data.bootstrapToken,
      });
      return res.status(200).json({ account, bootstrapped: true });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to complete administrator bootstrap.'
      );
    }
  });
}

export function registerAdminAndDocumentRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'optionalAuth'>
): void {
  const { requireAuth, optionalAuth } = deps;

  const pipeConfinedPdfStream = (
    res: express.Response,
    streamFactory: () => NodeJS.ReadableStream
  ) => {
    const stream = streamFactory();
    let clientClosed = false;

    const handleClose = () => {
      clientClosed = true;
      if (
        !res.writableEnded &&
        'destroy' in stream &&
        typeof (stream as { destroy?: () => void }).destroy === 'function'
      ) {
        (stream as { destroy: () => void }).destroy();
      }
    };

    res.on('close', handleClose);

    stream.on('error', (err) => {
      res.off('close', handleClose);
      if (clientClosed) return;
      logger.error('pdf_stream_error', { error: err });
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to stream PDF document.' });
      } else {
        res.destroy(err instanceof Error ? err : undefined);
      }
    });

    stream.on('end', () => {
      res.off('close', handleClose);
    });

    stream.pipe(res);
  };

  app.get('/api/exams/:examKey/pdf', requireAuth, async (req: AuthRequest, res) => {
    try {
      const examKey = String(req.params.examKey || '').trim();
      if (!examKey || examKey.length > 120) {
        return res.status(400).json({ error: 'Invalid exam identifier.' });
      }

      const rawKind = typeof req.query.kind === 'string' ? req.query.kind : 'exam';
      const kind: 'exam' | 'official_solution' | 'ai_solution' =
        rawKind === 'official_solution' || rawKind === 'ai_solution' ? rawKind : 'exam';
      const isDownload = req.query.download === '1' || req.query.download === 'true';

      const detail = await getExamForPdfStream(examKey);
      if (!detail) {
        return res.status(404).json({ error: 'Exam not found.' });
      }

      if (detail.exam.publicationStatus !== 'PUBLISHED' && req.account!.role !== 'ADMIN') {
        return res.status(403).json({ error: 'This exam is not published.' });
      }

      let linkedDocId: number | null = null;
      if (kind === 'exam') {
        linkedDocId = detail.exam.originalDocumentId ?? null;
      } else if (kind === 'official_solution') {
        const officialSol = detail.solutions.find(
          (s) => s.isOfficial || s.solutionType === 'OFFICIAL_MINISTRY'
        );
        linkedDocId = officialSol?.solutionDocumentId ?? null;
      } else {
        const aiSol = detail.solutions.find(
          (s) => !s.isOfficial || s.solutionType === 'AI_GENERATED'
        );
        linkedDocId = aiSol?.solutionDocumentId ?? null;
      }

      if (linkedDocId) {
        const storedStream = await getDocumentStreamForUser(linkedDocId, req.account!);
        if (storedStream) {
          if (isDownload) {
            await incrementExamDownloadCount(detail.exam.id);
          }

          applyPdfSecurityHeaders(res, {
            disposition: isDownload ? 'attachment' : 'inline',
            filename: storedStream.doc.originalFilename,
            contentLength: storedStream.sizeBytes,
            cacheMode: 'no-store',
            pdfSource: 'uploaded',
          });
          return pipeConfinedPdfStream(res, storedStream.createReadStream);
        }
      }

      // Fallback: If physical PDF was missing in storage/documents, check exam_doc archive directly
      const manifestPath = path.resolve(process.cwd(), 'exam_doc', 'manifest.json');
      if (fs.existsSync(manifestPath)) {
        try {
          const rawManifest = fs.readFileSync(manifestPath, 'utf8');
          const manifest = JSON.parse(rawManifest) as {
            exams?: Array<{ slug: string; examPdfPath?: string; solutionPdfPath?: string }>;
          };
          const manifestItem = (manifest.exams || []).find((x) => x.slug === detail.exam.slug);
          const relPdfPath =
            kind === 'official_solution'
              ? manifestItem?.solutionPdfPath
              : manifestItem?.examPdfPath;

          if (relPdfPath) {
            const diskPdfPath = path.resolve(process.cwd(), 'exam_doc', relPdfPath);
            if (fs.existsSync(diskPdfPath)) {
              const diskBuf = fs.readFileSync(diskPdfPath);
              if (diskBuf.length > 500) {
                const cleanBuffer = sanitizeActivePdfBuffer(diskBuf);
                const filename = path.basename(relPdfPath);

                void uploadAndLinkExamPdf({
                  examId: detail.exam.id,
                  target: kind === 'official_solution' ? 'OFFICIAL_SOLUTION' : 'ORIGINAL_EXAM',
                  fileBase64: cleanBuffer.toString('base64'),
                  originalFilename: filename,
                  actorUid: req.account!.uid,
                  visibility: 'PUBLIC',
                });

                if (isDownload) {
                  await incrementExamDownloadCount(detail.exam.id);
                }

                applyPdfSecurityHeaders(res, {
                  disposition: isDownload ? 'attachment' : 'inline',
                  filename,
                  contentLength: cleanBuffer.length,
                  cacheMode: 'no-store',
                  pdfSource: 'uploaded',
                });
                return res.send(cleanBuffer);
              }
            }
          }
        } catch (manifestErr) {
          logger.warn('exam_doc_fallback_failed', { slug: detail.exam.slug, error: manifestErr });
        }
      }

      const pdfBuffer = generateOfficialExamPdfBuffer(detail, kind);
      const downloadFilename = sanitizePdfFilename(`${detail.exam.slug}-${kind}.pdf`);

      if (isDownload) {
        await incrementExamDownloadCount(detail.exam.id);
      }

      applyPdfSecurityHeaders(res, {
        disposition: isDownload ? 'attachment' : 'inline',
        filename: downloadFilename,
        contentLength: pdfBuffer.length,
        cacheMode: 'no-store',
        pdfSource: 'generated',
      });
      return res.send(pdfBuffer);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to stream exam PDF.');
    }
  });

  app.get('/api/documents/:docId', optionalAuth, async (req: AuthRequest, res) => {
    const docId = Number(req.params.docId);
    if (!Number.isInteger(docId) || docId <= 0) {
      return res.status(400).json({ error: 'Invalid document ID.' });
    }

    try {
      const result = await getDocumentStreamForUser(docId, req.account ?? null);
      if (!result) {
        return res.status(404).json({ error: 'Document not found.' });
      }

      const isDownload = req.query.download === '1' || req.query.download === 'true';

      applyPdfSecurityHeaders(res, {
        disposition: isDownload ? 'attachment' : 'inline',
        filename: result.doc.originalFilename,
        contentLength: result.sizeBytes,
        cacheMode: result.cacheMode,
      });
      return pipeConfinedPdfStream(res, result.createReadStream);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to retrieve document.');
    }
  });

  app.post(
    '/api/admin/exams/:examId/upload-pdf',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPLOAD_EXAM_PDF'),
    async (req: AuthRequest, res) => {
      const examId = Number(req.params.examId);
      if (!Number.isInteger(examId) || examId <= 0) {
        return res.status(400).json({ error: 'Invalid exam ID.' });
      }

      const parsed = adminPdfUploadSchema.safeParse(req.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const isTooBig =
          firstIssue?.code === 'too_big' && firstIssue.path?.includes('fileBase64');
        return res.status(isTooBig ? 413 : 400).json({
          error: firstIssue?.message || 'Invalid PDF upload payload.',
        });
      }

      try {
        const headerIdempotencyKey =
          typeof req.headers['idempotency-key'] === 'string'
            ? req.headers['idempotency-key']
            : null;
        const { document: doc, link, idempotentReplay } = await uploadAndLinkExamPdf({
          examId,
          target: parsed.data.target,
          fileBase64: parsed.data.fileBase64,
          originalFilename: parsed.data.filename,
          actorUid: req.account!.uid,
          visibility: parsed.data.visibility,
          idempotencyKey: headerIdempotencyKey,
        });

        return res.status(idempotentReplay ? 200 : 201).json({
          document: {
            id: doc.id,
            originalFilename: doc.originalFilename,
            sizeBytes: doc.sizeBytes,
            sha256Prefix: doc.sha256Checksum.slice(0, 12),
            visibility: doc.visibility,
            createdAt: doc.createdAt,
          },
          link,
          idempotentReplay,
        });
      } catch (error) {
        if (
          error instanceof DocumentStorageError &&
          (error.statusCode === 400 || error.statusCode === 413)
        ) {
          void recordAuditLog({
            actorUid: req.account!.uid,
            action: 'ADMIN_UPLOAD_PDF_REJECTED',
            entityType: 'exam_document',
            entityId: String(examId),
            metadata: {
              code: error.code,
              reason: error.message,
              filename: sanitizePdfFilename(parsed.data.filename),
            },
          });
        }
        return handleApiRouteError(res, req, error, 'Failed to upload PDF.');
      }
    }
  );

  app.get('/api/admin/documents', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const data = await listDocumentsForAdmin();
      return res.json(data);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to load admin documents.');
    }
  });

  app.post(
    '/api/admin/documents/reconcile',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_RECONCILE_DOCUMENTS'),
    async (req: AuthRequest, res) => {
      try {
        const result = await reconcileOrphanedDocumentFiles({
          gracePeriodMs: 0,
          actorUid: req.account!.uid,
        });
        return res.json(result);
      } catch (error) {
        return handleApiRouteError(res, req, error, 'Unable to reconcile document storage.');
      }
    }
  );

  app.delete(
    '/api/admin/documents/:docId',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_DELETE_DOCUMENT'),
    async (req: AuthRequest, res) => {
      const docId = Number(req.params.docId);
      if (!Number.isInteger(docId) || docId <= 0) {
        return res.status(400).json({ error: 'Invalid document ID.' });
      }

      try {
        const deleted = await deleteDocumentForAdmin(docId, req.account!.uid);
        if (!deleted) {
          return res.status(404).json({ error: 'Document not found.' });
        }
        return res.json({ deleted: true, docId });
      } catch (error) {
        return handleApiRouteError(res, req, error, 'Failed to delete document.');
      }
    }
  );

  app.get('/api/admin/overview', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const overview = await getAdminAnalyticsOverview();
      return res.json(overview);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to load administrator overview.'
      );
    }
  });

  app.patch(
    '/api/admin/users/:uid',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPDATE_USER_ACCOUNT'),
    async (req: AuthRequest, res) => {
      const targetUid = String(req.params.uid || '').trim();
      if (!targetUid || targetUid.length > 128) {
        return res.status(400).json({ error: 'Invalid user uid.' });
      }
      const parsed = adminUserPatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid user update payload.',
        });
      }
      try {
        const result = await updateStudentAccountByAdmin({
          actorUid: req.account!.uid,
          targetUid,
          role: parsed.data.role,
          isActive: parsed.data.isActive,
          planTier: parsed.data.planTier,
          reason: parsed.data.reason,
        });
        if (!result) return res.status(404).json({ error: 'User not found.' });
        return res.json(result);
      } catch (err) {
        return handleApiRouteError(res, req, err, 'Unable to update user.');
      }
    }
  );

  app.get(
    '/api/admin/users/:uid/ai-quota-override',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      const targetUid = String(req.params.uid || '').trim();
      if (!targetUid || targetUid.length > 128) {
        return res.status(400).json({ error: 'Invalid user uid.' });
      }
      try {
        const result = await getAdminAiQuotaOverride(targetUid);
        return res.json(result);
      } catch (err) {
        return handleApiRouteError(res, req, err, 'Unable to load AI quota override.');
      }
    }
  );

  app.put(
    '/api/admin/users/:uid/ai-quota-override',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPDATE_AI_QUOTA_OVERRIDE'),
    async (req: AuthRequest, res) => {
      const targetUid = String(req.params.uid || '').trim();
      if (!targetUid || targetUid.length > 128) {
        return res.status(400).json({ error: 'Invalid user uid.' });
      }
      const parsed = adminAiQuotaOverrideSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid AI quota override payload.',
        });
      }
      try {
        const result = await upsertAdminAiQuotaOverride({
          actorUid: req.account!.uid,
          targetUid,
          overrideDailyLimit: parsed.data.overrideDailyLimit ?? null,
          isUnlimited: parsed.data.isUnlimited,
          reason: parsed.data.reason,
          expiresAt: parsed.data.expiresAtIso ? new Date(parsed.data.expiresAtIso) : null,
        });
        return res.json(result);
      } catch (err) {
        return handleApiRouteError(res, req, err, 'Unable to update AI quota override.');
      }
    }
  );

  app.get('/api/admin/content', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const catalog = await listAdminContentCatalog();
      return res.json(catalog);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to load content catalog.');
    }
  });

  app.post('/api/admin/exams', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateExamSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid exam payload.',
      });
    }
    try {
      const created = await createExamByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ exam: created });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create exam.');
    }
  });

  app.patch(
    '/api/admin/exams/:examId',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      const examId = Number(req.params.examId);
      if (!Number.isInteger(examId) || examId <= 0) {
        return res.status(400).json({ error: 'Invalid exam id.' });
      }
      const parsed = adminPatchExamSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid exam update payload.',
        });
      }
      try {
        const updated = await updateExamStatusByAdmin({
          actorUid: req.account!.uid,
          examId,
          ...parsed.data,
        });
        if (!updated) return res.status(404).json({ error: 'Exam not found.' });
        return res.json({ exam: updated });
      } catch (error) {
        return handleApiRouteError(res, req, error, 'Unable to update exam.');
      }
    }
  );

  app.post(
    '/api/admin/exams/sync-manifest',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_SYNC_EXAM_ARCHIVE'),
    async (req: AuthRequest, res) => {
      const parsed = adminSyncExamArchiveSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid archive sync payload.',
          code: 'INVALID_SYNC_PAYLOAD',
        });
      }

      try {
        const result = await syncExamArchiveFromManifest({
          actorUid: req.account!.uid,
          manifestUrl: parsed.data.manifestUrl,
          manifestText: parsed.data.manifestText,
          format: parsed.data.format,
          dryRun: parsed.data.dryRun,
        });
        return res.status(200).json(result);
      } catch (error) {
        return handleApiRouteError(res, req, error, {
          fallbackMessage: 'Unable to synchronize exam archive.',
          fallbackCode: 'ARCHIVE_SYNC_FAILED',
        });
      }
    }
  );

  app.post('/api/admin/courses', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateCourseSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid course payload.',
      });
    }
    try {
      const created = await createCourseByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ course: created });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create course.');
    }
  });

  app.post('/api/admin/lessons', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateLessonSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid lesson payload.',
      });
    }
    try {
      const created = await createLessonByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ lesson: created });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create lesson.');
    }
  });

  app.post('/api/admin/exercises', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateExerciseSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid exercise payload.',
      });
    }
    try {
      const created = await createExerciseByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ exercise: created });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create exercise.');
    }
  });

  app.post('/api/admin/subjects', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateSubjectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid subject payload.',
      });
    }
    try {
      const created = await createSubjectByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ subject: created });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create subject.');
    }
  });

  app.post('/api/admin/branches', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateBranchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid branch payload.',
      });
    }
    try {
      const created = await createBranchByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ branch: created });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create branch.');
    }
  });

  app.post('/api/admin/universities', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateUniversitySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid university payload.',
      });
    }
    try {
      const created = await createUniversityByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ university: created });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create university.');
    }
  });
}
