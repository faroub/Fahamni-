import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { PdfCanvasViewer } from '../components/PdfCanvasViewer';
import { apiFetch, parseApiJson } from '../lib/api';
import { getLocaleSection, t as translate, triggerBlobDownload } from '../lib/i18n';
import {
  AdminContentCatalog,
  AdminDocumentRow,
  AdminExamOption,
  AdminOverviewData,
  AdminTab,
} from './admin/adminTypes';
import { UiLang } from '../types';
import { AdminOverviewTab } from './admin/AdminOverviewTab';
import { AdminStudentsTab } from './admin/AdminStudentsTab';
import { AdminExamsTab } from './admin/AdminExamsTab';
import { AdminContentTab } from './admin/AdminContentTab';
import { AdminTaxonomyTab } from './admin/AdminTaxonomyTab';
import { AdminBillingAuditTab } from './admin/AdminBillingAuditTab';

export const AdminDashboardView: React.FC<{ uiLang?: UiLang }> = ({ uiLang = 'ar' }) => {
  const text = getLocaleSection(uiLang, 'admin.dashboard');
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [catalog, setCatalog] = useState<AdminContentCatalog | null>(null);
  const [documentsList, setDocumentsList] = useState<AdminDocumentRow[]>([]);
  const [examOptions, setExamOptions] = useState<AdminExamOption[]>([]);

  // Search/busy state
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
      showToast(translate(uiLang, 'admin.toast.userUpdated'));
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
      showToast(translate(uiLang, 'admin.toast.pdfLinked', { name: data?.document?.originalFilename ?? selectedFile.name }));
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
        showToast(translate(uiLang, 'admin.toast.previewSuccess', { count: data.totalEntries }));
      } else {
        showToast(
          translate(uiLang, 'admin.toast.syncCompleted', {
            created: data.createdExams,
            pdfs: data.importedPdfs,
            skipped: data.skippedPdfs,
          })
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
      showToast(translate(uiLang, 'admin.toast.pdfDeleted'));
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
      showToast(translate(uiLang, 'admin.toast.examArchived', { title: data?.exam?.title ?? examTitle.trim() }));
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
      showToast(translate(uiLang, 'admin.toast.examStatusUpdated'));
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
      showToast(translate(uiLang, 'admin.toast.coursePublished', { title: data?.course?.title ?? courseTitle.trim() }));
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
      showToast(translate(uiLang, 'admin.toast.lessonAdded', { title: data?.lesson?.title ?? lessonTitle.trim() }));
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
      showToast(translate(uiLang, 'admin.toast.exercisePublished'));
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
      showToast(translate(uiLang, 'admin.toast.subjectAdded', { name: data?.subject?.name ?? subName.trim() }));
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
      showToast(translate(uiLang, 'admin.toast.branchAdded', { name: data?.branch?.name ?? brName.trim() }));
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
      showToast(translate(uiLang, 'admin.toast.universityAdded', { name: data?.university?.name ?? uniName.trim() }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Création université impossible.');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-6 lg:p-8 flex flex-col gap-6">
      {/* Header */}
      <div className="bg-surface-container-lowest rounded-3xl p-6 shadow-sm flex flex-col gap-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-bold text-primary flex items-center gap-1.5 uppercase tracking-wider">
              <ShieldCheck className="w-4 h-4" />
              {text.eyebrow}
            </span>
            <h1 className="font-display-heading text-2xl sm:text-3xl font-extrabold text-on-surface tracking-tight">
              {text.title}
            </h1>
            <p className="text-xs sm:text-sm text-on-surface-variant">
              {text.description}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="px-4 py-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-xs font-bold text-on-surface flex items-center gap-2 cursor-pointer self-start shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>{text.refresh}</span>
          </button>
        </div>

        {/* Tab Bar */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1">
          {[
            { id: 'overview' as const, label: text.tabOverview, icon: Activity },
            { id: 'students' as const, label: text.tabStudents, icon: Users },
            { id: 'exams' as const, label: text.tabExams, icon: FileText },
            { id: 'content' as const, label: text.tabContent, icon: BookOpen },
            { id: 'taxonomy' as const, label: text.tabTaxonomy, icon: Layers },
            { id: 'billing_audit' as const, label: text.tabBillingAudit, icon: Wallet },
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
            aria-label={text.closeAlert}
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
          <span>{text.loading}</span>
        </div>
      ) : overview && catalog ? (
        <>
          {activeTab === 'overview' && <AdminOverviewTab overview={overview} uiLang={uiLang} />}
          {activeTab === 'students' && (
            <AdminStudentsTab
              students={overview.students}
              busyKey={busyKey}
              uiLang={uiLang}
              onUpdateUser={handleUpdateUser}
            />
          )}
          {activeTab === 'exams' && (
            <AdminExamsTab
              catalog={catalog}
              examOptions={examOptions}
              documentsList={documentsList}
              busyKey={busyKey}
              uiLang={uiLang}
              onCreateExam={handleCreateExam}
              onUploadPdf={handleUploadPdf}
              onRunArchiveSync={handleRunArchiveSync}
              onPatchExam={handlePatchExam}
              onPreviewDocument={handlePreviewDocument}
              onDownloadDocument={handleDownloadDocument}
              onDeleteDocument={handleDeleteDocument}
              examTitle={examTitle}
              setExamTitle={setExamTitle}
              examProgram={examProgram}
              setExamProgram={setExamProgram}
              examYear={examYear}
              setExamYear={setExamYear}
              examSubjectId={examSubjectId}
              setExamSubjectId={setExamSubjectId}
              examCoeff={examCoeff}
              setExamCoeff={setExamCoeff}
              selectedExamId={selectedExamId}
              setSelectedExamId={setSelectedExamId}
              uploadTarget={uploadTarget}
              setUploadTarget={setUploadTarget}
              uploadVisibility={uploadVisibility}
              setUploadVisibility={setUploadVisibility}
              selectedFile={selectedFile}
              setSelectedFile={setSelectedFile}
              syncMode={syncMode}
              setSyncMode={setSyncMode}
              syncManifestUrl={syncManifestUrl}
              setSyncManifestUrl={setSyncManifestUrl}
              syncManifestText={syncManifestText}
              setSyncManifestText={setSyncManifestText}
              syncFormat={syncFormat}
              setSyncFormat={setSyncFormat}
              syncResult={syncResult}
              onLoadSampleManifest={handleLoadSampleManifest}
            />
          )}
          {activeTab === 'content' && (
            <AdminContentTab
              catalog={catalog}
              busyKey={busyKey}
              uiLang={uiLang}
              onCreateCourse={handleCreateCourse}
              onCreateLesson={handleCreateLesson}
              onCreateExercise={handleCreateExercise}
              courseTitle={courseTitle}
              setCourseTitle={setCourseTitle}
              courseDesc={courseDesc}
              setCourseDesc={setCourseDesc}
              courseSubjectId={courseSubjectId}
              setCourseSubjectId={setCourseSubjectId}
              lessonCourseId={lessonCourseId}
              setLessonCourseId={setLessonCourseId}
              lessonTitle={lessonTitle}
              setLessonTitle={setLessonTitle}
              lessonBody={lessonBody}
              setLessonBody={setLessonBody}
              exSubjectId={exSubjectId}
              setExSubjectId={setExSubjectId}
              exType={exType}
              setExType={setExType}
              exSource={exSource}
              setExSource={setExSource}
              exPrompt={exPrompt}
              setExPrompt={setExPrompt}
              exCorrect={exCorrect}
              setExCorrect={setExCorrect}
              exExplanation={exExplanation}
              setExExplanation={setExExplanation}
            />
          )}
          {activeTab === 'taxonomy' && (
            <AdminTaxonomyTab
              catalog={catalog}
              busyKey={busyKey}
              uiLang={uiLang}
              onCreateSubject={handleCreateSubject}
              onCreateBranch={handleCreateBranch}
              onCreateUniversity={handleCreateUniversity}
              subCode={subCode}
              setSubCode={setSubCode}
              subName={subName}
              setSubName={setSubName}
              subArabic={subArabic}
              setSubArabic={setSubArabic}
              subCoeff={subCoeff}
              setSubCoeff={setSubCoeff}
              brLevelId={brLevelId}
              setBrLevelId={setBrLevelId}
              brCode={brCode}
              setBrCode={setBrCode}
              brName={brName}
              setBrName={setBrName}
              brArabic={brArabic}
              setBrArabic={setBrArabic}
              uniCode={uniCode}
              setUniCode={setUniCode}
              uniName={uniName}
              setUniName={setUniName}
              uniArabic={uniArabic}
              setUniArabic={setUniArabic}
              uniWilaya={uniWilaya}
              setUniWilaya={setUniWilaya}
              uniCity={uniCity}
              setUniCity={setUniCity}
            />
          )}
          {activeTab === 'billing_audit' && (
            <AdminBillingAuditTab overview={overview} uiLang={uiLang} />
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
                aria-label={text.closePreview}
                onClick={closePreview}
                className="p-1.5 rounded-lg hover:bg-surface-container cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              <PdfCanvasViewer uiLang={uiLang} pdfData={previewDoc.bytes} title={previewDoc.title} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
