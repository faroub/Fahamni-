import path from 'path';
import { and, asc, count, desc, eq, lt, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import { aiConversations, aiMessages, auditLogs } from './schema.ts';
import { HydratedUserAccount } from './users.ts';
import {
  AiQuotaExceededError,
  DailyAiUsage,
  getCentralizedDailyAiUsage,
} from '../services/aiQuotaService.ts';

export type { DailyAiUsage };

// ============================================================================
// LIMITS & PAGINATION CONSTANTS
// ============================================================================

export const MAX_CONVERSATIONS_PER_USER = 100;
export const MAX_MESSAGES_PER_CONVERSATION = 200;
export const MAX_USER_MESSAGE_CHARS = 4_000;
export const MAX_ASSISTANT_CONTENT_CHARS = 12_000;
export const MAX_STRUCTURED_JSON_BYTES = 65_536;
export const MAX_CONVERSATION_TITLE_CHARS = 120;
export const MAX_SUBJECT_NAME_CHARS = 80;
export const MAX_ATTACHMENT_FILENAME_CHARS = 80;

export const DEFAULT_CONVERSATIONS_PAGE_SIZE = 20;
export const MAX_CONVERSATIONS_PAGE_SIZE = 50;
export const DEFAULT_MESSAGES_PAGE_SIZE = 40;
export const MAX_MESSAGES_PAGE_SIZE = 100;
export const RECENT_CONTEXT_MESSAGE_LIMIT = 6;

const ALLOWED_STORED_ATTACHMENT_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

// ============================================================================
// TYPED PERSISTENCE ERRORS
// ============================================================================

export class TutorPersistenceError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'TutorPersistenceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

// ============================================================================
// ATTACHMENT METADATA PRIVACY & SANITIZATION
// ============================================================================

export function sanitizeStoredAttachmentMetadata(
  rawName?: string | null,
  rawMimeType?: string | null
): {
  attachmentName: string | null;
  attachmentMimeType: string | null;
} {
  if (!rawName && !rawMimeType) {
    return { attachmentName: null, attachmentMimeType: null };
  }

  let normalizedMime = rawMimeType?.trim().toLowerCase().split(';')[0]?.trim() || null;
  if (normalizedMime === 'image/jpg') {
    normalizedMime = 'image/jpeg';
  }
  if (!normalizedMime || !ALLOWED_STORED_ATTACHMENT_MIMES.has(normalizedMime)) {
    return { attachmentName: null, attachmentMimeType: null };
  }

  const fallbackName =
    normalizedMime === 'application/pdf' ? 'document.pdf' : 'exercise-image.jpg';

  if (!rawName || typeof rawName !== 'string') {
    return { attachmentName: fallbackName, attachmentMimeType: normalizedMime };
  }

  const rawTrimmed = rawName.trim();
  if (
    !rawTrimmed ||
    /^data:[a-z0-9.+/-]+;base64,/i.test(rawTrimmed) ||
    rawTrimmed.toLowerCase().startsWith('data:') ||
    /^[A-Za-z0-9+/=]{48,}$/.test(rawTrimmed)
  ) {
    return { attachmentName: fallbackName, attachmentMimeType: normalizedMime };
  }

  // Strip directory paths (Windows + POSIX), control chars, invisible bidi chars,
  // embedded email addresses, and long digit sequences (e.g. phone/ID numbers).
  const normalizedSlashes = rawTrimmed.replace(/\\/g, '/');
  const base = path.posix.basename(normalizedSlashes);
  const cleaned = base
    .replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'redacted')
    .replace(/(?<!\d)\d{9,}(?!\d)/g, 'redacted')
    .replace(/\.\.+/g, '.')
    .replace(/[^\p{L}\p{N}._() -]/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ATTACHMENT_FILENAME_CHARS);

  // Guard against encoded payloads surviving basename extraction
  const looksLikeEncodedBlob =
    cleaned.toLowerCase().startsWith('data_') ||
    /;?base64[,_]/i.test(cleaned) ||
    /^[A-Za-z0-9+/=]{48,}$/.test(cleaned);

  return {
    attachmentName: !cleaned || looksLikeEncodedBlob ? fallbackName : cleaned,
    attachmentMimeType: normalizedMime,
  };
}

