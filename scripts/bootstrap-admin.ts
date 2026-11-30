import 'dotenv/config';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import {
  bootstrapFirstAdministrator,
  getAdminBootstrapConfig,
  getOrCreateUserAccount,
} from '../src/db/users.ts';

/**
 * Explicit, auditable operator CLI for provisioning the very first FAHAMNI
 * administrator account.
 *
 * Usage:
 *   ADMIN_BOOTSTRAP_EMAIL="admin@domain.dz" \
 *   ADMIN_BOOTSTRAP_TOKEN="<high-entropy-24+-char-secret>" \
 *   npx tsx scripts/bootstrap-admin.ts <firebase-uid>
 *
 * Fails closed if bootstrap env configuration is missing, the Firebase user is
 * disabled/unverified, the email does not match ADMIN_BOOTSTRAP_EMAIL, or an
 * active administrator already exists in PostgreSQL.
 */
async function main() {
  const uid = String(process.argv[2] || '').trim();
  if (!uid) {
    console.error('Usage: npx tsx scripts/bootstrap-admin.ts <firebase-uid>');
    process.exit(1);
  }

  const config = getAdminBootstrapConfig();
  if (!config) {
    console.error(
      'Bootstrap configuration missing: set ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_TOKEN (>= 24 chars).'
    );
    process.exit(1);
  }

  const fbUser = await adminAuth.getUser(uid);
  if (fbUser.disabled) {
    console.error('Refusing to bootstrap a disabled Firebase user.');
    process.exit(1);
  }
  if (!fbUser.email || !fbUser.emailVerified) {
    console.error('Refusing to bootstrap a Firebase user without a verified email address.');
    process.exit(1);
  }

  await getOrCreateUserAccount({
    uid: fbUser.uid,
    email: fbUser.email,
    emailVerified: true,
    displayName: fbUser.displayName ?? undefined,
    photoURL: fbUser.photoURL ?? undefined,
  });

  const promoted = await bootstrapFirstAdministrator({
    actorUid: fbUser.uid,
    actorEmail: fbUser.email,
    emailVerified: true,
    bootstrapToken: config.token,
  });

  console.log(
    `First administrator provisioned and audited successfully: uid=${promoted.uid}, email=${promoted.email}, role=${promoted.role}`
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Administrator bootstrap failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
