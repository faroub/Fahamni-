import React from 'react';
import { Activity, BookOpen, Layers, Sparkles, Users, Wallet } from 'lucide-react';
import { AdminOverviewData, formatBytes } from './adminTypes';

interface AdminOverviewTabProps {
  overview: AdminOverviewData;
}

export const AdminOverviewTab: React.FC<AdminOverviewTabProps> = ({ overview }) => {
  return (
    <div className="space-y-6 animate-fade-in">
      {/* Primary KPIs Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/30 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-primary-container text-on-primary shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] text-on-surface-variant font-medium">Comptes Utilisateurs</p>
            <p className="text-xl font-bold font-display-heading text-on-surface">
              {overview.kpis.totalUsers}
            </p>
            <p className="text-[10px] text-primary font-bold">
              {overview.kpis.studentCount} étudiants · {overview.kpis.adminCount} admins
            </p>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/30 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-secondary-container text-on-secondary-container shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] text-on-surface-variant font-medium">Annales & Examens</p>
            <p className="text-xl font-bold font-display-heading text-on-surface">
              {overview.kpis.totalExams}
            </p>
            <p className="text-[10px] text-secondary font-bold">
              {overview.kpis.publishedExams} publiés · {overview.kpis.totalDocuments} fichiers PDF
            </p>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/30 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-tertiary-container text-on-tertiary-container shrink-0">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] text-on-surface-variant font-medium">Contenu Pédagogique</p>
            <p className="text-xl font-bold font-display-heading text-on-surface">
              {overview.kpis.totalCourses}
            </p>
            <p className="text-[10px] text-tertiary font-bold">
              {overview.kpis.totalLessons} leçons · {overview.kpis.totalExercises} exercices
            </p>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/30 flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-surface-container-highest text-primary shrink-0">
            <Wallet className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] text-on-surface-variant font-medium">Volume Chargily DZD</p>
            <p className="text-xl font-bold font-display-heading text-on-surface font-code-formula">
              {overview.kpis.totalRevenueDzd.toLocaleString()} DZD
            </p>
            <p className="text-[10px] text-on-surface-variant font-bold">
              {overview.kpis.totalPayments} recharges exécutées
            </p>
          </div>
        </div>
      </div>

      {/* AI Usage Analytics & Plan Distributions */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="p-5 rounded-2xl bg-surface-container-low border border-outline-variant/30 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-on-surface flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-primary" />
              <span>Activité Tuteur IA & Quotas</span>
            </h3>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary-container text-on-primary font-bold">
              24h : {overview.aiAnalytics.repliesLast24h} réponses
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-surface-container-lowest border border-outline-variant/20">
              <p className="text-on-surface-variant text-[11px]">Conversations IA</p>
              <p className="text-base font-bold text-on-surface font-code-formula mt-0.5">
                {overview.aiAnalytics.totalConversations}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-surface-container-lowest border border-outline-variant/20">
              <p className="text-on-surface-variant text-[11px]">Réponses Générées</p>
              <p className="text-base font-bold text-on-surface font-code-formula mt-0.5">
                {overview.aiAnalytics.totalAssistantReplies}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-surface-container-lowest border border-outline-variant/20">
              <p className="text-on-surface-variant text-[11px]">Volume Jetons Estimés</p>
              <p className="text-base font-bold text-on-surface font-code-formula mt-0.5">
                ~{(overview.aiAnalytics.totalTokensEstimate / 1000).toFixed(1)}k
              </p>
            </div>
            <div className="p-3 rounded-xl bg-surface-container-lowest border border-outline-variant/20">
              <p className="text-on-surface-variant text-[11px]">Satisfaction Élèves</p>
              <p className="text-base font-bold text-secondary font-code-formula mt-0.5">
                👍 {overview.aiAnalytics.positiveFeedback} / 👎 {overview.aiAnalytics.negativeFeedback}
              </p>
            </div>
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-surface-container-low border border-outline-variant/30 space-y-4">
          <h3 className="text-sm font-bold text-on-surface flex items-center gap-2">
            <Activity className="w-4 h-4 text-secondary" />
            <span>Répartition des Abonnements</span>
          </h3>

          <div className="space-y-3">
            {[
              { label: 'FREE (Gratuit 15/j)', count: overview.planDistribution.FREE, color: 'bg-outline' },
              { label: 'STUDENT_PRO (100/j)', count: overview.planDistribution.STUDENT_PRO, color: 'bg-primary' },
              { label: 'PREMIUM (Illimité)', count: overview.planDistribution.PREMIUM, color: 'bg-secondary' },
            ].map((p) => {
              const total = Math.max(1, overview.kpis.studentCount);
              const pct = Math.round((p.count / total) * 100);
              return (
                <div key={p.label} className="space-y-1">
                  <div className="flex justify-between text-xs font-medium">
                    <span className="text-on-surface-variant">{p.label}</span>
                    <span className="font-bold text-on-surface font-code-formula">
                      {p.count} ({pct}%)
                    </span>
                  </div>
                  <div className="w-full h-2 bg-surface-container-highest rounded-full overflow-hidden">
                    <div className={`h-full ${p.color}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
