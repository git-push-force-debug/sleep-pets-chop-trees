// Talks to ElevenLabs for the paid voice. The secret key stays here, on our server.

/** One thing that was said during a call. */
export interface SpokenLine {
  role: 'user' | 'agent';
  text: string;
  saidAt: Date;
}

interface CallRecord {
  agent_id: string;
  status: string;
  metadata: { start_time_unix_secs: number };
  transcript: { role: 'user' | 'agent'; message: string | null; time_in_call_secs: number }[];
}

export type ElevenLabsClient = ReturnType<typeof createElevenLabsClient>;

export function createElevenLabsClient(cfg: { apiKey: string; agentId: string }, fetchImpl: typeof fetch = fetch) {
  async function get<T>(path: string): Promise<T> {
    const res = await fetchImpl(`https://api.elevenlabs.io/v1/convai/${path}`, {
      headers: { 'xi-api-key': cfg.apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ElevenLabs answered ${res.status}`);
    return res.json() as Promise<T>;
  }

  return {
    /** A one-time pass that lets one browser join one call. */
    async callToken(): Promise<string> {
      return (await get<{ token: string }>(`conversation/token?agent_id=${cfg.agentId}`)).token;
    },

    /** What was said in a finished call, or null if it is not ready or not one of Pip's calls. */
    async finishedCall(conversationId: string): Promise<SpokenLine[] | null> {
      const call = await get<CallRecord>(`conversations/${conversationId}`);
      if (call.agent_id !== cfg.agentId || call.status !== 'done') return null;
      return call.transcript
        // ElevenLabs writes "..." when the player stays quiet.
        .filter((line) => line.message?.trim() && line.message.trim() !== '...')
        .map((line, i) => ({
          role: line.role,
          text: line.message!.trim(),
          // Adding i (milliseconds) keeps lines from the same second in order.
          saidAt: new Date((call.metadata.start_time_unix_secs + line.time_in_call_secs) * 1000 + i),
        }));
    },
  };
}
