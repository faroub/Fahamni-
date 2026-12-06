export type AdminTab = 'overview' | 'students' | 'exams' | 'content' | 'taxonomy' | 'billing_audit';

export interface AdminOverviewData {
  kpis: {
    totalUsers: number;
    adminCount: number;
    studentCount: number;
    activeUsers: number;
    totalExams: number;
    publishedExams: number;
    totalDocuments: number;
    totalCourses: number;
    totalLessons: number;
    totalExercises: number;
    totalQuizAttempts: number;
    avgPracticeAccuracy: number;
    totalRevenueDzd: number;
    totalPayments: number;
  };
  aiAnalytics: {
    totalConversations: number;
    totalAssistantReplies: number;
    repliesLast24h: number;
    totalTokensEstimate: number;
    positiveFeedback: number;
    negativeFeedback: number;
    topAiSubjects: { subject: string; count: number }[];
  };
  planDistribution: {
    FREE: number;
    STUDENT_PRO: number;
    PREMIUM: number;
  };
  students: {
    uid: string;
    email: string;
    fullName: string;
    arabicName: string;
    role: 'STUDENT' | 'ADMIN';
    isActive: boolean;
    educationLevel: string;
    branch: string;
    wilaya: string;
    planTier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
    creditsDzd: number;
    studyStreakDays: number;
    createdAt: string;
  }[];
  recentPayments: {
    id: number;
    referenceCode: string;
    provider: string;
    amountDzd: number;
    currency: string;
    status: string;
    userEmail: string;
    userName: string;
    createdAt: string;
  }[];
  recentAudits: {
    id: number;
    actorUid: string | null;
    action: string;
    entityType: string;
    entityId: string | null;
    createdAt: string;
  }[];
}

export interface AdminContentCatalog {
  levels: { id: number; code: string; name: string; arabicName: string }[];
  branches: { id: number; levelId: number; code: string; name: string; arabicName: string }[];
  subjects: { id: number; code: string; name: string; arabicName: string; coefficient: number }[];
  universities: { id: number; code: string; name: string; arabicName: string; wilaya: string; city: string }[];
  exams: {
    id: number;
    slug: string;
    title: string;
    program: string;
    year: number;
    sessionLabel: string;
    subjectName: string;
    verificationStatus: string;
    publicationStatus: string;
    hasUploadedPdf: boolean;
    viewCount: number;
    downloadCount: number;
  }[];
  courses: {
    id: number;
    slug: string;
    title: string;
    arabicTitle: string;
    subjectName: string;
    estimatedMinutes: number;
    lessonCount: number;
    isPublished: boolean;
  }[];
  exercises: {
    id: number;
    subjectName: string;
    exerciseType: string;
    difficulty: string;
    sourceTag: string;
    promptPreview: string;
    points: number;
    isPublished: boolean;
  }[];
}

export interface AdminDocumentRow {
  id: number;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Prefix: string;
  visibility: string;
  uploaderName: string;
  uploaderEmail: string;
  createdAt: string;
  linkedTo: { examId: number; examTitle: string; linkKind: string }[];
}

export interface AdminExamOption {
  id: number;
  slug: string;
  title: string;
  program: string;
  year: number;
  hasUploadedOriginal: boolean;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
