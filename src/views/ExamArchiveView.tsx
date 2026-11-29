import React, { useMemo, useState } from 'react';
import {
  Bot,
  ChevronDown,
  Database,
  Eye,
  Filter,
  FolderOpen,
  Scale,
  Search,
  Sparkles,
  Timer,
  Verified,
  Brain,
} from 'lucide-react';
import { EXAM_ARCHIVE_PAPERS } from '../data/curriculumData';

interface ExamArchiveViewProps {
  onOpenExam: (paperId: string, mode: 'split' | 'pdf' | 'ai') => void;
  masteredPaperIds: string[];
}

const SUBJECT_TABS = [
  'All Subjects',
  'Mathématiques',
  'Physique - Chimie',
  'Sciences de la Nature et de la Vie',
  'Philosophie',
];

const YEARS_QUICK = [2024, 2023, 2022, 2021, 2020, 2019, 2018];

export const ExamArchiveView: React.FC<ExamArchiveViewProps> = ({
  onOpenExam,
  masteredPaperIds,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [programFilter, setProgramFilter] = useState<'ALL' | 'BAC' | 'BEM' | 'University'>('BAC');
  const [branchFilter, setBranchFilter] = useState('Sciences Expérimentales');
  const [subjectFilter, setSubjectFilter] = useState('All Subjects');
  const [yearFilter, setYearFilter] = useState<number | 'ALL'>('ALL');
  const [sessionFilter, setSessionFilter] = useState<'ALL' | 'Session Normale' | 'Session Rattrapage'>('ALL');
  const [onlyCorrection, setOnlyCorrection] = useState(true);
  const [onlyAiDeepDive, setOnlyAiDeepDive] = useState(false);
  const [sortBy, setSortBy] = useState<'newest' | 'coeff' | 'popular'>('newest');

  const filteredPapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return EXAM_ARCHIVE_PAPERS.filter((paper) => {
      if (programFilter !== 'ALL' && paper.program !== programFilter) return false;
      if (subjectFilter !== 'All Subjects' && paper.subjectKey !== subjectFilter) return false;
      if (yearFilter !== 'ALL' && paper.year !== yearFilter) return false;
      if (sessionFilter !== 'ALL' && paper.session !== sessionFilter) return false;
      if (onlyCorrection && !paper.hasMinistryCorrection) return false;
      if (onlyAiDeepDive && !paper.hasAiDeepDive) return false;
      if (q) {
        const hay = `${paper.program} ${paper.year} ${paper.subject} ${paper.topics.join(' ')} ${paper.branch}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      if (sortBy === 'coeff') return b.coeff - a.coeff;
      if (sortBy === 'popular') return b.solvedCount - a.solvedCount;
      return b.year - a.year;
    });
  }, [
    searchQuery,
    programFilter,
    subjectFilter,
    yearFilter,
    sessionFilter,
    onlyCorrection,
    onlyAiDeepDive,
    sortBy,
  ]);

  const handleClearFilters = () => {
    setSearchQuery('');
    setProgramFilter('ALL');
    setSubjectFilter('All Subjects');
    setYearFilter('ALL');
    setSessionFilter('ALL');
    setOnlyCorrection(false);
    setOnlyAiDeepDive(false);
  };

  return (
    <div className="flex flex-col w-full">
      {/* Breadcrumbs Ribbon */}
      <div className="px-6 lg:px-8 py-4 bg-surface-container-low flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-on-surface-variant text-xs font-medium flex-wrap">
          <FolderOpen className="w-4 h-4 text-primary" />
          <span>FAHAMNI Academic Core</span>
          <span className="text-outline-variant">/</span>
          <span className="text-on-surface font-bold">
            National Exam Archive (<span className="font-arabic">أرشيف الامتحانات الرسمية</span>)
          </span>
          <span className="ml-1 px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[10px] font-bold tracking-wide uppercase">
            ONEC Official 2008–2024
          </span>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <div className="flex items-center gap-1.5 text-on-surface-variant">
            <span className="w-2 h-2 rounded-full bg-secondary animate-ping" />
            <span className="text-on-surface font-semibold font-code-formula">1,452</span> Verified Solved Papers
          </div>
          <div className="h-4 w-px bg-surface-container-highest hidden sm:block" />
          <div className="hidden sm:flex items-center gap-1 text-primary font-semibold">
            <Verified className="w-4 h-4" />
            Ministry Marked Standards
          </div>
        </div>
      </div>

      {/* Hero Search Header */}
      <div className="px-6 lg:px-8 pt-8 pb-10 bg-surface-container-lowest shadow-sm relative overflow-hidden">
        <div className="absolute -right-20 -top-24 w-96 h-96 rounded-full bg-primary-fixed/30 blur-3xl pointer-events-none" />
        <div className="absolute left-1/3 -bottom-20 w-80 h-80 rounded-full bg-secondary-fixed/20 blur-3xl pointer-events-none" />
        <div className="max-w-6xl relative z-10">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-surface-container text-primary text-xs font-semibold mb-4">
            <Database className="w-3.5 h-3.5" />
            <span>Algorithmic Curricular Archive • الجمهورية الجزائرية الديمقراطية الشعبية</span>
          </div>
          <h1 className="font-display-heading text-3xl sm:text-4xl lg:text-5xl font-extrabold text-on-surface tracking-tight mb-3">
            Algerian National Exam Archive <span className="text-primary">&amp;</span> Digital Repository
            <span className="block text-xl sm:text-2xl text-on-surface-variant font-medium mt-2 font-arabic">
              بنك الامتحانات والمسابقات الوطنية الرسمية المعتمدة
            </span>
          </h1>
          <p className="text-sm sm:text-base text-on-surface-variant max-w-3xl leading-relaxed mb-7">
            Over <strong className="text-on-surface font-semibold">1,450+ verified official exams</strong> from 2008 to 2024 with official ministry marking schemes and step-by-step{' '}
            <span className="text-primary font-semibold">FAHAMNI AI</span> pedagogical explanations.
          </p>

          <div className="bg-surface-container-low p-2 rounded-2xl shadow-sm flex flex-col md:flex-row items-center gap-2">
            <div className="relative flex-1 w-full">
              <Search className="w-5 h-5 text-primary absolute left-4 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by subject, year (e.g. BAC 2024 Math), keyword, or specific exercise topic..."
                className="w-full h-12 pl-12 pr-4 rounded-xl bg-surface-container-lowest text-on-surface text-sm placeholder:text-on-surface-variant focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-xs transition-all"
              />
            </div>
            <div className="flex items-center gap-2 w-full md:w-auto px-1">
              <button
                type="button"
                onClick={handleClearFilters}
                className="flex-1 md:flex-initial h-11 px-5 rounded-xl bg-surface-container-highest text-on-surface text-xs font-semibold hover:bg-surface-container-high transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Filter className="w-4 h-4" />
                Clear Filters
              </button>
              <button
                type="button"
                onClick={() => setOnlyAiDeepDive(true)}
                className="flex-1 md:flex-initial h-11 px-6 rounded-xl bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-4 h-4" />
                Algorithmic Lookup
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Layer Filter Console */}
      <div className="px-6 lg:px-8 py-6 bg-surface flex flex-col gap-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="inline-flex p-1 rounded-xl bg-surface-container-high shadow-inner overflow-x-auto max-w-full">
            {(
              [
                { id: 'ALL', label: 'All Programs / الكل' },
                { id: 'BAC', label: 'BAC (البكالوريا)' },
                { id: 'BEM', label: 'BEM (شهادة التعليم المتوسط)' },
                { id: 'University', label: 'University (LMD / ST)' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setProgramFilter(tab.id)}
                className={`px-4 py-2 rounded-lg text-xs transition-all whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
                  programFilter === tab.id
                    ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
                    : 'text-on-surface-variant hover:text-on-surface font-medium'
                }`}
              >
                {programFilter === tab.id && <span className="w-1.5 h-1.5 rounded-full bg-primary" />}
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs text-on-surface-variant whitespace-nowrap">Selected Branch:</span>
            <div className="relative">
              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="appearance-none bg-surface-container-lowest text-on-surface text-xs font-semibold pl-4 pr-10 py-2.5 rounded-xl shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/20 cursor-pointer"
              >
                <option value="Sciences Expérimentales">Sciences Expérimentales (علوم تجريبية)</option>
                <option value="Mathématiques">Mathématiques (رياضيات)</option>
                <option value="Technique Mathématique">Technique Mathématique (تقني رياضي)</option>
                <option value="Gestion et Économie">Gestion et Économie (تسيير واقتصاد)</option>
                <option value="Lettres et Philosophie">Lettres et Philosophie (آداب وفلسفة)</option>
              </select>
              <ChevronDown className="w-4 h-4 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant" />
            </div>
          </div>
        </div>

        {/* Subject Pills */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
          <span className="text-xs text-on-surface-variant uppercase tracking-wider shrink-0 mr-1 font-bold">
            Subject:
          </span>
          {SUBJECT_TABS.map((subj) => (
            <button
              key={subj}
              type="button"
              onClick={() => setSubjectFilter(subj)}
              className={`px-3.5 py-1.5 rounded-full text-xs whitespace-nowrap transition-colors cursor-pointer ${
                subjectFilter === subj
                  ? 'bg-primary-container text-on-primary font-bold shadow-sm'
                  : 'bg-surface-container-lowest hover:bg-surface-container-high text-on-surface font-medium shadow-sm'
              }`}
            >
              {subj}
            </button>
          ))}
        </div>

        {/* Year & Flags Bar */}
        <div className="p-4 rounded-2xl bg-surface-container-lowest shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex items-center gap-2 overflow-x-auto pb-1 xl:pb-0">
            <span className="text-xs text-on-surface-variant whitespace-nowrap font-semibold">Session Year:</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setYearFilter('ALL')}
                className={`px-2.5 py-1 rounded-lg text-xs transition-colors cursor-pointer ${
                  yearFilter === 'ALL'
                    ? 'bg-surface-container text-primary font-bold'
                    : 'bg-surface-container-low hover:bg-surface-container text-on-surface'
                }`}
              >
                All
              </button>
              {YEARS_QUICK.map((y) => (
                <button
                  key={y}
                  type="button"
                  onClick={() => setYearFilter(y)}
                  className={`px-2.5 py-1 rounded-lg font-code-formula text-xs transition-colors cursor-pointer ${
                    yearFilter === y
                      ? 'bg-surface-container text-primary font-bold'
                      : 'bg-surface-container-low hover:bg-surface-container text-on-surface'
                  }`}
                >
                  {y}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-lg bg-surface-container-low p-0.5 text-xs">
              {(
                [
                  { id: 'ALL', label: 'Toutes' },
                  { id: 'Session Normale', label: 'Normale (عادية)' },
                  { id: 'Session Rattrapage', label: 'Rattrapage (استدراك)' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSessionFilter(s.id)}
                  className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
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
                checked={onlyCorrection}
                onChange={(e) => setOnlyCorrection(e.target.checked)}
                className="rounded text-primary w-3.5 h-3.5"
              />
              <span>Official Correction</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs font-medium text-on-surface">
              <input
                type="checkbox"
                checked={onlyAiDeepDive}
                onChange={(e) => setOnlyAiDeepDive(e.target.checked)}
                className="rounded text-primary w-3.5 h-3.5"
              />
              <span>AI Deep Dive Active</span>
            </label>
          </div>
        </div>
      </div>

      {/* Exam Roster Grid */}
      <div className="px-6 lg:px-8 pb-10">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-xl font-bold text-on-surface">Curated Examination Roster</h2>
            <span className="px-2.5 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant text-xs font-semibold">
              {filteredPapers.length} Épreuves • {branchFilter}
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs text-on-surface-variant">
            <span>Sort by:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'newest' | 'coeff' | 'popular')}
              className="bg-surface-container-lowest px-3 py-1.5 rounded-lg font-bold text-on-surface focus:outline-none cursor-pointer shadow-xs"
            >
              <option value="newest">Newest Year (2024 → 2008)</option>
              <option value="coeff">Highest Coefficient</option>
              <option value="popular">Most Solved by FAHAMNI Students</option>
            </select>
          </div>
        </div>

        {filteredPapers.length === 0 ? (
          <div className="rounded-2xl bg-surface-container-lowest p-10 text-center shadow-sm flex flex-col items-center gap-3">
            <p className="text-base font-bold text-on-surface">
              Aucune épreuve ne correspond exactement à ces filtres.
            </p>
            <p className="text-xs text-on-surface-variant">
              Réinitialisez les filtres pour afficher l&apos;ensemble du dépôt officiel ONEC.
            </p>
            <button
              type="button"
              onClick={handleClearFilters}
              className="px-4 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary cursor-pointer"
            >
              Réinitialiser tous les filtres
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredPapers.map((paper) => {
              const isMastered = masteredPaperIds.includes(paper.id);
              return (
                <div
                  key={paper.id}
                  className="rounded-2xl bg-surface-container-lowest p-6 shadow-sm hover:shadow-md transition-all flex flex-col justify-between group"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
                      <span className="px-2.5 py-1 rounded-md bg-surface-container text-xs font-bold text-primary">
                        {paper.program} {paper.year} • {paper.session}
                      </span>
                      {isMastered ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-secondary text-on-secondary text-[11px] font-bold">
                          <Verified className="w-3.5 h-3.5" />
                          Maîtrisé
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold">
                          <Verified className="w-3.5 h-3.5" />
                          Ministry Correction
                        </span>
                      )}
                    </div>

                    <div className="mb-4">
                      <h3 className="text-lg text-on-surface font-bold group-hover:text-primary transition-colors mb-1">
                        {paper.subject}
                      </h3>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-on-surface-variant">
                        <span className="text-on-surface font-semibold">{paper.branch}</span>
                        <span>•</span>
                        <span className="inline-flex items-center gap-1 text-tertiary font-semibold font-code-formula">
                          <Scale className="w-3.5 h-3.5" /> Coeff: {paper.coeff}
                        </span>
                        <span>•</span>
                        <span className="inline-flex items-center gap-1 font-code-formula">
                          <Timer className="w-3.5 h-3.5" /> {paper.duration}
                        </span>
                      </div>
                    </div>

                    <div className="p-3 rounded-xl bg-surface-container-low mb-4 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Brain className="w-4 h-4 text-secondary shrink-0" />
                        <div className="flex flex-col">
                          <span className="text-[10px] text-on-surface-variant uppercase font-semibold">
                            National Difficulty Index
                          </span>
                          <span className="text-xs font-bold text-on-surface">{paper.difficultyLabel}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4].map((bar) => (
                          <span
                            key={bar}
                            className={`w-1.5 h-4 rounded-full ${
                              bar <= paper.difficultyBars ? 'bg-secondary' : 'bg-outline-variant'
                            }`}
                          />
                        ))}
                      </div>
                    </div>

                    <div className="mb-6">
                      <span className="text-[10px] uppercase tracking-wider text-on-surface-variant block mb-2 font-bold">
                        Curriculum Topics Covered:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {paper.topics.map((t) => (
                          <span
                            key={t}
                            className="px-2 py-1 rounded bg-surface-container text-on-surface font-code-formula text-[11px]"
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 pt-2">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenExam(paper.id, 'pdf')}
                        className="py-2.5 px-3 rounded-xl bg-surface-container-low text-on-surface hover:bg-surface-container-high text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-4 h-4 text-primary" />
                        View PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenExam(paper.id, 'split')}
                        className="py-2.5 px-3 rounded-xl bg-primary-container text-on-primary hover:bg-primary text-xs font-semibold transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                      >
                        <Bot className="w-4 h-4" />
                        Solve with AI
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
