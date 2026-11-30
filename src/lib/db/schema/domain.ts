import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { organization, user } from "./auth";

export const organizationSettings = sqliteTable("organization_settings", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  metaPhoneId: text("meta_phone_id"),
  metaWabaId: text("meta_waba_id"),
  metaAppId: text("meta_app_id"),
  metaAccessTokenEnc: text("meta_access_token_enc"),
  metaAppSecretEnc: text("meta_app_secret_enc"),
  metaVerifyToken: text("meta_verify_token"),
  metaVerifiedAt: integer("meta_verified_at", { mode: "timestamp" }),
  webhookVerifiedAt: integer("webhook_verified_at", { mode: "timestamp" }),
  testMessageSentAt: integer("test_message_sent_at", { mode: "timestamp" }),
  forwardUrl: text("forward_url"),
  optoutKeywords: text("optout_keywords")
    .notNull()
    .default('["STOP","BAJA","UNSUBSCRIBE","CANCELAR"]'),
  rateLimitMps: integer("rate_limit_mps").notNull().default(20),
  defaultCountry: text("default_country").notNull().default("CO"),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
}, (t) => [
  // Un número de WhatsApp pertenece a una sola org: el webhook resuelve la org por él.
  uniqueIndex("organization_settings_meta_phone_id_unique")
    .on(t.metaPhoneId)
    .where(sql`${t.metaPhoneId} is not null`),
]);

export const contacts = sqliteTable(
  "contacts",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    phone: text("phone"),
    /** Business-scoped user ID de Meta. Única identidad garantizada cuando el
     * usuario adopta un username y esconde su teléfono. Formato: "US.13491208…" */
    bsuid: text("bsuid"),
    username: text("username"),
    name: text("name"),
    email: text("email"),
    company: text("company"),
    notes: text("notes"),
    birthday: text("birthday"),
    city: text("city"),
    dataJson: text("data_json").notNull().default("{}"),
    callPermissionStatus: text("call_permission_status", {
      enum: ["temporary", "permanent"],
    }),
    callPermissionExpiresAt: integer("call_permission_expires_at", {
      mode: "timestamp",
    }),
    customFields: text("custom_fields").notNull().default("{}"),
    optOutAt: integer("opt_out_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    orgPhoneUnique: uniqueIndex("contacts_org_phone_unique").on(
      t.orgId,
      t.phone,
    ),
    orgBsuidUnique: uniqueIndex("contacts_org_bsuid_unique").on(t.orgId, t.bsuid),
    orgIdx: index("contacts_org_idx").on(t.orgId),
  }),
);

/**
 * Registro de bajas (opt-out) que sobrevive al borrado del contacto. Evita que un
 * contacto dado de baja vuelva a recibir marketing si se borra y se reimporta.
 */
export const optoutRegistry = sqliteTable(
  "optout_registry",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Teléfono en E.164 (+57...). */
    phone: text("phone"),
    bsuid: text("bsuid"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    orgPhoneUnique: uniqueIndex("optout_registry_org_phone_unique").on(t.orgId, t.phone),
    orgBsuidUnique: uniqueIndex("optout_registry_org_bsuid_unique").on(t.orgId, t.bsuid),
  }),
);

export const tags = sqliteTable(
  "tags",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull().default("#888888"),
  },
  (t) => ({
    orgNameUnique: uniqueIndex("tags_org_name_unique").on(t.orgId, t.name),
  }),
);

export const contactTags = sqliteTable(
  "contact_tags",
  {
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.contactId, t.tagId] }),
    tagIdx: index("contact_tags_tag_idx").on(t.tagId),
  }),
);

export const segments = sqliteTable("segments", {
  id: text("id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  ruleJson: text("rule_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const campaigns = sqliteTable(
  "campaigns",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    templateName: text("template_name").notNull(),
    templateLanguage: text("template_language").notNull(),
    headerType: text("header_type").notNull().default("NONE"),
    headerHandle: text("header_handle"),
    templateType: text("template_type").notNull().default("standard"),
    componentPlanJson: text("component_plan_json"),
    source: text("source").notNull(),
    segmentId: text("segment_id").references(() => segments.id, {
      onDelete: "set null",
    }),
    scheduledAt: integer("scheduled_at", { mode: "timestamp" }),
    status: text("status").notNull().default("draft"),
    statusChangedAt: integer("status_changed_at", { mode: "timestamp" }),
    /** Motivo legible cuando la campaña se detuvo sola (freno de emergencia, sin suscripción). */
    statusReason: text("status_reason"),
    total: integer("total").notNull().default(0),
    sent: integer("sent").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    read: integer("read_count").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    replied: integer("replied").notNull().default(0),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    orgIdx: index("campaigns_org_idx").on(t.orgId, t.createdAt),
  }),
);

export const campaignRecipients = sqliteTable(
  "campaign_recipients",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    phone: text("phone"),
    bsuid: text("bsuid"),
    name: text("name"),
    params: text("params").notNull().default("{}"),
    status: text("status").notNull().default("pending"),
    wamid: text("wamid"),
    error: text("error"),
    sentAt: integer("sent_at", { mode: "timestamp" }),
  },
  (t) => ({
    campaignIdx: index("recipients_campaign_idx").on(t.campaignId),
    wamidIdx: index("recipients_wamid_idx").on(t.wamid),
  }),
);

