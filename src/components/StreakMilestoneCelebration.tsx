import React from 'react';
import { t as translate } from '../lib/i18n';
import type { UiLang } from '../types';
import { Award, Flame, Sparkles, Trophy, X } from 'lucide-react';

export interface StreakMilestone {
  days: number;
  title: string;
  arabicTitle: string;
  subtitle: string;
}

export const STREAK_MILESTONES: StreakMilestone[] = [
  {
    days: 1,
    title: 'First Spark Ignited',
    arabicTitle: 'البداية القوية',
    subtitle: 'Your daily study habit is officially underway.',
  },
  {
    days: 3,
    title: '3-Day Momentum',
    arabicTitle: 'انطلاقة 3 أيام متواصلة',
    subtitle: 'Three consecutive days of focused Algerian exam prep.',
  },
  {
    days: 7,
    title: 'Full Week Champion',
    arabicTitle: 'بطل الأسبوع المتواصل',
    subtitle: '7 straight days—Ebbinghaus retention is locking in!',
  },
  {
    days: 14,
    title: 'Two-Week Discipline',
    arabicTitle: 'انضباط أسبوعين متتاليين',
    subtitle: 'Elite study consistency on track for Mention Très Bien.',
  },
  {
    days: 30,
    title: '30-Day Scholar',
    arabicTitle: 'إنجاز شهر كامل من التفوق',
    subtitle: 'A full month of uninterrupted revision mastery.',
  },
  {
    days: 60,
    title: 'ONEC Legend',
    arabicTitle: 'أسطورة المراجعة المستمرة',
    subtitle: '60 days of relentless preparation across your syllabus.',
  },
  {
    days: 100,
    title: '100-Day Centurion',
    arabicTitle: 'مئوية التميز الأكاديمي',
    subtitle: 'Unstoppable dedication—100 consecutive study days!',
  },
];

export function getStreakMilestoneState(streakDays: number) {
  let reached: StreakMilestone | null = null;
  let next: StreakMilestone | null = null;

  for (const m of STREAK_MILESTONES) {
    if (streakDays >= m.days) {
      reached = m;
    } else if (!next) {
      next = m;
    }
  }

  const prevTarget = reached?.days ?? 0;
  const nextTarget = next?.days ?? Math.max(streakDays, 100);
  const progressToNextPct = next
    ? Math.min(100, Math.max(0, Math.round(((streakDays - prevTarget) / Math.max(1, nextTarget - prevTarget)) * 100)))
    : 100;

  return { reached, next, progressToNextPct };
}

const SPARK_PARTICLES = [
  { tx: '-68px', ty: '-44px', rot: '-120deg', delay: '0ms', color: 'bg-tertiary-fixed-dim', size: 'w-2 h-2 rounded-full' },
  { tx: '-42px', ty: '-62px', rot: '85deg', delay: '60ms', color: 'bg-secondary-fixed', size: 'w-2.5 h-1.5 rounded-sm' },
  { tx: '-14px', ty: '-70px', rot: '-65deg', delay: '110ms', color: 'bg-primary-fixed', size: 'w-2 h-2 rounded-full' },
  { tx: '22px', ty: '-66px', rot: '140deg', delay: '40ms', color: 'bg-tertiary-fixed', size: 'w-2 h-1.5 rounded-sm' },
  { tx: '54px', ty: '-52px', rot: '110deg', delay: '90ms', color: 'bg-secondary-fixed-dim', size: 'w-2 h-2 rounded-full' },
  { tx: '76px', ty: '-22px', rot: '-150deg', delay: '130ms', color: 'bg-tertiary-fixed-dim', size: 'w-2.5 h-1.5 rounded-sm' },
  { tx: '-74px', ty: '14px', rot: '95deg', delay: '80ms', color: 'bg-secondary-fixed', size: 'w-1.5 h-1.5 rounded-full' },
  { tx: '64px', ty: '24px', rot: '-90deg', delay: '150ms', color: 'bg-primary-fixed-dim', size: 'w-2 h-2 rounded-full' },
  { tx: '38px', ty: '-36px', rot: '180deg', delay: '20ms', color: 'bg-on-primary', size: 'w-1.5 h-1.5 rounded-full' },
  { tx: '-34px', ty: '-30px', rot: '-160deg', delay: '100ms', color: 'bg-tertiary-fixed-dim', size: 'w-2 h-2 rounded-full' },
];

