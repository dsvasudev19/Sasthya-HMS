import type { FastifyReply, FastifyRequest } from "fastify";
import { OPTIONAL_FEATURES, PLANS, effectivePlan, readOnlyReason, resolveFeatures, type Feature } from "@hms/billing-core";
import type { Care } from "./care";
import { isDemo, markDemoPaper } from "./demo";
import { platformFlags } from "./flags";
import { everUsed } from "./moduleUse";
import { authenticate } from "./session";
import type { PrismaClient } from "@hms/db";
import { SharedCache } from "@hms/ops";

export interface Info { overrides: Record<string, boolean>; maxSeats: number | null; maxBranches: number | null; kind: "HOSPITAL" | "CLINIC" | "PHARMACY"; planCode: "PAY_PER_PATIENT" | "STARTER" | "UNLIMITED"; status: "TRIAL" | "ACTIVE" | "SUSPENDED" | "CLOSED"; trialEndsAt: Date | null; suspendedReason: string | null; /** Made-up data for showing the product (demo.ts). */ demo: boolean }
/** The worker drops this too, when it suspends an account or lets it back in. */
const cache = new SharedCache<Info>("tenant", 5_000);

export const tenantInfo = (db: PrismaClient, tenantId: string): Promise<Info> => cache.get(tenantId, async () => {
  const t = await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { kind: true, planCode: true, status: true, trialEndsAt: true, suspendedReason: true } });
  const [ov, lim, demo] = await Promise.all([db.tenantFeatureOverride.findMany({ where: { tenantId }, select: { feature: true, enabled: true } }), db.tenantLimits.findUnique({ where: { tenantId } }), isDemo(db, tenantId)]);
  return { ...t, demo, overrides: Object.fromEntries(ov.map((o) => [o.feature, o.enabled])), maxSeats: lim?.maxSeats ?? null, maxBranches: lim?.maxBranches ?? null };
});
/** Everything this hospital can use right now: its plan, the trial, its kind, and the operator's switches. */
export const featuresOf = (t: Info): Feature[] => resolveFeatures(effectivePlan(t), t.overrides, t.kind === "PHARMACY" ? ["pharmacy"] : []);

/** For what is not a page of its own but still belongs to a module: a video booking, a message to a patient. */
export const moduleOn = async (db: PrismaClient, tenantId: string, feature: Feature) => featuresOf(await tenantInfo(db, tenantId)).includes(feature);

export const clearTenantCache = (tenantId?: string) => cache.drop(tenantId);

async function staffTenant(req: FastifyRequest): Promise<string | null> {
  if (!req.headers.authorization) return null;
  const user = await authenticate(req);
  return user?.kind === "staff" ? user.tid : null;
}

/** Pages printed for a demonstration hospital say so (demo.ts). */
export const demoPaper = (db: PrismaClient) => async (req: FastifyRequest) => {
  if (req.method !== "GET") return;
  const tid = await staffTenant(req);
  if (tid && (await tenantInfo(db, tid)).demo) markDemoPaper();
};

const isRead = (req: FastifyRequest) => req.method === "GET" || req.method === "HEAD";
const decided = new WeakMap<FastifyRequest, Promise<Care>>();
/** The route's own class (see care.ts). A route that forgot to declare one is treated as ordinary work, the strictest answer. */
function careOf(req: FastifyRequest, db: PrismaClient, tenantId: string): Promise<Care> {
  let c = decided.get(req);
  if (!c) {
    const rule = req.routeOptions.config?.care;
    c = typeof rule === "function" ? rule(req, db, tenantId) : Promise.resolve(rule ?? "normal");
    decided.set(req, c);
  }
  return c;
}

/**
 * A suspended or trial-expired hospital can read everything, pay, sign in, and finish the care of the patients it already has; nothing new starts.
 * A closed one can only read. Maintenance stops every write, patient care included: it is used while the database itself is being moved or restored,
 * and a note accepted then could be lost without anyone knowing. Refusing it plainly, so staff go to paper, is the safer answer.
 */
export const readOnlyGate = (db: PrismaClient) => async (req: FastifyRequest, reply: FastifyReply) => {
  const rule = req.routeOptions.config?.care;
  if (isRead(req) || rule === "open") return;
  const tid = await staffTenant(req);
  if (!tid) return;
  const maint = (await platformFlags(db)).get("maintenance_mode");
  if (maint?.enabled) return reply.code(503).send({ error: String(maint.value?.["message"] ?? "Scheduled maintenance. Records are read-only for a short while."), code: "MAINTENANCE" });
  if (rule === "account") return;
  const t = await tenantInfo(db, tid);
  const why = readOnlyReason(t, t.suspendedReason);
  if (!why || (t.status !== "CLOSED" && (await careOf(req, db, tid)) === "always")) return;
  return reply.code(402).send({ error: why, code: "READ_ONLY" });
};

const LABEL: Record<Feature, string> = { quality: "the quality module", cards: "health cards", pharmacy: "the pharmacy module", lab: "the laboratory module", messaging: "text messages to patients", multi_branch: "multiple branches", documents: "documents and scans", tele: "video consultations", tasks: "tasks", reports: "reports and analytics", scan: "scan to act", imports: "spreadsheet import", ipd: "inpatient care", insurance: "insurance and TPA", ot: "operation theatres", emergency: "emergency", workforce: "staff rosters and payouts", feedback: "patient feedback", abdm: "the ABDM connection", blood_bank: "the blood bank module", diet: "the diet module", ambulance: "the ambulance module", payroll: "the payroll module", equipment: "equipment management", cssd: "sterile supply", waste: "biomedical waste", radiology: "the radiology module", records: "the medical records module", icu: "the intensive care module", lab_machines: "the connection of laboratory analysers" };

/**
 * Blocks new work in a module the hospital's plan does not include, or that Swasthya switched off. A running trial unlocks everything.
 * What the module already holds stays open: records can be read, and care under way can be finished. Only business reports are gated for reading.
 * In a module this hospital has never used there is nothing under way, so there everything that would start its first record is refused.
 */
export const featureGate = (db: PrismaClient, feature: Feature) => async (req: FastifyRequest, reply: FastifyReply) => {
  const tid = await staffTenant(req);
  if (!tid) return; // the route's own guard answers 401
  const t = await tenantInfo(db, tid);
  if (!featuresOf(t).includes(feature)) {
    // An optional module that was never used here does not exist for this hospital. If it was, its records can be read and what is under way finished, but nothing new starts.
    const optional = OPTIONAL_FEATURES.includes(feature);
    if (isRead(req) ? req.routeOptions.config?.care !== "commercial" && (!optional || (await everUsed(db, tid, feature)))
      : ["always", "continue"].includes(await careOf(req, db, tid)) && (!optional || req.routeOptions.url?.includes(":")) && (await everUsed(db, tid, feature))) return;
    const needs = (["STARTER", "UNLIMITED"] as const).find((p) => PLANS[p].features.includes(feature));
    // Switched off by Swasthya for this hospital, or in no plan at all: say so, rather than asking for an upgrade.
    if (t.overrides[feature] === false || !needs) return reply.code(403).send({ error: `${LABEL[feature][0]!.toUpperCase()}${LABEL[feature].slice(1)} is not enabled for your hospital. Contact Swasthya support.`, code: "DISABLED", feature });
    return reply.code(402).send({ error: `Your plan does not include ${LABEL[feature]}. Upgrade to ${PLANS[needs].label}.`, code: "UPGRADE", feature });
  }
};
