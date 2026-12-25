import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { createAdminDb, createDb } from "@hms/db";

const app = createDb(), owner = createAdminDb();
after(async () => { await app.$disconnect(); await owner.$disconnect(); });

describe("times are stored as they happened", () => {
  it("speaks UTC on every connection, whatever the server's zone is", async () => {
    for (const db of [app, owner]) {
      const [r] = await db.$queryRaw<{ zone: string; off: number }[]>`SELECT current_setting('TimeZone') AS zone, abs(extract(epoch FROM ${new Date()}::timestamptz - clock_timestamp()))::float8 AS off`;
      assert.equal(r!.zone, "UTC");
      assert.ok(r!.off < 60, `a time sent by the app arrived ${r!.off} seconds away from the database's own clock`);
    }
  });
});
