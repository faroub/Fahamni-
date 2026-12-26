import React, { useState } from 'react';
import { Building2 } from 'lucide-react';
import { getLocaleSection, t } from '../../lib/i18n';
import { UiLang } from '../../types';
import { AdminContentCatalog } from './adminTypes';

interface AdminTaxonomyTabProps {
  uiLang: UiLang;
  catalog: AdminContentCatalog;
  busyKey: string | null;
  onCreateSubject: (e: React.FormEvent) => Promise<void>;
  onCreateBranch: (e: React.FormEvent) => Promise<void>;
  onCreateUniversity: (e: React.FormEvent) => Promise<void>;

  subCode: string;
  setSubCode: (v: string) => void;
  subName: string;
  setSubName: (v: string) => void;
  subArabic: string;
  setSubArabic: (v: string) => void;
  subCoeff: number;
  setSubCoeff: (v: number) => void;

  brLevelId: string;
  setBrLevelId: (v: string) => void;
  brCode: string;
  setBrCode: (v: string) => void;
  brName: string;
  setBrName: (v: string) => void;
  brArabic: string;
  setBrArabic: (v: string) => void;

  uniCode: string;
  setUniCode: (v: string) => void;
  uniName: string;
  setUniName: (v: string) => void;
  uniArabic: string;
  setUniArabic: (v: string) => void;
  uniWilaya: string;
  setUniWilaya: (v: string) => void;
  uniCity: string;
  setUniCity: (v: string) => void;
}

export const AdminTaxonomyTab: React.FC<AdminTaxonomyTabProps> = ({
  uiLang,
  catalog,
  busyKey,
  onCreateSubject,
  onCreateBranch,
  onCreateUniversity,
  subCode,
  setSubCode,
  subName,
  setSubName,
  subArabic,
  setSubArabic,
  subCoeff,
  setSubCoeff,
  brLevelId,
  setBrLevelId,
  brCode,
  setBrCode,
  brName,
  setBrName,
  brArabic,
  setBrArabic,
  uniCode,
  setUniCode,
  uniName,
  setUniName,
  uniArabic,
  setUniArabic,
  uniWilaya,
  setUniWilaya,
  uniCity,
  setUniCity,
}) => {
  const text = getLocaleSection(uiLang, 'admin.taxonomy');
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-fade-in">
      {/* Subjects */}
      <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-4">
        <h3 className="text-sm font-bold text-on-surface">
          {t(uiLang, 'admin.taxonomy.subjects', { count: catalog.subjects.length })}
        </h3>
        <form onSubmit={onCreateSubject} className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              value={subCode}
              onChange={(e) => setSubCode(e.target.value)}
              placeholder={text.subjectCode}
              className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
            />
            <input
              type="number"
              min={1}
              max={10}
              value={subCoeff}
              onChange={(e) => setSubCoeff(Number(e.target.value))}
              className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-code-formula"
            />
          </div>
          <input
            type="text"
            required
            value={subName}
            onChange={(e) => setSubName(e.target.value)}
            placeholder={text.subjectNameFr}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
          />
          <input
            type="text"
            required
            value={subArabic}
            onChange={(e) => setSubArabic(e.target.value)}
            placeholder={text.subjectArabicName}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-arabic"
            dir="rtl"
          />
          <button
            type="submit"
            disabled={busyKey === 'create-subject'}
            className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
          >
            {text.addSubject}
          </button>
        </form>
        <div className="divide-y divide-surface-container max-h-60 overflow-y-auto text-xs">
          {catalog.subjects.map((s) => (
            <div key={s.id} className="py-2 flex items-center justify-between">
              <span className="font-semibold text-on-surface">{s.name}</span>
              <span className="font-code-formula text-primary font-bold">×{s.coefficient}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Branches */}
      <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-4">
        <h3 className="text-sm font-bold text-on-surface">
          {t(uiLang, 'admin.taxonomy.branches', { count: catalog.branches.length })}
        </h3>
        <form onSubmit={onCreateBranch} className="flex flex-col gap-2">
          <select
            value={brLevelId}
            onChange={(e) => setBrLevelId(e.target.value)}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
          >
            {catalog.levels.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} — {l.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            required
            value={brCode}
            onChange={(e) => setBrCode(e.target.value)}
            placeholder={text.branchCode}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
          />
          <input
            type="text"
            required
            value={brName}
            onChange={(e) => setBrName(e.target.value)}
            placeholder={text.branchNameFr}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
          />
          <input
            type="text"
            required
            value={brArabic}
            onChange={(e) => setBrArabic(e.target.value)}
            placeholder={text.branchArabicName}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-arabic"
            dir="rtl"
          />
          <button
            type="submit"
            disabled={busyKey === 'create-branch'}
            className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
          >
            {text.addBranch}
          </button>
        </form>
        <div className="divide-y divide-surface-container max-h-60 overflow-y-auto text-xs">
          {catalog.branches.map((b) => (
            <div key={b.id} className="py-2 flex items-center justify-between gap-2">
              <span className="font-semibold text-on-surface truncate">{b.name}</span>
              <span className="font-code-formula text-[10px] text-on-surface-variant">{b.code}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Universities */}
      <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-4">
        <h3 className="text-sm font-bold text-on-surface flex items-center gap-1.5">
          <Building2 className="w-4 h-4 text-primary" />
          <span>
            {t(uiLang, 'admin.taxonomy.universities', { count: catalog.universities.length })}
          </span>
        </h3>
        <form onSubmit={onCreateUniversity} className="flex flex-col gap-2">
          <input
            type="text"
            required
            value={uniCode}
            onChange={(e) => setUniCode(e.target.value)}
            placeholder={text.universityCode}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
          />
          <input
            type="text"
            required
            value={uniName}
            onChange={(e) => setUniName(e.target.value)}
            placeholder={text.universityName}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
          />
          <input
            type="text"
            required
            value={uniArabic}
            onChange={(e) => setUniArabic(e.target.value)}
            placeholder={text.subjectArabicName}
            className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs font-arabic"
            dir="rtl"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              value={uniWilaya}
              onChange={(e) => setUniWilaya(e.target.value)}
              placeholder={text.wilaya}
              className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
            />
            <input
              type="text"
              required
              value={uniCity}
              onChange={(e) => setUniCity(e.target.value)}
              placeholder={text.city}
              className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
            />
          </div>
          <button
            type="submit"
            disabled={busyKey === 'create-uni'}
            className="h-9 rounded-xl bg-secondary text-on-secondary text-xs font-bold cursor-pointer"
          >
            {text.addUniversity}
          </button>
        </form>
        <div className="divide-y divide-surface-container max-h-60 overflow-y-auto text-xs">
          {catalog.universities.map((u) => (
            <div key={u.id} className="py-2 flex items-center justify-between gap-2">
              <span className="font-semibold text-on-surface truncate">{u.name}</span>
              <span className="text-[10px] text-on-surface-variant shrink-0">{u.wilaya}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
