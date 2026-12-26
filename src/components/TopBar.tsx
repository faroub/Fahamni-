import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CheckCheck, Clock, GraduationCap, Menu, RefreshCw, Search, Sparkles } from 'lucide-react';
import { PageId, StudentProfile, UiLang } from '../types';
import { EXAM_ARCHIVE_PAPERS, PRACTICE_QUESTIONS, STUDENT_AVATAR_URL } from '../data/curriculumData';
import { apiFetch, parseApiJson } from '../lib/api';
import { formatLocalizedDate } from '../lib/i18n';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';

interface TopBarProps {
  uiLang: UiLang;
  onChangeLang: (lang: UiLang) => void;
  onNavigate: (page: PageId) => void;
  onSelectPaper?: (paperId: string) => void;
  onAskAi: () => void;
  onToggleMobileMenu: () => void;
  profile: StudentProfile;
}

interface NotificationRow {
  id: number;
  category: string;
  title: string;
  body: string;
  isRead: boolean;
  linkPage: string;
  createdAt: string;
}

interface PeakWindowInsight {
  windowStartHour: number;
  windowEndHour: number;
  windowLabel: string;
  source: 'LEARNED_HISTORY' | 'DEFAULT_BASELINE';
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  totalEventsAnalyzed: number;
  activeDaysAnalyzed: number;
  isWithinTriggerWindow: boolean;
  nextWindowCountdownLabel: string;
  remindersEnabled: boolean;
  nudgeSentToday: boolean;
  goalReachedToday: boolean;
  progressPercentToday: number;
}

interface LiveExamSearchHit {
  slug: string;
  program: string;
  year: number;
  subject: string;
  branch: string;
  coeff: number;
}

