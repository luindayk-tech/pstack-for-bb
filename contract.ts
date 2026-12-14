import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { effortPattern, modelPattern } from './roles.ts';
import { profileIds, profiles } from './profiles.ts';
export const environmentIdSchema = z.string().regex(/^env_[A-Za-z0-9_-]{1,100}$/);
export const profileSchema = z.enum(profileIds);
export const overrideSchema = z.strictObject({ model: z.union([z.literal(''), z.string().regex(modelPattern)]), effort: z.union([z.literal(''), z.string().regex(effortPattern)]) });
export const overridesSchema = z.array(overrideSchema).max(16);
const setting = z.strictObject({ profile: profileSchema, overrides: overridesSchema }).superRefine(({ profile, overrides }, ctx) => {
  if (!profiles[profile].panel && overrides.length > 1) ctx.addIssue({ code: 'custom', message: 'This profile supports one model.' });
});
export const contract = defineRpcContract({
  read: { input: z.strictObject({ profile: profileSchema }), output: overridesSchema.nullable() },
  save: { input: setting, output: overridesSchema },
});