export const messageEvents = sqliteTable(
  "message_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    wamid: text("wamid").notNull(),
    event: text("event").notNull(),
    timestamp: integer("timestamp", { mode: "timestamp" }).notNull(),
    payload: text("payload").notNull().default("{}"),
  },
  (t) => ({
    wamidIdx: index("events_wamid_idx").on(t.wamid),
    wamidEventUnique: uniqueIndex("events_wamid_event_unique").on(t.wamid, t.event),
  }),
);

export const templateFavorites = sqliteTable(
  "template_favorites",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    templateName: text("template_name").notNull(),
    templateLanguage: text("template_language").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    pk: primaryKey({
      columns: [t.orgId, t.userId, t.templateName, t.templateLanguage],
    }),
  }),
);

export const mediaAssets = sqliteTable(
  "media_assets",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // "image" | "video"
    mime: text("mime").notNull(),
    path: text("path").notNull(),
    bytes: integer("bytes").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("media_assets_org_idx").on(t.orgId) }),
);

export const templateCardMedia = sqliteTable(
  "template_card_media",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    templateName: text("template_name").notNull(),
    templateLanguage: text("template_language").notNull(),
    cardIndex: integer("card_index").notNull(),
    assetId: text("asset_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
  },
  (t) => ({
    pk: primaryKey({
      columns: [t.orgId, t.templateName, t.templateLanguage, t.cardIndex],
    }),
  }),
);

