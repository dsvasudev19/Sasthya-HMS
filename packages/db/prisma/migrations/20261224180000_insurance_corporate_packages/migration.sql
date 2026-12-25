-- Insurance a TPA desk can run on, company credit, and procedure and health-check packages.
-- Money rule kept throughout: hms.payments holds money that was received and nothing else. What settles a bill without money arriving
-- (tax the payer deducted, an amount written off) goes to hms.invoice_credits, so every collection total stays what was collected.

ALTER TYPE "hms"."InvoiceSource" ADD VALUE IF NOT EXISTS 'PACKAGE';

-- ═════════ Payers and policies ═════════
ALTER TABLE "hms"."payers"
  ADD COLUMN "checklist" JSONB NOT NULL DEFAULT '[]',      -- [{key, label, stage, required}], written by the hospital; none are supplied
  ADD COLUMN "query_days" INTEGER;                         -- how long this payer allows for answering a query, if the hospital has noted it
ALTER TABLE "hms"."payers" ADD CONSTRAINT "payers_desk_chk" CHECK (jsonb_typeof("checklist") = 'array' AND ("query_days" IS NULL OR "query_days" BETWEEN 0 AND 90));

ALTER TABLE "hms"."patient_policies"
  ADD COLUMN "insurer_name" TEXT,                          -- the company that carries the risk, when the payer is its TPA
  ADD COLUMN "holder_name" TEXT,
  ADD COLUMN "relationship" TEXT,
  ADD COLUMN "valid_from" DATE,
  ADD COLUMN "floater" BOOLEAN NOT NULL DEFAULT false,     -- one sum insured shared by everybody on the same policy number
  ADD COLUMN "room_rent_limit_paise" INTEGER,
  ADD COLUMN "copay_percent" INTEGER,
  ADD COLUMN "deductible_paise" INTEGER,
  ADD COLUMN "sub_limits" JSONB NOT NULL DEFAULT '[]',     -- [{label, amountPaise}]
  ADD COLUMN "waiting_note" TEXT,
  ADD COLUMN "card_document_id" UUID,
  ADD COLUMN "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
-- NOT VALID: rows from before these rules are left as they are; every new or changed row is checked.
ALTER TABLE "hms"."patient_policies" ADD CONSTRAINT "patient_policies_terms_chk" CHECK (
  ("valid_from" IS NULL OR "valid_until" IS NULL OR "valid_until" >= "valid_from")
  AND ("sum_insured_paise" IS NULL OR "sum_insured_paise" >= 0) AND ("room_rent_limit_paise" IS NULL OR "room_rent_limit_paise" >= 0)
  AND ("copay_percent" IS NULL OR "copay_percent" BETWEEN 0 AND 100) AND ("deductible_paise" IS NULL OR "deductible_paise" >= 0)
  AND ("relationship" IS NULL OR "relationship" IN ('SELF', 'SPOUSE', 'CHILD', 'PARENT', 'OTHER')) AND jsonb_typeof("sub_limits") = 'array') NOT VALID;
ALTER TABLE "hms"."patient_policies" ADD CONSTRAINT "patient_policies_tenant_id_card_document_id_fkey" FOREIGN KEY ("tenant_id", "card_document_id") REFERENCES "hms"."documents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "patient_policies_tenant_id_payer_id_policy_no_idx" ON "hms"."patient_policies"("tenant_id", "payer_id", "policy_no");

-- ═════════ Claims ═════════
ALTER TABLE "hms"."claims"
  ADD COLUMN "pay_to" TEXT NOT NULL DEFAULT 'HOSPITAL',    -- PATIENT on a reimbursement the insurer pays straight to the patient
  ADD COLUMN "service_date" DATE NOT NULL DEFAULT CURRENT_DATE, -- day of admission or treatment: the day the policy has to cover
  ADD COLUMN "claimed_paise" INTEGER NOT NULL DEFAULT 0,   -- what the payer is asked for; the rest of the bill is the patient's
  ADD COLUMN "tds_paise" INTEGER NOT NULL DEFAULT 0,       -- tax deducted by the payer out of the approved amount
  ADD COLUMN "payer_claim_no" TEXT,
  ADD COLUMN "preauth_no" TEXT,
  ADD COLUMN "package_code" TEXT,                          -- package code of a government scheme, as printed on its approval
  ADD COLUMN "over_limit" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "override_reason" TEXT,
  ADD COLUMN "override_by" UUID,
  ADD COLUMN "preauth_requested_at" TIMESTAMPTZ(3),
  ADD COLUMN "preauth_decided_at" TIMESTAMPTZ(3),
  ADD COLUMN "decided_at" TIMESTAMPTZ(3);
ALTER TABLE "hms"."claims" DROP CONSTRAINT "claims_chk";
ALTER TABLE "hms"."claims" ADD CONSTRAINT "claims_chk" CHECK (
  kind IN ('CASHLESS', 'REIMBURSEMENT') AND pay_to IN ('HOSPITAL', 'PATIENT')
  AND status IN ('DRAFT', 'PREAUTH_PENDING', 'PREAUTH_QUERY', 'PREAUTH_APPROVED', 'PREAUTH_REJECTED', 'ENHANCEMENT_PENDING', 'ENHANCEMENT_QUERY', 'SUBMITTED', 'QUERY', 'APPROVED', 'SETTLED', 'REJECTED', 'APPEAL', 'CLOSED')
  AND preauth_requested_paise >= 0 AND preauth_approved_paise >= 0 AND billed_paise >= 0 AND claimed_paise >= 0 AND approved_paise >= 0 AND settled_paise >= 0 AND disallowed_paise >= 0 AND tds_paise >= 0
  AND settled_paise + tds_paise <= approved_paise);
