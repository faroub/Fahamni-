import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { aiConversations, aiMessages } from './schema.ts';
import { HydratedUserAccount } from './users.ts';
import {
  AiQuotaExceededError,
  DailyAiUsage,
  getCentralizedDailyAiUsage,
} from '../services/aiQuotaService.ts';

export type { DailyAiUsage };

export async function getDailyAiUsage(account: HydratedUserAccount): Promise<DailyAiUsage> {
  try {
    return await getCentralizedDailyAiUsage(account.uid);
  } catch (error) {
    console.error('Database error in getDailyAiUsage:', error);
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

export async function listUserConversations(
  uid: string,
  filters?: { savedOnly?: boolean; subject?: string }
) {
  try {
    const conditions = [eq(aiConversations.profileUid, uid)];
    if (filters?.savedOnly) {
      conditions.push(eq(aiConversations.isSaved, true));
    }
    if (filters?.subject && filters.subject !== 'ALL' && filters.subject !== 'Tous les modules') {
      conditions.push(eq(aiConversations.subjectName, filters.subject));
    }

    const rows = await db
      .select()
      .from(aiConversations)
      .where(and(...conditions))
      .orderBy(desc(aiConversations.updatedAt));

    return rows;
  } catch (error) {
    console.error('Database error in listUserConversations:', error);
    throw new Error('Unable to load AI tutor conversations.', { cause: error });
  }
}

export async function createConversation(
  uid: string,
  params: {
    title?: string;
    subjectName?: string;
    dialect?: string;
    tone?: string;
    studentShortName?: string;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  try {
    const subjectName = params.subjectName?.trim() || 'Maths (رياضيات)';
    const dialect =
      params.dialect === 'fr' || params.dialect === 'en' ? params.dialect : 'ar';
    const tone =
      params.tone === 'socratic' || params.tone === 'darija' ? params.tone : 'direct';
    const title = params.title?.trim() || `Nouvelle Session IA · ${subjectName}`;

    const welcomeText =
      dialect === 'en'
        ? `Welcome ${params.studentShortName || 'Student'}! Ask any BAC, BEM, or University question, upload a handwritten exercise photo, or attach a PDF exam sheet and I will guide you step by step.`
        : dialect === 'fr'
          ? `Bienvenue ${params.studentShortName || ''} ! Posez votre question (BAC, BEM ou Université), importez une photo d'exercice manuscrit ou un sujet PDF, et je vous guiderai étape par étape selon la méthodologie officielle.`
          : `مرحباً ${params.studentShortName || ''}! اطرح سؤالك في الرياضيات، الفيزياء، العلوم أو الجامعة، أو ارفع صورة لتمرينك أو ملف PDF وسأشرحه لك خطوة بخطوة بوضوح.`;

    return await db.transaction(async (tx) => {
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
        messages: [welcomeMsg],
      };
    });
  } catch (error) {
    console.error('Database error in createConversation:', error);
    throw new Error('Unable to create AI conversation.', { cause: error });
  }
}

export async function getConversationWithMessages(uid: string, conversationId: number) {
  try {
    const [conv] = await db
      .select()
      .from(aiConversations)
      .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.profileUid, uid)))
      .limit(1);

    if (!conv) return null;

    const messages = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conv.id))
      .orderBy(asc(aiMessages.createdAt), asc(aiMessages.id));

    return {
      conversation: conv,
      messages,
    };
  } catch (error) {
    console.error('Database error in getConversationWithMessages:', error);
    throw new Error('Unable to load conversation messages.', { cause: error });
  }
}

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
    const updateSet: Partial<typeof aiConversations.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (patch.title !== undefined) updateSet.title = patch.title.trim();
    if (patch.isSaved !== undefined) updateSet.isSaved = patch.isSaved;
    if (patch.subjectName !== undefined) updateSet.subjectName = patch.subjectName;
    if (patch.dialect !== undefined) updateSet.dialect = patch.dialect;
    if (patch.tone !== undefined) updateSet.tone = patch.tone;

    const [updated] = await db
      .update(aiConversations)
      .set(updateSet)
      .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.profileUid, uid)))
      .returning();

    return updated ?? null;
  } catch (error) {
    console.error('Database error in updateConversation:', error);
    throw new Error('Unable to update conversation.', { cause: error });
  }
}

export async function deleteConversation(uid: string, conversationId: number): Promise<boolean> {
  try {
    const deleted = await db
      .delete(aiConversations)
      .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.profileUid, uid)))
      .returning({ id: aiConversations.id });

    return deleted.length > 0;
  } catch (error) {
    console.error('Database error in deleteConversation:', error);
    throw new Error('Unable to delete conversation.', { cause: error });
  }
}

/**
 * Atomically persists a user+assistant exchange inside a single short PostgreSQL
 * transaction using FOR UPDATE locking on `ai_conversations` and optional
 * idempotency key deduplication so message counts, titles, and message pairs
 * can never drift or duplicate under concurrent requests or retries.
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
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  const cleanIdempotencyKey = params.idempotencyKey?.trim().slice(0, 128) || null;

  try {
    return await db.transaction(async (tx) => {
      // Lock the conversation row to serialize concurrent turns and auto-titling
      const [conv] = await tx
        .select()
        .from(aiConversations)
        .where(
          and(
            eq(aiConversations.id, params.conversationId),
            eq(aiConversations.profileUid, params.uid)
          )
        )
        .for('update');

      if (!conv) {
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
            userMessage: existingUser,
            assistantMessage: existingAssistant,
            idempotentReplay: true,
          };
        }
      }

      const [userMsg] = await tx
        .insert(aiMessages)
        .values({
          conversationId: conv.id,
          role: 'user',
          content: params.userText,
          structuredJson: null,
          attachmentName: params.attachmentName ?? null,
          attachmentMimeType: params.attachmentMimeType ?? null,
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

      const shouldAutoTitle =
        conv.messageCount <= 1 &&
        (conv.title.startsWith('Nouvelle Session') || conv.title.startsWith('New AI Session'));
      const nextTitle = shouldAutoTitle
        ? params.userText.replace(/\s+/g, ' ').trim().slice(0, 64) || conv.title
        : conv.title;

      const [updatedConv] = await tx
        .update(aiConversations)
        .set({
          title: nextTitle,
          messageCount: sql`${aiConversations.messageCount} + 2`,
          lastMessagePreview: params.userText.slice(0, 120),
          updatedAt: new Date(),
        })
        .where(eq(aiConversations.id, conv.id))
        .returning();

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        conversation: updatedConv,
        userMessage: userMsg,
        assistantMessage: assistantMsg,
        idempotentReplay: false,
      };
    });
  } catch (error) {
    console.error('Database error in appendConversationExchange:', error);
    throw new Error('Unable to save AI conversation messages.', { cause: error });
  }
}

export async function setMessageFeedback(
  uid: string,
  messageId: number,
  rating: 1 | -1 | null
) {
  try {
    return await db.transaction(async (tx) => {
      const owned = await tx
        .select({
          messageId: aiMessages.id,
          conversationId: aiMessages.conversationId,
        })
        .from(aiMessages)
        .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
        .where(and(eq(aiMessages.id, messageId), eq(aiConversations.profileUid, uid)))
        .limit(1);

      if (owned.length === 0) {
        return null;
      }

      const [updated] = await tx
        .update(aiMessages)
        .set({ feedbackRating: rating })
        .where(eq(aiMessages.id, messageId))
        .returning();

      return updated ?? null;
    });
  } catch (error) {
    console.error('Database error in setMessageFeedback:', error);
    throw new Error('Unable to record message feedback.', { cause: error });
  }
}