export const subscriptions = sqliteTable("subscriptions", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  status: text("status", { enum: ["none", "active", "suspended"] })
    .notNull()
    .default("none"),
  planId: text("plan_id", { enum: ["esencial", "pro", "premium"] })
    .notNull()
    .default("esencial"),
  paidUntil: integer("paid_until", { mode: "timestamp" }),
  efipaySubscriptionId: text("efipay_subscription_id"),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const subscriptionCharges = sqliteTable("subscription_charges", {
  id: text("id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  amountCop: integer("amount_cop"),
  source: text("source", { enum: ["efipay", "manual"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const billingCheckouts = sqliteTable("billing_checkouts", {
  id: text("id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  planId: text("plan_id", { enum: ["esencial", "pro", "premium"] })
    .notNull()
    .default("esencial"),
  kind: text("kind", { enum: ["subscription", "upgrade"] })
    .notNull()
    .default("subscription"),
  amountCop: integer("amount_cop"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const flowResponses = sqliteTable(
  "flow_responses",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    phone: text("phone"),
    bsuid: text("bsuid"),
    contactName: text("contact_name"),
    flowName: text("flow_name"),
    wamid: text("wamid"),
    // JSON con los campos del formulario (sin flow_token)
    fieldsJson: text("fields_json").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    orgIdx: index("flow_responses_org_idx").on(t.orgId, t.createdAt),
  }),
);

export const appConfig = sqliteTable("app_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const agentConfigs = sqliteTable("agent_configs", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  name: text("name").notNull().default("Asistente"),
  systemPrompt: text("system_prompt").notNull().default(""),
  provider: text("provider", { enum: ["openai", "anthropic"] })
    .notNull()
    .default("openai"),
  model: text("model").notNull().default("gpt-5-mini"),
  temperature: real("temperature").notNull().default(0.2),
  businessHoursJson: text("business_hours_json"),
  fallbackMessage: text("fallback_message")
    .notNull()
    .default("En un momento te atiende una persona del equipo."),
  maxStepsPerTurn: integer("max_steps_per_turn").notNull().default(5),
  monthlyCostCapCop: integer("monthly_cost_cap_cop"),
  templateId: text("template_id"),
  advancedMode: integer("advanced_mode", { mode: "boolean" })
    .notNull()
    .default(false),
  checkoutFlowId: text("checkout_flow_id"),
  /** Mostrar «escribiendo…» en WhatsApp mientras el agente prepara la respuesta. */
  typingIndicator: integer("typing_indicator", { mode: "boolean" }).notNull().default(true),
  /** Marcar como leídos (palomitas azules) los mensajes entrantes en WhatsApp. */
  readReceipts: integer("read_receipts", { mode: "boolean" }).notNull().default(true),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const aiGateway = sqliteTable("ai_gateway", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  chatProvider: text("chat_provider", { enum: ["openai", "anthropic", "google", "openrouter", "custom"] })
    .notNull()
    .default("openai"),
  chatModel: text("chat_model").notNull().default("gpt-5-mini"),
  /** Modelo de respaldo si el primario se rate-limitea o falla (típico con los :free de OpenRouter). */
  fallbackModel: text("fallback_model"),
  /**
   * Proveedor del modelo de respaldo. null = el mismo del modelo principal
   * (comportamiento anterior). Otro proveedor (p. ej. OpenAI con Claude de
   * principal) cubre la caída completa del principal.
   */
  fallbackProvider: text("fallback_provider", {
    enum: ["openai", "anthropic", "google", "openrouter", "custom"],
  }),
  openaiKeyEnc: text("openai_key_enc"),
  anthropicKeyEnc: text("anthropic_key_enc"),
  googleKeyEnc: text("google_key_enc"),
  openrouterKeyEnc: text("openrouter_key_enc"),
  customKeyEnc: text("custom_key_enc"),
  customBaseUrl: text("custom_base_url"),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const agentTools = sqliteTable(
  "agent_tools",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["builtin", "http"] }).notNull(),
    key: text("key").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    configJson: text("config_json").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("agent_tools_org_idx").on(t.orgId) }),
);

export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    stepsJson: text("steps_json").notNull().default("[]"),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    costCop: integer("cost_cop").notNull().default(0),
    status: text("status", {
      enum: ["ok", "error", "capped", "escalated"],
    }).notNull(),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("agent_runs_org_idx").on(t.orgId, t.createdAt) }),
);

export const agentCalendar = sqliteTable("agent_calendar", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  provider: text("provider", { enum: ["calcom", "calendly", "google"] })
    .notNull()
    .default("calcom"),
  // JSON encriptado con las credenciales (forma depende del provider).
  credentialsEnc: text("credentials_enc"),
  // JSON con config no secreta (eventTypeId, timezone, etc.).
  configJson: text("config_json").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    phone: text("phone"),
    /** Ver contacts.bsuid. */
    bsuid: text("bsuid"),
    username: text("username"),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    lastMessageAt: integer("last_message_at", { mode: "timestamp" }).notNull(),
    lastIncomingAt: integer("last_incoming_at", { mode: "timestamp" }),
    unreadCount: integer("unread_count").notNull().default(0),
    status: text("status", { enum: ["open", "resolved"] })
      .notNull()
      .default("open"),
    agentPaused: integer("agent_paused", { mode: "boolean" })
      .notNull()
      .default(false),
    agentTypingUntil: integer("agent_typing_until", { mode: "timestamp" }),
    /**
     * Inicio de la atención actual: el cliente escribió con el chat resuelto.
     * El agente solo lee el historial desde aquí, así una atención nueva arranca
     * de cero aunque el chat (uno por teléfono) sea el mismo. null = desde el inicio.
     */
    attentionStartedAt: integer("attention_started_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    orgPhoneUnique: uniqueIndex("conversations_org_phone").on(t.orgId, t.phone),
    orgBsuidUnique: uniqueIndex("conversations_org_bsuid").on(t.orgId, t.bsuid),
    // Listado del inbox: ordena por última actividad dentro de la org.
    orgLastMsgIdx: index("conversations_org_last_msg").on(t.orgId, t.lastMessageAt),
  }),
);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    wamid: text("wamid"),
    type: text("type").notNull(),
    body: text("body"),
    mediaId: text("media_id"),
    status: text("status", {
      enum: ["pending", "sent", "delivered", "read", "failed"],
    }),
    errorMessage: text("error_message"),
    payloadJson: text("payload_json"),
    replyToWamid: text("reply_to_wamid"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    convCreatedIdx: index("messages_conv_created").on(
      t.conversationId,
      t.createdAt,
    ),
    // Único y parcial: una reentrega de Meta no puede duplicar el mensaje, y los
    // mensajes sin wamid (envíos fallidos) pueden repetirse.
    orgWamidIdx: uniqueIndex("messages_org_wamid")
      .on(t.orgId, t.wamid)
      .where(sql`wamid is not null`),
  }),
);

export const inboxMediaCache = sqliteTable("inbox_media_cache", {
  metaMediaId: text("meta_media_id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  assetId: text("asset_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const quickReplies = sqliteTable(
  "quick_replies",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    shortcut: text("shortcut").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => [index("quick_replies_org").on(t.orgId)],
);

export const messageReactions = sqliteTable(
  "message_reactions",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    targetWamid: text("target_wamid").notNull(),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    emoji: text("emoji").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    uniqueTarget: uniqueIndex("message_reactions_target").on(
      t.orgId,
      t.targetWamid,
      t.direction,
    ),
    convIdx: index("message_reactions_conv").on(t.conversationId),
  }),
);

export const stickers = sqliteTable(
  "stickers",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("stickers_org").on(t.orgId) }),
);

