import { apiFetch, parseApiJson } from '../lib/api';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';
import type {
  DailyStudyGoalSnapshot,
  DailyStudyTaskCategory,
} from '../components/DailyStudyGoalBar';

export type DashboardActivityType = 'EXERCISE' | 'STUDY_SESSION';

export interface PersistDashboardStudyProgressParams {
  activityType: DashboardActivityType;
  durationMinutes: number;
  label: string;
  subjectName?: string;
}

export interface PersistDashboardStudyProgressResponse {
  dailyGoalProgress: DailyStudyGoalSnapshot;
  newlyReachedGoal: boolean;
  streakDays: number;
  persistedRecordId: number | null;
}

/**
 * Client-side service layer function that persists study goal progress to PostgreSQL
 * in real time whenever a user completes an exercise or study session from the Dashboard,
 * and notifies all open tabs/components immediately.
 */
export async function persistDashboardStudyProgress(
  params: PersistDashboardStudyProgressParams
): Promise<PersistDashboardStudyProgressResponse> {
  const safeMinutes = Math.max(1, Math.min(240, Math.round(params.durationMinutes)));
  const safeLabel = params.label.trim().slice(0, 120) || 'Focused Study Session';

  const idempotencyKey = (params as { idempotencyKey?: string }).idempotencyKey ?? crypto.randomUUID();

  const res = await apiFetch('/api/dashboard/study-goal/progress', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({
      activityType: params.activityType,
      durationMinutes: safeMinutes,
      label: safeLabel,
      subjectName: params.subjectName?.trim() || undefined,
    }),
  });

  const { data: json, errorMessage } = await parseApiJson<PersistDashboardStudyProgressResponse>(
    res,
    'Unable to persist study goal progress.'
  );
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to persist study goal progress.');
  }

  notifyStudyProgressUpdated(
    params.activityType === 'EXERCISE' ? 'exercise' : 'study_session',
    safeMinutes
  );

  return json;
}

export async function createDashboardDailyTask(params: {
  title: string;
  category: DailyStudyTaskCategory;
  estimatedMinutes: number;
}): Promise<{ dailyGoalProgress: DailyStudyGoalSnapshot }> {
  const res = await apiFetch('/api/dashboard/tasks', {
    method: 'POST',
    body: JSON.stringify({
      title: params.title.trim().slice(0, 140),
      category: params.category,
      estimatedMinutes: Math.max(5, Math.min(180, Math.round(params.estimatedMinutes))),
    }),
  });

  const { data: json, errorMessage } = await parseApiJson<{
    dailyGoalProgress: DailyStudyGoalSnapshot;
  }>(res, 'Unable to create daily study task.');
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to create daily study task.');
  }

  notifyStudyProgressUpdated('study_session');
  return json;
}

export async function toggleDashboardDailyTask(params: {
  taskId: number;
  isCompleted: boolean;
}): Promise<{
  dailyGoalProgress: DailyStudyGoalSnapshot;
  newlyReachedGoal: boolean;
  streakDays: number;
}> {
  const res = await apiFetch(`/api/dashboard/tasks/${params.taskId}`, {
    method: 'PATCH',
    body: JSON.stringify({ isCompleted: params.isCompleted }),
  });

  const { data: json, errorMessage } = await parseApiJson<{
    dailyGoalProgress: DailyStudyGoalSnapshot;
    newlyReachedGoal: boolean;
    streakDays: number;
  }>(res, 'Unable to update daily study task.');
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to update daily study task.');
  }

  notifyStudyProgressUpdated('study_session');
  return json;
}

export async function deleteDashboardDailyTask(
  taskId: number
): Promise<{ dailyGoalProgress: DailyStudyGoalSnapshot }> {
  const res = await apiFetch(`/api/dashboard/tasks/${taskId}`, {
    method: 'DELETE',
  });

  const { data: json, errorMessage } = await parseApiJson<{
    dailyGoalProgress: DailyStudyGoalSnapshot;
  }>(res, 'Unable to remove daily study task.');
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to remove daily study task.');
  }

  notifyStudyProgressUpdated('study_session');
  return json;
}

export async function fetchDailyStudyGoalSnapshot(): Promise<DailyStudyGoalSnapshot | null> {
  const res = await apiFetch('/api/dashboard/daily-goal');
  if (!res.ok) return null;
  const { data: json } = await parseApiJson<{ dailyGoalProgress?: DailyStudyGoalSnapshot }>(res);
  return json?.dailyGoalProgress ?? null;
}

