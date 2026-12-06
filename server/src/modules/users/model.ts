import mongoose, { Schema, type Types } from 'mongoose';

export const ROLES = ['admin', 'staff', 'technician'] as const;
export type Role = (typeof ROLES)[number];

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, required: true },
    active: { type: Boolean, required: true, default: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export interface UserRecord {
  _id: Types.ObjectId;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  createdAt: Date;
}

export const User = mongoose.model('User', userSchema);

/** The only shape of a user that ever leaves the server. */
export function toPublicUser(user: UserRecord) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt,
  };
}
