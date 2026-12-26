import React, { useRef } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { useBodyScrollLock, useModalFocusTrap } from '../../lib/a11y';
import { UiLang } from '../../types';

interface TutorArtifactModalProps {
  open: boolean;
  uiLang?: UiLang;
  onClose: () => void;
  generatorMode: 'QUIZ' | 'STUDY_PLAN' | 'REVISION_SCHEDULE';
  setGeneratorMode: (v: 'QUIZ' | 'STUDY_PLAN' | 'REVISION_SCHEDULE') => void;
  generatorTopic: string;
  setGeneratorTopic: (v: string) => void;
  generatorLoading: boolean;
  onGenerate: () => Promise<void>;
}

export const TutorArtifactModal: React.FC<TutorArtifactModalProps> = ({
  open,
  uiLang = 'ar',
  onClose,
  generatorMode,
  setGeneratorMode,
  generatorTopic,
  setGeneratorTopic,
  generatorLoading,
  onGenerate,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const copy = {
    ar: {
      title: 'منشئ المحتوى التعليمي الذكي', close: 'إغلاق اللوحة',
      description: 'اختر نوع المحتوى التعليمي المراد إنشاؤه، ثم أدخل موضوع الفصل.',
      type: 'نوع المحتوى المراد إنشاؤه', quiz: 'اختبار / أسئلة',
      plan: 'خطة دراسة', schedule: 'جدول مراجعة', topic: 'الموضوع / الفصل المحدد',
      placeholder: 'مثال: الأعداد المركبة، الانتخابات، الاشتقاق...',
      generate: 'إنشاء محتوى تعليمي منظم',
    },
    fr: {
      title: 'Générateur de contenu pédagogique IA', close: 'Fermer le panneau',
      description: 'Choisissez le type de contenu à générer, puis saisissez le sujet du chapitre.',
      type: 'Type de contenu à générer', quiz: 'Quiz / QCM',
      plan: 'Plan de cours', schedule: 'Planning de révision', topic: 'Sujet / chapitre spécifique',
      placeholder: 'Ex. : nombres complexes, élections, dérivation...',
      generate: 'Générer le contenu pédagogique',
    },
    en: {
      title: 'AI Learning Content Generator', close: 'Close panel',
      description: 'Choose the learning content to generate, then enter the chapter topic.',
      type: 'Content type to generate', quiz: 'Quiz / MCQ',
      plan: 'Study Plan', schedule: 'Revision Schedule', topic: 'Specific topic / chapter',
      placeholder: 'e.g. Complex numbers, elections, derivatives...',
      generate: 'Generate Structured Learning Content',
    },
  }[uiLang];

  // Traps focus inside the dialog, closes it with Escape and restores focus
  // to the element that opened it once the modal is dismissed.
  useModalFocusTrap(dialogRef, open, onClose);
  useBodyScrollLock(open);

  if (!open) return null;

  return (
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 bg-on-surface/55 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tutor-artifact-title"
        aria-describedby="tutor-artifact-desc"
        tabIndex={-1}
        className="bg-surface-container-lowest rounded-3xl w-full max-w-lg p-6 shadow-2xl space-y-5 focus:outline-none"
      >
        <div className="flex items-center justify-between border-b border-surface-container pb-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-primary" aria-hidden="true" />
            <h2 id="tutor-artifact-title" className="text-base font-bold text-on-surface">
              {copy.title}
            </h2>
          </div>
          <button
            type="button"
            aria-label={copy.close}
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-surface-container cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <p id="tutor-artifact-desc" className="sr-only">
          {copy.description}
        </p>

        <div className="space-y-4">
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-xs font-bold text-on-surface-variant">
              {copy.type}
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'QUIZ' as const, label: copy.quiz },
                { id: 'STUDY_PLAN' as const, label: copy.plan },
                { id: 'REVISION_SCHEDULE' as const, label: copy.schedule },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={generatorMode === m.id}
                  onClick={() => setGeneratorMode(m.id)}
                  className={`py-2 px-2.5 rounded-xl text-xs font-bold cursor-pointer transition-all ${
                    generatorMode === m.id
                      ? 'bg-primary-container text-on-primary shadow-xs'
                      : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="tutor-artifact-topic"
              className="text-xs font-bold text-on-surface-variant"
            >
              {copy.topic}
            </label>
            <input
              id="tutor-artifact-topic"
              type="text"
              value={generatorTopic}
              onChange={(e) => setGeneratorTopic(e.target.value)}
              placeholder={copy.placeholder}
              className="h-10 px-3 rounded-xl bg-surface-container-low text-xs font-medium focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>

          <button
            type="button"
            disabled={generatorLoading || !generatorTopic.trim()}
            onClick={() => void onGenerate()}
            className="w-full h-11 rounded-xl bg-primary text-on-primary text-xs font-bold hover:bg-primary/90 disabled:opacity-50 transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            {generatorLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="w-4 h-4" aria-hidden="true" />
            )}
            <span>{copy.generate}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
