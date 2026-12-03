import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Building2,
  CheckCircle2,
  ClipboardList,
  CloudDownload,
  Download,
  Eye,
  FileText,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Upload,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { PdfCanvasViewer } from '../components/PdfCanvasViewer';
import { apiFetch, parseApiJson } from '../lib/api';
import { triggerBlobDownload } from '../lib/i18n';

type AdminTab = 'overview' | 'students' | 'exams' | 'content' | 'taxonomy' | 'billing_audit';

interface AdminOverviewData {
  kpis: {
    totalUsers: number;
    adminCount: number;
    studentCount: number;
    activeUsers: number;
    totalExams: number;
    publishedExams: number;
    totalDocuments: number;
    totalCourses: number;
    totalLessons: number;
    totalExercises: number;
    totalQuizAttempts: number;
    avgPracticeAccuracy: number;
    totalRevenueDzd: number;
    totalPayments: number;
  };
  aiAnalytics: {
    totalConversations: number;
    totalAssistantReplies: number;
    repliesLast24h: number;
    totalTokensEstimate: number;
    positiveFeedback: number;
    negativeFeedback: number;
    topAiSubjects: { subject: string; count: number }[];
  };
  planDistribution: {
    FREE: number;
    STUDENT_PRO: number;
    PREMIUM: number;
  };
  students: {
    uid: string;
    email: string;
    fullName: string;
    arabicName: string;
    role: 'STUDENT' | 'ADMIN';
    isActive: boolean;
    educationLevel: string;
    branch: string;
    wilaya: string;
    planTier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
    creditsDzd: number;
    studyStreakDays: number;
    createdAt: string;
  }[];
  recentPayments: {
    id: number;
    referenceCode: string;
    provider: string;
    amountDzd: number;
    currency: string;
    status: string;
    userEmail: string;
    userName: string;
    createdAt: string;
  }[];
  recentAudits: {
    id: number;
    actorUid: string | null;
    action: string;
    entityType: string;
    entityId: string | null;
    createdAt: string;
  }[];
}

interface AdminContentCatalog {
  levels: { id: number; code: string; name: string; arabicName: string }[];
  branches: { id: number; levelId: number; code: string; name: string; arabicName: string }[];
  subjects: { id: number; code: string; name: string; arabicName: string; coefficient: number }[];
  universities: { id: number; code: string; name: string; arabicName: string; wilaya: string; city: string }[];
  exams: {
    id: number;
    slug: string;
    title: string;
    program: string;
    year: number;
    sessionLabel: string;
    subjectName: string;
    verificationStatus: string;
    publicationStatus: string;
    hasUploadedPdf: boolean;
    viewCount: number;
    downloadCount: number;
  }[];
  courses: {
    id: number;
    slug: string;
    title: string;
    arabicTitle: string;
    subjectName: string;
    estimatedMinutes: number;
    lessonCount: number;
    isPublished: boolean;
  }[];
  exercises: {
    id: number;
    subjectName: string;
    exerciseType: string;
    difficulty: string;
    sourceTag: string;
    promptPreview: string;
    points: number;
    isPublished: boolean;
  }[];
}

interface AdminDocumentRow {
  id: number;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Prefix: string;
  visibility: string;
  uploaderName: string;
  uploaderEmail: string;
  createdAt: string;
  linkedTo: { examId: number; examTitle: string; linkKind: string }[];
}

interface AdminExamOption {
  id: number;
  slug: string;
  title: string;
  program: string;
  year: number;
  hasUploadedOriginal: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AdminDashboardView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [catalog, setCatalog] = useState<AdminContentCatalog | null>(null);
  const [documentsList, setDocumentsList] = useState<AdminDocumentRow[]>([]);
  const [examOptions, setExamOptions] = useState<AdminExamOption[]>([]);

  // Search filters
  const [studentQuery, setStudentQuery] = useState('');
  const [auditQuery, setAuditQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // PDF upload state
  const [selectedExamId, setSelectedExamId] = useState('');
  const [uploadTarget, setUploadTarget] = useState<'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION'>('ORIGINAL_EXAM');
  const [uploadVisibility, setUploadVisibility] = useState<'AUTHENTICATED' | 'PUBLIC' | 'PRIVATE'>('AUTHENTICATED');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ title: string; bytes: Uint8Array } | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Cloud Archive Sync state
  const [syncMode, setSyncMode] = useState<'url' | 'inline'>('url');
  const [syncManifestUrl, setSyncManifestUrl] = useState('');
  const [syncManifestText, setSyncManifestText] = useState('');
  const [syncFormat, setSyncFormat] = useState<'auto' | 'json' | 'csv'>('auto');
  const [syncResult, setSyncResult] = useState<{
    dryRun: boolean;
    totalEntries: number;
    createdExams: number;
    importedPdfs: number;
    skippedPdfs: number;
    failedItems: number;
    items: Array<{
      slug: string;
      title: string;
      status: 'IMPORTED' | 'SKIPPED' | 'VALIDATED' | 'FAILED';
      examCreated: boolean;
      examPdfStatus: string;
      solutionPdfStatus: string;
      message: string;
    }>;
  } | null>(null);

  // Create Exam form
  const [examTitle, setExamTitle] = useState('');
  const [examProgram, setExamProgram] = useState<'BAC' | 'BEM' | 'UNIVERSITY'>('BAC');
  const [examYear, setExamYear] = useState(2025);
  const [examSubjectId, setExamSubjectId] = useState('');
  const [examCoeff, setExamCoeff] = useState(5);

  // Create Course & Lesson forms
  const [courseTitle, setCourseTitle] = useState('');
  const [courseDesc, setCourseDesc] = useState('');
  const [courseSubjectId, setCourseSubjectId] = useState('');
  const [lessonCourseId, setLessonCourseId] = useState('');
  const [lessonTitle, setLessonTitle] = useState('');
  const [lessonBody, setLessonBody] = useState('');

  // Create Exercise form
  const [exSubjectId, setExSubjectId] = useState('');
  const [exType, setExType] = useState<'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING'>('MCQ');
  const [exSource, setExSource] = useState('BAC 2025 • Entraînement');
  const [exPrompt, setExPrompt] = useState('');
  const [exCorrect, setExCorrect] = useState('A');
  const [exExplanation, setExExplanation] = useState('');

  // Taxonomy forms
  const [subCode, setSubCode] = useState('');
  const [subName, setSubName] = useState('');
  const [subArabic, setSubArabic] = useState('');
  const [subCoeff, setSubCoeff] = useState(4);

  const [brLevelId, setBrLevelId] = useState('');
  const [brCode, setBrCode] = useState('');
  const [brName, setBrName] = useState('');
  const [brArabic, setBrArabic] = useState('');

