import { z } from 'zod';

export const loginBody = z.strictObject({
  email: z.string().trim().max(254),
  password: z.string().min(1).max(200),
});
export type LoginBody = z.infer<typeof loginBody>;
