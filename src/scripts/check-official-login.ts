/* eslint-disable no-console */
// Diagnoses a failing login for the official account: shows which database
// this script is talking to (host only, no credentials) and whether the
// user exists, is verified, and accepts the password you give.
//   SPOTLY_OFFICIAL_PASSWORD='the-password' npm run seed:spotly:check
import 'reflect-metadata';
import * as bcrypt from 'bcrypt';
import { AppDataSource } from '../database/config/datasource';
import { User } from '../auth/entities/user.entity';
import { Business } from '../business/entities/business.entity';

async function main() {
  const email = (process.env.SPOTLY_OFFICIAL_EMAIL || 'hello@spotly.co.ke').toLowerCase();
  const password = process.env.SPOTLY_OFFICIAL_PASSWORD || '';
  const o: any = AppDataSource.options;
  let host = o.host as string | undefined;
  if (!host && typeof o.url === 'string') {
    try {
      host = new URL(o.url).host;
    } catch {
      host = '(unreadable url)';
    }
  }
  console.log(`Database host: ${host}`);
  await AppDataSource.initialize();
  const users = AppDataSource.getRepository(User);
  const rows = await users
    .createQueryBuilder('u')
    .where('lower(u.email) = :e', { e: email })
    .getMany();
  console.log(`Users matching ${email}: ${rows.length}`);
  for (const u of rows) {
    console.log(
      ` - id ${u.id} | stored email "${u.email}" | verified ${u.emailVerified} | has password ${!!u.passwordHash} | role ${u.role}`,
    );
    if (password && u.passwordHash) {
      console.log(`   password matches: ${await bcrypt.compare(password, u.passwordHash)}`);
    }
    const b = await AppDataSource.getRepository(Business).findOne({ where: { ownerId: u.id } });
    console.log(`   business: ${b ? `${b.name} | official ${b.isOfficial} | tier ${b.tier}` : 'none'}`);
  }
  console.log(`Total users in this database: ${await users.count()}`);
  await AppDataSource.destroy();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
