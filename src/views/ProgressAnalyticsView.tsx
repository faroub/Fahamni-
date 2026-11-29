import React, { useState } from 'react';
import {
  Award,
  CheckCircle2,
  Download,
  Flame,
  GraduationCap,
  RefreshCw,
  Timer,
  TrendingUp,
  Trophy,
  Verified,
} from 'lucide-react';
import { COMPETENCY_MATRIX } from '../data/curriculumData';

interface ProgressAnalyticsViewProps {
  onNavigateToPractice: () => void;
}

const TIMEFRAME_DATA = {
  week: {
    label: 'Cette Semaine',
    hours: '28.5',
    hoursMeta: 'Average 4h 04m / jour • Rythme optimal',
    streak: '14',
    solved: '94',
    accuracy: '84.5%',
    predicted: '16.58',
    bars: [
      { day: 'Sam', ar: 'السبت', total: 3.8, mathPct: 50, physPct: 35, langPct: 15, heightPct: 58 },
      { day: 'Dim', ar: 'الأحد', total: 4.2, mathPct: 55, physPct: 25, langPct: 20, heightPct: 65 },
      { day: 'Lun', ar: 'الاثنين', total: 3.5, mathPct: 40, physPct: 40, langPct: 20, heightPct: 54 },
      { day: 'Mar', ar: 'الثلاثاء', total: 5.2, mathPct: 52, physPct: 32, langPct: 16, heightPct: 84 },
      { day: 'Mer', ar: 'الأربعاء', total: 4.0, mathPct: 45, physPct: 35, langPct: 20, heightPct: 62 },
      { day: 'Jeu', ar: 'الخميس', total: 4.6, mathPct: 50, physPct: 30, langPct: 20, heightPct: 72 },
      { day: 'Ven', ar: 'الجمعة', total: 3.2, mathPct: 38, physPct: 30, langPct: 32, heightPct: 48 },
    ],
  },
  month: {
    label: 'Ce Mois',
    hours: '82.0',
    hoursMeta: 'Average 2h 45m / jour • +11% vs Février',
    streak: '14',
    solved: '312',
    accuracy: '82.8%',
    predicted: '16.45',
    bars: [
      { day: 'Sam', ar: 'السبت', total: 4.1, mathPct: 48, physPct: 34, langPct: 18, heightPct: 64 },
      { day: 'Dim', ar: 'الأحد', total: 4.5, mathPct: 54, physPct: 28, langPct: 18, heightPct: 70 },
      { day: 'Lun', ar: 'الاثنين', total: 3.9, mathPct: 42, physPct: 38, langPct: 20, heightPct: 60 },
      { day: 'Mar', ar: 'الثلاثاء', total: 4.9, mathPct: 50, physPct: 32, langPct: 18, heightPct: 78 },
      { day: 'Mer', ar: 'الأربعاء', total: 4.3, mathPct: 46, physPct: 34, langPct: 20, heightPct: 68 },
      { day: 'Jeu', ar: 'الخميس', total: 4.8, mathPct: 52, physPct: 30, langPct: 18, heightPct: 76 },
      { day: 'Ven', ar: 'الجمعة', total: 3.6, mathPct: 40, physPct: 30, langPct: 30, heightPct: 55 },
    ],
  },
  term2: {
    label: 'Trimestre 2 (En Cours)',
    hours: '112.4',
    hoursMeta: 'Average 2h 30m / jour • Trimestre 2',
    streak: '14',
    solved: '490',
    accuracy: '81.6%',
    predicted: '16.30',
    bars: [
      { day: 'Sam', ar: 'السبت', total: 3.6, mathPct: 50, physPct: 32, langPct: 18, heightPct: 56 },
      { day: 'Dim', ar: 'الأحد', total: 4.0, mathPct: 52, physPct: 28, langPct: 20, heightPct: 62 },
      { day: 'Lun', ar: 'الاثنين', total: 3.8, mathPct: 44, physPct: 36, langPct: 20, heightPct: 58 },
      { day: 'Mar', ar: 'الثلاثاء', total: 5.0, mathPct: 54, physPct: 30, langPct: 16, heightPct: 80 },
      { day: 'Mer', ar: 'الأربعاء', total: 4.1, mathPct: 45, physPct: 35, langPct: 20, heightPct: 64 },
      { day: 'Jeu', ar: 'الخميس', total: 4.4, mathPct: 48, physPct: 32, langPct: 20, heightPct: 70 },
      { day: 'Ven', ar: 'الجمعة', total: 3.4, mathPct: 38, physPct: 32, langPct: 30, heightPct: 52 },
    ],
  },
  year: {
    label: 'Global Année 3AS',
    hours: '148.5',
    hoursMeta: 'Average 2h 25m / jour • Rythme optimal BAC',
    streak: '14',
    solved: '684',
    accuracy: '81.2%',
    predicted: '16.42',
    bars: [
      { day: 'Sam', ar: 'السبت', total: 3.8, mathPct: 50, physPct: 35, langPct: 15, heightPct: 55 },
      { day: 'Dim', ar: 'الأحد', total: 4.2, mathPct: 55, physPct: 25, langPct: 20, heightPct: 62 },
      { day: 'Lun', ar: 'الاثنين', total: 3.5, mathPct: 40, physPct: 40, langPct: 20, heightPct: 50 },
      { day: 'Mar', ar: 'الثلاثاء', total: 5.2, mathPct: 52, physPct: 33, langPct: 15, heightPct: 82 },
      { day: 'Mer', ar: 'الأربعاء', total: 4.0, mathPct: 46, physPct: 34, langPct: 20, heightPct: 60 },
      { day: 'Jeu', ar: 'الخميس', total: 4.5, mathPct: 50, physPct: 30, langPct: 20, heightPct: 70 },
      { day: 'Ven', ar: 'الجمعة', total: 3.3, mathPct: 38, physPct: 32, langPct: 30, heightPct: 48 },
    ],
  },
};