export interface DailyStudyGoalTrendPoint {
  dateKey: string;
  shortLabel: string;
  minutesLogged: number;
  exercisesCompleted: number;
  completionRate: number;
  rawCompletionRate: number;
  goalReached: boolean;
}

export interface DailyStudyGoalTrendsResponse {
  goalType: 'TIME' | 'EXERCISES';
  dailyGoalMinutes: number;
  dailyGoalExercises: number;
  daysCount: number;
  points: DailyStudyGoalTrendPoint[];
  summary: {
    averageCompletionRate: number;
    daysGoalMet: number;
    activeDaysCount: number;
    bestStreakInPeriod: number;
    totalMinutesLogged: number;
    totalExercisesCompleted: number;
    recent7AvgRate: number;
    previous7AvgRate: number;
    trendDeltaPercent: number;
  };
  generatedAt: string;
}

export async function fetchDailyStudyGoalTrends(
  days = 30
): Promise<DailyStudyGoalTrendsResponse> {
  const safeDays = Math.max(7, Math.min(90, Math.round(days)));
  const res = await apiFetch(`/api/dashboard/daily-goal/trends?days=${safeDays}`);
  const { data: json, errorMessage } = await parseApiJson<DailyStudyGoalTrendsResponse>(
    res,
    'Unable to load daily goal completion trends.'
  );
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to load daily goal completion trends.');
  }
  return json;
}

export async function saveDailyStudyGoalConfig(params: {
  goalType: 'TIME' | 'EXERCISES';
  targetMinutes: number;
  targetExercises: number;
}): Promise<{
  dailyGoalProgress: DailyStudyGoalSnapshot;
  newlyReachedGoal: boolean;
  streakDays: number;
}> {
  const safeMinutes = Math.max(15, Math.min(480, Math.round(params.targetMinutes)));
  const safeExercises = Math.max(1, Math.min(50, Math.round(params.targetExercises)));

  const res = await apiFetch('/api/dashboard/daily-goal/config', {
    method: 'PUT',
    body: JSON.stringify({
      goalType: params.goalType,
      targetMinutes: safeMinutes,
      targetExercises: safeExercises,
    }),
  });

  const { data: json, errorMessage } = await parseApiJson<{
    dailyGoalProgress: DailyStudyGoalSnapshot;
    newlyReachedGoal: boolean;
    streakDays: number;
  }>(res, 'Unable to save daily study goal.');
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to save daily study goal.');
  }

  notifyStudyProgressUpdated('goal_update');
  return json;
}

export async function saveDailyStudyGoalTarget(params: {
  dailyGoalMinutes: number;
  targetGrade: number;
}): Promise<DailyStudyGoalSnapshot | null> {
  const safeGoal = Math.max(15, Math.min(480, Math.round(params.dailyGoalMinutes)));
  const safeGrade = Math.max(10, Math.min(20, params.targetGrade || 16));

  const res = await apiFetch('/api/learning/goals', {
    method: 'PUT',
    body: JSON.stringify({
      dailyGoalMinutes: safeGoal,
      targetGrade: safeGrade,
    }),
  });

  const { errorMessage } = await parseApiJson(res, 'Unable to update daily study goal.');
  if (errorMessage) {
    throw new Error(errorMessage);
  }

  const snapshot = await fetchDailyStudyGoalSnapshot();
  notifyStudyProgressUpdated('goal_update');
  return snapshot;
}

export function subscribeDailyStudyGoalStream(
  onSnapshot: (snapshot: DailyStudyGoalSnapshot) => void
): () => void {
  let active = true;
  let controller: AbortController | null = null;
  let retryTimer: number | null = null;

  const connect = async () => {
    if (!active) return;
    controller = new AbortController();

    try {
      const res = await apiFetch('/api/dashboard/daily-goal/stream', {
        signal: controller.signal,
        headers: { Accept: 'text/event-stream' },
      });
      if (!res.ok || !res.body) {
        throw new Error('Daily goal stream unavailable');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (active) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const parsed = JSON.parse(raw) as DailyStudyGoalSnapshot;
              if (typeof parsed.dailyGoalMinutes === 'number') {
                onSnapshot(parsed);
              }
            } catch {
              // Skip malformed SSE frames
            }
          }
        }
      }
    } catch {
      // Gracefully retry when stream disconnects
    }

    if (active) {
      retryTimer = window.setTimeout(connect, 5000);
    }
  };

  void connect();

  return () => {
    active = false;
    controller?.abort();
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
    }
  };
}
