import React, { useState } from 'react';
import { X, Upload, FileText, CheckCircle2, AlertCircle, Loader2, Lock, Globe } from 'lucide-react';
import { UiLang } from '../types';
import { apiFetch, parseApiJson } from '../lib/api';

interface UserExamUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  uiLang: UiLang;
  onExamCreated?: (examSlug: string) => void;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result);
    };
    reader.onerror = (error) => reject(error);
    reader.readAsDataURL(file);
  });
}

export const UserExamUploadModal: React.FC<UserExamUploadModalProps> = ({
  isOpen,
  onClose,
  uiLang,
  onExamCreated,
}) => {
  const [title, setTitle] = useState('');
  const [program, setProgram] = useState<'BAC' | 'BEM' | 'UNIVERSITY'>('BAC');
  const [year, setYear] = useState<number>(new Date().getFullYear());
  const [subjectName, setSubjectName] = useState('Mathématiques');
  const [branchName, setBranchName] = useState('Sciences Expérimentales');
  const [visibility, setVisibility] = useState<'PRIVATE' | 'AUTHENTICATED' | 'PUBLIC'>('PRIVATE');

  const [examFile, setExamFile] = useState<File | null>(null);
  const [solutionFile, setSolutionFile] = useState<File | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  if (!isOpen) return null;

  const t = {
    ar: {
      modalTitle: 'رفع إختبار وتصحيح خاص للدراسة',
      modalSubtitle: 'أضف موضوع الإمتحان أو السلسلة الخاصة بك مع الحل للاستفادة من المساعد الذكي FAHAMNI',
      examTitle: 'عنوان الموضوع أو الإختبار',
      examTitlePlaceholder: 'مثال: فرض الفصل الأول في الرياضيات 2025',
      programLabel: 'الطور الدراسي',
      yearLabel: 'السنة',
      subjectLabel: 'المادة',
      branchLabel: 'الشعبة / التخصص',
      sujetLabel: 'ملف موضوع الإختبار (PDF - حتى 12 ميغابايت)',
      sujetDrop: 'إختر ملف PDF لموضوع الإختبار',
      corrigeLabel: 'ملف التصحيح (إختياري - PDF)',
      corrigeDrop: 'إختر ملف PDF للتصحيح النموذجي',
      visibilityLabel: 'خصوصية الموضوع',
      visPrivate: 'خاص بي فقط (Private)',
      visPublic: 'مشارك مع جميع الطلاب (Public)',
      submitBtn: 'رفع وتجهيز الموضوع للدراسة',
      submitting: 'جاري رفع ومعالجة ملفات PDF...',
      success: 'تم رفع وتجهيز الإختبار بنجاح! جاري التوجيه للعارض المزدوج...',
      errTitle: 'يرجى إدخال عنوان الإختبار.',
      errFile: 'يرجى اختيار ملف PDF لموضوع الإختبار (أقل من 12 ميغابايت).',
      errType: 'الملف يجب أن يكون بصيغة PDF فقط.',
      closeModal: 'إغلاق',
    },
    fr: {
      modalTitle: 'Ajouter une épreuve & corrigé personnalisé',
      modalSubtitle: 'Téléversez votre propre sujet et corrigé PDF pour étudier avec l’IA FAHAMNI',
      examTitle: 'Titre du sujet ou devoir',
      examTitlePlaceholder: 'Ex: Devoir de Mathématiques Trimestre 1 (2025)',
      programLabel: 'Niveau d’études',
      yearLabel: 'Année',
      subjectLabel: 'Matière',
      branchLabel: 'Filière / Spécialité',
      sujetLabel: 'Fichier Sujet PDF (Max 12 Mo)',
      sujetDrop: 'Sélectionner le PDF du sujet',
      corrigeLabel: 'Fichier Corrigé PDF (Optionnel)',
      corrigeDrop: 'Sélectionner le PDF du corrigé',
      visibilityLabel: 'Visibilité',
      visPrivate: 'Privé (Uniquement moi)',
      visPublic: 'Public (Partagé avec la communauté)',
      submitBtn: 'Téléverser et Ouvrir dans le Viseur IA',
      submitting: 'Traitement et validation des fichiers PDF...',
      success: 'Épreuve ajoutée avec succès ! Redirection vers le viseur...',
      errTitle: 'Veuillez saisir un titre pour l’épreuve.',
      errFile: 'Veuillez choisir un fichier PDF pour le sujet (max 12 Mo).',
      errType: 'Le fichier doit être impérativement au format PDF.',
      closeModal: 'Fermer',
    },
    en: {
      modalTitle: 'Upload Custom Exam & Solution',
      modalSubtitle: 'Upload your own exam paper and solution PDF to study with FAHAMNI AI',
      examTitle: 'Exam or Paper Title',
      examTitlePlaceholder: 'e.g. Mathematics Midterm Practice Exam 2025',
      programLabel: 'Education Level',
      yearLabel: 'Year',
      subjectLabel: 'Subject',
      branchLabel: 'Branch / Stream',
      sujetLabel: 'Exam Paper PDF File (Max 12 MB)',
      sujetDrop: 'Select Exam Paper PDF',
      corrigeLabel: 'Solution PDF File (Optional)',
      corrigeDrop: 'Select Solution PDF',
      visibilityLabel: 'Privacy',
      visPrivate: 'Private (Only Me)',
      visPublic: 'Public (Community)',
      submitBtn: 'Upload & Open in Dual AI Viewer',
      submitting: 'Uploading & validating PDF files...',
      success: 'Custom exam uploaded successfully! Redirecting...',
      errTitle: 'Please enter an exam title.',
      errFile: 'Please select a valid PDF file for the exam paper (under 12 MB).',
      errType: 'File must be in PDF format.',
      closeModal: 'Close modal',
    },
  }[uiLang];

  const handleSujetChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.type !== 'application/pdf' && !file.name.endsWith('.pdf')) {
        setErrorMessage(t.errType);
        return;
      }
      if (file.size > 12 * 1024 * 1024) {
        setErrorMessage(t.errFile);
        return;
      }
      setErrorMessage(null);
      setExamFile(file);
    }
  };

  const handleCorrigeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.type !== 'application/pdf' && !file.name.endsWith('.pdf')) {
        setErrorMessage(t.errType);
        return;
      }
      if (file.size > 12 * 1024 * 1024) {
        setErrorMessage(t.errFile);
        return;
      }
      setErrorMessage(null);
      setSolutionFile(file);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!title.trim()) {
      setErrorMessage(t.errTitle);
      return;
    }

    if (!examFile) {
      setErrorMessage(t.errFile);
      return;
    }

    setIsSubmitting(true);

    try {
      const examPdfBase64 = await fileToBase64(examFile);
      let solutionPdfBase64: string | null = null;
      if (solutionFile) {
        solutionPdfBase64 = await fileToBase64(solutionFile);
      }

      const res = await apiFetch('/api/exams/custom-upload', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          program,
          year,
          subjectName: subjectName.trim(),
          branchName: branchName.trim() || null,
          examPdfBase64,
          solutionPdfBase64,
          visibility,
        }),
      });

      const { data, errorMessage: apiErr } = await parseApiJson<{
        ok?: boolean;
        exam?: { slug: string };
      }>(res);

      if (!res.ok || !data?.ok || !data.exam?.slug) {
        setErrorMessage(apiErr || 'Failed to upload custom exam.');
        setIsSubmitting(false);
        return;
      }

      setSuccessMessage(t.success);
      setTimeout(() => {
        setIsSubmitting(false);
        onClose();
        if (onExamCreated) {
          onExamCreated(data.exam!.slug);
        }
      }, 1000);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Upload failed.');
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim/60 backdrop-blur-xs animate-fade-in">
      <div className="relative w-full max-w-2xl bg-surface-container-lowest rounded-3xl border border-outline-variant/30 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-5 border-b border-outline-variant/20 flex items-center justify-between bg-surface-container-low">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-primary-container/30 text-primary flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display-heading text-lg font-bold text-on-surface">
                {t.modalTitle}
              </h2>
              <p className="text-xs text-on-surface-variant">
                {t.modalSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeModal}
            className="p-2 text-on-surface-variant hover:text-on-surface rounded-xl hover:bg-surface-container-high transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-5 flex-1">
          {errorMessage && (
            <div role="alert" className="p-4 bg-error-container/20 border border-error/30 rounded-2xl text-xs text-error flex items-start gap-3">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {successMessage && (
            <div role="status" className="p-4 bg-primary-container/30 border border-primary/30 rounded-2xl text-xs text-primary flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* Exam Title */}
          <div>
            <label className="block text-xs font-bold text-on-surface mb-1.5">
              {t.examTitle} *
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t.examTitlePlaceholder}
              className="w-full px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 rounded-xl text-xs text-on-surface placeholder:text-outline focus:outline-hidden focus:border-primary transition-colors"
            />
          </div>

          {/* Program & Year */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-on-surface mb-1.5">
                {t.programLabel}
              </label>
              <select
                value={program}
                onChange={(e) => setProgram(e.target.value as 'BAC' | 'BEM' | 'UNIVERSITY')}
                className="w-full px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 rounded-xl text-xs text-on-surface focus:outline-hidden focus:border-primary transition-colors"
              >
                <option value="BAC">BAC (البكالوريا)</option>
                <option value="BEM">BEM (التعليم المتوسط)</option>
                <option value="UNIVERSITY">UNIVERSITY (التعليم الجامعي LMD)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-on-surface mb-1.5">
                {t.yearLabel}
              </label>
              <input
                type="number"
                min={1995}
                max={2030}
                value={year}
                onChange={(e) => setYear(Number(e.target.value))}
                className="w-full px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 rounded-xl text-xs text-on-surface focus:outline-hidden focus:border-primary transition-colors"
              />
            </div>
          </div>

          {/* Subject & Branch */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-on-surface mb-1.5">
                {t.subjectLabel} *
              </label>
              <input
                type="text"
                required
                value={subjectName}
                onChange={(e) => setSubjectName(e.target.value)}
                placeholder="Ex: Mathématiques, Physique..."
                className="w-full px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 rounded-xl text-xs text-on-surface placeholder:text-outline focus:outline-hidden focus:border-primary transition-colors"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-on-surface mb-1.5">
                {t.branchLabel}
              </label>
              <input
                type="text"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="Ex: Sciences Expérimentales..."
                className="w-full px-4 py-2.5 bg-surface-container-high border border-outline-variant/30 rounded-xl text-xs text-on-surface placeholder:text-outline focus:outline-hidden focus:border-primary transition-colors"
              />
            </div>
          </div>

          {/* PDF Sujet Picker */}
          <div>
            <label className="block text-xs font-bold text-on-surface mb-1.5">
              {t.sujetLabel} *
            </label>
            <div className="relative border-2 border-dashed border-outline-variant/40 rounded-2xl p-4 text-center hover:border-primary/50 transition-colors bg-surface-container-low/50">
              <input
                type="file"
                accept="application/pdf,.pdf"
                onChange={handleSujetChange}
                className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
              />
              <div className="flex flex-col items-center justify-center gap-1.5">
                <FileText className="w-8 h-8 text-primary" />
                <span className="text-xs font-bold text-on-surface">
                  {examFile ? examFile.name : t.sujetDrop}
                </span>
                {examFile && (
                  <span className="text-[10px] text-on-surface-variant">
                    ({(examFile.size / (1024 * 1024)).toFixed(2)} MB)
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* PDF Corrigé Picker */}
          <div>
            <label className="block text-xs font-bold text-on-surface mb-1.5">
              {t.corrigeLabel}
            </label>
            <div className="relative border-2 border-dashed border-outline-variant/40 rounded-2xl p-4 text-center hover:border-primary/50 transition-colors bg-surface-container-low/50">
              <input
                type="file"
                accept="application/pdf,.pdf"
                onChange={handleCorrigeChange}
                className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
              />
              <div className="flex flex-col items-center justify-center gap-1.5">
                <FileText className="w-8 h-8 text-tertiary" />
                <span className="text-xs font-bold text-on-surface">
                  {solutionFile ? solutionFile.name : t.corrigeDrop}
                </span>
                {solutionFile && (
                  <span className="text-[10px] text-on-surface-variant">
                    ({(solutionFile.size / (1024 * 1024)).toFixed(2)} MB)
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Privacy Visibility */}
          <div>
            <label className="block text-xs font-bold text-on-surface mb-1.5">
              {t.visibilityLabel}
            </label>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 cursor-pointer text-xs text-on-surface">
                <input
                  type="radio"
                  name="visibility"
                  value="PRIVATE"
                  checked={visibility === 'PRIVATE'}
                  onChange={() => setVisibility('PRIVATE')}
                  className="accent-primary"
                />
                <Lock className="w-3.5 h-3.5 text-primary" />
                <span>{t.visPrivate}</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-xs text-on-surface">
                <input
                  type="radio"
                  name="visibility"
                  value="PUBLIC"
                  checked={visibility === 'PUBLIC'}
                  onChange={() => setVisibility('PUBLIC')}
                  className="accent-primary"
                />
                <Globe className="w-3.5 h-3.5 text-tertiary" />
                <span>{t.visPublic}</span>
              </label>
            </div>
          </div>

          {/* Submit Button */}
          <div className="pt-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 px-6 rounded-2xl bg-primary text-on-primary text-xs font-bold shadow-md hover:bg-primary/90 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t.submitting}</span>
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  <span>{t.submitBtn}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
