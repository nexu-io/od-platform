type Failure = "downstream_closed" | "upstream_connect_error" | "upstream_error" | "drain_timeout";

export class GameForwardObservation {
  private readonly started: number;
  readonly retried: boolean;
  private connection: "unassigned" | "new" | "reused" = "unassigned";
  private connected = false;
  private sent = false;
  private waitingSince?: number;
  private headersAt?: number;
  private failure?: Failure;
  private failedAt?: number;

  constructor(previous?: GameForwardObservation) {
    this.started = previous?.started ?? performance.now();
    this.retried = !!previous;
  }

  assigned(reused: boolean) {
    if (!this.failure) this.connection = reused ? "reused" : "new";
  }

  connect() {
    if (this.failure) return;
    this.connected = true;
    if (this.sent) this.waitingSince = performance.now();
  }

  finishUpload() {
    if (this.failure) return;
    this.sent = true;
    if (this.connected && this.headersAt === undefined) this.waitingSince = performance.now();
  }

  headers() {
    if (!this.failure) this.headersAt = performance.now();
  }

  fail(reason: "downstream_closed" | "upstream_error" | "drain_timeout") {
    if (this.failure) return;
    this.failure =
      reason === "upstream_error" && !this.connected ? "upstream_connect_error" : reason;
    this.failedAt = performance.now();
  }

  fields(detailed = true) {
    return {
      termination_reason: this.failure ?? null,
      ...(detailed && {
        upstream_retried: this.retried,
        upstream_duration_ms: (this.headersAt ?? this.failedAt ?? performance.now()) - this.started,
      }),
      upstream_socket: this.connection,
      upstream_phase:
        this.headersAt !== undefined
          ? "headers_received"
          : !this.connected
            ? "connecting"
            : this.sent
              ? "waiting_headers"
              : "sending_request",
      upstream_header_wait_ms:
        this.waitingSince === undefined
          ? null
          : (this.headersAt ?? this.failedAt ?? performance.now()) - this.waitingSince,
    };
  }
}
