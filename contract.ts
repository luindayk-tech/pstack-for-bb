import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { effortPattern, modelPattern, roles } from "./roles.ts";

export const roleSchema = z.enum(roles);
export const environmentIdSchema = z.string().regex(/^env_[A-Za-z0-9_-]{1,100}$/);
export const overrideSchema = z.strictObject({
  model: z.union([z.literal(""), z.string().regex(modelPattern)]),
  effort: z.union([z.literal(""), z.string().regex(effortPattern)]),
});

export const contract = defineRpcContract({
  read: {
    input: z.strictObject({ role: roleSchema }),
    output: overrideSchema.nullable(), // null means malformed stored data; never treat it as default
  },
  save: {
    input: z.strictObject({
      role: roleSchema,
      override: overrideSchema,
      environmentId: environmentIdSchema.optional(),
      previewFamily: z.string().max(32).optional(),
    }),
    output: overrideSchema,
  },
});
