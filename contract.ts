import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { effortPattern, modelPattern, roles } from "./roles.ts";

export const roleSchema = z.enum(roles);
export const environmentIdSchema = z.string().regex(/^env_[A-Za-z0-9_-]{1,100}$/);
const hostIdSchema = z.string().regex(/^host_[A-Za-z0-9_-]{1,100}$/);
export const overrideSchema = z.strictObject({
  model: z.union([z.literal(""), z.string().regex(modelPattern)]),
  effort: z.union([z.literal(""), z.string().regex(effortPattern)]),
});

export const contract = defineRpcContract({
  read: {
    input: z.strictObject({ role: roleSchema, hostId: hostIdSchema }),
    output: z.strictObject({
      override: overrideSchema.nullable(), // malformed stored data must not become a default
      legacy: z.boolean(),
    }),
  },
  clearEffort: {
    input: z.strictObject({ role: roleSchema, hostId: hostIdSchema, environmentId: environmentIdSchema }),
    output: overrideSchema,
  },
  save: {
    input: z.strictObject({
      role: roleSchema,
      override: overrideSchema,
      hostId: hostIdSchema,
      environmentId: environmentIdSchema,
      previewFamily: z.string().max(32).optional(),
    }),
    output: overrideSchema,
  },
});
