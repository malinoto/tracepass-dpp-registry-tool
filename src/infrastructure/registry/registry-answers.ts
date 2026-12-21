/**
 * The Registry's answers, checked before they are used. The shapes follow its OpenAPI 2.0.0;
 * in practice it also sends `null` for an absent value.
 */
import { z } from "zod";
import type { RegistryTask } from "../../domain/submission.js";

const text = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);

/** The answer of the sign-in service. */
export const tokenAnswer = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});

/** The answer to an accepted submission. */
export const acceptedAnswer = z.object({ taskId: z.string().min(1) });

/** A task without its items. */
export const taskAnswer = z.object({
  status: z.enum(["PENDING", "PROCESSING", "COMPLETED", "ERROR"]),
  outcome: z.object({ outcomeResult: text }).nullish(),
});

const item = z
  .object({
    outcomeDetails: z.array(z.object({ code: text })).nullish(),
    specificTaskItemData: z.object({
      uniqueProductIdentifier: z.string().min(1),
      uniqueRegistrationIdentifier: text,
    }),
  })
  .transform((raw): RegistryTask["items"][number] => ({
    upi: raw.specificTaskItemData.uniqueProductIdentifier,
    errorCodes: (raw.outcomeDetails ?? []).flatMap((d) => (d.code ? [d.code] : [])),
    registrationId: raw.specificTaskItemData.uniqueRegistrationIdentifier,
  }));

/** One page of a task's items. */
export const itemsAnswer = z.object({ content: z.array(item), totalElements: z.number() });

const CODE_KEYS = ["errorCode", "code", "subCode"];
const DEEPEST = 5;

/**
 * Collect the error codes of a refusal. They sit at different depths in different answers.
 * @param body the answer
 * @returns every distinct code
 */
export function codesIn(body: unknown): string[] {
  const codes = new Set<string>();
  const walk = (value: unknown, depth: number): void => {
    if (depth > DEEPEST || typeof value !== "object" || value === null) return;
    for (const [key, inner] of Object.entries(value)) {
      if (typeof inner === "string" && CODE_KEYS.includes(key)) codes.add(inner);
      walk(inner, depth + 1);
    }
  };
  walk(body, 0);
  return [...codes];
}
