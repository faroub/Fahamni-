export interface StudyProgressEventDetail {
  source:
    | 'exercise'
    | 'mock_exam'
    | 'lesson'
    | 'study_session'
    | 'goal_update'
    | 'bookmark_update'
    | 'ai_quota';
  minutesAdded?: number;
  aiUsage?: {
    usedToday?: number;
    dailyLimit?: number;
    remaining?: number;
    isUnlimited?: boolean;
  };
  timestamp: number;
}

const CUSTOM_EVENT_NAME = 'fahamni:study-progress-updated';
const BROADCAST_CHANNEL_NAME = 'fahamni_study_progress_sync';

export function notifyStudyProgressUpdated(
  source: StudyProgressEventDetail['source'],
  minutesAdded?: number,
  aiUsage?: StudyProgressEventDetail['aiUsage']
): void {
  const detail: StudyProgressEventDetail = {
    source,
    minutesAdded,
    aiUsage,
    timestamp: Date.now(),
  };

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<StudyProgressEventDetail>(CUSTOM_EVENT_NAME, { detail }));
  }

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.postMessage(detail);
      channel.close();
    } catch {
      // Non-blocking if BroadcastChannel is restricted
    }
  }
}

export function subscribeStudyProgressUpdated(
  callback: (detail: StudyProgressEventDetail) => void
): () => void {
  const handleCustomEvent = (event: Event) => {
    const customEvent = event as CustomEvent<StudyProgressEventDetail>;
    if (customEvent.detail) {
      callback(customEvent.detail);
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener(CUSTOM_EVENT_NAME, handleCustomEvent);
  }

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.onmessage = (msg: MessageEvent<StudyProgressEventDetail>) => {
        if (msg.data && typeof msg.data.timestamp === 'number') {
          callback(msg.data);
        }
      };
    } catch {
      channel = null;
    }
  }

  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener(CUSTOM_EVENT_NAME, handleCustomEvent);
    }
    if (channel) {
      channel.close();
    }
  };
}
