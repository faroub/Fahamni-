import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Compass,
  FunctionSquare,
  Loader2,
  PlayCircle,
  RefreshCw,
  Sparkles,
  Target,
} from 'lucide-react';
import { apiFetch, parseApiJson } from '../lib/api';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { MathText } from './MathText';

interface StudyCompanionRecommendation {
  subjectName: string;
  arabicSubject: string;
  subTopicTitle: string;
  arabicSubTopic: string;
  priorityReason: string;
  studyActionPlan: string;
  keyFormulaOrConcept: string;
  estimatedMinutes: number;
  priorityBadgeLabel: string;
  tutorPrompt: string;
}

interface StudyCompanionTelemetrySummary {
  trackedSubjectsCount: number;
  lowestMasterySubject: string | null;
  lowestMasteryPercent: number | null;
  recentQuizCount: number;
  avgAccuracyPercent: number | null;
  weakTagsDetected: string[];
}

interface StudyCompanionResponse {
  recommendation: StudyCompanionRecommendation;
  telemetrySummary: StudyCompanionTelemetrySummary;
  generatedAt: string;
  fromCache: boolean;
}

interface StudyCompanionWidgetProps {
  refreshSignal?: string;
  aiConfigured?: boolean;
  waitingForConfig?: boolean;
  onAskTutorTopic: (prompt: string, subject: string) => void;
  onStartPractice: () => void;
}

