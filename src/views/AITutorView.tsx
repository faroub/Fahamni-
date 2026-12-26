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
  UiLang,
} from '../types';
import { MathText } from '../components/MathText';
import { apiFetch, parseApiJson } from '../lib/api';
import { triggerBlobDownload } from '../lib/i18n';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';
import {
  ArtifactEnvelope,
  DailyAiUsage,
  DbConversation,
  DbMessage,
  formatBytes,
  formatShortDate,
  formatTime,
  isArtifactEnvelope,
  isTutorStructured,
  MATH_SHORTCUTS,
  PendingAttachment,
  PendingTutorRequest,
  SpeechRecognitionInstance,
  SUBJECT_PILLS,
} from './tutor/tutorTypes';
import { TutorMessageItem } from './tutor/TutorMessageItem';
import { TutorArtifactModal } from './tutor/TutorArtifactModal';

export type { PendingTutorRequest };

interface AITutorViewProps {
  uiLang?: UiLang;
  profile: StudentProfile;
  pendingRequest?: PendingTutorRequest | null;
  onConsumePendingRequest?: () => void;
  onOpenExamArchive: () => void;
  onOpenUpgrade: () => void;
}

const UI_COPY = {
  ar: {
    title: 'الأستاذ الذكي',
    sessions: 'جلسات الأستاذ الذكي',
    newSession: 'جلسة جديدة',
    quota: 'استهلاك حصة الذكاء الاصطناعي',
    upgrade: 'ترقية الحصة ←',
    savedOnly: 'الجلسات المحفوظة فقط',
    loading: 'جارٍ التحميل...',
    noSessions: 'لا توجد جلسات تطابق هذه المعايير.',
    subjectFallback: 'دعم البكالوريا والبيام والجامعة',
    socratic: 'شرح سقراطي خطوة بخطوة',
    exportPdf: 'تصدير PDF',
    generating: 'يُعدّ فهمني شرحك التعليمي خطوة بخطوة...',
    error: 'خطأ في الأستاذ الذكي',
    mathKeys: 'مفاتيح الرياضيات:',
    ask: 'اكتب سؤالك للأستاذ الذكي',
    placeholder: 'اكتب سؤالك بالعربية أو الفرنسية أو الدارجة (مثل $f(x)=...$)...',
    sendHelp: 'اضغط Enter للإرسال، وShift + Enter لإضافة سطر جديد.',
  },
  fr: {
    title: 'Tuteur pédagogique IA',
    sessions: 'Sessions du tuteur IA',
    newSession: 'Nouvelle session',
    quota: 'Utilisation du quota IA',
    upgrade: 'Augmenter le quota →',
    savedOnly: 'Sessions enregistrées uniquement',
    loading: 'Chargement...',
    noSessions: 'Aucune session ne correspond à ces critères.',
    subjectFallback: 'Accompagnement BAC, BEM et université',
    socratic: 'Explications socratiques étape par étape',
    exportPdf: 'Exporter en PDF',
    generating: 'FAHAMNI prépare votre explication pédagogique étape par étape...',
    error: 'Erreur du tuteur IA',
    mathKeys: 'Raccourcis mathématiques :',
    ask: 'Posez votre question au tuteur IA',
    placeholder: 'Posez votre question en français, arabe ou darija ($f(x)=...$)...',
    sendHelp: 'Appuyez sur Entrée pour envoyer, Maj + Entrée pour passer à la ligne.',
  },
  en: {
    title: 'AI Tutor',
    sessions: 'AI Tutor Sessions',
    newSession: 'New Session',
    quota: 'AI quota usage',
    upgrade: 'Increase quota →',
    savedOnly: 'Saved sessions only',
    loading: 'Loading...',
    noSessions: 'No sessions match these filters.',
    subjectFallback: 'BAC, BEM, and university support',
    socratic: 'Step-by-step Socratic explanations',
    exportPdf: 'Export PDF',
    generating: 'FAHAMNI AI is preparing your step-by-step explanation...',
    error: 'AI Tutor Error',
    mathKeys: 'Math keys:',
    ask: 'Ask the AI tutor a question',
    placeholder: 'Ask in English, French, Arabic, or Algerian Darija ($f(x)=...$)...',
    sendHelp: 'Press Enter to send; Shift + Enter starts a new line.',
  },
} as const;

