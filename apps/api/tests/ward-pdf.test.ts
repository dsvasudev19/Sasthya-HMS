import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { printable } from "../src/wardPdf";

describe("text on the ward's papers", () => {
  it("writes signs the fonts lack with a plain twin", () => {
    assert.equal(printable("SpO₂ 98%, 36.8 °C, ₹500, BP ≥ 90"), "SpO2 98%, 36.8 °C, Rs 500, BP >= 90");
    assert.equal(printable("Rest – “light food”, café"), "Rest – “light food”, café");
  });
  it("says that text in another script is missing instead of printing it garbled", () => {
    assert.equal(printable("Advice: आराम करें, 3 days"), "Advice: [in another script: read it on screen], 3 days");
  });
});
