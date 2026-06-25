import { env } from '../config/env.js';
import { parseSseStream } from '../lib/sse.js';
import { HttpError } from '../lib/errors.js';

export interface InvestigateRequest {
  investigation_id: string;
  org_id: string;
  question: string;
  scope: Record<string, unknown>;
}

/**
 * Call the Agent Engine's POST /investigate and yield its SSE events.
 * The engine streams typed events (step, tool_call, token, proposal, done).
 */
export async function* investigate(
  req: InvestigateRequest,
  signal?: AbortSignal,
): AsyncGenerator<{ event: string; data: unknown }> {
  const resp = await fetch(`${env.AGENT_ENGINE_URL}/investigate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'X-Internal-Secret': env.INTERNAL_API_SECRET,
    },
    body: JSON.stringify(req),
    signal,
  });
  if (!resp.ok || !resp.body) {
    throw new HttpError(502, 'agent_engine_error', `Agent Engine returned ${resp.status}`);
  }
  yield* parseSseStream(resp.body);
}
