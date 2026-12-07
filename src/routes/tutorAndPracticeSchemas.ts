import { Type } from '@google/genai';

export function createTutorSolveResponseSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      intro: { type: Type.STRING },
      expressionLatex: { type: Type.STRING },
      steps: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            badge: { type: Type.STRING },
            explanation: { type: Type.STRING },
            formulaLatex: { type: Type.STRING },
          },
          required: ['title', 'badge', 'explanation', 'formulaLatex'],
        },
      },
      geometricNote: { type: Type.STRING },
      trapWarning: { type: Type.STRING },
      followUpPrompt: { type: Type.STRING },
    },
    required: [
      'intro',
      'expressionLatex',
      'steps',
      'geometricNote',
      'trapWarning',
      'followUpPrompt',
    ],
  };
}

export function createArtifactResponseSchema(
  artifactType: 'QUIZ' | 'STUDY_PLAN' | 'REVISION_SCHEDULE'
) {
  if (artifactType === 'QUIZ') {
    return {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        subjectName: { type: Type.STRING },
        summary: { type: Type.STRING },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              questionType: { type: Type.STRING },
              prompt: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              correctIndex: { type: Type.INTEGER },
              explanation: { type: Type.STRING },
            },
            required: [
              'questionType',
              'prompt',
              'options',
              'correctIndex',
              'explanation',
            ],
          },
        },
      },
      required: ['title', 'subjectName', 'summary', 'questions'],
    };
  }

  if (artifactType === 'STUDY_PLAN') {
    return {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        summary: { type: Type.STRING },
        weeks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              weekLabel: { type: Type.STRING },
              focusGoal: { type: Type.STRING },
              keyChapters: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              practiceMilestone: { type: Type.STRING },
            },
            required: ['weekLabel', 'focusGoal', 'keyChapters', 'practiceMilestone'],
          },
        },
      },
      required: ['title', 'summary', 'weeks'],
    };
  }

  return {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      summary: { type: Type.STRING },
      days: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            dayLabel: { type: Type.STRING },
            durationMinutes: { type: Type.INTEGER },
            focusTopic: { type: Type.STRING },
            method: { type: Type.STRING },
          },
          required: ['dayLabel', 'durationMinutes', 'focusTopic', 'method'],
        },
      },
    },
    required: ['title', 'summary', 'days'],
  };
}

export function createPracticeHintResponseSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      hintText: { type: Type.STRING },
      keyFormulaLatex: { type: Type.STRING },
      socraticQuestion: { type: Type.STRING },
    },
    required: ['hintText', 'keyFormulaLatex', 'socraticQuestion'],
  };
}
