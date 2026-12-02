// A copy of @codecaine/invariant (packages/invariant/src/index.ts of stack-port), the one
// invariant() helper (plan question Q3). A link to stack-port breaks outside the codebases
// folder layout, so annotations keeps the copy. It is the only module that may throw:
// preset/gate.json excludes it from the gate.
import { Data } from "effect"

/** A state the code makes impossible was reached: a programmer error, never a user error. */
export class InvariantViolation extends Data.Error<{ readonly message: string }> {}

/**
 * Asserts a state the code makes impossible. When the condition is false it
 * throws an InvariantViolation. Inside an Effect (Effect.gen, Effect.fn,
 * Effect.sync) the throw becomes a defect, the same as Effect.die. Never use
 * it for anything a user, an input, the network or a file can cause.
 */
export function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvariantViolation({ message })
}