CREATE INDEX "claims_tenant_id_policy_id_idx" ON "hms"."claims"("tenant_id", "policy_id");
CREATE INDEX "claims_tenant_id_invoice_id_idx" ON "hms"."claims"("tenant_id", "invoice_id");

-- What the front desk found out, and how. There is no live connection to any payer: every row is something a person looked up.
CREATE TABLE "hms"."eligibility_checks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "checked_on" DATE NOT NULL,
    "result" TEXT NOT NULL,
    "available_paise" INTEGER,
    "note" TEXT,
    "by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eligibility_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "eligibility_checks_chk" CHECK ("method" IN ('PORTAL', 'PHONE', 'LETTER', 'EMAIL') AND "result" IN ('ELIGIBLE', 'NOT_ELIGIBLE', 'UNCLEAR') AND ("available_paise" IS NULL OR "available_paise" >= 0))
);
CREATE UNIQUE INDEX "eligibility_checks_tenant_id_id_key" ON "hms"."eligibility_checks"("tenant_id", "id");
CREATE INDEX "eligibility_checks_tenant_id_policy_id_created_at_idx" ON "hms"."eligibility_checks"("tenant_id", "policy_id", "created_at");

CREATE TABLE "hms"."claim_queries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "due_on" DATE,
    "task_id" UUID,
    "raised_by" UUID NOT NULL,
    "raised_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answer" TEXT,
    "answered_by" UUID,
    "answered_at" TIMESTAMPTZ(3),

    CONSTRAINT "claim_queries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "claim_queries_chk" CHECK ("stage" IN ('PREAUTH', 'CLAIM') AND length(btrim("question")) >= 3 AND ("answered_at" IS NULL) = ("answered_by" IS NULL) AND ("answered_at" IS NULL OR "answer" IS NOT NULL))
);
CREATE UNIQUE INDEX "claim_queries_tenant_id_id_key" ON "hms"."claim_queries"("tenant_id", "id");
CREATE INDEX "claim_queries_tenant_id_claim_id_idx" ON "hms"."claim_queries"("tenant_id", "claim_id");
CREATE INDEX "claim_queries_tenant_id_due_on_idx" ON "hms"."claim_queries"("tenant_id", "due_on");
CREATE UNIQUE INDEX "claim_queries_one_open" ON "hms"."claim_queries"("tenant_id", "claim_id") WHERE "answered_at" IS NULL;

-- Papers from the patient's own record that went with a claim, optionally ticking off a line of the payer's checklist or answering a query.
CREATE TABLE "hms"."claim_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "query_id" UUID,
    "checklist_key" TEXT,
    "added_by" UUID NOT NULL,
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_by" UUID,
    "removed_at" TIMESTAMPTZ(3),

    CONSTRAINT "claim_documents_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "claim_documents_tenant_id_id_key" ON "hms"."claim_documents"("tenant_id", "id");
CREATE INDEX "claim_documents_tenant_id_claim_id_idx" ON "hms"."claim_documents"("tenant_id", "claim_id");

-- One amount received from a payer that covers many claims. What has not been matched to a claim is the difference, always visible.
CREATE TABLE "hms"."payer_remittances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "received_on" DATE NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "tds_paise" INTEGER NOT NULL DEFAULT 0,
    "matched_paise" INTEGER NOT NULL DEFAULT 0,
    "matched_tds_paise" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payer_remittances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payer_remittances_chk" CHECK ("amount_paise" > 0 AND "tds_paise" >= 0 AND "matched_paise" BETWEEN 0 AND "amount_paise" AND "matched_tds_paise" BETWEEN 0 AND "tds_paise")
);
CREATE UNIQUE INDEX "payer_remittances_tenant_id_id_key" ON "hms"."payer_remittances"("tenant_id", "id");
CREATE UNIQUE INDEX "payer_remittances_tenant_id_payer_id_reference_key" ON "hms"."payer_remittances"("tenant_id", "payer_id", "reference");
CREATE INDEX "payer_remittances_tenant_id_branch_id_received_on_idx" ON "hms"."payer_remittances"("tenant_id", "branch_id", "received_on");

CREATE TABLE "hms"."claim_settlements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "remittance_id" UUID,
    "reference" TEXT NOT NULL,                             -- the payer's UTR or cheque number: the same one twice on a claim is a repeat, not more money
    "amount_paise" INTEGER NOT NULL,
    "tds_paise" INTEGER NOT NULL DEFAULT 0,
    "advance_paise" INTEGER NOT NULL DEFAULT 0,            -- the part that went to the patient's deposit because the patient had already paid it
    "received_on" DATE NOT NULL,
    "by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_settlements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "claim_settlements_chk" CHECK ("amount_paise" >= 0 AND "tds_paise" >= 0 AND "amount_paise" + "tds_paise" > 0 AND "advance_paise" BETWEEN 0 AND "amount_paise")
);
CREATE UNIQUE INDEX "claim_settlements_tenant_id_id_key" ON "hms"."claim_settlements"("tenant_id", "id");
CREATE UNIQUE INDEX "claim_settlements_tenant_id_claim_id_reference_key" ON "hms"."claim_settlements"("tenant_id", "claim_id", "reference");
CREATE INDEX "claim_settlements_tenant_id_remittance_id_idx" ON "hms"."claim_settlements"("tenant_id", "remittance_id");