function buildSafeLastMessagePreview(
  userText: string,
  safeAttachmentName: string | null
): string {
  const scrubbed = userText
    .replace(/data:[A-Za-z0-9/+.-]+;base64,[A-Za-z0-9+/=\s]+/gi, '[attachment]')
    .replace(/[A-Za-z0-9+/]{80,}={0,2}/g, '[encoded]')
    .replace(/\s+/g, ' ')
    .trim();

  if (scrubbed.length > 0) {
    return scrubbed.slice(0, 120);
  }
  if (safeAttachmentName) {
    return `[Pièce jointe: ${safeAttachmentName}]`.slice(0, 120);
  }
  return 'Question IA';
}

function toPublicMessageRow(row: typeof aiMessages.$inferSelect) {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    structuredJson: row.structuredJson,
    attachmentName: row.attachmentName,
    attachmentMimeType: row.attachmentMimeType,
    isAiGenerated: row.isAiGenerated,
    tokenEstimate: row.tokenEstimate,
    feedbackRating: row.feedbackRating,
    createdAt: row.createdAt,
  };
}

async function auditUnauthorizedConversationAccess(params: {
  actorUid: string;
  operation: string;
  conversationId?: number;
  messageId?: number;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorUid: params.actorUid,
      action: 'UNAUTHORIZED_CONVERSATION_ACCESS',
      entityType: params.messageId ? 'ai_message' : 'ai_conversation',
      entityId: String(params.messageId ?? params.conversationId ?? 'unknown'),
      metadata: {
        operation: params.operation,
        conversationId: params.conversationId ?? null,
        messageId: params.messageId ?? null,
      },
    });
  } catch (err) {
    logger.error('audit_log_error', { action: 'CONVERSATION_ACCESS_DENIED', error: err });
  }
}

// ============================================================================
// AI USAGE QUOTA WRAPPERS
// ============================================================================

export async function getDailyAiUsage(account: HydratedUserAccount): Promise<DailyAiUsage> {
  try {
    return await getCentralizedDailyAiUsage(account.uid);
  } catch (error) {
    logger.error('db_error', { operation: 'getDailyAiUsage', error });
    throw new Error('Unable to check AI usage quota.', { cause: error });
  }
}

export async function assertAiQuotaAvailable(account: HydratedUserAccount): Promise<DailyAiUsage> {
  const usage = await getCentralizedDailyAiUsage(account.uid);
  if (!usage.isUnlimited && usage.remaining <= 0) {
    throw new AiQuotaExceededError(usage);
  }
  return usage;
}

// ============================================================================
// PAGINATED CONVERSATION LISTING (INDEX-BACKED KEYSET PAGINATION)
// ============================================================================

export interface ListConversationsOptions {
  savedOnly?: boolean;
  subject?: string;
  limit?: number;
  cursorUpdatedAt?: string | Date | null;
  cursorId?: number | null;
}

export interface PaginatedConversationsResult {
  conversations: Array<typeof aiConversations.$inferSelect>;
  pagination: {
    limit: number;
    hasMore: boolean;
    nextCursor: { updatedAt: string; id: number } | null;
    totalCount: number;
  };
}

