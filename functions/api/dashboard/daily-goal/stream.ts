import { createD1Db, authenticateRequestWithDb, errorResponse } from '../../_shared.ts';
import { getDailyStudyGoalSnapshotD1 } from './snapshotD1.ts';

const POLL_INTERVAL_MS = 15_000;
const MAX_STREAM_MS = 30 * 60 * 1000; // bounded connection lifetime
const HEARTBEAT_MS = 15_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    let closed = false;
    let lastSnapshot = '';

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        const write = (chunk: string) => {
          if (closed) return;
          controller.enqueue(encoder.encode(chunk));
        };

        const close = () => {
          if (closed) return;
          closed = true;
          try { controller.close(); } catch { /* ignore */ }
        };

        void (async () => {
          const startedAt = Date.now();
          let lastErrorAt = 0;

          while (!closed && Date.now() - startedAt < MAX_STREAM_MS) {
            try {
              const snapshot = await getDailyStudyGoalSnapshotD1(db, token.uid, new Date());
              const serialized = JSON.stringify(snapshot);
              if (serialized !== lastSnapshot) {
                lastSnapshot = serialized;
                write(`event: ${lastSnapshot ? 'snapshot' : 'snapshot'}\ndata: ${serialized}\n\n`);
              }
              write(': heartbeat\n\n');
              lastErrorAt = 0;
            } catch {
              // Transient D1 failure: keep the stream alive but back off.
              if (Date.now() - lastErrorAt > 60_000) {
                write('event: error\ndata: {"code":"STREAM_UNAVAILABLE"}\n\n');
                lastErrorAt = Date.now();
              }
            }
            await sleep(POLL_INTERVAL_MS);
          }
          close();
        })();

        // Cancel when the client goes away (fetch body reader cancelled).
        // ReadableStream cancel is invoked by the runtime on disconnect.
        (stream as any).cancel = () => { closed = true; };
      },
      cancel() {
        closed = true;
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    });
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