-- Every amount a payer did not pay, why, and who bears it. What is not yet decided stays on the patient's bill.
CREATE TABLE "hms"."claim_deductions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "patient_paise" INTEGER NOT NULL DEFAULT 0,
    "written_off_paise" INTEGER NOT NULL DEFAULT 0,
    "recovered_paise" INTEGER NOT NULL DEFAULT 0,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_deductions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "claim_deductions_chk" CHECK ("kind" IN ('DISALLOWED', 'SHORT_PAID', 'REJECTED') AND "amount_paise" > 0 AND length(btrim("reason")) >= 3
      AND "patient_paise" >= 0 AND "written_off_paise" >= 0 AND "recovered_paise" >= 0 AND "patient_paise" + "written_off_paise" + "recovered_paise" <= "amount_paise")
);
CREATE UNIQUE INDEX "claim_deductions_tenant_id_id_key" ON "hms"."claim_deductions"("tenant_id", "id");
CREATE INDEX "claim_deductions_tenant_id_claim_id_idx" ON "hms"."claim_deductions"("tenant_id", "claim_id");

-- Each time the hospital went back to the payer, with its own outcome.
CREATE TABLE "hms"."claim_appeals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "round" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "from_status" TEXT NOT NULL,
    "sought_paise" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "filed_by" UUID NOT NULL,
    "filed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT,
    "allowed_paise" INTEGER,
    "outcome_note" TEXT,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "claim_appeals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "claim_appeals_chk" CHECK ("round" > 0 AND "kind" IN ('RESUBMISSION', 'APPEAL') AND "sought_paise" > 0 AND length(btrim("reason")) >= 3
      AND ("outcome" IS NULL OR "outcome" IN ('ALLOWED', 'PARTLY', 'REFUSED')) AND ("outcome" IS NULL) = ("closed_at" IS NULL))
);
CREATE UNIQUE INDEX "claim_appeals_tenant_id_id_key" ON "hms"."claim_appeals"("tenant_id", "id");
CREATE UNIQUE INDEX "claim_appeals_tenant_id_claim_id_round_key" ON "hms"."claim_appeals"("tenant_id", "claim_id", "round");

-- Settles part of a bill without money arriving. The rows of a bill add up to its credited_paise.
CREATE TABLE "hms"."invoice_credits" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "reference" TEXT,
    "by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_credits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "invoice_credits_chk" CHECK ("kind" IN ('TDS', 'WRITE_OFF', 'RETURN') AND "amount_paise" > 0 AND length(btrim("reason")) >= 3)
);
CREATE UNIQUE INDEX "invoice_credits_tenant_id_id_key" ON "hms"."invoice_credits"("tenant_id", "id");
CREATE INDEX "invoice_credits_tenant_id_invoice_id_idx" ON "hms"."invoice_credits"("tenant_id", "invoice_id");

-- ═════════ Company credit ═════════
CREATE TABLE "hms"."company_accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "gstin" TEXT,
    "address" TEXT,
    "contact_name" TEXT,
    "contract_from" DATE,
    "contract_to" DATE,
    "credit_limit_paise" INTEGER,                          -- empty: no limit agreed
    "company_percent" INTEGER NOT NULL DEFAULT 100,
    "needs_letter" BOOLEAN NOT NULL DEFAULT false,
    "covers_dependants" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_accounts_chk" CHECK (("contract_from" IS NULL OR "contract_to" IS NULL OR "contract_to" >= "contract_from") AND ("credit_limit_paise" IS NULL OR "credit_limit_paise" >= 0) AND "company_percent" BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX "company_accounts_tenant_id_id_key" ON "hms"."company_accounts"("tenant_id", "id");
CREATE UNIQUE INDEX "company_accounts_tenant_id_payer_id_key" ON "hms"."company_accounts"("tenant_id", "payer_id");

-- Agreed prices: one price list item at a fixed price or a discount, or a discount on a whole kind of charge.
CREATE TABLE "hms"."company_rates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "fee_item_id" UUID,
    "line_kind" "hms"."LineKind",
    "fixed_paise" INTEGER,
    "discount_percent" INTEGER,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_rates_chk" CHECK (("fee_item_id" IS NULL) <> ("line_kind" IS NULL) AND ("fixed_paise" IS NULL) <> ("discount_percent" IS NULL)
      AND ("fixed_paise" IS NULL OR ("fixed_paise" >= 0 AND "fee_item_id" IS NOT NULL)) AND ("discount_percent" IS NULL OR "discount_percent" BETWEEN 0 AND 100))
);
CREATE UNIQUE INDEX "company_rates_tenant_id_id_key" ON "hms"."company_rates"("tenant_id", "id");
CREATE UNIQUE INDEX "company_rates_tenant_id_account_id_fee_item_id_key" ON "hms"."company_rates"("tenant_id", "account_id", "fee_item_id");
CREATE UNIQUE INDEX "company_rates_tenant_id_account_id_line_kind_key" ON "hms"."company_rates"("tenant_id", "account_id", "line_kind");

