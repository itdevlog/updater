import { z } from "zod";

const IPV4_OCTET = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const HOSTNAME_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const LOOKS_LIKE_IPV4 = /^\d+(?:\.\d+)*$/;
const KEY_FILE_NAME = /^[A-Za-z0-9._-]+$/;
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/=]{1,100}$/;

function isIpv4(value: string): boolean {
  const octets = value.split(".");
  return octets.length === 4 && octets.every((octet) => IPV4_OCTET.test(octet));
}

/**
 * Accepts a DNS hostname or a dotted IPv4 address. Whitespace, shell
 * metacharacters, ports and paths are intentionally rejected: the value is
 * passed to the SSH client and must never be interpreted by a shell.
 */
export function isValidHost(value: string): boolean {
  if (value.length === 0 || value.length > 253 || /\s/.test(value)) {
    return false;
  }

  if (LOOKS_LIKE_IPV4.test(value)) {
    return isIpv4(value);
  }

  if (
    value.startsWith("-") ||
    value.endsWith("-") ||
    value.startsWith(".") ||
    value.endsWith(".")
  ) {
    return false;
  }

  const labels = value.split(".");
  return labels.every((label) => label.length > 0 && HOSTNAME_LABEL.test(label));
}

export const hostSchema = z
  .string()
  .max(253, "Host must be at most 253 characters")
  .refine(
    isValidHost,
    "Host must be a hostname or IPv4 address without whitespace or shell characters",
  );

export const portSchema = z.coerce
  .number()
  .int("Port must be an integer")
  .min(1, "Port must be between 1 and 65535")
  .max(65535, "Port must be between 1 and 65535");

export const defaultPortSchema = portSchema.default(22);

export const usernameSchema = z
  .string()
  .max(32, "Username must be at most 32 characters")
  .regex(USERNAME, "Username contains unsupported characters");

export const keyFileSchema = z
  .string()
  .max(255, "Key filename is too long")
  .regex(KEY_FILE_NAME, "Key file must be a bare filename inside KEYS_DIR")
  .refine(
    (value) => value !== "." && value !== "..",
    "Key file must be a bare filename inside KEYS_DIR",
  );

export const nameSchema = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(100, "Name must be at most 100 characters");

export const tagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "Tags must not be empty")
      .max(32, "Tags must be at most 32 characters"),
  )
  .max(20, "A server can have at most 20 tags")
  .transform((tags) => [...new Set(tags)]);

export const defaultTagsSchema = tagsSchema.default([]);

export const fingerprintSchema = z
  .string()
  .trim()
  .regex(FINGERPRINT, "Host key fingerprint must be an OpenSSH SHA256 fingerprint");

export const serverFieldsSchema = z.object({
  name: nameSchema,
  host: hostSchema,
  port: defaultPortSchema,
  username: usernameSchema,
  keyFile: keyFileSchema,
  tags: defaultTagsSchema,
});

/** Full create payload. A server is only created with a confirmed host key. */
export const serverInputSchema = serverFieldsSchema.extend({
  hostKeyFingerprint: fingerprintSchema,
});

/** Connection check for a server that has not been saved yet. */
export const serverProbeSchema = serverFieldsSchema.pick({
  host: true,
  port: true,
  username: true,
  keyFile: true,
});

/**
 * Editable fields. The fingerprint is deliberately absent: it can only be
 * changed through the probe/confirm flow. Omitted optional fields are not
 * defaulted, so a patch never resets fields the caller did not send.
 */
export const serverPatchSchema = z.object({
  name: nameSchema.optional(),
  host: hostSchema.optional(),
  port: portSchema.optional(),
  username: usernameSchema.optional(),
  keyFile: keyFileSchema.optional(),
  tags: tagsSchema.optional(),
});

export const serverConfirmSchema = z.object({
  hostKeyFingerprint: fingerprintSchema,
});

export type ServerInput = z.infer<typeof serverInputSchema>;
export type ServerPatchInput = z.infer<typeof serverPatchSchema>;
export type ServerProbeInput = z.infer<typeof serverProbeSchema>;
