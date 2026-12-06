import React from 'react';
import { AdminContentCatalog } from './adminTypes';

interface AdminContentTabProps {
  catalog: AdminContentCatalog;
  busyKey: string | null;
  onCreateCourse: (e: React.FormEvent) => Promise<void>;
  onCreateLesson: (e: React.FormEvent) => Promise<void>;
  onCreateExercise: (e: React.FormEvent) => Promise<void>;

  courseTitle: string;
  setCourseTitle: (v: string) => void;
  courseDesc: string;
  setCourseDesc: (v: string) => void;
  courseSubjectId: string;
  setCourseSubjectId: (v: string) => void;

  lessonCourseId: string;
  setLessonCourseId: (v: string) => void;
  lessonTitle: string;
  setLessonTitle: (v: string) => void;
  lessonBody: string;
  setLessonBody: (v: string) => void;

  exSubjectId: string;
  setExSubjectId: (v: string) => void;
  exType: 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING';
  setExType: (v: 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING') => void;
  exSource: string;
  setExSource: (v: string) => void;
  exPrompt: string;
  setExPrompt: (v: string) => void;
  exCorrect: string;
  setExCorrect: (v: string) => void;
  exExplanation: string;
  setExExplanation: (v: string) => void;
}

export const AdminContentTab: React.FC<AdminContentTabProps> = ({
  catalog,
  busyKey,
  onCreateCourse,
  onCreateLesson,
  onCreateExercise,
  courseTitle,
  setCourseTitle,
  courseDesc,
  setCourseDesc,
  courseSubjectId,
  setCourseSubjectId,
  lessonCourseId,
  setLessonCourseId,
  lessonTitle,
  setLessonTitle,
  lessonBody,
  setLessonBody,
  exSubjectId,
  setExSubjectId,
  exType,
  setExType,
  exSource,
  setExSource,
  exPrompt,
  setExPrompt,
  exCorrect,
  setExCorrect,
  exExplanation,
  setExExplanation,
}) => {
  return (
    <div className="flex flex-col gap-6 animate-fade-in">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* New Course */}
        <form
          onSubmit={onCreateCourse}
          className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-3"
        >
          <h3 className="text-sm font-bold text-on-surface">Nouveau Cours Numérique</h3>
          <select
            value={courseSubjectId}
            onChange={(e) => setCourseSubjectId(e.target.value)}
            className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
          >
            {catalog.subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            required
            value={courseTitle}
            onChange={(e) => setCourseTitle(e.target.value)}
            placeholder="Titre du cours"
            className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
          />
          <textarea
            rows={3}
            required
            value={courseDesc}
            onChange={(e) => setCourseDesc(e.target.value)}
            placeholder="Description pédagogique du cours..."
            className="p-3 rounded-xl bg-surface-container-low text-xs"
          />
          <button
            type="submit"
            disabled={busyKey === 'create-course'}
            className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
          >
            Créer le Cours
          </button>
        </form>

        {/* New Lesson */}
        <form
          onSubmit={onCreateLesson}
          className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-3"
        >
          <h3 className="text-sm font-bold text-on-surface">Ajouter une Leçon</h3>
          <select
            value={lessonCourseId}
            onChange={(e) => setLessonCourseId(e.target.value)}
            className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
          >
            {catalog.courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <input
            type="text"
            required
            value={lessonTitle}
            onChange={(e) => setLessonTitle(e.target.value)}
            placeholder="Titre de la leçon"
            className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
          />
          <textarea
            rows={3}
            required
            value={lessonBody}
            onChange={(e) => setLessonBody(e.target.value)}
            placeholder="Contenu pédagogique (Markdown + LaTeX $...$)..."
            className="p-3 rounded-xl bg-surface-container-low text-xs"
          />
          <button
            type="submit"
            disabled={busyKey === 'create-lesson'}
            className="h-9 rounded-xl bg-secondary text-on-secondary text-xs font-bold cursor-pointer"
          >
            Ajouter la Leçon
          </button>
        </form>

        {/* New Exercise */}
        <form
          onSubmit={onCreateExercise}
          className="bg-surface-container-lowest rounded-2xl p-5 shadow-xs flex flex-col gap-3"
        >
          <h3 className="text-sm font-bold text-on-surface">Nouvel Exercice Pratique</h3>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={exSubjectId}
              onChange={(e) => setExSubjectId(e.target.value)}
              className="h-9 px-2 rounded-xl bg-surface-container-low text-xs"
            >
              {catalog.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              value={exType}
              onChange={(e) =>
                setExType(e.target.value as 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING')
              }
              className="h-9 px-2 rounded-xl bg-surface-container-low text-xs"
            >
              <option value="MCQ">MCQ</option>
              <option value="TRUE_FALSE">TRUE_FALSE</option>
              <option value="PROBLEM_SOLVING">PROBLEM_SOLVING</option>
            </select>
          </div>
          <input
            type="text"
            value={exSource}
            onChange={(e) => setExSource(e.target.value)}
            placeholder="Source tag"
            className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
          />
          <input
            type="text"
            required
            value={exPrompt}
            onChange={(e) => setExPrompt(e.target.value)}
            placeholder="Énoncé de l'exercice..."
            className="h-9 px-3 rounded-xl bg-surface-container-low text-xs"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              value={exCorrect}
              onChange={(e) => setExCorrect(e.target.value)}
              placeholder="Réponse (A / TRUE / ...)"
              className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
            />
            <input
              type="text"
              required
              value={exExplanation}
              onChange={(e) => setExExplanation(e.target.value)}
              placeholder="Explication courte"
              className="h-9 px-2.5 rounded-xl bg-surface-container-low text-xs"
            />
          </div>
          <button
            type="submit"
            disabled={busyKey === 'create-exercise'}
            className="h-9 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
          >
            Publier l&apos;Exercice
          </button>
        </form>
      </div>

      {/* Lists */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3">
          <h3 className="text-sm font-bold text-on-surface">
            Cours Publiés ({catalog.courses.length})
          </h3>
          <div className="divide-y divide-surface-container max-h-72 overflow-y-auto">
            {catalog.courses.map((c) => (
              <div key={c.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                <div>
                  <span className="font-bold text-on-surface block">{c.title}</span>
                  <span className="text-[11px] text-on-surface-variant">{c.subjectName}</span>
                </div>
                <span className="font-code-formula font-bold text-primary shrink-0">
                  {c.lessonCount} leçon(s)
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-xs flex flex-col gap-3">
          <h3 className="text-sm font-bold text-on-surface">
            Exercices Publiés ({catalog.exercises.length})
          </h3>
          <div className="divide-y divide-surface-container max-h-72 overflow-y-auto">
            {catalog.exercises.map((ex) => (
              <div key={ex.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                <div className="min-w-0">
                  <span className="font-bold text-on-surface block truncate">{ex.promptPreview}</span>
                  <span className="text-[11px] text-on-surface-variant">
                    {ex.subjectName} • {ex.sourceTag}
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded bg-primary-fixed text-primary font-code-formula text-[10px] font-bold shrink-0">
                  {ex.exerciseType}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