CREATE TABLE "hms"."company_members" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "employee_no" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "relationship" TEXT NOT NULL DEFAULT 'SELF',
    "employee_id" UUID,                                    -- set on a dependant: whose dependant
    "patient_id" UUID,
    "entitlement" TEXT,
    "company_percent" INTEGER,
    "valid_until" DATE,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_members_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_members_chk" CHECK ("relationship" IN ('SELF', 'SPOUSE', 'CHILD', 'PARENT', 'OTHER') AND ("relationship" = 'SELF') = ("employee_id" IS NULL) AND ("company_percent" IS NULL OR "company_percent" BETWEEN 0 AND 100))
);
CREATE UNIQUE INDEX "company_members_tenant_id_id_key" ON "hms"."company_members"("tenant_id", "id");
CREATE UNIQUE INDEX "company_members_tenant_id_account_id_employee_no_full_name_key" ON "hms"."company_members"("tenant_id", "account_id", "employee_no", "full_name");
CREATE INDEX "company_members_tenant_id_patient_id_idx" ON "hms"."company_members"("tenant_id", "patient_id");

-- The part of one bill that a company owes. The bill itself stays the only record of revenue.
CREATE TABLE "hms"."company_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "member_id" UUID,
    "patient_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "share_paise" INTEGER NOT NULL,
    "received_paise" INTEGER NOT NULL DEFAULT 0,           -- money and deducted tax together
    "written_off_paise" INTEGER NOT NULL DEFAULT 0,
    "buyer_name" TEXT NOT NULL,                            -- the company's name and GSTIN as they were when the bill was raised
    "buyer_gstin" TEXT,
    "letter_no" TEXT,
    "letter_document_id" UUID,
    "over_limit" BOOLEAN NOT NULL DEFAULT false,
    "override_reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,

    CONSTRAINT "company_charges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_charges_chk" CHECK ("share_paise" >= 0 AND "received_paise" >= 0 AND "written_off_paise" >= 0 AND "received_paise" + "written_off_paise" <= "share_paise" AND "status" IN ('OPEN', 'CANCELLED') AND ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "company_charges_tenant_id_id_key" ON "hms"."company_charges"("tenant_id", "id");
CREATE UNIQUE INDEX "company_charges_one_per_invoice" ON "hms"."company_charges"("tenant_id", "invoice_id") WHERE "status" = 'OPEN';
CREATE INDEX "company_charges_tenant_id_invoice_id_idx" ON "hms"."company_charges"("tenant_id", "invoice_id");
CREATE INDEX "company_charges_tenant_id_account_id_created_at_idx" ON "hms"."company_charges"("tenant_id", "account_id", "created_at");

CREATE TABLE "hms"."company_statements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "statement_no" TEXT NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "due_on" DATE NOT NULL,
    "total_paise" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "issued_by" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,

    CONSTRAINT "company_statements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_statements_chk" CHECK ("to_date" >= "from_date" AND "total_paise" > 0 AND "status" IN ('ISSUED', 'CANCELLED') AND ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "company_statements_tenant_id_id_key" ON "hms"."company_statements"("tenant_id", "id");
CREATE UNIQUE INDEX "company_statements_tenant_id_statement_no_key" ON "hms"."company_statements"("tenant_id", "statement_no");
CREATE INDEX "company_statements_tenant_id_account_id_issued_at_idx" ON "hms"."company_statements"("tenant_id", "account_id", "issued_at");

CREATE TABLE "hms"."company_statement_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "charge_id" UUID NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "live" BOOLEAN NOT NULL DEFAULT true,                  -- false once the statement is cancelled, which frees the bill for another one

    CONSTRAINT "company_statement_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_statement_lines_chk" CHECK ("amount_paise" > 0)
);
CREATE UNIQUE INDEX "company_statement_lines_tenant_id_id_key" ON "hms"."company_statement_lines"("tenant_id", "id");
CREATE INDEX "company_statement_lines_tenant_id_statement_id_idx" ON "hms"."company_statement_lines"("tenant_id", "statement_id");
-- The database itself refuses to put one bill on two live statements.
CREATE UNIQUE INDEX "company_statement_lines_once" ON "hms"."company_statement_lines"("tenant_id", "charge_id") WHERE "live";

CREATE TABLE "hms"."company_receipts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "method" "hms"."PaymentMethod" NOT NULL,
    "reference" TEXT NOT NULL,
    "received_on" DATE NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "tds_paise" INTEGER NOT NULL DEFAULT 0,
    "matched_paise" INTEGER NOT NULL DEFAULT 0,
    "matched_tds_paise" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "cheque_status" TEXT,                                  -- as on payments: one cheque, one decision, however many bills it paid
    "cheque_decided_by" UUID,
    "cheque_decided_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_receipts_chk" CHECK ("amount_paise" >= 0 AND "tds_paise" >= 0 AND "amount_paise" + "tds_paise" > 0 AND "matched_paise" BETWEEN 0 AND "amount_paise" AND "matched_tds_paise" BETWEEN 0 AND "tds_paise"
      AND ("cheque_status" IS NULL OR "cheque_status" IN ('PENDING', 'CLEARED', 'BOUNCED')))
);
CREATE UNIQUE INDEX "company_receipts_tenant_id_id_key" ON "hms"."company_receipts"("tenant_id", "id");
CREATE UNIQUE INDEX "company_receipts_tenant_id_account_id_reference_key" ON "hms"."company_receipts"("tenant_id", "account_id", "reference");