const VALID_PAGES = new Set<PageId>([
  'dashboard',
  'ai-tutor',
  'exam-archive',
  'pdf-viewer',
  'practice-center',
  'active-exam',
  'my-learning',
  'my-progress',
  'achievements',
  'profile-settings',
  'admin-dashboard',
]);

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
  const [liveExamHits, setLiveExamHits] = useState<LiveExamSearchHit[] | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [peakInsight, setPeakInsight] = useState<PeakWindowInsight | null>(null);
  const [syncingSmart, setSyncingSmart] = useState(false);

  const blurTimerRef = useRef<number | null>(null);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);
  const notifTriggerRef = useRef<HTMLButtonElement | null>(null);
  const notifPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!notifOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        notifContainerRef.current &&
        !notifContainerRef.current.contains(event.target as Node)
      ) {
        setNotifOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [notifOpen]);

  /*
   * Move focus into the notification panel when it opens and return it to the
   * bell when it closes, so the panel is operable with the keyboard alone
   * (WCAG 2.4.3 Focus Order, 2.4.7 Focus Visible).
   */
  useEffect(() => {
    if (notifOpen) {
      notifPanelRef.current?.focus({ preventScroll: true });
      return;
    }
    notifTriggerRef.current?.focus({ preventScroll: true });
  }, [notifOpen]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setLiveExamHits(null);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch(
          `/api/exams?q=${encodeURIComponent(trimmed)}&limit=4`,
          { signal: controller.signal }
        );
        const { data, errorMessage } = await parseApiJson<{ exams?: LiveExamSearchHit[] }>(res);
        if (!controller.signal.aborted && !errorMessage && Array.isArray(data?.exams)) {
          setLiveExamHits(data.exams);
        }
      } catch {
        if (!controller.signal.aborted) {
          setLiveExamHits(null);
        }
      }
    }, 200);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  const loadNotifications = useCallback(async () => {
    try {
      const tzOffsetMinutes = -new Date().getTimezoneOffset();
      const res = await apiFetch(`/api/notifications?tzOffsetMinutes=${encodeURIComponent(String(tzOffsetMinutes))}`);
      const { data, errorMessage } = await parseApiJson<{
        notifications?: NotificationRow[];
        unreadCount?: number;
        peakWindowInsight?: PeakWindowInsight;
      }>(res);
      if (errorMessage || !data) return;
      setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
      setUnreadCount(typeof data.unreadCount === 'number' ? data.unreadCount : 0);
      if (data.peakWindowInsight) {
        setPeakInsight(data.peakWindowInsight);
      }
      setNotifError(null);
    } catch {
      // Non-blocking notification fetch
    }
  }, []);

  const handleEvaluateSmartReminders = useCallback(async () => {
    setSyncingSmart(true);
    setNotifError(null);
    try {
      const tzOffsetMinutes = -new Date().getTimezoneOffset();
      const res = await apiFetch('/api/notifications/evaluate-smart', {
        method: 'POST',
        body: JSON.stringify({ tzOffsetMinutes }),
      });
      const { data, errorMessage } = await parseApiJson<{
        notifications?: NotificationRow[];
        unreadCount?: number;
        insight?: PeakWindowInsight;
      }>(
        res,
        uiLang === 'ar'
          ? 'تعذر تحديث التذكيرات.'
          : uiLang === 'fr'
            ? 'Impossible de vérifier les rappels.'
            : 'Unable to evaluate reminders.'
      );
      if (errorMessage || !data) {
        setNotifError(errorMessage);
        return;
      }
      if (Array.isArray(data.notifications)) {
        setNotifications(data.notifications);
      }
      if (typeof data.unreadCount === 'number') {
        setUnreadCount(data.unreadCount);
      }
      if (data.insight) {
        setPeakInsight(data.insight);
      }
    } catch {
      setNotifError(
        uiLang === 'ar'
          ? 'تعذر تحديث التذكيرات.'
          : uiLang === 'fr'
            ? 'Impossible de vérifier les rappels.'
            : 'Unable to evaluate reminders.'
      );
    } finally {
      setSyncingSmart(false);
    }
  }, [uiLang]);

  useEffect(() => {
    void loadNotifications();

    const unsubscribe = subscribeStudyProgressUpdated(() => {
      void loadNotifications();
    });

    const handleFocus = () => {
      void loadNotifications();
    };
    window.addEventListener('focus', handleFocus);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadNotifications();
      }
    }, 3 * 60 * 1000);

    return () => {
      unsubscribe();
      window.removeEventListener('focus', handleFocus);
      window.clearInterval(intervalId);
    };
  }, [loadNotifications]);

  const handleOpenNotification = async (n: NotificationRow) => {
    setNotifOpen(false);
    setNotifError(null);
    if (!n.isRead) {
      const prevNotifications = notifications;
      const prevUnread = unreadCount;
      setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, isRead: true } : x)));
      setUnreadCount((c) => Math.max(0, c - 1));
      try {
        const res = await apiFetch(`/api/notifications/${n.id}/read`, { method: 'POST' });
        if (!res.ok) {
          setNotifications(prevNotifications);
          setUnreadCount(prevUnread);
        }
      } catch {
        setNotifications(prevNotifications);
        setUnreadCount(prevUnread);
      }
    }
    if (VALID_PAGES.has(n.linkPage as PageId)) {
      onNavigate(n.linkPage as PageId);
    }
  };

  const handleMarkAllRead = async () => {
    const prevNotifications = notifications;
    const prevUnread = unreadCount;
    setNotifError(null);
    setNotifications((prev) => prev.map((x) => ({ ...x, isRead: true })));
    setUnreadCount(0);
    try {
      const res = await apiFetch('/api/notifications/read-all', { method: 'POST' });
      if (!res.ok) {
        setNotifications(prevNotifications);
        setUnreadCount(prevUnread);
        setNotifError(
          uiLang === 'ar'
            ? 'تعذر تحديث حالة الإشعارات.'
            : uiLang === 'fr'
              ? 'Impossible de marquer les notifications comme lues.'
              : 'Unable to mark notifications as read.'
        );
      }
    } catch {
      setNotifications(prevNotifications);
      setUnreadCount(prevUnread);
      setNotifError(
        uiLang === 'ar'
          ? 'تعذر تحديث حالة الإشعارات.'
          : uiLang === 'fr'
            ? 'Impossible de marquer les notifications comme lues.'
            : 'Unable to mark notifications as read.'
      );
    }
  };

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];

    const paperMatches =
      liveExamHits && liveExamHits.length > 0
        ? liveExamHits.map((p) => ({
            id: p.slug,
            title: `${p.program} ${p.year} · ${p.subject}`,
            meta: `${p.branch} · Coeff ${p.coeff}`,
            action: () => {
              if (onSelectPaper) onSelectPaper(p.slug);
              onNavigate('pdf-viewer');
            },
          }))
        : EXAM_ARCHIVE_PAPERS.filter(
            (p) =>
              p.subject.toLowerCase().includes(q) ||
              String(p.year).includes(q) ||
              p.topics.some((t) => t.toLowerCase().includes(q))
          ).map((p) => ({
            id: p.id,
            title: `${p.program} ${p.year} · ${p.subject}`,
            meta: `${p.branch} · Coeff ${p.coeff}`,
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
  }, [query, liveExamHits, onNavigate, onSelectPaper]);

  const avatarSrc = profile.avatarUrl || STUDENT_AVATAR_URL;
  const academicLabel = `${profile.academicYear || profile.educationLevel || '3AS'} · ${profile.branch}`;

  return (
    <header className="fixed top-0 start-0 lg:start-72 end-0 h-16 bg-surface-container-lowest/90 backdrop-blur-xl shadow-[0_1px_8px_rgba(2,25,67,0.04)] z-40">
      <div className="h-16 w-full px-4 lg:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1 max-w-xl">
          <button
            type="button"
            onClick={onToggleMobileMenu}
            className="lg:hidden p-2 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container cursor-pointer"
            aria-label={uiLang === 'ar' ? 'فتح قائمة التنقل' : uiLang === 'fr' ? 'Ouvrir le menu' : 'Open navigation menu'}
          >
            <Menu className="w-5 h-5" aria-hidden="true" />
          </button>

          <div className="relative w-full">
            <Search className="w-4 h-4 text-on-surface-variant absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
            <input
              type="search"
              role="combobox"
              value={query}
              aria-expanded={searchFocused && query.trim().length > 0}
              aria-controls="topbar-search-results"
              aria-autocomplete="list"
              aria-label={
                uiLang === 'ar'
                  ? 'البحث في المواضيع والمواد'
                  : uiLang === 'fr'
                    ? 'Rechercher examens, matières et formules'
                    : 'Search exams, subjects, and formulas'
              }
              onFocus={() => {
                if (blurTimerRef.current !== null) {
                  window.clearTimeout(blurTimerRef.current);
                  blurTimerRef.current = null;
                }
                setSearchFocused(true);
              }}
              onBlur={() => {
                blurTimerRef.current = window.setTimeout(() => {
                  setSearchFocused(false);
                  blurTimerRef.current = null;
                }, 180);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearchFocused(false);
                }
              }}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                uiLang === 'ar'
                  ? 'ابحث عن المواضيع، المواد، القوانين...'
                  : uiLang === 'fr'
                    ? 'Rechercher examens, matières, formules...'
                    : 'Search exams, subjects, formulas...'
              }
              className="w-full h-10 ps-9 pe-4 rounded-lg bg-surface-container-low text-on-surface text-sm placeholder:text-on-surface-variant focus:outline-none focus:bg-surface-container-lowest focus:ring-2 focus:ring-primary/20 transition-all"
            />
            {searchFocused && query.trim().length > 0 && (
              <div
                id="topbar-search-results"
                className="absolute start-0 end-0 top-12 bg-surface-container-lowest rounded-xl shadow-xl border border-outline-variant/40 p-2 z-50"
              >
                {searchResults.length > 0 ? (
                  <div className="flex flex-col gap-1" role="listbox" aria-label="Résultats de recherche">
                    {searchResults.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        role="option"
                        aria-selected={false}
                        onMouseDown={(e) => {
                          // Keep the caret in the search field so the popup is
                          // not dismissed before the click is delivered.
                          e.preventDefault();
                        }}
                        onClick={() => {
                          r.action();
                          setQuery('');
                          setSearchFocused(false);
                        }}
                        className="w-full text-start px-3 py-2 rounded-lg hover:bg-surface-container-low transition-colors flex flex-col cursor-pointer"
                      >
                        <span className="text-xs font-bold text-on-surface">{r.title}</span>
                        <span className="text-[11px] text-on-surface-variant">{r.meta}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="px-3 py-2.5 text-xs text-on-surface-variant flex items-center justify-between gap-2">
                    <span>
                      {uiLang === 'ar'
                        ? `لا توجد نتائج مباشرة لـ "${query}"`
                        : uiLang === 'fr'
                          ? `Aucun résultat direct pour « ${query} »`
                          : `No direct match for "${query}"`}
                    </span>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                      }}
                      onClick={() => {
                        onAskAi();
                        setQuery('');
                        setSearchFocused(false);
                      }}
                      className="text-primary font-bold hover:underline whitespace-nowrap cursor-pointer"
                    >
                      {uiLang === 'ar' ? 'اسأل فهمني AI' : uiLang === 'fr' ? 'Demander à l’IA' : 'Ask FAHAMNI AI'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="hidden xl:flex items-center gap-1.5 shrink-0 text-xs font-semibold text-on-surface whitespace-nowrap">
            <GraduationCap className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
            <span className="truncate max-w-[220px]">{academicLabel}</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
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
                aria-pressed={uiLang === lang.id}
                lang={lang.id}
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

          {/* Live Notifications Bell */}
          <div className="relative" ref={notifContainerRef}>
            <button
              type="button"
              ref={notifTriggerRef}
              aria-expanded={notifOpen}
              aria-haspopup="dialog"
              aria-controls="notifications-panel"
              onClick={() => {
                setNotifOpen((o) => !o);
                if (!notifOpen) void loadNotifications();
              }}
              className="relative p-2 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container transition-colors cursor-pointer"
              aria-label={
                unreadCount > 0
                  ? uiLang === 'ar'
                    ? `الإشعارات، ${unreadCount} غير مقروء`
                    : uiLang === 'fr'
                      ? `Notifications, ${unreadCount} non lues`
                      : `Notifications, ${unreadCount} unread`
                  : uiLang === 'ar'
                    ? 'الإشعارات'
                    : uiLang === 'fr'
                      ? 'Notifications'
                      : 'Notifications'
              }
            >
              <Bell className="w-4 h-4" aria-hidden="true" />
              {unreadCount > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute -top-1 -end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-error text-on-error font-code-formula text-[10px] font-bold flex items-center justify-center"
                >
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div
                id="notifications-panel"
                ref={notifPanelRef}
                role="dialog"
                tabIndex={-1}
                aria-labelledby="notifications-panel-title"
                className="absolute end-0 top-12 w-80 sm:w-96 bg-surface-container-lowest rounded-2xl shadow-2xl border border-outline-variant/40 z-50 overflow-hidden focus:outline-none"
              >
                <div className="px-4 py-3 bg-surface-container-low flex items-center justify-between border-b border-surface-container">
                  <div className="flex items-center gap-2">
                    <h2 id="notifications-panel-title" className="text-xs font-bold text-on-surface">
                      {uiLang === 'ar' ? 'الإشعارات' : uiLang === 'fr' ? 'Notifications' : 'Notifications'}
                    </h2>
                    {unreadCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="px-1.5 py-0.5 rounded-full bg-primary-fixed text-primary font-code-formula text-[10px] font-bold"
                      >
                        {unreadCount}
                      </span>
                    )}
                  </div>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleMarkAllRead()}
                      className="text-[11px] font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {uiLang === 'ar'
                          ? 'تحديد الكل كمقروء'
                          : uiLang === 'fr'
                            ? 'Tout marquer lu'
                            : 'Mark all read'}
                      </span>
                    </button>
                  )}
                </div>

                {notifError && (
                  <div
                    role="alert"
                    className="px-4 py-2 bg-error-container text-on-error-container text-[11px] font-medium"
                  >
                    {notifError}
                  </div>
                )}

                {peakInsight && (
                  <div className="px-4 py-2.5 bg-surface-container-low/50 border-b border-surface-container flex items-center justify-between gap-3">
                    <div className="min-w-0 flex flex-col gap-0.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-on-surface">
                        <Clock className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          {uiLang === 'ar'
                            ? 'ذروة المذاكرة'
                            : uiLang === 'fr'
                              ? 'Créneau optimal'
                              : 'Peak Study Window'}
                        </span>
                        <span className="font-code-formula tabular-nums font-bold text-primary whitespace-nowrap">
                          {peakInsight.windowLabel}
                        </span>
                      </div>
                      <span className="text-[10px] text-on-surface-variant truncate">
                        {peakInsight.goalReachedToday
                          ? uiLang === 'ar'
                            ? 'تم بلوغ هدف اليوم'
                            : uiLang === 'fr'
                              ? 'Objectif du jour atteint'
                              : 'Daily goal met today'
                          : peakInsight.nudgeSentToday
                            ? uiLang === 'ar'
                              ? 'تم إرسال تذكير اليوم'
                              : uiLang === 'fr'
                                ? 'Rappel envoyé aujourd’hui'
                                : 'Reminder sent today'
                            : `${
                                peakInsight.source === 'LEARNED_HISTORY'
                                  ? uiLang === 'ar'
                                    ? `حسب ${peakInsight.totalEventsAnalyzed} نشاطاً`
                                    : uiLang === 'fr'
                                      ? `Basé sur ${peakInsight.totalEventsAnalyzed} activités`
                                      : `Learned from ${peakInsight.totalEventsAnalyzed} sessions`
                                  : uiLang === 'ar'
                                    ? 'المعدل الافتراضي المسائي'
                                    : uiLang === 'fr'
                                      ? 'Référence du soir'
                                      : 'Evening baseline'
                              } · ${peakInsight.nextWindowCountdownLabel}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleEvaluateSmartReminders()}
                      disabled={syncingSmart}
                      aria-label={
                        uiLang === 'ar'
                          ? 'تحقق من التذكير الذكي الآن'
                          : uiLang === 'fr'
                            ? 'Vérifier les rappels intelligents'
                            : 'Check smart reminders'
                      }
                      title={
                        uiLang === 'ar'
                          ? 'تحقق من التذكير الذكي الآن'
                          : uiLang === 'fr'
                            ? 'Vérifier les rappels intelligents'
                            : 'Check smart reminders'
                      }
                      className="p-1.5 rounded-lg text-on-surface-variant hover:text-primary hover:bg-surface-container transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingSmart ? 'animate-spin text-primary' : ''}`} />
                    </button>
                  </div>
                )}

                <div className="max-h-80 overflow-y-auto divide-y divide-surface-container">
                  {notifications.length === 0 ? (
                    <div className="p-6 text-center text-xs text-on-surface-variant">
                      {uiLang === 'ar'
                        ? 'لا توجد إشعارات حالياً.'
                        : uiLang === 'fr'
                          ? 'Aucune notification pour le moment.'
                          : 'No notifications yet.'}
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => void handleOpenNotification(n)}
                        className={`w-full text-start px-4 py-3 hover:bg-surface-container-low transition-colors flex flex-col gap-1 cursor-pointer ${
                          n.isRead ? 'opacity-75' : 'bg-primary-fixed/15'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase text-primary">
                            {n.category}
                          </span>
                          <span className="text-[10px] text-on-surface-variant">
                            {formatLocalizedDate(n.createdAt, uiLang, {
                              day: '2-digit',
                              month: 'short',
                            })}
                          </span>
                        </div>
                        <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                          {!n.isRead && <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />}
                          <span>{n.title}</span>
                        </span>
                        <span className="text-[11px] text-on-surface-variant line-clamp-2 leading-snug">
                          {n.body}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onAskAi}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all shadow-[0_2px_8px_rgba(36,89,211,0.2)] cursor-pointer whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'اسأل الذكاء' : uiLang === 'fr' ? 'Tuteur IA' : 'Ask AI'}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('profile-settings')}
            className="flex items-center gap-2 ps-1 cursor-pointer group shrink-0"
            aria-label={uiLang === 'ar' ? 'إعدادات الملف الشخصي' : uiLang === 'fr' ? 'Paramètres du profil' : 'Profile settings'}
          >
            <div className="hidden md:flex flex-col items-end">
              <span className="text-xs font-bold text-on-surface leading-tight group-hover:text-primary transition-colors whitespace-nowrap">
                {profile.shortName}
                {profile.role === 'ADMIN' ? ' · ADMIN' : ''}
              </span>
              <span className="text-[10px] text-secondary font-semibold font-code-formula whitespace-nowrap">
                {profile.creditsDzd.toLocaleString('en-US')} DZD
              </span>
            </div>
            <img
              alt={profile.fullName}
              src={avatarSrc}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-full object-cover ring-2 ring-surface-container shrink-0"
            />
          </button>
        </div>
      </div>
    </header>
  );
};
