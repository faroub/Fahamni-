import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MODEL_NAME = 'gemini-4-hydrogen';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function cleanBase64(raw: string): string {
  const idx = raw.indexOf(',');
  return idx !== -1 ? raw.slice(idx + 1) : raw;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      model: MODEL_NAME,
      configured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.post('/api/tutor/solve', async (req, res) => {
    try {
      const {
        message,
        subject = 'Mathématiques',
        dialect = 'ar',
        tone = 'direct',
        history = [],
        imageBase64,
        imageMimeType,
        examContext,
      } = req.body ?? {};

      if ((!message || typeof message !== 'string' || !message.trim()) && !imageBase64) {
        return res.status(400).json({ error: 'Please provide a question or upload an exercise photo.' });
      }

      const ai = getAiClient();

      const dialectInstruction =
        dialect === 'ar'
          ? 'Respond primarily in Algerian pedagogical Arabic (blend of clear Fusha and warm Algerian Darija terms where helpful) alongside standard French mathematical symbols/LaTeX used in Algerian BAC 3AS.'
          : dialect === 'fr'
            ? 'Respond in crisp academic French matching the Algerian Ministry (ONEC) BAC 3AS correction standard, keeping Arabic subject tags when useful.'
            : 'Respond in clear English STEM terminology while explicitly referencing Algerian ONEC BAC 3AS methodology.';

      const toneInstruction =
        tone === 'socratic'
          ? 'Adopt a Socratic coaching tone: guide the student step by step, ask probing verification checkpoints, and explain why each theorem applies.'
          : tone === 'darija'
            ? 'Adopt a friendly Algerian Darija + French STEM tutoring style like a supportive lycée professor in Algiers.'
            : 'Adopt a direct, structured, high-precision ONEC official mark-scheme style.';

      const systemInstruction = `You are FAHAMNI (فهمني), an expert Algerian BAC (3AS Sciences Expérimentales) & BEM academic tutor compliant with the Algerian Ministry of National Education (ONEC) official curriculum and barème (0.25 pt precision).
Subject focus: ${subject}.
${dialectInstruction}
${toneInstruction}
${examContext ? `Active exam question context: ${examContext}` : ''}
Always format math formulas using standard LaTeX wrapped in $...$ for inline formulas inside prose, and provide clean pure LaTeX (without outer $ delimiters) in expressionLatex and formulaLatex fields. Keep explanations thorough yet concise.`;

      const historyText = Array.isArray(history) && history.length > 0
        ? history
            .slice(-6)
            .map((h: { role?: string; text?: string }) => `${h.role === 'user' ? 'Student' : 'Tutor'}: ${h.text ?? ''}`)
            .join('\n')
        : '';

      const promptText = [
        historyText ? `Recent conversation:\n${historyText}\n` : '',
        `Student request: ${message?.trim() || 'Analyze the uploaded exercise image and solve it step-by-step according to the Algerian BAC ONEC barème.'}`,
      ]
        .filter(Boolean)
        .join('\n');

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imageBase64 && typeof imageBase64 === 'string') {
        parts.push({
          inlineData: {
            mimeType: typeof imageMimeType === 'string' && imageMimeType ? imageMimeType : 'image/jpeg',
            data: cleanBase64(imageBase64),
          },
        });
      }
      parts.push({ text: promptText });

      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: { parts },
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              intro: {
                type: Type.STRING,
                description: 'Warm bilingual opening acknowledging the exact BAC/3AS concept.',
              },
              expressionLatex: {
                type: Type.STRING,
                description: 'Main target formula or equation in pure LaTeX without $ delimiters.',
              },
              steps: {
                type: Type.ARRAY,
                description: '2 to 4 structured ONEC solution steps.',
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    badge: { type: Type.STRING },
                    explanation: { type: Type.STRING },
                    formulaLatex: {
                      type: Type.STRING,
                      description: 'Key calculation line in pure LaTeX without $ delimiters.',
                    },
                  },
                  required: ['title', 'badge', 'explanation', 'formulaLatex'],
                },
              },
              geometricNote: {
                type: Type.STRING,
                description: 'Graphical, physical, or biological interpretation aligned with ONEC standards.',
              },
              trapWarning: {
                type: Type.STRING,
                description: 'Common BAC exam mistake or barème point-loss trap to avoid.',
              },
              followUpPrompt: {
                type: Type.STRING,
                description: 'Short suggested next question for the student.',
              },
            },
            required: ['intro', 'expressionLatex', 'steps', 'geometricNote', 'trapWarning', 'followUpPrompt'],
          },
        },
      });

      const rawText = response.text;
      if (!rawText) {
        return res.status(502).json({ error: 'Empty response returned by Gemini API.' });
      }

      const parsed = JSON.parse(rawText);
      return res.json(parsed);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to generate AI tutor response.';
      const status = message.includes('GEMINI_API_KEY') ? 500 : 502;
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/practice/hint', async (req, res) => {
    try {
      const { questionPrompt, subject = 'Mathématiques', userAttempt = '' } = req.body ?? {};
      if (!questionPrompt || typeof questionPrompt !== 'string') {
        return res.status(400).json({ error: 'questionPrompt is required.' });
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: `Question (${subject}): ${questionPrompt}\nStudent draft attempt: ${userAttempt || 'None yet'}\nGive a concise Socratic hint in French + Arabic mathematical terms WITHOUT revealing the final answer letter or final numeric result.`,
        config: {
          systemInstruction:
            'You are FAHAMNI Practice Hint Engine for Algerian BAC 3AS. Guide the student toward the right theorem or formula without giving away the final answer.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              hint: { type: Type.STRING },
              keyConcept: { type: Type.STRING },
              trapToAvoid: { type: Type.STRING },
            },
            required: ['hint', 'keyConcept', 'trapToAvoid'],
          },
        },
      });

      if (!response.text) {
        return res.status(502).json({ error: 'Empty hint response from Gemini API.' });
      }
      return res.json(JSON.parse(response.text));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to generate hint.';
      const status = message.includes('GEMINI_API_KEY') ? 500 : 502;
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/exam/grade', async (req, res) => {
    try {
      const {
        exerciseTitle,
        questionPrompt,
        baremePts = 4,
        studentAnswer = '',
        imageBase64,
        imageMimeType,
      } = req.body ?? {};

      if ((!studentAnswer || !studentAnswer.trim()) && !imageBase64) {
        return res.status(400).json({ error: 'Write your solution draft or upload a handwritten sheet photo first.' });
      }

      const ai = getAiClient();

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imageBase64 && typeof imageBase64 === 'string') {
        parts.push({
          inlineData: {
            mimeType: typeof imageMimeType === 'string' && imageMimeType ? imageMimeType : 'image/jpeg',
            data: cleanBase64(imageBase64),
          },
        });
      }

      parts.push({
        text: `Grade this Algerian 3AS BAC Blanc student copy strictly using ONEC 0.25 pt increments.
Exercise: ${exerciseTitle ?? 'BAC Blanc Exercise'} (Max ${baremePts} pts)
Prompt: ${questionPrompt ?? ''}
Student Written Draft: ${studentAnswer || '[See uploaded handwritten sheet image]'}`,
      });

      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: { parts },
        config: {
          systemInstruction:
            'You are an official Algerian ONEC BAC examiner AI. Grade student solutions fairly in 0.25-point increments, identifying earned barème criteria, missing justification steps, and practical advice in French + Arabic/Darija.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              score: { type: Type.NUMBER },
              maxScore: { type: Type.NUMBER },
              criteria: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    awarded: { type: Type.NUMBER },
                    max: { type: Type.NUMBER },
                    comment: { type: Type.STRING },
                  },
                  required: ['label', 'awarded', 'max', 'comment'],
                },
              },
              feedbackDarijaFr: { type: Type.STRING },
              missingSteps: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['score', 'maxScore', 'criteria', 'feedbackDarijaFr', 'missingSteps'],
          },
        },
      });

      if (!response.text) {
        return res.status(502).json({ error: 'Empty grading response from Gemini API.' });
      }
      return res.json(JSON.parse(response.text));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to grade student copy.';
      const status = message.includes('GEMINI_API_KEY') ? 500 : 502;
      return res.status(status).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`FAHAMNI server running at http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start FAHAMNI server:', err);
  process.exit(1);
});
