import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { aiConversations, aiMessages, subscriptions } from './schema.ts';
import { HydratedUserAccount } from './users.ts';

export interface DailyAiUsage {
  usedToday: number;
  dailyLimit: number;
  remaining: number;
  planTier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
  resetsAtIso: string;
}

const PLAN_DAILY_LIMITS: Record<'FREE' | 'STUDENT_PRO' | 'PREMIUM', number> = {
  FREE: 15,
  STUDENT_PRO: 100,
  PREMIUM: 500,
};

function getStartOfUtcDay(): { start: Date; nextReset: Date } {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
  const nextReset = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, nextReset };
}

export async function getDailyAiUsage(account: HydratedUserAccount): Promise<DailyAiUsage> {
  try {
    const { start, nextReset } = getStartOfUtcDay();

    const [activeSubRows, countRows] = await Promise.all([
      db
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.profileUid, account.uid), eq(subscriptions.status, 'ACTIVE')))
        .orderBy(desc(subscriptions.createdAt))
        .limit(1),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(aiMessages)
        .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
        .where(
          and(
            eq(aiConversations.profileUid, account.uid),
            eq(aiMessages.role, 'assistant'),
            eq(aiMessages.isAiGenerated, true),
            gte(aiMessages.createdAt, start)
          )
        ),
    ]);

    const sub = activeSubRows[0];
    const planTier = account.studentProfile.planTier;
    const baseLimit = sub?.aiDailyLimit ?? PLAN_DAILY_LIMITS[planTier] ?? 15;
    const dailyLimit = account.role === 'ADMIN' ? Math.max(baseLimit, 1000) : baseLimit;
    const usedToday = Number(countRows[0]?.total ?? 0);
    const remaining = Math.max(0, dailyLimit - usedToday);

    return {
      usedToday,
      dailyLimit,
      remaining,
      planTier,
      resetsAtIso: nextReset.toISOString(),
    };
  } catch (error) {
    console.error('Database error in getDailyAiUsage:', error);
    throw new Error('Unable to check AI usage quota.', { cause: error });
  }
}

export async function assertAiQuotaAvailable(account: HydratedUserAccount): Promise<DailyAiUsage> {
  const usage = await getDailyAiUsage(account);
  if (usage.remaining <= 0) {
    const err = new Error(
      `Daily AI Tutor limit reached (${usage.usedToday}/${usage.dailyLimit} requests for your ${usage.planTier} plan). Resets at midnight UTC or upgrade your plan for higher daily limits.`
    );
    (err as Error & { statusCode?: number; usage?: DailyAiUsage }).statusCode = 429;
    (err as Error & { statusCode?: number; usage?: DailyAiUsage }).usage = usage;
    throw err;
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
  }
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

    const [conv] = await db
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

    const [welcomeMsg] = await db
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

    return {
      conversation: conv,
      messages: [welcomeMsg],
    };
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

export async function appendConversationExchange(params: {
  uid: string;
  conversationId: number;
  userText: string;
  attachmentName?: string | null;
  attachmentMimeType?: string | null;
  assistantContent: string;
  structuredJson: Record<string, unknown> | null;
  tokenEstimate?: number;
}) {
  try {
    const [conv] = await db
      .select()
      .from(aiConversations)
      .where(
        and(eq(aiConversations.id, params.conversationId), eq(aiConversations.profileUid, params.uid))
      )
      .limit(1);

    if (!conv) {
      return null;
    }

    const [userMsg] = await db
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
      })
      .returning();

    const [assistantMsg] = await db
      .insert(aiMessages)
      .values({
        conversationId: conv.id,
        role: 'assistant',
        content: params.assistantContent,
        structuredJson: params.structuredJson,
        isAiGenerated: true,
        tokenEstimate: params.tokenEstimate ?? Math.ceil(params.assistantContent.length / 4),
      })
      .returning();

    const shouldAutoTitle =
      conv.messageCount <= 1 &&
      (conv.title.startsWith('Nouvelle Session') || conv.title.startsWith('New AI Session'));
    const nextTitle = shouldAutoTitle
      ? params.userText.replace(/\s+/g, ' ').trim().slice(0, 64) || conv.title
      : conv.title;

    const [updatedConv] = await db
      .update(aiConversations)
      .set({
        title: nextTitle,
        messageCount: sql`${aiConversations.messageCount} + 2`,
        lastMessagePreview: params.userText.slice(0, 120),
        updatedAt: new Date(),
      })
      .where(eq(aiConversations.id, conv.id))
      .returning();

    return {
      conversation: updatedConv,
      userMessage: userMsg,
      assistantMessage: assistantMsg,
    };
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
    const owned = await db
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

    const [updated] = await db
      .update(aiMessages)
      .set({ feedbackRating: rating })
      .where(eq(aiMessages.id, messageId))
      .returning();

    return updated;
  } catch (error) {
    console.error('Database error in setMessageFeedback:', error);
    throw new Error('Unable to record message feedback.', { cause: error });
  }
}
