import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Bookmark,
  Bot,
  Building2,
  CheckCircle,
  Columns,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileText,
  Lightbulb,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  SendHorizontal,
  ShieldCheck,
  Sliders,
  Sparkles,
  StickyNote,
  Timer,
  Upload,
  Verified,
  X,
} from 'lucide-react';
import { EXAM_ARCHIVE_PAPERS } from '../data/curriculumData';
import { TutorStructuredResponse, UiLang } from '../types';
import { MathText } from '../components/MathText';
import { PdfCanvasViewer } from '../components/PdfCanvasViewer';
import { z } from 'zod';
import { apiFetch, parseApiJson } from '../lib/api';
import { getParsedStorageItem, setParsedStorageItem } from '../lib/browserStorage';
import { createIdempotencyKey, triggerBlobDownload } from '../lib/i18n';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';

const examNoteSchema = z.string().max(5000);

interface ExamSolutionRecord {
  id: number;
  examId: number;
  solutionType: string;
  isOfficial: boolean;
  verificationStatus: string;
  summaryText: string;
  solutionDocumentId: number | null;
  documentFilename: string | null;
  documentSizeBytes: number | null;
}

interface RelatedExamRecord {
  id: number;
  slug: string;
  title: string;
  program: string;
  year: number;
  coeff: number;
}

interface LiveExamDetail {
  id: number;
  slug: string;
  title: string;
  arabicTitle: string;
  program: string;
  year: number;
  sessionLabel: string;
  subjectName: string;
  subjectArabicName: string;
  branchName: string;
  universityName: string | null;
  facultyName: string | null;
  departmentName: string | null;
  specialty: string;
  semester: string;
  coeff: number;
  durationMinutes: number;
  difficultyLabel: string;
  topicsJson: string[];
  source: string;
  verificationStatus: string;
  publicationStatus: string;
  originalDocumentId: number | null;
  originalDocumentFilename: string | null;
  originalDocumentSizeBytes: number | null;
  viewCount: number;
  downloadCount: number;
  isFavorite: boolean;
  isMastered: boolean;
}

interface SideBySideViewerViewProps {
  uiLang?: UiLang;
  paperId: string;
  initialMode?: 'split' | 'pdf' | 'ai';
  isMastered: boolean;
  isAdmin?: boolean;
  onToggleMastered: (paperId: string) => void;
  onBackToArchive: () => void;
  onSelectRelatedExam?: (slug: string) => void;
  onOpenSimulatorForSubject: (subject: string) => void;
}

