/**
 * Creates the first admin user and the device, then prints the device API key once.
 * Usage: npm run seed   (reads ../.env)
 * Safe to re-run: existing users/devices are left untouched.
 */
import { z } from 'zod';
import { connectDb, disconnectDb } from '../server/src/db.ts';
import { hashPassword } from '../server/src/modules/auth/service.ts';
import { Device } from '../server/src/modules/devices/model.ts';
import { generateDeviceKey } from '../server/src/modules/devices/service.ts';
import { User } from '../server/src/modules/users/model.ts';

const parsed = z
  .object({
    MONGODB_URI: z.string().min(1),
    SEED_ADMIN_NAME: z.string().min(1).default('Admin'),
    SEED_ADMIN_EMAIL: z.email(),
    SEED_ADMIN_PASSWORD: z.string().min(8, 'SEED_ADMIN_PASSWORD must be at least 8 characters'),
    SEED_DEVICE_ID: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/).default('ifeed-cage-01'),
    SEED_DEVICE_NAME: z.string().min(1).default('Cage 1'),
    SEED_DEVICE_LOCATION: z.string().default('Marinduque'),
  })
  .safeParse(process.env);
if (!parsed.success) {
  console.error(`Seed configuration is invalid:\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}
const cfg = parsed.data;

await connectDb(cfg.MONGODB_URI);
try {
  const email = cfg.SEED_ADMIN_EMAIL.toLowerCase();
  if (await User.exists({ email })) {
    console.log(`Admin ${email} already exists — skipped.`);
  } else {
    await User.create({
      name: cfg.SEED_ADMIN_NAME,
      email,
      role: 'admin',
      passwordHash: await hashPassword(cfg.SEED_ADMIN_PASSWORD),
    });
    console.log(`Created admin ${email}.`);
  }

  if (await Device.exists({ deviceId: cfg.SEED_DEVICE_ID })) {
    console.log(`Device ${cfg.SEED_DEVICE_ID} already exists — skipped. Rotate its key from Settings if you need a new one.`);
  } else {
    const { key, hash } = generateDeviceKey();
    await Device.create({
      deviceId: cfg.SEED_DEVICE_ID,
      name: cfg.SEED_DEVICE_NAME,
      location: cfg.SEED_DEVICE_LOCATION,
      apiKeyHash: hash,
    });
    console.log(`Created device ${cfg.SEED_DEVICE_ID}.`);
    console.log('\nDevice API key (shown ONCE — put it in the base node firmware and SIM_DEVICE_KEY):\n');
    console.log(`  ${key}\n`);
  }
} finally {
  await disconnectDb();
}
