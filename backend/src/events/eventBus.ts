import { randomUUID } from 'node:crypto';
import type { DeadLetter, Delivery, DomainEvent, EventName, EventSource } from './types';

/**
 * InsureFlow event bus.
 *
 * - Producers `publish()` events; each event is appended to the log immediately.
 * - One FIFO queue; events are processed one at a time, in order.
 * - Before handlers run, every event is applied to the read-model (projection),
 *   so handlers always see up-to-date state.
 * - Each subscriber is a separate delivery: a failing handler is retried with
 *   exponential backoff, and after `maxAttempts` it goes to the dead-letter
 *   queue (DLQ). Other handlers of the same event are not affected.
 * - Handlers emit follow-up events through `ctx.emit`, which copies the
 *   correlationId and sets causationId, so every flow can be traced.
 */

export interface PublishMeta {
  correlationId?: string;
  causationId?: string | null;
  source?: EventSource;
  emittedBy?: string;
}

export interface HandlerContext {
  event: DomainEvent;
  emit: (name: EventName, payload: Record<string, any>) => DomainEvent;
}

export type Handler = (ctx: HandlerContext) => Promise<void> | void;

interface Subscription {
  name: string;
  eventName: EventName | '*';
  handler: Handler;
}

export type BusNotification =
  | { type: 'event'; event: DomainEvent }
  | { type: 'dead_letter'; deadLetter: DeadLetter }
  | { type: 'dead_letter_resolved'; deadLetterId: string };

