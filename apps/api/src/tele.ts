import { createHmac, randomBytes } from "node:crypto";
import { httpError } from "./util";

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export const newRoom = () => `swasthya-${randomBytes(12).toString("hex")}`;

/** Earliest and latest a video visit can be joined: 15 minutes before the slot up to 3 hours after. */
export const joinWindow = (scheduledAt: Date) => ({ from: new Date(scheduledAt.getTime() - 15 * 60_000), to: new Date(scheduledAt.getTime() + 3 * 3600_000) });

type Env = Record<string, string | undefined>;
/**
 * What this installation has for video. NONE: no server is named, so no room can be opened and the screens say so; a real hospital that names the public
 * service counts as that too, because it takes the patient's name and anyone with the link can enter. OPEN: a server that lets in anyone who
 * holds the link (the public meet.jit.si, or one without signed links), for trying things out. SIGNED: links that name the person, for real visits.
 */
export type VideoService = "NONE" | "OPEN" | "SIGNED";
export const videoService = (env: Env = process.env): VideoService => (!env["TELE_BASE_URL"]?.trim() || (env["NODE_ENV"] === "production" && env["ALLOW_DEMO"] !== "yes" && /\/\/meet\.jit\.si(\/|:|$)/i.test(env["TELE_BASE_URL"])) ? "NONE" : env["TELE_JWT_APP_ID"] && env["TELE_JWT_SECRET"] ? "SIGNED" : "OPEN");
export const noVideo = (message: string) => httpError(409, message, { code: "VIDEO_NOT_SET_UP" });

/**
 * A join link for the video room on the Jitsi server in TELE_BASE_URL. With TELE_JWT_* set, the link carries a signed token that names the person and
 * makes only the doctor a moderator, so strangers cannot open or hijack the room. Without them the room name is random but anyone holding the link can enter.
 */
export function teleJoinUrl(o: { room: string; name: string; moderator: boolean; env?: Env; now?: Date }): string {
  const env = o.env ?? process.env;
  if (videoService(env) === "NONE") throw noVideo("Video is not set up on this installation.");
  const base = env["TELE_BASE_URL"]!.trim().replace(/\/$/, "");
  const cfg = `#config.prejoinPageEnabled=false&config.disableDeepLinking=true&userInfo.displayName=${encodeURIComponent(o.name)}`;
  const appId = env["TELE_JWT_APP_ID"], secret = env["TELE_JWT_SECRET"];
  if (!appId || !secret) return `${base}/${o.room}${cfg}`;
  const exp = Math.floor((o.now ?? new Date()).getTime() / 1000) + 4 * 3600;
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify({ aud: "jitsi", iss: appId, sub: new URL(base).hostname, room: o.room, exp, context: { user: { name: o.name, moderator: o.moderator } } }));
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${base}/${o.room}?jwt=${head}.${body}.${sig}${cfg}`;
}
