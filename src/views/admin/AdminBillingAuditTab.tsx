import React, { useState } from 'react';
import { ClipboardList, Wallet } from 'lucide-react';
import { AdminOverviewData } from './adminTypes';

interface AdminBillingAuditTabProps {
  overview: AdminOverviewData;
}

export const AdminBillingAuditTab: React.FC<AdminBillingAuditTabProps> = ({ overview }) => {
  const [auditQuery, setAuditQuery] = useState('');

  const filteredAudits = overview.recentAudits.filter((a) => {
    const q = auditQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      a.action.toLowerCase().includes(q) ||
      a.entityType.toLowerCase().includes(q) ||
      (a.entityId ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-fade-in">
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
  );
};
