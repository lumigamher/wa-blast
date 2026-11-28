import { makeManualShipping } from "./manual";
import { makeEnviaShipping } from "./envia";
import { makeMipaqueteShipping } from "./mipaquete";
import type { ManualShippingConfig, ShippingProvider } from "./types";

export type ShippingResolveInput = {
  provider: "mipaquete" | "envia" | "manual";
  credentials: Record<string, string>;
  config: Record<string, unknown>;
};

export function getShippingProvider(input: ShippingResolveInput): ShippingProvider {
  if (input.provider === "mipaquete") {
    return makeMipaqueteShipping({
      apiKey: input.credentials.apiKey ?? "",
      originCityCode: String(input.config.originCityCode ?? ""),
    });
  }
  if (input.provider === "envia") {
    const carriers = Array.isArray(input.config.carriers) ? input.config.carriers.map(String) : undefined;
    return makeEnviaShipping({
      apiKey: input.credentials.apiKey ?? "",
      originCityCode: String(input.config.originCityCode ?? ""),
      originState: String(input.config.originState ?? ""),
      carriers,
      sandbox: input.config.sandbox === true,
    });
  }
  const rates = (input.config.rates as ManualShippingConfig["rates"]) ?? [];
  return makeManualShipping({ rates });
}
