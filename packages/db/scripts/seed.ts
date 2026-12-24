// Platform Super Admin provision script. Runs as hms_migrator.
// Seeds or updates the platform super-admin (operator) credentials only.
// Real hospital organizations and organization admins are created via the Platform Portal.
import "dotenv/config";
import { hashPassword, passwordProblem, temporaryPassword } from "@hms/auth";
import { createAdminDb } from "../src";

const ADMIN_EMAIL = (process.env["PLATFORM_ADMIN_EMAIL"] ?? process.env["SUPERADMIN_EMAIL"] ?? "admin@swasthya.io").trim().toLowerCase();
const ADMIN_PHONE = process.env["PLATFORM_ADMIN_PHONE"] ?? process.env["SUPERADMIN_PHONE"] ?? "9000000000";
// No default password: this repository is public, so a built-in one would open every installation that forgot to change it.
const GIVEN = process.env["PLATFORM_ADMIN_PASSWORD"] ?? process.env["SUPERADMIN_PASSWORD"];
const problem = GIVEN === undefined ? null : passwordProblem(GIVEN, [ADMIN_EMAIL, ADMIN_PHONE]);
if (problem) { console.error(`PLATFORM_ADMIN_PASSWORD: ${problem}`); process.exit(1); }
const ADMIN_NAME = process.env["PLATFORM_ADMIN_NAME"] ?? "Swasthya Platform Admin";

const db = createAdminDb();

async function seedPlatformAdmin() {
  let identity = await db.identity.findFirst({
    where: { OR: [{ email: ADMIN_EMAIL }, { phone: ADMIN_PHONE }] },
  });
  // Running the seed again without a password leaves the one in use alone.
  const password = GIVEN ?? (identity?.passwordHash ? undefined : temporaryPassword());
  const secret = password ? { passwordHash: await hashPassword(password), mustChangePassword: GIVEN === undefined } : {};

  if (identity) {
    identity = await db.identity.update({
      where: { id: identity.id },
      data: { email: ADMIN_EMAIL, phone: ADMIN_PHONE, fullName: ADMIN_NAME, ...secret },
    });
  } else {
    identity = await db.identity.create({
      data: { email: ADMIN_EMAIL, phone: ADMIN_PHONE, fullName: ADMIN_NAME, ...secret },
    });
  }

  // For an operator who has lost both their phone and their recovery codes: they set the second step up again at the next sign-in.
  if (process.env["PLATFORM_ADMIN_RESET_SECOND_STEP"] === "true") {
    await db.identityMfa.deleteMany({ where: { identityId: identity.id } });
    console.log("Two-step sign-in was reset for this operator.");
  }
  if (password) await db.session.updateMany({ where: { identityId: identity.id, endedAt: null }, data: { endedAt: new Date(), endedReason: "password_changed" } });

  await db.platformAdmin.upsert({
    where: { identityId: identity.id },
    update: {},
    create: { identityId: identity.id },
  });
  console.log("=================================================");
  console.log(" Platform Super Admin ready:");
  console.log(` Email:    ${ADMIN_EMAIL}`);
  if (GIVEN) console.log(" Password: the one you set in PLATFORM_ADMIN_PASSWORD");
  else if (password) console.log(` Password: ${password} (shown once; you will be asked to change it)`);
  else console.log(" Password: unchanged");
  console.log("=================================================");
  console.log("Sign in at the Platform Admin portal with email and password.");
}

async function main() {
  await seedPlatformAdmin();
}

main()
  .catch((e) => {
    console.error("Failed to seed platform admin:", e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
