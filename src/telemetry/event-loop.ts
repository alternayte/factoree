/** How long one piece of work may hold the event loop before it lets other requests run. */
const MAX_HOLD_MS = 10;

/**
 * docs/specs/read-transcripts.md, DI-21.592. Lets webhooks and health probes run between the steps
 * of a long piece of work in the API: `if (pause.due()) await pause.rest()`.
 */
export class EventLoopPause {
  private since = Date.now();

  due(): boolean {
    return Date.now() - this.since >= MAX_HOLD_MS;
  }

  async rest(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.since = Date.now();
  }
}