  const [uniCode, setUniCode] = useState('');
  const [uniName, setUniName] = useState('');
  const [uniArabic, setUniArabic] = useState('');
  const [uniWilaya, setUniWilaya] = useState('');
  const [uniCity, setUniCity] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  const closePreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewDoc(null);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ovRes, catRes, docRes] = await Promise.all([
        apiFetch('/api/admin/overview'),
        apiFetch('/api/admin/content'),
        apiFetch('/api/admin/documents'),
      ]);
      const [ovParsed, catParsed, docParsed] = await Promise.all([
        parseApiJson<AdminOverviewData>(ovRes, 'Unable to load admin overview.'),
        parseApiJson<AdminContentCatalog>(catRes, 'Unable to load admin catalog.'),
        parseApiJson<{ documents?: AdminDocumentRow[]; exams?: AdminExamOption[] }>(
          docRes,
          'Unable to load admin documents.'
        ),
      ]);

      if (ovParsed.errorMessage || !ovParsed.data) {
        throw new Error(ovParsed.errorMessage || 'Unable to load admin overview.');
      }
      if (catParsed.errorMessage || !catParsed.data) {
        throw new Error(catParsed.errorMessage || 'Unable to load admin catalog.');
      }
      if (docParsed.errorMessage || !docParsed.data) {
        throw new Error(docParsed.errorMessage || 'Unable to load admin documents.');
      }

      const parsedCat = catParsed.data;
      setOverview(ovParsed.data);
      setCatalog(parsedCat);
      setDocumentsList(Array.isArray(docParsed.data.documents) ? docParsed.data.documents : []);
      const exOpts = Array.isArray(docParsed.data.exams) ? docParsed.data.exams : [];
      setExamOptions(exOpts);

      if (exOpts.length > 0) {
        setSelectedExamId((prev) => prev || String(exOpts[0].id));
      }
      if (parsedCat.subjects.length > 0) {
        const firstSub = String(parsedCat.subjects[0].id);
        setExamSubjectId((prev) => prev || firstSub);
        setCourseSubjectId((prev) => prev || firstSub);
        setExSubjectId((prev) => prev || firstSub);
      }
      if (parsedCat.courses.length > 0) {
        const firstCourse = String(parsedCat.courses[0].id);
        setLessonCourseId((prev) => prev || firstCourse);
      }
      if (parsedCat.levels.length > 0) {
        const firstLevel = String(parsedCat.levels[0].id);
        setBrLevelId((prev) => prev || firstLevel);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load administrator console.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [loadAll]);

  useEffect(() => {
    if (!previewDoc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePreview();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewDoc, closePreview]);

  const handleUpdateUser = async (
    uid: string,
    patch: { role?: 'STUDENT' | 'ADMIN'; isActive?: boolean; planTier?: 'FREE' | 'STUDENT_PRO' | 'PREMIUM' }
  ) => {
    setBusyKey(`user-${uid}`);
    setError(null);
    try {
      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(uid)}`, {
        method: 'PATCH',
        headers: {
          'X-Admin-Confirm': 'ADMIN_UPDATE_USER_ACCOUNT',
        },
        body: JSON.stringify(patch),
      });
      const { errorMessage } = await parseApiJson(res, 'User update failed.');
      if (errorMessage) throw new Error(errorMessage);
      showToast('Compte utilisateur mis à jour et journalisé.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'User update failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUploadPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExamId || !selectedFile) return;
    if (!selectedFile.name.toLowerCase().endsWith('.pdf') && selectedFile.type !== 'application/pdf') {
      setError('Seuls les fichiers PDF valides (.pdf) sont autorisés.');
      return;
    }
    if (selectedFile.size > 12 * 1024 * 1024) {
      setError('Le fichier dépasse la taille maximale de 12 Mo.');
      return;
    }

    setBusyKey('upload-pdf');
    setError(null);
    try {
      const fileBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Impossible de lire le fichier PDF.'));
        reader.readAsDataURL(selectedFile);
      });
      const res = await apiFetch(`/api/admin/exams/${encodeURIComponent(selectedExamId)}/upload-pdf`, {
        method: 'POST',
        headers: {
          'X-Admin-Confirm': 'ADMIN_UPLOAD_EXAM_PDF',
        },
        body: JSON.stringify({
          filename: selectedFile.name,
          fileBase64,
          target: uploadTarget,
          visibility: uploadVisibility,
        }),
      });
      const { data, errorMessage } = await parseApiJson<{
        document?: { originalFilename?: string };
      }>(res, 'Échec du téléversement PDF.');
      if (errorMessage) throw new Error(errorMessage);
      setSelectedFile(null);
      showToast(`PDF "${data?.document?.originalFilename ?? selectedFile.name}" enregistré et lié.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec du téléversement PDF.');
    } finally {
      setBusyKey(null);
    }
  };

  const handlePreviewDocument = async (doc: AdminDocumentRow) => {
    try {
      const res = await apiFetch(`/api/documents/${doc.id}`);
      if (!res.ok) throw new Error(`Impossible d'afficher le document (${res.status}).`);
      const arrayBuffer = await res.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      if (bytes.byteLength === 0) throw new Error('Le fichier PDF est vide.');
      setPreviewDoc({ title: doc.originalFilename, bytes });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Aperçu PDF indisponible.');
    }
  };

  const handleLoadSampleManifest = (kind: 'json' | 'csv') => {
    setSyncMode('inline');
    setSyncFormat(kind);
    if (kind === 'json') {
      setSyncManifestText(
        JSON.stringify(
          {
            exams: [
              {
                slug: 'bac-2024-maths-sciences-exp',
                title: 'BAC 2024 — Mathématiques (Sciences Expérimentales)',
                arabicTitle: 'بكالوريا 2024 — الرياضيات (علوم تجريبية)',
                program: 'BAC',
                year: 2024,
                sessionLabel: 'Session Juin 2024',
                subject: 'Mathématiques',
                branch: 'Sciences Expérimentales',
                coeff: 5,
                durationMinutes: 210,
                source: 'ONEC Officiel',
                examPdfUrl: 'https://raw.githubusercontent.com/<org>/<repo>/main/pdfs/bac-2024-maths-se.pdf',
                solutionPdfUrl: 'https://raw.githubusercontent.com/<org>/<repo>/main/pdfs/bac-2024-maths-se-corrige.pdf',
                visibility: 'AUTHENTICATED',
              },
            ],
          },
          null,
          2
        )
      );
    } else {
      setSyncManifestText(
        [
          'slug,title,program,year,subject,branch,coeff,durationMinutes,examPdfUrl,solutionPdfUrl',
          'bac-2024-physique-se,"BAC 2024 — Sciences Physiques (SE)",BAC,2024,Physique,Sciences Expérimentales,5,210,https://drive.google.com/file/d/YOUR_EXAM_FILE_ID/view,https://drive.google.com/file/d/YOUR_SOLUTION_FILE_ID/view',
        ].join('\n')
      );
    }
  };

  const handleRunArchiveSync = async (dryRun: boolean) => {
    if (syncMode === 'url' && !syncManifestUrl.trim()) {
      setError('Veuillez saisir une URL HTTPS de manifeste (GitHub, Google Drive, S3 ou GCS).');
      return;
    }
    if (syncMode === 'inline' && !syncManifestText.trim()) {
      setError('Veuillez coller un manifeste JSON ou CSV.');
      return;
    }

    setBusyKey(dryRun ? 'sync-dry-run' : 'sync-archive');
    setError(null);
    setSyncResult(null);
    try {
      const res = await apiFetch('/api/admin/exams/sync-manifest', {
        method: 'POST',
        headers: {
          'X-Admin-Confirm': 'ADMIN_SYNC_EXAM_ARCHIVE',
        },
        body: JSON.stringify({
          ...(syncMode === 'url'
            ? { manifestUrl: syncManifestUrl.trim() }
            : { manifestText: syncManifestText }),
          format: syncFormat,
          dryRun,
        }),
      });
      const { data, errorMessage } = await parseApiJson<NonNullable<typeof syncResult>>(
        res,
        'Échec de la synchronisation de l’archive.'
      );
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Échec de la synchronisation de l’archive.');
      }
      setSyncResult(data);
      if (dryRun) {
        showToast(`Prévisualisation réussie : ${data.totalEntries} examen(s) validé(s).`);
      } else {
        showToast(
          `Synchronisation terminée : ${data.createdExams} créé(s), ${data.importedPdfs} PDF importé(s), ${data.skippedPdfs} inchangé(s).`
        );
        await loadAll();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de la synchronisation de l’archive.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDownloadDocument = async (doc: AdminDocumentRow) => {
    try {
      const res = await apiFetch(`/api/documents/${doc.id}?download=1`);
      if (!res.ok) throw new Error(`Téléchargement impossible (${res.status}).`);
      const blob = await res.blob();
      triggerBlobDownload(blob, doc.originalFilename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Téléchargement impossible.');
    }
  };

  const handleDeleteDocument = async (docId: number) => {
    setBusyKey(`del-doc-${docId}`);
    setError(null);
    try {
      const res = await apiFetch(`/api/admin/documents/${docId}`, {
        method: 'DELETE',
        headers: {
          'X-Admin-Confirm': 'ADMIN_DELETE_DOCUMENT',
        },
      });
      const { errorMessage } = await parseApiJson(res, 'Suppression impossible.');
      if (errorMessage) throw new Error(errorMessage);
      showToast('Document PDF supprimé.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Suppression impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!examTitle.trim() || !examSubjectId) return;
    setBusyKey('create-exam');
    setError(null);
    try {
      const res = await apiFetch('/api/admin/exams', {
        method: 'POST',
        body: JSON.stringify({
          title: examTitle.trim(),
          program: examProgram,
          year: Number(examYear),
          subjectId: Number(examSubjectId),
          coeff: Number(examCoeff),
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ exam?: { title?: string } }>(
        res,
        'Création examen impossible.'
      );
      if (errorMessage) throw new Error(errorMessage);
      setExamTitle('');
      showToast(`Examen "${data?.exam?.title ?? examTitle.trim()}" ajouté à l'archive.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création examen impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handlePatchExam = async (
    examId: number,
    patch: { publicationStatus?: string; verificationStatus?: string }
  ) => {
    setBusyKey(`exam-${examId}`);
    setError(null);
    try {
      const res = await apiFetch(`/api/admin/exams/${examId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const { errorMessage } = await parseApiJson(res, 'Mise à jour examen impossible.');
      if (errorMessage) throw new Error(errorMessage);
      showToast('Statut de l’examen mis à jour.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mise à jour examen impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!courseTitle.trim() || !courseDesc.trim() || !courseSubjectId) return;
    setBusyKey('create-course');
    setError(null);
    try {
      const res = await apiFetch('/api/admin/courses', {
        method: 'POST',
        body: JSON.stringify({
          title: courseTitle.trim(),
          description: courseDesc.trim(),
          subjectId: Number(courseSubjectId),
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ course?: { title?: string } }>(
        res,
        'Création cours impossible.'
      );
      if (errorMessage) throw new Error(errorMessage);
      setCourseTitle('');
      setCourseDesc('');
      showToast(`Cours "${data?.course?.title ?? courseTitle.trim()}" publié dans My Learning.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création cours impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lessonCourseId || !lessonTitle.trim() || !lessonBody.trim()) return;
    setBusyKey('create-lesson');
    setError(null);
    try {
      const res = await apiFetch('/api/admin/lessons', {
        method: 'POST',
        body: JSON.stringify({
          courseId: Number(lessonCourseId),
          title: lessonTitle.trim(),
          contentMarkdown: lessonBody.trim(),
          keyFormulas: [],
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ lesson?: { title?: string } }>(
        res,
        'Création leçon impossible.'
      );
      if (errorMessage) throw new Error(errorMessage);
      setLessonTitle('');
      setLessonBody('');
      showToast(`Leçon "${data?.lesson?.title ?? lessonTitle.trim()}" ajoutée au cours.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création leçon impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateExercise = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exSubjectId || !exPrompt.trim() || !exCorrect.trim() || !exExplanation.trim()) return;
    setBusyKey('create-exercise');
    setError(null);
    try {
      const options =
        exType === 'TRUE_FALSE'
          ? [
              { label: 'TRUE', text: 'Vrai (صحيح)' },
              { label: 'FALSE', text: 'Faux (خطأ)' },
            ]
          : exType === 'MCQ'
            ? [
                { label: 'A', text: 'Option A' },
                { label: 'B', text: 'Option B' },
                { label: 'C', text: 'Option C' },
                { label: 'D', text: 'Option D' },
              ]
            : [];

      const res = await apiFetch('/api/admin/exercises', {
        method: 'POST',
        body: JSON.stringify({
          subjectId: Number(exSubjectId),
          exerciseType: exType,
          sourceTag: exSource.trim(),
          promptText: exPrompt.trim(),
          options,
          correctAnswer: exCorrect.trim(),
          explanationSummary: exExplanation.trim(),
          points: exType === 'PROBLEM_SOLVING' ? 5 : 2,
        }),
      });
      const { errorMessage } = await parseApiJson(res, 'Création exercice impossible.');
      if (errorMessage) throw new Error(errorMessage);
      setExPrompt('');
      setExExplanation('');
      showToast('Nouvel exercice publié au Centre de Pratique.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création exercice impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subCode.trim() || !subName.trim() || !subArabic.trim()) return;
    setBusyKey('create-subject');
    setError(null);
    try {
      const res = await apiFetch('/api/admin/subjects', {
        method: 'POST',
        body: JSON.stringify({
          code: subCode.trim(),
          name: subName.trim(),
          arabicName: subArabic.trim(),
          coefficient: Number(subCoeff),
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ subject?: { name?: string } }>(
        res,
        'Création matière impossible.'
      );
      if (errorMessage) throw new Error(errorMessage);
      setSubCode('');
      setSubName('');
      setSubArabic('');
      showToast(`Matière "${data?.subject?.name ?? subName.trim()}" ajoutée.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création matière impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brLevelId || !brCode.trim() || !brName.trim() || !brArabic.trim()) return;
    setBusyKey('create-branch');
    setError(null);
    try {
      const res = await apiFetch('/api/admin/branches', {
        method: 'POST',
        body: JSON.stringify({
          levelId: Number(brLevelId),
          code: brCode.trim(),
          name: brName.trim(),
          arabicName: brArabic.trim(),
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ branch?: { name?: string } }>(
        res,
        'Création filière impossible.'
      );
      if (errorMessage) throw new Error(errorMessage);
      setBrCode('');
      setBrName('');
      setBrArabic('');
      showToast(`Filière "${data?.branch?.name ?? brName.trim()}" ajoutée.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création filière impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateUniversity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uniCode.trim() || !uniName.trim() || !uniArabic.trim() || !uniWilaya.trim() || !uniCity.trim()) return;
    setBusyKey('create-uni');
    setError(null);
    try {
      const res = await apiFetch('/api/admin/universities', {
        method: 'POST',
        body: JSON.stringify({
          code: uniCode.trim(),
          name: uniName.trim(),
          arabicName: uniArabic.trim(),
          wilaya: uniWilaya.trim(),
          city: uniCity.trim(),
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ university?: { name?: string } }>(
        res,
        'Création université impossible.'
      );
      if (errorMessage) throw new Error(errorMessage);
      setUniCode('');
      setUniName('');
      setUniArabic('');
      setUniWilaya('');
      setUniCity('');
      showToast(`Université "${data?.university?.name ?? uniName.trim()}" ajoutée.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création université impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  const filteredStudents = (overview?.students ?? []).filter((s) => {
    const q = studentQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      s.fullName.toLowerCase().includes(q) ||
      s.email.toLowerCase().includes(q) ||
      s.wilaya.toLowerCase().includes(q) ||
      s.role.toLowerCase().includes(q)
    );
  });

  const filteredAudits = (overview?.recentAudits ?? []).filter((a) => {
    const q = auditQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      a.action.toLowerCase().includes(q) ||
      a.entityType.toLowerCase().includes(q) ||
      (a.entityId ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="max-w-7xl mx-auto p-6 lg:p-8 flex flex-col gap-6">
      {/* Header */}
      <div className="bg-surface-container-lowest rounded-3xl p-6 shadow-sm flex flex-col gap-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-bold text-primary flex items-center gap-1.5 uppercase tracking-wider">
              <ShieldCheck className="w-4 h-4" />
              ADMIN RBAC · PLATEFORME 100% IA (STUDENT &amp; ADMIN UNIQUEMENT)
            </span>
            <h1 className="font-display-heading text-2xl sm:text-3xl font-extrabold text-on-surface tracking-tight">
              FAHAMNI Administrator Dashboard
            </h1>
            <p className="text-xs sm:text-sm text-on-surface-variant">
              Pilotage centralisé des étudiants, annales BAC/BEM/Université, documents PDF, cours numériques, exercices, abonnements DZD et télémétrie FAHAMNI AI.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="px-4 py-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-xs font-bold text-on-surface flex items-center gap-2 cursor-pointer self-start shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualiser</span>
          </button>
        </div>

        {/* Tab Bar */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1">
          {[
            { id: 'overview' as const, label: 'Vue Globale & IA', icon: Activity },
            { id: 'students' as const, label: 'Étudiants & RBAC', icon: Users },
            { id: 'exams' as const, label: 'Examens & PDFs', icon: FileText },
            { id: 'content' as const, label: 'Cours & Exercices', icon: BookOpen },
            { id: 'taxonomy' as const, label: 'Taxonomie Algérie', icon: Layers },
            { id: 'billing_audit' as const, label: 'Revenus DZD & Audit', icon: Wallet },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-all ${
                  active
                    ? 'bg-primary-container text-on-primary shadow-xs'
                    : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-error-container text-on-error-container text-xs font-medium flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            aria-label="Fermer l'alerte"
            onClick={() => setError(null)}
            className="cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {toast && (
        <div className="p-3.5 rounded-2xl bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {loading && !overview ? (
        <div className="bg-surface-container-lowest rounded-2xl p-12 flex items-center justify-center gap-2 text-sm text-on-surface-variant">
          <Loader2 className="w-5 h-5 animate-spin text-primary" />
          <span>Chargement de la console administrateur...</span>
        </div>
      ) : overview && catalog ? (
        <>
          {/* TAB 1: OVERVIEW & AI TELEMETRY */}
          {activeTab === 'overview' && (
            <div className="flex flex-col gap-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-1">
                  <span className="text-[11px] font-bold uppercase text-on-surface-variant">
                    Comptes Inscrits
                  </span>
                  <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                    {overview.kpis.totalUsers}
                  </span>
                  <span className="text-xs text-secondary font-semibold">
                    {overview.kpis.studentCount} Étudiant(s) • {overview.kpis.adminCount} Admin(s)
                  </span>
                </div>

                <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-1">
                  <span className="text-[11px] font-bold uppercase text-on-surface-variant">
                    Annales &amp; PDFs
                  </span>
                  <span className="font-code-formula text-3xl font-extrabold text-primary">
                    {overview.kpis.publishedExams}/{overview.kpis.totalExams}
                  </span>
                  <span className="text-xs text-on-surface-variant">
                    {overview.kpis.totalDocuments} fichier(s) PDF téléversé(s)
                  </span>
                </div>

                <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-1">
                  <span className="text-[11px] font-bold uppercase text-on-surface-variant">
                    Contenu Pédagogique
                  </span>
                  <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                    {overview.kpis.totalLessons}
                  </span>
                  <span className="text-xs text-on-surface-variant">
                    {overview.kpis.totalCourses} cours • {overview.kpis.totalExercises} exercices ({overview.kpis.avgPracticeAccuracy}% moy.)
                  </span>
                </div>

                <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-1">
                  <span className="text-[11px] font-bold uppercase text-on-surface-variant">
                    Revenus Enregistrés
                  </span>
                  <span className="font-code-formula text-3xl font-extrabold text-secondary">
                    {overview.kpis.totalRevenueDzd.toLocaleString('fr-FR')}
                  </span>
                  <span className="text-xs text-on-surface-variant">
                    DZD • {overview.kpis.totalPayments} transaction(s)
                  </span>
                </div>
              </div>

              {/* AI Analytics + Plan Distribution */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-5 h-5 text-primary" />
                      <h2 className="text-base font-bold text-on-surface">
                        Monitoring Tuteur FAHAMNI AI
                      </h2>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-primary-fixed text-primary font-code-formula text-xs font-bold">
                      {overview.aiAnalytics.repliesLast24h} réponses / 24h
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3.5 rounded-xl bg-surface-container-low">
                      <span className="text-[10px] font-bold uppercase text-on-surface-variant block">
                        Conversations
                      </span>
                      <span className="font-code-formula text-xl font-extrabold text-on-surface">
                        {overview.aiAnalytics.totalConversations}
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-surface-container-low">
                      <span className="text-[10px] font-bold uppercase text-on-surface-variant block">
                        Réponses IA
                      </span>
                      <span className="font-code-formula text-xl font-extrabold text-primary">
                        {overview.aiAnalytics.totalAssistantReplies}
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-surface-container-low">
                      <span className="text-[10px] font-bold uppercase text-on-surface-variant block">
                        Tokens Estimés
                      </span>
                      <span className="font-code-formula text-xl font-extrabold text-on-surface">
                        {overview.aiAnalytics.totalTokensEstimate.toLocaleString('fr-FR')}
                      </span>
                    </div>
                    <div className="p-3.5 rounded-xl bg-surface-container-low">
                      <span className="text-[10px] font-bold uppercase text-on-surface-variant block">
                        Feedback Étudiants
                      </span>
                      <div className="flex items-center gap-2 mt-1 font-code-formula text-xs font-bold">
                        <span className="text-secondary flex items-center gap-0.5">
                          <ThumbsUp className="w-3.5 h-3.5" /> {overview.aiAnalytics.positiveFeedback}
                        </span>
                        <span className="text-error flex items-center gap-0.5">
                          <ThumbsDown className="w-3.5 h-3.5" /> {overview.aiAnalytics.negativeFeedback}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-bold text-on-surface-variant uppercase">
                      Matières les plus sollicitées sur le Tuteur IA
                    </span>
                    {overview.aiAnalytics.topAiSubjects.length === 0 ? (
                      <p className="text-xs text-on-surface-variant">Aucune conversation enregistrée.</p>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {overview.aiAnalytics.topAiSubjects.map((item) => (
                          <div key={item.subject} className="flex items-center justify-between text-xs gap-3">
                            <span className="font-semibold text-on-surface truncate">{item.subject}</span>
                            <span className="font-code-formula font-bold text-primary shrink-0">
                              {item.count} conv.
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-5 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4">
                  <h2 className="text-base font-bold text-on-surface">
                    Répartition des Forfaits Étudiants
                  </h2>
                  <div className="flex flex-col gap-3">
                    {(
                      [
                        { label: 'Plan Gratuit (FREE)', count: overview.planDistribution.FREE, color: 'bg-surface-container-highest' },
                        { label: 'Student Pro (1,500 DZD)', count: overview.planDistribution.STUDENT_PRO, color: 'bg-primary' },
                        { label: 'FAHAMNI Premium (3,500 DZD)', count: overview.planDistribution.PREMIUM, color: 'bg-secondary' },
                      ] as const
                    ).map((row) => {
                      const pct = Math.round(
                        (row.count / Math.max(1, overview.kpis.totalUsers)) * 100
                      );
                      return (
                        <div key={row.label} className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-on-surface">{row.label}</span>
                            <span className="font-code-formula font-bold text-on-surface-variant">
                              {row.count} ({pct}%)
                            </span>
                          </div>
                          <div className="w-full h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                            <div className={`h-full rounded-full ${row.color}`} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: STUDENTS & RBAC */}
          {activeTab === 'students' && (
            <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-on-surface">
                    Gestion des Étudiants &amp; Rôles RBAC
                  </h2>
                  <span className="text-xs text-on-surface-variant">
                    Seuls les rôles STUDENT et ADMIN existent dans FAHAMNI.
                  </span>
                </div>
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-on-surface-variant absolute start-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={studentQuery}
                    onChange={(e) => setStudentQuery(e.target.value)}
                    placeholder="Rechercher nom, email, wilaya..."
                    className="w-full h-9 ps-9 pe-3 rounded-xl bg-surface-container-low text-xs focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-start text-xs">
                  <thead>
                    <tr className="border-b border-surface-container text-on-surface-variant">
                      <th className="py-2.5 font-bold">Utilisateur</th>
                      <th className="py-2.5 font-bold">Cursus / Wilaya</th>
                      <th className="py-2.5 font-bold">Rôle</th>
                      <th className="py-2.5 font-bold">Forfait</th>
                      <th className="py-2.5 font-bold">Solde DZD</th>
                      <th className="py-2.5 font-bold text-end">Statut</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-container">
                    {filteredStudents.map((st) => {
                      const isBusy = busyKey === `user-${st.uid}`;
                      return (
                        <tr key={st.uid} className="hover:bg-surface-container-low/50">
                          <td className="py-3 pe-3">
                            <span className="font-bold text-on-surface block">{st.fullName}</span>
                            <span className="text-[11px] text-on-surface-variant">{st.email}</span>
                          </td>
                          <td className="py-3 pe-3">
                            <span className="font-semibold text-on-surface block">
                              {st.educationLevel} • {st.branch || '—'}
                            </span>
                            <span className="text-[11px] text-on-surface-variant">{st.wilaya || 'Algérie'}</span>
                          </td>
                          <td className="py-3 pe-3">
                            <select
                              aria-label={`Rôle de ${st.fullName}`}
                              disabled={isBusy}
                              value={st.role}
                              onChange={(e) =>
                                void handleUpdateUser(st.uid, {
                                  role: e.target.value as 'STUDENT' | 'ADMIN',
                                })
                              }
                              className="h-8 px-2 rounded-lg bg-surface-container-low font-bold text-[11px]"
                            >
                              <option value="STUDENT">STUDENT</option>
                              <option value="ADMIN">ADMIN</option>
                            </select>
                          </td>
                          <td className="py-3 pe-3">
                            <select
                              aria-label={`Forfait de ${st.fullName}`}
                              disabled={isBusy}
                              value={st.planTier}
                              onChange={(e) =>
                                void handleUpdateUser(st.uid, {
                                  planTier: e.target.value as 'FREE' | 'STUDENT_PRO' | 'PREMIUM',
                                })
                              }
                              className="h-8 px-2 rounded-lg bg-surface-container-low font-semibold text-[11px]"
                            >
                              <option value="FREE">FREE</option>
                              <option value="STUDENT_PRO">STUDENT_PRO</option>
                              <option value="PREMIUM">PREMIUM</option>
                            </select>
                          </td>
                          <td className="py-3 pe-3 font-code-formula font-bold text-secondary">
                            {st.creditsDzd.toLocaleString('fr-FR')} DZD
                          </td>
                          <td className="py-3 text-end">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleUpdateUser(st.uid, { isActive: !st.isActive })}
                              className={`px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer disabled:opacity-50 ${
                                st.isActive
                                  ? 'bg-secondary-container text-on-secondary-container'
                                  : 'bg-error-container text-on-error-container'
                              }`}
                            >
                              {st.isActive ? 'Actif' : 'Suspendu'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: EXAMS & PDF REPOSITORY */}
          {activeTab === 'exams' && (
            <div className="flex flex-col gap-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Create Exam Form */}
                <form
                  onSubmit={handleCreateExam}
                  className="lg:col-span-5 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3.5"
                >
                  <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
                    <Plus className="w-4 h-4 text-primary" />
                    <span>Créer un Nouvel Examen (BAC / BEM / Univ)</span>
                  </h2>
                  <input
                    type="text"
                    required
                    value={examTitle}
                    onChange={(e) => setExamTitle(e.target.value)}
                    placeholder="Titre ex: BAC 2025 Mathématiques — Sciences Exp."
                    className="h-10 px-3 rounded-xl bg-surface-container-low text-xs focus:outline-none"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={examProgram}
                      onChange={(e) => setExamProgram(e.target.value as 'BAC' | 'BEM' | 'UNIVERSITY')}
                      className="h-10 px-2 rounded-xl bg-surface-container-low text-xs"
                    >
                      <option value="BAC">BAC</option>
                      <option value="BEM">BEM</option>
                      <option value="UNIVERSITY">UNIVERSITY</option>
                    </select>
                    <input
                      type="number"
                      min={2008}
                      max={2030}
                      value={examYear}
                      onChange={(e) => setExamYear(Number(e.target.value))}
                      className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs font-code-formula"
                    />
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={examCoeff}
                      onChange={(e) => setExamCoeff(Number(e.target.value))}
                      placeholder="Coeff"
                      className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs font-code-formula"
                    />
                  </div>
                  <select
                    value={examSubjectId}
                    onChange={(e) => setExamSubjectId(e.target.value)}
                    className="h-10 px-3 rounded-xl bg-surface-container-low text-xs"
                  >
                    {catalog.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} (Coeff {s.coefficient})
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    disabled={busyKey === 'create-exam'}
                    className="h-10 rounded-xl bg-primary-container text-on-primary hover:bg-primary text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
                  >
                    {busyKey === 'create-exam' && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Publier dans l&apos;Archive</span>
                  </button>
                </form>

                {/* Upload & Link PDF Form */}
                <form
                  onSubmit={handleUploadPdf}
                  className="lg:col-span-7 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3.5"
                >
                  <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
                    <Upload className="w-4 h-4 text-primary" />
                    <span>Téléverser Sujet ou Corrigé Officiel PDF (Max 12 Mo)</span>
                  </h2>
                  <select
                    value={selectedExamId}
                    onChange={(e) => setSelectedExamId(e.target.value)}
                    className="h-10 px-3 rounded-xl bg-surface-container-low text-xs"
                  >
                    {examOptions.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        [{ex.program} {ex.year}] {ex.title}
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={uploadTarget}
                      onChange={(e) =>
                        setUploadTarget(
                          e.target.value as 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION'
                        )
                      }
                      className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    >
                      <option value="ORIGINAL_EXAM">Sujet Original PDF</option>
                      <option value="OFFICIAL_SOLUTION">Corrigé Officiel Ministère</option>
                      <option value="AI_SOLUTION">Corrigé IA PDF</option>
                    </select>
                    <select
                      value={uploadVisibility}
                      onChange={(e) =>
                        setUploadVisibility(e.target.value as 'AUTHENTICATED' | 'PUBLIC' | 'PRIVATE')
                      }
                      className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    >
                      <option value="AUTHENTICATED">Étudiants Connectés</option>
                      <option value="PUBLIC">Public</option>
                      <option value="PRIVATE">Admin Uniquement</option>
                    </select>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="file"
                      accept="application/pdf,.pdf"
                      onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                      className="flex-1 p-2 rounded-xl bg-surface-container-low text-xs file:me-2 file:px-3 file:py-1 file:rounded-lg file:border-0 file:bg-primary file:text-on-primary file:text-xs file:font-bold"
                    />
                    <button
                      type="submit"
                      disabled={!selectedFile || !selectedExamId || busyKey === 'upload-pdf'}
                      className="px-5 h-10 rounded-xl bg-secondary text-on-secondary text-xs font-bold hover:bg-secondary/90 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer shrink-0"
                    >
                      {busyKey === 'upload-pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                      <span>Valider &amp; Lier PDF</span>
                    </button>
                  </div>
                </form>
              </div>

              {/* Cloud Repository Archive Sync Panel */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4 border border-primary/15">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
                      <CloudDownload className="w-4 h-4 text-primary" />
                      <span>Synchroniser l&apos;Archive depuis un Dépôt Cloud (JSON / CSV)</span>
                    </h2>
                    <p className="text-[11px] text-on-surface-variant mt-0.5">
                      Importez automatiquement vos PDFs officiels depuis GitHub, Google Drive, Google Cloud Storage, AWS S3 ou Cloudflare R2 via notre pipeline de validation sécurisée.
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSyncMode('url')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        syncMode === 'url'
                          ? 'bg-primary text-on-primary'
                          : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      URL Manifeste
                    </button>
                    <button
                      type="button"
                      onClick={() => setSyncMode('inline')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        syncMode === 'inline'
                          ? 'bg-primary text-on-primary'
                          : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      Coller JSON / CSV
                    </button>
                  </div>
                </div>

                {syncMode === 'url' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <input
                      type="url"
                      value={syncManifestUrl}
                      onChange={(e) => setSyncManifestUrl(e.target.value)}
                      placeholder="https://raw.githubusercontent.com/org/repo/main/exams-manifest.json"
                      className="sm:col-span-3 h-10 px-3 rounded-xl bg-surface-container-low text-xs font-code-formula"
                    />
                    <select
                      value={syncFormat}
                      onChange={(e) => setSyncFormat(e.target.value as 'auto' | 'json' | 'csv')}
                      className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    >
                      <option value="auto">Format Auto</option>
                      <option value="json">JSON</option>
                      <option value="csv">CSV</option>
                    </select>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleLoadSampleManifest('json')}
                          className="px-2.5 py-1 rounded-lg bg-surface-container-low text-[11px] font-semibold text-primary hover:bg-surface-container cursor-pointer"
                        >
                          Exemple JSON
                        </button>
                        <button
                          type="button"
                          onClick={() => handleLoadSampleManifest('csv')}
                          className="px-2.5 py-1 rounded-lg bg-surface-container-low text-[11px] font-semibold text-primary hover:bg-surface-container cursor-pointer"
                        >
                          Exemple CSV
                        </button>
                      </div>
                      <label className="px-2.5 py-1 rounded-lg bg-surface-container-low text-[11px] font-semibold text-on-surface hover:bg-surface-container cursor-pointer">
                        Charger fichier .json / .csv
                        <input
                          type="file"
                          accept=".json,.csv,application/json,text/csv"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const reader = new FileReader();
                            reader.onload = () => setSyncManifestText(String(reader.result || ''));
                            reader.readAsText(f);
                          }}
                        />
                      </label>
                    </div>
                    <textarea
                      rows={5}
                      value={syncManifestText}
                      onChange={(e) => setSyncManifestText(e.target.value)}
                      placeholder='{"exams": [{"slug": "bac-2024-maths-se", "title": "...", "program": "BAC", "year": 2024, "subject": "Mathématiques", "examPdfUrl": "https://raw.githubusercontent.com/..."}]}'
                      className="w-full p-3 rounded-xl bg-surface-container-low text-xs font-code-formula resize-y"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[11px] text-on-surface-variant">
                    Max 50 examens / synchro · Max 12 Mo par PDF · Déduplication automatique par SHA-256
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey === 'sync-dry-run' || busyKey === 'sync-archive'}
                      onClick={() => void handleRunArchiveSync(true)}
                      className="px-4 h-9 rounded-xl bg-surface-container text-on-surface text-xs font-bold hover:bg-surface-container-high disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                    >
                      {busyKey === 'sync-dry-run' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Prévisualiser (Dry-Run)</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === 'sync-dry-run' || busyKey === 'sync-archive'}
                      onClick={() => void handleRunArchiveSync(false)}
                      className="px-4 h-9 rounded-xl bg-primary text-on-primary text-xs font-bold hover:bg-primary/90 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                    >
                      {busyKey === 'sync-archive' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CloudDownload className="w-3.5 h-3.5" />
                      )}
                      <span>Synchroniser l&apos;Archive</span>
                    </button>
                  </div>
                </div>

                {syncResult && (
                  <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-3 font-bold">
                      <span className="text-on-surface">
                        {syncResult.dryRun ? 'Résultat Dry-Run' : 'Rapport de Synchronisation'} :
                      </span>
                      <span className="text-primary">{syncResult.totalEntries} entrée(s)</span>
                      <span className="text-secondary">{syncResult.createdExams} examen(s) créé(s)</span>
                      <span className="text-secondary">{syncResult.importedPdfs} PDF(s) importé(s)</span>
                      <span className="text-on-surface-variant">{syncResult.skippedPdfs} inchangé(s)</span>
                      {syncResult.failedItems > 0 && (
                        <span className="text-error">{syncResult.failedItems} échec(s)</span>
                      )}
                    </div>
                    <div className="divide-y divide-surface-container max-h-52 overflow-y-auto">
                      {syncResult.items.map((item) => (
                        <div key={item.slug} className="py-2 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <span className="font-bold text-on-surface block truncate">{item.title}</span>
                            <span className="text-[11px] text-on-surface-variant block">
                              {item.slug} — {item.message}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                              item.status === 'FAILED'
                                ? 'bg-error-container text-on-error-container'
                                : item.status === 'IMPORTED' || item.status === 'VALIDATED'
                                  ? 'bg-secondary-container text-on-secondary-container'
                                  : 'bg-surface-container text-on-surface-variant'
                            }`}
                          >
                            {item.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Exam Publication Management Table */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4">
                <h2 className="text-sm font-bold text-on-surface">
                  Catalogue des Examens ({catalog.exams.length})
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-xs">
                    <thead>
                      <tr className="border-b border-surface-container text-on-surface-variant">
                        <th className="py-2 font-bold">Examen</th>
                        <th className="py-2 font-bold">Matière</th>
                        <th className="py-2 font-bold">Vues / DL</th>
                        <th className="py-2 font-bold">Vérification</th>
                        <th className="py-2 font-bold text-end">Publication</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-surface-container">
                      {catalog.exams.map((ex) => (
                        <tr key={ex.id} className="hover:bg-surface-container-low/50">
                          <td className="py-2.5 pe-3">
                            <span className="font-bold text-on-surface block">{ex.title}</span>
                            <span className="text-[10px] font-code-formula text-primary">
                              {ex.program} {ex.year} • {ex.hasUploadedPdf ? 'PDF Uploadé' : 'PDF Généré ONEC'}
                            </span>
                          </td>
                          <td className="py-2.5 pe-3 text-on-surface-variant">{ex.subjectName}</td>
                          <td className="py-2.5 pe-3 font-code-formula">
                            {ex.viewCount} / {ex.downloadCount}
                          </td>
                          <td className="py-2.5 pe-3">
                            <select
                              aria-label={`Vérification de ${ex.title}`}
                              value={ex.verificationStatus}
                              onChange={(e) =>
                                void handlePatchExam(ex.id, { verificationStatus: e.target.value })
                              }
                              className="h-8 px-2 rounded-lg bg-surface-container-low text-[11px] font-semibold"
                            >
                              <option value="VERIFIED">VERIFIED</option>
                              <option value="PENDING">PENDING</option>
                              <option value="AI_ASSISTED">AI_ASSISTED</option>
                            </select>
                          </td>
                          <td className="py-2.5 text-end">
                            <select
                              aria-label={`Publication de ${ex.title}`}
                              value={ex.publicationStatus}
                              onChange={(e) =>
                                void handlePatchExam(ex.id, { publicationStatus: e.target.value })
                              }
                              className="h-8 px-2 rounded-lg bg-surface-container-low text-[11px] font-bold"
                            >
                              <option value="PUBLISHED">PUBLISHED</option>
                              <option value="DRAFT">DRAFT</option>
                              <option value="ARCHIVED">ARCHIVED</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Uploaded PDFs Repository */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4">
                <h2 className="text-sm font-bold text-on-surface">
                  Documents PDF Stockés ({documentsList.length})
                </h2>
                {documentsList.length === 0 ? (
                  <p className="text-xs text-on-surface-variant">
                    Aucun PDF téléversé manuellement pour le moment.
                  </p>
                ) : (
                  <div className="divide-y divide-surface-container">
                    {documentsList.map((doc) => (
                      <div key={doc.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div>
                          <span className="font-bold text-on-surface block">{doc.originalFilename}</span>
                          <span className="text-[11px] text-on-surface-variant font-code-formula">
                            {formatBytes(doc.sizeBytes)} • SHA {doc.sha256Prefix}… • {doc.visibility}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            aria-label={`Aperçu ${doc.originalFilename}`}
                            onClick={() => void handlePreviewDocument(doc)}
                            className="p-2 rounded-lg bg-surface-container-low hover:bg-surface-container text-primary cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Télécharger ${doc.originalFilename}`}
                            onClick={() => void handleDownloadDocument(doc)}
                            className="p-2 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Supprimer ${doc.originalFilename}`}
                            disabled={busyKey === `del-doc-${doc.id}`}
                            onClick={() => void handleDeleteDocument(doc.id)}
                            className="p-2 rounded-lg bg-error-container text-on-error-container cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: COURSES, LESSONS & EXERCISES */}
          {activeTab === 'content' && (
            <div className="flex flex-col gap-6">
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* New Course */}
                <form
                  onSubmit={handleCreateCourse}
                  className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-3"
                >
                  <h3 className="text-sm font-bold text-on-surface">Nouveau Cours Numérique</h3>
                  <select
                    value={courseSubjectId}
                    onChange={(e) => setCourseSubjectId(e.target.value)}
                    className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
                  >
                    {catalog.subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={courseTitle}
                    onChange={(e) => setCourseTitle(e.target.value)}
                    placeholder="Titre du cours"
                    className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
                  />
                  <textarea
                    rows={3}
                    required
                    value={courseDesc}
                    onChange={(e) => setCourseDesc(e.target.value)}
                    placeholder="Description pédagogique du cours..."
                    className="p-3 rounded-xl bg-surface-container-low text-xs"
                  />
                  <button
                    type="submit"
                    disabled={busyKey === 'create-course'}
                    className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
                  >
                    Créer le Cours
                  </button>
                </form>

                {/* New Lesson */}
                <form
                  onSubmit={handleCreateLesson}
                  className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-3"
                >
                  <h3 className="text-sm font-bold text-on-surface">Ajouter une Leçon</h3>
                  <select
                    value={lessonCourseId}
                    onChange={(e) => setLessonCourseId(e.target.value)}
                    className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
                  >
                    {catalog.courses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={lessonTitle}
                    onChange={(e) => setLessonTitle(e.target.value)}
                    placeholder="Titre de la leçon"
                    className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
                  />
                  <textarea
                    rows={3}
                    required
                    value={lessonBody}
                    onChange={(e) => setLessonBody(e.target.value)}
                    placeholder="Contenu pédagogique (Markdown + LaTeX $...$)..."
                    className="p-3 rounded-xl bg-surface-container-low text-xs"
                  />
                  <button
                    type="submit"
                    disabled={busyKey === 'create-lesson'}
                    className="h-9 rounded-xl bg-secondary text-on-secondary text-xs font-bold cursor-pointer"
                  >
                    Ajouter la Leçon
                  </button>
                </form>

                {/* New Exercise */}
                <form
                  onSubmit={handleCreateExercise}
                  className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-3"
                >
                  <h3 className="text-sm font-bold text-on-surface">Nouvel Exercice Pratique</h3>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={exSubjectId}
                      onChange={(e) => setExSubjectId(e.target.value)}
                      className="h-9 px-2 rounded-xl bg-surface-container-low text-xs"
                    >
                      {catalog.subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={exType}
                      onChange={(e) =>
                        setExType(e.target.value as 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING')
                      }
                      className="h-9 px-2 rounded-xl bg-surface-container-low text-xs"
                    >
                      <option value="MCQ">MCQ</option>
                      <option value="TRUE_FALSE">TRUE_FALSE</option>
                      <option value="PROBLEM_SOLVING">PROBLEM_SOLVING</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    value={exSource}
                    onChange={(e) => setExSource(e.target.value)}
                    placeholder="Source tag"
                    className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={exPrompt}
                    onChange={(e) => setExPrompt(e.target.value)}
                    placeholder="Énoncé de l'exercice..."
                    className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={exCorrect}
                      onChange={(e) => setExCorrect(e.target.value)}
                      placeholder="Réponse (A / TRUE / ...)"
                      className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    />
                    <input
                      type="text"
                      required
                      value={exExplanation}
                      onChange={(e) => setExExplanation(e.target.value)}
                      placeholder="Explication courte"
                      className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyKey === 'create-exercise'}
                    className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
                  >
                    Publier l&apos;Exercice
                  </button>
                </form>
              </div>

              {/* Lists */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3">
                  <h3 className="text-sm font-bold text-on-surface">
                    Cours Publiés ({catalog.courses.length})
                  </h3>
                  <div className="divide-y divide-surface-container max-h-72 overflow-y-auto">
                    {catalog.courses.map((c) => (
                      <div key={c.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                        <div>
                          <span className="font-bold text-on-surface block">{c.title}</span>
                          <span className="text-[11px] text-on-surface-variant">{c.subjectName}</span>
                        </div>
                        <span className="font-code-formula font-bold text-primary shrink-0">
                          {c.lessonCount} leçon(s)
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3">
                  <h3 className="text-sm font-bold text-on-surface">
                    Exercices Publiés ({catalog.exercises.length})
                  </h3>
                  <div className="divide-y divide-surface-container max-h-72 overflow-y-auto">
                    {catalog.exercises.map((ex) => (
                      <div key={ex.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                        <div className="min-w-0">
                          <span className="font-bold text-on-surface block truncate">{ex.promptPreview}</span>
                          <span className="text-[11px] text-on-surface-variant">
                            {ex.subjectName} • {ex.sourceTag}
                          </span>
                        </div>
                        <span className="px-2 py-0.5 rounded bg-primary-fixed text-primary font-code-formula text-[10px] font-bold shrink-0">
                          {ex.exerciseType}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: ALGERIAN ACADEMIC TAXONOMY */}
          {activeTab === 'taxonomy' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Subjects */}
              <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-4">
                <h3 className="text-sm font-bold text-on-surface">
                  Matières ({catalog.subjects.length})
                </h3>
                <form onSubmit={handleCreateSubject} className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={subCode}
                      onChange={(e) => setSubCode(e.target.value)}
                      placeholder="Code (ex: ECO)"
                      className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    />
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={subCoeff}
                      onChange={(e) => setSubCoeff(Number(e.target.value))}
                      className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-code-formula"
                    />
                  </div>
                  <input
                    type="text"
                    required
                    value={subName}
                    onChange={(e) => setSubName(e.target.value)}
                    placeholder="Nom FR (ex: Économie & Management)"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={subArabic}
                    onChange={(e) => setSubArabic(e.target.value)}
                    placeholder="الاسم بالعربية"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-arabic"
                    dir="rtl"
                  />
                  <button
                    type="submit"
                    disabled={busyKey === 'create-subject'}
                    className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
                  >
                    Ajouter Matière
                  </button>
                </form>
                <div className="divide-y divide-surface-container max-h-60 overflow-y-auto text-xs">
                  {catalog.subjects.map((s) => (
                    <div key={s.id} className="py-2 flex items-center justify-between">
                      <span className="font-semibold text-on-surface">{s.name}</span>
                      <span className="font-code-formula text-primary font-bold">×{s.coefficient}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Branches */}
              <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-4">
                <h3 className="text-sm font-bold text-on-surface">
                  Filières ({catalog.branches.length})
                </h3>
                <form onSubmit={handleCreateBranch} className="flex flex-col gap-2">
                  <select
                    value={brLevelId}
                    onChange={(e) => setBrLevelId(e.target.value)}
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                  >
                    {catalog.levels.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.code} — {l.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    value={brCode}
                    onChange={(e) => setBrCode(e.target.value)}
                    placeholder="Code (ex: BAC_ARTS)"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={brName}
                    onChange={(e) => setBrName(e.target.value)}
                    placeholder="Nom Filière FR"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={brArabic}
                    onChange={(e) => setBrArabic(e.target.value)}
                    placeholder="اسم الشعبة بالعربية"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-arabic"
                    dir="rtl"
                  />
                  <button
                    type="submit"
                    disabled={busyKey === 'create-branch'}
                    className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
                  >
                    Ajouter Filière
                  </button>
                </form>
                <div className="divide-y divide-surface-container max-h-60 overflow-y-auto text-xs">
                  {catalog.branches.map((b) => (
                    <div key={b.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-semibold text-on-surface truncate">{b.name}</span>
                      <span className="font-code-formula text-[10px] text-on-surface-variant">{b.code}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Universities */}
              <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-4">
                <h3 className="text-sm font-bold text-on-surface flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-primary" />
                  <span>Universités Algériennes ({catalog.universities.length})</span>
                </h3>
                <form onSubmit={handleCreateUniversity} className="flex flex-col gap-2">
                  <input
                    type="text"
                    required
                    value={uniCode}
                    onChange={(e) => setUniCode(e.target.value)}
                    placeholder="Code (ex: UMBB)"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={uniName}
                    onChange={(e) => setUniName(e.target.value)}
                    placeholder="Nom Université"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={uniArabic}
                    onChange={(e) => setUniArabic(e.target.value)}
                    placeholder="الاسم بالعربية"
                    className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-arabic"
                    dir="rtl"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={uniWilaya}
                      onChange={(e) => setUniWilaya(e.target.value)}
                      placeholder="Wilaya"
                      className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    />
                    <input
                      type="text"
                      required
                      value={uniCity}
                      onChange={(e) => setUniCity(e.target.value)}
                      placeholder="Ville"
                      className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyKey === 'create-uni'}
                    className="h-9 rounded-xl bg-secondary text-on-secondary text-xs font-bold cursor-pointer"
                  >
                    Ajouter Université
                  </button>
                </form>
                <div className="divide-y divide-surface-container max-h-60 overflow-y-auto text-xs">
                  {catalog.universities.map((u) => (
                    <div key={u.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-semibold text-on-surface truncate">{u.name}</span>
                      <span className="text-[10px] text-on-surface-variant shrink-0">{u.wilaya}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: PAYMENTS LEDGER & AUDIT LOGS */}
          {activeTab === 'billing_audit' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-6 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
                    <Wallet className="w-4 h-4 text-secondary" />
                    <span>Journal Global des Paiements DZD</span>
                  </h2>
                  <span className="font-code-formula text-xs font-bold text-secondary">
                    {overview.kpis.totalRevenueDzd.toLocaleString('fr-FR')} DZD
                  </span>
                </div>
                {overview.recentPayments.length === 0 ? (
                  <p className="text-xs text-on-surface-variant py-4">Aucun paiement enregistré.</p>
                ) : (
                  <div className="divide-y divide-surface-container max-h-[420px] overflow-y-auto text-xs">
                    {overview.recentPayments.map((pay) => (
                      <div key={pay.id} className="py-3 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-code-formula font-bold text-on-surface block">
                            {pay.referenceCode}
                          </span>
                          <span className="text-[11px] text-on-surface-variant block truncate">
                            {pay.userName} ({pay.userEmail}) • {pay.provider}
                          </span>
                        </div>
                        <div className="text-end shrink-0">
                          <span className="font-code-formula font-bold text-secondary block">
                            +{pay.amountDzd.toLocaleString('fr-FR')} {pay.currency}
                          </span>
                          <span className="text-[10px] text-on-surface-variant">
                            {new Date(pay.createdAt).toLocaleDateString('fr-FR')}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="lg:col-span-6 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
                    <ClipboardList className="w-4 h-4 text-primary" />
                    <span>Audit Trail PostgreSQL</span>
                  </h2>
                  <input
                    type="search"
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    placeholder="Filtrer action / entité..."
                    className="h-8 px-3 rounded-lg bg-surface-container-low text-xs focus:outline-none"
                  />
                </div>
                <div className="divide-y divide-surface-container max-h-[420px] overflow-y-auto text-xs">
                  {filteredAudits.map((row) => (
                    <div key={row.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-on-surface block">{row.action}</span>
                        <span className="text-[11px] text-on-surface-variant">
                          {row.entityType}
                          {row.entityId ? ` #${row.entityId}` : ''}
                        </span>
                      </div>
                      <span className="font-code-formula text-[10px] text-on-surface-variant shrink-0">
                        {new Date(row.createdAt).toLocaleString('fr-FR')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      ) : null}

      {/* Authenticated PDF Preview Modal */}
      {previewDoc && (
        <div
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePreview();
          }}
          className="fixed inset-0 bg-on-surface/55 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-pdf-preview-title"
            className="bg-surface-container-lowest rounded-3xl w-full max-w-4xl h-[85vh] shadow-2xl overflow-hidden flex flex-col"
          >
            <div className="px-5 py-3.5 border-b border-surface-container flex items-center justify-between gap-2">
              <span id="admin-pdf-preview-title" className="text-sm font-bold text-on-surface truncate">
                {previewDoc.title}
              </span>
              <button
                type="button"
                aria-label="Fermer l'aperçu PDF"
                onClick={closePreview}
                className="p-1.5 rounded-lg hover:bg-surface-container cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              <PdfCanvasViewer pdfData={previewDoc.bytes} title={previewDoc.title} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
