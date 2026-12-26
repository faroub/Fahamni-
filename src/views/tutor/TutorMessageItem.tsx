import React from 'react';
import {
  Check,
  CheckCircle2,
  FileDown,
  LineChart,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { MathText } from '../../components/MathText';
import {
  ArtifactEnvelope,
  DbMessage,
  formatBytes,
  formatTime,
  isArtifactEnvelope,
  isTutorStructured,
} from './tutorTypes';
import { StudentProfile, TutorStructuredResponse, UiLang } from '../../types';

interface TutorMessageItemProps {
  uiLang: UiLang;
  msg: DbMessage;
  profile: StudentProfile;
  studentInitials: string;
  showCurveMap: Record<number, boolean>;
  setShowCurveMap: React.Dispatch<React.SetStateAction<Record<number, boolean>>>;
  quizSelections: Record<string, number>;
  setQuizSelections: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  onSendMessage: (text: string) => Promise<void>;
  onFeedback: (messageId: number, rating: number) => Promise<void>;
  onDownloadAttachment: (msg: DbMessage) => Promise<void>;
}

export const TutorMessageItem: React.FC<TutorMessageItemProps> = ({
  uiLang,
  msg,
  profile,
  studentInitials,
  showCurveMap,
  setShowCurveMap,
  quizSelections,
  setQuizSelections,
  onSendMessage,
  onFeedback,
  onDownloadAttachment,
}) => {
  const copy = {
    ar: {
      tutor: 'معلّم فهمني الذكي', artifact: 'محتوى تعليمي:', explanation: 'الشرح:',
      expression: 'التعبير الرياضي المستهدف', chart: 'مخطط السلوك الرياضي',
      interpretation: 'تفسير تعليمي', trap: 'خطأ امتحاني يجب تجنبه',
      hideCurve: 'إخفاء المنحنى', drawCurve: 'رسم المنحنى',
      helpful: 'هل كان هذا الشرح مفيدًا؟', useful: 'مفيد', improve: 'يحتاج إلى تحسين',
      objective: 'الهدف:', download: 'تنزيل',
    },
    fr: {
      tutor: 'Tuteur FAHAMNI AI', artifact: 'Contenu pédagogique :', explanation: 'Explication :',
      expression: 'Expression analytique ciblée', chart: 'Schéma du comportement analytique',
      interpretation: 'Interprétation pédagogique', trap: 'Piège d’examen à éviter',
      hideCurve: 'Masquer la courbe', drawCurve: 'Tracer la courbe',
      helpful: 'Cette explication vous a-t-elle aidé ?', useful: 'Utile', improve: 'À améliorer',
      objective: 'Objectif :', download: 'Télécharger',
    },
    en: {
      tutor: 'FAHAMNI AI Tutor', artifact: 'Learning content:', explanation: 'Explanation:',
      expression: 'Target analytical expression', chart: 'Analytical behavior diagram',
      interpretation: 'Learning interpretation', trap: 'Exam pitfall to avoid',
      hideCurve: 'Hide curve', drawCurve: 'Plot curve',
      helpful: 'Was this explanation helpful?', useful: 'Helpful', improve: 'Needs improvement',
      objective: 'Goal:', download: 'Download',
    },
  }[uiLang];
  return (
    <div
      className={`flex gap-3 md:gap-4 max-w-4xl ${
        msg.role === 'user' ? 'ms-auto flex-row-reverse' : ''
      }`}
    >
      {/* Avatar */}
      <div
        className={`w-8 h-8 md:w-9 md:h-9 rounded-xl flex items-center justify-center text-xs font-bold shrink-0 shadow-xs ${
          msg.role === 'user'
            ? 'bg-primary-container text-on-primary font-code-formula'
            : 'bg-surface-container-highest text-primary'
        }`}
      >
        {msg.role === 'user' ? (
          profile.avatarUrl ? (
            <img
              src={profile.avatarUrl}
              alt={profile.fullName}
              className="w-full h-full rounded-xl object-cover"
            />
          ) : (
            studentInitials
          )
        ) : (
          <Sparkles className="w-4 h-4" />
        )}
      </div>

      <div className="flex flex-col gap-2 min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[11px] text-on-surface-variant">
          <span className="font-bold text-on-surface">
            {msg.role === 'user' ? profile.fullName : copy.tutor}
          </span>
          <span>•</span>
          <span className="font-code-formula">{formatTime(msg.createdAt)}</span>
        </div>

        {/* Attachment Pill if present */}
        {msg.attachmentName && (
          <div className="flex items-center justify-between p-2.5 rounded-xl bg-surface-container-low max-w-sm">
            <div className="flex items-center gap-2 text-xs min-w-0">
              {msg.localImagePreview ? (
                <img
                  src={msg.localImagePreview}
                  alt={msg.attachmentName}
                  className="w-8 h-8 rounded-lg object-cover"
                />
              ) : null}
              <span className="font-semibold text-on-surface truncate">
                {msg.attachmentName}
              </span>
            </div>
            {msg.id > 0 && (
              <button
                type="button"
                aria-label={`${copy.download} ${msg.attachmentName}`}
                onClick={() => void onDownloadAttachment(msg)}
                className="p-1.5 rounded-lg hover:bg-surface-container text-primary cursor-pointer shrink-0"
              >
                <FileDown className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {/* Message Body Rendering */}
        {isArtifactEnvelope(msg.structuredJson) ? (
          /* Case 1: Educational Artifact Envelope */
          <div className="bg-surface-container-low p-5 rounded-2xl border border-primary/20 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-primary flex items-center gap-1.5 uppercase tracking-wider">
                <Sparkles className="w-4 h-4" aria-hidden="true" />
                {copy.artifact} {msg.structuredJson.artifactType}
              </span>
            </div>
            <h3 className="font-display-heading text-base font-bold text-on-surface">
              {msg.structuredJson.artifact.title}
            </h3>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {msg.structuredJson.artifact.summary}
            </p>

            {msg.structuredJson.artifactType === 'QUIZ' &&
              'questions' in msg.structuredJson.artifact && (
                <div className="space-y-3.5 pt-1">
                  {msg.structuredJson.artifact.questions.map((q, qIdx) => {
                    const selKey = `${msg.id}-${qIdx}`;
                    const userSel = quizSelections[selKey];
                    return (
                      <div
                        key={qIdx}
                        className="p-4 rounded-xl bg-surface-container-lowest space-y-2.5 text-xs"
                      >
                        <p className="font-bold text-on-surface">
                          {qIdx + 1}. <MathText text={q.questionText} />
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {q.options.map((opt, optIdx) => {
                            const isSelected = userSel === optIdx;
                            const isCorrect = optIdx === q.correctIndex;
                            let btnClass = 'bg-surface-container-low hover:bg-surface-container text-on-surface';
                            if (userSel !== undefined) {
                              if (isCorrect) {
                                btnClass = 'bg-secondary-container text-on-secondary-container font-bold';
                              } else if (isSelected) {
                                btnClass = 'bg-error-container text-on-error-container font-bold';
                              }
                            }
                            return (
                              <button
                                key={optIdx}
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() =>
                                  setQuizSelections((prev) => ({ ...prev, [selKey]: optIdx }))
                                }
                                className={`p-2.5 rounded-lg text-start transition-colors flex items-center justify-between gap-2 cursor-pointer ${btnClass}`}
                              >
                                <span><MathText text={opt} /></span>
                                {userSel !== undefined && isCorrect && (
                                  <Check className="w-3.5 h-3.5 text-secondary shrink-0" aria-hidden="true" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                        {userSel !== undefined && (
                          <p className="text-[11px] text-on-surface-variant pt-1">
                            <span className="font-bold">{copy.explanation}</span>{' '}
                            <MathText text={q.explanation} />
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

            {msg.structuredJson.artifactType === 'STUDY_PLAN' &&
              'weeks' in msg.structuredJson.artifact && (
                <div className="space-y-2.5 pt-1">
                  {msg.structuredJson.artifact.weeks.map((wk, wIdx) => (
                    <div
                      key={wIdx}
                      className="p-3.5 rounded-xl bg-surface-container-lowest text-xs space-y-1"
                    >
                      <span className="font-bold text-primary block">
                        {wk.weekTitle} — {wk.focusGoal}
                      </span>
                      <ul className="list-disc list-inside text-on-surface-variant text-[11px]">
                        {wk.keyChapters.map((ch, cIdx) => (
                          <li key={cIdx}>{ch}</li>
                        ))}
                      </ul>
                      <span className="text-[11px] font-semibold text-secondary block pt-1">
                        {copy.objective} {wk.practiceMilestone}
                      </span>
                    </div>
                  ))}
                </div>
              )}

            {msg.structuredJson.artifactType === 'REVISION_SCHEDULE' &&
              'days' in msg.structuredJson.artifact && (
                <div className="divide-y divide-outline-variant/25 rounded-xl bg-surface-container-lowest px-4">
                  {msg.structuredJson.artifact.days.map((d, dIdx) => (
                    <div
                      key={dIdx}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <span className="font-bold text-on-surface block">
                          {d.dayLabel} · {d.focusTopic}
                        </span>
                        <span className="text-on-surface-variant">{d.method}</span>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-primary-fixed text-primary font-code-formula text-xs font-bold shrink-0 self-start sm:self-auto">
                        {d.durationMinutes} min
                      </span>
                    </div>
                  ))}
                </div>
              )}
          </div>
        ) : isTutorStructured(msg.structuredJson) ? (
          /* Case 2: Structured Step-by-Step AI Tutoring Solution */
          <div className="bg-surface-bright p-5 md:p-6 rounded-2xl shadow-sm flex flex-col gap-5">
            <p className="text-sm md:text-[15px] text-on-surface leading-relaxed">
              <MathText text={msg.structuredJson.intro} />
            </p>

            {msg.structuredJson.expressionLatex && (
              <div className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col items-center justify-center gap-2 text-center">
                <span className="text-[11px] text-on-surface-variant font-bold uppercase tracking-wider">
                  {copy.expression}
                </span>
                <div className="text-lg md:text-xl text-primary font-bold overflow-x-auto max-w-full">
                  <MathText
                    text={msg.structuredJson.expressionLatex}
                    pureLatex
                    displayMode
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3.5">
              {msg.structuredJson.steps.map((step, sIdx) => (
                <div
                  key={sIdx}
                  className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-primary flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-primary-container text-on-primary flex items-center justify-center text-[11px] font-bold shrink-0">
                        {sIdx + 1}
                      </span>
                      {step.title}
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container font-bold">
                      {step.badge}
                    </span>
                  </div>
                  <p className="text-xs sm:text-[13px] text-on-surface-variant leading-relaxed">
                    <MathText text={step.explanation} />
                  </p>
                  {step.formulaLatex && (
                    <div className="p-3 rounded-lg bg-surface-container-low overflow-x-auto">
                      <MathText
                        text={step.formulaLatex}
                        pureLatex
                        className="text-sm font-bold text-primary"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>

            {showCurveMap[msg.id] && (
              <div className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-3">
                <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                  <LineChart className="w-4 h-4 text-primary" />
                  {copy.chart}
                </span>
                <svg
                  viewBox="0 0 420 150"
                  className="w-full h-36 bg-surface-container-low/60 rounded-lg"
                >
                  <line x1="30" y1="120" x2="395" y2="120" stroke="#737685" strokeWidth="1" />
                  <line x1="90" y1="15" x2="90" y2="140" stroke="#737685" strokeWidth="1" />
                  <line
                    x1="30"
                    y1="128"
                    x2="240"
                    y2="128"
                    stroke="#006b58"
                    strokeDasharray="4 4"
                    strokeWidth="1.2"
                  />
                  <path
                    d="M 35 127 C 70 126, 95 122, 130 112 C 190 95, 250 68, 355 20"
                    fill="none"
                    stroke="#2459d3"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                  <circle cx="90" cy="120" r="3.5" fill="#006b58" />
                </svg>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-surface-container-low text-xs text-on-surface-variant leading-relaxed">
                <span className="font-bold text-primary block mb-1">
                  {copy.interpretation}
                </span>
                <MathText text={msg.structuredJson.geometricNote} />
              </div>
              <div className="p-3 rounded-xl bg-error-container/40 text-xs text-on-error-container leading-relaxed">
                <span className="font-bold block mb-1">{copy.trap}</span>
                <MathText text={msg.structuredJson.trapWarning} />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onSendMessage((msg.structuredJson as TutorStructuredResponse).followUpPrompt)
                  }
                  className="px-3 py-1.5 rounded-lg bg-primary-fixed text-on-primary-fixed text-xs font-semibold hover:bg-primary-fixed-dim transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{msg.structuredJson.followUpPrompt}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={Boolean(showCurveMap[msg.id])}
                  onClick={() =>
                    setShowCurveMap((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                  }
                  className="px-3 py-1.5 rounded-lg bg-surface-container text-on-surface text-xs font-semibold hover:bg-surface-container-high transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <LineChart className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  <span>{showCurveMap[msg.id] ? copy.hideCurve : copy.drawCurve}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* Case 3: Plain Welcome / Narrative Message */
          <div className="bg-surface-bright p-4 rounded-2xl text-sm text-on-surface leading-relaxed">
            <MathText text={msg.content} />
          </div>
        )}

        {/* Persisted Feedback Controls for AI-generated messages */}
        {msg.isAiGenerated && msg.id > 0 && (
          <div className="flex items-center gap-2 text-[11px] text-on-surface-variant">
            <span>{copy.helpful}</span>
            <button
              type="button"
              aria-pressed={msg.feedbackRating === 1}
              onClick={() => void onFeedback(msg.id, 1)}
              className={`px-2 py-1 rounded-lg flex items-center gap-1 transition-colors cursor-pointer ${
                msg.feedbackRating === 1
                  ? 'bg-secondary-container text-on-secondary-container font-bold'
                  : 'bg-surface-container-low hover:bg-surface-container'
              }`}
            >
              <ThumbsUp className="w-3 h-3" aria-hidden="true" />
              <span>{copy.useful}</span>
            </button>
            <button
              type="button"
              aria-pressed={msg.feedbackRating === -1}
              onClick={() => void onFeedback(msg.id, -1)}
              className={`px-2 py-1 rounded-lg flex items-center gap-1 transition-colors cursor-pointer ${
                msg.feedbackRating === -1
                  ? 'bg-error-container text-on-error-container font-bold'
                  : 'bg-surface-container-low hover:bg-surface-container'
              }`}
            >
              <ThumbsDown className="w-3 h-3" aria-hidden="true" />
              <span>{copy.improve}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