export const conversationNotes = sqliteTable(
  "conversation_notes",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id").references(() => user.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    convIdx: index("conversation_notes_conv").on(t.conversationId, t.createdAt),
  }),
);

export const calls = sqliteTable(
  "calls",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    status: text("status", {
      enum: [
        "ringing",
        "connected",
        "missed",
        "completed",
        "rejected",
        "failed",
      ],
    }).notNull(),
    wacid: text("wacid").notNull(),
    durationSec: integer("duration_sec"),
    startedAt: integer("started_at", { mode: "timestamp" }),
    endedAt: integer("ended_at", { mode: "timestamp" }),
    sdp: text("sdp"),
    sdpType: text("sdp_type"),
    answerSdp: text("answer_sdp"),
    answeredAt: integer("answered_at", { mode: "timestamp" }),
    recordingMediaId: text("recording_media_id"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    orgIdx: index("calls_org_created").on(t.orgId, t.createdAt),
    convIdx: index("calls_conv").on(t.conversationId),
    wacidUnique: uniqueIndex("calls_org_wacid_unique").on(t.orgId, t.wacid),
  }),
);

export const products = sqliteTable(
  "products",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceCop: integer("price_cop").notNull().default(0),
    description: text("description"),
    sku: text("sku"),
    available: integer("available", { mode: "boolean" }).notNull().default(true),
    weightGrams: integer("weight_grams"),
    lengthCm: integer("length_cm"),
    widthCm: integer("width_cm"),
    heightCm: integer("height_cm"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("products_org_idx").on(t.orgId) }),
);

export const orders = sqliteTable(
  "orders",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    itemsJson: text("items_json").notNull().default("[]"),
    totalCop: integer("total_cop").notNull().default(0),
    numero: integer("numero"),
    status: text("status", {
      enum: ["pendiente", "confirmado", "pagado", "cancelado"],
    })
      .notNull()
      .default("pendiente"),
    paymentMethod: text("payment_method"),
    comprobanteMediaId: text("comprobante_media_id"),
    /**
     * El cliente dijo que pagó (registrar_pago): queda por verificar hasta que
     * una persona revise el comprobante y lo marque pagado.
     */
    pagoReportadoAt: integer("pago_reportado_at", { mode: "timestamp" }),
    shippingAddressJson: text("shipping_address_json"),
    shippingQuoteJson: text("shipping_quote_json"),
    dispatchedAt: integer("dispatched_at", { mode: "timestamp" }),
    // Cobro en la tienda Medusa: carrito, pedido y link de pago de Efipay.
    medusaCartId: text("medusa_cart_id"),
    medusaOrderId: text("medusa_order_id"),
    medusaDisplayId: integer("medusa_display_id"),
    medusaOrderUrl: text("medusa_order_url"),
    linkPagoUrl: text("link_pago_url"),
    linkPagoVenceAt: integer("link_pago_vence_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({
    orgIdx: index("orders_org_idx").on(t.orgId, t.createdAt),
    medusaCartIdx: index("orders_medusa_cart_idx").on(t.medusaCartId),
  }),
);

export const productVariants = sqliteTable(
  "product_variants",
  {
    id: text("id").primaryKey(),
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    priceCop: integer("price_cop"),
    sku: text("sku"),
    available: integer("available", { mode: "boolean" }).notNull().default(true),
    weightGrams: integer("weight_grams"),
    lengthCm: integer("length_cm"),
    widthCm: integer("width_cm"),
    heightCm: integer("height_cm"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ prodIdx: index("product_variants_prod_idx").on(t.productId) }),
);