CREATE TABLE "hms"."company_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "charge_id" UUID NOT NULL,
    "payment_id" UUID,                                     -- the payment it became on the patient's bill
    "amount_paise" INTEGER NOT NULL,
    "tds_paise" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_allocations_chk" CHECK ("amount_paise" >= 0 AND "tds_paise" >= 0 AND "amount_paise" + "tds_paise" > 0)
);
CREATE UNIQUE INDEX "company_allocations_tenant_id_id_key" ON "hms"."company_allocations"("tenant_id", "id");
CREATE INDEX "company_allocations_tenant_id_receipt_id_idx" ON "hms"."company_allocations"("tenant_id", "receipt_id");
CREATE INDEX "company_allocations_tenant_id_charge_id_idx" ON "hms"."company_allocations"("tenant_id", "charge_id");

-- ═════════ Packages ═════════
CREATE TABLE "hms"."care_packages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "price_paise" INTEGER NOT NULL,
    "gst_percent" INTEGER NOT NULL DEFAULT 0,
    "tax_category" TEXT NOT NULL DEFAULT 'UNSPECIFIED',      -- as on the price list: chosen by the hospital, for the package as a whole
    "sac_code" TEXT,
    "valid_days" INTEGER NOT NULL DEFAULT 30,
    "on_sale_from" DATE,
    "on_sale_until" DATE,
    "branch_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],  -- empty: every branch
    "cancel_fee_percent" INTEGER NOT NULL DEFAULT 0,
    "terms" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "care_packages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "care_packages_chk" CHECK ("kind" IN ('PROCEDURE', 'CHECKUP') AND "price_paise" >= 0 AND "gst_percent" BETWEEN 0 AND 100 AND "tax_category" IN ('TAXABLE', 'NIL', 'EXEMPT', 'UNSPECIFIED') AND ("tax_category" = 'TAXABLE') = ("gst_percent" > 0) AND "valid_days" BETWEEN 1 AND 730 AND "cancel_fee_percent" BETWEEN 0 AND 100
      AND ("on_sale_from" IS NULL OR "on_sale_until" IS NULL OR "on_sale_until" >= "on_sale_from"))
);
CREATE UNIQUE INDEX "care_packages_tenant_id_id_key" ON "hms"."care_packages"("tenant_id", "id");
CREATE UNIQUE INDEX "care_packages_tenant_id_code_key" ON "hms"."care_packages"("tenant_id", "code");

CREATE TABLE "hms"."care_package_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "fee_item_id" UUID,
    "lab_test_id" UUID,
    "ward_kind" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "limit_paise" INTEGER,

    CONSTRAINT "care_package_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "care_package_items_chk" CHECK ("quantity" BETWEEN 1 AND 1000 AND (
      ("kind" = 'FEE' AND "fee_item_id" IS NOT NULL AND "lab_test_id" IS NULL AND "ward_kind" IS NULL AND "limit_paise" IS NULL)
      OR ("kind" = 'LAB_TEST' AND "lab_test_id" IS NOT NULL AND "fee_item_id" IS NULL AND "ward_kind" IS NULL AND "limit_paise" IS NULL)
      OR ("kind" = 'ROOM_DAY' AND "ward_kind" IS NOT NULL AND "fee_item_id" IS NULL AND "lab_test_id" IS NULL AND "limit_paise" IS NULL)
      OR ("kind" = 'MEDICINE' AND "limit_paise" > 0 AND "quantity" = 1 AND "fee_item_id" IS NULL AND "lab_test_id" IS NULL AND "ward_kind" IS NULL)))
);
CREATE UNIQUE INDEX "care_package_items_tenant_id_id_key" ON "hms"."care_package_items"("tenant_id", "id");
CREATE INDEX "care_package_items_tenant_id_package_id_idx" ON "hms"."care_package_items"("tenant_id", "package_id");

