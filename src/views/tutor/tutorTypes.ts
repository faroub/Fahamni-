import { StudentProfile, TutorStructuredResponse } from '../../types';

export interface DbConversation {
  id: number;
  profileUid: string;
  title: string;
  subjectName: string;
  dialect: 'ar' | 'fr' | 'en';
  tone: 'socratic' | 'direct' | 'darija';
  isSaved: boolean;
  messageCount: number;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface GeneratedQuizArtifact {
  title: string;
  subjectName: string;
  summary: string;
  questions: {
    questionText: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  }[];
}

export interface GeneratedStudyPlanArtifact {
  title: string;
  targetLevel: string;
  summary: string;
  weeks: {
    weekTitle: string;
    focusGoal: string;
    keyChapters: string[];
    practiceMilestone: string;
  }[];
}

export interface GeneratedRevisionScheduleArtifact {
  title: string;
  summary: string;
  days: {
    dayLabel: string;
    durationMinutes: number;
    focusTopic: string;
    method: string;
  }[];
}

export interface ArtifactEnvelope {
  artifactType: 'QUIZ' | 'STUDY_PLAN' | 'REVISION_SCHEDULE';
  artifact: GeneratedQuizArtifact | GeneratedStudyPlanArtifact | GeneratedRevisionScheduleArtifact;
}

export interface DbMessage {
  id: number;
  conversationId: number;
  role: 'user' | 'assistant';
  content: string;
  structuredJson: (TutorStructuredResponse | ArtifactEnvelope) | null;
  attachmentName: string | null;
  attachmentMimeType: string | null;
  isAiGenerated: boolean;
  feedbackRating: number | null;
  createdAt: string;
  localImagePreview?: string;
}

export interface PendingAttachment {
  dataUrl: string;
  mimeType: string;
  name: string;
  sizeBytes: number;
  isPdf: boolean;
}

export interface PendingTutorRequest {
  prompt?: string;
  subject?: string;
}

export interface DailyAiUsage {
  usedToday: number;
  dailyLimit: number;
  remaining: number;
  isUnlimited: boolean;
}

export const SUBJECT_PILLS = [
  'Tous les modules',
  'Maths (رياضيات)',
  'Physique-Chimie',
  'Sciences Naturelles',
  'Philosophie',
  'Histoire-Géo & Arabe',
  'Informatique & Univ',
];

export const MATH_SHORTCUTS = [
  { label: '∫', insert: '\\int_{a}^{b} f(x)\\,dx' },
  { label: '∑', insert: '\\sum_{k=0}^{n} u_k' },
  { label: '√', insert: '\\sqrt{x}' },
  { label: 'π', insert: '\\pi' },
  { label: '∞', insert: '+\\infty' },
  { label: 'lim', insert: '\\lim_{x \\to +\\infty} ' },
  { label: 'eˣ', insert: 'e^{x}' },
  { label: 'ln', insert: '\\ln(x)' },
];

export function isArtifactEnvelope(
  json: DbMessage['structuredJson']
): json is ArtifactEnvelope {
  return Boolean(json && typeof json === 'object' && 'artifactType' in json && 'artifact' in json);
}

export function isTutorStructured(
  json: DbMessage['structuredJson']
): json is TutorStructuredResponse {
  return Boolean(json && typeof json === 'object' && 'steps' in json && Array.isArray((json as TutorStructuredResponse).steps));
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface SpeechRecognitionInstance {
  continuous?: boolean;
  interimResults?: boolean;
  lang?: string;
  start?: () => void;
  stop?: () => void;
  abort?: () => void;
  onstart?: () => void;
  onend?: () => void;
  onerror?: (e: { error?: string }) => void;
  onresult?: (e: { results: Array<Array<{ transcript?: string }>> }) => void;
}