export async function listUserConversations(
  uid: string,
  options?: ListConversationsOptions
): Promise<PaginatedConversationsResult> {
  try {
    const safeLimit = Math.max(
      1,
      Math.min(
        MAX_CONVERSATIONS_PAGE_SIZE,
        Math.round(options?.limit ?? DEFAULT_CONVERSATIONS_PAGE_SIZE)
      )
    );

    const baseConditions = [eq(aiConversations.profileUid, uid)];
    if (options?.savedOnly) {
      baseConditions.push(eq(aiConversations.isSaved, true));
    }
    if (
      options?.subject &&
      options.subject !== 'ALL' &&
      options.subject !== 'Tous les modules'
    ) {
      baseConditions.push(eq(aiConversations.subjectName, options.subject));
    }

    const pageConditions = [...baseConditions];
    if (options?.cursorUpdatedAt && options?.cursorId && Number.isInteger(options.cursorId)) {
      const cursorDate =
        options.cursorUpdatedAt instanceof Date
          ? options.cursorUpdatedAt
          : new Date(options.cursorUpdatedAt);
      if (!Number.isNaN(cursorDate.getTime()) && options.cursorId > 0) {
        const keysetCond = or(
          lt(aiConversations.updatedAt, cursorDate),
          and(
            eq(aiConversations.updatedAt, cursorDate),
            lt(aiConversations.id, options.cursorId)
          )
        );
        if (keysetCond) {
          pageConditions.push(keysetCond);
        }
      }
    }

    const [rowsPlusOne, [totalRow]] = await Promise.all([
      db
        .select()
        .from(aiConversations)
        .where(and(...pageConditions))
        .orderBy(desc(aiConversations.updatedAt), desc(aiConversations.id))
        .limit(safeLimit + 1),
      db
        .select({ total: count() })
        .from(aiConversations)
        .where(and(...baseConditions)),
    ]);

    const hasMore = rowsPlusOne.length > safeLimit;
    const conversations = hasMore ? rowsPlusOne.slice(0, safeLimit) : rowsPlusOne;
    const lastRow = conversations[conversations.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? {
            updatedAt: lastRow.updatedAt.toISOString(),
            id: lastRow.id,
          }
        : null;

    return {
      conversations,
      pagination: {
        limit: safeLimit,
        hasMore,
        nextCursor,
        totalCount: Number(totalRow?.total ?? 0),
      },
    };
  } catch (error) {
    logger.error('db_error', { operation: 'listUserConversations', error });
    throw new Error('Unable to load AI tutor conversations.', { cause: error });
  }
}

// ============================================================================
// TRANSACTIONAL CONVERSATION CREATION WITH MAX-CONVERSATION LIMIT
// ============================================================================

export async function createConversation(
  uid: string,
  params: {
    title?: string;
    subjectName?: string;
    dialect?: string;
    tone?: string;
    studentShortName?: string;
  },
  internalOptions?: {
    beforeCommitHook?: () => Promise<void>;
    maxConversationsOverride?: number;
  }
) {
  try {
    const subjectName = (params.subjectName?.trim() || 'Maths (رياضيات)').slice(
      0,
      MAX_SUBJECT_NAME_CHARS
    );
    const dialect =
      params.dialect === 'fr' || params.dialect === 'en' ? params.dialect : 'ar';
    const tone =
      params.tone === 'socratic' || params.tone === 'darija' ? params.tone : 'direct';
    const title = (params.title?.trim() || `Nouvelle Session IA · ${subjectName}`).slice(
      0,
      MAX_CONVERSATION_TITLE_CHARS
    );
    const maxConversations = Math.max(
      1,
      internalOptions?.maxConversationsOverride ?? MAX_CONVERSATIONS_PER_USER
    );

    const welcomeText =
      dialect === 'en'
        ? `Welcome ${params.studentShortName || 'Student'}! Ask any BAC, BEM, or University question, upload a handwritten exercise photo, or attach a PDF exam sheet and I will guide you step by step.`
        : dialect === 'fr'
          ? `Bienvenue ${params.studentShortName || ''} ! Posez votre question (BAC, BEM ou Université), importez une photo d'exercice manuscrit ou un sujet PDF, et je vous guiderai étape par étape selon la méthodologie officielle.`
          : `مرحباً ${params.studentShortName || ''}! اطرح سؤالك في الرياضيات، الفيزياء، العلوم أو الجامعة، أو ارفع صورة لتمرينك أو ملف PDF وسأشرحه لك خطوة بخطوة بوضوح.`;

    return await db.transaction(async (tx) => {
      // Serialize concurrent conversation creation per user to enforce the max limit atomically
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`${uid}:tutor_conv_create`}))`
      );

      const [existingCountRow] = await tx
        .select({ total: count() })
        .from(aiConversations)
        .where(eq(aiConversations.profileUid, uid));

      const currentConversations = Number(existingCountRow?.total ?? 0);
      if (currentConversations >= maxConversations) {
        throw new TutorPersistenceError(
          409,
          'CONVERSATION_LIMIT_REACHED',
          `You have reached the maximum of ${maxConversations} conversations. Please delete an older conversation before starting a new one.`
        );
      }

      const [conv] = await tx
        .insert(aiConversations)
        .values({
          profileUid: uid,
          title,
          subjectName,
          dialect,
          tone,
          isSaved: false,
          messageCount: 1,
          lastMessagePreview: welcomeText.slice(0, 120),
        })
        .returning();

      const [welcomeMsg] = await tx
        .insert(aiMessages)
        .values({
          conversationId: conv.id,
          role: 'assistant',
          content: welcomeText,
          structuredJson: null,
          isAiGenerated: false, // Greeting does not consume daily quota
          tokenEstimate: 0,
        })
        .returning();

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        conversation: conv,
        messages: [toPublicMessageRow(welcomeMsg)],
      };
    });
  } catch (error) {
    if (error instanceof TutorPersistenceError) {
      throw error;
    }
    logger.error('db_error', { operation: 'createConversation', error });
    throw new Error('Unable to create AI conversation.', { cause: error });
  }
}

// ============================================================================
// PRE-GEMINI OWNERSHIP & CAPACITY CHECK + BOUNDED RECENT CONTEXT LOADER
// ============================================================================

/**
 * Verifies conversation ownership and message capacity BEFORE invoking Gemini so
 * unauthorized conversation IDs or full conversations fail fast without consuming AI quota.
 */
export async function assertConversationWritable(
  uid: string,
  conversationId: number,
  options?: { maxMessagesOverride?: number }
) {
  const maxMessages = Math.max(
    3,
    options?.maxMessagesOverride ?? MAX_MESSAGES_PER_CONVERSATION
  );

  const [conv] = await db
    .select()
    .from(aiConversations)
    .where(eq(aiConversations.id, conversationId))
    .limit(1);

  if (!conv) {
    throw new TutorPersistenceError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  if (conv.profileUid !== uid) {
    await auditUnauthorizedConversationAccess({
      actorUid: uid,
      operation: 'WRITE_CONVERSATION',
      conversationId,
    });
    throw new TutorPersistenceError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  }

  const [countRow] = await db
    .select({ total: count() })
    .from(aiMessages)
    .where(eq(aiMessages.conversationId, conv.id));

  const storedCount = Number(countRow?.total ?? conv.messageCount ?? 0);
  if (storedCount + 2 > maxMessages) {
    throw new TutorPersistenceError(
      409,
      'CONVERSATION_MESSAGE_LIMIT_REACHED',
      `This conversation has reached the maximum of ${maxMessages} messages. Please start a new conversation.`
    );
  }

  return conv;
}

/**
 * Fetches ONLY the most recent N turns for Gemini context via the descending
 * `(conversation_id, id DESC)` index — avoids loading full conversation histories.
 */
export async function getRecentConversationContext(
  uid: string,
  conversationId: number,
  maxMessages = RECENT_CONTEXT_MESSAGE_LIMIT
): Promise<Array<{ role: 'user' | 'assistant'; text: string }>> {
  const safeLimit = Math.max(1, Math.min(10, Math.round(maxMessages)));

  const [owned] = await db
    .select({ id: aiConversations.id })
    .from(aiConversations)
    .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.profileUid, uid)))
    .limit(1);

  if (!owned) {
    return [];
  }

  const recentDesc = await db
    .select({
      role: aiMessages.role,
      content: aiMessages.content,
    })
    .from(aiMessages)
    .where(eq(aiMessages.conversationId, conversationId))
    .orderBy(desc(aiMessages.id))
    .limit(safeLimit);

  return recentDesc.reverse().map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    text: m.content.slice(0, 2000),
  }));
}

// ============================================================================
// PAGINATED MESSAGE RETRIEVAL & BOUNDED PDF EXPORT LOADER
// ============================================================================

export interface GetConversationMessagesOptions {
  limit?: number;
  beforeMessageId?: number | null;
}

export async function getConversationWithMessages(
  uid: string,
  conversationId: number,
  options?: GetConversationMessagesOptions
) {
  try {
    const safeLimit = Math.max(
      1,
      Math.min(MAX_MESSAGES_PAGE_SIZE, Math.round(options?.limit ?? DEFAULT_MESSAGES_PAGE_SIZE))
    );

    const [conv] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    if (!conv) return null;

    if (conv.profileUid !== uid) {
      await auditUnauthorizedConversationAccess({
        actorUid: uid,
        operation: 'READ_CONVERSATION',
        conversationId,
      });
      return null;
    }

    const msgConditions = [eq(aiMessages.conversationId, conv.id)];
    if (
      options?.beforeMessageId &&
      Number.isInteger(options.beforeMessageId) &&
      options.beforeMessageId > 0
    ) {
      msgConditions.push(lt(aiMessages.id, options.beforeMessageId));
    }

    // Index-backed reverse scan (`ai_messages_conv_id_desc_idx`) fetching limit + 1
    // so only the requested page is ever read from PostgreSQL.
    const [descPlusOne, [totalRow]] = await Promise.all([
      db
        .select()
        .from(aiMessages)
        .where(and(...msgConditions))
        .orderBy(desc(aiMessages.id))
        .limit(safeLimit + 1),
      db
        .select({ total: count() })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, conv.id)),
    ]);

    const hasMoreOlder = descPlusOne.length > safeLimit;
    const pageDesc = hasMoreOlder ? descPlusOne.slice(0, safeLimit) : descPlusOne;
    const messages = pageDesc.reverse().map(toPublicMessageRow);
    const totalMessages = Number(totalRow?.total ?? conv.messageCount);

    return {
      conversation: {
        ...conv,
        messageCount: totalMessages,
      },
      messages,
      pagination: {
        limit: safeLimit,
        hasMoreOlder,
        oldestMessageId: messages.length > 0 ? messages[0].id : null,
        newestMessageId: messages.length > 0 ? messages[messages.length - 1].id : null,
        totalMessages,
      },
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getConversationWithMessages', error });
    throw new Error('Unable to load conversation messages.', { cause: error });
  }
}

/**
 * Dedicated bounded loader for conversation PDF export so full export works cleanly
 * while respecting ownership and the per-conversation message ceiling.
 */
export async function getConversationForPdfExport(uid: string, conversationId: number) {
  try {
    const [conv] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    if (!conv) return null;

    if (conv.profileUid !== uid) {
      await auditUnauthorizedConversationAccess({
        actorUid: uid,
        operation: 'EXPORT_CONVERSATION_PDF',
        conversationId,
      });
      return null;
    }

    const messages = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conv.id))
      .orderBy(asc(aiMessages.id))
      .limit(MAX_MESSAGES_PER_CONVERSATION);

    return {
      conversation: conv,
      messages: messages.map(toPublicMessageRow),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getConversationForPdfExport', error });
    throw new Error('Unable to export conversation.', { cause: error });
  }
}

// ============================================================================
// CONVERSATION UPDATE & DELETE (WITH OWNERSHIP AUDITING)
// ============================================================================

export async function updateConversation(
  uid: string,
  conversationId: number,
  patch: {
    title?: string;
    isSaved?: boolean;
    subjectName?: string;
    dialect?: 'ar' | 'fr' | 'en';
    tone?: 'socratic' | 'direct' | 'darija';
  }
) {
  try {
    const [existing] = await db
      .select({ id: aiConversations.id, profileUid: aiConversations.profileUid })
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    if (!existing) return null;

    if (existing.profileUid !== uid) {
      await auditUnauthorizedConversationAccess({
        actorUid: uid,
        operation: 'UPDATE_CONVERSATION',
        conversationId,
      });
      return null;
    }

    const updateSet: Partial<typeof aiConversations.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (patch.title !== undefined) {
      const cleanTitle = patch.title.trim().slice(0, MAX_CONVERSATION_TITLE_CHARS);
      if (cleanTitle) updateSet.title = cleanTitle;
    }
    if (patch.isSaved !== undefined) updateSet.isSaved = patch.isSaved;
    if (patch.subjectName !== undefined) {
      const cleanSubj = patch.subjectName.trim().slice(0, MAX_SUBJECT_NAME_CHARS);
      if (cleanSubj) updateSet.subjectName = cleanSubj;
    }
    if (patch.dialect !== undefined) updateSet.dialect = patch.dialect;
    if (patch.tone !== undefined) updateSet.tone = patch.tone;

    const [updated] = await db
      .update(aiConversations)
      .set(updateSet)
      .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.profileUid, uid)))
      .returning();

    return updated ?? null;
  } catch (error) {
    logger.error('db_error', { operation: 'updateConversation', error });
    throw new Error('Unable to update conversation.', { cause: error });
  }
}

export async function deleteConversation(uid: string, conversationId: number): Promise<boolean> {
  try {
    const [existing] = await db
      .select({ id: aiConversations.id, profileUid: aiConversations.profileUid })
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    if (!existing) return false;

    if (existing.profileUid !== uid) {
      await auditUnauthorizedConversationAccess({
        actorUid: uid,
        operation: 'DELETE_CONVERSATION',
        conversationId,
      });
      return false;
    }

    const deleted = await db
      .delete(aiConversations)
      .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.profileUid, uid)))
      .returning({ id: aiConversations.id });

    return deleted.length > 0;
  } catch (error) {
    logger.error('db_error', { operation: 'deleteConversation', error });
    throw new Error('Unable to delete conversation.', { cause: error });
  }
}

// ============================================================================
// ATOMIC EXCHANGE PERSISTENCE (TRANSACTIONAL, IDEMPOTENT, EXACT COUNT)
// ============================================================================

/**
 * Atomically persists a user+assistant exchange inside a single short PostgreSQL
 * transaction using FOR UPDATE locking on `ai_conversations`, authoritative
 * `COUNT(*)` reconciliation for `messageCount`, strict per-conversation message
 * caps, attachment metadata privacy sanitization, and idempotency key deduplication
 * so message counts, titles, and exchanges can never drift, partially persist,
 * or duplicate under concurrent requests or retries.
 */
export async function appendConversationExchange(
  params: {
    uid: string;
    conversationId: number;
    userText: string;
    attachmentName?: string | null;
    attachmentMimeType?: string | null;
    assistantContent: string;
    structuredJson: Record<string, unknown> | null;
    tokenEstimate?: number;
    idempotencyKey?: string | null;
  },
  internalOptions?: {
    beforeCommitHook?: () => Promise<void>;
    maxMessagesOverride?: number;
    signal?: AbortSignal;
  }
) {
  const throwIfAborted = () => {
    if (internalOptions?.signal?.aborted) {
      const reason = internalOptions.signal.reason;
      throw reason instanceof Error
        ? reason
        : new TutorPersistenceError(
            499,
            'PERSISTENCE_CANCELLED',
            'Conversation persistence was cancelled before completion.'
          );
    }
  };
  throwIfAborted();
  if (params.userText.length > MAX_USER_MESSAGE_CHARS) {
    throw new TutorPersistenceError(
      400,
      'MESSAGE_PAYLOAD_TOO_LARGE',
      `Message exceeds the maximum length of ${MAX_USER_MESSAGE_CHARS} characters.`
    );
  }
  if (params.assistantContent.length > MAX_ASSISTANT_CONTENT_CHARS) {
    throw new TutorPersistenceError(
      400,
      'MESSAGE_PAYLOAD_TOO_LARGE',
      `Assistant response exceeds the maximum stored length of ${MAX_ASSISTANT_CONTENT_CHARS} characters.`
    );
  }
  if (params.structuredJson !== null) {
    const serializedBytes = Buffer.byteLength(JSON.stringify(params.structuredJson), 'utf8');
    if (serializedBytes > MAX_STRUCTURED_JSON_BYTES) {
      throw new TutorPersistenceError(
        400,
        'MESSAGE_PAYLOAD_TOO_LARGE',
        'Structured response payload exceeds maximum storage size.'
      );
    }
  }

  const cleanIdempotencyKey = params.idempotencyKey?.trim().slice(0, 128) || null;
  const maxMessages = Math.max(
    3,
    internalOptions?.maxMessagesOverride ?? MAX_MESSAGES_PER_CONVERSATION
  );
  const safeAttachment = sanitizeStoredAttachmentMetadata(
    params.attachmentName,
    params.attachmentMimeType
  );
  const safePreview = buildSafeLastMessagePreview(
    params.userText,
    safeAttachment.attachmentName
  );

  try {
    return await db.transaction(async (tx) => {
      throwIfAborted();
      // Lock the conversation row to serialize concurrent turns, limit checks, and auto-titling
      const [conv] = await tx
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.id, params.conversationId))
        .for('update');
      throwIfAborted();

      if (!conv) {
        return null;
      }

      if (conv.profileUid !== params.uid) {
        await tx.insert(auditLogs).values({
          actorUid: params.uid,
          action: 'UNAUTHORIZED_CONVERSATION_ACCESS',
          entityType: 'ai_conversation',
          entityId: String(params.conversationId),
          metadata: {
            operation: 'APPEND_EXCHANGE',
            conversationId: params.conversationId,
          },
        });
        return null;
      }

      if (cleanIdempotencyKey) {
        const existingMsgs = await tx
          .select()
          .from(aiMessages)
          .where(
            and(
              eq(aiMessages.conversationId, conv.id),
              eq(aiMessages.idempotencyKey, cleanIdempotencyKey)
            )
          )
          .orderBy(asc(aiMessages.id));

        const existingUser = existingMsgs.find((m) => m.role === 'user');
        const existingAssistant = existingMsgs.find((m) => m.role === 'assistant');

        if (existingUser && existingAssistant) {
          return {
            conversation: conv,
            userMessage: toPublicMessageRow(existingUser),
            assistantMessage: toPublicMessageRow(existingAssistant),
            idempotentReplay: true,
          };
        }

        if (existingUser || existingAssistant) {
          throw new TutorPersistenceError(
            409,
            'INCOMPLETE_EXCHANGE_CONFLICT',
            'An inconsistent partial exchange was detected for this idempotency key.'
          );
        }
      }

      const [beforeCountRow] = await tx
        .select({ total: count() })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, conv.id));

      const currentMessageCount = Number(beforeCountRow?.total ?? 0);
      if (currentMessageCount + 2 > maxMessages) {
        throw new TutorPersistenceError(
          409,
          'CONVERSATION_MESSAGE_LIMIT_REACHED',
          `This conversation has reached the maximum of ${maxMessages} messages. Please start a new conversation.`
        );
      }

      const [userMsg] = await tx
        .insert(aiMessages)
        .values({
          conversationId: conv.id,
          role: 'user',
          content: params.userText,
          structuredJson: null,
          attachmentName: safeAttachment.attachmentName,
          attachmentMimeType: safeAttachment.attachmentMimeType,
          isAiGenerated: false,
          tokenEstimate: Math.ceil(params.userText.length / 4),
          idempotencyKey: cleanIdempotencyKey,
        })
        .returning();

      const [assistantMsg] = await tx
        .insert(aiMessages)
        .values({
          conversationId: conv.id,
          role: 'assistant',
          content: params.assistantContent,
          structuredJson: params.structuredJson,
          isAiGenerated: true,
          tokenEstimate: params.tokenEstimate ?? Math.ceil(params.assistantContent.length / 4),
          idempotencyKey: cleanIdempotencyKey,
        })
        .returning();

      // Authoritative count directly from stored messages guarantees messageCount never drifts
      const [exactCountRow] = await tx
        .select({ total: count() })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, conv.id));

      const authoritativeMessageCount = Number(exactCountRow?.total ?? currentMessageCount + 2);

      const shouldAutoTitle =
        currentMessageCount <= 1 &&
        (conv.title.startsWith('Nouvelle Session') || conv.title.startsWith('New AI Session'));
      const nextTitle = shouldAutoTitle
        ? safePreview.slice(0, 64) || conv.title
        : conv.title;

      const [updatedConv] = await tx
        .update(aiConversations)
        .set({
          title: nextTitle,
          messageCount: authoritativeMessageCount,
          lastMessagePreview: safePreview,
          updatedAt: new Date(),
        })
        .where(eq(aiConversations.id, conv.id))
        .returning();

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }
      throwIfAborted();

      return {
        conversation: updatedConv,
        userMessage: toPublicMessageRow(userMsg),
        assistantMessage: toPublicMessageRow(assistantMsg),
        idempotentReplay: false,
      };
    });
  } catch (error) {
    if (error instanceof TutorPersistenceError) {
      throw error;
    }
    if (internalOptions?.signal?.aborted && error === internalOptions.signal.reason) {
      throw error;
    }
    logger.error('db_error', { operation: 'appendConversationExchange', error });
    throw new Error('Unable to save AI conversation messages.', { cause: error });
  }
}

// ============================================================================
// MESSAGE FEEDBACK (OWNERSHIP-ENFORCED)
// ============================================================================

export async function setMessageFeedback(
  uid: string,
  messageId: number,
  rating: 1 | -1 | null
) {
  try {
    return await db.transaction(async (tx) => {
      const [msgWithOwner] = await tx
        .select({
          messageId: aiMessages.id,
          conversationId: aiMessages.conversationId,
          ownerUid: aiConversations.profileUid,
        })
        .from(aiMessages)
        .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
        .where(eq(aiMessages.id, messageId))
        .limit(1);

      if (!msgWithOwner) {
        return null;
      }

      if (msgWithOwner.ownerUid !== uid) {
        await tx.insert(auditLogs).values({
          actorUid: uid,
          action: 'UNAUTHORIZED_CONVERSATION_ACCESS',
          entityType: 'ai_message',
          entityId: String(messageId),
          metadata: {
            operation: 'MESSAGE_FEEDBACK',
            conversationId: msgWithOwner.conversationId,
            messageId,
          },
        });
        return null;
      }

      const [updated] = await tx
        .update(aiMessages)
        .set({ feedbackRating: rating })
        .where(eq(aiMessages.id, messageId))
        .returning();

      return updated ? toPublicMessageRow(updated) : null;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'setMessageFeedback', error });
    throw new Error('Unable to record message feedback.', { cause: error });
  }
}
