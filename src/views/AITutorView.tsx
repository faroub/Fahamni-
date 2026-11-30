import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  BookOpenCheck,
  Brain,
  CalendarDays,
  Calculator,
  Camera,
  Check,
  CheckCircle2,
  Cpu,
  FileDown,
  FileText,
  FileUp,
  History,
  ImagePlus,
  Languages,
  LineChart,
  ListChecks,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  PlusCircle,
  SendHorizontal,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import {
  PedagogicDialect,
  PedagogicTone,
  StudentProfile,
  TutorStructuredResponse,
} from '../types';
import { MathText } from '../components/MathText';
import { apiFetch, parseApiJson } from '../lib/api';
import { triggerBlobDownload } from '../lib/i18n';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';

interface SpeechRecognitionResultLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionResultLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop?: () => void;
  abort?: () => void;
}

interface DailyAiUsage {
  usedToday: number;
  dailyLimit: number;
  remaining: number;
  planTier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
  resetsAtIso: string;
}

interface DbConversation {
  id: number;
  title: string;
  subjectName: string;
  dialect: PedagogicDialect;
  tone: PedagogicTone;
  isSaved: boolean;
  messageCount: number;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
}

interface GeneratedQuizArtifact {
  title: string;
  summary: string;
  questions: {
    questionType: string;
    prompt: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  }[];
}

interface GeneratedStudyPlanArtifact {
  title: string;
  summary: string;
  weeks: {
    weekLabel: string;
    focusGoal: string;
    keyChapters: string[];
    practiceMilestone: string;
  }[];
}

interface GeneratedRevisionScheduleArtifact {
  title: string;
  summary: string;
  days: {
    dayLabel: string;
    durationMinutes: number;
    focusTopic: string;
    method: string;
  }[];
}

interface ArtifactEnvelope {
  artifactType: 'QUIZ' | 'STUDY_PLAN' | 'REVISION_SCHEDULE';
  artifact: GeneratedQuizArtifact | GeneratedStudyPlanArtifact | GeneratedRevisionScheduleArtifact;
}