export const ProgressAnalyticsView: React.FC<ProgressAnalyticsViewProps> = ({
  onNavigateToPractice,
}) => {
  const [timeframe, setTimeframe] = useState<keyof typeof TIMEFRAME_DATA>('year');
  const [recalculatedAt, setRecalculatedAt] = useState('il y a 8 minutes');

  const currentData = TIMEFRAME_DATA[timeframe];

  const handleExportReport = () => {
    const lines = [
      'FAHAMNI — Bulletin Analytique Prédictif BAC 2025 (Format ONEC)',
      `Candidat: Amine Benali (ALG-3AS-8492) | Filière: Sciences Expérimentales`,
      `Période: ${currentData.label} | Moyenne BAC Prédite: ${currentData.predicted} / 20`,
      `Heures d'étude: ${currentData.hours} hrs | Exercices résolus: ${currentData.solved} (${currentData.accuracy})`,
      '',
      'Matière | Coeff | Maîtrise | Note Estimée | Point à renforcer',
      ...COMPETENCY_MATRIX.map(
        (m) => `${m.subject} | Coeff ${m.coeff} | ${m.mastery}% | ${m.grade}/20 | ${m.weakPoint}`
      ),
    ].join('\n');

    const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `FAHAMNI-Rapport-ONEC-BAC2025.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col w-full">
      {/* Header Zone */}
      <div className="px-6 lg:px-12 py-8 bg-surface-container-lowest shadow-sm">
        <div className="max-w-7xl mx-auto flex flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary-fixed text-on-primary-fixed text-xs uppercase tracking-wider font-bold">
                <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
                Session BAC 2025 • J-84
              </span>
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-semibold">
                <Verified className="w-3.5 h-3.5" />
                Algorithmic Confidence: 94.8%
              </span>
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-surface-container-high text-on-surface-variant text-xs font-semibold">
                <Award className="w-3.5 h-3.5 text-tertiary" />
                Objectif: Mention Très Bien (≥ 16.50/20)
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-on-surface-variant uppercase tracking-widest hidden sm:inline font-bold">
                ALGORITHMIC REVISION CORE
              </span>
              <span className="font-code-formula text-xs text-secondary font-bold">MODEL-ALGERIA-V3.4</span>
            </div>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="max-w-3xl">
              <p className="text-xs uppercase tracking-wider text-primary font-bold mb-1">
                Analytics &amp; Curricular Mastery Engine • BAC 2025 (Filière Sciences Expérimentales)
              </p>
              <h1 className="font-display-heading text-2xl sm:text-3xl font-extrabold text-on-surface tracking-tight flex flex-wrap items-center gap-3">
                <span>My Progress &amp; Algorithmic Analytics</span>
                <span className="text-primary font-bold text-xl sm:text-2xl font-arabic" dir="rtl">
                  تقدمي وإحصائياتي
                </span>
              </h1>
              <p className="text-sm text-on-surface-variant mt-2 leading-relaxed">
                Real-time tracking of Algerian syllabus mastery, study hours, problem accuracy, and predictive ministerial BAC scoring computed by Fahamni Autonomous Neural Engine.
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={handleExportReport}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container-high transition-all text-xs font-semibold shadow-xs cursor-pointer"
              >
                <Download className="w-4 h-4 text-primary" />
                <span>Exporter Rapport (Format ONEC)</span>
              </button>
              <button
                type="button"
                onClick={() => setRecalculatedAt('à l’instant (Synchronisé)')}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-primary-container text-on-primary hover:bg-primary transition-all text-xs font-semibold shadow-sm cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Recalculer Métriques</span>
              </button>
            </div>
          </div>

          {/* Timeframe Selector */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="inline-flex p-1 rounded-xl bg-surface-container-low shadow-inner overflow-x-auto max-w-full">
              {(
                [
                  { id: 'week', label: 'Cette Semaine' },
                  { id: 'month', label: 'Ce Mois' },
                  { id: 'term2', label: 'Trimestre 2 (En Cours)' },
                  { id: 'year', label: 'Global Année 3AS' },
                ] as const
              ).map((tf) => (
                <button
                  key={tf.id}
                  type="button"
                  onClick={() => setTimeframe(tf.id)}
                  className={`px-4 py-1.5 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                    timeframe === tf.id
                      ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>
            <div className="text-on-surface-variant text-xs font-medium">
              Dernière synchronisation neuronale : <strong className="text-secondary">{recalculatedAt}</strong>
            </div>
          </div>
        </div>
      </div>

      {/* Dashboard Canvas */}
      <div className="px-6 lg:px-12 py-8 max-w-7xl mx-auto w-full space-y-8">
        {/* 4 KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                Total AI Study Hours
              </span>
              <span className="p-2 rounded-xl bg-primary-fixed text-primary">
                <Timer className="w-4 h-4" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                  {currentData.hours}
                </span>
                <span className="text-xs text-on-surface-variant">hrs</span>
                <span className="text-[11px] font-bold text-secondary bg-secondary-container px-2 py-0.5 rounded-full ml-auto">
                  +14% vs Wilaya
                </span>
              </div>
              <div className="mt-3 w-full h-8 flex items-end gap-1">
                {[35, 55, 45, 78, 68, 92, 82].map((h, i) => (
                  <span
                    key={i}
                    style={{ height: `${h}%` }}
                    className={`w-full rounded-t ${i >= 4 ? 'bg-primary-container' : 'bg-primary-fixed-dim'}`}
                  />
                ))}
              </div>
            </div>
            <div className="pt-3 bg-surface-container-low/60 -mx-6 -mb-6 px-6 py-3 text-xs text-on-surface-variant truncate">
              {currentData.hoursMeta}
            </div>
          </div>

          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                Current Study Streak
              </span>
              <span className="p-2 rounded-xl bg-tertiary-fixed text-tertiary">
                <Flame className="w-4 h-4 fill-current" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                  {currentData.streak}
                </span>
                <span className="text-xs text-on-surface-variant font-semibold">Jours Consécutifs</span>
              </div>
              <div className="mt-4 flex items-center justify-between gap-1">
                {Array.from({ length: 7 }).map((_, idx) => (
                  <span key={idx} className="h-2 flex-1 rounded-full bg-secondary" />
                ))}
              </div>
            </div>
            <div className="pt-3 bg-surface-container-low/60 -mx-6 -mb-6 px-6 py-3 text-xs text-on-surface-variant truncate">
              Record: 22j • <strong className="text-on-surface">Top 5% Lycée Frantz Fanon</strong>
            </div>
          </div>

          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                Problems &amp; BAC Solved
              </span>
              <span className="p-2 rounded-xl bg-secondary-container text-secondary">
                <CheckCircle2 className="w-4 h-4" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                  {currentData.solved}
                </span>
                <span className="text-xs text-on-surface-variant">Exercices</span>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <div className="flex-1 h-2 bg-surface-container-highest rounded-full overflow-hidden">
                  <div className="h-full bg-secondary rounded-full w-[81.2%]" />
                </div>
                <span className="font-code-formula text-secondary font-bold text-xs">
                  {currentData.accuracy}
                </span>
              </div>
            </div>
            <div className="pt-3 bg-surface-container-low/60 -mx-6 -mb-6 px-6 py-3 text-xs text-on-surface-variant truncate">
              Précision 1er essai: 81% • <strong className="text-on-surface">42 BAC officiels</strong>
            </div>
          </div>

          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-primary font-bold">
                Predicted BAC 2025 Grade
              </span>
              <span className="p-2 rounded-xl bg-primary-fixed text-primary">
                <GraduationCap className="w-4 h-4" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-primary">
                  {currentData.predicted}
                </span>
                <span className="text-xs text-on-surface-variant">/ 20</span>
                <span className="text-[11px] font-bold text-primary bg-primary-fixed px-2 py-0.5 rounded-full ml-auto">
                  +0.85 pt
                </span>
              </div>
              <div className="mt-2 text-xs font-bold text-on-surface flex items-center gap-1.5">
                <Trophy className="w-4 h-4 text-tertiary" />
                <span>Mention Très Bien (Sécurisée)</span>
              </div>
            </div>
            <div className="pt-3 bg-primary-container text-on-primary -mx-6 -mb-6 px-6 py-3 text-xs font-medium truncate">
              Estimation: [15.80 — 17.10] barèmes ONEC
            </div>
          </div>
        </div>

        {/* Stacked Activity Chart + Competency Matrix */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-7 bg-surface-container-lowest rounded-2xl p-6 lg:p-8 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] uppercase tracking-wider text-primary font-bold">
                    TEMPS DE TRAVAIL HEBDOMADAIRE
                  </span>
                  <span className="w-1.5 h-1.5 rounded-full bg-secondary" />
                  <span className="text-xs text-on-surface-variant font-arabic" dir="rtl">
                    نشاط المراجعة الأسبوعي
                  </span>
                </div>
                <h2 className="text-xl font-bold text-on-surface mt-1">
                  Weekly Study Activity &amp; Autonomous Engagement
                </h2>
              </div>
              <div className="flex items-center gap-3 text-xs text-on-surface-variant flex-wrap">
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded bg-primary" /> Maths &amp; SNV
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded bg-secondary" /> Physique
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded bg-surface-tint opacity-50" /> Langues
                </span>
              </div>
            </div>

            <div className="mb-6 p-4 rounded-xl bg-surface-container-low flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <TrendingUp className="w-6 h-6 text-secondary shrink-0" />
                <div>
                  <p className="text-sm font-bold text-on-surface">
                    28.5 hrs enregistrées cette semaine <span className="text-on-surface-variant font-normal">/ Objectif 30h</span>
                  </p>
                  <p className="text-xs text-secondary font-medium">
                    Rythme en avance (+3.5h) par rapport au calendrier ministériel ONEC
                  </p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-full bg-surface-container-lowest font-code-formula font-bold text-xs text-primary shadow-xs">
                Pic Intensif: Mardi (5.2h)
              </span>
            </div>

            <div className="grid grid-cols-7 gap-2 lg:gap-4 h-64 items-end pt-6 px-2">
              {currentData.bars.map((b) => (
                <div key={b.day} className="flex flex-col items-center h-full justify-end group">
                  <div className="text-[11px] font-code-formula text-on-surface-variant mb-1 group-hover:text-primary font-bold">
                    {b.total}h
                  </div>
                  <div
                    style={{ height: `${b.heightPct}%` }}
                    className="w-full max-w-[42px] flex flex-col-reverse rounded-t-lg overflow-hidden bg-surface-container-low"
                  >
                    <div style={{ height: `${b.mathPct}%` }} className="w-full bg-primary" />
                    <div style={{ height: `${b.physPct}%` }} className="w-full bg-secondary" />
                    <div style={{ height: `${b.langPct}%` }} className="w-full bg-surface-tint opacity-50" />
                  </div>
                  <span className="text-xs text-on-surface-variant mt-2 font-semibold">{b.day}</span>
                  <span className="text-[10px] text-on-surface-variant/70 font-arabic" dir="rtl">
                    {b.ar}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Right: Curricular Competency Matrix */}
          <div className="lg:col-span-5 bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-on-surface">Matrice de Compétences ONEC</h2>
                <span className="text-xs text-on-surface-variant">Total Coefficients : 31</span>
              </div>
              <button
                type="button"
                onClick={onNavigateToPractice}
                className="text-xs text-primary font-bold hover:underline cursor-pointer"
              >
                Corriger points faibles →
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-on-surface-variant border-b border-surface-container">
                    <th className="py-2 font-bold">Matière</th>
                    <th className="py-2 font-bold">Coeff</th>
                    <th className="py-2 font-bold">Note</th>
                    <th className="py-2 font-bold text-right">Statut</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container">
                  {COMPETENCY_MATRIX.map((row) => (
                    <tr key={row.subject} className="hover:bg-surface-container-low/60">
                      <td className="py-2.5 pr-2">
                        <span className="font-bold text-on-surface block">{row.subject}</span>
                        <span className="text-[10px] text-on-surface-variant">{row.weakPoint}</span>
                      </td>
                      <td className="py-2.5 font-code-formula font-bold text-primary">×{row.coeff}</td>
                      <td className="py-2.5 font-code-formula font-bold text-on-surface">{row.grade.toFixed(1)}</td>
                      <td className="py-2.5 text-right">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            row.status === 'Priorité IA'
                              ? 'bg-error-container text-on-error-container'
                              : row.status === 'Excellence'
                                ? 'bg-secondary-container text-on-secondary-container'
                                : 'bg-primary-fixed text-on-primary-fixed'
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