-- A package one patient bought. Name, price, rules and items are copied, so changing the package later never changes what was sold.
CREATE TABLE "hms"."patient_packages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "sale_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "price_paise" INTEGER NOT NULL,
    "gst_percent" INTEGER NOT NULL DEFAULT 0,
    "tax_category" TEXT NOT NULL DEFAULT 'UNSPECIFIED',      -- as on the price list: chosen by the hospital, for the package as a whole
    "sac_code" TEXT,
    "cancel_fee_percent" INTEGER NOT NULL DEFAULT 0,
    "branch_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "billing" TEXT NOT NULL,                               -- NOW: billed when sold. AT_DISCHARGE: a line on the inpatient bill
    "invoice_id" UUID,
    "admission_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "expires_on" DATE NOT NULL,
    "sold_by" UUID NOT NULL,
    "sold_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "close_reason" TEXT,
    "refund_paise" INTEGER NOT NULL DEFAULT 0,
    "cancel_fee_paise" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "patient_packages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "patient_packages_chk" CHECK ("kind" IN ('PROCEDURE', 'CHECKUP') AND "billing" IN ('NOW', 'AT_DISCHARGE') AND "status" IN ('ACTIVE', 'COMPLETED', 'CANCELLED') AND "price_paise" >= 0 AND "refund_paise" >= 0 AND "cancel_fee_paise" >= 0
      AND ("status" = 'ACTIVE') = ("closed_at" IS NULL) AND ("billing" <> 'NOW' OR "invoice_id" IS NOT NULL) AND ("status" <> 'CANCELLED' OR length(btrim(COALESCE("close_reason", ''))) >= 3))
);
CREATE UNIQUE INDEX "patient_packages_tenant_id_id_key" ON "hms"."patient_packages"("tenant_id", "id");
CREATE UNIQUE INDEX "patient_packages_tenant_id_sale_no_key" ON "hms"."patient_packages"("tenant_id", "sale_no");
CREATE INDEX "patient_packages_tenant_id_patient_id_status_idx" ON "hms"."patient_packages"("tenant_id", "patient_id", "status");
CREATE INDEX "patient_packages_tenant_id_branch_id_sold_at_idx" ON "hms"."patient_packages"("tenant_id", "branch_id", "sold_at");

CREATE TABLE "hms"."patient_package_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "fee_item_id" UUID,
    "lab_test_id" UUID,
    "ward_kind" TEXT,
    "label" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "list_paise" INTEGER NOT NULL DEFAULT 0,               -- price list value of one unit on the day of sale
    "limit_paise" INTEGER,
    "used_qty" INTEGER NOT NULL DEFAULT 0,
    "used_paise" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "patient_package_items_pkey" PRIMARY KEY ("id"),
    -- Nobody can use more than was sold, however many people record a use at the same moment.
    CONSTRAINT "patient_package_items_chk" CHECK ("kind" IN ('FEE', 'LAB_TEST', 'MEDICINE', 'ROOM_DAY') AND "quantity" >= 1 AND "list_paise" >= 0 AND "used_paise" >= 0 AND "used_qty" >= 0
      AND (("kind" = 'MEDICINE' AND "limit_paise" IS NOT NULL AND "used_paise" <= "limit_paise") OR ("kind" <> 'MEDICINE' AND "limit_paise" IS NULL AND "used_qty" <= "quantity")))
);
CREATE UNIQUE INDEX "patient_package_items_tenant_id_id_key" ON "hms"."patient_package_items"("tenant_id", "id");
CREATE INDEX "patient_package_items_tenant_id_sale_id_idx" ON "hms"."patient_package_items"("tenant_id", "sale_id");

CREATE TABLE "hms"."package_uses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "value_paise" INTEGER NOT NULL,                        -- what it would have cost on the price list
    "lab_order_id" UUID,
    "appointment_id" UUID,
    "admission_id" UUID,
    "invoice_id" UUID,
    "note" TEXT,
    "by_id" UUID NOT NULL,
    "used_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversed_by" UUID,
    "reversed_at" TIMESTAMPTZ(3),
    "reverse_reason" TEXT,

    CONSTRAINT "package_uses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "package_uses_chk" CHECK ("quantity" >= 1 AND "value_paise" >= 0 AND ("reversed_at" IS NULL) = ("reversed_by" IS NULL))
);
CREATE UNIQUE INDEX "package_uses_tenant_id_id_key" ON "hms"."package_uses"("tenant_id", "id");
CREATE INDEX "package_uses_tenant_id_sale_id_idx" ON "hms"."package_uses"("tenant_id", "sale_id");
CREATE INDEX "package_uses_tenant_id_lab_order_id_idx" ON "hms"."package_uses"("tenant_id", "lab_order_id");
CREATE INDEX "package_uses_tenant_id_appointment_id_idx" ON "hms"."package_uses"("tenant_id", "appointment_id");

