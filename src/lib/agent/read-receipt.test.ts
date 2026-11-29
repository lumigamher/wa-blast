import { describe, expect, it } from "vitest";
import { metaReadRequest } from "./read-receipt";

describe("metaReadRequest", () => {
  it("leído y typing prendidos: marca leído con typing", () => {
    expect(metaReadRequest({ readReceipts: true, typingIndicator: true }, { wantTyping: true })).toEqual({ typing: true });
  });
  it("typing apagado: marca leído sin typing", () => {
    expect(metaReadRequest({ readReceipts: true, typingIndicator: false }, { wantTyping: true })).toEqual({ typing: false });
  });
  it("leído apagado: no se llama a Meta, aunque el typing esté prendido", () => {
    expect(metaReadRequest({ readReceipts: false, typingIndicator: true }, { wantTyping: true })).toBeNull();
    expect(metaReadRequest({ readReceipts: false, typingIndicator: false }, { wantTyping: true })).toBeNull();
  });
  it("sin typing pedido no lo manda aunque esté prendido", () => {
    expect(metaReadRequest({ readReceipts: true, typingIndicator: true }, { wantTyping: false })).toEqual({ typing: false });
  });
});