interface DbMessage {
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

interface PendingAttachment {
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

interface AITutorViewProps {
  profile: StudentProfile;
  pendingRequest?: PendingTutorRequest | null;
  onConsumePendingRequest?: () => void;
  onOpenExamArchive: () => void;
  onOpenUpgrade: () => void;
}

const SUBJECT_PILLS = [
  'Tous les modules',
  'Maths (رياضيات)',
  'Physique-Chimie',
  'Sciences Naturelles',
  'Philosophie',
  'Histoire-Géo & Arabe',
  'Informatique & Univ',
];

const MATH_SHORTCUTS = [
  { label: '∫', insert: '\\int_{a}^{b} f(x)\\,dx' },
  { label: '∑', insert: '\\sum_{k=0}^{n} u_k' },
  { label: '√', insert: '\\sqrt{x}' },
  { label: 'π', insert: '\\pi' },
  { label: '∞', insert: '+\\infty' },
  { label: 'lim', insert: '\\lim_{x \\to +\\infty} ' },
  { label: 'eˣ', insert: 'e^{x}' },
  { label: 'ln', insert: '\\ln(x)' },
];

function isArtifactEnvelope(
  json: DbMessage['structuredJson']
): json is ArtifactEnvelope {
  return Boolean(json && typeof json === 'object' && 'artifactType' in json && 'artifact' in json);
}

function isTutorStructured(
  json: DbMessage['structuredJson']
): json is TutorStructuredResponse {
  return Boolean(json && typeof json === 'object' && 'steps' in json && Array.isArray((json as TutorStructuredResponse).steps));
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AITutorView: React.FC<AITutorViewProps> = ({
  profile,
  pendingRequest,
  onConsumePendingRequest,
  onOpenExamArchive,
  onOpenUpgrade,
}) => {
  const [conversations, setConversations] = useState<DbConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<DbMessage[]>([]);
  const [usage, setUsage] = useState<DailyAiUsage | null>(null);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingMoreConvs, setLoadingMoreConvs] = useState(false);
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const [nextConvCursor, setNextConvCursor] = useState<{ updatedAt: string; id: number } | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [hasMoreOlderMessages, setHasMoreOlderMessages] = useState(false);
  const [oldestMessageId, setOldestMessageId] = useState<number | null>(null);
  const [subjectFilter, setSubjectFilter] = useState('Tous les modules');
  const [savedOnly, setSavedOnly] = useState(false);

  const [renamingConvId, setRenamingConvId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [inputText, setInputText] = useState('');
  const [pendingAttachment, setPendingAttachment] = useState<PendingAttachment | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [showCurveMap, setShowCurveMap] = useState<Record<number, boolean>>({});
  const [quizSelections, setQuizSelections] = useState<Record<string, number>>({});

  // Educational Artifact Generator Panel
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [generatorMode, setGeneratorMode] = useState<'QUIZ' | 'STUDY_PLAN' | 'REVISION_SCHEDULE'>('QUIZ');
  const [generatorTopic, setGeneratorTopic] = useState('');
  const [generatorLoading, setGeneratorLoading] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportedPdfSuccess, setExportedPdfSuccess] = useState(false);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const skipNextAutoScrollRef = useRef(false);
  const lastConsumedPromptRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const exportToastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort?.();
          recognitionRef.current.stop?.();
        } catch {
          // ignore cleanup errors
        }
        recognitionRef.current = null;
      }
      if (exportToastTimerRef.current !== null) {
        window.clearTimeout(exportToastTimerRef.current);
      }
    };
  }, []);

  const activeConversation = conversations.find((c) => c.id === activeConvId) ?? null;

  const studentInitials = profile.fullName
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('') || 'ST';

  const loadMessagesForConversation = useCallback(async (convId: number) => {
    setLoadingMessages(true);
    setHasMoreOlderMessages(false);
    setOldestMessageId(null);
    try {
      const res = await apiFetch(`/api/tutor/conversations/${convId}?limit=40`);
      const { data, errorMessage } = await parseApiJson<{
        messages?: DbMessage[];
        pagination?: { hasMoreOlder?: boolean; oldestMessageId?: number | null };
        conversation?: { messageCount?: number };
      }>(res, 'Unable to load messages.');
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Unable to load messages.');
      }
      const loadedMsgs = Array.isArray(data.messages) ? data.messages : [];
      skipNextAutoScrollRef.current = false;
      setMessages(loadedMsgs);
      setHasMoreOlderMessages(Boolean(data.pagination?.hasMoreOlder));
      setOldestMessageId(
        typeof data.pagination?.oldestMessageId === 'number'
          ? data.pagination.oldestMessageId
          : loadedMsgs.length > 0
            ? loadedMsgs[0].id
            : null
      );
      if (data.conversation && typeof data.conversation.messageCount === 'number') {
        const nextCount = data.conversation.messageCount;
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, messageCount: nextCount } : c))
        );
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to load conversation messages.');
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  const loadOlderMessages = useCallback(async () => {
    if (!activeConvId || !oldestMessageId || loadingOlderMessages || !hasMoreOlderMessages) return;
    setLoadingOlderMessages(true);
    try {
      const res = await apiFetch(
        `/api/tutor/conversations/${activeConvId}?limit=40&beforeMessageId=${oldestMessageId}`
      );
      const { data, errorMessage } = await parseApiJson<{
        messages?: DbMessage[];
        pagination?: { hasMoreOlder?: boolean; oldestMessageId?: number | null };
      }>(res, 'Unable to load older messages.');
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Unable to load older messages.');
      }
      const olderMsgs = Array.isArray(data.messages) ? data.messages : [];
      if (olderMsgs.length > 0) {
        skipNextAutoScrollRef.current = true;
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueOlder = olderMsgs.filter((m) => !existingIds.has(m.id));
          return [...uniqueOlder, ...prev];
        });
      }
      setHasMoreOlderMessages(Boolean(data.pagination?.hasMoreOlder));
      setOldestMessageId(
        typeof data.pagination?.oldestMessageId === 'number'
          ? data.pagination.oldestMessageId
          : olderMsgs.length > 0
            ? olderMsgs[0].id
            : null
      );
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to load older messages.');
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [activeConvId, oldestMessageId, loadingOlderMessages, hasMoreOlderMessages]);

  const loadMoreConversations = useCallback(async () => {
    if (!nextConvCursor || loadingMoreConvs || !hasMoreConversations) return;
    setLoadingMoreConvs(true);
    try {
      const params = new URLSearchParams({
        limit: '20',
        cursorUpdatedAt: nextConvCursor.updatedAt,
        cursorId: String(nextConvCursor.id),
      });
      const res = await apiFetch(`/api/tutor/conversations?${params.toString()}`);
      const { data, errorMessage } = await parseApiJson<{
        conversations?: DbConversation[];
        pagination?: { hasMore?: boolean; nextCursor?: { updatedAt: string; id: number } | null };
      }>(res, 'Unable to load more conversations.');
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Unable to load more conversations.');
      }
      const more = Array.isArray(data.conversations) ? data.conversations : [];
      setConversations((prev) => {
        const existingIds = new Set(prev.map((c) => c.id));
        const unique = more.filter((c) => !existingIds.has(c.id));
        return [...prev, ...unique];
      });
      setHasMoreConversations(Boolean(data.pagination?.hasMore));
      setNextConvCursor(data.pagination?.nextCursor ?? null);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to load more conversations.');
    } finally {
      setLoadingMoreConvs(false);
    }
  }, [nextConvCursor, loadingMoreConvs, hasMoreConversations]);

  const createNewSession = useCallback(
    async (opts?: { subjectName?: string; title?: string; dialect?: PedagogicDialect }) => {
      setApiError(null);
      try {
        const subject =
          opts?.subjectName && opts.subjectName !== 'Tous les modules'
            ? opts.subjectName
            : subjectFilter !== 'Tous les modules'
              ? subjectFilter
              : 'Maths (رياضيات)';

        const res = await apiFetch('/api/tutor/conversations', {
          method: 'POST',
          body: JSON.stringify({
            title: opts?.title,
            subjectName: subject,
            dialect: opts?.dialect ?? 'ar',
            tone: 'direct',
          }),
        });
        const { data, errorMessage } = await parseApiJson<{
          conversation?: DbConversation;
          messages?: DbMessage[];
        }>(res, 'Unable to create AI session.');
        if (errorMessage || !data?.conversation) {
          throw new Error(errorMessage || 'Unable to create AI session.');
        }

        const created = data.conversation;
        const createdMsgs = Array.isArray(data.messages) ? data.messages : [];
        setConversations((prev) => [created, ...prev]);
        setActiveConvId(created.id);
        skipNextAutoScrollRef.current = false;
        setMessages(createdMsgs);
        setHasMoreOlderMessages(false);
        setOldestMessageId(createdMsgs.length > 0 ? createdMsgs[0].id : null);
        return created;
      } catch (err) {
        setApiError(err instanceof Error ? err.message : 'Failed to create conversation.');
        return null;
      }
    },
    [subjectFilter]
  );

  // Initial load of persisted conversations & quota
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      setLoadingList(true);
      try {
        const res = await apiFetch('/api/tutor/conversations?limit=20');
        const { data, errorMessage } = await parseApiJson<{
          conversations?: DbConversation[];
          usage?: DailyAiUsage;
          pagination?: { hasMore?: boolean; nextCursor?: { updatedAt: string; id: number } | null };
        }>(res, 'Unable to load AI Tutor history.');
        if (errorMessage || !data) {
          throw new Error(errorMessage || 'Unable to load AI Tutor history.');
        }
        if (cancelled) return;

        const list = Array.isArray(data.conversations) ? data.conversations : [];
        if (data.usage) setUsage(data.usage);
        setHasMoreConversations(Boolean(data.pagination?.hasMore));
        setNextConvCursor(data.pagination?.nextCursor ?? null);

        if (list.length > 0) {
          setConversations(list);
          if (!pendingRequest?.prompt) {
            setActiveConvId(list[0].id);
            await loadMessagesForConversation(list[0].id);
          }
        } else if (!pendingRequest?.prompt) {
          const created = await createNewSession();
          if (created && !cancelled) {
            setActiveConvId(created.id);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setApiError(err instanceof Error ? err.message : 'Unable to connect to AI Tutor.');
        }
      } finally {
        if (!cancelled) setLoadingList(false);
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (skipNextAutoScrollRef.current) {
      skipNextAutoScrollRef.current = false;
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isSending, generatorLoading]);

  const sendMessage = useCallback(
    async (overrideText?: string, overrideConv?: DbConversation | null) => {
      const targetConv = overrideConv ?? activeConversation;
      const textToSend = (overrideText ?? inputText).trim();
      if (!textToSend && !pendingAttachment) return;

      let conv = targetConv;
      if (!conv) {
        conv = await createNewSession();
        if (!conv) return;
      }

      setApiError(null);
      const attachmentSnapshot = pendingAttachment;
      const tempUserMsgId = -Date.now();
      const optimisticUserMsg: DbMessage = {
        id: tempUserMsgId,
        conversationId: conv.id,
        role: 'user',
        content:
          textToSend ||
          (attachmentSnapshot?.isPdf
            ? `Analyse PDF : ${attachmentSnapshot.name}`
            : `Analyse image OCR : ${attachmentSnapshot?.name ?? 'Exercice'}`),
        structuredJson: null,
        attachmentName: attachmentSnapshot?.name ?? null,
        attachmentMimeType: attachmentSnapshot?.mimeType ?? null,
        isAiGenerated: false,
        feedbackRating: null,
        createdAt: new Date().toISOString(),
        localImagePreview:
          attachmentSnapshot && !attachmentSnapshot.isPdf ? attachmentSnapshot.dataUrl : undefined,
      };

      setMessages((prev) => [...prev, optimisticUserMsg]);
      if (!overrideText) setInputText('');
      setPendingAttachment(null);
      setIsSending(true);

      try {
        const recentHistory = messages.slice(-6).map((m) => ({
          role: m.role,
          text: isTutorStructured(m.structuredJson)
            ? `${m.structuredJson.intro} ${m.structuredJson.expressionLatex}`
            : m.content,
        }));

        const reqRand =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

        const response = await apiFetch('/api/tutor/solve', {
          method: 'POST',
          headers: {
            'Idempotency-Key': `tutor-solve-${conv.id}-${reqRand}`,
          },
          body: JSON.stringify({
            conversationId: conv.id,
            message: textToSend,
            subject: conv.subjectName,
            dialect: conv.dialect,
            tone: conv.tone,
            history: recentHistory,
            attachmentBase64: attachmentSnapshot?.dataUrl,
            attachmentMimeType: attachmentSnapshot?.mimeType,
            attachmentName: attachmentSnapshot?.name,
          }),
        });

        const { data, errorMessage } = await parseApiJson<
          TutorStructuredResponse & {
            usage?: DailyAiUsage;
            persisted?: {
              userMessageId?: number;
              assistantMessageId?: number;
              conversationTitle?: string;
              messageCount?: number;
            };
          }
        >(response, `Server error (${response.status})`);
        if (errorMessage || !data) {
          if (data?.usage) setUsage(data.usage);
          throw new Error(errorMessage || `Server error (${response.status})`);
        }

        if (data.usage) {
          setUsage(data.usage);
          notifyStudyProgressUpdated('ai_quota', undefined, data.usage);
        }

        const structured: TutorStructuredResponse = {
          intro: data.intro,
          expressionLatex: data.expressionLatex,
          steps: data.steps,
          geometricNote: data.geometricNote,
          trapWarning: data.trapWarning,
          followUpPrompt: data.followUpPrompt,
        };

        const persistedUserId = data.persisted?.userMessageId ?? tempUserMsgId;
        const persistedAssistantId = data.persisted?.assistantMessageId ?? Date.now();
        const nextTitle = data.persisted?.conversationTitle ?? conv.title;
        const nextMessageCount =
          typeof data.persisted?.messageCount === 'number'
            ? data.persisted.messageCount
            : conv.messageCount + 2;

        const aiMsg: DbMessage = {
          id: persistedAssistantId,
          conversationId: conv.id,
          role: 'assistant',
          content: structured.intro,
          structuredJson: structured,
          attachmentName: null,
          attachmentMimeType: null,
          isAiGenerated: true,
          feedbackRating: null,
          createdAt: new Date().toISOString(),
        };

        setMessages((prev) => [
          ...prev.map((m) => (m.id === tempUserMsgId ? { ...m, id: persistedUserId } : m)),
          aiMsg,
        ]);

        setConversations((prev) =>
          prev.map((c) =>
            c.id === conv!.id
              ? {
                  ...c,
                  title: nextTitle,
                  messageCount: nextMessageCount,
                  lastMessagePreview: optimisticUserMsg.content.slice(0, 120),
                  updatedAt: new Date().toISOString(),
                }
              : c
          )
        );
      } catch (err) {
        // Roll back optimistic message on failure so we never fake persistence
        setMessages((prev) => prev.filter((m) => m.id !== tempUserMsgId));
        setApiError(err instanceof Error ? err.message : 'Erreur lors de la résolution IA.');
      } finally {
        setIsSending(false);
      }
    },
    [activeConversation, inputText, pendingAttachment, messages, createNewSession]
  );

  // Auto-launch pending prompt coming from Dashboard / Practice / Roadmap
  useEffect(() => {
    const prompt = pendingRequest?.prompt;
    if (!prompt || loadingList || lastConsumedPromptRef.current === prompt) return;
    lastConsumedPromptRef.current = prompt;
    const runPending = async () => {
      const created = await createNewSession({
        subjectName: pendingRequest?.subject || 'Maths (رياضيات)',
        title: prompt.slice(0, 60),
      });
      onConsumePendingRequest?.();
      if (created) {
        await sendMessage(prompt, created);
      }
    };
    void runPending();
  }, [pendingRequest, loadingList, createNewSession, onConsumePendingRequest, sendMessage]);

  const handleSelectConversation = async (conv: DbConversation) => {
    setActiveConvId(conv.id);
    setApiError(null);
    await loadMessagesForConversation(conv.id);
  };

  const handlePatchConversation = async (
    convId: number,
    patch: Partial<Pick<DbConversation, 'title' | 'isSaved' | 'dialect' | 'tone' | 'subjectName'>>
  ) => {
    try {
      const res = await apiFetch(`/api/tutor/conversations/${convId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const { data, errorMessage } = await parseApiJson<{ conversation?: DbConversation }>(
        res,
        'Unable to update conversation.'
      );
      if (errorMessage || !data?.conversation) {
        throw new Error(errorMessage || 'Unable to update conversation.');
      }
      const updated = data.conversation;
      setConversations((prev) => prev.map((c) => (c.id === convId ? updated : c)));
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to update conversation.');
    }
  };

  const handleDeleteConversation = async (convId: number) => {
    try {
      const res = await apiFetch(`/api/tutor/conversations/${convId}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const { errorMessage } = await parseApiJson(res, 'Unable to delete conversation.');
        throw new Error(errorMessage || 'Unable to delete conversation.');
      }
      const remaining = conversations.filter((c) => c.id !== convId);
      setConversations(remaining);
      if (activeConvId === convId) {
        if (remaining.length > 0) {
          setActiveConvId(remaining[0].id);
          await loadMessagesForConversation(remaining[0].id);
        } else {
          setActiveConvId(null);
          setMessages([]);
          await createNewSession();
        }
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Failed to delete conversation.');
    }
  };

  const handleFeedback = async (messageId: number, rating: 1 | -1) => {
    if (messageId <= 0) return;
    const current = messages.find((m) => m.id === messageId)?.feedbackRating ?? null;
    const nextRating: 1 | -1 | null = current === rating ? null : rating;

    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, feedbackRating: nextRating } : m))
    );

    try {
      const res = await apiFetch(`/api/tutor/messages/${messageId}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ rating: nextRating }),
      });
      if (!res.ok) {
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, feedbackRating: current } : m))
        );
      }
    } catch {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, feedbackRating: current } : m))
      );
    }
  };

  const handleGenerateArtifact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!generatorTopic.trim()) return;

    let conv = activeConversation;
    if (!conv) {
      conv = await createNewSession();
      if (!conv) return;
    }

    setGeneratorLoading(true);
    setApiError(null);
    try {
      const artifactRand =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      const res = await apiFetch('/api/tutor/generate-artifact', {
        method: 'POST',
        headers: {
          'Idempotency-Key': `tutor-artifact-${conv.id}-${artifactRand}`,
        },
        body: JSON.stringify({
          mode: generatorMode,
          subject: conv.subjectName,
          topic: generatorTopic.trim(),
          dialect: conv.dialect,
          conversationId: conv.id,
        }),
      });
      const { data, errorMessage } = await parseApiJson<{
        usage?: DailyAiUsage;
        persisted?: { conversationTitle?: string; messageCount?: number };
      }>(res, `Generator failed (${res.status}).`);
      if (errorMessage || !data) {
        if (data?.usage) setUsage(data.usage);
        throw new Error(errorMessage || `Generator failed (${res.status}).`);
      }

      if (data.usage) {
        setUsage(data.usage);
        notifyStudyProgressUpdated('ai_quota', undefined, data.usage);
      }
      setGeneratorOpen(false);
      setGeneratorTopic('');
      await loadMessagesForConversation(conv.id);
      if (data.persisted?.conversationTitle || typeof data.persisted?.messageCount === 'number') {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conv!.id
              ? {
                  ...c,
                  title: data.persisted?.conversationTitle ?? c.title,
                  messageCount:
                    typeof data.persisted?.messageCount === 'number'
                      ? data.persisted.messageCount
                      : c.messageCount + 2,
                  updatedAt: new Date().toISOString(),
                }
              : c
          )
        );
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to generate educational material.');
    } finally {
      setGeneratorLoading(false);
    }
  };

  const handleAttachmentPick = (e: React.ChangeEvent<HTMLInputElement>, expectedKind: 'image' | 'pdf') => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      setApiError('Attachment exceeds the 10 MB limit.');
      return;
    }
    const isPdf = expectedKind === 'pdf' || file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (expectedKind === 'pdf' && !isPdf) {
      setApiError('Please select a valid .pdf document.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setApiError(null);
        setPendingAttachment({
          dataUrl: reader.result,
          mimeType: isPdf ? 'application/pdf' : file.type || 'image/jpeg',
          name: file.name,
          sizeBytes: file.size,
          isPdf,
        });
      }
    };
    reader.onerror = () => {
      setApiError('Unable to read the selected local file.');
    };
    reader.readAsDataURL(file);
  };

  const handleVoiceDictation = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setApiError('La dictée vocale navigateur (Web Speech API) n’est pas supportée dans cet environnement.');
      return;
    }

    if (isListening) {
      try {
        recognitionRef.current?.stop?.();
      } catch {
        // ignore stop error
      }
      recognitionRef.current = null;
      setIsListening(false);
      return;
    }

    const recognition = new SpeechRec();
    recognitionRef.current = recognition;
    const dialect = activeConversation?.dialect ?? 'ar';
    recognition.lang = dialect === 'ar' ? 'ar-DZ' : dialect === 'fr' ? 'fr-FR' : 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    setIsListening(true);
    setApiError(null);

    recognition.onresult = (ev: SpeechRecognitionResultLike) => {
      const transcript = ev.results?.[0]?.[0]?.transcript ?? '';
      if (transcript) {
        setInputText((prev) => `${prev}${prev ? ' ' : ''}${transcript}`);
      }
      recognitionRef.current = null;
      setIsListening(false);
    };
    recognition.onerror = () => {
      recognitionRef.current = null;
      setIsListening(false);
      setApiError('Microphone inaccessible ou autorisation refusée.');
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
    };
    recognition.start();
  };

  const handleInsertMath = (snippet: string) => {
    setInputText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}$${snippet}$ `);
  };

  const handleExportPdf = useCallback(async () => {
    if (!activeConversation || exportingPdf || messages.length === 0) return;
    setExportingPdf(true);
    setExportedPdfSuccess(false);
    setApiError(null);

    try {
      const res = await apiFetch(`/api/tutor/conversations/${activeConversation.id}/export-pdf`);
      if (!res.ok) {
        const { errorMessage } = await parseApiJson(res, 'Unable to export conversation as PDF.');
        throw new Error(errorMessage || 'Unable to export conversation as PDF.');
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const filenameMatch = disposition.match(/filename="([^"]+)"/i);
      const filename = filenameMatch?.[1] || `fahamni-tutor-session-${activeConversation.id}.pdf`;

      triggerBlobDownload(blob, filename);

      setExportedPdfSuccess(true);
      if (exportToastTimerRef.current !== null) {
        window.clearTimeout(exportToastTimerRef.current);
      }
      exportToastTimerRef.current = window.setTimeout(() => {
        setExportedPdfSuccess(false);
        exportToastTimerRef.current = null;
      }, 2600);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to export conversation as PDF.');
    } finally {
      setExportingPdf(false);
    }
  }, [activeConversation, exportingPdf, messages.length]);

  const filteredConversations = conversations.filter((c) => {
    if (savedOnly && !c.isSaved) return false;
    if (subjectFilter !== 'Tous les modules' && c.subjectName !== subjectFilter) return false;
    return true;
  });

  const usagePercent =
    usage && usage.dailyLimit > 0
      ? Math.min(100, Math.round((usage.usedToday / usage.dailyLimit) * 100))
      : 0;

  return (
    <div className="grid grid-cols-12 min-h-[calc(100vh-4rem)] p-4 md:p-6 gap-6 max-w-[1720px] mx-auto w-full">
      {/* LEFT PANEL: Persistent Session Navigator & Quota */}
      <aside className="col-span-12 lg:col-span-4 xl:col-span-3 flex flex-col gap-4">
        <button
          type="button"
          onClick={() => createNewSession()}
          className="w-full flex items-center justify-between px-5 py-4 rounded-xl bg-primary-container text-on-primary hover:bg-primary transition-all shadow-[0_4px_16px_rgba(36,89,211,0.24)] group active:scale-[0.99] cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <PlusCircle className="w-6 h-6 group-hover:rotate-12 transition-transform" />
            <span className="text-base font-bold">New AI Session</span>
          </div>
          <span className="text-[11px] bg-surface-container-lowest/20 px-2 py-0.5 rounded-full text-on-primary font-semibold flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-secondary-container animate-ping" />
            Live DB
          </span>
        </button>

        {/* Daily AI Quota Meter */}
        {usage && (
          <div className="bg-surface-container-lowest p-4 rounded-2xl shadow-sm flex flex-col gap-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-on-surface flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-primary" />
                Quota IA Quotidien
              </span>
              <span className="px-2 py-0.5 rounded-full bg-primary-fixed text-primary text-[10px] font-bold">
                {usage.planTier}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-surface-container overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  usage.remaining <= 2 ? 'bg-error' : 'bg-primary'
                }`}
                style={{ width: `${usagePercent}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-on-surface-variant">
              <span className="font-code-formula font-semibold">
                {usage.usedToday} / {usage.dailyLimit} requêtes
              </span>
              {usage.planTier === 'FREE' ? (
                <button
                  type="button"
                  onClick={onOpenUpgrade}
                  className="font-bold text-primary hover:underline cursor-pointer"
                >
                  Passer Pro →
                </button>
              ) : (
                <span className="text-secondary font-semibold">{usage.remaining} restantes</span>
              )}
            </div>
          </div>
        )}

        {/* Pedagogical Filter Console */}
        <div className="bg-surface-container-lowest p-4 rounded-2xl shadow-sm flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-on-surface-variant px-1">
              <span className="text-[11px] uppercase tracking-wider font-bold flex items-center gap-1.5">
                <Languages className="w-4 h-4 text-primary" />
                Pedagogic Dialect
              </span>
              <span className="text-[11px] text-secondary font-bold">AR · FR · EN</span>
            </div>
            <div className="grid grid-cols-3 gap-1 bg-surface-container-low p-1 rounded-xl">
              {[
                { id: 'ar' as const, label: 'العربية', sub: 'Darja / Fusha' },
                { id: 'fr' as const, label: 'Français', sub: 'Officiel BAC' },
                { id: 'en' as const, label: 'English', sub: 'STEM Terms' },
              ].map((d) => (
                <button
                  key={d.id}
                  type="button"
                  disabled={!activeConversation}
                  onClick={() =>
                    activeConversation &&
                    handlePatchConversation(activeConversation.id, { dialect: d.id })
                  }
                  className={`py-1.5 px-2 rounded-lg text-xs transition-all flex flex-col items-center cursor-pointer ${
                    activeConversation?.dialect === d.id
                      ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <span>{d.label}</span>
                  <span className="text-[9px] font-normal text-on-surface-variant">{d.sub}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold px-1">
              Disciplinary Fields
            </span>
            <div className="flex flex-wrap gap-1.5">
              {SUBJECT_PILLS.map((pill) => (
                <button
                  key={pill}
                  type="button"
                  onClick={() => {
                    setSubjectFilter(pill);
                    if (pill !== 'Tous les modules' && activeConversation) {
                      handlePatchConversation(activeConversation.id, { subjectName: pill });
                    }
                  }}
                  className={`px-2.5 py-1.5 rounded-full text-[11px] transition-all cursor-pointer ${
                    subjectFilter === pill
                      ? 'bg-primary-container text-on-primary font-semibold shadow-xs'
                      : 'bg-surface-container-low hover:bg-surface-container text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  {pill}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Persisted Conversation History (Save / Rename / Delete) */}
        <div className="bg-surface-container-lowest p-4 rounded-2xl shadow-sm flex flex-col flex-1 gap-3">
          <div className="flex items-center justify-between px-1 gap-2">
            <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold flex items-center gap-1.5">
              <History className="w-4 h-4" />
              History ({filteredConversations.length})
            </span>
            <button
              type="button"
              onClick={() => setSavedOnly((v) => !v)}
              className={`px-2.5 py-1 rounded-full text-[10px] font-bold flex items-center gap-1 transition-colors cursor-pointer ${
                savedOnly
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-low text-on-surface-variant hover:text-primary'
              }`}
            >
              <Bookmark className={`w-3 h-3 ${savedOnly ? 'fill-current' : ''}`} />
              <span>Saved</span>
            </button>
          </div>

          {loadingList ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>Loading conversations...</span>
            </div>
          ) : filteredConversations.length === 0 ? (
            <div className="p-4 rounded-xl bg-surface-container-low text-xs text-on-surface-variant text-center">
              {savedOnly
                ? 'No saved conversations yet. Click the bookmark icon on any session to pin it.'
                : 'No conversations in this subject yet. Start a new AI session above.'}
            </div>
          ) : (
            <div className="flex flex-col gap-2 overflow-y-auto max-h-[380px] pe-1">
              {filteredConversations.map((conv) => {
                const isSelected = conv.id === activeConvId;
                const isRenaming = renamingConvId === conv.id;
                return (
                  <div
                    key={conv.id}
                    className={`w-full text-start p-3 rounded-xl transition-all relative shadow-xs ${
                      isSelected
                        ? 'bg-surface-container-low ring-1 ring-primary/30'
                        : 'bg-surface-bright hover:bg-surface-container-low'
                    }`}
                  >
                    {isSelected && (
                      <div className="w-1 absolute start-1 top-3 bottom-3 rounded-full bg-primary" />
                    )}
                    <div className={isSelected ? 'ps-2' : ''}>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span className="text-[10px] text-primary uppercase font-bold tracking-wider truncate">
                          {conv.subjectName}
                        </span>
                        <span className="text-[10px] text-on-surface-variant shrink-0">
                          {formatShortDate(conv.updatedAt)}
                        </span>
                      </div>

                      {isRenaming ? (
                        <div className="flex items-center gap-1 my-1">
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && renameDraft.trim()) {
                                handlePatchConversation(conv.id, { title: renameDraft.trim() });
                                setRenamingConvId(null);
                              } else if (e.key === 'Escape') {
                                setRenamingConvId(null);
                              }
                            }}
                            autoFocus
                            className="flex-1 min-w-0 px-2 py-1 rounded bg-surface-container-lowest text-xs text-on-surface border border-primary/40 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              if (renameDraft.trim()) {
                                handlePatchConversation(conv.id, { title: renameDraft.trim() });
                              }
                              setRenamingConvId(null);
                            }}
                            className="p-1 rounded bg-primary text-on-primary cursor-pointer"
                            aria-label="Save title"
                            title="Save title"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingConvId(null)}
                            className="p-1 rounded bg-surface-container text-on-surface cursor-pointer"
                            aria-label="Cancel rename"
                            title="Cancel"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleSelectConversation(conv)}
                          className="w-full text-start cursor-pointer"
                        >
                          <h4 className="text-sm font-bold text-on-surface line-clamp-1 leading-snug">
                            {conv.title}
                          </h4>
                          <p className="text-xs text-on-surface-variant mt-0.5 line-clamp-1">
                            {conv.lastMessagePreview || 'Ready for your question...'}
                          </p>
                        </button>
                      )}

                      <div className="flex items-center justify-end gap-1 mt-2 pt-1.5 border-t border-outline-variant/20">
                        <button
                          type="button"
                          onClick={() =>
                            handlePatchConversation(conv.id, { isSaved: !conv.isSaved })
                          }
                          aria-label={conv.isSaved ? 'Remove from saved' : 'Save conversation'}
                          title={conv.isSaved ? 'Remove from saved' : 'Save conversation'}
                          className={`p-1 rounded transition-colors cursor-pointer ${
                            conv.isSaved
                              ? 'text-primary bg-primary-fixed'
                              : 'text-on-surface-variant hover:text-primary'
                          }`}
                        >
                          <Bookmark className={`w-3.5 h-3.5 ${conv.isSaved ? 'fill-current' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingConvId(conv.id);
                            setRenameDraft(conv.title);
                          }}
                          aria-label="Rename conversation"
                          title="Rename conversation"
                          className="p-1 rounded text-on-surface-variant hover:text-primary cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteConversation(conv.id)}
                          aria-label="Delete conversation"
                          title="Delete conversation"
                          className="p-1 rounded text-on-surface-variant hover:text-error cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {hasMoreConversations && (
                <button
                  type="button"
                  onClick={() => void loadMoreConversations()}
                  disabled={loadingMoreConvs}
                  className="w-full py-2 px-3 rounded-xl bg-surface-container-low hover:bg-surface-container text-xs font-bold text-primary transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {loadingMoreConvs ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : null}
                  <span>{loadingMoreConvs ? 'Chargement...' : 'Charger plus'}</span>
                </button>
              )}
            </div>
          )}

          <div className="mt-auto p-3.5 rounded-xl bg-surface-container-high text-on-surface flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Cpu className="w-4 h-4 text-primary" />
                <span className="text-xs font-bold text-primary">Student Context Active</span>
              </div>
              <span className="text-[10px] bg-surface-container-lowest px-2 py-0.5 rounded text-on-surface font-semibold">
                {profile.educationLevel ?? 'BAC'}
              </span>
            </div>
            <p className="text-[11px] text-on-surface-variant leading-relaxed">
              Calibrated for <strong>{profile.branch}</strong> · Goal{' '}
              <strong>{profile.targetGrade}/20</strong> · {profile.dailyGoalMinutes ?? 90} min/day.
            </p>
          </div>
        </div>
      </aside>

      {/* CENTER & RIGHT: Interactive AI Pedagogic Canvas */}
      <section className="col-span-12 lg:col-span-8 xl:col-span-9 flex flex-col gap-4">
        {/* Session Header & Tone Switcher */}
        <div className="bg-surface-container-lowest p-4 md:p-5 rounded-2xl shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex flex-col gap-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary text-xs font-bold">
                <Brain className="w-3.5 h-3.5" />
                FAHAMNI AI Tutor
              </div>
              <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold">
                AI-Generated Guidance · Distinct from Official Ministry Corrections
              </span>
            </div>
            <h1 className="text-lg md:text-xl font-bold text-on-surface truncate">
              {activeConversation?.title ?? 'FAHAMNI AI Tutor Studio'}
            </h1>
          </div>

          <div className="flex flex-wrap items-end gap-3 shrink-0">
            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-on-surface-variant font-bold">
                Pedagogical Tone
              </span>
              <div className="inline-flex bg-surface-container-low p-1 rounded-xl gap-1">
                {[
                  { id: 'socratic' as const, label: 'Socratique' },
                  { id: 'direct' as const, label: 'Direct & Détaillé' },
                  { id: 'darija' as const, label: 'Darija Algérienne' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    disabled={!activeConversation}
                    onClick={() =>
                      activeConversation &&
                      handlePatchConversation(activeConversation.id, { tone: t.id })
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                      activeConversation?.tone === t.id
                        ? 'font-bold bg-surface-container-lowest text-primary shadow-xs'
                        : 'font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleExportPdf()}
              disabled={!activeConversation || messages.length === 0 || exportingPdf}
              title="Exporter cette conversation en PDF pour révision hors ligne"
              className="h-[38px] px-3.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-on-surface text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {exportingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin text-primary" />
              ) : exportedPdfSuccess ? (
                <Check className="w-4 h-4 text-secondary" />
              ) : (
                <FileDown className="w-4 h-4 text-primary" />
              )}
              <span>
                {exportingPdf
                  ? 'Exporting...'
                  : exportedPdfSuccess
                    ? 'PDF Exported'
                    : 'Export PDF'}
              </span>
            </button>
          </div>
        </div>

        {/* AI Educational Generators Quick Bar */}
        <div className="bg-surface-container-lowest px-4 py-3 rounded-2xl shadow-sm flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-primary" />
              Générateurs Pédagogiques IA :
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'QUIZ', label: 'Générer un Quiz', icon: ListChecks },
                  { id: 'STUDY_PLAN', label: "Plan d'Étude", icon: BookOpenCheck },
                  { id: 'REVISION_SCHEDULE', label: 'Planning Révision 7j', icon: CalendarDays },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = generatorOpen && generatorMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (active) {
                        setGeneratorOpen(false);
                      } else {
                        setGeneratorMode(item.id);
                        setGeneratorOpen(true);
                      }
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                      active
                        ? 'bg-primary text-on-primary shadow-xs'
                        : 'bg-surface-container-low hover:bg-primary-fixed text-primary'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {generatorOpen && (
            <form
              onSubmit={handleGenerateArtifact}
              className="p-3.5 rounded-xl bg-surface-container-low flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
            >
              <input
                type="text"
                value={generatorTopic}
                onChange={(e) => setGeneratorTopic(e.target.value)}
                placeholder={
                  generatorMode === 'QUIZ'
                    ? 'Chapitre du Quiz (ex: Nombres Complexes, Dipôle RC, Synthèse des Protéines)...'
                    : generatorMode === 'STUDY_PLAN'
                      ? "Objectif du Plan d'Étude (ex: Maîtriser l'Analyse BAC en 4 semaines)..."
                      : 'Thème du Planning 7 Jours (ex: Révision intensive Chimie Organique)...'
                }
                className="flex-1 h-10 px-3.5 rounded-xl bg-surface-container-lowest text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/25"
              />
              <button
                type="submit"
                disabled={generatorLoading || !generatorTopic.trim()}
                className="h-10 px-4 rounded-xl bg-primary text-on-primary text-xs font-bold disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                {generatorLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                <span>Générer avec FAHAMNI IA</span>
              </button>
            </form>
          )}
        </div>

        {/* Conversation Stream */}
        <div className="bg-surface-container-lowest p-4 md:p-6 rounded-2xl shadow-sm flex flex-col gap-6 flex-1 overflow-y-auto max-h-[620px]">
          {!loadingMessages && hasMoreOlderMessages && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void loadOlderMessages()}
                disabled={loadingOlderMessages}
                className="px-4 py-1.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-xs font-bold text-primary transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {loadingOlderMessages ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <History className="w-3.5 h-3.5" />
                )}
                <span>
                  {loadingOlderMessages
                    ? 'Chargement...'
                    : 'Charger les messages précédents'}
                </span>
              </button>
            </div>
          )}
          {loadingMessages ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>Chargement de la session...</span>
            </div>
          ) : (
            messages.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex items-start justify-end gap-3 max-w-4xl ms-auto w-full">
                  <div className="flex flex-col items-end gap-1.5 max-w-2xl">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-on-surface-variant">
                        {profile.shortName} • {profile.educationLevel ?? 'BAC'} {profile.branch}
                      </span>
                      <span className="text-[10px] bg-surface-container px-2 py-0.5 rounded-full text-on-surface font-semibold font-code-formula">
                        {formatTime(msg.createdAt)}
                      </span>
                    </div>
                    <div
                      dir={/[\u0600-\u06FF]/.test(msg.content) ? 'rtl' : 'ltr'}
                      className={`bg-surface-container-high text-on-surface p-4 rounded-2xl shadow-xs leading-relaxed text-sm md:text-[15px] ${
                        /[\u0600-\u06FF]/.test(msg.content) ? 'text-right font-arabic' : 'text-left'
                      }`}
                    >
                      {msg.localImagePreview && (
                        <img
                          src={msg.localImagePreview}
                          alt="Uploaded exercise"
                          className="max-h-44 rounded-xl mb-3 object-contain bg-surface-container-lowest p-1"
                        />
                      )}
                      {msg.attachmentName && (
                        <div className="mb-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-container-lowest text-primary text-xs font-bold">
                          <FileText className="w-3.5 h-3.5 shrink-0" />
                          <span>{msg.attachmentName}</span>
                        </div>
                      )}
                      <MathText text={msg.content} />
                    </div>
                  </div>
                  <div className="w-9 h-9 rounded-xl bg-primary text-on-primary flex items-center justify-center font-bold text-xs shrink-0 shadow-xs">
                    {studentInitials}
                  </div>
                </div>
              ) : (
                <div key={msg.id} className="flex items-start gap-3.5 max-w-4xl me-auto w-full">
                  <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center shrink-0 shadow-md">
                    <Brain className="w-5 h-5" />
                  </div>
                  <div className="flex flex-col gap-3 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-primary">FAHAMNI AI Tutor</span>
                        {msg.isAiGenerated && (
                          <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200/80 text-[10px] font-bold tracking-wide">
                            Généré par IA · Non Officiel
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-on-surface-variant font-code-formula">
                        {formatTime(msg.createdAt)}
                      </span>
                    </div>

                    {/* Case 1: Generated Educational Artifact (Quiz / Study Plan / Revision Schedule) */}
                    {isArtifactEnvelope(msg.structuredJson) ? (
                      <div className="bg-surface-bright p-5 rounded-2xl shadow-sm flex flex-col gap-4 border border-indigo-200/60">
                        <div className="flex flex-col gap-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-700">
                            {msg.structuredJson.artifactType === 'QUIZ'
                              ? 'Quiz Interactif Généré par IA'
                              : msg.structuredJson.artifactType === 'STUDY_PLAN'
                                ? "Plan d'Étude Personnalisé IA"
                                : 'Planning de Révision Ebbinghaus (7 Jours)'}
                          </span>
                          <h3 className="text-base font-bold text-on-surface">
                            {msg.structuredJson.artifact.title}
                          </h3>
                          <p className="text-xs text-on-surface-variant leading-relaxed">
                            <MathText text={msg.structuredJson.artifact.summary} />
                          </p>
                        </div>

                        {msg.structuredJson.artifactType === 'QUIZ' &&
                          'questions' in msg.structuredJson.artifact && (
                            <div className="flex flex-col gap-3.5">
                              {msg.structuredJson.artifact.questions.map((q, qIdx) => {
                                const selKey = `${msg.id}-${qIdx}`;
                                const chosen = quizSelections[selKey];
                                const answered = chosen !== undefined;
                                return (
                                  <div
                                    key={qIdx}
                                    className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-2.5"
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <p className="text-xs sm:text-sm font-bold text-on-surface">
                                        {qIdx + 1}. <MathText text={q.prompt} />
                                      </p>
                                      <span className="px-2 py-0.5 rounded bg-surface-container text-[10px] font-bold text-on-surface-variant shrink-0">
                                        {q.questionType}
                                      </span>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                      {q.options.map((opt, optIdx) => {
                                        const isPicked = chosen === optIdx;
                                        const isRight = q.correctIndex === optIdx;
                                        let cls =
                                          'bg-surface-container-low hover:bg-surface-container text-on-surface';
                                        if (answered) {
                                          if (isRight) {
                                            cls =
                                              'bg-secondary-container text-on-secondary-container ring-1 ring-secondary';
                                          } else if (isPicked && !isRight) {
                                            cls =
                                              'bg-error-container text-on-error-container ring-1 ring-error';
                                          }
                                        }
                                        return (
                                          <button
                                            key={optIdx}
                                            type="button"
                                            onClick={() =>
                                              setQuizSelections((prev) => ({
                                                ...prev,
                                                [selKey]: optIdx,
                                              }))
                                            }
                                            className={`p-2.5 rounded-lg text-start text-xs font-medium transition-all cursor-pointer ${cls}`}
                                          >
                                            <MathText text={opt} />
                                          </button>
                                        );
                                      })}
                                    </div>
                                    {answered && (
                                      <div className="p-2.5 rounded-lg bg-surface-container-low text-xs text-on-surface-variant leading-relaxed">
                                        <strong className="text-primary">Explication : </strong>
                                        <MathText text={q.explanation} />
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                        {msg.structuredJson.artifactType === 'STUDY_PLAN' &&
                          'weeks' in msg.structuredJson.artifact && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              {msg.structuredJson.artifact.weeks.map((wk, wIdx) => (
                                <div
                                  key={wIdx}
                                  className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-2"
                                >
                                  <span className="text-xs font-bold text-primary">
                                    {wk.weekLabel} — {wk.focusGoal}
                                  </span>
                                  <ul className="list-disc ps-4 text-xs text-on-surface-variant space-y-1">
                                    {wk.keyChapters.map((ch, cIdx) => (
                                      <li key={cIdx}>{ch}</li>
                                    ))}
                                  </ul>
                                  <span className="text-[11px] font-semibold text-secondary">
                                    Objectif : {wk.practiceMilestone}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                        {msg.structuredJson.artifactType === 'REVISION_SCHEDULE' &&
                          'days' in msg.structuredJson.artifact && (
                            <div className="divide-y divide-outline-variant/25 rounded-xl bg-surface-container-lowest px-4">
                              {msg.structuredJson.artifact.days.map((d, dIdx) => (
                                <div
                                  key={dIdx}
                                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                                >
                                  <div>
                                    <span className="font-bold text-on-surface block">
                                      {d.dayLabel} · {d.focusTopic}
                                    </span>
                                    <span className="text-on-surface-variant">{d.method}</span>
                                  </div>
                                  <span className="px-2.5 py-1 rounded-lg bg-primary-fixed text-primary font-code-formula text-xs font-bold shrink-0 self-start sm:self-auto">
                                    {d.durationMinutes} min
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                      </div>
                    ) : isTutorStructured(msg.structuredJson) ? (
                      /* Case 2: Structured Step-by-Step AI Tutoring Solution */
                      <div className="bg-surface-bright p-5 md:p-6 rounded-2xl shadow-sm flex flex-col gap-5">
                        <p className="text-sm md:text-[15px] text-on-surface leading-relaxed">
                          <MathText text={msg.structuredJson.intro} />
                        </p>

                        {msg.structuredJson.expressionLatex && (
                          <div className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col items-center justify-center gap-2 text-center">
                            <span className="text-[11px] text-on-surface-variant font-bold uppercase tracking-wider">
                              Expression Analytique Ciblée
                            </span>
                            <div className="text-lg md:text-xl text-primary font-bold overflow-x-auto max-w-full">
                              <MathText
                                text={msg.structuredJson.expressionLatex}
                                pureLatex
                                displayMode
                              />
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-3.5">
                          {msg.structuredJson.steps.map((step, sIdx) => (
                            <div
                              key={sIdx}
                              className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-bold text-primary flex items-center gap-2">
                                  <span className="w-5 h-5 rounded-full bg-primary-container text-on-primary flex items-center justify-center text-[11px] font-bold shrink-0">
                                    {sIdx + 1}
                                  </span>
                                  {step.title}
                                </span>
                                <span className="text-[10px] px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container font-bold">
                                  {step.badge}
                                </span>
                              </div>
                              <p className="text-xs sm:text-[13px] text-on-surface-variant leading-relaxed">
                                <MathText text={step.explanation} />
                              </p>
                              {step.formulaLatex && (
                                <div className="p-3 rounded-lg bg-surface-container-low overflow-x-auto">
                                  <MathText
                                    text={step.formulaLatex}
                                    pureLatex
                                    className="text-sm font-bold text-primary"
                                  />
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                        {showCurveMap[msg.id] && (
                          <div className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-3">
                            <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                              <LineChart className="w-4 h-4 text-primary" />
                              Schéma de Comportement Analytique
                            </span>
                            <svg
                              viewBox="0 0 420 150"
                              className="w-full h-36 bg-surface-container-low/60 rounded-lg"
                            >
                              <line x1="30" y1="120" x2="395" y2="120" stroke="#737685" strokeWidth="1" />
                              <line x1="90" y1="15" x2="90" y2="140" stroke="#737685" strokeWidth="1" />
                              <line
                                x1="30"
                                y1="128"
                                x2="240"
                                y2="128"
                                stroke="#006b58"
                                strokeDasharray="4 4"
                                strokeWidth="1.2"
                              />
                              <path
                                d="M 35 127 C 70 126, 95 122, 130 112 C 190 95, 250 68, 355 20"
                                fill="none"
                                stroke="#2459d3"
                                strokeWidth="2.5"
                                strokeLinecap="round"
                              />
                              <circle cx="90" cy="120" r="3.5" fill="#006b58" />
                            </svg>
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="p-3 rounded-xl bg-surface-container-low text-xs text-on-surface-variant leading-relaxed">
                            <span className="font-bold text-primary block mb-1">
                              Interprétation Pédagogique
                            </span>
                            <MathText text={msg.structuredJson.geometricNote} />
                          </div>
                          <div className="p-3 rounded-xl bg-error-container/40 text-xs text-on-error-container leading-relaxed">
                            <span className="font-bold block mb-1">Piège d&apos;Examen à Éviter</span>
                            <MathText text={msg.structuredJson.trapWarning} />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                sendMessage((msg.structuredJson as TutorStructuredResponse).followUpPrompt)
                              }
                              className="px-3 py-1.5 rounded-lg bg-primary-fixed text-on-primary-fixed text-xs font-semibold hover:bg-primary-fixed-dim transition-colors flex items-center gap-1.5 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>{msg.structuredJson.followUpPrompt}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setShowCurveMap((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                              }
                              className="px-3 py-1.5 rounded-lg bg-surface-container text-on-surface text-xs font-semibold hover:bg-surface-container-high transition-colors flex items-center gap-1.5 cursor-pointer"
                            >
                              <LineChart className="w-3.5 h-3.5 text-primary" />
                              <span>{showCurveMap[msg.id] ? 'Masquer Courbe' : 'Tracer Courbe'}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      /* Case 3: Plain Welcome / Narrative Message */
                      <div className="bg-surface-bright p-4 rounded-2xl text-sm text-on-surface leading-relaxed">
                        <MathText text={msg.content} />
                      </div>
                    )}

                    {/* Persisted Feedback Controls for AI-generated messages */}
                    {msg.isAiGenerated && msg.id > 0 && (
                      <div className="flex items-center gap-2 text-[11px] text-on-surface-variant">
                        <span>Cette explication vous a-t-elle aidé ?</span>
                        <button
                          type="button"
                          onClick={() => handleFeedback(msg.id, 1)}
                          className={`px-2 py-1 rounded-lg flex items-center gap-1 transition-colors cursor-pointer ${
                            msg.feedbackRating === 1
                              ? 'bg-secondary-container text-on-secondary-container font-bold'
                              : 'bg-surface-container-low hover:bg-surface-container'
                          }`}
                        >
                          <ThumbsUp className="w-3 h-3" />
                          <span>Utile</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleFeedback(msg.id, -1)}
                          className={`px-2 py-1 rounded-lg flex items-center gap-1 transition-colors cursor-pointer ${
                            msg.feedbackRating === -1
                              ? 'bg-error-container text-on-error-container font-bold'
                              : 'bg-surface-container-low hover:bg-surface-container'
                          }`}
                        >
                          <ThumbsDown className="w-3 h-3" />
                          <span>À améliorer</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            )
          )}

          {(isSending || generatorLoading) && (
            <div className="flex items-center gap-3 p-4 rounded-2xl bg-surface-container-low text-primary text-xs font-semibold max-w-md">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>FAHAMNI AI prépare votre explication pédagogique étape par étape...</span>
            </div>
          )}

          {apiError && (
            <div className="p-4 rounded-xl bg-error-container text-on-error-container text-xs flex items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold block">Notification du Tuteur IA</span>
                  <span>{apiError}</span>
                </div>
              </div>
              <button
                type="button"
                aria-label="Fermer l’alerte"
                onClick={() => setApiError(null)}
                className="hover:opacity-75 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Quick Actions & Multimodal (Image + PDF) Input Composer */}
        <div className="bg-surface-container-lowest p-4 rounded-2xl shadow-sm flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {[
              {
                label: 'Expliquer en Darija',
                prompt:
                  'Réexplique-moi la dernière étape en Darija algérienne simple avec un exemple concret.',
              },
              {
                label: 'Vérifier mon calcul',
                prompt:
                  'Peux-tu vérifier étape par étape si ma méthode et mon calcul respectent le barème officiel ?',
              },
              {
                label: 'Exercice similaire',
                prompt:
                  'Propose-moi un exercice d’application court similaire à ce chapitre pour tester ma compréhension.',
              },
            ].map((qa) => (
              <button
                key={qa.label}
                type="button"
                disabled={isSending}
                onClick={() => sendMessage(qa.prompt)}
                className="px-3 py-1.5 rounded-full bg-surface-container-low hover:bg-surface-container text-on-surface text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Wand2 className="w-3.5 h-3.5 text-primary" />
                <span>{qa.label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={onOpenExamArchive}
              className="px-3 py-1.5 rounded-full bg-secondary-container/50 hover:bg-secondary-container text-on-secondary-container text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer ms-auto"
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>Archive Examens</span>
            </button>
          </div>

          {/* Math Shortcuts Bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <span className="text-[10px] uppercase tracking-wider text-on-surface-variant font-bold me-1 flex items-center gap-1 shrink-0">
              <Calculator className="w-3.5 h-3.5 text-primary" />
              Math Keys:
            </span>
            {MATH_SHORTCUTS.map((m) => (
              <button
                key={m.label}
                type="button"
                onClick={() => handleInsertMath(m.insert)}
                className="px-2.5 py-1 rounded-lg bg-surface-container-low hover:bg-surface-container-high text-on-surface font-code-formula text-xs font-bold transition-colors cursor-pointer shrink-0"
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Pending Image or PDF Preview */}
          {pendingAttachment && (
            <div className="flex items-center justify-between p-2.5 rounded-xl bg-surface-container-low">
              <div className="flex items-center gap-3 min-w-0">
                {pendingAttachment.isPdf ? (
                  <div className="w-11 h-11 rounded-lg bg-primary-fixed text-primary flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5" />
                  </div>
                ) : (
                  <img
                    src={pendingAttachment.dataUrl}
                    alt="Preview"
                    className="w-11 h-11 rounded-lg object-cover bg-surface-container-lowest shrink-0"
                  />
                )}
                <div className="flex flex-col min-w-0">
                  <span className="text-xs font-bold text-on-surface truncate">
                    {pendingAttachment.name}
                  </span>
                  <span className="text-[11px] text-secondary font-semibold">
                    {pendingAttachment.isPdf
                      ? `PDF (${formatBytes(pendingAttachment.sizeBytes)}) · Prêt pour analyse IA`
                      : `Image (${formatBytes(pendingAttachment.sizeBytes)}) · Prêt pour OCR manuscrit`}
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label="Retirer la pièce jointe"
                onClick={() => setPendingAttachment(null)}
                className="p-1.5 rounded-lg text-error hover:bg-error-container cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Input Box */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
            <input
              ref={imageInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={(e) => handleAttachmentPick(e, 'image')}
              className="hidden"
            />
            <input
              ref={pdfInputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => handleAttachmentPick(e, 'pdf')}
              className="hidden"
            />

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                aria-label="Scanner photo d'exercice manuscrit (OCR)"
                title="Scanner photo d'exercice manuscrit (OCR)"
                className="p-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container-high text-primary transition-colors cursor-pointer"
              >
                <Camera className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                aria-label="Importer image"
                title="Importer image"
                className="p-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container-high text-on-surface-variant hover:text-primary transition-colors cursor-pointer"
              >
                <ImagePlus className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => pdfInputRef.current?.click()}
                aria-label="Importer un sujet ou cours PDF pour analyse IA"
                title="Importer un sujet ou cours PDF pour analyse IA"
                className="p-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container-high text-on-surface-variant hover:text-primary transition-colors cursor-pointer"
              >
                <FileText className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={handleVoiceDictation}
                aria-pressed={isListening}
                aria-label="Dictée vocale (AR/FR/EN)"
                title="Dictée vocale (AR/FR/EN)"
                className={`p-2.5 rounded-xl transition-colors cursor-pointer ${
                  isListening
                    ? 'bg-error text-on-error animate-pulse'
                    : 'bg-surface-container-low hover:bg-surface-container-high text-on-surface-variant hover:text-primary'
                }`}
              >
                {isListening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
              </button>
            </div>

            <textarea
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              placeholder="Posez votre question (AR/FR/EN), importez une photo manuscrite ou un fichier PDF..."
              className="flex-1 p-3 rounded-xl bg-surface-container-low text-on-surface text-sm placeholder:text-on-surface-variant focus:outline-none focus:bg-surface-container-lowest focus:ring-2 focus:ring-primary/20 resize-none"
            />

            <button
              type="button"
              disabled={isSending || (!inputText.trim() && !pendingAttachment)}
              onClick={() => sendMessage()}
              className="px-5 py-3 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
            >
              {isSending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>Résoudre</span>
              <SendHorizontal className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
