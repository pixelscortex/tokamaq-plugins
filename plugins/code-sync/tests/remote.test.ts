import { expect, test } from "bun:test";
import { withoutRemoteCredentials } from "../src/remote";

test("strips HTTPS user information without changing the repository address", () => {
  expect(withoutRemoteCredentials("https://fixture:synthetic%40value@example.test:8443/org/repo.git"))
    .toBe("https://example.test:8443/org/repo.git");
  expect(withoutRemoteCredentials("https://fixture@example.test/org/@repo"))
    .toBe("https://example.test/org/@repo");
  expect(withoutRemoteCredentials("git@example.test:org/repo.git")).toBe("git@example.test:org/repo.git");
});
