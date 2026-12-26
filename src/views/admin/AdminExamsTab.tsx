import React, { useState } from 'react';
import { CloudDownload, Download, Eye, Loader2, Plus, Trash2, Upload } from 'lucide-react';
import { getLocaleSection, t } from '../../lib/i18n';
import { UiLang } from '../../types';
import {
  AdminContentCatalog,
  AdminDocumentRow,
  AdminExamOption,
  formatBytes,
} from './adminTypes';

interface AdminExamsTabProps {
  uiLang: UiLang;
  catalog: AdminContentCatalog;
  examOptions: AdminExamOption[];
  documentsList: AdminDocumentRow[];
  busyKey: string | null;
  onCreateExam: (e: React.FormEvent) => Promise<void>;
  onUploadPdf: (e: React.FormEvent) => Promise<void>;
  onRunArchiveSync: (dryRun: boolean) => Promise<void>;
  onPatchExam: (
    examId: number,
    patch: { publicationStatus?: string; verificationStatus?: string }
  ) => Promise<void>;
  onPreviewDocument: (doc: AdminDocumentRow) => Promise<void>;
  onDownloadDocument: (doc: AdminDocumentRow) => Promise<void>;
  onDeleteDocument: (docId: number) => Promise<void>;

  // Form states passed from container or local
  examTitle: string;
  setExamTitle: (v: string) => void;
  examProgram: 'BAC' | 'BEM' | 'UNIVERSITY';
  setExamProgram: (v: 'BAC' | 'BEM' | 'UNIVERSITY') => void;
  examYear: number;
  setExamYear: (v: number) => void;
  examSubjectId: string;
  setExamSubjectId: (v: string) => void;
  examCoeff: number;
  setExamCoeff: (v: number) => void;

