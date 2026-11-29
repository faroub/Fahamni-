import React, { useMemo, useState } from 'react';
import { GraduationCap, Menu, Search, Sparkles } from 'lucide-react';
import { PageId, StudentProfile, UiLang } from '../types';
import { EXAM_ARCHIVE_PAPERS, PRACTICE_QUESTIONS, STUDENT_AVATAR_URL } from '../data/curriculumData';

interface TopBarProps {
  uiLang: UiLang;
  onChangeLang: (lang: UiLang) => void;
  onNavigate: (page: PageId) => void;
  onSelectPaper?: (paperId: string) => void;
  onAskAi: () => void;
  onToggleMobileMenu: () => void;
  profile: StudentProfile;
}

export const TopBar: React.FC<TopBarProps> = ({
  uiLang,
  onChangeLang,
  onNavigate,
  onSelectPaper,
  onAskAi,
  onToggleMobileMenu,
  profile,
}) => {
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const paperMatches = EXAM_ARCHIVE_PAPERS.filter(
      (p) =>
        p.subject.toLowerCase().includes(q) ||
        String(p.year).includes(q) ||
        p.topics.some((t) => t.toLowerCase().includes(q))
    ).map((p) => ({
      id: p.id,
      title: `${p.program} ${p.year} • ${p.subject}`,
      meta: `${p.branch} • Coeff ${p.coeff}`,
      action: () => {
        if (onSelectPaper) onSelectPaper(p.id);
        onNavigate('pdf-viewer');
      },
    }));

    const practiceMatches = PRACTICE_QUESTIONS.filter(
      (pq) =>
        pq.topicTitle.toLowerCase().includes(q) ||
        pq.questionText.toLowerCase().includes(q) ||
        pq.subject.toLowerCase().includes(q)
    ).map((pq) => ({
      id: pq.id,
      title: pq.subject,
      meta: pq.topicTitle,
      action: () => onNavigate('practice-center'),
    }));

    return [...paperMatches, ...practiceMatches].slice(0, 6);
  }, [query, onNavigate, onSelectPaper]);

  return (
    <header className="fixed top-0 left-0 lg:left-72 right-0 h-16 bg-surface-container-lowest/90 backdrop-blur-xl shadow-[0_1px_8px_rgba(2,25,67,0.04)] z-40">
      <div className="h-16 w-full px-4 lg:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1 max-w-xl">
          <button
            type="button"
            onClick={onToggleMobileMenu}
            className="lg:hidden p-2 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="relative w-full">
            <Search className="w-4 h-4 text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search exams, subjects, formulas, BAC topics..."
              className="w-full h-10 pl-9 pr-4 rounded-lg bg-surface-container-low text-on-surface text-sm placeholder:text-on-surface-variant focus:outline-none focus:bg-surface-container-lowest focus:ring-2 focus:ring-primary/20 transition-all"
            />
            {searchFocused && query.trim().length > 0 && (
              <div className="absolute left-0 right-0 top-12 bg-surface-container-lowest rounded-xl shadow-xl border border-outline-variant/40 p-2 z-50">
                {searchResults.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    {searchResults.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          r.action();
                          setQuery('');
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg hover:bg-surface-container-low transition-colors flex flex-col cursor-pointer"
                      >
                        <span className="text-xs font-bold text-on-surface">{r.title}</span>
                        <span className="text-[11px] text-on-surface-variant">{r.meta}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="px-3 py-2.5 text-xs text-on-surface-variant flex items-center justify-between">
                    <span>Aucun résultat direct pour "{query}"</span>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onAskAi();
                        setQuery('');
                      }}
                      className="text-primary font-bold hover:underline"
                    >
                      Demander à FAHAMNI AI →
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="hidden xl:flex items-center shrink-0 px-3 py-1.5 rounded-full bg-surface-container text-on-surface text-xs font-semibold whitespace-nowrap">
            <GraduationCap className="w-4 h-4 text-primary mr-1.5 shrink-0" />
            3AS - {profile.branch} (BAC 2025)
          </div>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          <div className="hidden lg:flex items-center px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-semibold gap-1.5 whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-secondary animate-pulse" />
            AI Tutor Online
          </div>

          <div className="hidden sm:flex items-center rounded-lg bg-surface-container-low p-0.5 text-xs text-on-surface-variant">
            {(
              [
                { id: 'ar', label: 'العربية' },
                { id: 'fr', label: 'FR' },
                { id: 'en', label: 'EN' },
              ] as const
            ).map((lang) => (
              <button
                key={lang.id}
                type="button"
                onClick={() => onChangeLang(lang.id)}
                className={`px-2 py-1 rounded transition-colors cursor-pointer whitespace-nowrap ${
                  uiLang === lang.id
                    ? 'bg-surface-container-lowest text-on-surface font-bold shadow-xs'
                    : 'hover:text-on-surface'
                }`}
              >
                {lang.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onAskAi}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all shadow-[0_2px_8px_rgba(36,89,211,0.2)] cursor-pointer whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Ask AI
          </button>

          <button
            type="button"
            onClick={() => onNavigate('profile-settings')}
            className="flex items-center gap-2 pl-2 cursor-pointer group"
          >
            <div className="hidden md:flex flex-col items-end">
              <span className="text-xs font-bold text-on-surface leading-tight group-hover:text-primary transition-colors">
                {profile.shortName}
              </span>
              <span className="text-[10px] text-secondary font-semibold font-code-formula">
                {profile.creditsDzd.toLocaleString('en-US')} DZD Credits
              </span>
            </div>
            <img
              alt={profile.fullName}
              src={STUDENT_AVATAR_URL}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-full object-cover ring-2 ring-surface-container shrink-0"
            />
          </button>
        </div>
      </div>
    </header>
  );
};
