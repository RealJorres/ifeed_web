import type { Role } from '../modules/users/model.ts';
import type { DeviceRecord } from '../modules/devices/model.ts';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      device?: DeviceRecord;
    }
  }
}
