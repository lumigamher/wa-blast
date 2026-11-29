import { describe, expect, it, vi } from "vitest";
import { MetaApiError } from "@/lib/meta/graph";
import { userSafeMessage } from "./safe-error";

describe("userSafeMessage", () => {
  it("errores genéricos devuelven el mensaje de respaldo y se registran", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const msg = userSafeMessage(new Error("SQLITE_CONSTRAINT: UNIQUE failed: organization_settings.meta_phone_id"), "No se pudo guardar.");
    expect(msg).toBe("No se pudo guardar.");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
  it("MetaApiError deja pasar el detalle; token vencido tiene mensaje propio", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(userSafeMessage(new MetaApiError(100, undefined, null, "Invalid parameter"), "x")).toContain("Invalid parameter");
    expect(userSafeMessage(new MetaApiError(190, undefined, null, "Error validating access token"), "x")).toContain("token");
    spy.mockRestore();
  });
});
