import { describe, expect, test } from "vitest";
import {
  PROMPT_LIMIT,
  canStart,
  isActive,
  orderProviders,
  providerCaption,
  providerLabel,
  providerName,
  statusTone,
  statusWord,
  type Provider,
} from "../src/client/lib/model";

const daytona: Provider = { id: "daytona", name: "Daytona", available: true };
const runner: Provider = { id: "runner", name: "runner", available: false };

describe("job states", () => {
  test("active statuses hold the thread", () => {
    expect(isActive("queued")).toBe(true);
    expect(isActive("running")).toBe(true);
    expect(isActive("cancelling")).toBe(true);
    expect(isActive("completed")).toBe(false);
    expect(isActive("failed")).toBe(false);
    expect(isActive("cancelled")).toBe(false);
  });

  test("every status gets a word, unknown ones capitalized", () => {
    expect(statusWord("queued")).toBe("Queued");
    expect(statusWord("cancelling")).toBe("Stopping");
    expect(statusWord("completed")).toBe("Completed");
    expect(statusWord("retrying")).toBe("Retrying");
  });

  test("tones match severity", () => {
    expect(statusTone("running")).toBe("active");
    expect(statusTone("completed")).toBe("done");
    expect(statusTone("failed")).toBe("failed");
    expect(statusTone("cancelled")).toBe("muted");
  });
});

describe("starting a run", () => {
  test("needs an online provider and a request within bounds", () => {
    expect(canStart("Fix the tests", daytona)).toBe(true);
    expect(canStart("Fix the tests", runner)).toBe(false);
    expect(canStart("Fix the tests", undefined)).toBe(false);
    expect(canStart("   ", daytona)).toBe(false);
    expect(canStart("a".repeat(PROMPT_LIMIT), daytona)).toBe(true);
    expect(canStart("a".repeat(PROMPT_LIMIT + 1), daytona)).toBe(false);
  });
});

describe("providers", () => {
  test("online providers come first, names stay stable", () => {
    expect(orderProviders([runner, daytona]).map((p) => p.id)).toEqual(["daytona", "runner"]);
    expect(orderProviders([daytona, runner]).map((p) => p.id)).toEqual(["daytona", "runner"]);
  });

  test("an unnamed provider shows its id capitalized", () => {
    expect(providerName(daytona)).toBe("Daytona");
    expect(providerName(runner)).toBe("Runner");
  });

  test("captions name the two agreed destinations only", () => {
    expect(providerCaption("daytona")).toBe("Disposable sandbox");
    expect(providerCaption("runner")).toBeUndefined();
    expect(providerCaption("other")).toBeUndefined();
  });

  test("a finished job names its provider even after the worker is gone", () => {
    expect(providerLabel("daytona", [daytona, runner])).toBe("Daytona");
    expect(providerLabel("daytona", [])).toBe("Daytona");
  });
});