-- ═════════ Foreign keys through the tenant, row level security, and what the application may do ═════════
DO $$
DECLARE r RECORD; t TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('eligibility_checks', 'patient_id', 'patients'), ('eligibility_checks', 'policy_id', 'patient_policies'),
    ('claim_queries', 'claim_id', 'claims'), ('claim_queries', 'task_id', 'tasks'),
    ('claim_documents', 'claim_id', 'claims'), ('claim_documents', 'document_id', 'documents'), ('claim_documents', 'query_id', 'claim_queries'),
    ('payer_remittances', 'branch_id', 'branches'), ('payer_remittances', 'payer_id', 'payers'),
    ('claim_settlements', 'claim_id', 'claims'), ('claim_settlements', 'remittance_id', 'payer_remittances'),
    ('claim_deductions', 'claim_id', 'claims'), ('claim_appeals', 'claim_id', 'claims'), ('invoice_credits', 'invoice_id', 'invoices'),
    ('company_accounts', 'payer_id', 'payers'), ('company_rates', 'account_id', 'company_accounts'), ('company_rates', 'fee_item_id', 'fee_items'),
    ('company_members', 'account_id', 'company_accounts'), ('company_members', 'employee_id', 'company_members'), ('company_members', 'patient_id', 'patients'),
    ('company_charges', 'branch_id', 'branches'), ('company_charges', 'account_id', 'company_accounts'), ('company_charges', 'member_id', 'company_members'), ('company_charges', 'patient_id', 'patients'),
    ('company_charges', 'invoice_id', 'invoices'), ('company_charges', 'letter_document_id', 'documents'),
    ('company_statements', 'branch_id', 'branches'), ('company_statements', 'account_id', 'company_accounts'),
    ('company_statement_lines', 'statement_id', 'company_statements'), ('company_statement_lines', 'charge_id', 'company_charges'),
    ('company_receipts', 'branch_id', 'branches'), ('company_receipts', 'account_id', 'company_accounts'),
    ('company_allocations', 'receipt_id', 'company_receipts'), ('company_allocations', 'charge_id', 'company_charges'), ('company_allocations', 'payment_id', 'payments'),
    ('care_package_items', 'package_id', 'care_packages'), ('care_package_items', 'fee_item_id', 'fee_items'), ('care_package_items', 'lab_test_id', 'lab_tests'),
    ('patient_packages', 'branch_id', 'branches'), ('patient_packages', 'patient_id', 'patients'), ('patient_packages', 'package_id', 'care_packages'), ('patient_packages', 'invoice_id', 'invoices'), ('patient_packages', 'admission_id', 'admissions'),
    ('patient_package_items', 'sale_id', 'patient_packages'), ('patient_package_items', 'fee_item_id', 'fee_items'), ('patient_package_items', 'lab_test_id', 'lab_tests'),
    ('package_uses', 'sale_id', 'patient_packages'), ('package_uses', 'item_id', 'patient_package_items'), ('package_uses', 'lab_order_id', 'lab_orders'), ('package_uses', 'appointment_id', 'appointments'),
    ('package_uses', 'admission_id', 'admissions'), ('package_uses', 'invoice_id', 'invoices')
  ) AS v(tbl, col, ref) LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, %I) REFERENCES hms.%I(tenant_id, id) ON DELETE RESTRICT ON UPDATE CASCADE', r.tbl, r.tbl || '_tenant_id_' || r.col || '_fkey', r.col, r.ref);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['eligibility_checks', 'claim_queries', 'claim_documents', 'payer_remittances', 'claim_settlements', 'claim_deductions', 'claim_appeals', 'invoice_credits',
    'company_accounts', 'company_rates', 'company_members', 'company_charges', 'company_statements', 'company_statement_lines', 'company_receipts', 'company_allocations',
    'care_packages', 'care_package_items', 'patient_packages', 'patient_package_items', 'package_uses'] LOOP
    EXECUTE format('ALTER TABLE hms.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT ON UPDATE CASCADE', t, t || '_tenant_id_fkey');
    EXECUTE format('ALTER TABLE hms.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hms.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON hms.%I USING (tenant_id = hms.current_tenant_id()) WITH CHECK (tenant_id = hms.current_tenant_id())', t);
    EXECUTE format('REVOKE ALL ON hms.%I FROM hms_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON hms.%I TO hms_app', t);
  END LOOP;
END $$;
-- Checks, settlements, credits and allocations are append-only. Elsewhere only what moves can be changed, never what was recorded.
GRANT UPDATE ("answer", "answered_by", "answered_at", "task_id") ON "hms"."claim_queries" TO "hms_app";
GRANT UPDATE ("removed_by", "removed_at") ON "hms"."claim_documents" TO "hms_app";
GRANT UPDATE ("matched_paise", "matched_tds_paise") ON "hms"."payer_remittances" TO "hms_app";
GRANT UPDATE ("patient_paise", "written_off_paise", "recovered_paise", "decided_by", "decided_at") ON "hms"."claim_deductions" TO "hms_app";
GRANT UPDATE ("outcome", "allowed_paise", "outcome_note", "closed_by", "closed_at") ON "hms"."claim_appeals" TO "hms_app";
GRANT UPDATE ON "hms"."company_accounts", "hms"."company_members", "hms"."care_packages" TO "hms_app";
GRANT DELETE ON "hms"."company_rates", "hms"."care_package_items" TO "hms_app";
GRANT UPDATE ("share_paise", "received_paise", "written_off_paise", "status", "cancelled_by", "cancelled_at", "cancel_reason") ON "hms"."company_charges" TO "hms_app";
GRANT UPDATE ("status", "cancelled_by", "cancelled_at", "cancel_reason") ON "hms"."company_statements" TO "hms_app";
GRANT UPDATE ("live") ON "hms"."company_statement_lines" TO "hms_app";
GRANT UPDATE ("matched_paise", "matched_tds_paise", "cheque_status", "cheque_decided_by", "cheque_decided_at") ON "hms"."company_receipts" TO "hms_app";
GRANT UPDATE ("invoice_id", "admission_id", "status", "closed_by", "closed_at", "close_reason", "refund_paise", "cancel_fee_paise") ON "hms"."patient_packages" TO "hms_app";
GRANT UPDATE ("used_qty", "used_paise") ON "hms"."patient_package_items" TO "hms_app";
GRANT UPDATE ("reversed_by", "reversed_at", "reverse_reason") ON "hms"."package_uses" TO "hms_app";