export interface EventBusOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  /** Called for every new event, before handlers run (update read-models here). */
  project?: (event: DomainEvent) => void;
  /** Called whenever an event or the DLQ changes (persistence, SSE…). */
  onChange?: (n: BusNotification) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class EventBus {
  readonly log: DomainEvent[] = [];
  readonly deadLetters: DeadLetter[] = [];

  private queue: DomainEvent[] = [];
  private subs: Subscription[] = [];
  private processing = false;
  private idle: Promise<void> = Promise.resolve();
  private resolveIdle: (() => void) | null = null;
  private seq = 0;
  private faults = new Set<string>();
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;

  constructor(private readonly opts: EventBusOptions = {}) {
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.baseDelayMs = opts.baseDelayMs ?? 150;
  }

  /** Register a named handler. Use '*' to receive every event. */
  subscribe(eventName: EventName | '*', name: string, handler: Handler): void {
    this.subs.push({ name, eventName, handler });
  }

  handlers(): { name: string; eventName: string }[] {
    return this.subs.map(({ name, eventName }) => ({ name, eventName }));
  }

  publish(name: EventName, payload: Record<string, any>, meta: PublishMeta = {}): DomainEvent {
    const event: DomainEvent = {
      id: `EVT-${randomUUID().slice(0, 8).toUpperCase()}`,
      seq: ++this.seq,
      name,
      timestamp: new Date().toISOString(),
      correlationId: meta.correlationId ?? `COR-${randomUUID().slice(0, 8).toUpperCase()}`,
      causationId: meta.causationId ?? null,
      source: meta.source ?? 'system',
      ...(meta.emittedBy ? { emittedBy: meta.emittedBy } : {}),
      status: 'queued',
      deliveries: this.subscribersFor(name).map((s) => ({ handler: s.name, status: 'pending', attempts: 0 })),
      payload,
    };
    this.log.push(event);
    this.queue.push(event);
    this.notify({ type: 'event', event });
    void this.drain();
    return event;
  }

  /** Resolves once the queue is empty and nothing is processing. */
  async settle(): Promise<void> {
    while (this.processing || this.queue.length > 0) await this.idle;
  }

  /** Load a previously persisted log (no handlers run: the facts already happened). */
  restore(log: DomainEvent[], deadLetters: DeadLetter[]): void {
    this.log.length = 0;
    this.log.push(...log);
    this.deadLetters.length = 0;
    this.deadLetters.push(...deadLetters);
    this.seq = log.reduce((m, e) => Math.max(m, e.seq), 0);
  }

  reset(): void {
    this.restore([], []);
    this.queue = [];
  }

  // ─── Chaos engineering: make a handler fail on purpose ────────────────────
  setFault(handlerName: string, enabled: boolean): void {
    if (enabled) this.faults.add(handlerName);
    else this.faults.delete(handlerName);
  }

  faultsActive(): string[] {
    return [...this.faults];
  }

  /** Run a dead-lettered delivery again. Returns true if it succeeded. */
  async retryDeadLetter(deadLetterId: string): Promise<{ ok: boolean; error?: string }> {
    const dl = this.deadLetters.find((d) => d.id === deadLetterId);
    if (!dl) return { ok: false, error: 'Dead letter not found' };
    const event = this.log.find((e) => e.id === dl.eventId);
    const sub = this.subs.find(
      (s) => s.name === dl.handler && (s.eventName === dl.eventName || s.eventName === '*'),
    );
    if (!event || !sub) return { ok: false, error: 'Original event or handler no longer exists' };

    const delivery = event.deliveries.find((d) => d.handler === dl.handler);
    const result = await this.deliver(event, sub, delivery);
    if (!result.ok) {
      dl.attempts += result.attempts;
      dl.error = result.error ?? "Unknown error";
      dl.failedAt = new Date().toISOString();
      this.notify({ type: 'dead_letter', deadLetter: dl });
      return { ok: false, error: result.error };
    }

    this.deadLetters.splice(this.deadLetters.indexOf(dl), 1);
    if (delivery) delivery.status = 'recovered';
    if (event.deliveries.every((d) => d.status === 'processed' || d.status === 'recovered')) event.status = 'processed';
    this.notify({ type: 'dead_letter_resolved', deadLetterId });
    this.notify({ type: 'event', event });
    this.publish(
      'system.dead_letter_recovered',
      { deadLetterId, eventId: event.id, eventName: event.name, handler: dl.handler },
      { correlationId: event.correlationId, causationId: event.id, source: 'system' },
    );
    return { ok: true };
  }

  // ─── internals ─────────────────────────────────────────────────────────────
  private subscribersFor(name: EventName): Subscription[] {
    return this.subs.filter((s) => s.eventName === name || s.eventName === '*');
  }

  private notify(n: BusNotification): void {
    this.opts.onChange?.(n);
  }

  private async drain(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    this.idle = new Promise((r) => (this.resolveIdle = r));
    try {
      while (this.queue.length > 0) {
        const event = this.queue.shift()!;
        await this.process(event);
      }
    } finally {
      this.processing = false;
      this.resolveIdle?.();
    }
  }

  private async process(event: DomainEvent): Promise<void> {
    event.status = 'processing';
    this.opts.project?.(event);

    for (const sub of this.subscribersFor(event.name)) {
      const delivery = event.deliveries.find((d) => d.handler === sub.name);
      const result = await this.deliver(event, sub, delivery);
      if (!result.ok) {
        const dl: DeadLetter = {
          id: `DLQ-${randomUUID().slice(0, 6).toUpperCase()}`,
          eventId: event.id,
          eventName: event.name,
          correlationId: event.correlationId,
          handler: sub.name,
          error: result.error ?? 'Unknown error',
          attempts: result.attempts,
          failedAt: new Date().toISOString(),
        };
        this.deadLetters.push(dl);
        this.notify({ type: 'dead_letter', deadLetter: dl });
        this.publish(
          'system.dead_lettered',
          { deadLetterId: dl.id, eventId: event.id, eventName: event.name, handler: sub.name, error: dl.error },
          { correlationId: event.correlationId, causationId: event.id, source: 'system' },
        );
      }
    }

    event.status = event.deliveries.some((d) => d.status === 'failed') ? 'dead_lettered' : 'processed';
    this.notify({ type: 'event', event });
  }

  private async deliver(
    event: DomainEvent,
    sub: Subscription,
    delivery: Delivery | undefined,
  ): Promise<{ ok: boolean; attempts: number; error?: string }> {
    let lastError = '';
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      if (delivery) delivery.attempts += 1;
      try {
        if (this.faults.has(sub.name)) throw new Error(`${sub.name} is unavailable (chaos fault injected)`);
        await sub.handler({
          event,
          emit: (name, payload) =>
            this.publish(name, payload, {
              correlationId: event.correlationId,
              causationId: event.id,
              source: 'handler',
              emittedBy: sub.name,
            }),
        });
        if (delivery) {
          delivery.status = delivery.status === 'failed' ? 'recovered' : 'processed';
          delete delivery.error;
        }
        return { ok: true, attempts: attempt };
      } catch (err: any) {
        lastError = err?.message ?? String(err);
        if (attempt < this.maxAttempts) await sleep(this.baseDelayMs * 2 ** (attempt - 1));
      }
    }
    if (delivery) {
      delivery.status = 'failed';
      delivery.error = lastError;
    }
    return { ok: false, attempts: this.maxAttempts, error: lastError };
  }
}
