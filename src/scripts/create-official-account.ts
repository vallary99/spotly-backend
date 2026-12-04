/* eslint-disable no-console */
// Creates (or repairs) the official Spotly account without needing access to
// its inbox: the user is created already verified, with a password you choose.
//
// Run once, after the migrations:
//   SPOTLY_OFFICIAL_PASSWORD='choose-a-strong-password' npm run seed:spotly
// Optional: SPOTLY_OFFICIAL_EMAIL (default hello@spotly.co.ke). Use the same
// NODE_ENV/env file as your migrations so it hits the right database.
import 'reflect-metadata';
import * as bcrypt from 'bcrypt';
import { AppDataSource } from '../database/config/datasource';
import { User, UserRole } from '../auth/entities/user.entity';
import { Business, BusinessType, ListingStatus, SubscriptionTier } from '../business/entities/business.entity';

async function main() {
  const email = (process.env.SPOTLY_OFFICIAL_EMAIL || 'hello@spotly.co.ke').toLowerCase();
  const password = process.env.SPOTLY_OFFICIAL_PASSWORD;
  if (!password || password.length < 10) {
    throw new Error('Set SPOTLY_OFFICIAL_PASSWORD to a password of at least 10 characters.');
  }
  await AppDataSource.initialize();
  const users = AppDataSource.getRepository(User);
  const businesses = AppDataSource.getRepository(Business);

  let user = await users.findOne({ where: { email } });
  const passwordHash = await bcrypt.hash(password, 10);
  if (!user) {
    user = await users.save(
      users.create({ email, name: 'Spotly', passwordHash, emailVerified: true, authProvider: 'email', role: UserRole.BUSINESS_OWNER }),
    );
    console.log(`Created user ${email}`);
  } else {
    await users.update(user.id, { passwordHash, emailVerified: true, emailVerificationToken: null, emailVerificationExpiresAt: null });
    console.log(`Updated existing user ${email} (password reset, marked verified)`);
  }

  let business = await businesses.findOne({ where: { ownerId: user.id } });
  if (!business) {
    business = await businesses.save(
      businesses.create({
        ownerId: user.id,
        name: 'Spotly',
        slug: 'spotly',
        type: BusinessType.EXPERIENCE_HOST,
        categories: [],
        city: 'Nairobi',
        description: 'The official Spotly account. Finding the best places and experiences in Nairobi.',
        email,
        isOfficial: true,
        tier: SubscriptionTier.PREMIUM, // no gallery limits for Spotly itself
        listingStatus: ListingStatus.ACTIVE,
      }),
    );
    console.log('Created the Spotly business');
  } else {
    await businesses.update(business.id, { isOfficial: true, tier: SubscriptionTier.PREMIUM, listingStatus: ListingStatus.ACTIVE });
    console.log('Marked the existing business as official');
  }
  console.log('Done. Log in to the web app with this email and password, then add the Spotly logo as the profile photo from the dashboard.');
  await AppDataSource.destroy();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
