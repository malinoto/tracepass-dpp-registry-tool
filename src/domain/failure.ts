/**
 * Why a call to the Registry or to TracePass did not work, as far as the tool must know to
 * decide what to do next.
 */
export const FAILURE_KINDS = [
  /** The key, the account or its rights were not accepted. A person must act. */
  "access",
  /** Nobody answered, or the service is busy. It is tried again later. */
  "unavailable",
  /** The submission itself was refused; `codes` says why. */
  "refused",
  /** The service answered, but not with a decision. The same request is sent again later. */
  "undecided",
] as const;

/** One kind of failure. */
export type FailureKind = (typeof FAILURE_KINDS)[number];

/**
 * A failed call. Its message is written for the person who runs the tool and never holds a
 * key, a passphrase, a signed sign-in, a token or a request body.
 */
export class CallFailure extends Error {
  /**
   * Create the failure.
   * @param kind what the tool does about it
   * @param message a sentence for the person who runs the tool
   * @param codes the service's own codes
   */
  public constructor(
    public readonly kind: FailureKind,
    message: string,
    public readonly codes: readonly string[] = [],
  ) {
    super(message);
    this.name = "CallFailure";
  }
}
