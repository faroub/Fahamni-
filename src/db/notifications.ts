import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { notifications } from './schema.ts';
import { logger } from '../lib/logger.ts';

export type NotificationCategory = 'EXAM' | 'STUDY' | 'SUBSCRIPTION' | 'SYSTEM';

export async function createNotification(input: {
  uid: string;
  category: NotificationCategory;
  title: string;
  body: string;
  linkPage?: string;
}) {
  try {
    const [row] = await db
      .insert(notifications)
      .values({
        profileUid: input.uid,
        category: input.category,
        title: input.title,
        body: input.body,
        linkPage: input.linkPage ?? 'dashboard',
        isRead: false,
      })
      .returning();
    return row;
  } catch (error) {
    logger.error('db_error', { operation: 'createNotification', error });
    throw new Error('Unable to create notification.', { cause: error });
  }
}

export async function ensureStarterNotifications(uid: string) {
  const existing = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.profileUid, uid))
    .limit(1);

  if (existing.length > 0) return;

  await db.insert(notifications).values([
    {
      profileUid: uid,
      category: 'SYSTEM',
      title: 'Bienvenue sur FAHAMNI AI (فهمني)',
      body: 'Votre espace 100% IA pour le BAC, BEM et l’Université est configuré. Lancez une question avec le Tuteur IA ou explorez les annales officielles.',
      linkPage: 'ai-tutor',
      isRead: false,
    },
    {
      profileUid: uid,
      category: 'EXAM',
      title: 'Archive Annales & Corrigés PDF Disponible',
      body: 'Consultez les sujets officiels BAC, BEM et Université avec affichage côte à côte et distinction claire entre corrigé officiel et analyse IA.',
      linkPage: 'exam-archive',
      isRead: false,
    },
    {
      profileUid: uid,
      category: 'STUDY',
      title: 'Parcours de Révision Personnalisé Prêt',
      body: 'Vos cours numériques et leçons interactives sont prêts dans « My Learning ». Validez vos leçons pour suivre votre progression.',
      linkPage: 'my-learning',
      isRead: false,
    },
  ]);
}

export async function listUserNotifications(uid: string, limit = 25) {
  try {
    await ensureStarterNotifications(uid);

    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.profileUid, uid))
      .orderBy(desc(notifications.createdAt))
      .limit(limit);

    const unreadCount = rows.filter((r) => !r.isRead).length;
    return { notifications: rows, unreadCount };
  } catch (error) {
    logger.error('db_error', { operation: 'listUserNotifications', error });
    throw new Error('Unable to fetch notifications.', { cause: error });
  }
}

export async function markNotificationRead(uid: string, notificationId: number) {
  try {
    const [updated] = await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.id, notificationId), eq(notifications.profileUid, uid)))
      .returning();
    return updated ?? null;
  } catch (error) {
    logger.error('db_error', { operation: 'markNotificationRead', error });
    throw new Error('Unable to mark notification as read.', { cause: error });
  }
}

export async function markAllNotificationsRead(uid: string) {
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.profileUid, uid), eq(notifications.isRead, false)));
    return { ok: true };
  } catch (error) {
    logger.error('db_error', { operation: 'markAllNotificationsRead', error });
    throw new Error('Unable to mark all notifications as read.', { cause: error });
  }
}