  selectedExamId: string;
  setSelectedExamId: (v: string) => void;
  uploadTarget: 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION';
  setUploadTarget: (v: 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION') => void;
  uploadVisibility: 'AUTHENTICATED' | 'PUBLIC' | 'PRIVATE';
  setUploadVisibility: (v: 'AUTHENTICATED' | 'PUBLIC' | 'PRIVATE') => void;
  selectedFile: File | null;
  setSelectedFile: (f: File | null) => void;

  syncMode: 'url' | 'inline';
  setSyncMode: (v: 'url' | 'inline') => void;
  syncManifestUrl: string;
  setSyncManifestUrl: (v: string) => void;
  syncManifestText: string;
  setSyncManifestText: (v: string) => void;
  syncFormat: 'auto' | 'json' | 'csv';
  setSyncFormat: (v: 'auto' | 'json' | 'csv') => void;
  syncResult: {
    dryRun: boolean;
    totalEntries: number;
    createdExams: number;
    importedPdfs: number;
    skippedPdfs: number;
    failedItems: number;
    items: Array<{
      slug: string;
      title: string;
      status: 'IMPORTED' | 'SKIPPED' | 'VALIDATED' | 'FAILED';
      message: string;
    }>;
  } | null;
  onLoadSampleManifest: (kind: 'json' | 'csv') => void;
}

export const AdminExamsTab: React.FC<AdminExamsTabProps> = ({
  uiLang,
  catalog,
  examOptions,
  documentsList,
  busyKey,
  onCreateExam,
  onUploadPdf,
  onRunArchiveSync,
  onPatchExam,
  onPreviewDocument,
  onDownloadDocument,
  onDeleteDocument,
  examTitle,
  setExamTitle,
  examProgram,
  setExamProgram,
  examYear,
  setExamYear,
  examSubjectId,
  setExamSubjectId,
  examCoeff,
  setExamCoeff,
  selectedExamId,
  setSelectedExamId,
  uploadTarget,
  setUploadTarget,
  uploadVisibility,
  setUploadVisibility,
  selectedFile,
  setSelectedFile,
  syncMode,
  setSyncMode,
  syncManifestUrl,
  setSyncManifestUrl,
  syncManifestText,
  setSyncManifestText,
  syncFormat,
  setSyncFormat,
  syncResult,
  onLoadSampleManifest,
}) => {
  const text = getLocaleSection(uiLang, 'admin.exams');
  return (
    <div className="flex flex-col gap-6 animate-fade-in">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Create Exam Form */}
        <form
          onSubmit={onCreateExam}
          className="lg:col-span-5 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3.5"
        >
          <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
            <Plus className="w-4 h-4 text-primary" />
            <span>{text.createExam}</span>
          </h2>
          <input
            type="text"
            required
            value={examTitle}
            onChange={(e) => setExamTitle(e.target.value)}
            placeholder={text.examTitlePlaceholder}
            className="h-10 px-3 rounded-xl bg-surface-container-low text-xs focus:outline-none"
          />
          <div className="grid grid-cols-3 gap-2">
            <select
              value={examProgram}
              onChange={(e) => setExamProgram(e.target.value as 'BAC' | 'BEM' | 'UNIVERSITY')}
              className="h-10 px-2 rounded-xl bg-surface-container-low text-xs"
            >
              <option value="BAC">BAC</option>
              <option value="BEM">BEM</option>
              <option value="UNIVERSITY">UNIVERSITY</option>
            </select>
            <input
              type="number"
              min={2008}
              max={2030}
              value={examYear}
              onChange={(e) => setExamYear(Number(e.target.value))}
              className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs font-code-formula"
            />
            <input
              type="number"
              min={1}
              max={10}
              value={examCoeff}
              onChange={(e) => setExamCoeff(Number(e.target.value))}
              placeholder={text.coefficient}
              className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs font-code-formula"
            />
          </div>
          <select
            value={examSubjectId}
            onChange={(e) => setExamSubjectId(e.target.value)}
            className="h-10 px-3 rounded-xl bg-surface-container-low text-xs"
          >
            {catalog.subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({text.coefficient} {s.coefficient})
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={busyKey === 'create-exam'}
            className="h-10 rounded-xl bg-primary-container text-on-primary hover:bg-primary text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
          >
            {busyKey === 'create-exam' && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{text.publishArchive}</span>
          </button>
        </form>

        {/* Upload & Link PDF Form */}
        <form
          onSubmit={onUploadPdf}
          className="lg:col-span-7 bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3.5"
        >
          <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
            <Upload className="w-4 h-4 text-primary" />
            <span>{text.uploadTitle}</span>
          </h2>
          <select
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            className="h-10 px-3 rounded-xl bg-surface-container-low text-xs"
          >
            {examOptions.map((ex) => (
              <option key={ex.id} value={ex.id}>
                [{ex.program} {ex.year}] {ex.title}
              </option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-3">
            <select
              value={uploadTarget}
              onChange={(e) =>
                setUploadTarget(
                  e.target.value as 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION'
                )
              }
              className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs"
            >
              <option value="ORIGINAL_EXAM">{text.originalExam}</option>
              <option value="OFFICIAL_SOLUTION">{text.officialSolution}</option>
              <option value="AI_SOLUTION">{text.aiSolution}</option>
            </select>
            <select
              value={uploadVisibility}
              onChange={(e) =>
                setUploadVisibility(e.target.value as 'AUTHENTICATED' | 'PUBLIC' | 'PRIVATE')
              }
              className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs"
            >
              <option value="AUTHENTICATED">{text.authenticatedStudents}</option>
              <option value="PUBLIC">{text.public}</option>
              <option value="PRIVATE">{text.adminOnly}</option>
            </select>
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
              className="flex-1 p-2 rounded-xl bg-surface-container-low text-xs file:me-2 file:px-3 file:py-1 file:rounded-lg file:border-0 file:bg-primary file:text-on-primary file:text-xs file:font-bold"
            />
            <button
              type="submit"
              disabled={!selectedFile || !selectedExamId || busyKey === 'upload-pdf'}
              className="px-5 h-10 rounded-xl bg-secondary text-on-secondary text-xs font-bold hover:bg-secondary/90 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer shrink-0"
            >
              {busyKey === 'upload-pdf' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              <span>{text.validateLinkPdf}</span>
            </button>
          </div>
        </form>
      </div>

      {/* Cloud Repository Archive Sync Panel */}
      <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4 border border-primary/15">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-on-surface flex items-center gap-2">
              <CloudDownload className="w-4 h-4 text-primary" />
              <span>{text.cloudSyncTitle}</span>
            </h2>
            <p className="text-[11px] text-on-surface-variant mt-0.5">
              {text.cloudSyncDescription}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSyncMode('url')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                syncMode === 'url'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {text.urlManifest}
            </button>
            <button
              type="button"
              onClick={() => setSyncMode('inline')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                syncMode === 'inline'
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {text.pasteJsonCsv}
            </button>
          </div>
        </div>

        {syncMode === 'url' ? (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <input
              type="url"
              value={syncManifestUrl}
              onChange={(e) => setSyncManifestUrl(e.target.value)}
              placeholder="https://raw.githubusercontent.com/org/repo/main/exams-manifest.json"
              className="sm:col-span-3 h-10 px-3 rounded-xl bg-surface-container-low text-xs font-code-formula"
            />
            <select
              value={syncFormat}
              onChange={(e) => setSyncFormat(e.target.value as 'auto' | 'json' | 'csv')}
              className="h-10 px-2.5 rounded-xl bg-surface-container-low text-xs"
            >
              <option value="auto">{text.autoFormat}</option>
              <option value="json">JSON</option>
              <option value="csv">CSV</option>
            </select>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onLoadSampleManifest('json')}
                  className="px-2.5 py-1 rounded-lg bg-surface-container-low text-[11px] font-semibold text-primary hover:bg-surface-container cursor-pointer"
                >
                  {text.sampleJson}
                </button>
                <button
                  type="button"
                  onClick={() => onLoadSampleManifest('csv')}
                  className="px-2.5 py-1 rounded-lg bg-surface-container-low text-[11px] font-semibold text-primary hover:bg-surface-container cursor-pointer"
                >
                  {text.sampleCsv}
                </button>
              </div>
              <label className="px-2.5 py-1 rounded-lg bg-surface-container-low text-[11px] font-semibold text-on-surface hover:bg-surface-container cursor-pointer">
                {text.loadFile}
                <input
                  type="file"
                  accept=".json,.csv,application/json,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const reader = new FileReader();
                    reader.onload = () => setSyncManifestText(String(reader.result || ''));
                    reader.readAsText(f);
                  }}
                />
              </label>
            </div>
            <textarea
              rows={5}
              value={syncManifestText}
              onChange={(e) => setSyncManifestText(e.target.value)}
              placeholder={text.manifestPlaceholder}
              className="w-full p-3 rounded-xl bg-surface-container-low text-xs font-code-formula resize-y"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-on-surface-variant">
            {text.syncLimits}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyKey === 'sync-dry-run' || busyKey === 'sync-archive'}
              onClick={() => void onRunArchiveSync(true)}
              className="px-4 h-9 rounded-xl bg-surface-container text-on-surface text-xs font-bold hover:bg-surface-container-high disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              {busyKey === 'sync-dry-run' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{text.previewDryRun}</span>
            </button>
            <button
              type="button"
              disabled={busyKey === 'sync-dry-run' || busyKey === 'sync-archive'}
              onClick={() => void onRunArchiveSync(false)}
              className="px-4 h-9 rounded-xl bg-primary text-on-primary text-xs font-bold hover:bg-primary/90 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              {busyKey === 'sync-archive' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CloudDownload className="w-3.5 h-3.5" />
              )}
              <span>{text.syncArchive}</span>
            </button>
          </div>
        </div>

        {syncResult && (
          <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3 font-bold">
              <span className="text-on-surface">
                {syncResult.dryRun ? text.dryRunResult : text.syncReport} :
              </span>
              <span className="text-primary">{t(uiLang, 'admin.exams.entries', { count: syncResult.totalEntries })}</span>
              <span className="text-secondary">{t(uiLang, 'admin.exams.createdExams', { count: syncResult.createdExams })}</span>
              <span className="text-secondary">{t(uiLang, 'admin.exams.importedPdfs', { count: syncResult.importedPdfs })}</span>
              <span className="text-on-surface-variant">{t(uiLang, 'admin.exams.unchanged', { count: syncResult.skippedPdfs })}</span>
              {syncResult.failedItems > 0 && (
                <span className="text-error">{t(uiLang, 'admin.exams.failures', { count: syncResult.failedItems })}</span>
              )}
            </div>
            <div className="divide-y divide-surface-container max-h-52 overflow-y-auto">
              {syncResult.items.map((item) => (
                <div key={item.slug} className="py-2 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="font-bold text-on-surface block truncate">{item.title}</span>
                    <span className="text-[11px] text-on-surface-variant block">
                      {item.slug} — {item.message}
                    </span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                      item.status === 'FAILED'
                        ? 'bg-error-container text-on-error-container'
                        : item.status === 'IMPORTED' || item.status === 'VALIDATED'
                          ? 'bg-secondary-container text-on-secondary-container'
                          : 'bg-surface-container text-on-surface-variant'
                    }`}
                  >
                    {item.status === 'FAILED'
                      ? text.failed
                      : item.status === 'IMPORTED'
                        ? text.imported
                        : item.status === 'SKIPPED'
                          ? text.skipped
                          : text.validated}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Exam Publication Management Table */}
      <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <h2 className="text-sm font-bold text-on-surface">
          {t(uiLang, 'admin.exams.examCatalog', { count: catalog.exams.length })}
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-start text-xs">
            <thead>
              <tr className="border-b border-surface-container text-on-surface-variant">
                <th className="py-2 font-bold">{text.exam}</th>
                <th className="py-2 font-bold">{text.subject}</th>
                <th className="py-2 font-bold">{text.viewsDownloads}</th>
                <th className="py-2 font-bold">{text.verification}</th>
                <th className="py-2 font-bold text-end">{text.publication}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-container">
              {catalog.exams.map((ex) => (
                <tr key={ex.id} className="hover:bg-surface-container-low/50">
                  <td className="py-2.5 pe-3">
                    <span className="font-bold text-on-surface block">{ex.title}</span>
                    <span className="text-[10px] font-code-formula text-primary">
                      {ex.program} {ex.year} • {ex.hasUploadedPdf ? text.uploadedPdf : text.generatedPdf}
                    </span>
                  </td>
                  <td className="py-2.5 pe-3 text-on-surface-variant">{ex.subjectName}</td>
                  <td className="py-2.5 pe-3 font-code-formula">
                    {ex.viewCount} / {ex.downloadCount}
                  </td>
                  <td className="py-2.5 pe-3">
                    <select
                      aria-label={t(uiLang, 'admin.exams.verificationFor', { title: ex.title })}
                      value={ex.verificationStatus}
                      onChange={(e) =>
                        void onPatchExam(ex.id, { verificationStatus: e.target.value })
                      }
                      className="h-8 px-2 rounded-lg bg-surface-container-low text-[11px] font-semibold"
                    >
                      <option value="VERIFIED">{text.verified}</option>
                      <option value="PENDING">{text.pending}</option>
                      <option value="AI_ASSISTED">{text.aiAssisted}</option>
                    </select>
                  </td>
                  <td className="py-2.5 text-end">
                    <select
                      aria-label={t(uiLang, 'admin.exams.publicationFor', { title: ex.title })}
                      value={ex.publicationStatus}
                      onChange={(e) =>
                        void onPatchExam(ex.id, { publicationStatus: e.target.value })
                      }
                      className="h-8 px-2 rounded-lg bg-surface-container-low text-[11px] font-bold"
                    >
                      <option value="PUBLISHED">{text.published}</option>
                      <option value="DRAFT">{text.draft}</option>
                      <option value="ARCHIVED">{text.archived}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Uploaded PDFs Repository */}
      <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <h2 className="text-sm font-bold text-on-surface">
          {t(uiLang, 'admin.exams.documentsStored', { count: documentsList.length })}
        </h2>
        {documentsList.length === 0 ? (
          <p className="text-xs text-on-surface-variant">
            {text.noPdfs}
          </p>
        ) : (
          <div className="divide-y divide-surface-container">
            {documentsList.map((doc) => (
              <div key={doc.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-bold text-on-surface block">{doc.originalFilename}</span>
                  <span className="text-[11px] text-on-surface-variant font-code-formula">
                    {formatBytes(doc.sizeBytes)} • SHA {doc.sha256Prefix}… •{' '}
                    {doc.visibility === 'PUBLIC'
                      ? text.public
                      : doc.visibility === 'PRIVATE'
                        ? text.adminOnly
                        : text.authenticatedStudents}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t(uiLang, 'admin.exams.previewDocument', { filename: doc.originalFilename })}
                    onClick={() => void onPreviewDocument(doc)}
                    className="p-2 rounded-lg bg-surface-container-low hover:bg-surface-container text-primary cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t(uiLang, 'admin.exams.downloadDocument', { filename: doc.originalFilename })}
                    onClick={() => void onDownloadDocument(doc)}
                    className="p-2 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t(uiLang, 'admin.exams.deleteDocument', { filename: doc.originalFilename })}
                    disabled={busyKey === `del-doc-${doc.id}`}
                    onClick={() => void onDeleteDocument(doc.id)}
                    className="p-2 rounded-lg bg-error-container text-on-error-container cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
