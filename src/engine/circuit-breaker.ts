/** State of a `CircuitBreaker`. */
export enum CircuitState {
  /** Requests flow normally. */
  Closed = 'closed',
  /** Requests are rejected until the cool-down ends. */
  Open = 'open',
  /** Cool-down ended: a single trial request decides whether to close or reopen. */
  HalfOpen = 'half-open',
}

/** Options of a `CircuitBreaker`. */
export interface CircuitBreakerOptions {
  /** Consecutive failures that open the circuit. */
  readonly failureThreshold: number;
  /** How long the circuit stays open before allowing a trial request. */
  readonly openDurationMs: number;
  readonly now: () => number;
}

/**
 * Stops calling an engine that keeps failing, so players get a fast error instead of
 * waiting for timeouts, and the engine gets room to recover.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly openDurationMs: number;
  private readonly now: () => number;
  private state: CircuitState = CircuitState.Closed;
  private consecutiveFailures = 0;
  private openedAt = 0;
  private isTrialInFlight = false;

  public constructor(options: CircuitBreakerOptions) {
    this.failureThreshold = options.failureThreshold;
    this.openDurationMs = options.openDurationMs;
    this.now = options.now;
  }

  /** Current state (moves from open to half-open only when a request is attempted). */
  public get currentState(): CircuitState {
    return this.state;
  }

  /**
   * Asks permission to send a request.
   *
   * After the cool-down, the first caller becomes the half-open trial; others are
   * rejected until that trial reports its outcome.
   */
  public tryAcquire(): boolean {
    if (this.state === CircuitState.Closed) {
      return true;
    }
    if (this.state === CircuitState.Open && this.now() - this.openedAt < this.openDurationMs) {
      return false;
    }
    if (this.isTrialInFlight) {
      return false;
    }

    this.state = CircuitState.HalfOpen;
    this.isTrialInFlight = true;
    return true;
  }

  /** The engine answered: close the circuit and forget past failures. */
  public recordSuccess(): void {
    this.state = CircuitState.Closed;
    this.consecutiveFailures = 0;
    this.isTrialInFlight = false;
  }

  /** The engine was unreachable or too slow. */
  public recordFailure(): void {
    this.isTrialInFlight = false;
    // Late failures of requests started before the circuit opened must not extend the cool-down.
    if (this.state === CircuitState.Open) {
      return;
    }
    if (this.state === CircuitState.HalfOpen) {
      this.open();
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.open();
    }
  }

  /** The request ended without telling anything about engine health (e.g. local rate limit). */
  public recordNeutral(): void {
    this.isTrialInFlight = false;
  }

  private open(): void {
    this.state = CircuitState.Open;
    this.openedAt = this.now();
    this.consecutiveFailures = 0;
  }
}
