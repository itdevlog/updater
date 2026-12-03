import { isIP } from "node:net";
import { z } from "zod";

const MAX_HOST_LENGTH = 253;
const MAX_NAME_LENGTH = 100;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 32;
const MAX_USERNAME_LENGTH = 64;
const MAX_KEY_FILE_LENGTH = 255;

const HOSTNAME_LABEL = "(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)";
const HOSTNAME = new RegExp(`^${HOSTNAME_LABEL}(?:\\.${HOSTNAME_LABEL})*$`);
const USERNAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const KEY_FILE = /^[A-Za-z0-9._-]+$/;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

function noControlCharacters(value: string): boolean {
  return !/[\0\r\n\t]/.test(value);
}

/**
 * A host is an IP literal or a DNS name. Whitespace, path separators, users,
 * shell metacharacters and any other injection-shaped text are rejected before
 * the value can reach SSH.
 */
function isSafeHost(value: string): boolean {
  if (value.length === 0 || value.length > MAX_HOST_LENGTH) {
    return false;
  }
  if (/\s/.test(value) || value.includes("\0")) {
    return false;
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    return isIP(value.slice(1, -1)) === 6;
  }
  if (isIP(value) !== 0) {
    return true;
  }

  return HOSTNAME.test(value);
}

export const hostSchema = z
  .string()
  .refine(noControlCharacters, "must not contain control characters")
  .trim()
  .refine(isSafeHost, "must be a valid host name or IP address")
  .transform(normalizeHost);

/** Brackets are presentation only; store one unbracketed canonical IPv6 value. */
function normalizeHost(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}
export const portSchema = z.number().int().min(1).max(65_535);
export const usernameSchema = z
  .string()
  .refine(noControlCharacters, "must not contain control characters")
  .trim()
  .max(MAX_USERNAME_LENGTH)
  .regex(USERNAME, "must be a valid SSH username");
export const keyFileSchema = z
  .string()
  .refine(noControlCharacters, "must not contain control characters")
  .trim()
  .max(MAX_KEY_FILE_LENGTH)
  .regex(KEY_FILE, "must be a key file name inside the keys directory")
  .refine((value) => value !== "." && value !== "..", "must be a key file name");
export const nameSchema = z
  .string()
  .refine(noControlCharacters, "must not contain control characters")
  .trim()
  .min(1)
  .max(MAX_NAME_LENGTH);
export const tagsSchema = z
  .array(
    z
      .string()
      .refine(noControlCharacters, "must not contain control characters")
      .trim()
      .min(1)
      .max(MAX_TAG_LENGTH),
  )
  .max(MAX_TAGS)
  .transform((tags) => [...new Set(tags)]);

export const fingerprintSchema = z
  .string()
  .trim()
  .regex(FINGERPRINT, "must be a full SHA256 host key fingerprint");

const MAX_PASSWORD_BYTES = 1024;

export const authMethodSchema = z.enum(["key", "password"]);

/**
 * Passwords are never trimmed: spaces and punctuation can be significant.
 * Empty values are handled by the mode-specific refinements below so an empty
 * password on PATCH can mean "keep the stored password".
 */
export const passwordSchema = z
  .string()
  .refine((value) => !value.includes("\0"), "must not contain NUL")
  .refine(
    (value) => new TextEncoder().encode(value).byteLength <= MAX_PASSWORD_BYTES,
    `must be at most ${MAX_PASSWORD_BYTES} UTF-8 bytes`,
  );

const serverFields = {
  name: nameSchema,
  host: hostSchema,
  port: portSchema.default(22),
  username: usernameSchema,
  authMethod: authMethodSchema.default("key"),
  keyFile: keyFileSchema.optional(),
  password: passwordSchema.optional(),
  tags: tagsSchema.default([]),
};

function validateCreateAuth(
  input: {
    authMethod: "key" | "password";
    keyFile?: string;
    password?: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (input.authMethod === "key") {
    if (input.keyFile === undefined || input.keyFile.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["keyFile"],
        message: "a key file is required for key authentication",
      });
    }
    if (input.password !== undefined && input.password.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["password"],
        message: "a password must not be supplied for key authentication",
      });
    }
    return;
  }

  if (input.password === undefined || input.password.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["password"],
      message: "a password is required for password authentication",
    });
  }
  if (input.keyFile !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["keyFile"],
      message: "a key file must not be supplied for password authentication",
    });
  }
}

/**
 * Editable server fields. `hostKeyFingerprint` is deliberately not part of this
 * schema: it only enters through the explicit probe/confirm contract.
 */
export const serverInputSchema = z.object(serverFields).strict().superRefine(validateCreateAuth);

export const serverCreateSchema = z
  .object({
    ...serverFields,
    hostKeyFingerprint: fingerprintSchema,
  })
  .strict()
  .superRefine(validateCreateAuth);

export const serverPatchSchema = z
  .object({
    name: nameSchema.optional(),
    host: hostSchema.optional(),
    port: portSchema.optional(),
    username: usernameSchema.optional(),
    authMethod: authMethodSchema.optional(),
    keyFile: keyFileSchema.optional(),
    password: passwordSchema.optional(),
    tags: tagsSchema.optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, "patch must contain at least one field")
  .superRefine((patch, ctx) => {
    const passwordSupplied = patch.password !== undefined && patch.password.length > 0;

    if (patch.authMethod === "key" && passwordSupplied) {
      ctx.addIssue({
        code: "custom",
        path: ["password"],
        message: "a password must not be supplied for key authentication",
      });
    }
    if (patch.authMethod === "password" && patch.keyFile !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["keyFile"],
        message: "a key file must not be supplied for password authentication",
      });
    }
    if (patch.keyFile !== undefined && passwordSupplied) {
      ctx.addIssue({
        code: "custom",
        path: ["keyFile"],
        message: "key and password credentials are mutually exclusive",
      });
    }
  });

export const serverProbeSchema = z
  .object({
    host: hostSchema,
    port: portSchema.default(22),
    username: usernameSchema,
  })
  .strict();

export const serverConfirmSchema = z
  .object({
    hostKeyFingerprint: fingerprintSchema,
  })
  .strict();

export const serverIdSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export type ServerInput = z.input<typeof serverInputSchema>;
export type ServerCreateInput = z.infer<typeof serverCreateSchema>;
export type ServerPatchInput = z.infer<typeof serverPatchSchema>;
export type ServerProbeInput = z.infer<typeof serverProbeSchema>;
export type ServerConfirmInput = z.infer<typeof serverConfirmSchema>;
