import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Bot,
  Brain,
  Building2,
  Database,
  Download,
  Eye,
  Filter,
  FolderOpen,
  Heart,
  Loader2,
  RefreshCw,
  Scale,
  Search,
  Sparkles,
  Timer,
  Upload,
  Verified,
} from 'lucide-react';
import { apiFetch, parseApiJson } from '../lib/api';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';
import { UserExamUploadModal } from '../components/UserExamUploadModal';

import { UiLang } from '../types';

interface ExamArchiveViewProps {
  onOpenExam: (paperSlug: string, mode: 'split' | 'pdf' | 'ai') => void;
  masteredPaperIds: string[];
  uiLang?: UiLang;
}

interface TaxonomyData {
  educationLevels: { id: number; code: string; name: string; arabicName: string }[];
  academicYears: { id: number; levelId: number; code: string; label: string }[];
  branches: { id: number; levelId: number; code: string; name: string; arabicName: string }[];
  subjects: { id: number; code: string; name: string; arabicName: string; coefficient: number }[];
  universities: { id: number; code: string; name: string; arabicName: string; wilaya: string }[];
  faculties: { id: number; universityId: number; code: string; name: string; arabicName: string }[];
  departments: { id: number; facultyId: number; code: string; name: string; arabicName: string }[];
}

interface DbExamItem {
  id: number;
  slug: string;
  title: string;
  arabicTitle: string;
  program: string;
  year: number;
  sessionLabel: string;
  subjectId: number | null;
  subjectName: string;
  subjectArabicName: string;
  branchId: number | null;
  branchName: string;
  universityId: number | null;
  universityName: string | null;
  facultyId: number | null;
  facultyName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  specialty: string;
  semester: string;
  coeff: number;
  durationMinutes: number;
  difficultyScore: number;
  difficultyLabel: string;
  topics: string[];
  source: string;
  verificationStatus: string;
  publicationStatus: string;
  viewCount: number;
  downloadCount: number;
  hasOfficialSolution: boolean;
  hasAiSolution: boolean;
  isFavorite: boolean;
  isBookmarked: boolean;
  isMastered: boolean;
}

const YEARS_QUICK = [2024, 2023, 2022, 2021, 2020];

