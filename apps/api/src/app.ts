import { payPageRoutes } from "./routes/payPage";
import Fastify, { LogController, type FastifyBaseLogger, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import cookie from "@fastify/cookie";
import { configureAuthz } from "./authz";
import { configureSecurity } from "./security";
import { configureSessions } from "./session";
import { configureThrottle } from "./throttle";
import type { AuthDeps } from "./authCodes";
import jwt from "@fastify/jwt";
import { demoPaper, readOnlyGate } from "./gates";
import { startUnmarked } from "./demo";
import type { StaffGuard } from "./guards";
import { announced, createLogger, Metrics, type Logger } from "@hms/ops";
import { randomUUID } from "node:crypto";
import { collided } from "./locks";
import { isBusy, readiness, registerObservability, registerProbes } from "./observe";
import { RATE_MAX, rateKey, SharedRateStore } from "./rateStore";
import type { Redis } from "ioredis";
import pushTokenRoutes from "./routes/pushTokens";
import messageReportRoutes, { type ReportTokens } from "./routes/messageReports";
import accountingRoutes from "./routes/accounting";
import daySummaryRoutes from "./routes/daySummary";
import paperRoutes, { publicPaperRoutes } from "./routes/papers";
import platformSystemRoutes from "./routes/platformSystem";
import { ZodError } from "zod";
import type { AccessClaims } from "@hms/auth";
import type { PrismaClient } from "@hms/db";
import type { PaymentGateway } from "@hms/billing-core";
import type { MessageProvider } from "@hms/notifications";
import accessRoutes from "./routes/access";
import accountRoutes from "./routes/account";
import authRoutes from "./routes/auth";
import billingRoutes from "./routes/billing";
import chargeRoutes from "./routes/charges";
import clinicalRoutes from "./routes/clinical";
import deskRoutes from "./routes/desk";
import displayRoutes from "./routes/displays";
import doctorRoutes from "./routes/doctors";
import labRoutes from "./routes/lab";
import labAlertRoutes from "./routes/labAlerts";
import offlineRoutes from "./routes/offline";
import labMachineRoutes from "./routes/labMachines";
import labQcRoutes from "./routes/labQc";
import moneyControlRoutes from "./routes/moneyControls";
import messagesRoutes from "./routes/messages";
import pharmacyAdminRoutes from "./routes/pharmacyAdmin";
import pharmacyRoutes from "./routes/pharmacy";
import pharmacyReportRoutes from "./routes/pharmacyReports";
import posRoutes from "./routes/pos";
import purchasingRoutes from "./routes/purchasing";
import platformRoutes from "./routes/platform";
import planOfferRoutes, { publicPlanRoutes } from "./routes/planOffers";
import executiveRoutes from "./routes/executive";
import insuranceRoutes from "./routes/insurance";
import companyRoutes from "./routes/companies";
import packageRoutes from "./routes/packages";
import otRoutes from "./routes/ot";
import erRoutes from "./routes/er";
import workforceRoutes from "./routes/workforce";
import identityRoutes from "./routes/identity";
import feedbackRoutes from "./routes/feedback";
import exportRoutes from "./routes/exports";
import mfaRoutes from "./routes/mfa";
import ipdRoutes from "./routes/ipd";
import wardCareRoutes from "./routes/wardCare";
import wardMedicineRoutes from "./routes/wardMedicines";
import icuRoutes from "./routes/icu";
import icuDeviceRoutes from "./routes/icuDevices";
import platformAnalyticsRoutes from "./routes/platformAnalytics";
import platformOpsRoutes, { announcementRoutes } from "./routes/platformOps";
import teamRoutes from "./routes/team";
import webhookRoutes from "./routes/webhooks";
import analyticsRoutes from "./routes/analytics";
import documentRoutes from "./routes/documents";
import historyRoutes from "./routes/history";
import patientClinicalRoutes from "./routes/patientClinical";
import patientFamilyRoutes from "./routes/patientFamily";
import patientHospitalRoutes from "./routes/patientHospital";
import rxRoutes from "./routes/rx";
import printableRoutes from "./routes/printables";
import abdmRoutes from "./routes/abdm";
import abdmGatewayRoutes from "./routes/abdmGateway";
import abdmAbhaRoutes from "./routes/abdmAbha";
import abdmRecordRoutes from "./routes/abdmRecords";
import { Background, type Abdm } from "./abdm/client";
import type { AbdmPlatform } from "./abdm/config";
import scanRoutes from "./routes/scan";
import radiologyRoutes from "./routes/radiology";
import imagingFileRoutes from "./routes/imagingFiles";
import recordsRoutes from "./routes/records";
import codingRoutes from "./routes/coding";
import setupRoutes from "./routes/setup";
import rateLimit from "@fastify/rate-limit";
import safetyRoutes from "./routes/safety";
import shortcutRoutes from "./routes/shortcuts";
import taskRoutes from "./routes/tasks";
import teleRoutes from "./routes/tele";
import { createFileStore, type FileStore } from "./storage";
import { videoService } from "./tele";
import { configureSyslog, noteError, registerRequestLogging } from "./syslog";
import patientAppRoutes from "./routes/patientApp";
import staffRoutes from "./routes/staff";
import ambulanceRoutes from "./routes/ambulance";
import bloodRoutes from "./routes/blood";
import dietRoutes from "./routes/diet";
import payrollRoutes from "./routes/payroll";
import cssdRoutes from "./routes/cssd";
import deviceEventRoutes from "./routes/deviceEvents";
import equipmentRoutes from "./routes/equipment";
import surgerySupplyRoutes from "./routes/surgerySupplies";
import wasteRoutes from "./routes/waste";
import qualityRoutes from "./routes/quality";
import visitFieldRoutes from "./routes/visitFields";

declare module "fastify" { interface FastifyInstance { /** Null when this installation has no ABDM connection. */ abdm: Abdm | null } }

export async function buildApp(db: PrismaClient, opts: { jwtSecret: string; provider: MessageProvider; gateway?: PaymentGateway | null; /** Gateways that may still report payments, the one in use among them. */ gateways?: PaymentGateway[]; abdm?: AbdmPlatform | null; corsOrigins?: string[]; systemLog?: boolean; store?: FileStore; logger?: boolean | Logger; rateLimit?: boolean; redis?: Redis; metrics?: Metrics; metricsToken?: string; reportTokens?: ReportTokens; closing?: { closing: boolean }; bodyLimit?: number; messagingLive?: boolean; video?: boolean; push?: boolean; devCodes?: boolean; operatorSecondStep?: boolean; trustProxy?: false | string | ((address: string, hop: number) => boolean) }) {
  if (opts.jwtSecret.length < 32) throw new Error("JWT_SECRET must be 32+ characters");
  if (opts.devCodes && process.env["NODE_ENV"] === "production") throw new Error("AUTH_DEV_CODES must not be set in production: it returns one-time codes to whoever asks");
  configureAuthz(db);
  configureThrottle(opts.jwtSecret);
  configureSessions(db);
  configureSecurity(db);
  if (opts.systemLog !== false) configureSyslog(db);
  const logger = opts.logger === false ? null : typeof opts.logger === "object" ? opts.logger : createLogger("api");
  const app = Fastify({
    ...(logger ? { loggerInstance: logger as FastifyBaseLogger } : {}), routerOptions: { maxParamLength: 1000 }, trustProxy: opts.trustProxy ?? false, // download links carry a signed token in the path
    // Our own line per request (observe.ts) says the same without the address, which can hold a name or a signed link.
    logController: new LogController({ disableRequestLogging: true }),
    // Every server numbers its own requests, so the number has to be unique across them. It is in the answer, the log and the system log.
    genReqId: () => randomUUID(),
    bodyLimit: opts.bodyLimit ?? 1024 * 1024, requestTimeout: 120_000, keepAliveTimeout: 72_000, // longer than a proxy keeps an idle connection, so it never sends on one we just closed
  });
  const metrics = opts.metrics ?? new Metrics();
  registerObservability(app, { metrics, db });

  app.decorate("operatorSecondStep", opts.operatorSecondStep ?? true);
  app.decorate("services", { messages: opts.messagingLive ?? false, whatsapp: (opts.messagingLive ?? false) && !!opts.provider.whatsapp, payments: !!opts.gateway, video: opts.video ?? videoService() !== "NONE", email: (opts.messagingLive ?? false) && !!opts.provider.email, push: opts.push ?? false, freeText: opts.provider.freeText !== false });

  // A POST or DELETE with nothing to say (complete a visit, void a bill) is still a valid request, even when the client labels it as JSON.
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    if (body.length === 0) done(null, undefined); else parseJson(req, body as string, done);
  });

  await app.register(helmet);
  await app.register(cors, { origin: opts.corsOrigins ?? false, methods: ["GET", "POST", "PATCH", "PUT", "DELETE"], credentials: true, allowedHeaders: ["content-type", "authorization", "x-requested-with", "x-branch-id", "idempotency-key"] });
  await app.register(cookie);
  // Brute force and runaway clients: generous for a busy desk behind one address, strict on sign-in and one-time codes.
  await app.register(jwt, { secret: opts.jwtSecret, sign: { expiresIn: "15m" } });
  if (opts.rateLimit !== false) await app.register(rateLimit, {
    global: true, timeWindow: "1 minute", keyGenerator: rateKey, max: (_req: FastifyRequest, key: string) => (key.startsWith("session:") ? RATE_MAX.session : RATE_MAX.address),
    allowList: (req) => ["/health", "/ready", "/metrics"].includes(req.routeOptions.url ?? ""), skipOnError: true, // wrong passwords and codes have their own counters, which never fail open
    ...(opts.redis ? { redis: opts.redis, nameSpace: "hms-rate-" } : { store: class extends SharedRateStore { constructor() { super(db); } } as never }),
  });
  // A change to roles, sessions or plans is on its way to the other servers before the person who made it gets the answer.
  app.addHook("onSend", async (_req, reply) => { await announced(); if (opts.closing?.closing) reply.header("connection", "close"); });

  // Every route that changes something says what it means for patients (care.ts). Kept as a list so a test can find one that does not.
  app.decorate("routeCare", []);
  app.addHook("onRoute", (r) => { for (const m of [r.method].flat()) if (m !== "HEAD" && m !== "OPTIONS") app.routeCare.push({ method: m, url: r.url, care: r.config?.care, needs: [r.preHandler ?? []].flat().flatMap((g) => ("needs" in g ? [(g as StaffGuard).needs] : [])) }); });
  app.addHook("onRequest", (_req, _reply, done) => startUnmarked(done));
  app.addHook("preHandler", readOnlyGate(db));
  app.addHook("preHandler", demoPaper(db));

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "ValidationError", issues: err.issues });
    if (err.code === "P2025") return reply.code(404).send({ error: "Not found" });
    if (err.code === "P2002") return reply.code(409).send({ error: "Already exists" });
    if (/patient_was_merged/.test(err.message)) return reply.code(409).send({ error: "This patient record was joined with another one. Search for the patient again and use the record that opens.", code: "PATIENT_MERGED" });
    if (err.code === "P2003") return reply.code(409).send({ error: "Invalid reference" });
    if (!err.statusCode && collided(err)) { _req.log.warn({ err }, "two requests waited for each other"); noteError(_req, err); return reply.code(409).send({ error: "Someone else was changing this at the same moment, so nothing was saved. Try again.", code: "COLLIDED" }); }
    if (!err.statusCode && isBusy(err)) {
      _req.log.error({ err }, "database busy"); noteError(_req, err);
      const reading = _req.method === "GET" || _req.method === "HEAD";
      return reply.code(503).header("retry-after", "3").send({ error: reading ? "The system is busy. Try again in a moment." : "The system is busy, so this may not have been saved. Check before you do it again.", code: "BUSY" });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) { _req.log.error({ err }, "request failed"); noteError(_req, err); }
    return reply.code(status).send({ error: status >= 500 && !([502, 503].includes(status) && err.statusCode) ? "Internal Server Error" : err.message, ...((err as { extra?: object }).extra ?? {}) });
  });

  if (opts.systemLog !== false) registerRequestLogging(app);
  const account: AuthDeps = { db, secret: opts.jwtSecret, provider: opts.provider, live: opts.messagingLive ?? false, devCodes: opts.devCodes ?? false };
  await app.register(authRoutes, account);
  await app.register(identityRoutes, account);
  await app.register(staffRoutes, { db, gateway: opts.gateway ?? null });
  await app.register(accessRoutes, { db });
  await app.register(doctorRoutes, { db });
  await app.register(deskRoutes, { db });
  await app.register(displayRoutes, { db });
  await app.register(teamRoutes, account);
  await app.register(accountRoutes, { db, gateway: opts.gateway ?? null });
  await app.register(platformRoutes, { db });
  await app.register(planOfferRoutes, { db });
  await app.register(publicPlanRoutes, { db });
  await app.register(ipdRoutes, { db });
  await app.register(wardCareRoutes, { db });
  await app.register(wardMedicineRoutes, { db });
  await app.register(icuRoutes, { db });
  await app.register(icuDeviceRoutes, { db });
  await app.register(mfaRoutes, { db, secret: opts.jwtSecret });
  await app.register(exportRoutes, { db });
  await app.register(feedbackRoutes, { db });
  await app.register(workforceRoutes, { db });
  await app.register(erRoutes, { db });
  await app.register(otRoutes, { db });
  const store = opts.store ?? createFileStore();
  await app.register(insuranceRoutes, { db, store, secret: opts.jwtSecret });
  await app.register(companyRoutes, { db });
  await app.register(packageRoutes, { db });
  await app.register(executiveRoutes, { db });
  await app.register(platformOpsRoutes, account);
  await app.register(platformAnalyticsRoutes, { db });
  await app.register(platformSystemRoutes, { db });
  await app.register(announcementRoutes, { db });
  await app.register(messagesRoutes, { db, freeText: opts.provider.freeText !== false });
  await app.register(accountingRoutes, { db });
  await app.register(daySummaryRoutes, account);
  await app.register(paperRoutes, { db });
  await app.register(publicPaperRoutes, { db });
  await app.register(messageReportRoutes, { db, tokens: opts.reportTokens ?? {} });
  await app.register(pushTokenRoutes, { db });
  await app.register(billingRoutes, { db, gateway: opts.gateway ?? null });
  await app.register(chargeRoutes, { db });
  await app.register(moneyControlRoutes, { db });
  await app.register(webhookRoutes, { db, gateways: opts.gateways ?? (opts.gateway ? [opts.gateway] : []) });
  await app.register(clinicalRoutes, { db });
  await app.register(pharmacyRoutes, { db });
  await app.register(posRoutes, { db });
  await app.register(pharmacyAdminRoutes, { db });
  await app.register(purchasingRoutes, { db });
  await app.register(pharmacyReportRoutes, { db });
  await app.register(labRoutes, { db });
  await app.register(labAlertRoutes, { db });
  await app.register(labQcRoutes, { db });
  await app.register(labMachineRoutes, { db });
  await app.register(offlineRoutes, { db, secret: opts.jwtSecret });
  await app.register(patientAppRoutes, { db, gateway: opts.gateway ?? null });
  payPageRoutes(app, opts.gateway ?? null);
  registerProbes(app, { metrics, ready: readiness(db, store, opts.closing ?? { closing: false }), metricsToken: opts.metricsToken });
  await app.register(documentRoutes, { db, store });
  await app.register(equipmentRoutes, { db, store });
  await app.register(deviceEventRoutes, { db });
  await app.register(cssdRoutes, { db });
  await app.register(surgerySupplyRoutes, { db });
  await app.register(wasteRoutes, { db });
  await app.register(qualityRoutes, { db, store });
  await app.register(visitFieldRoutes, { db });
  await app.register(historyRoutes, { db });
  await app.register(radiologyRoutes, { db, secret: opts.jwtSecret });
  await app.register(imagingFileRoutes, { db, store, secret: opts.jwtSecret });
  await app.register(codingRoutes, { db });
  await app.register(recordsRoutes, { db });
  await app.register(safetyRoutes, { db });
  await app.register(shortcutRoutes, { db });
  await app.register(analyticsRoutes, { db });
  await app.register(taskRoutes, { db });
  await app.register(scanRoutes, { db });
  await app.register(printableRoutes, { db });
  // The connection to the National Health Authority. Its parts do nothing until a hospital saves credentials of its own; without a platform the callback addresses do not exist.
  if (opts.abdm?.kind === "STAND-IN" && process.env["NODE_ENV"] === "production") throw new Error("The ABDM stand-in is for tests and development only");
  const warn = (m: string) => (logger ? logger.warn(m) : console.error(m));
  const abdm: Abdm | null = opts.abdm ? { db, secret: opts.jwtSecret, platform: opts.abdm, provider: opts.provider, messagingLive: opts.messagingLive ?? false, store, work: new Background(warn), warn } : null;
  app.decorate("abdm", abdm);
  if (abdm) app.addHook("onClose", () => abdm.work.idle());
  await app.register(abdmRoutes, { db, secret: opts.jwtSecret, x: abdm });
  await app.register(abdmAbhaRoutes, { db, x: abdm });
  await app.register(abdmRecordRoutes, { db, x: abdm });
  if (abdm) await app.register(abdmGatewayRoutes, abdm);
  await app.register(setupRoutes, { db, messagingLive: opts.messagingLive ?? false, paymentsLive: !!opts.gateway });
  await app.register(rxRoutes, { db });
  await app.register(teleRoutes, { db });
  await app.register(patientClinicalRoutes, { db, store });
  await app.register(patientFamilyRoutes, { db, secret: opts.jwtSecret });
  await app.register(patientHospitalRoutes, { db });
  // Optional modules, each off until Swasthya switches it on for a hospital.
  await app.register(bloodRoutes, { db });
  await app.register(dietRoutes, { db });
  await app.register(ambulanceRoutes, { db });
  await app.register(payrollRoutes, { db, secret: opts.jwtSecret });
  return app;
}
