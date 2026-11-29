import { cache } from "react";
import { getOrgAccess } from "@/lib/billing/access";
import { db } from "@/lib/db/client";
import { getOrgSettings } from "./settings";

// Wrappers con cache por request: el layout y la página piden lo mismo en el mismo
// render y así se consulta una sola vez.
export const getOrgAccessCached = cache((orgId: string) => getOrgAccess(db, orgId));
export const getOrgSettingsCached = cache((orgId: string) => getOrgSettings(db, orgId));
