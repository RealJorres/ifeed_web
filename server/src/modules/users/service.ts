import { isDuplicateKeyError } from '../../db.ts';
import { HttpError } from '../../lib/http.ts';
import { hashPassword } from '../auth/service.ts';
import { User, toPublicUser, type UserRecord } from './model.ts';
import type { CreateUserBody, UpdateUserBody } from './schemas.ts';

export async function listUsers() {
  const users = await User.find().sort({ createdAt: 1 }).lean<UserRecord[]>();
  return users.map(toPublicUser);
}

export async function createUser(input: CreateUserBody) {
  try {
    const user = await User.create({
      name: input.name,
      email: input.email,
      role: input.role,
      passwordHash: await hashPassword(input.password),
    });
    return toPublicUser(user.toObject<UserRecord>());
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new HttpError(409, 'A user with this email already exists.');
    throw err;
  }
}

/** Users are deactivated, never deleted, so history keeps its references. */
export async function updateUser(actingUserId: string, id: string, input: UpdateUserBody) {
  if (id === actingUserId && (input.active === false || (input.role && input.role !== 'admin'))) {
    throw new HttpError(409, 'You cannot deactivate or demote your own account.');
  }
  const { password, ...fields } = input;
  const update = password ? { ...fields, passwordHash: await hashPassword(password) } : fields;
  const user = await User.findByIdAndUpdate(id, { $set: update }, { returnDocument: 'after' }).lean<UserRecord>();
  if (!user) throw new HttpError(404, 'User not found.');
  return toPublicUser(user);
}