export const ExamArchiveView: React.FC<ExamArchiveViewProps> = ({
  onOpenExam,
  masteredPaperIds,
  uiLang = 'ar',
}) => {
  const [taxonomy, setTaxonomy] = useState<TaxonomyData | null>(null);
  const [exams, setExams] = useState<DbExamItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [favPendingId, setFavPendingId] = useState<number | null>(null);
  const [bookmarkPendingId, setBookmarkPendingId] = useState<number | null>(null);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);

  // Full multi-layer Algerian filters (BAC, BEM & University)
  const [searchQuery, setSearchQuery] = useState('');
  const [programFilter, setProgramFilter] = useState<'ALL' | 'BAC' | 'BEM' | 'UNIVERSITY'>('ALL');
  const [branchId, setBranchId] = useState<string>('');
  const [subjectId, setSubjectId] = useState<string>('');
  const [yearFilter, setYearFilter] = useState<string>('');
  const [sessionFilter, setSessionFilter] = useState<'ALL' | 'Session Normale' | 'Session Rattrapage'>('ALL');
  const [universityId, setUniversityId] = useState<string>('');
  const [facultyId, setFacultyId] = useState<string>('');
  const [departmentId, setDepartmentId] = useState<string>('');
  const [specialtyQuery, setSpecialtyQuery] = useState('');
  const [semesterFilter, setSemesterFilter] = useState<'ALL' | 'S1' | 'S2' | 'Annuel'>('ALL');
  const [officialOnly, setOfficialOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'newest' | 'coeff' | 'popular'>('newest');

  const [taxonomyError, setTaxonomyError] = useState<string | null>(null);

  const loadTaxonomy = useCallback(async () => {
    setTaxonomyError(null);
    try {
      const res = await apiFetch('/api/catalog/taxonomy');
      const { data: json, errorMessage } = await parseApiJson<TaxonomyData>(
        res,
        'Unable to load filter catalog.'
      );
      if (errorMessage || !json) {
        setTaxonomyError(errorMessage || 'Unable to load filter catalog.');
        return;
      }
      if (json.educationLevels) {
        setTaxonomy(json);
      }
    } catch {
      setTaxonomyError('Unable to load filter catalog.');
    }
  }, []);

  useEffect(() => {
    void loadTaxonomy();
  }, [loadTaxonomy]);

  const fetchExams = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (programFilter !== 'ALL') params.set('program', programFilter);
        if (branchId && (programFilter === 'BAC' || programFilter === 'ALL')) {
          params.set('branchId', branchId);
        }
        if (subjectId) params.set('subjectId', subjectId);
        if (yearFilter) params.set('year', yearFilter);
        if (sessionFilter !== 'ALL') params.set('session', sessionFilter);

        // University specific filters apply ONLY when program is UNIVERSITY or ALL
        if (programFilter === 'UNIVERSITY' || programFilter === 'ALL') {
          if (universityId) params.set('universityId', universityId);
          if (facultyId) params.set('facultyId', facultyId);
          if (departmentId) params.set('departmentId', departmentId);
          if (specialtyQuery.trim()) params.set('specialty', specialtyQuery.trim());
          if (semesterFilter !== 'ALL') params.set('semester', semesterFilter);
        }

        if (searchQuery.trim()) params.set('search', searchQuery.trim());
        if (officialOnly) params.set('officialOnly', 'true');
        if (favoritesOnly) params.set('favoritesOnly', 'true');
        if (bookmarkedOnly) params.set('bookmarkedOnly', 'true');
        params.set('sort', sortBy);

        const res = await apiFetch(`/api/exams?${params.toString()}`, { signal });
        const { data: json, errorMessage } = await parseApiJson<{ exams?: DbExamItem[] }>(
          res,
          'Failed to load exams from database.'
        );
        if (signal?.aborted) return;
        if (errorMessage) {
          throw new Error(errorMessage);
        }
        setExams(Array.isArray(json?.exams) ? json.exams : []);
      } catch (err) {
        if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load exam archive.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [
      programFilter,
      branchId,
      subjectId,
      yearFilter,
      sessionFilter,
      universityId,
      facultyId,
      departmentId,
      specialtyQuery,
      semesterFilter,
      searchQuery,
      officialOnly,
      favoritesOnly,
      bookmarkedOnly,
      sortBy,
    ]
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchExams(controller.signal);
    }, 150);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [fetchExams]);

  const filteredFaculties = useMemo(() => {
    if (!taxonomy) return [];
    if (!universityId) return taxonomy.faculties;
    return taxonomy.faculties.filter((f) => String(f.universityId) === universityId);
  }, [taxonomy, universityId]);

  const filteredDepartments = useMemo(() => {
    if (!taxonomy) return [];
    if (!facultyId) return taxonomy.departments;
    return taxonomy.departments.filter((d) => String(d.facultyId) === facultyId);
  }, [taxonomy, facultyId]);

  const handleToggleFavorite = async (examId: number) => {
    setFavPendingId(examId);
    try {
      const res = await apiFetch(`/api/exams/${examId}/favorite`, { method: 'POST' });
      const { data, errorMessage } = await parseApiJson<{ isFavorite?: boolean }>(
        res,
        'Unable to update favorite.'
      );
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      setExams((prev) =>
        prev
          .map((item) => (item.id === examId ? { ...item, isFavorite: Boolean(data?.isFavorite) } : item))
          .filter((item) => (!favoritesOnly ? true : item.isFavorite))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle favorite.');
    } finally {
      setFavPendingId(null);
    }
  };

  const handleToggleBookmark = async (examId: number) => {
    setBookmarkPendingId(examId);
    try {
      const res = await apiFetch(`/api/exams/${examId}/bookmark`, { method: 'POST' });
      const { data, errorMessage } = await parseApiJson<{ isBookmarked?: boolean }>(
        res,
        'Unable to update bookmark.'
      );
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      const nextBookmarked = Boolean(data?.isBookmarked);
      setExams((prev) =>
        prev
          .map((item) => (item.id === examId ? { ...item, isBookmarked: nextBookmarked } : item))
          .filter((item) => (!bookmarkedOnly ? true : item.isBookmarked))
      );
      notifyStudyProgressUpdated('bookmark_update');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle bookmark.');
    } finally {
      setBookmarkPendingId(null);
    }
  };

  const handleClearFilters = () => {
    setSearchQuery('');
    setProgramFilter('ALL');
    setBranchId('');
    setSubjectId('');
    setYearFilter('');
    setSessionFilter('ALL');
    setUniversityId('');
    setFacultyId('');
    setDepartmentId('');
    setSpecialtyQuery('');
    setSemesterFilter('ALL');
    setOfficialOnly(false);
    setFavoritesOnly(false);
    setBookmarkedOnly(false);
  };

  const formatDuration = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h 00m`;
  };

  return (
    <div className="flex flex-col w-full">
      {/* Breadcrumbs Ribbon */}
      <div className="px-4 sm:px-6 lg:px-8 py-3.5 sm:py-4 bg-surface-container-low flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-2 text-on-surface-variant text-xs font-medium flex-wrap">
          <FolderOpen className="w-4 h-4 text-primary" aria-hidden="true" />
          <span>FAHAMNI Academic Core</span>
          <span className="text-outline-variant">/</span>
          <span className="text-on-surface font-bold">
            Exam Archive (<span className="font-arabic">أرشيف BAC · BEM · الجامعة</span>)
          </span>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <button
            type="button"
            onClick={() => setIsUploadModalOpen(true)}
            className="px-3.5 py-1.5 bg-primary text-on-primary text-xs font-bold rounded-xl shadow-xs hover:bg-primary/90 transition-all flex items-center gap-2 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload Custom Exam (<span className="font-arabic">إختبار خاص</span>)</span>
          </button>
          <span className="text-on-surface-variant">
            <strong className="text-on-surface font-code-formula">{exams.length}</strong> Matching Papers
          </span>
          <span className="hidden sm:inline-flex items-center gap-1 text-primary font-semibold">
            <Verified className="w-4 h-4" aria-hidden="true" />
            Official &amp; AI-Assisted Distinction
          </span>
        </div>
      </div>

      {/* Hero Search Header */}
      <div className="px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8 pb-6 sm:pb-8 bg-surface-container-lowest shadow-sm relative overflow-hidden">
        <div className="max-w-6xl relative z-10">
          <div className="flex items-center gap-2 text-primary text-xs font-semibold mb-3">
            <Database className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Algerian National &amp; University Exam Repository · الجمهورية الجزائرية الديمقراطية الشعبية</span>
          </div>
          <h1 className="font-display-heading text-3xl sm:text-4xl font-extrabold text-on-surface tracking-tight mb-2">
            BAC, BEM &amp; University Exam Archive
            <span className="block text-xl text-on-surface-variant font-medium mt-1.5 font-arabic">
              بنك مواضيع البكالوريا، البيام والامتحانات الجامعية مع الحلول النموذجية
            </span>
          </h1>
          <p className="text-sm text-on-surface-variant max-w-3xl leading-relaxed mb-6">
            Search verified official papers across secondary, middle school, and Algerian universities (USTHB, Oran 1, Constantine 1, Sétif 1), save favorites, and compare official ministry corrections with FAHAMNI AI breakdowns.
          </p>

          <div className="bg-surface-container-low p-2 rounded-2xl shadow-sm flex flex-col md:flex-row items-center gap-2">
            <div className="relative flex-1 w-full">
              <Search className="w-5 h-5 text-primary absolute start-4 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search exams by title, subject, topic, specialty, or university"
                placeholder="Search by title, subject, topic, specialty, or university..."
                className="w-full h-12 ps-12 pe-4 rounded-xl bg-surface-container-lowest text-on-surface text-sm placeholder:text-on-surface-variant focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-xs transition-all"
              />
            </div>
            <div className="flex items-center gap-2 w-full md:w-auto px-1">
              <button
                type="button"
                onClick={() => setBookmarkedOnly((v) => !v)}
                aria-pressed={bookmarkedOnly}
                className={`flex-1 md:flex-initial h-11 px-4 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                  bookmarkedOnly
                    ? 'bg-primary-container text-on-primary'
                    : 'bg-surface-container-highest text-on-surface hover:bg-surface-container-high'
                }`}
              >
                <Bookmark className={`w-4 h-4 ${bookmarkedOnly ? 'fill-current' : ''}`} />
                <span>Saved</span>
              </button>
              <button
                type="button"
                onClick={() => setFavoritesOnly((v) => !v)}
                aria-pressed={favoritesOnly}
                className={`flex-1 md:flex-initial h-11 px-4 rounded-xl text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 ${
                  favoritesOnly
                    ? 'bg-primary-container text-on-primary'
                    : 'bg-surface-container-highest text-on-surface hover:bg-surface-container-high'
                }`}
              >
                <Heart className={`w-4 h-4 ${favoritesOnly ? 'fill-current' : ''}`} />
                <span>Favorites</span>
              </button>
              <button
                type="button"
                onClick={handleClearFilters}
                className="flex-1 md:flex-initial h-11 px-4 rounded-xl bg-surface-container-highest text-on-surface text-xs font-semibold hover:bg-surface-container-high transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Filter className="w-4 h-4" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Layer Filter Console */}
      <div className="px-4 sm:px-6 lg:px-8 py-4 sm:py-6 bg-surface flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="inline-flex p-1 rounded-xl bg-surface-container-high shadow-inner overflow-x-auto max-w-full">
            {(
              [
                { id: 'ALL', label: 'All Levels / الكل' },
                { id: 'BAC', label: 'BAC (البكالوريا)' },
                { id: 'BEM', label: 'BEM (المتوسط)' },
                { id: 'UNIVERSITY', label: 'University (الجامعة LMD)' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={programFilter === tab.id}
                onClick={() => {
                  setProgramFilter(tab.id);
                  if (tab.id === 'BEM' || tab.id === 'UNIVERSITY') {
                    setBranchId('');
                  }
                }}
                className={`px-4 py-2 rounded-lg text-xs transition-all whitespace-nowrap cursor-pointer ${
                  programFilter === tab.id
                    ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
                    : 'text-on-surface-variant hover:text-on-surface font-medium'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              aria-label="Filter by branch"
              className="bg-surface-container-lowest text-on-surface text-xs font-semibold px-3.5 py-2.5 rounded-xl shadow-xs focus:outline-none focus:ring-2 focus:ring-primary/20 cursor-pointer"
            >
              <option value="">{uiLang === 'ar' ? 'جميع الشعب' : uiLang === 'fr' ? 'Toutes les filières' : 'All Branches'}</option>
              {(taxonomy?.branches ?? []).map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {uiLang === 'ar' && b.arabicName ? b.arabicName : b.name}
                </option>
              ))}
            </select>

            <select
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
              aria-label="Filter by subject"
              className="bg-surface-container-lowest text-on-surface text-xs font-semibold px-3.5 py-2.5 rounded-xl shadow-xs focus:outline-none focus:ring-2 focus:ring-primary/20 cursor-pointer"
            >
              <option value="">{uiLang === 'ar' ? 'جميع المواد' : uiLang === 'fr' ? 'Toutes les matières' : 'All Subjects'}</option>
              {(taxonomy?.subjects ?? []).map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {uiLang === 'ar' && s.arabicName ? s.arabicName : s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* University-Specific Cascading Filters (University, Faculty, Department, Specialty, Semester) */}
        {(programFilter === 'UNIVERSITY' || programFilter === 'ALL') && (
          <div className="p-4 rounded-2xl bg-surface-container-lowest shadow-xs flex flex-col gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-primary">
              <Building2 className="w-4 h-4" aria-hidden="true" />
              <span>University LMD Filters (Université · Faculté · Département · Spécialité · Semestre)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <select
                value={universityId}
                aria-label="Filter by university"
                onChange={(e) => {
                  setUniversityId(e.target.value);
                  setFacultyId('');
                  setDepartmentId('');
                }}
                className="h-10 px-3 rounded-xl bg-surface-container-low text-xs font-medium text-on-surface focus:outline-none"
              >
                <option value="">All Universities</option>
                {(taxonomy?.universities ?? []).map((u) => (
                  <option key={u.id} value={String(u.id)}>
                    {u.code} — {u.name.split('—')[0].trim()}
                  </option>
                ))}
              </select>

              <select
                value={facultyId}
                aria-label="Filter by faculty"
                onChange={(e) => {
                  setFacultyId(e.target.value);
                  setDepartmentId('');
                }}
                className="h-10 px-3 rounded-xl bg-surface-container-low text-xs font-medium text-on-surface focus:outline-none"
              >
                <option value="">All Faculties</option>
                {filteredFaculties.map((f) => (
                  <option key={f.id} value={String(f.id)}>
                    {f.name}
                  </option>
                ))}
              </select>

              <select
                value={departmentId}
                aria-label="Filter by department"
                onChange={(e) => setDepartmentId(e.target.value)}
                className="h-10 px-3 rounded-xl bg-surface-container-low text-xs font-medium text-on-surface focus:outline-none"
              >
                <option value="">All Departments</option>
                {filteredDepartments.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.name}
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={specialtyQuery}
                aria-label="Filter by specialty"
                onChange={(e) => setSpecialtyQuery(e.target.value)}
                placeholder="Specialty (e.g. ISIL, Médecine)"
                className="h-10 px-3 rounded-xl bg-surface-container-low text-xs text-on-surface placeholder:text-on-surface-variant focus:outline-none"
              />

              <select
                value={semesterFilter}
                aria-label="Filter by semester"
                onChange={(e) => setSemesterFilter(e.target.value as 'ALL' | 'S1' | 'S2' | 'Annuel')}
                className="h-10 px-3 rounded-xl bg-surface-container-low text-xs font-medium text-on-surface focus:outline-none"
              >
                <option value="ALL">All Semesters</option>
                <option value="S1">Semester 1 (S1)</option>
                <option value="S2">Semester 2 (S2)</option>
                <option value="Annuel">Annual (BAC / BEM)</option>
              </select>
            </div>
          </div>
        )}

        {/* Year, Session & Flags Bar */}
        <div className="p-4 rounded-2xl bg-surface-container-lowest shadow-xs flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div
            role="group"
            aria-label="Filtrer par année"
            className="flex items-center gap-2 overflow-x-auto"
          >
            <span className="text-xs text-on-surface-variant whitespace-nowrap font-semibold">Year:</span>
            <button
              type="button"
              aria-pressed={yearFilter === ''}
              onClick={() => setYearFilter('')}
              className={`px-2.5 py-1 rounded-lg text-xs cursor-pointer ${
                yearFilter === ''
                  ? 'bg-surface-container text-primary font-bold'
                  : 'bg-surface-container-low text-on-surface'
              }`}
            >
              All
            </button>
            {YEARS_QUICK.map((y) => (
              <button
                key={y}
                type="button"
                aria-pressed={yearFilter === String(y)}
                onClick={() => setYearFilter(String(y))}
                className={`px-2.5 py-1 rounded-lg font-code-formula text-xs cursor-pointer ${
                  yearFilter === String(y)
                    ? 'bg-surface-container text-primary font-bold'
                    : 'bg-surface-container-low text-on-surface'
                }`}
              >
                {y}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-label="Filtrer par session"
              className="flex items-center rounded-lg bg-surface-container-low p-0.5 text-xs"
            >
              {(
                [
                  { id: 'ALL', label: 'All Sessions' },
                  { id: 'Session Normale', label: 'Normale' },
                  { id: 'Session Rattrapage', label: 'Rattrapage' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={sessionFilter === s.id}
                  onClick={() => setSessionFilter(s.id)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer whitespace-nowrap ${
                    sessionFilter === s.id
                      ? 'bg-surface-container-lowest text-on-surface font-semibold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs font-medium text-on-surface">
              <input
                type="checkbox"
                checked={officialOnly}
                onChange={(e) => setOfficialOnly(e.target.checked)}
                className="rounded text-primary w-3.5 h-3.5"
              />
              <span>Official Correction Only</span>
            </label>

            <select
              value={sortBy}
              aria-label="Sort exams"
              onChange={(e) => setSortBy(e.target.value as 'newest' | 'coeff' | 'popular')}
              className="bg-surface-container-low px-3 py-1.5 rounded-lg text-xs font-bold text-on-surface focus:outline-none cursor-pointer"
            >
              <option value="newest">Newest Year</option>
              <option value="coeff">Highest Coeff</option>
              <option value="popular">Most Viewed</option>
            </select>
          </div>
        </div>
      </div>

      {/* Results Roster */}
      <div className="px-6 lg:px-8 pb-12">
        {(error || taxonomyError) && (
          <div
            role="alert"
            className="mb-6 p-4 rounded-2xl bg-error-container text-on-error-container text-xs font-medium flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{error || taxonomyError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (taxonomyError) void loadTaxonomy();
                void fetchExams();
              }}
              className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface font-bold flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="rounded-2xl bg-surface-container-lowest p-12 flex items-center justify-center gap-2 text-sm text-on-surface-variant">
            <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
            <span>Querying PostgreSQL exam archive...</span>
          </div>
        ) : exams.length === 0 ? (
          <div className="rounded-2xl bg-surface-container-lowest p-10 text-center shadow-sm flex flex-col items-center gap-3">
            <p className="text-base font-bold text-on-surface">
              No exams matched your active filters.
            </p>
            <p className="text-xs text-on-surface-variant">
              Reset filters to explore all published BAC, BEM, and Algerian university papers.
            </p>
            <button
              type="button"
              onClick={handleClearFilters}
              className="px-4 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary cursor-pointer"
            >
              Reset All Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {exams.map((paper) => {
              const isMastered = paper.isMastered || masteredPaperIds.includes(paper.slug);
              return (
                <div
                  key={paper.id}
                  className="rounded-2xl bg-surface-container-lowest p-6 shadow-sm hover:shadow-md transition-all flex flex-col justify-between gap-4 group"
                >
                  <div className="flex flex-col gap-3">
                    {/* Clean unboxed metadata header + favorite action */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-primary">
                        <span>{paper.program}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-code-formula">{paper.year}</span>
                        {paper.semester && paper.semester !== 'Annuel' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-code-formula">{paper.semester}</span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleBookmark(paper.id)}
                          disabled={bookmarkPendingId === paper.id}
                          aria-label={
                            paper.isBookmarked
                              ? `Remove ${paper.title} from Saved for Later`
                              : `Pin ${paper.title} to Saved for Later`
                          }
                          aria-pressed={paper.isBookmarked}
                          title={
                            paper.isBookmarked
                              ? 'Pinned to Saved for Later'
                              : 'Pin to Saved for Later'
                          }
                          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                            paper.isBookmarked
                              ? 'text-primary bg-primary-fixed'
                              : 'text-on-surface-variant hover:text-primary hover:bg-surface-container-low'
                          }`}
                        >
                          <Bookmark className={`w-4 h-4 ${paper.isBookmarked ? 'fill-current' : ''}`} />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleFavorite(paper.id)}
                          disabled={favPendingId === paper.id}
                          aria-label={paper.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                          aria-pressed={paper.isFavorite}
                          title={paper.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                            paper.isFavorite
                              ? 'text-error bg-error-container/40'
                              : 'text-on-surface-variant hover:text-error hover:bg-surface-container-low'
                          }`}
                        >
                          <Heart className={`w-4 h-4 ${paper.isFavorite ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                    </div>

                    <div>
                      <h3 className="text-base text-on-surface font-bold group-hover:text-primary transition-colors leading-snug">
                        {paper.title}
                      </h3>
                      {paper.arabicTitle && (
                        <p className="text-xs font-arabic text-on-surface-variant mt-0.5" dir="rtl">
                          {paper.arabicTitle}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-on-surface-variant">
                      <span className="text-on-surface font-semibold">{paper.subjectName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{paper.branchName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-tertiary font-semibold font-code-formula">
                        <Scale className="w-3.5 h-3.5" aria-hidden="true" /> C{paper.coeff}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 font-code-formula">
                        <Timer className="w-3.5 h-3.5" aria-hidden="true" /> {formatDuration(paper.durationMinutes)}
                      </span>
                    </div>

                    {paper.universityName && (
                      <div className="p-2.5 rounded-xl bg-surface-container-low text-[11px] text-on-surface-variant flex flex-col gap-0.5">
                        <span className="font-bold text-on-surface">{paper.universityName}</span>
                        <span>
                          {[paper.facultyName, paper.departmentName, paper.specialty]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                    )}

                    {/* Source & Official vs AI Verification Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] border-t border-outline-variant/25">
                      <span className="text-on-surface-variant truncate max-w-[190px]" title={paper.source}>
                        {paper.source}
                      </span>
                      <span
                        className={`font-bold flex items-center gap-1 ${
                          paper.verificationStatus === 'VERIFIED' ? 'text-secondary' : 'text-primary'
                        }`}
                      >
                        {paper.verificationStatus === 'VERIFIED' ? (
                          <>
                            <Verified className="w-3.5 h-3.5" aria-hidden="true" /> Official Verified
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" /> AI-Assisted
                          </>
                        )}
                      </span>
                    </div>

                    {paper.topics.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {paper.topics.slice(0, 4).map((t) => (
                          <span
                            key={t}
                            className="px-2 py-0.5 rounded bg-surface-container text-on-surface text-[11px]"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between text-[11px] text-on-surface-variant font-code-formula">
                      <span>{paper.viewCount} views</span>
                      <span className="flex items-center gap-1">
                        <Download className="w-3 h-3" aria-hidden="true" /> {paper.downloadCount}
                      </span>
                      <span className={isMastered ? 'text-secondary font-bold' : ''}>
                        {isMastered ? 'Mastered' : paper.difficultyLabel}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => onOpenExam(paper.slug, 'pdf')}
                      className="py-2.5 px-3 rounded-xl bg-surface-container-low text-on-surface hover:bg-surface-container-high text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-4 h-4 text-primary" aria-hidden="true" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenExam(paper.slug, 'split')}
                      className="py-2.5 px-3 rounded-xl bg-primary-container text-on-primary hover:bg-primary text-xs font-semibold transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                    >
                      <Bot className="w-4 h-4" aria-hidden="true" />
                      <span>Solve with AI</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <UserExamUploadModal
        isOpen={isUploadModalOpen}
        onClose={() => setIsUploadModalOpen(false)}
        uiLang="fr"
        onExamCreated={(slug) => {
          onOpenExam(slug, 'split');
        }}
      />
    </div>
  );
};