const UI_COPY = {
  ar: {
    archive: 'أرشيف الامتحانات', coefficient: 'المعامل:', duration: 'المدة:',
    uploadAdmin: 'رفع ملف PDF (للمشرف)', retry: 'إعادة المحاولة', back: 'العودة إلى الأرشيف',
    loading: 'جارٍ تحميل الوثيقة الرسمية من الأرشيف...', subjectPdf: 'موضوع الامتحان PDF',
    solutionPdf: 'التصحيح الرسمي PDF', interactive: 'أسئلة تفاعلية', verified: 'التصحيح الرسمي موثق',
    loadingPdf: 'جارٍ تحميل ملف PDF بشكل آمن...', previewError: 'تعذرت معاينة ملف PDF',
    retryLoad: 'إعادة تحميل الملف', download: 'تنزيل (.pdf)', fullscreen: 'فتح بملء الشاشة',
    officialSolution: 'ملخص التصحيح الرسمي الموثق', focus: 'تركيز نشط لفهمني',
    myNote: 'ملاحظات مراجعتي:', aiExplanation: 'شرح الأستاذ الذكي (مستقل عن التصحيح الرسمي)',
    aiGuide: 'الدليل الذكي (.pdf)', tutor: 'الأستاذ الذكي', context: 'السياق الحالي:',
    simulate: 'محاكاة امتحان تجريبي ←', aiAnswer: 'إجابة فهمني الذكية (محتوى مولّد بالذكاء الاصطناعي)',
    reset: 'إعادة ضبط', teachingNotes: 'ملاحظات تعليمية من فهمني',
    keyTopics: 'المفاهيم الأساسية في هذا الامتحان:', analyze: 'تحليل',
    related: 'امتحانات مشابهة', uploadExam: 'رفع ملف الامتحان PDF (للمشرف)',
    target: 'الوثيقة المطلوبة', original: 'ملف موضوع الامتحان الأصلي',
    official: 'ملف التصحيح الرسمي', ai: 'ملف حل الأستاذ الذكي',
    pdfLimit: 'ملف PDF (حد أقصى 12 MB، ترويسة %PDF- موثقة)',
    close: 'إغلاق', uploadLink: 'رفع وربط ملف PDF',
    zoomOut: 'تصغير', zoomIn: 'تكبير', resetZoom: 'إعادة ضبط التكبير إلى 100%',
    revisionNote: 'ملاحظة المراجعة', hideNote: 'إخفاء ملاحظة المراجعة',
  },
  fr: {
    archive: 'Archives des examens', coefficient: 'Coeff. :', duration: 'Durée :',
    uploadAdmin: 'Importer un PDF (administrateur)', retry: 'Réessayer', back: 'Retour aux archives',
    loading: 'Chargement du document officiel depuis les archives...', subjectPdf: 'Sujet PDF',
    solutionPdf: 'Corrigé officiel PDF', interactive: 'Questions interactives', verified: 'Corrigé officiel vérifié',
    loadingPdf: 'Chargement sécurisé du fichier PDF...', previewError: 'Impossible d’afficher le PDF',
    retryLoad: 'Recharger le fichier', download: 'Télécharger (.pdf)', fullscreen: 'Ouvrir en plein écran',
    officialSolution: 'Résumé du corrigé officiel vérifié', focus: 'Focus FAHAMNI actif',
    myNote: 'Mes notes de révision :', aiExplanation: 'Explication IA (distincte du corrigé officiel)',
    aiGuide: 'Guide IA (.pdf)', tutor: 'Tuteur pédagogique FAHAMNI AI', context: 'Contexte actif :',
    simulate: 'Simuler un BAC blanc →', aiAnswer: 'Réponse FAHAMNI AI (contenu généré par IA)',
    reset: 'Réinitialiser', teachingNotes: 'Notes pédagogiques IA (FAHAMNI)',
    keyTopics: 'Notions clés de cette épreuve :', analyze: 'Analyser',
    related: 'Épreuves similaires', uploadExam: 'Importer le PDF d’examen (administrateur)',
    target: 'Document à ajouter', original: 'PDF original du sujet',
    official: 'PDF du corrigé officiel', ai: 'PDF du corrigé pédagogique IA',
    pdfLimit: 'Fichier PDF (12 Mo maximum, signature %PDF- vérifiée)',
    close: 'Fermer', uploadLink: 'Importer et associer le PDF',
    zoomOut: 'Dézoomer', zoomIn: 'Zoomer', resetZoom: 'Réinitialiser le zoom à 100 %',
    revisionNote: 'Note de révision', hideNote: 'Masquer la note de révision',
  },
  en: {
    archive: 'Exam Archive', coefficient: 'Coeff:', duration: 'Duration:',
    uploadAdmin: 'Upload PDF (Admin)', retry: 'Retry', back: 'Back to Archive',
    loading: 'Loading the official document from the archive...', subjectPdf: 'Exam Paper PDF',
    solutionPdf: 'Official Solution PDF', interactive: 'Interactive Questions', verified: 'Verified Official Solution',
    loadingPdf: 'Securely loading PDF...', previewError: 'Could not preview the PDF',
    retryLoad: 'Retry Loading', download: 'Download (.pdf)', fullscreen: 'Open Full Screen',
    officialSolution: 'Verified Official Solution Summary', focus: 'FAHAMNI Focus Active',
    myNote: 'My revision notes:', aiExplanation: 'AI explanation (separate from official solution)',
    aiGuide: 'AI Guide (.pdf)', tutor: 'FAHAMNI AI Tutor', context: 'Active context:',
    simulate: 'Simulate a BAC mock exam →', aiAnswer: 'FAHAMNI AI Response (AI-generated content)',
    reset: 'Reset', teachingNotes: 'FAHAMNI AI Teaching Notes',
    keyTopics: 'Key concepts in this exam:', analyze: 'Analyze',
    related: 'Related Exams', uploadExam: 'Upload Exam PDF (Admin)',
    target: 'Document Target', original: 'Original Exam Paper PDF',
    official: 'Official Ministry Solution PDF', ai: 'AI Teaching Solution PDF',
    pdfLimit: 'PDF file (12 MB max; verified %PDF- header)',
    close: 'Close', uploadLink: 'Upload & Link PDF',
    zoomOut: 'Zoom out', zoomIn: 'Zoom in', resetZoom: 'Reset zoom to 100%',
    revisionNote: 'Revision note', hideNote: 'Hide revision note',
  },
} as const;

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h 00m`;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SideBySideViewerView: React.FC<SideBySideViewerViewProps> = ({
  uiLang = 'ar',
  paperId,
  initialMode = 'split',
  isMastered: fallbackMastered,
  isAdmin = false,
  onToggleMastered,
  onBackToArchive,
  onSelectRelatedExam,
  onOpenSimulatorForSubject,
}) => {
  const copy = UI_COPY[uiLang];
  const interactivePaper = useMemo(
    () => EXAM_ARCHIVE_PAPERS.find((p) => p.id === paperId) ?? null,
    [paperId]
  );

  const [examDetail, setExamDetail] = useState<LiveExamDetail | null>(null);
  const [solutions, setSolutions] = useState<ExamSolutionRecord[]>([]);
  const [relatedExams, setRelatedExams] = useState<RelatedExamRecord[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'split' | 'pdf' | 'ai'>(initialMode);
  const [leftTab, setLeftTab] = useState<'exam_pdf' | 'official_pdf' | 'interactive'>('exam_pdf');
  const [zoom, setZoom] = useState(100);

  // Authenticated PDF Binary + Blob state
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfSourceHeader, setPdfSourceHeader] = useState<'uploaded' | 'generated'>('generated');
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfRefreshNonce, setPdfRefreshNonce] = useState(0);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const blobUrlRef = useRef<string | null>(null);

  // Interactive ONEC sheet state (when available)
  const allQuestions = useMemo(
    () =>
      interactivePaper
        ? interactivePaper.exercises.flatMap((ex) => ex.questions.map((q) => ({ ex, q })))
        : [],
    [interactivePaper]
  );
  const [selectedQuestionId, setSelectedQuestionId] = useState<string>('');
  const [companionTab, setCompanionTab] = useState<'steps' | 'bareme' | 'traps'>('steps');
  const defaultStickyNote =
    'Astuce ONEC : vérifier le domaine de définition et encadrer chaque résultat final avec les unités.';
  const [stickyNote, setStickyNote] = useState(defaultStickyNote);
  const [showStickyNote, setShowStickyNote] = useState(true);

  // Live AI companion state
  const [aiQuestionInput, setAiQuestionInput] = useState('');
  const [aiFollowUp, setAiFollowUp] = useState<TutorStructuredResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Favorite & Mastered state synced to PostgreSQL
  const [favoriteSaving, setFavoriteSaving] = useState(false);
  const [masteredSaving, setMasteredSaving] = useState(false);

  // Admin inline PDF upload state
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION'>(
    'ORIGINAL_EXAM'
  );
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  useEffect(() => {
    setViewMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    setLeftTab('exam_pdf');
    if (allQuestions.length > 0) {
      const preferred = allQuestions.find((item) => item.q.id === 'ex2-q2b')?.q.id ?? allQuestions[0].q.id;
      setSelectedQuestionId(preferred);
    } else {
      setSelectedQuestionId('');
    }
    setAiFollowUp(null);
    setAiError(null);
    const saved = getParsedStorageItem('localStorage', `fahamni_exam_note_${paperId}`, examNoteSchema);
    setStickyNote(saved !== null ? saved : defaultStickyNote);
  }, [paperId, allQuestions]);

  useEffect(() => {
    if (!uploadModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUploadModalOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [uploadModalOpen]);

  const handleUpdateStickyNote = (value: string) => {
    const trimmedValue = value.slice(0, 5000);
    setStickyNote(trimmedValue);
    setParsedStorageItem('localStorage', `fahamni_exam_note_${paperId}`, examNoteSchema, trimmedValue);
  };

  const selectedEntry = useMemo(
    () => allQuestions.find((item) => item.q.id === selectedQuestionId) ?? allQuestions[0] ?? null,
    [allQuestions, selectedQuestionId]
  );

  const loadExamDetail = useCallback(async () => {
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const res = await apiFetch(`/api/exams/${encodeURIComponent(paperId)}`);
      const { data, errorMessage } = await parseApiJson<{
        exam?: LiveExamDetail;
        solutions?: ExamSolutionRecord[];
        relatedExams?: RelatedExamRecord[];
      }>(res, `Unable to load exam (${res.status}).`);
      if (errorMessage || !data?.exam) {
        throw new Error(errorMessage || `Unable to load exam (${res.status}).`);
      }
      setExamDetail(data.exam);
      setSolutions(Array.isArray(data.solutions) ? data.solutions : []);
      setRelatedExams(Array.isArray(data.relatedExams) ? data.relatedExams : []);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to load exam details.');
    } finally {
      setLoadingDetail(false);
    }
  }, [paperId]);

  useEffect(() => {
    loadExamDetail();
  }, [loadExamDetail]);

  // Fetch authenticated PDF binary as Blob whenever exam or PDF tab changes
  useEffect(() => {
    if (leftTab === 'interactive' || viewMode === 'ai') return;
    const examKey = examDetail?.slug || paperId;
    if (!examKey) return;

    const kind = leftTab === 'official_pdf' ? 'official_solution' : 'exam';
    let cancelled = false;

    const fetchPdfBlob = async () => {
      setPdfLoading(true);
      setPdfError(null);
      try {
        const res = await apiFetch(
          `/api/exams/${encodeURIComponent(examKey)}/pdf?kind=${encodeURIComponent(kind)}`
        );
        if (!res.ok) {
          const { errorMessage } = await parseApiJson(res, `Unable to load PDF (${res.status}).`);
          throw new Error(errorMessage || `Unable to load PDF (${res.status}).`);
        }
        const sourceHdr = res.headers.get('X-Fahamni-Pdf-Source');
        const arrayBuffer = await res.arrayBuffer();
        if (cancelled) return;

        const bytes = new Uint8Array(arrayBuffer);
        if (bytes.byteLength === 0) {
          throw new Error('The server returned an empty PDF document.');
        }

        const blob = new Blob([bytes], { type: 'application/pdf' });
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
        }
        const nextUrl = URL.createObjectURL(blob);
        blobUrlRef.current = nextUrl;
        setPdfBytes(bytes);
        setPdfBlobUrl(nextUrl);
        setPdfSourceHeader(sourceHdr === 'uploaded' ? 'uploaded' : 'generated');
      } catch (err) {
        if (!cancelled) {
          setPdfError(err instanceof Error ? err.message : 'Failed to load PDF preview.');
          setPdfBytes(null);
          setPdfBlobUrl(null);
        }
      } finally {
        if (!cancelled) setPdfLoading(false);
      }
    };

    fetchPdfBlob();
    return () => {
      cancelled = true;
    };
  }, [examDetail?.slug, paperId, leftTab, viewMode, pdfRefreshNonce]);

  // Clean up object URL on unmount
  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  const officialSolution = useMemo(
    () => solutions.find((s) => s.isOfficial || s.solutionType === 'OFFICIAL_MINISTRY') ?? null,
    [solutions]
  );

  const aiSolutionRecord = useMemo(
    () => solutions.find((s) => !s.isOfficial || s.solutionType === 'AI_GENERATED') ?? null,
    [solutions]
  );

  const handleDownloadPdf = async (kind: 'exam' | 'official_solution' | 'ai_solution') => {
    const examKey = examDetail?.slug || paperId;
    setDownloadingPdf(true);
    setPdfError(null);
    try {
      const res = await apiFetch(
        `/api/exams/${encodeURIComponent(examKey)}/pdf?kind=${encodeURIComponent(kind)}&download=1`
      );
      if (!res.ok) {
        const { errorMessage } = await parseApiJson(res, `Download failed (${res.status}).`);
        throw new Error(errorMessage || `Download failed (${res.status}).`);
      }
      const blob = await res.blob();
      triggerBlobDownload(blob, `${examKey}-${kind}.pdf`);

      setExamDetail((prev) =>
        prev ? { ...prev, downloadCount: prev.downloadCount + 1 } : prev
      );
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Unable to download PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleToggleFavorite = async () => {
    if (!examDetail || favoriteSaving) return;
    setFavoriteSaving(true);
    setDetailError(null);
    try {
      const res = await apiFetch(`/api/exams/${examDetail.id}/favorite`, { method: 'POST' });
      const { data, errorMessage } = await parseApiJson<{ isFavorite?: boolean }>(
        res,
        'Unable to update favorite status.'
      );
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      setExamDetail((prev) => (prev ? { ...prev, isFavorite: Boolean(data?.isFavorite) } : prev));
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to update favorite status.');
    } finally {
      setFavoriteSaving(false);
    }
  };

  const handleToggleMastered = async () => {
    if (!examDetail || masteredSaving) return;
    setMasteredSaving(true);
    setDetailError(null);
    try {
      const res = await apiFetch(`/api/exams/${examDetail.id}/master`, { method: 'POST' });
      const { data, errorMessage } = await parseApiJson<{ isMastered?: boolean }>(
        res,
        'Unable to update mastery status.'
      );
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      setExamDetail((prev) => (prev ? { ...prev, isMastered: Boolean(data?.isMastered) } : prev));
      onToggleMastered(examDetail.slug);
      notifyStudyProgressUpdated('bookmark_update');
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to update mastery status.');
    } finally {
      setMasteredSaving(false);
    }
  };

  const handleAskCompanion = async (customPrompt?: string) => {
    const prompt = (customPrompt ?? aiQuestionInput).trim();
    if (!prompt) return;
    setAiLoading(true);
    setAiError(null);
    if (!customPrompt) setAiQuestionInput('');
    const idempotencyKey = createIdempotencyKey('exam-companion');

    const contextSummary = selectedEntry
      ? `${examDetail?.title ?? interactivePaper?.sujetLabel ?? paperId} — ${selectedEntry.ex.title} — Question ${selectedEntry.q.number}: ${selectedEntry.q.arabicPrompt} (${selectedEntry.q.frenchPrompt})`
      : `${examDetail?.title ?? paperId} (${examDetail?.program ?? 'BAC'} ${examDetail?.year ?? ''}, ${examDetail?.subjectName ?? 'Mathématiques'}, ${examDetail?.branchName ?? ''}). Topics: ${(examDetail?.topicsJson ?? []).join(', ')}. Official note: ${officialSolution?.summaryText ?? ''}`;

    try {
      const response = await apiFetch('/api/tutor/solve', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          message: prompt,
          subject: examDetail?.subjectName ?? interactivePaper?.subjectKey ?? 'Mathématiques',
          dialect: 'fr',
          tone: 'direct',
          examContext: contextSummary,
          idempotencyKey,
        }),
      });
      const { data, errorMessage } = await parseApiJson<
        TutorStructuredResponse & {
          usage?: { usedToday?: number; dailyLimit?: number; remaining?: number; isUnlimited?: boolean };
        }
      >(response, `Server error (${response.status})`);
      if (errorMessage || !data) {
        throw new Error(errorMessage || `Server error (${response.status})`);
      }
      setAiFollowUp(data);
      setCompanionTab('steps');
      notifyStudyProgressUpdated('ai_quota', undefined, data.usage);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "Impossible d'interroger FAHAMNI AI.");
    } finally {
      setAiLoading(false);
    }
  };

  const handleAdminUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!examDetail || !uploadFile) return;

    if (!uploadFile.name.toLowerCase().endsWith('.pdf') && uploadFile.type !== 'application/pdf') {
      setUploadError('Please select a valid .pdf file.');
      return;
    }
    if (uploadFile.size > 12 * 1024 * 1024) {
      setUploadError('File exceeds the 12 MB maximum limit.');
      return;
    }

    setUploading(true);
    setUploadError(null);
    setUploadSuccess(null);

    try {
      const fileBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read local PDF file.'));
        reader.readAsDataURL(uploadFile);
      });

      const res = await apiFetch(`/api/admin/exams/${examDetail.id}/upload-pdf`, {
        method: 'POST',
        headers: {
          'X-Admin-Confirm': 'ADMIN_UPLOAD_EXAM_PDF',
        },
        body: JSON.stringify({
          filename: uploadFile.name,
          fileBase64,
          target: uploadTarget,
          visibility: 'AUTHENTICATED',
        }),
      });
      const { data, errorMessage } = await parseApiJson<{
        document?: { originalFilename: string; sizeBytes: number };
      }>(res, `Upload failed (${res.status}).`);
      if (errorMessage || !data?.document) {
        throw new Error(errorMessage || `Upload failed (${res.status}).`);
      }

      setUploadSuccess(`Uploaded "${data.document.originalFilename}" (${formatBytes(data.document.sizeBytes)}) successfully.`);
      setUploadFile(null);
      await loadExamDetail();
      if (uploadTarget === 'OFFICIAL_SOLUTION') {
        setLeftTab('official_pdf');
      } else if (uploadTarget === 'ORIGINAL_EXAM') {
        setLeftTab('exam_pdf');
      }
      setPdfRefreshNonce((n) => n + 1);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'PDF upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const displayTitle = examDetail?.title ?? interactivePaper?.sujetLabel ?? paperId;
  const displayProgram = examDetail?.program ?? interactivePaper?.program ?? 'BAC';
  const displayYear = examDetail?.year ?? interactivePaper?.year ?? 2024;
  const displayBranch = examDetail?.branchName ?? interactivePaper?.branch ?? 'Sciences Expérimentales';
  const displaySubject = examDetail?.subjectName ?? interactivePaper?.subjectKey ?? 'Mathématiques';
  const displayCoeff = examDetail?.coeff ?? interactivePaper?.coeff ?? 5;
  const displayDuration = examDetail
    ? formatDuration(examDetail.durationMinutes)
    : interactivePaper?.duration ?? '3h 30m';
  const displayMastered = examDetail ? examDetail.isMastered : fallbackMastered;
  const displayFavorite = examDetail?.isFavorite ?? false;

  const activeDownloadKind: 'exam' | 'official_solution' =
    leftTab === 'official_pdf' ? 'official_solution' : 'exam';

  return (
    <div className="flex flex-col w-full">
      {/* Sticky Sub-Header Controller */}
      <div className="sticky top-16 z-30 bg-surface-container-lowest/95 backdrop-blur-md shadow-sm">
        <div className="px-6 py-2.5 flex flex-wrap items-center justify-between gap-4 border-b border-surface-container">
          <div className="flex items-center gap-2 text-xs text-on-surface-variant min-w-0">
            <button
              type="button"
              onClick={onBackToArchive}
              className="hover:text-primary transition-colors flex items-center gap-1 cursor-pointer font-medium"
            >
              <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              Archive
            </button>
            <span>/</span>
            <span className="font-semibold">
              {displayProgram} {displayYear}
            </span>
            <span>/</span>
            <span className="text-on-surface font-semibold truncate">{displayTitle}</span>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold">
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              {examDetail?.verificationStatus === 'VERIFIED'
                ? 'Officiel Vérifié'
                : examDetail?.verificationStatus ?? 'ONEC Vérifié'}
            </span>
            {examDetail && (
              <span className="px-2.5 py-1 rounded-full bg-surface-container text-on-surface-variant text-[11px] font-code-formula font-semibold flex items-center gap-2">
                <span className="flex items-center gap-1">
                  <Eye className="w-3 h-3" aria-hidden="true" /> {examDetail.viewCount}
                </span>
                <span>·</span>
                <span className="flex items-center gap-1">
                  <Download className="w-3 h-3" aria-hidden="true" /> {examDetail.downloadCount}
                </span>
              </span>
            )}
          </div>
        </div>

        <div className="px-6 py-3 bg-surface-container-lowest flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center font-code-formula text-lg font-bold shadow-xs shrink-0">
              {displayProgram === 'UNIVERSITY' ? 'U' : '∑'}
            </div>
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base text-on-surface font-bold tracking-tight truncate">
                  {displayTitle}
                </h1>
                <span className="px-2 py-0.5 rounded-full bg-primary-fixed text-on-primary-fixed-variant text-[10px] font-bold tracking-wider uppercase">
                  {displayBranch}
                </span>
                {examDetail?.semester && (
                  <span className="px-2 py-0.5 rounded-full bg-surface-container text-on-surface text-[10px] font-code-formula font-bold">
                    {examDetail.semester}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 text-xs text-on-surface-variant flex-wrap">
                <span className="flex items-center gap-1">
                  <Sliders className="w-3 h-3" aria-hidden="true" /> {copy.coefficient} <strong>{displayCoeff}</strong>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1">
                  <Timer className="w-3 h-3" aria-hidden="true" /> {copy.duration} <strong>{displayDuration}</strong>
                </span>
                {examDetail?.universityName && (
                  <>
                    <span>•</span>
                    <span className="flex items-center gap-1 font-medium text-on-surface">
                      <Building2 className="w-3 h-3 text-primary" aria-hidden="true" />
                      {examDetail.universityName}
                    </span>
                  </>
                )}
                <span>•</span>
                <span className="flex items-center gap-1 text-secondary font-semibold truncate">
                  <Verified className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {examDetail?.source ?? 'ONEC Algérie'}
                </span>
              </div>
            </div>
          </div>

          {/* Layout Mode Toggle */}
          <div className="flex items-center gap-1 p-1 rounded-xl bg-surface-container-low shadow-inner">
            {(
              [
                { id: 'split', label: 'Side-by-Side', icon: Columns },
                { id: 'pdf', label: 'PDF Seul', icon: FileText },
                { id: 'ai', label: 'Mode Résolution AI', icon: Bot },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={viewMode === m.id}
                  onClick={() => setViewMode(m.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                    viewMode === m.id
                      ? 'bg-surface-container-lowest text-primary font-semibold shadow-sm'
                      : 'text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          {/* Utilities */}
          <div className="flex items-center gap-2 flex-wrap">
            {isAdmin && examDetail && (
              <button
                type="button"
                onClick={() => {
                  setUploadError(null);
                  setUploadSuccess(null);
                  setUploadModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary-fixed text-primary text-xs font-bold hover:bg-primary-fixed-dim transition-all cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{copy.uploadAdmin}</span>
              </button>
            )}

            <button
              type="button"
              disabled={!examDetail || favoriteSaving}
              onClick={handleToggleFavorite}
              aria-pressed={displayFavorite}
              aria-label={
                displayFavorite
                  ? 'Retirer cet examen des favoris'
                  : 'Ajouter cet examen aux favoris'
              }
              title={displayFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
              className={`p-2 rounded-lg transition-all cursor-pointer ${
                displayFavorite
                  ? 'bg-primary-fixed text-primary'
                  : 'bg-surface-container-low text-on-surface-variant hover:text-primary'
              }`}
            >
              <Bookmark
                className={`w-4 h-4 ${displayFavorite ? 'fill-current' : ''}`}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              disabled={downloadingPdf}
              onClick={() => handleDownloadPdf(activeDownloadKind)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all cursor-pointer whitespace-nowrap"
            >
              {downloadingPdf ? (
                <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4 text-primary" aria-hidden="true" />
              )}
              <span>
                {activeDownloadKind === 'official_solution'
                  ? uiLang === 'ar' ? 'تنزيل التصحيح PDF' : uiLang === 'fr' ? 'Télécharger le corrigé PDF' : 'Download Solution PDF'
                  : uiLang === 'ar' ? 'تنزيل الموضوع PDF' : uiLang === 'fr' ? 'Télécharger le sujet PDF' : 'Download Exam PDF'}
              </span>
            </button>

            <button
              type="button"
              disabled={!examDetail || masteredSaving}
              onClick={handleToggleMastered}
              aria-pressed={displayMastered}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all shadow-xs cursor-pointer whitespace-nowrap ${
                displayMastered
                  ? 'bg-secondary-container text-on-secondary-container'
                  : 'bg-secondary text-on-secondary hover:bg-secondary/90'
              }`}
            >
              <CheckCircle className="w-4 h-4" aria-hidden="true" />
              <span>{displayMastered ? 'Maîtrisé ✓' : 'Marquer Maîtrisé'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Split Canvas */}
      <div className="w-full px-4 lg:px-6 py-6 max-w-[1720px] mx-auto flex flex-col gap-6">
        {detailError && (
          <div className="p-4 rounded-2xl bg-error-container text-on-error-container text-xs font-semibold flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{detailError}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadExamDetail}
                className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface text-xs font-bold cursor-pointer hover:bg-surface-container-low transition-colors"
              >
                {copy.retry}
              </button>
              <button
                type="button"
                onClick={onBackToArchive}
                className="px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-bold cursor-pointer hover:bg-primary/90 transition-colors flex items-center gap-1.5"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>{copy.back}</span>
              </button>
            </div>
          </div>
        )}

        {loadingDetail && !examDetail ? (
          <div className="bg-surface-container-lowest rounded-2xl p-12 flex items-center justify-center gap-2.5 text-sm text-on-surface-variant">
            <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
            <span>{copy.loading}</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* LEFT PANEL: Real PDF Reader + Official Solution PDF + Interactive ONEC Sheet */}
            {viewMode !== 'ai' && (
              <section
                className={`${viewMode === 'pdf' ? 'lg:col-span-12 max-w-5xl mx-auto w-full' : 'lg:col-span-6'} flex flex-col gap-4`}
              >
                {/* Document Type Selector Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface-container-lowest shadow-sm">
                  <div className="flex items-center gap-1 flex-wrap">
                    <button
                      type="button"
                      aria-pressed={leftTab === 'exam_pdf'}
                      onClick={() => setLeftTab('exam_pdf')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                        leftTab === 'exam_pdf'
                          ? 'bg-primary text-on-primary shadow-xs'
                          : 'text-on-surface-variant hover:bg-surface-container'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{copy.subjectPdf}</span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={leftTab === 'official_pdf'}
                      onClick={() => setLeftTab('official_pdf')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                        leftTab === 'official_pdf'
                          ? 'bg-secondary text-on-secondary shadow-xs'
                          : 'text-on-surface-variant hover:bg-surface-container'
                      }`}
                    >
                      <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{copy.solutionPdf}</span>
                    </button>

                    {interactivePaper && (
                      <button
                        type="button"
                        aria-pressed={leftTab === 'interactive'}
                        onClick={() => setLeftTab('interactive')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                          leftTab === 'interactive'
                            ? 'bg-primary-fixed text-primary shadow-xs'
                            : 'text-on-surface-variant hover:bg-surface-container'
                        }`}
                      >
                        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{copy.interactive}</span>
                      </button>
                    )}
                  </div>

                  {leftTab === 'interactive' ? (
                    <div className="flex items-center bg-surface-container-low rounded-lg p-0.5">
                      <button
                        type="button"
                        onClick={() => setZoom((z) => Math.max(80, z - 10))}
                        aria-label={copy.zoomOut}
                        title={copy.zoomOut}
                        className="p-1 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <span className="font-code-formula text-xs font-semibold text-on-surface px-1.5">
                        {zoom}%
                      </span>
                      <button
                        type="button"
                        onClick={() => setZoom((z) => Math.min(130, z + 10))}
                        aria-label={copy.zoomIn}
                        title={copy.zoomIn}
                        className="p-1 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setZoom(100)}
                        aria-label={copy.resetZoom}
                        title={copy.resetZoom}
                        className="p-1 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
                      >
                        <Maximize2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <span
                      className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${
                        pdfSourceHeader === 'uploaded'
                          ? 'bg-secondary-container text-on-secondary-container'
                          : 'bg-surface-container text-on-surface-variant'
                      }`}
                    >
                      {pdfSourceHeader === 'uploaded'
                        ? 'PDF Officiel Téléversé'
                        : 'PDF Structuré FAHAMNI'}
                    </span>
                  )}
                </div>

                {/* Official Ministry Provenance Banner when viewing Official Solution */}
                {leftTab === 'official_pdf' && (
                  <div className="p-3.5 rounded-xl bg-secondary-container/75 text-on-secondary-container flex flex-col gap-1.5 border border-secondary/20">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-bold flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-secondary shrink-0" aria-hidden="true" />
                        {copy.verified}
                      </span>
                      {officialSolution?.documentFilename && (
                        <span className="font-code-formula text-[10px] font-semibold">
                          {officialSolution.documentFilename} ({formatBytes(officialSolution.documentSizeBytes)})
                        </span>
                      )}
                    </div>
                    {officialSolution?.summaryText && (
                      <p className="text-xs leading-relaxed opacity-90">{officialSolution.summaryText}</p>
                    )}
                  </div>
                )}

                {/* Real Authenticated PDF Preview Frame */}
                {leftTab !== 'interactive' ? (
                  <div className="bg-surface-container-lowest rounded-2xl shadow-[0_4px_24px_rgba(2,25,67,0.06)] overflow-hidden flex flex-col">
                    {pdfLoading ? (
                      <div className="h-[740px] flex flex-col items-center justify-center gap-2.5 text-on-surface-variant text-xs">
                        <Loader2 className="w-6 h-6 animate-spin text-primary" aria-hidden="true" />
                        <span>{copy.loadingPdf}</span>
                      </div>
                    ) : pdfError ? (
                      <div className="h-[420px] flex flex-col items-center justify-center gap-3 p-6 text-center">
                        <AlertCircle className="w-8 h-8 text-error" aria-hidden="true" />
                        <p className="text-sm font-bold text-on-surface">{copy.previewError}</p>
                        <p className="text-xs text-on-surface-variant max-w-md">{pdfError}</p>
                        <button
                          type="button"
                          onClick={() => setPdfRefreshNonce((n) => n + 1)}
                          className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold cursor-pointer"
                        >
                          {copy.retryLoad}
                        </button>
                      </div>
                    ) : pdfBytes ? (
                      <>
                        <PdfCanvasViewer
                          pdfData={pdfBytes}
                          title={leftTab === 'official_pdf' ? 'Official Solution PDF' : 'Original Exam PDF'}
                          onRetry={() => setPdfRefreshNonce((n) => n + 1)}
                        />
                        <div className="px-4 py-2.5 bg-surface-container-low/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-on-surface-variant">
                          <span className="truncate">
                            {leftTab === 'exam_pdf' && examDetail?.originalDocumentFilename
                              ? `Fichier source : ${examDetail.originalDocumentFilename} (${formatBytes(examDetail.originalDocumentSizeBytes)})`
                              : `Document PDF conforme ISO · ${examDetail?.slug ?? paperId}`}
                          </span>
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => handleDownloadPdf(activeDownloadKind)}
                              className="font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              {copy.download}
                            </button>
                            {pdfBlobUrl && (
                              <a
                                href={pdfBlobUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-semibold text-on-surface-variant hover:text-primary flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                                {copy.fullscreen}
                              </a>
                            )}
                          </div>
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : (
                  /* Interactive ONEC Question Sheet (when exercises exist for this paper) */
                  interactivePaper && (
                    <div
                      style={{ fontSize: `${zoom}%` }}
                      className="relative bg-surface-container-lowest rounded-2xl p-6 sm:p-8 lg:p-10 shadow-[0_4px_24px_rgba(2,25,67,0.06)] min-h-[760px] transition-all overflow-hidden"
                    >
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-[0.035] select-none">
                        <div className="w-80 h-80 rounded-full border-[20px] border-on-surface flex items-center justify-center text-center text-2xl font-bold font-arabic">
                          الجمهورية الجزائرية
                          <br />
                          ONEC {interactivePaper.program} {interactivePaper.year}
                        </div>
                      </div>

                      <header className="text-center pb-6 mb-6 relative z-10 border-b border-surface-container">
                        <p className="text-sm font-bold text-on-surface font-arabic">
                          الجمهورية الجزائرية الديمقراطية الشعبية
                        </p>
                        <p className="text-xs font-medium text-on-surface-variant mt-0.5 font-arabic">
                          وزارة التربية الوطنية — الديوان الوطني للامتحانات والمسابقات
                        </p>
                        <div className="mt-4 flex flex-col gap-1.5 bg-surface-container-low/70 p-3 rounded-xl text-xs">
                          <div className="flex items-center justify-between font-bold text-on-surface px-2">
                            <span className="font-arabic">
                              امتحان {interactivePaper.program} • دورة {interactivePaper.year}
                            </span>
                            <span>{interactivePaper.session}</span>
                          </div>
                          <div className="flex flex-wrap items-center justify-between text-on-surface-variant px-2 pt-1 gap-2">
                            <span>
                              الشعبة: <strong>{interactivePaper.branch}</strong>
                            </span>
                            <span>
                              المادة: <strong>{interactivePaper.subjectKey}</strong>
                            </span>
                            <span>
                              المدة: <strong>{interactivePaper.duration}</strong>
                            </span>
                          </div>
                        </div>
                      </header>

                      <div className="flex flex-col gap-6 relative z-10">
                        {interactivePaper.exercises.map((ex) => {
                          const exHasActive = ex.questions.some((q) => q.id === selectedQuestionId);
                          return (
                            <article
                              key={ex.id}
                              className={`relative p-5 rounded-2xl transition-all ${
                                exHasActive
                                  ? 'bg-surface-bright shadow-[0_2px_16px_rgba(36,89,211,0.08)] ring-2 ring-primary/40'
                                  : 'bg-surface-container-low/60'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                                <div className="flex items-center gap-2">
                                  <span className="px-2.5 py-1 rounded-md bg-primary-container text-on-primary font-code-formula text-xs font-bold">
                                    {ex.arabicLabel} ({ex.points})
                                  </span>
                                  <span className="text-sm text-on-surface font-bold">{ex.title}</span>
                                </div>
                                {exHasActive && (
                                  <span className="px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold flex items-center gap-1">
                                    <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse" />
                                    Focus Actif Fahamni
                                  </span>
                                )}
                              </div>

                              <div className="text-sm text-on-surface leading-relaxed mb-4">
                                <p className="font-arabic text-right leading-relaxed" dir="rtl">
                                  <MathText text={ex.preambleArabic} />
                                </p>
                                {ex.preambleFormulaLatex && (
                                  <div className="p-3 my-2 bg-surface-container-low rounded-xl text-center font-bold text-primary">
                                    <MathText text={ex.preambleFormulaLatex} pureLatex displayMode />
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-col gap-2.5">
                                {ex.questions.map((q) => {
                                  const isSelected = q.id === selectedQuestionId;
                                  return (
                                    <div
                                      key={q.id}
                                      className={`relative p-3.5 rounded-xl transition-all ${
                                        isSelected
                                          ? 'bg-surface-container-high/70 shadow-xs'
                                          : 'hover:bg-surface-container-low'
                                      }`}
                                    >
                                      {isSelected && (
                                        <div className="absolute start-0 top-3 bottom-3 w-1.5 bg-primary-container rounded-e-full" />
                                      )}
                                      <button
                                        type="button"
                                        aria-pressed={isSelected}
                                        onClick={() => {
                                          setSelectedQuestionId(q.id);
                                          setAiFollowUp(null);
                                        }}
                                        className="w-full text-start cursor-pointer"
                                      >
                                        <div className="flex items-start justify-between gap-3 ps-1">
                                          <div className="flex items-start gap-2.5">
                                            <span className="font-bold font-code-formula text-primary text-sm mt-0.5 shrink-0">
                                              {q.number}
                                            </span>
                                            <div className="flex flex-col">
                                              <span className="text-on-surface font-semibold text-sm font-arabic leading-relaxed">
                                                <MathText text={q.arabicPrompt} />
                                              </span>
                                              <span className="text-xs text-on-surface-variant mt-1">
                                                <MathText text={q.frenchPrompt} />
                                              </span>
                                            </div>
                                          </div>
                                          <span
                                            className={`font-code-formula text-xs font-bold px-2 py-0.5 rounded shrink-0 ${
                                              isSelected
                                                ? 'bg-primary text-on-primary'
                                                : 'bg-surface-container text-on-surface-variant'
                                            }`}
                                          >
                                            [{q.points}]
                                          </span>
                                        </div>
                                      </button>

                                      {isSelected && showStickyNote && (
                                        <div
                                          onClick={(e) => e.stopPropagation()}
                                          className="mt-3 p-2.5 rounded-lg bg-tertiary-fixed text-on-tertiary-fixed flex items-start gap-2 shadow-xs text-xs"
                                        >
                                          <StickyNote className="w-4 h-4 text-tertiary mt-0.5 shrink-0" aria-hidden="true" />
                                          <div className="flex-1 flex flex-col gap-1">
                                            <span className="font-bold">{copy.myNote}</span>
                                            <textarea
                                              rows={2}
                                              aria-label={copy.revisionNote}
                                              value={stickyNote}
                                              onChange={(e) => handleUpdateStickyNote(e.target.value)}
                                              className="w-full bg-surface-container-lowest/70 rounded p-1.5 text-xs text-on-tertiary-fixed focus:outline-none"
                                            />
                                          </div>
                                          <button
                                            type="button"
                                            aria-label={copy.hideNote}
                                            onClick={() => setShowStickyNote(false)}
                                            className="text-tertiary hover:text-on-tertiary-fixed cursor-pointer"
                                          >
                                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  )
                )}
              </section>
            )}

            {/* RIGHT PANEL: FAHAMNI AI Companion (Unmistakably distinguished from Official Correction) */}
            {viewMode !== 'pdf' && (
              <aside
                className={`${viewMode === 'ai' ? 'lg:col-span-12 max-w-4xl mx-auto w-full' : 'lg:col-span-6'} flex flex-col gap-4 lg:sticky lg:top-44`}
              >
                <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
                  {/* Clear AI vs. Official Distinction Banner */}
                  <div className="px-3.5 py-2.5 rounded-xl bg-indigo-50 text-indigo-900 border border-indigo-200/80 flex items-center justify-between gap-2 flex-wrap text-[11px]">
                    <span className="font-bold flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" aria-hidden="true" />
                      {copy.aiExplanation}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDownloadPdf('ai_solution')}
                      className="font-bold text-indigo-700 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" aria-hidden="true" />
                      {copy.aiGuide}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-container pb-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-primary-fixed text-primary flex items-center justify-center shrink-0">
                        <Bot className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div>
                        <h2 className="text-base font-bold text-on-surface">
                          {copy.tutor}
                        </h2>
                        <p className="text-xs text-on-surface-variant">
                          {selectedEntry ? (
                            <>
                              Focus :{' '}
                              <strong className="text-primary">
                                {selectedEntry.ex.arabicLabel} — Question {selectedEntry.q.number}
                              </strong>{' '}
                              ({selectedEntry.q.points})
                            </>
                          ) : (
                            <>
                              {copy.context} <strong className="text-primary">{displaySubject}</strong> ·{' '}
                              {displayProgram} {displayYear}
                            </>
                          )}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenSimulatorForSubject(displaySubject)}
                      className="px-3 py-1.5 rounded-lg bg-primary-fixed text-primary text-xs font-bold hover:bg-primary-fixed-dim transition-colors cursor-pointer"
                    >
                      {copy.simulate}
                    </button>
                  </div>

                  {/* Tabs when interactive questions exist */}
                  {selectedEntry && (
                    <div className="flex items-center gap-1.5 bg-surface-container-low p-1 rounded-xl overflow-x-auto">
                      {[
                        { id: 'steps' as const, label: 'Résolution Pas-à-Pas' },
                        { id: 'bareme' as const, label: 'سلم التنقيط (Barème)' },
                        { id: 'traps' as const, label: 'فخاخ شائعة (Pièges)' },
                      ].map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          aria-pressed={companionTab === tab.id}
                          onClick={() => setCompanionTab(tab.id)}
                          className={`px-3 py-2 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                            companionTab === tab.id
                              ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                              : 'text-on-surface-variant hover:text-on-surface font-medium'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Body */}
                  <div className="flex flex-col gap-3.5 max-h-[500px] overflow-y-auto pe-1">
                    {aiFollowUp ? (
                      <div className="p-4 rounded-xl bg-indigo-50/70 border border-indigo-200/70 flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-indigo-800 flex items-center gap-1.5">
                            <Sparkles className="w-4 h-4" aria-hidden="true" />
                            {copy.aiAnswer}
                          </span>
                          <button
                            type="button"
                            onClick={() => setAiFollowUp(null)}
                            className="text-xs text-primary font-semibold hover:underline cursor-pointer"
                          >
                            {copy.reset}
                          </button>
                        </div>
                        <p className="text-xs sm:text-sm text-on-surface leading-relaxed">
                          <MathText text={aiFollowUp.intro} />
                        </p>
                        {aiFollowUp.expressionLatex && (
                          <div className="p-2.5 rounded-lg bg-surface-container-lowest overflow-x-auto">
                            <MathText
                              text={aiFollowUp.expressionLatex}
                              pureLatex
                              displayMode
                              className="text-xs text-primary font-bold"
                            />
                          </div>
                        )}
                        {aiFollowUp.steps.map((st, idx) => (
                          <div
                            key={idx}
                            className="p-3 rounded-lg bg-surface-container-lowest shadow-xs flex flex-col gap-1.5"
                          >
                            <span className="text-xs font-bold text-primary">{st.title}</span>
                            <p className="text-xs text-on-surface-variant">
                              <MathText text={st.explanation} />
                            </p>
                            {st.formulaLatex && (
                              <div className="p-2 rounded bg-surface-container-low overflow-x-auto">
                                <MathText
                                  text={st.formulaLatex}
                                  pureLatex
                                  className="text-xs text-primary font-bold"
                                />
                              </div>
                            )}
                          </div>
                        ))}
                        {aiFollowUp.trapWarning && (
                          <div className="p-3 rounded-lg bg-error-container/50 text-on-error-container text-xs flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                            <MathText text={aiFollowUp.trapWarning} />
                          </div>
                        )}
                      </div>
                    ) : selectedEntry ? (
                      <>
                        {companionTab === 'steps' && (
                          <>
                            {selectedEntry.q.steps.map((step, idx) => (
                              <div
                                key={idx}
                                className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-2"
                              >
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <span className="text-xs font-bold text-on-surface">{step.title}</span>
                                  <span className="px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                                    {step.badge}
                                  </span>
                                </div>
                                <p className="text-xs text-on-surface-variant leading-relaxed">
                                  <MathText text={step.explanation} />
                                </p>
                                <div className="p-3 rounded-lg bg-surface-container-lowest overflow-x-auto shadow-xs">
                                  <MathText
                                    text={step.formulaLatex}
                                    pureLatex
                                    className="text-xs sm:text-sm font-bold text-primary"
                                  />
                                </div>
                              </div>
                            ))}
                            <div className="p-3.5 rounded-xl bg-surface-container-low flex items-start gap-2.5 text-xs">
                              <Lightbulb className="w-4 h-4 text-secondary shrink-0 mt-0.5" aria-hidden="true" />
                              <div className="text-on-surface-variant leading-relaxed">
                                <strong className="text-on-surface block mb-0.5">
                                  {copy.teachingNotes}:
                                </strong>
                                <MathText text={selectedEntry.q.inspectorNote} />
                              </div>
                            </div>
                          </>
                        )}

                        {companionTab === 'bareme' &&
                          selectedEntry.q.baremeBreakdown.map((b, i) => (
                            <div
                              key={i}
                              className="p-3.5 rounded-xl bg-surface-container-low flex items-center justify-between gap-3"
                            >
                              <div>
                                <p className="text-xs font-bold text-on-surface">{b.step}</p>
                                <p className="text-[11px] text-on-surface-variant">{b.note}</p>
                              </div>
                              <span className="px-2.5 py-1 rounded-lg bg-primary-fixed text-primary font-code-formula text-xs font-bold shrink-0">
                                {b.pts}
                              </span>
                            </div>
                          ))}

                        {companionTab === 'traps' &&
                          selectedEntry.q.commonTraps.map((trap, i) => (
                            <div
                              key={i}
                              className="p-3.5 rounded-xl bg-error-container/40 text-on-error-container flex items-start gap-2.5 text-xs leading-relaxed"
                            >
                              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                              <MathText text={trap} />
                            </div>
                          ))}
                      </>
                    ) : (
                      /* Live PostgreSQL Exam & Solution Breakdown for BEM / University / Other Archive Exams */
                      <div className="flex flex-col gap-3">
                        {officialSolution && (
                          <div className="p-4 rounded-xl bg-secondary-container/50 border border-secondary/20 flex flex-col gap-1.5">
                            <span className="text-xs font-bold text-on-secondary-container flex items-center gap-1.5">
                              <ShieldCheck className="w-4 h-4 text-secondary" aria-hidden="true" />
                              {copy.officialSolution}
                            </span>
                            <p className="text-xs text-on-surface leading-relaxed">
                              {officialSolution.summaryText}
                            </p>
                          </div>
                        )}

                        {aiSolutionRecord && (
                          <div className="p-4 rounded-xl bg-indigo-50/70 border border-indigo-200/70 flex flex-col gap-1.5">
                            <span className="text-xs font-bold text-indigo-800 flex items-center gap-1.5">
                              <Bot className="w-4 h-4 text-indigo-600" aria-hidden="true" />
                              Notes Pédagogiques IA (FAHAMNI)
                            </span>
                            <p className="text-xs text-on-surface leading-relaxed">
                              {aiSolutionRecord.summaryText}
                            </p>
                          </div>
                        )}

                        {examDetail?.topicsJson && examDetail.topicsJson.length > 0 && (
                          <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-2">
                            <span className="text-xs font-bold text-on-surface">
                              {copy.keyTopics}
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {examDetail.topicsJson.map((topic) => (
                                <button
                                  key={topic}
                                  type="button"
                                  disabled={aiLoading}
                                  onClick={() =>
                                    handleAskCompanion(
                                      `Explique-moi la méthode complète et les pièges à éviter sur "${topic}" dans cet examen.`
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-surface-container-lowest hover:bg-primary-fixed text-xs font-semibold text-primary transition-colors cursor-pointer"
                                >
                                  {topic} →
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Quick AI Triggers & Contextual Input */}
                  <div className="flex flex-col gap-2.5 pt-2 border-t border-surface-container">
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        'Expliquer en Darija + Français',
                        'Donner les pièges du barème officiel',
                        'Générer un exercice similaire corrigé',
                      ].map((quick) => (
                        <button
                          key={quick}
                          type="button"
                          disabled={aiLoading}
                          onClick={() => handleAskCompanion(quick)}
                          className="px-2.5 py-1 rounded-full bg-surface-container-low hover:bg-surface-container text-[11px] font-semibold text-primary transition-colors cursor-pointer"
                        >
                          {quick}
                        </button>
                      ))}
                    </div>

                    {aiError && (
                      <div className="p-2.5 rounded-lg bg-error-container text-on-error-container text-xs flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{aiError}</span>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={aiQuestionInput}
                        onChange={(e) => setAiQuestionInput(e.target.value)}
                        aria-label={
                          selectedEntry
                            ? `Posez une question sur Q${selectedEntry.q.number}`
                            : `Posez une question à FAHAMNI AI sur ${displaySubject}`
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAskCompanion();
                          }
                        }}
                        placeholder={
                          selectedEntry
                            ? `Posez une question sur Q${selectedEntry.q.number}...`
                            : `Posez une question à FAHAMNI AI sur ${displaySubject}...`
                        }
                        className="flex-1 h-10 px-3.5 rounded-xl bg-surface-container-low text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/20"
                      />
                      <button
                        type="button"
                        disabled={aiLoading || !aiQuestionInput.trim()}
                        onClick={() => handleAskCompanion()}
                        className="h-10 px-4 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary disabled:opacity-50 flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        {aiLoading ? (
                          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <SendHorizontal className="w-4 h-4" aria-hidden="true" />
                        )}
                        <span>{copy.analyze}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </aside>
            )}
          </div>
        )}

        {/* Related Exams from PostgreSQL */}
        {relatedExams.length > 0 && (
          <section className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-3">
            <h3 className="text-sm font-bold text-on-surface">
              {copy.related} ({displayProgram})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {relatedExams.map((rel) => (
                <button
                  key={rel.id}
                  type="button"
                  onClick={() => onSelectRelatedExam?.(rel.slug)}
                  className="p-3.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-start transition-all flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="min-w-0">
                    <span className="text-[11px] font-code-formula font-bold text-primary block">
                      {rel.program} {rel.year} · Coeff {rel.coeff}
                    </span>
                    <span className="text-xs font-bold text-on-surface truncate block mt-0.5">
                      {rel.title}
                    </span>
                  </div>
                  <FileText className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Admin Inline PDF Upload Modal */}
      {uploadModalOpen && isAdmin && examDetail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="exam-upload-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setUploadModalOpen(false);
          }}
          className="fixed inset-0 bg-on-surface/45 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        >
          <div className="bg-surface-container-lowest rounded-3xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 id="exam-upload-modal-title" className="text-base font-bold text-on-surface">
                  Upload Exam PDF (Admin)
                </h2>
                <p className="text-xs text-on-surface-variant truncate">{examDetail.title}</p>
              </div>
              <button
                type="button"
                aria-label={copy.close}
                onClick={() => setUploadModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-surface-container cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleAdminUploadSubmit} className="flex flex-col gap-4">
              <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                {copy.target}
                <select
                  value={uploadTarget}
                  onChange={(e) =>
                    setUploadTarget(
                      e.target.value as 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION'
                    )
                  }
                  className="h-10 px-3 rounded-xl bg-surface-container-low text-xs text-on-surface focus:outline-none"
                >
                  <option value="ORIGINAL_EXAM">{copy.original}</option>
                  <option value="OFFICIAL_SOLUTION">{copy.official}</option>
                  <option value="AI_SOLUTION">{copy.ai}</option>
                </select>
              </label>

              <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                {copy.pdfLimit}
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(e) => {
                    setUploadError(null);
                    setUploadSuccess(null);
                    setUploadFile(e.target.files?.[0] ?? null);
                  }}
                  className="p-2.5 rounded-xl bg-surface-container-low text-xs text-on-surface file:me-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-primary file:text-on-primary file:text-xs file:font-bold"
                />
              </label>

              {uploadError && (
                <div className="p-3 rounded-xl bg-error-container text-on-error-container text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{uploadError}</span>
                </div>
              )}

              {uploadSuccess && (
                <div className="p-3 rounded-xl bg-secondary-container text-on-secondary-container text-xs flex items-center gap-2">
                  <CheckCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{uploadSuccess}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setUploadModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-surface-container-low text-xs font-semibold text-on-surface cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={!uploadFile || uploading}
                  className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                >
                  {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Upload className="w-3.5 h-3.5" aria-hidden="true" />}
                  <span>{copy.uploadLink}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