interface StreakMilestoneCelebrationProps {
  milestone: StreakMilestone;
  streakDays: number;
  onDismiss: () => void;
  uiLang?: UiLang;
}

export const StreakMilestoneCelebration: React.FC<StreakMilestoneCelebrationProps> = ({
  milestone,
  streakDays,
  onDismiss,
  uiLang = 'ar',
}) => {
  return (
    <div
      role="status"
      aria-live="polite"
      className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-primary via-primary-container to-secondary text-on-primary p-4 sm:p-5 shadow-lg animate-streak-banner"
    >
      {/* Subtle diagonal light shimmer */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-on-primary/15 to-transparent -skew-x-12 animate-streak-shimmer"
      />

      <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          {/* Animated Medallion + Burst Particles */}
          <div className="relative flex items-center justify-center w-14 h-14 shrink-0">
            <span
              aria-hidden="true"
              className="absolute inset-0 rounded-full bg-tertiary-fixed-dim/40 animate-streak-ring"
            />
            <span
              aria-hidden="true"
              className="absolute inset-1 rounded-full bg-secondary-fixed/30 animate-streak-ring"
              style={{ animationDelay: '350ms' }}
            />

            {/* Radial Celebration Particles */}
            {SPARK_PARTICLES.map((p, idx) => (
              <span
                key={idx}
                aria-hidden="true"
                className={`pointer-events-none absolute ${p.color} ${p.size} animate-streak-particle`}
                style={
                  {
                    '--tx': p.tx,
                    '--ty': p.ty,
                    '--rot': p.rot,
                    animationDelay: p.delay,
                  } as React.CSSProperties
                }
              />
            ))}

            <div className="relative z-10 w-12 h-12 rounded-2xl bg-tertiary-fixed text-on-tertiary-fixed shadow-md flex items-center justify-center animate-streak-flame">
              {milestone.days >= 7 ? (
                <Trophy className="w-6 h-6" />
              ) : (
                <Flame className="w-6 h-6 fill-current" />
              )}
            </div>
          </div>

          <div className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-on-primary/20 text-on-primary text-[10px] font-bold uppercase tracking-wider">
                <Sparkles className="w-3 h-3" />
                Study Streak Milestone Reached
              </span>
              <span className="font-code-formula text-xs font-bold text-secondary-fixed">
                {streakDays} {streakDays === 1 ? 'Day' : 'Days'}
              </span>
            </div>

            <h3 className="text-sm sm:text-base font-extrabold text-on-primary flex flex-wrap items-center gap-2">
              <span>{milestone.title}</span>
              <span className="text-tertiary-fixed font-arabic font-bold text-sm" dir="rtl">
                • {milestone.arabicTitle}
              </span>
            </h3>
            <p className="text-xs text-on-primary-container leading-snug">{milestone.subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
          <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-on-primary/15 text-on-primary font-code-formula text-xs font-bold">
            <Award className="w-3.5 h-3.5 text-tertiary-fixed" />
            <span>{milestone.days}d Badge</span>
          </span>
          <button
            type="button"
            onClick={onDismiss}
            aria-label={translate(uiLang, 'components.streakmilestonecelebration.text.dismiss')}
            className="p-2 rounded-xl bg-on-primary/15 hover:bg-on-primary/25 text-on-primary transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Auto-dismiss drain bar */}
      <div
        aria-hidden="true"
        className="absolute bottom-0 inset-x-0 h-1 bg-on-primary/15 overflow-hidden"
      >
        <div className="h-full w-full bg-secondary-fixed animate-streak-drain" />
      </div>
    </div>
  );
};
