import React, { useState } from 'react';
import { Search } from 'lucide-react';
import { getLocaleSection, getLocaleTag, t } from '../../lib/i18n';
import { UiLang } from '../../types';
import { AdminOverviewData } from './adminTypes';

interface AdminStudentsTabProps {
  uiLang: UiLang;
  students: AdminOverviewData['students'];
  busyKey: string | null;
  onUpdateUser: (
    uid: string,
    patch: { role?: 'STUDENT' | 'ADMIN'; isActive?: boolean; planTier?: 'FREE' | 'STUDENT_PRO' | 'PREMIUM' }
  ) => Promise<void>;
}

export const AdminStudentsTab: React.FC<AdminStudentsTabProps> = ({
  uiLang,
  students,
  busyKey,
  onUpdateUser,
}) => {
  const text = getLocaleSection(uiLang, 'admin.students');
  const [studentQuery, setStudentQuery] = useState('');

  const filteredStudents = students.filter((s) => {
    const q = studentQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      s.fullName.toLowerCase().includes(q) ||
      s.email.toLowerCase().includes(q) ||
      s.wilaya.toLowerCase().includes(q) ||
      s.role.toLowerCase().includes(q)
    );
  });

  return (
    <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-5 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-on-surface">
            {text.title}
          </h2>
          <span className="text-xs text-on-surface-variant">
            {text.description}
          </span>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-on-surface-variant absolute start-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={studentQuery}
            onChange={(e) => setStudentQuery(e.target.value)}
            placeholder={text.searchPlaceholder}
            className="w-full h-9 ps-9 pe-3 rounded-xl bg-surface-container-low text-xs focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-start text-xs">
          <thead>
            <tr className="border-b border-surface-container text-on-surface-variant">
              <th className="py-2.5 font-bold">{text.user}</th>
              <th className="py-2.5 font-bold">{text.curriculumWilaya}</th>
              <th className="py-2.5 font-bold">{text.role}</th>
              <th className="py-2.5 font-bold">{text.plan}</th>
              <th className="py-2.5 font-bold">{text.balanceDzd}</th>
              <th className="py-2.5 font-bold text-end">{text.status}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-container">
            {filteredStudents.map((st) => {
              const isBusy = busyKey === `user-${st.uid}`;
              return (
                <tr key={st.uid} className="hover:bg-surface-container-low/50">
                  <td className="py-3 pe-3">
                    <span className="font-bold text-on-surface block">{st.fullName}</span>
                    <span className="text-[11px] text-on-surface-variant">{st.email}</span>
                  </td>
                  <td className="py-3 pe-3">
                    <span className="font-semibold text-on-surface block">
                      {st.educationLevel} • {st.branch || '—'}
                    </span>
                    <span className="text-[11px] text-on-surface-variant">
                      {st.wilaya || text.countryAlgeria}
                    </span>
                  </td>
                  <td className="py-3 pe-3">
                    <select
                      aria-label={t(uiLang, 'admin.students.roleAria', { name: st.fullName })}
                      disabled={isBusy}
                      value={st.role}
                      onChange={(e) =>
                        void onUpdateUser(st.uid, {
                          role: e.target.value as 'STUDENT' | 'ADMIN',
                        })
                      }
                      className="h-8 px-2 rounded-lg bg-surface-container-low font-bold text-[11px]"
                    >
                      <option value="STUDENT">STUDENT</option>
                      <option value="ADMIN">ADMIN</option>
                    </select>
                  </td>
                  <td className="py-3 pe-3">
                    <select
                      aria-label={t(uiLang, 'admin.students.planAria', { name: st.fullName })}
                      disabled={isBusy}
                      value={st.planTier}
                      onChange={(e) =>
                        void onUpdateUser(st.uid, {
                          planTier: e.target.value as 'FREE' | 'STUDENT_PRO' | 'PREMIUM',
                        })
                      }
                      className="h-8 px-2 rounded-lg bg-surface-container-low font-semibold text-[11px]"
                    >
                      <option value="FREE">FREE</option>
                      <option value="STUDENT_PRO">STUDENT_PRO</option>
                      <option value="PREMIUM">PREMIUM</option>
                    </select>
                  </td>
                  <td className="py-3 pe-3 font-code-formula font-bold text-secondary">
                    {st.creditsDzd.toLocaleString(getLocaleTag(uiLang))} DZD
                  </td>
                  <td className="py-3 text-end">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onUpdateUser(st.uid, { isActive: !st.isActive })}
                      className={`px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer disabled:opacity-50 ${
                        st.isActive
                          ? 'bg-secondary-container text-on-secondary-container'
                          : 'bg-error-container text-on-error-container'
                      }`}
                    >
                      {st.isActive ? text.active : text.suspended}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
