// Health check - no authentication required
export const onRequestGet = async () => {
  return new Response(
    JSON.stringify({ ok: true, service: 'fahamni-api', timestamp: new Date().toISOString() }),
    { headers: { 'content-type': 'application/json' } }
  );
};

export const onRequestHead = async () => {
  return new Response(null, { status: 200 });
};
