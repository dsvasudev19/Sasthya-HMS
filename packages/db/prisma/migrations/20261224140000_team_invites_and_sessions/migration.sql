-- People join a hospital by accepting an invitation, reset their own passwords, and hold sessions the server can end at once.

-- One row per sign-in on one device. Access tokens carry its id, so ending the row stops the token as well as the refresh cookie.
CREATE TABLE "platform"."sessions" (
    "id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "tenant_id" UUID,
    "kind" TEXT NOT NULL,
    "client" TEXT NOT NULL DEFAULT 'web',
    "user_agent" TEXT,
    "ip" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_active_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "ended_reason" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sessions_kind_chk" CHECK ("kind" IN ('staff', 'platform', 'patient')),
    CONSTRAINT "sessions_client_chk" CHECK ("client" IN ('web', 'mobile')),
    CONSTRAINT "sessions_tenant_chk" CHECK (("kind" = 'staff') = ("tenant_id" IS NOT NULL)),
    CONSTRAINT "sessions_ended_chk" CHECK (("ended_at" IS NULL) = ("ended_reason" IS NULL))
);
CREATE INDEX "sessions_identity_id_ended_at_idx" ON "platform"."sessions"("identity_id", "ended_at");
CREATE INDEX "sessions_tenant_id_idx" ON "platform"."sessions"("tenant_id");
ALTER TABLE "platform"."sessions" ADD CONSTRAINT "sessions_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "platform"."identities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "platform"."sessions" ADD CONSTRAINT "sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Everyone who is signed in stays signed in: each refresh-token family becomes a session with the same id. Which device it was is not known,
-- so these count as mobile (the longer idle limit) and as active now; web browsers move to the web limit at their next sign-in.
INSERT INTO "platform"."sessions" ("id", "identity_id", "tenant_id", "kind", "client", "created_at", "last_active_at", "expires_at", "ended_at", "ended_reason")
SELECT "family_id", (array_agg("identity_id"))[1], (array_agg("tenant_id"))[1], CASE WHEN bool_or("tenant_id" IS NOT NULL) THEN 'staff' ELSE 'platform' END, 'mobile',
       min("created_at"), CURRENT_TIMESTAMP, max("expires_at"),
       CASE WHEN bool_or("revoked_at" IS NOT NULL) OR max("expires_at") < CURRENT_TIMESTAMP THEN COALESCE(max("revoked_at"), max("expires_at")) END,
       CASE WHEN bool_or("revoked_at" IS NOT NULL) OR max("expires_at") < CURRENT_TIMESTAMP THEN 'signed_out' END
FROM "platform"."refresh_tokens" GROUP BY "family_id";
ALTER TABLE "platform"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_family_id_fkey" FOREIGN KEY ("family_id") REFERENCES "platform"."sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An offer to join a hospital. The link and the one-time password are kept only as hashes; the person decides whether to accept.
CREATE TABLE "platform"."staff_invites" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "full_name" TEXT NOT NULL,
    "roles" TEXT[] NOT NULL,
    "branch_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "token_hash" TEXT NOT NULL,
    "password_hash" TEXT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "invited_by" UUID NOT NULL,
    "by_operator" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMPTZ(3),
    "accepted_by" UUID,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "staff_invites_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "staff_invites_contact_chk" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL),
    CONSTRAINT "staff_invites_roles_chk" CHECK (cardinality("roles") > 0),
    CONSTRAINT "staff_invites_accepted_chk" CHECK (("accepted_at" IS NULL) = ("accepted_by" IS NULL)),
    CONSTRAINT "staff_invites_outcome_chk" CHECK ("accepted_at" IS NULL OR "revoked_at" IS NULL)
);
CREATE UNIQUE INDEX "staff_invites_token_hash_key" ON "platform"."staff_invites"("token_hash");
CREATE INDEX "staff_invites_tenant_id_created_at_idx" ON "platform"."staff_invites"("tenant_id", "created_at");
CREATE INDEX "staff_invites_phone_idx" ON "platform"."staff_invites"("phone");
CREATE INDEX "staff_invites_email_idx" ON "platform"."staff_invites"("email");
ALTER TABLE "platform"."staff_invites" ADD CONSTRAINT "staff_invites_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "platform"."tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A link somebody started for a person so they can choose a new password. Works once, for a short time.
CREATE TABLE "platform"."password_resets" (
    "id" UUID NOT NULL,
    "identity_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "tenant_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "by_operator" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "password_resets_token_hash_key" ON "platform"."password_resets"("token_hash");
CREATE INDEX "password_resets_identity_id_created_at_idx" ON "platform"."password_resets"("identity_id", "created_at");
ALTER TABLE "platform"."password_resets" ADD CONSTRAINT "password_resets_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "platform"."identities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A code sent to an email address or mobile number to show that the person asking can read it: joining a hospital, signing up, choosing a new
-- password, or changing a sign-in detail. The purpose is part of the hash, so a code asked for one thing never works for another.
CREATE TABLE "platform"."contact_codes" (
    "id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "identity_id" UUID,
    "channel" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "contact_codes_purpose_chk" CHECK ("purpose" IN ('INVITE', 'SIGNUP', 'CONTACT', 'RESET')),
    CONSTRAINT "contact_codes_channel_chk" CHECK ("channel" IN ('EMAIL', 'PHONE'))
);
CREATE INDEX "contact_codes_value_created_at_idx" ON "platform"."contact_codes"("value", "created_at");
CREATE INDEX "contact_codes_identity_id_idx" ON "platform"."contact_codes"("identity_id");
ALTER TABLE "platform"."contact_codes" ADD CONSTRAINT "contact_codes_identity_id_fkey" FOREIGN KEY ("identity_id") REFERENCES "platform"."identities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Counters for wrong passwords and codes, shared by every API server. The key is a hash; no phone number or address is stored here.
CREATE TABLE "platform"."auth_throttles" (
    "key" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "window_ends_at" TIMESTAMPTZ(3) NOT NULL,
    "blocked_until" TIMESTAMPTZ(3),

    CONSTRAINT "auth_throttles_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "auth_throttles_window_ends_at_idx" ON "platform"."auth_throttles"("window_ends_at");

-- What a hospital calls this person, and whether their access is paused. Both belong to the membership, not to the person's own account.
ALTER TABLE "platform"."tenant_memberships" ADD COLUMN "display_name" TEXT;
ALTER TABLE "platform"."tenant_memberships" ADD COLUMN "paused_at" TIMESTAMPTZ(3);

-- How long a sign-in may sit unused before the server ends it. Phones have their own lock, so the staff app gets a working day.
ALTER TABLE "platform"."tenant_security" ADD COLUMN "idle_minutes" INTEGER NOT NULL DEFAULT 15;
ALTER TABLE "platform"."tenant_security" ADD COLUMN "mobile_idle_minutes" INTEGER NOT NULL DEFAULT 720;
ALTER TABLE "platform"."tenant_security" ADD CONSTRAINT "tenant_security_idle_chk" CHECK ("idle_minutes" BETWEEN 5 AND 240 AND "mobile_idle_minutes" BETWEEN 60 AND 10080);

-- Inserts and updates come from the default privileges; these are the tables where finished rows are cleared away or a counter is reset.
GRANT DELETE ON "platform"."sessions", "platform"."password_resets", "platform"."contact_codes", "platform"."auth_throttles" TO "hms_app";
