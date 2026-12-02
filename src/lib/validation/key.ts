import { z } from "zod";
import { keyFileSchema } from "./server";

export const keyUploadSchema = z
  .object({
    name: keyFileSchema,
    // The store enforces the exact UTF-8 byte cap; apiHandler caps the whole
    // request at 128 KiB so oversized bodies never reach the JSON parser.
    privateKey: z.string().min(1),
    // Passphrases are not trimmed: spaces are part of the secret. An empty
    // string is interpreted as "no passphrase" by the key store.
    passphrase: z.string().optional(),
  })
  .strict();

export const keyNameSchema = z.object({
  name: keyFileSchema,
});

export type KeyUploadInput = z.infer<typeof keyUploadSchema>;