export const AITutorView: React.FC<AITutorViewProps> = ({
  uiLang = 'ar',
  profile,
  pendingRequest,
  onConsumePendingRequest,
  onOpenExamArchive,
  onOpenUpgrade,
}) => {
  const copy = UI_COPY[uiLang];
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
            : oldestMessageId
      );
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to load older messages.');
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [activeConvId, oldestMessageId, loadingOlderMessages, hasMoreOlderMessages]);

  const fetchConversations = useCallback(async () => {
    setLoadingList(true);
    try {
      const params = new URLSearchParams();
      if (subjectFilter !== 'Tous les modules') {
        params.set('subject', subjectFilter);
      }
      if (savedOnly) {
        params.set('savedOnly', 'true');
      }
      params.set('limit', '20');

      const res = await apiFetch(`/api/tutor/conversations?${params.toString()}`);
      const { data, errorMessage } = await parseApiJson<{
        conversations?: DbConversation[];
        usage?: DailyAiUsage;
        pagination?: {
          hasMore?: boolean;
          nextCursor?: { updatedAt: string; id: number } | null;
        };
      }>(res, 'Unable to load conversations.');

      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Unable to load conversations.');
      }

      const list = Array.isArray(data.conversations) ? data.conversations : [];
      setConversations(list);
      setHasMoreConversations(Boolean(data.pagination?.hasMore));
      setNextConvCursor(data.pagination?.nextCursor ?? null);
      if (data.usage) {
        setUsage(data.usage);
      }

      if (list.length > 0) {
        if (!activeConvId || !list.some((c) => c.id === activeConvId)) {
          setActiveConvId(list[0].id);
          void loadMessagesForConversation(list[0].id);
        }
      } else {
        setActiveConvId(null);
        setMessages([]);
      }
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to load conversations.');
    } finally {
      setLoadingList(false);
    }
  }, [subjectFilter, savedOnly, activeConvId, loadMessagesForConversation]);

  useEffect(() => {
    void fetchConversations();
  }, [fetchConversations]);

  useEffect(() => {
    if (skipNextAutoScrollRef.current) {
      skipNextAutoScrollRef.current = false;
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const createNewConversation = useCallback(async (
    title = 'Nouvelle session d’apprentissage',
    subjectName = 'Maths (رياضيات)'
  ) => {
    setApiError(null);
    try {
      const res = await apiFetch('/api/tutor/conversations', {
        method: 'POST',
        body: JSON.stringify({
          title,
          subjectName,
          dialect: uiLang,
          tone: 'socratic',
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ conversation?: DbConversation }>(
        res,
        'Unable to create conversation.'
      );
      if (errorMessage || !data?.conversation) {
        throw new Error(errorMessage || 'Unable to create conversation.');
      }
      const newConv = data.conversation;
      setConversations((prev) => [newConv, ...prev.filter((c) => c.id !== newConv.id)]);
      setActiveConvId(newConv.id);
      void loadMessagesForConversation(newConv.id);
      return newConv;
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to create conversation.');
      return null;
    }
  }, [loadMessagesForConversation, uiLang]);

  const sendMessage = useCallback(async (overrideText?: string) => {
    const textToSend = (overrideText ?? inputText).trim();
    if ((!textToSend && !pendingAttachment) || isSending) return;

    let targetConvId = activeConvId;
    if (!targetConvId) {
      const created = await createNewConversation(
        textToSend.slice(0, 32) || 'Nouvelle session',
        pendingRequest?.subject || 'Maths (رياضيات)'
      );
      if (!created) return;
      targetConvId = created.id;
    }

    setIsSending(true);
    setApiError(null);

    const tempUserMessage: DbMessage = {
      id: -Date.now(),
      conversationId: targetConvId,
      role: 'user',
      content: textToSend || (pendingAttachment ? `[Fichier joint: ${pendingAttachment.name}]` : ''),
      structuredJson: null,
      attachmentName: pendingAttachment?.name ?? null,
      attachmentMimeType: pendingAttachment?.mimeType ?? null,
      isAiGenerated: false,
      feedbackRating: null,
      createdAt: new Date().toISOString(),
      localImagePreview: pendingAttachment && !pendingAttachment.isPdf ? pendingAttachment.dataUrl : undefined,
    };

    setMessages((prev) => [...prev, tempUserMessage]);
    if (!overrideText) setInputText('');
    const attachmentToUpload = pendingAttachment;
    setPendingAttachment(null);

    try {
      const res = await apiFetch('/api/tutor/solve', {
        method: 'POST',
        body: JSON.stringify({
          conversationId: targetConvId,
          message: textToSend,
          subject: activeConversation?.subjectName || pendingRequest?.subject || 'Maths (رياضيات)',
          dialect: uiLang,
          tone: activeConversation?.tone ?? 'socratic',
          attachmentName: attachmentToUpload?.name,
          attachmentBase64: attachmentToUpload?.dataUrl,
        }),
      });

      const { data, errorMessage } = await parseApiJson<{
        userMessage?: DbMessage;
        assistantMessage?: DbMessage;
        usage?: DailyAiUsage;
      }>(res, 'Échec de la réponse du Tuteur IA.');

      if (errorMessage || !data?.assistantMessage) {
        throw new Error(errorMessage || 'Échec de la réponse du Tuteur IA.');
      }

      const realUserMsg = data.userMessage;
      const realAssistantMsg = data.assistantMessage;

      setMessages((prev) => {
        const filtered = prev.filter((m) => m.id !== tempUserMessage.id);
        const next = [...filtered];
        if (realUserMsg) next.push(realUserMsg);
        next.push(realAssistantMsg);
        return next;
      });

      if (data.usage) {
        setUsage(data.usage);
        notifyStudyProgressUpdated('ai_quota', undefined, {
          usedToday: data.usage.usedToday,
          dailyLimit: data.usage.dailyLimit,
          remaining: data.usage.remaining,
          isUnlimited: data.usage.isUnlimited,
        });
      }

      setConversations((prev) =>
        prev.map((c) =>
          c.id === targetConvId
            ? {
                ...c,
                lastMessagePreview: realAssistantMsg.content.slice(0, 60),
                messageCount: c.messageCount + 2,
                updatedAt: new Date().toISOString(),
              }
            : c
        )
      );
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempUserMessage.id));
      setApiError(err instanceof Error ? err.message : 'Échec de la réponse du Tuteur IA.');
    } finally {
      setIsSending(false);
    }
  }, [
    inputText,
    pendingAttachment,
    isSending,
    activeConvId,
    activeConversation,
    pendingRequest,
    createNewConversation,
    uiLang,
  ]);

  useEffect(() => {
    if (pendingRequest?.prompt && pendingRequest.prompt !== lastConsumedPromptRef.current) {
      lastConsumedPromptRef.current = pendingRequest.prompt;
      void sendMessage(pendingRequest.prompt);
      onConsumePendingRequest?.();
    }
  }, [pendingRequest, sendMessage, onConsumePendingRequest]);

  const handleFeedback = async (messageId: number, rating: number) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, feedbackRating: rating } : m))
    );
    try {
      await apiFetch(`/api/tutor/messages/${messageId}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ rating }),
      });
    } catch {
      // non-blocking feedback catch
    }
  };

  const handleToggleSaveConv = async (conv: DbConversation) => {
    const nextSaved = !conv.isSaved;
    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, isSaved: nextSaved } : c))
    );
    try {
      await apiFetch(`/api/tutor/conversations/${conv.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isSaved: nextSaved }),
      });
    } catch {
      // non-blocking save toggle catch
    }
  };

  const handleDeleteConv = async (convId: number) => {
    setConversations((prev) => prev.filter((c) => c.id !== convId));
    if (activeConvId === convId) {
      setActiveConvId(null);
      setMessages([]);
    }
    try {
      await apiFetch(`/api/tutor/conversations/${convId}`, { method: 'DELETE' });
    } catch {
      // non-blocking delete catch
    }
  };

  const handleExportPdf = async () => {
    if (!activeConvId || exportingPdf) return;
    setExportingPdf(true);
    setExportedPdfSuccess(false);
    try {
      const res = await apiFetch(`/api/tutor/conversations/${activeConvId}/export-pdf`);
      if (!res.ok) throw new Error('Exportation PDF impossible.');
      const blob = await res.blob();
      triggerBlobDownload(
        blob,
        `FAHAMNI_AI_Tutor_${activeConversation?.title.slice(0, 20) || 'Export'}.pdf`
      );
      setExportedPdfSuccess(true);
      if (exportToastTimerRef.current !== null) {
        window.clearTimeout(exportToastTimerRef.current);
      }
      exportToastTimerRef.current = window.setTimeout(() => {
        setExportedPdfSuccess(false);
      }, 3500);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Exportation PDF impossible.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleGenerateArtifact = async () => {
    if (!generatorTopic.trim() || generatorLoading) return;
    setGeneratorLoading(true);
    setApiError(null);
    try {
      const res = await apiFetch('/api/tutor/generate-artifact', {
        method: 'POST',
        body: JSON.stringify({
          artifactType: generatorMode,
          topic: generatorTopic.trim(),
          conversationId: activeConvId,
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ message?: DbMessage }>(
        res,
        'Génération artefact impossible.'
      );
      if (errorMessage || !data?.message) {
        throw new Error(errorMessage || 'Génération artefact impossible.');
      }
      setMessages((prev) => [...prev, data.message!]);
      setGeneratorOpen(false);
      setGeneratorTopic('');
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Génération artefact impossible.');
    } finally {
      setGeneratorLoading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, isPdf: boolean) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setApiError('Le fichier dépasse la taille maximale autorisée de 10 Mo.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setPendingAttachment({
        dataUrl: String(reader.result || ''),
        mimeType: file.type || (isPdf ? 'application/pdf' : 'image/png'),
        name: file.name,
        sizeBytes: file.size,
        isPdf,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleInsertMath = (snippet: string) => {
    setInputText((prev) => `${prev} ${snippet} `);
  };

  const handleDownloadAttachment = async (msg: DbMessage) => {
    try {
      const res = await apiFetch(`/api/tutor/messages/${msg.id}/attachment`);
      if (!res.ok) throw new Error('Téléchargement fichier impossible.');
      const blob = await res.blob();
      triggerBlobDownload(blob, msg.attachmentName || 'piece_jointe.pdf');
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Téléchargement fichier impossible.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 lg:p-8 flex flex-col lg:flex-row gap-6">
      {/* Page title for assistive technology; the visible conversation title is an h2. */}
      <h1 className="sr-only">{copy.title}</h1>
      {/* Sidebar: Conversation History & Filters */}
      <aside
        aria-labelledby="tutor-sessions-heading"
        className="w-full lg:w-80 bg-surface-container-lowest rounded-3xl p-4 shadow-sm flex flex-col gap-4 shrink-0"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-primary" aria-hidden="true" />
            <h2
              id="tutor-sessions-heading"
              className="font-display-heading text-base font-bold text-on-surface"
            >
              {copy.sessions}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void createNewConversation()}
            className="p-2 rounded-xl bg-primary-container text-on-primary hover:bg-primary transition-colors cursor-pointer flex items-center gap-1.5 text-xs font-bold shadow-xs"
          >
            <PlusCircle className="w-4 h-4" aria-hidden="true" />
            <span>{copy.newSession}</span>
          </button>
        </div>

        {/* Quota Indicator */}
        <div className="p-3.5 rounded-2xl bg-surface-container-low flex flex-col gap-2">
          <div className="flex justify-between items-center text-xs">
            <span className="font-bold text-on-surface flex items-center gap-1">
              <Zap className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              {copy.quota}
            </span>
            <span className="font-code-formula font-bold text-primary">
              {usage ? `${usage.usedToday}/${usage.dailyLimit}` : '...'}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={copy.quota}
            aria-valuemin={0}
            aria-valuemax={usage ? usage.dailyLimit : 0}
            aria-valuenow={usage ? usage.usedToday : 0}
            aria-valuetext={
              usage ? `${usage.usedToday} sur ${usage.dailyLimit} requêtes utilisées` : 'Quota indisponible'
            }
            className="w-full h-2 rounded-full bg-surface-container-highest overflow-hidden"
          >
            <div
              className="h-full bg-primary rounded-full transition-all duration-300"
              style={{
                width: `${
                  usage ? Math.min(100, (usage.usedToday / usage.dailyLimit) * 100) : 0
                }%`,
              }}
            />
          </div>
          <button
            type="button"
            onClick={onOpenUpgrade}
            className="text-[11px] text-primary font-bold hover:underline text-end mt-0.5 cursor-pointer"
          >
            {copy.upgrade}
          </button>
        </div>

        {/* Filters */}
        <div className="flex flex-col gap-2">
          <select
            aria-label="Filtrer par matière"
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="w-full h-9 px-3 rounded-xl bg-surface-container-low text-xs font-semibold focus:outline-none"
          >
            {SUBJECT_PILLS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <label className="flex items-center gap-2 text-xs text-on-surface-variant px-1 cursor-pointer">
            <input
              type="checkbox"
              checked={savedOnly}
              onChange={(e) => setSavedOnly(e.target.checked)}
              className="rounded text-primary focus:ring-primary/20 cursor-pointer"
            />
            <span className="font-medium">{copy.savedOnly}</span>
          </label>
        </div>

        {/* Conversations List */}
        <div className="flex flex-col gap-1.5 flex-1 overflow-y-auto max-h-[480px]">
          {loadingList ? (
            <div
              role="status"
              aria-live="polite"
              className="py-8 flex justify-center text-xs text-on-surface-variant gap-2"
            >
              <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              <span>{copy.loading}</span>
            </div>
          ) : conversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-on-surface-variant space-y-2">
              <Brain className="w-8 h-8 text-outline mx-auto" aria-hidden="true" />
              <p>{copy.noSessions}</p>
            </div>
          ) : (
            conversations.map((c) => {
              const active = c.id === activeConvId;
              return (
                <div
                  key={c.id}
                  className={`p-3 rounded-2xl transition-all flex items-start justify-between gap-2 border ${
                    active
                      ? 'bg-primary-container text-on-primary border-primary/30 shadow-xs'
                      : 'bg-surface-container-low hover:bg-surface-container text-on-surface border-transparent'
                  }`}
                >
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => {
                      setActiveConvId(c.id);
                      void loadMessagesForConversation(c.id);
                    }}
                    className="flex flex-col min-w-0 flex-1 text-start rounded-lg cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="font-bold text-xs truncate">{c.title}</span>
                      {c.isSaved && (
                        <Bookmark
                          className="w-3.5 h-3.5 fill-current shrink-0"
                          aria-hidden="true"
                        />
                      )}
                    </span>
                    <span className="text-[10px] opacity-80 truncate mt-0.5">
                      {c.subjectName} • {formatShortDate(c.updatedAt)}
                    </span>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      aria-label={
                        c.isSaved
                          ? `Retirer ${c.title} des favoris`
                          : `Enregistrer ${c.title} comme favori`
                      }
                      aria-pressed={c.isSaved}
                      onClick={() => {
                        void handleToggleSaveConv(c);
                      }}
                      className="p-1 rounded hover:bg-surface-container-high transition-colors"
                    >
                      <Bookmark
                        className={`w-3.5 h-3.5 ${c.isSaved ? 'fill-current' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      type="button"
                      aria-label={`Supprimer la session ${c.title}`}
                      onClick={() => {
                        void handleDeleteConv(c.id);
                      }}
                      className="p-1 rounded hover:bg-error-container hover:text-error transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Conversation Stream & Input Area */}
      <section
        aria-labelledby="tutor-conversation-heading"
        className="flex-1 bg-surface-container-lowest rounded-3xl p-4 sm:p-6 shadow-sm flex flex-col gap-5 min-w-0"
      >
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-container pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" aria-hidden="true" />
              <h2
                id="tutor-conversation-heading"
                className="font-display-heading text-lg font-bold text-on-surface"
              >
                {activeConversation?.title ?? copy.title}
              </h2>
            </div>
            <p className="text-xs text-on-surface-variant mt-0.5">
              {activeConversation?.subjectName ?? copy.subjectFallback} • {copy.socratic}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!activeConvId || exportingPdf}
              onClick={() => void handleExportPdf()}
              className="px-3.5 py-2 rounded-xl bg-surface-container-low hover:bg-surface-container text-xs font-bold text-on-surface transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {exportingPdf ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <FileDown className="w-4 h-4 text-primary" aria-hidden="true" />}
              <span>{copy.exportPdf}</span>
            </button>
          </div>
        </div>

        {/* Message Stream */}
        <div className="flex-1 overflow-y-auto space-y-6 max-h-[600px] pe-1">
          {messages.map((msg) => (
            <TutorMessageItem
              key={msg.id || msg.createdAt}
              uiLang={uiLang}
              msg={msg}
              profile={profile}
              studentInitials={studentInitials}
              showCurveMap={showCurveMap}
              setShowCurveMap={setShowCurveMap}
              quizSelections={quizSelections}
              setQuizSelections={setQuizSelections}
              onSendMessage={sendMessage}
              onFeedback={handleFeedback}
              onDownloadAttachment={handleDownloadAttachment}
            />
          ))}

          {isSending && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-3 p-4 rounded-2xl bg-surface-container-low text-primary text-xs font-semibold max-w-md animate-pulse"
            >
              <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
              <span>{copy.generating}</span>
            </div>
          )}

          {apiError && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-error-container text-on-error-container text-xs flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <span className="font-bold block">{copy.error}</span>
                  <span>{apiError}</span>
                </div>
              </div>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setApiError(null)}
                className="hover:opacity-75 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Composer Bar */}
        <div className="space-y-3 pt-2 border-t border-surface-container">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <span className="text-[10px] uppercase tracking-wider text-on-surface-variant font-bold me-1 flex items-center gap-1 shrink-0">
              <Calculator className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              {copy.mathKeys}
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

          <div className="flex items-center gap-2 bg-surface-container-low p-2 rounded-2xl">
            <label htmlFor="tutor-composer" className="sr-only">
              {copy.ask}
            </label>
            <input
              id="tutor-composer"
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder={copy.placeholder}
              aria-describedby="tutor-composer-hint"
              className="flex-1 bg-transparent px-3 text-xs sm:text-sm text-on-surface focus:outline-none"
            />

            <input
              type="file"
              ref={imageInputRef}
              accept="image/*"
              className="hidden"
              aria-label="Fichier image à joindre"
              onChange={(e) => handleFileChange(e, false)}
            />
            <button
              type="button"
              title="Joindre une photo d'exercice"
              aria-label="Joindre une photo d'exercice"
              onClick={() => imageInputRef.current?.click()}
              className="p-2 rounded-xl hover:bg-surface-container text-on-surface-variant hover:text-on-surface cursor-pointer"
            >
              <ImagePlus className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label="Envoyer le message au tuteur IA"
              disabled={isSending}
              onClick={() => void sendMessage()}
              className="p-2.5 rounded-xl bg-primary text-on-primary hover:bg-primary/90 transition-colors disabled:opacity-50 cursor-pointer shadow-xs"
            >
              <SendHorizontal className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          <p id="tutor-composer-hint" className="sr-only">
            {copy.sendHelp}
          </p>
        </div>
      </section>

      <TutorArtifactModal
        open={generatorOpen}
        uiLang={uiLang}
        onClose={() => setGeneratorOpen(false)}
        generatorMode={generatorMode}
        setGeneratorMode={setGeneratorMode}
        generatorTopic={generatorTopic}
        setGeneratorTopic={setGeneratorTopic}
        generatorLoading={generatorLoading}
        onGenerate={handleGenerateArtifact}
      />
    </div>
  );
};
