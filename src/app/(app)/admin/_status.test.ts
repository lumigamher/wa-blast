import { describe, expect, it } from "vitest";
import { subscriptionStatusFromRow } from "./_status";

describe("subscriptionStatusFromRow", () => {
  const now = Date.UTC(2026, 10, 29);
  it("sin fila = none", () => {
    expect(subscriptionStatusFromRow(null, now)).toBe("none");
    expect(subscriptionStatusFromRow({ status: null, paidUntil: null }, now)).toBe("none");
  });
  it("suspendida gana a todo", () => {
    expect(subscriptionStatusFromRow({ status: "suspended", paidUntil: new Date(now + 1e9) }, now)).toBe("suspended");
  });
  it("sin paidUntil = none; futuro = active; pasado = expired", () => {
    expect(subscriptionStatusFromRow({ status: "none", paidUntil: null }, now)).toBe("none");
    expect(subscriptionStatusFromRow({ status: "active", paidUntil: new Date(now + 1000) }, now)).toBe("active");
    expect(subscriptionStatusFromRow({ status: "active", paidUntil: new Date(now - 1000) }, now)).toBe("expired");
  });
});
