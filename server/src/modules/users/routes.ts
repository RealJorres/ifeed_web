import { Router } from 'express';
import { currentUser } from '../../middleware/auth.ts';
import { requireRole } from '../../middleware/requireRole.ts';
import { validate } from '../../middleware/validate.ts';
import {
  createUserBody,
  updateUserBody,
  userIdParams,
  type CreateUserBody,
  type UpdateUserBody,
  type UserIdParams,
} from './schemas.ts';
import { createUser, listUsers, updateUser } from './service.ts';

export const userRoutes = Router();

userRoutes.use('/users', requireRole('admin'));

userRoutes.get('/users', validate({}), async (_req, res) => {
  res.json({ users: await listUsers() });
});

userRoutes.post('/users', validate({ body: createUserBody }), async (req, res) => {
  const user = await createUser(req.body as CreateUserBody);
  req.log.info({ userId: user.id, role: user.role }, 'user created');
  res.status(201).json({ user });
});

userRoutes.patch('/users/:id', validate({ params: userIdParams, body: updateUserBody }), async (req, res) => {
  const { id } = req.params as UserIdParams;
  const user = await updateUser(currentUser(req).id, id, req.body as UpdateUserBody);
  req.log.info({ userId: user.id }, 'user updated');
  res.json({ user });
});
