import { describe, expect, it } from "vitest";
import { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";
import { UpdaterError } from "@/lib/errors";

describe("shellQuote", () => {
  it("escapes single quotes with POSIX single-quote syntax", () => {
    expect(shellQuote("a'b;$(id)")).toBe("'a'\\''b;$(id)'");
  });

  it("quotes an empty string as an empty literal", () => {
    expect(shellQuote("")).toBe("''");
  });

  it("keeps shell metacharacters inside one quoted string", () => {
    const quoted = shellQuote("; rm -rf / && $(reboot) `id` | cat");

    expect(quoted).toBe("'; rm -rf / && $(reboot) `id` | cat'");
    expect(quoted.startsWith("'")).toBe(true);
    expect(quoted.endsWith("'")).toBe(true);
  });
});

describe("assertSafeAbsolutePath", () => {
  it("accepts an absolute normalized path", () => {
    expect(assertSafeAbsolutePath("/srv/app", "repoPath")).toBe("/srv/app");
  });

  it("rejects paths that could escape or subvert shell usage", () => {
    expectInvalid("relative/path", "repoPath");
    expectInvalid("/srv/../etc", "repoPath");
    expectInvalid("/srv/./app", "repoPath");
    expectInvalid("/srv/app\0evil", "repoPath");
    expectInvalid("", "repoPath");
  });
});

function expectInvalid(value: string, field: string): void {
  try {
    assertSafeAbsolutePath(value, field);
  } catch (error) {
    expect(error).toBeInstanceOf(UpdaterError);
    expect((error as UpdaterError).code).toBe("CONFIG_INVALID");
    expect((error as UpdaterError).message).toContain(field);
    return;
  }

  throw new Error(`Expected ${JSON.stringify(value)} to be rejected`);
}
