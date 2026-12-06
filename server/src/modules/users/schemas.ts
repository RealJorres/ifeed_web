import { z } from 'zod';
import { ROLES } from './model.ts';

const name = z.string().trim().min(1).max(100);
const password = z.string().min(8, 'Password must be at least 8 characters').max(200);

export const userIdParams = z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/, 'Invalid user id') });
export type UserIdParams = z.infer<typeof userIdParams>;

export const createUserBody = z.strictObject({
  name,
  email: z.email().max(254),
  password,
  role: z.enum(ROLES),
});
export type CreateUserBody = z.infer<typeof createUserBody>;

export const updateUserBody = z
  .strictObject({
    name: name.optional(),
    role: z.enum(ROLES).optional(),
    active: z.boolean().optional(),
    password: password.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Nothing to update');
export type UpdateUserBody = z.infer<typeof updateUserBody>;
