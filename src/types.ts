export type PageId =
  | 'dashboard'
  | 'ai-tutor'
  | 'exam-archive'
  | 'pdf-viewer'
  | 'practice-center'
  | 'active-exam'
  | 'my-learning'
  | 'my-progress'
  | 'achievements'
  | 'profile-settings'
  | 'admin-dashboard';

export type UserRole = 'STUDENT' | 'ADMIN';
export type EducationLevel = 'BEM' | 'BAC' | 'UNIVERSITY';
export type PlanTier = 'FREE' | 'STUDENT_PRO' | 'PREMIUM';

export type UiLang = 'ar' | 'fr' | 'en';

export type PedagogicDialect = 'ar' | 'fr' | 'en';
export type PedagogicTone = 'socratic' | 'direct' | 'darija';

export interface TutorStep {
  title: string;
  badge: string;
  explanation: string;
  formulaLatex: string;
}

export interface TutorStructuredResponse {
  intro: string;
  expressionLatex: string;
  steps: TutorStep[];
  geometricNote: string;
  trapWarning: string;
  followUpPrompt: string;
}

export interface TutorMessage {
  id: string;
  role: 'user' | 'assistant';
  timestamp: string;
  text: string;
  dir?: 'rtl' | 'ltr';
  imagePreview?: string;
  structured?: TutorStructuredResponse;
  latencyLabel?: string;
  hasGraph?: boolean;
}

export interface TutorSession {
  id: string;
  subjectTag: string;
  subjectFilter: string;
  dateLabel: string;
  title: string;
  preview: string;
  badgeText?: string;
  scorePill?: string;
  dialect: PedagogicDialect;
  tone: PedagogicTone;
  messages: TutorMessage[];
}

export interface ExamQuestion {
  id: string;
  number: string;
  arabicPrompt: string;
  frenchPrompt: string;
  points: string;
  steps: TutorStep[];
  baremeBreakdown: { step: string; pts: string; note: string }[];
  commonTraps: string[];
  inspectorNote: string;
}

export interface ExamExercise {
  id: string;
  arabicLabel: string;
  title: string;
  points: string;
  preambleArabic: string;
  preambleFormulaLatex?: string;
  questions: ExamQuestion[];
}

export interface ExamPaper {
  id: string;
  program: 'BAC' | 'BEM' | 'University';
  year: number;
  session: 'Session Normale' | 'Session Rattrapage';
  subject: string;
  subjectKey: string;
  branch: string;
  coeff: number;
  duration: string;
  difficultyLabel: string;
  difficultyScore: number;
  difficultyBars: number;
  topics: string[];
  solvedCount: number;
  hasMinistryCorrection: boolean;
  hasAiDeepDive: boolean;
  sujetLabel: string;
  wilayaCenter: string;
  exercises: ExamExercise[];
}

export interface PracticeQuestion {
  id: string;
  topicKey: string;
  topicTitle: string;
  subject: string;
  sourceTag: string;
  difficulty: string;
  preamble: string;
  formulaLatex: string;
  questionText: string;
  options: { label: 'A' | 'B' | 'C' | 'D'; latex: string }[];
  correctOption: 'A' | 'B' | 'C' | 'D';
  diagnosticSteps: {
    title: string;
    tag: string;
    description: string;
    formula: string;
  }[];
  trapTip: string;
}

export interface FlashcardItem {
  id: string;
  subject: string;
  chapter: string;
  frontTitle: string;
  frontLatex: string;
  backExplanation: string;
  arabicMnemonic: string;
}

export interface WilayaCenter {
  code: string;
  name: string;
  lycee: string;
  subtitle: string;
  difficulty: number;
  difficultyLabel: string;
  solvedCount: string;
  description: string;
  sessionTag: string;
  sujetCode: string;
}

export interface RoadmapUnit {
  id: string;
  title: string;
  status: 'mastered' | 'in_progress' | 'locked' | 'remediation';
  masteryPercent: number;
  statusBadge: string;
  metaNote: string;
  description: string;
  estimatedMinutes: number;
}

export interface SubjectRoadmap {
  key: string;
  shortName: string;
  arabicName?: string;
  fullName: string;
  coeff: number;
  progress: number;
  chaptersLabel: string;
  iconSymbol: string;
  accentColor: 'primary' | 'secondary' | 'error';
  units: RoadmapUnit[];
}

export interface StudentProfile {
  fullName: string;
  arabicName: string;
  shortName: string;
  email: string;
  phone: string;
  wilaya: string;
  lycee: string;
  examCenter: string;
  matricule: string;
  branch: string;
  creditsDzd: number;
  planName: string;
  planPrice: string;
  aiQuotaPercent: number;
  aiUsedToday?: number;
  aiDailyLimit?: number;
  aiIsUnlimited?: boolean;
  targetGrade: number;
  preferredDialect: 'mixte' | 'french' | 'arabic';
  pedagogicStyle: 'rigorous' | 'socratic' | 'concise';
  autoOcrBareme: boolean;
  darkFormulaMode: boolean;
  notifications: {
    onecDates: boolean;
    weeklyAnalytics: boolean;
    ebbinghausReminders: boolean;
    wilayaRankings: boolean;
  };
  role?: UserRole;
  educationLevel?: EducationLevel;
  academicYear?: string;
  dailyGoalMinutes?: number;
  studyStreakDays?: number;
  planTier?: PlanTier;
  onboardingCompleted?: boolean;
  avatarUrl?: string;
}

export interface SimulationConfig {
  wilaya: WilayaCenter;
  subject: string;
  coeff: number;
  durationLabel: string;
  durationSeconds: number;
  mode: 'strict' | 'guided';
  inputMethod: 'ocr' | 'latex' | 'HANDWRITTEN_OCR' | 'DIGITAL_TYPED';
  sujetChoice?: 1 | 2;
  reportLang: 'ar_fr' | 'fr' | 'ar';
}