-- The same guard as every other table with a patient in it: nothing is added to a record that was joined with another.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('eligibility_checks'), ('company_members'), ('company_charges'), ('patient_packages')) AS v(tbl) LOOP
    EXECUTE format('CREATE TRIGGER refuse_merged_patient BEFORE INSERT ON hms.%I FOR EACH ROW EXECUTE FUNCTION hms.refuse_merged_patient(''patient_id'')', r.tbl);
  END LOOP;
END $$;
CREATE INDEX "company_allocations_tenant_id_payment_id_idx" ON "hms"."company_allocations"("tenant_id", "payment_id");
-- ═════════ Backfill ═════════
-- Row-level security is forced on the owner too, so it is lifted for the length of this backfill and put back below.
ALTER TABLE "hms"."claims" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_events" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."admissions" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_deductions" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_settlements" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_queries" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."payers" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."company_accounts" NO FORCE ROW LEVEL SECURITY;

UPDATE "hms"."claims" c SET
  "service_date" = COALESCE((SELECT (a."admitted_at" AT TIME ZONE 'Asia/Kolkata')::date FROM "hms"."admissions" a WHERE a."tenant_id" = c."tenant_id" AND a."id" = c."admission_id"), (c."created_at" AT TIME ZONE 'Asia/Kolkata')::date),
  "claimed_paise" = c."billed_paise",
  "preauth_requested_at" = CASE WHEN c."kind" = 'CASHLESS' THEN c."created_at" END,
  "preauth_decided_at" = (SELECT min(e."at") FROM "hms"."claim_events" e WHERE e."tenant_id" = c."tenant_id" AND e."claim_id" = c."id" AND e."status" IN ('PREAUTH_APPROVED', 'PREAUTH_REJECTED')),
  "decided_at" = (SELECT min(e."at") FROM "hms"."claim_events" e WHERE e."tenant_id" = c."tenant_id" AND e."claim_id" = c."id" AND e."status" IN ('APPROVED', 'REJECTED'));
-- Until now a disallowed amount simply stayed on the patient's bill, so that is what these rows say.
INSERT INTO "hms"."claim_deductions" ("id", "tenant_id", "claim_id", "kind", "amount_paise", "reason", "patient_paise", "decided_by", "decided_at", "created_by", "created_at")
SELECT gen_random_uuid(), "tenant_id", "id", 'DISALLOWED', "disallowed_paise", 'Recorded before reasons were kept', "disallowed_paise", "created_by", "updated_at", "created_by", "updated_at" FROM "hms"."claims" WHERE "disallowed_paise" > 0;
-- A rejected claim can be sent again or appealed, which needs the amount that was refused.
INSERT INTO "hms"."claim_deductions" ("id", "tenant_id", "claim_id", "kind", "amount_paise", "reason", "created_by", "created_at")
SELECT gen_random_uuid(), "tenant_id", "id", 'REJECTED', "billed_paise", 'Rejected before reasons were kept', "created_by", "updated_at" FROM "hms"."claims" WHERE "status" = 'REJECTED' AND "disallowed_paise" = 0 AND "billed_paise" > 0;
UPDATE "hms"."claims" SET "disallowed_paise" = "billed_paise" WHERE "status" = 'REJECTED' AND "disallowed_paise" = 0;
INSERT INTO "hms"."claim_settlements" ("id", "tenant_id", "claim_id", "reference", "amount_paise", "received_on", "by_id", "created_at")
SELECT gen_random_uuid(), "tenant_id", "id", 'BEFORE-REFERENCES', "settled_paise", ("updated_at" AT TIME ZONE 'Asia/Kolkata')::date, "created_by", "updated_at" FROM "hms"."claims" WHERE "settled_paise" > 0;
-- A claim that is waiting for an answer today keeps its question, so it can still be answered.
INSERT INTO "hms"."claim_queries" ("id", "tenant_id", "claim_id", "stage", "question", "raised_by", "raised_at")
SELECT gen_random_uuid(), c."tenant_id", c."id", 'CLAIM', CASE WHEN length(btrim(regexp_replace(COALESCE(e."note", ''), '^query(: )?', ''))) >= 3 THEN regexp_replace(e."note", '^query(: )?', '') ELSE 'Query raised; the question was not recorded' END, COALESCE(e."by_id", c."created_by"), COALESCE(e."at", c."updated_at")
  FROM "hms"."claims" c LEFT JOIN LATERAL (SELECT * FROM "hms"."claim_events" x WHERE x."tenant_id" = c."tenant_id" AND x."claim_id" = c."id" AND x."status" = 'QUERY' ORDER BY x."at" DESC LIMIT 1) e ON true WHERE c."status" = 'QUERY';
-- Every company already listed as a payer gets an account with nothing agreed yet.
INSERT INTO "hms"."company_accounts" ("id", "tenant_id", "payer_id") SELECT gen_random_uuid(), "tenant_id", "id" FROM "hms"."payers" WHERE "kind" = 'CORPORATE';

ALTER TABLE "hms"."claims" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_events" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."admissions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_deductions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_settlements" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."claim_queries" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."payers" FORCE ROW LEVEL SECURITY;
ALTER TABLE "hms"."company_accounts" FORCE ROW LEVEL SECURITY;