export const StudyCompanionWidget: React.FC<StudyCompanionWidgetProps> = ({
  refreshSignal,
  aiConfigured,
  waitingForConfig = false,
  onAskTutorTopic,
  onStartPractice,
}) => {
  const [data, setData] = useState<StudyCompanionResponse | null>(null);
  const [loading, setLoading] = useState(aiConfigured !== false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(
    aiConfigured === false
      ? 'AI Study Companion is currently unavailable. Please configure your Gemini API key in Settings > Secrets.'
      : null
  );
  const hasDataRef = useRef(false);
  const inFlightRef = useRef(false);
  const serviceUnavailableRef = useRef(aiConfigured === false);
  const lastLoadedSignalRef = useRef<string | undefined>(undefined);

  const loadRecommendation = useCallback(async (forceRefresh = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;

    if (forceRefresh) {
      serviceUnavailableRef.current = false;
      setRefreshing(true);
    } else if (!hasDataRef.current) {
      setLoading(true);
    }
    setError(null);

    try {
      const endpoint = forceRefresh
        ? '/api/dashboard/study-companion?refresh=1'
        : '/api/dashboard/study-companion';
      const res = await apiFetch(endpoint);
      const { data: json, errorMessage, code } = await parseApiJson<StudyCompanionResponse>(
        res,
        'Unable to generate Study Companion recommendation.'
      );
      if (errorMessage || !json) {
        if (
          res.status === 503 ||
          code === 'AI_SERVICE_UNAVAILABLE' ||
          code === 'SERVICE_UNAVAILABLE'
        ) {
          serviceUnavailableRef.current = true;
        }
        throw new Error(errorMessage || 'Unable to generate Study Companion recommendation.');
      }
      serviceUnavailableRef.current = false;
      hasDataRef.current = true;
      setData(json);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reach Study Companion right now.'
      );
    } finally {
      inFlightRef.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (waitingForConfig) {
      return;
    }

    if (aiConfigured === false) {
      serviceUnavailableRef.current = true;
      setLoading(false);
      setError(
        'AI Study Companion is currently unavailable. Please check your Gemini API key in Settings > Secrets.'
      );
      return;
    }

    // Load once when config is ready (or standalone); only re-fetch on subsequent refreshSignal changes if we previously succeeded
    if (lastLoadedSignalRef.current === undefined) {
      lastLoadedSignalRef.current = refreshSignal ?? '';
      void loadRecommendation(false);
      return;
    }
    if (
      refreshSignal &&
      refreshSignal !== lastLoadedSignalRef.current &&
      !serviceUnavailableRef.current &&
      hasDataRef.current
    ) {
      lastLoadedSignalRef.current = refreshSignal;
      void loadRecommendation(false);
    }
  }, [refreshSignal, aiConfigured, waitingForConfig, loadRecommendation]);

  useEffect(() => {
    const unsubscribe = subscribeStudyProgressUpdated((detail) => {
      if (
        (detail.source === 'exercise' || detail.source === 'mock_exam') &&
        !serviceUnavailableRef.current &&
        aiConfigured !== false
      ) {
        void loadRecommendation(false);
      }
    });
    return unsubscribe;
  }, [aiConfigured, loadRecommendation]);

  const rec = data?.recommendation;
  const telemetry = data?.telemetrySummary;

  return (
    <section
      aria-label="Study Companion"
      className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center shrink-0">
            <Compass className="w-5 h-5" />
          </div>
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-bold text-on-surface tracking-tight">
                Study Companion
              </h2>
              <span className="text-xs font-bold text-primary font-arabic">
                رفيق المراجعة الذكي
              </span>
            </div>
            <p className="text-xs text-on-surface-variant">
              One high-priority sub-topic pinpointed from your quiz history and mastery gaps
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadRecommendation(true)}
          disabled={loading || refreshing}
          className="px-3 py-1.5 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-primary ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Analyzing...' : 'Refresh Focus'}</span>
        </button>
      </div>

      {loading && !rec ? (
        <div className="rounded-xl bg-surface-container-low p-6 flex items-center gap-3 text-xs text-on-surface-variant">
          <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" />
          <span>Analyzing your student progress &amp; quiz history with FAHAMNI AI...</span>
        </div>
      ) : error && !rec ? (
        <div
          role="alert"
          className="rounded-xl bg-error-container/60 text-on-error-container p-4 flex items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadRecommendation(true)}
            className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface font-bold hover:bg-surface-container transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      ) : rec ? (
        <>
          <div className="rounded-xl bg-surface-container-low p-5 flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold uppercase tracking-wider text-primary">
                  {rec.subjectName}
                </span>
                {rec.arabicSubject && (
                  <>
                    <span aria-hidden="true" className="text-on-surface-variant">·</span>
                    <span className="font-arabic font-bold text-on-surface-variant">
                      {rec.arabicSubject}
                    </span>
                  </>
                )}
                <span aria-hidden="true" className="text-on-surface-variant">·</span>
                <span className="font-semibold text-secondary">
                  {rec.priorityBadgeLabel}
                </span>
              </div>
              <span className="font-code-formula tabular-nums text-xs font-bold text-on-surface-variant whitespace-nowrap">
                ~{rec.estimatedMinutes} min focus
              </span>
            </div>

            <div className="flex flex-col gap-1">
              <h3 className="text-base sm:text-lg font-bold text-on-surface leading-snug">
                {rec.subTopicTitle}
              </h3>
              {rec.arabicSubTopic && (
                <span className="text-xs font-arabic font-semibold text-primary">
                  {rec.arabicSubTopic}
                </span>
              )}
            </div>

            <p className="text-xs sm:text-sm text-on-surface-variant leading-relaxed">
              {rec.priorityReason}
            </p>

            {rec.keyFormulaOrConcept && (
              <div className="p-3 rounded-lg bg-surface-container-lowest flex items-center gap-2.5 text-xs text-on-surface overflow-x-auto">
                <FunctionSquare className="w-4 h-4 text-primary shrink-0" />
                <div className="min-w-0">
                  <MathText text={rec.keyFormulaOrConcept} />
                </div>
              </div>
            )}

            <div className="flex items-start gap-2 pt-1 text-xs text-on-surface">
              <Target className="w-4 h-4 text-secondary shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                <strong className="font-semibold">Next Step:</strong> {rec.studyActionPlan}
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="text-[11px] text-on-surface-variant font-code-formula tabular-nums flex flex-wrap items-center gap-2">
              <span>
                {telemetry?.trackedSubjectsCount ?? 0} tracked subject
                {(telemetry?.trackedSubjectsCount ?? 0) === 1 ? '' : 's'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {telemetry?.recentQuizCount ?? 0} quiz attempt
                {(telemetry?.recentQuizCount ?? 0) === 1 ? '' : 's'}
              </span>
              {telemetry?.avgAccuracyPercent !== null &&
                telemetry?.avgAccuracyPercent !== undefined && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{telemetry.avgAccuracyPercent}% avg accuracy</span>
                  </>
                )}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
              <button
                type="button"
                onClick={onStartPractice}
                className="px-3.5 py-2 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <PlayCircle className="w-3.5 h-3.5 text-primary" />
                <span>Practice Drills</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onAskTutorTopic(
                    rec.tutorPrompt ||
                      `Explique-moi le sous-thème "${rec.subTopicTitle}" en ${rec.subjectName} étape par étape avec un exercice corrigé.`,
                    rec.subjectName
                  )
                }
                className="px-4 py-2 rounded-lg bg-primary-container hover:bg-primary text-on-primary text-xs font-semibold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Focus with AI Tutor</span>
                <ArrowRight className="w-3.5 h-3.5 rtl:rotate-180" />
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
};
