import { describe, expect, it } from "vitest";
import { MAX_PRIVATE_KEY_BYTES } from "@/lib/keys/limits";
import { keyUploadFormError } from "@/lib/keys/ui";

function pad(value: string, bytes: number): string {
  return value + " ".repeat(bytes - Buffer.byteLength(value));
}

describe("key upload form validation", () => {
  it("requires a key name and private key", () => {
    expect(keyUploadFormError({ name: "", privateKey: "key" })).toBe("keys.form.required");
    expect(keyUploadFormError({ name: "id_ed25519", privateKey: "" })).toBe("keys.form.required");
    expect(keyUploadFormError({ name: " ", privateKey: " " })).toBe("keys.form.required");
  });

  it("accepts exactly 64 KiB and rejects one byte above it", () => {
    const exact = pad("key", MAX_PRIVATE_KEY_BYTES);

    expect(keyUploadFormError({ name: "exact", privateKey: exact })).toBeNull();
    expect(keyUploadFormError({ name: "over", privateKey: `${exact} ` })).toBe(
      "keys.form.fileTooLarge",
    );
  });
});