export const productImages = sqliteTable(
  "product_images",
  {
    id: text("id").primaryKey(),
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
    variantId: text("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    source: text("source", { enum: ["upload", "url"] }).notNull(),
    mediaAssetId: text("media_asset_id"),
    url: text("url"),
    label: text("label"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ prodIdx: index("product_images_prod_idx").on(t.productId) }),
);

export const agentCatalog = sqliteTable("agent_catalog", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  provider: text("provider", { enum: ["internal", "http", "shopify", "medusa"] })
    .notNull()
    .default("internal"),
  credentialsEnc: text("credentials_enc"),
  configJson: text("config_json").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const agentShipping = sqliteTable("agent_shipping", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  provider: text("provider", { enum: ["mipaquete", "envia", "manual"] })
    .notNull()
    .default("manual"),
  credentialsEnc: text("credentials_enc"),
  configJson: text("config_json").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const paymentMethods = sqliteTable(
  "payment_methods",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    type: text("type", {
      enum: ["nequi", "daviplata", "bre_b", "transferencia", "link"],
    }).notNull(),
    label: text("label").notNull(),
    details: text("details").notNull().default(""),
    qrMediaAssetId: text("qr_media_asset_id"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("payment_methods_org_idx").on(t.orgId) }),
);

export const orderPayments = sqliteTable(
  "order_payments",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    amountCop: integer("amount_cop").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orderIdx: index("order_payments_order_idx").on(t.orderId) }),
);

export const agentDocuments = sqliteTable(
  "agent_documents",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    source: text("source", { enum: ["upload", "text"] }).notNull(),
    mediaAssetId: text("media_asset_id"),
    status: text("status", { enum: ["indexando", "listo", "error"] })
      .notNull()
      .default("indexando"),
    errorMessage: text("error_message"),
    chunkCount: integer("chunk_count").notNull().default(0),
    bytes: integer("bytes").notNull().default(0),
    embedModel: text("embed_model"),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("agent_documents_org_idx").on(t.orgId, t.createdAt) }),
);

export const documentChunks = sqliteTable(
  "document_chunks",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    documentId: text("document_id")
      .notNull()
      .references(() => agentDocuments.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    text: text("text").notNull(),
    // Embedding serializado como JSON array (number[]). v1 simple; blob = optimización futura.
    embedding: text("embedding").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ orgIdx: index("document_chunks_org_idx").on(t.orgId) }),
);

export const conversationLabels = sqliteTable("conversation_labels", {
  id: text("id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  color: text("color").notNull().default("#6366f1"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const conversationLabelLinks = sqliteTable(
  "conversation_label_links",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    labelId: text("label_id")
      .notNull()
      .references(() => conversationLabels.id, { onDelete: "cascade" }),
  },
  (t) => ({ pk: primaryKey({ columns: [t.conversationId, t.labelId] }) }),
);

export const agentMediaLibrary = sqliteTable("agent_media_library", {
  id: text("id").primaryKey(),
  orgId: text("org_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["image", "video", "document"] }).notNull(),
  mediaAssetId: text("media_asset_id").notNull(),
  label: text("label").notNull(),
  productId: text("product_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

/**
 * Payloads de webhook que no pasaron validación. Meta exige responder 200 (si no
 * reintenta en bucle y termina desactivando el webhook), así que sin esta tabla
 * un payload con forma nueva se pierde en silencio — que es exactamente cómo se
 * perdieron los mensajes de usuarios con username. Retención corta: contiene
 * datos personales.
 */
export const webhookDrops = sqliteTable(
  "webhook_drops",
  {
    id: text("id").primaryKey(),
    reason: text("reason").notNull(),
    rawBody: text("raw_body").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ createdIdx: index("webhook_drops_created_idx").on(t.createdAt) }),
);

/**
 * Turno pendiente del agente, uno por conversación. Es la fuente de verdad del
 * debounce: el `setTimeout` en memoria solo baja la latencia, y si el proceso
 * se reinicia el cron barre lo vencido. `lockedUntil` es el lock del turno en
 * curso (evita dos turnos de la misma conversación a la vez). `dueAt` y
 * `lockedUntil` van en milisegundos porque la liberación compara `dueAt` exacto.
 */
export const agentJobs = sqliteTable(
  "agent_jobs",
  {
    conversationId: text("conversation_id")
      .primaryKey()
      .references(() => conversations.id, { onDelete: "cascade" }),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** `string | Recipient` serializado con JSON.stringify. */
    recipientJson: text("recipient_json").notNull(),
    dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
    lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
    attempts: integer("attempts").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  },
  (t) => ({ dueIdx: index("agent_jobs_due_idx").on(t.dueAt) }),
);
