/** The test Registry's real answers to a registration of one demo battery. */
import { describe, expect, it } from "vitest";
import { resultOf, type Submission } from "../src/domain/submission.js";
import {
  acceptedAnswer,
  itemsAnswer,
  taskAnswer,
} from "../src/infrastructure/registry/registry-answers.js";
import answers from "./fixtures/acceptance-first-registration.json" with { type: "json" };

const upi = "https://id.tracepass.eu/01/99999999999997/21/6B27A0000001";
const submission: Submission = {
  id: "000000000000000000000001",
  idempotencyKey: "k",
  registryRequest: {
    productGroup: "BATTERIES",
    productSubGroup: "EVB",
    submissionItems: [{ uniqueProductIdentifier: upi, granularity: "item" }],
  },
};

describe("answers of the real test Registry", () => {
  it("are all understood", () => {
    expect(acceptedAnswer.parse(answers.accepted).taskId).toBeTruthy();
    expect(taskAnswer.parse(answers.taskPending).status).toBe("PENDING");
    expect(taskAnswer.parse(answers.taskCompleted).outcome?.outcomeResult).toBe("SUCCEEDED");
  });

  it("mean one registered battery", () => {
    const items = itemsAnswer.parse(answers.items).content;
    expect(resultOf(submission, { status: "COMPLETED", outcome: "SUCCEEDED", items })).toEqual({
      state: "registered",
      passports: [{ upi, registrationId: "URI-ZGCY-YFQ7-7QJY-6RMV-HTSV-W" }],
    });
  });

  it("a success without every registration number is not taken as registered", () => {
    const task = { status: "COMPLETED", outcome: "SUCCEEDED" } as const;
    expect(resultOf(submission, { ...task, items: [] })).toBeNull();
    expect(resultOf(submission, { ...task, items: [{ upi, errorCodes: [] }] })).toBeNull();
    const complete = { upi, errorCodes: [], registrationId: "URI-1" };
    expect(resultOf(submission, { status: "COMPLETED", items: [complete] })).toBeNull();
    const other = { upi: "https://other", errorCodes: [], registrationId: "URI-1" };
    expect(resultOf(submission, { ...task, items: [other] })).toBeNull();
  });
});
