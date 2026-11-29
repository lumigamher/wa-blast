# Lula cobra con link de Efipay sobre una bolsa de Medusa: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que Lula arme en el chat una bolsa real de Medusa, mande al cliente un resumen con cifras de Medusa y el link de Efipay de la tienda, y cuando el cliente pague, marque su pedido como pagado con el link al pedido de Medusa.

**Architecture:** Lula habla con la API pública de Medusa usando la llave publicable que ya tiene la integración de catálogo de la org. Dos herramientas deterministas (`opciones_envio_tienda` y `cobrar_en_tienda`) mandan ellas mismas los mensajes con cifras, y el modelo nunca las ve. La tienda avisa a Lula con un suscriptor de `order.placed` firmado con HMAC y reintenta con un trabajo.

**Tech Stack:**
- Lula (wa-blast): Next.js 16, Drizzle + SQLite, Vitest, zod.
- Tienda (luladev-tienda): Medusa v2 (backend), Jest unit specs.

**Spec:** `docs/superpowers/specs/2026-11-28-lula-link-pago-medusa-design.md`. Léelo antes de cada tarea.

## Global Constraints

- El modelo nunca recibe ni escribe precios, envío ni totales. Las herramientas no tienen parámetros de dinero, y lo que devuelven al modelo no trae cifras de dinero (solo `clave`, `nombre`, posición, `venceA`).
- Toda cifra mostrada al cliente sale de la respuesta de Medusa (`cart.items[].unit_price`, `cart.shipping_total`, `cart.total`), en formato `$39.900` (`Intl.NumberFormat("es-CO")`).
- Proveedor de pago: `pp_efipay_efipay`. El link vive en `payment_sessions[].data.url` y vence en `payment_sessions[].data.vence` (ISO).
- Una sesión Efipay en estado `pending|authorized|captured|requires_more` con `vence` futuro es un link vivo, y mientras exista no se crea otro cobro. Es la misma regla de `enlaceAnterior` en `apps/storefront/src/lib/pagar.ts`.
- `cart.metadata = { origen: "lula", lula_org_id, lula_conversacion_id, lula_pedido_id }`. Medusa la copia a `order.metadata`.
- Link del admin: `https://admin.luladev.com/app/orders/{orderId}`.
- Firma Medusa → Lula: header `x-lula-firma` = HMAC-SHA256 hex del cuerpo crudo con el secreto compartido, y se compara con `timingSafeEqual`.
- Env de Lula: `LULA_TIENDA_WEBHOOK_SECRET` (min 32). Env de la tienda: `LULA_URL` y `LULA_WEBHOOK_SECRET` (min 32), ambos opcionales: sin ellos no se avisa.
- Plantilla `pedido_pagado`: idioma `es`, categoría `UTILITY`. Cuerpo exacto: `Hola {{1}}, recibimos tu pago de {{2}}. Tu pedido en luladev es el #{{3}} y ya lo estamos alistando.` Ejemplo: `["Laura", "$77.700", "1234"]`.
- Solo celulares colombianos (`+57` y 10 dígitos). Para cualquier otro número no se cobra.
- Comentarios y textos en español colombiano, sin rayas (—) en textos para el cliente.
- Antes de cerrar cada repo: `bun run lint`, `bunx tsc --noEmit` y `bun run test` en wa-blast; `bun run test:unit` y `bunx tsc --noEmit` en `apps/backend` de la tienda.

## Review Focus

1. **El cliente pide el link dos veces seguidas (o el modelo llama `cobrar_en_tienda` dos veces):** debe salir el mismo link sin crear una segunda sesión de Efipay. La prueba va en la Tarea 5.
2. **El cliente cambia la bolsa mientras su link sigue vivo:** no se cobra de nuevo, y el modelo recibe un error que dice hasta qué hora sirve el link vivo. La prueba va en la Tarea 4.
3. **Medusa avisa dos veces del mismo pedido (el suscriptor y el reintento):** un solo cambio a `pagado` y una sola confirmación al cliente. La prueba va en la Tarea 7.
4. **La transportadora elegida ya no se ofrece al cobrar** (Envia caído, bolsa distinta): error claro para volver a elegir, nunca se cobra la tarifa fija en silencio. La prueba va en la Tarea 5.
5. **Aviso con firma mala, o con un `cartId` que no es el del pedido:** 401/404 sin tocar nada. La prueba va en la Tarea 7.

La sincronización Medusa → Lula (cancelado y despachado) es la Tarea 11, y su repetición idempotente se prueba allí.

---

## Mapa de archivos

**wa-blast**
- `src/lib/db/schema/domain.ts`: columnas nuevas en `orders`. La migración `drizzle/migrations/0043_*.sql` sale de `bun run db:generate`.
- `src/lib/tienda/medusa-store.ts` (nuevo): cliente de la API pública de Medusa para bolsa, dirección, envío, sesión de pago y link vivo.
- `src/lib/tienda/envio.ts` (nuevo): la regla de opciones de envío, copiada de la vitrina.
- `src/lib/tienda/mensajes.ts` (nuevo): textos deterministas de opciones, resumen y confirmación.
- `src/lib/tienda/cobro.ts` (nuevo): orquesta el pedido de Lula con la bolsa de Medusa (lo usan las dos herramientas).
- `src/lib/agent/tools/builtin/opciones-envio-tienda.ts` y `cobrar-en-tienda.ts` (nuevos), registrados en `registry.ts`.
- `src/lib/agent/context.ts`: sección del prompt cuando la org tiene `cobrar_en_tienda`.
- `src/lib/tienda/aviso-pedido.ts` y `src/app/api/webhook/tienda-pedido/route.ts` (nuevos): reciben el aviso de pago.
- `src/lib/tienda/plantillas.ts` (nuevo) y una sección en `src/app/(app)/configuracion/meta/`: las plantillas de la tienda.
- `src/app/api/cron/run-scheduled/route.ts`: cancela los cobros vencidos.
- `src/lib/env.ts`: `LULA_TIENDA_WEBHOOK_SECRET`.

**luladev-tienda (`apps/backend/src`)**
- `lib/avisar-lula.ts` (nuevo) y `lib/__tests__/avisar-lula.unit.spec.ts`.
- `subscribers/avisar-lula.ts` (nuevo) y `jobs/reintentar-avisos-lula.ts` (nuevo).
- `lib/env.ts`: `LULA_URL` y `LULA_WEBHOOK_SECRET`.

---

### Task 1: Columnas de Medusa en los pedidos de Lula

**Files:**
- Modify: `src/lib/db/schema/domain.ts:633-662` (tabla `orders`)
- Create: `drizzle/migrations/0043_*.sql` (generada)
- Test: `src/lib/tienda/schema.test.ts`

**Interfaces:**
- Produces: en `orders`, `medusaCartId: text("medusa_cart_id")`, `medusaOrderId: text("medusa_order_id")`, `medusaDisplayId: integer("medusa_display_id")`, `medusaOrderUrl: text("medusa_order_url")`, `linkPagoUrl: text("link_pago_url")` y `linkPagoVenceAt: integer("link_pago_vence_at", { mode: "timestamp" })`, todas nulas, más el índice `orders_medusa_cart_idx` sobre `medusaCartId`.

- [ ] **Step 1: Write the failing test.** `it("guarda y lee los datos de Medusa del pedido")`: con `makeTestDb()` inserta un pedido con las 6 columnas y comprueba que `select` las devuelve iguales, con `linkPagoVenceAt` como `Date`.
- [ ] **Step 2:** `bun run test src/lib/tienda/schema.test.ts` → FAIL (columnas desconocidas).
- [ ] **Step 3:** agrega las columnas y el índice, y corre `bun run db:generate`. Revisa que el SQL solo tenga `ALTER TABLE orders ADD …` y `CREATE INDEX`.
- [ ] **Step 4:** el test pasa, y `bun run test` sigue verde.
- [ ] **Step 5:** commit `feat(pedidos): columnas para el cobro en la tienda Medusa`.

### Task 2: Cliente de la API pública de Medusa y regla de envío

**Files:**
- Create: `src/lib/tienda/medusa-store.ts`, `src/lib/tienda/envio.ts`
- Test: `src/lib/tienda/medusa-store.test.ts`, `src/lib/tienda/envio.test.ts`

**Interfaces:**
- Consumes: la config del catálogo Medusa de la org (`getCatalogConfig` en `src/lib/agent/integrations/catalog/config.ts`: `config.backendUrl`, `credentials.publishableKey`, `config.regionId?`).
- Produces:
  ```ts
  export type TiendaCfg = { backendUrl: string; publishableKey: string; regionId?: string };
  export type BolsaMedusa = {
    id: string; total: number; shipping_total: number; email: string | null;
    items: { variant_id: string; title: string; product_title?: string; variant_title?: string | null; quantity: number; unit_price: number }[];
    metadata: Record<string, unknown> | null;
  };
  export type LinkVivo = { url: string; vence: Date; monto: number };
  export type OpcionCompra = { clave: string; nombre: string; precio: number; dias: number | null }; // clave "fija" | "t:<transportadora>"
  export class ErrorTienda extends Error { constructor(msg: string, readonly paraCliente: boolean) }
  export function tiendaDeOrg(db: DB, orgId: string): Promise<MedusaStore | null>; // null si el catálogo no es medusa
  export type MedusaStore = {
    crearBolsa(i: { email: string; items: { variantId: string; cantidad: number }[]; metadata: Record<string, string> }): Promise<BolsaMedusa>;
    cambiarItems(cartId: string, items: { variantId: string; cantidad: number }[]): Promise<BolsaMedusa>;
    ponerDireccion(cartId: string, d: Direccion): Promise<BolsaMedusa>;
    opcionesDeEnvio(cartId: string, ciudad: string, departamento: string): Promise<OpcionCompra[] | null>;
    aplicarEnvio(cartId: string, clave: string, ciudad: string): Promise<BolsaMedusa>;
    crearLink(cartId: string, cliente: { nombre: string; correo: string; celular: string }): Promise<LinkVivo>;
    linkVivo(cartId: string): Promise<LinkVivo | null>;
    leerBolsa(cartId: string): Promise<BolsaMedusa>;
  };
  export type Direccion = { nombre: string; linea1: string; linea2?: string; ciudad: string; departamento: string; celular10: string };
  ```
- `envio.ts` exporta `OpcionEnvio`, `TRANSPORTADORA`, `elegirEnvio` y `elegirEnvios`, copiados tal cual de `luladev-tienda/apps/storefront/src/lib/envio.ts`, con un comentario arriba: «Copia de la vitrina: si cambia allá, cambia aquí».

Cómo se porta cada pieza:
- `opcionesDeEnvio` y `aplicarEnvio` replican `opcionesEnvio`, `envios`, `cotizar` y `opcionesDeEnvio` de `pagar.ts` (líneas 33-139) y el bloque de `shipping-methods` (líneas 263-292). Son las mismas rutas (`/store/shipping-options?cart_id=`, `/store/carts/:id/perfiles`, `/store/carts/:id/transportadoras`, `/store/carts/:id/shipping-methods`).
- Si la transportadora elegida ya no se ofrece, `aplicarEnvio` lanza `ErrorTienda("No pudimos confirmar el envío con esa transportadora. Hay que elegir otra vez.", true)`.
- `ponerDireccion` arma `first_name` y `last_name` partiendo el nombre como `pagar.ts:244-254`, con `country_code: "co"` y `phone: "+57" + celular10`, y lo pone en `shipping_address` y `billing_address`.
- `crearLink` hace `POST /store/payment-collections {cart_id}` y luego `POST /store/payment-collections/:id/payment-sessions {provider_id:"pp_efipay_efipay", data:{cart_id, cliente}}`. Lee `url` y `vence` de la sesión Efipay.
- `linkVivo` lee `/store/carts/:id?fields=*payment_collection.payment_sessions` con la regla de las Global Constraints.
- Todo `fetch` lleva `x-publishable-api-key` y un tope de 10 s. Si Medusa responde mal, se lanza `ErrorTienda(mensaje, false)`.

- [ ] **Step 1: Write the failing tests.** Con un `fetch` falso que registra las llamadas:
  - `envio.test.ts` copia los casos de `elegirEnvios`: tarifa local por ciudad (con «Bogotá, D.C.»), tarifa nacional y `null` si un perfil no tiene tarifa.
  - `"crearBolsa manda region, email, items y metadata"`: el cuerpo es `{region_id, email, items:[{variant_id, quantity}], metadata}`.
  - `"opcionesDeEnvio ordena de barata a cara y agrega la local"`: la fija local es $8.000 y Envia devuelve Servientrega $14.000 e Interrapidísimo $12.000, así que el resultado es `[fija 8000, t:Interrapidísimo 12000, t:Servientrega 14000]`.
  - `"opcionesDeEnvio sin Envia devuelve solo la fija"`: transportadoras responde 500.
  - `"aplicarEnvio con transportadora que ya no aparece lanza ErrorTienda paraCliente"`.
  - `"linkVivo ignora sesiones vencidas o de otro proveedor"`.
  - `"crearLink devuelve url, vence y monto de la sesión efipay"`.
- [ ] **Step 2:** `bun run test src/lib/tienda` → FAIL.
- [ ] **Step 3:** implementa los dos archivos con las interfaces de arriba.
- [ ] **Step 4:** los tests pasan, y `bunx tsc --noEmit` está limpio.
- [ ] **Step 5:** commit `feat(tienda): cliente de la API pública de Medusa para cobrar desde Lula`.

### Task 3: Mensajes deterministas

**Files:**
- Create: `src/lib/tienda/mensajes.ts`
- Test: `src/lib/tienda/mensajes.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function cop(n: number): string; // "$39.900"
  export function horaColombia(d: Date): string; // "3:45 p. m.", zona America/Bogota
  export function textoOpcionesEnvio(o: OpcionCompra[]): string;
  export function textoResumen(b: BolsaMedusa, envioNombre: string, link: LinkVivo): string;
  export function textoPagoRecibido(nombre: string, total: number, displayId: number): string;
  ```

- [ ] **Step 1: Write the failing tests** con las cadenas exactas:
  - `textoOpcionesEnvio([{clave:"fija",nombre:"Envío local",precio:8000,dias:null},{clave:"t:Interrapidísimo",nombre:"Interrapidísimo",precio:12000,dias:2}])` da `"¿Cómo te lo enviamos?\n1. Envío local: $8.000\n2. Interrapidísimo: $12.000 (2 días)\n\nRespóndeme con el número."`
  - `textoResumen(bolsa con 1 × «Cargador Xiaomi 20W USB-C» 39900 y 2 × «Cable USB-C 1 m» 12900, shipping_total 12000, total 77700, "Interrapidísimo", link con vence a las 15:45 de Bogotá)` da `"Tu pedido en luladev:\n• 1 × Cargador Xiaomi 20W USB-C · $39.900\n• 2 × Cable USB-C 1 m · $25.800\nEnvío (Interrapidísimo): $12.000\n*Total: $77.700*\n\nPaga aquí: <url>\nEl link sirve hasta las 3:45 p. m."` El renglón de cada item lleva `cantidad × unit_price`, y a `title` se le agrega ` · variant_title` si hay variante.
  - `textoPagoRecibido("Laura", 77700, 1234)` da `"Recibimos tu pago de $77.700, Laura. Tu pedido en luladev es el #1234 y ya lo estamos alistando."`
- [ ] **Step 2:** FAIL. **Step 3:** implementa. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(tienda): textos deterministas de envío, resumen y pago`.

### Task 4: Orquestador del cobro y herramienta `opciones_envio_tienda`

**Files:**
- Create: `src/lib/tienda/cobro.ts`, `src/lib/agent/tools/builtin/opciones-envio-tienda.ts`
- Modify: `src/lib/agent/tools/registry.ts` (registra `opciones_envio_tienda`)
- Test: `src/lib/agent/tools/builtin/opciones-envio-tienda.test.ts`

**Interfaces:**
- Consumes: `tiendaDeOrg` y `MedusaStore` (Tarea 2), los textos (Tarea 3), `sendText` y `recipientFrom` (como en `enviar-checkout.ts`), y `recordOutboundText` de `_record-outbound.ts`.
- Produces en `cobro.ts`:
  ```ts
  export type DatosCobro = { items: { variantId: string; cantidad: number }[]; cliente: { nombre: string; correo: string }; direccion: { linea1: string; linea2?: string; ciudad: string; departamento: string } };
  export function huella(d: DatosCobro): string; // items ordenados por variantId + dirección normalizada, sin envío
  export function prepararBolsa(ctx: ToolContext, d: DatosCobro): Promise<
    | { tipo: "opciones"; pedidoId: string; opciones: OpcionCompra[] }
    | { tipo: "link-vivo"; pedidoId: string; venceA: string; mismaBolsa: boolean }>;
  export function cobrar(ctx: ToolContext, pedidoId: string, clave: string): Promise<{ venceA: string }>;
  export function enviarAlCliente(ctx: ToolContext, texto: string): Promise<void>; // sendText + recordOutboundText; lanza ErrorTienda si Meta falla
  ```
- La huella se guarda en `shippingAddressJson` como `{ ...direccion, huella }`.

Cómo funciona `prepararBolsa`:
1. Saca el celular de la conversación. Si no es `+57` con 10 dígitos, lanza `ErrorTienda("El número no es colombiano: el envío es solo nacional.", false)`.
2. Busca el último pedido `pendiente` de la conversación que tenga `medusaCartId`.
3. Si tiene link vivo (`store.linkVivo`):
   - Con la misma huella, devuelve `link-vivo` con `mismaBolsa: true`.
   - Con otra huella, devuelve `link-vivo` con `mismaBolsa: false`, sin tocar Medusa.
4. Si no hay link vivo:
   - Reutiliza la bolsa (`cambiarItems`) o crea pedido y bolsa nuevos. El id del pedido de Lula se genera primero y la fila se inserta en `pendiente` con `paymentMethod: "efipay_tienda"` antes de llamar a Medusa.
   - Si Medusa falla antes de que exista `medusaCartId`, la fila se borra.
   - Pone la dirección y consulta `opcionesDeEnvio`.
   - Con `null`, lanza `ErrorTienda("Todavía no llegamos a esa ciudad.", true)`.

Lo que hace la herramienta:
- **`opciones_envio_tienda`.** Parámetros: `DatosCobro`, sin ningún campo de dinero.
  - **Con varias opciones:** manda `textoOpcionesEnvio` y devuelve `{ opciones: [{ n, clave, nombre }], siguiente: "Cuando el cliente elija, llama cobrar_en_tienda con la clave." }`, sin precios.
  - **Con una sola opción:** llama `cobrar` directo y devuelve `{ enviado: true, venceA }`.
  - **Con `link-vivo` y `mismaBolsa`:** reenvía el resumen (`leerBolsa` + `linkVivo`) y devuelve `{ enviado: true, venceA }`.
  - **Con `link-vivo` sin `mismaBolsa`:** devuelve `{ ok:false, error: "El cliente ya tiene un link de pago vivo hasta las <hora>. Que pague ese o espere a que venza para cambiar el pedido." }`.
  - **Con `ErrorTienda`:** devuelve `{ ok:false, error: e.message }`. Cualquier otro error devuelve `"La tienda no respondió. Escala a una persona."`.
- **Descripción para el modelo:** «Arma el pedido en la tienda con los productos (variantId de buscar_producto), el cliente y la dirección, y le envía al cliente las opciones de envío con su precio. Nunca escribas precios, envío ni totales: los manda esta herramienta.»

- [ ] **Step 1: Write the failing tests.** Mockea `MedusaStore` con `vi.mock("@/lib/tienda/medusa-store")` y `sendText`:
  - `"crea el pedido pendiente con medusaCartId y manda las opciones sin cifras al modelo"`: `JSON.stringify(r.data)` no contiene `"$"` ni dígitos de precio, y `sendText` recibió `textoOpcionesEnvio(...)`.
  - `"con una sola opción cobra de una"`: se llamó `crearLink` y `r.data.enviado === true`.
  - `"bolsa cambiada con link vivo no toca Medusa y devuelve la hora"` (Review Focus 2): no se llamaron `cambiarItems` ni `crearLink`, y el error contiene `"hasta las"`.
  - `"número no colombiano no cobra"`: con `+1555…`, el resultado es `ok:false` y no hubo llamadas a Medusa.
  - `"si Medusa falla al crear la bolsa no queda pedido a medias"`: `crearBolsa` lanza y `orders` queda vacía.
- [ ] **Step 2:** FAIL. **Step 3:** implementa `cobro.ts` (`prepararBolsa`, `huella`, `enviarAlCliente`) y la herramienta, y regístrala. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(agente): opciones_envio_tienda arma la bolsa en Medusa y manda las opciones`.

### Task 5: Herramienta `cobrar_en_tienda`

**Files:**
- Modify: `src/lib/tienda/cobro.ts` (implementa `cobrar`)
- Create: `src/lib/agent/tools/builtin/cobrar-en-tienda.ts`
- Modify: `src/lib/agent/tools/registry.ts`
- Test: `src/lib/agent/tools/builtin/cobrar-en-tienda.test.ts`

**Interfaces:**
- Consumes: `prepararBolsa`, `enviarAlCliente` y `MedusaStore`.
- Parámetros: `{ clave: string }`. El pedido es el último `pendiente` con `medusaCartId` de la conversación.

Cómo funciona `cobrar`:
1. Si ya hay link vivo, reenvía el resumen y no crea sesión (Review Focus 1).
2. Si no, `aplicarEnvio` → `crearLink` → `leerBolsa`.
3. Actualiza el pedido: `itemsJson` con `[{variantId, nombre, cantidad, precioUnitario}]` de Medusa, `totalCop = bolsa.total`, `shippingQuoteJson = {clave, nombre, precio: bolsa.shipping_total}`, `linkPagoUrl` y `linkPagoVenceAt`.
4. Manda `textoResumen` y devuelve `{ venceA }`.

La herramienta devuelve `{ enviado: true, venceA, nota: "El resumen y el link ya le llegaron al cliente. No repitas cifras ni el link." }`. La descripción dice que se usa después de que el cliente elige el envío de `opciones_envio_tienda`.

- [ ] **Step 1: Write the failing tests:**
  - `"aplica el envío, crea el link y guarda las cifras de Medusa"`: `totalCop` es el `bolsa.total` del mock (no una suma propia) y `linkPagoUrl` es la url.
  - `"llamarla dos veces no crea dos sesiones"` (Review Focus 1): la segunda vez `linkVivo` devuelve el link, `crearLink` se llamó una sola vez y el resumen se mandó dos veces.
  - `"transportadora que ya no se ofrece devuelve el error para volver a elegir"` (Review Focus 4): `aplicarEnvio` lanza `ErrorTienda` paraCliente y `crearLink` no se llamó.
  - `"sin pedido pendiente de la tienda responde error"`.
- [ ] **Step 2:** FAIL. **Step 3:** implementa. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(agente): cobrar_en_tienda crea el link de Efipay y manda el resumen`.

### Task 6: Guardas en el prompt

**Files:**
- Modify: `src/lib/agent/context.ts` (`buildSystemPrompt`)
- Test: `src/lib/agent/context.test.ts`

**Interfaces:**
- Consumes: los nombres de las herramientas activas que `buildSystemPrompt` ya recibe. Si no los recibe, se agrega el parámetro opcional `herramientas?: string[]` y `turn.ts` y `simulate.ts` se lo pasan desde `resolveTools`.
- Si está `cobrar_en_tienda`, se agrega la sección exacta:
  ```
  ## Cobro en la tienda
  - Precios, envío y totales los envía solo la herramienta. Nunca escribas una cifra de dinero.
  - Para vender: busca el producto, pide nombre completo, correo, dirección, ciudad y departamento, y llama opciones_envio_tienda.
  - Cuando el cliente elija el envío, llama cobrar_en_tienda con la clave.
  - Si te preguntan el total, di que va en el resumen que le llegó.
  - Si quiere pagar en efectivo o por Bre-B, mándalo a luladev.com con enviar_checkout.
  ```

- [ ] **Step 1: Write the failing tests:** `"con cobrar_en_tienda el prompt trae la sección de cobro"` y `"sin la herramienta no la trae"`.
- [ ] **Step 2:** FAIL. **Step 3:** implementa. **Step 4:** PASS, y los tests de `turn` y `simulate` siguen verdes.
- [ ] **Step 5:** commit `feat(agente): reglas de cobro en tienda en el prompt`.

### Task 7: Aviso de pago en Lula

**Files:**
- Create: `src/lib/tienda/aviso-pedido.ts`, `src/app/api/webhook/tienda-pedido/route.ts`, `src/lib/tienda/plantillas.ts` (por ahora solo `export const PLANTILLA_PEDIDO_PAGADO = "pedido_pagado"`; la Tarea 8 completa este archivo)
- Modify: `src/lib/env.ts` (`LULA_TIENDA_WEBHOOK_SECRET: z.string().min(32).optional()`)
- Test: `src/lib/tienda/aviso-pedido.test.ts`

**Interfaces:**
- Consumes: `textoPagoRecibido` (Tarea 3), `sendText`, `sendTemplate(settings, {to, templateName:"pedido_pagado", language:"es", components:[{type:"body", parameters:[nombre, total, displayId].map(text => ({type:"text", text}))}]})`, `recordOutboundText`, `conversationNotes` y `PLANTILLA_PEDIDO_PAGADO`.
- Produces:
  ```ts
  export type AvisoPedido = { orderId: string; displayId: number; cartId: string; total: number; metadata: Record<string, unknown> };
  export function firmaValida(cuerpo: string, firma: string | null, secreto: string): boolean;
  export function atenderAvisoPedido(db: DB, aviso: AvisoPedido): Promise<{ status: 200 | 404 }>;
  ```
- **Ruta:** `POST`, `runtime = "nodejs"`. Sin secreto responde 503, con firma mala 401, con cuerpo inválido (zod) 400, y si no, lo que devuelva `atenderAvisoPedido`.

Cómo funciona `atenderAvisoPedido`:
1. Busca el pedido por `metadata.lula_pedido_id` y exige que su `medusaCartId === cartId`. Si no coincide, responde 404. La org sale de la fila, no del cuerpo.
2. Si ya está `pagado` con ese `medusaOrderId`, responde 200 sin hacer nada.
3. Actualiza `status: "pagado"`, `medusaOrderId`, `medusaDisplayId` y `medusaOrderUrl`.
4. Si `total !== totalCop`, agrega una nota «Medusa cobró $X y Lula tenía $Y».
5. **Confirmación:**
   - Si el último mensaje entrante tiene menos de 24 h, manda `textoPagoRecibido` como texto.
   - Si tiene más, manda la plantilla, y si Meta la rechaza deja la nota «No se pudo confirmar por WhatsApp: el correo de Medusa ya le llegó».
   - Siempre registra con `recordOutboundText`.
   - Un fallo al confirmar nunca cambia el 200.

- [ ] **Step 1: Write the failing tests:**
  - `"marca pagado con el link del admin y confirma por texto dentro de 24h"`: `medusaOrderUrl === "https://admin.luladev.com/app/orders/order_1"` y `sendText` recibió `textoPagoRecibido(...)`.
  - `"aviso repetido no confirma dos veces"` (Review Focus 3): se llama dos veces, `sendText` se llamó 1 vez y las dos respuestas son 200.
  - `"cartId distinto responde 404 y no toca el pedido"` (Review Focus 5).
  - `"firma mala no pasa firmaValida"` y `"firma correcta pasa"` (Review Focus 5).
  - `"fuera de 24h usa la plantilla pedido_pagado"`.
  - `"total distinto deja nota pero marca pagado"`.
- [ ] **Step 2:** FAIL. **Step 3:** implementa el handler y la ruta. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(tienda): Lula recibe el aviso de pedido pagado de Medusa`.

### Task 8: Plantillas de la tienda en Configuración › Meta

**Files:**
- Modify: `src/lib/tienda/plantillas.ts` (creado en la Tarea 7)
- Create: `src/app/(app)/configuracion/meta/_components/plantillas-tienda.tsx`
- Modify: `src/app/(app)/configuracion/meta/page.tsx` (muestra la sección solo si el catálogo de la org es Medusa) y `src/app/(app)/configuracion/actions.ts` (acción nueva)
- Test: `src/lib/tienda/plantillas.test.ts`

**Interfaces:**
- Consumes: `listTemplates(creds, {fresh:true})`, `createTemplate(creds, CreateTemplateInput)` y `credsFromSettings` de `src/lib/meta/graph.ts`.
- Produces:
  ```ts
  export const PLANTILLA_PEDIDO_PAGADO = "pedido_pagado";
  export const PLANTILLAS_TIENDA: CreateTemplateInput[]; // por ahora solo pedido_pagado, con el cuerpo de las Global Constraints
  export type EstadoPlantilla = { nombre: string; estado: "APPROVED" | "PENDING" | "REJECTED" | "PAUSED" | "falta" };
  export function estadoPlantillasTienda(creds: GraphCreds): Promise<EstadoPlantilla[]>;
  export function crearPlantillasFaltantes(creds: GraphCreds): Promise<{ creadas: string[]; errores: { nombre: string; error: string }[] }>;
  ```
- **UI:**
  - Muestra una lista con nombre y estado en texto, con el mismo estilo de las otras secciones de esa página.
  - Lleva el botón «Crear las que faltan», que llama la acción y refresca.
  - Muestra el error de Meta tal cual.
  - El acceso es solo para admin, igual que las otras acciones de `configuracion/actions.ts`.

- [ ] **Step 1: Write the failing tests** (con `fetch` de Graph mockeado):
  - `"marca falta la que no existe en la WABA"`.
  - `"crea solo las que faltan"`: con `pedido_pagado` ya `PENDING`, `createTemplate` no se llama.
  - `"un error de Meta se devuelve por plantilla y no corta las demás"`.
- [ ] **Step 2:** FAIL. **Step 3:** implementa la lib, la acción y el componente. **Step 4:** PASS, y `bun run lint` está limpio.
- [ ] **Step 5:** commit `feat(meta): sección de plantillas de la tienda con botón para crear las que faltan`.

### Task 9: Cancelar cobros vencidos en el cron

**Files:**
- Modify: `src/lib/tienda/cobro.ts` (agrega `cancelarCobrosVencidos`) y `src/app/api/cron/run-scheduled/route.ts`
- Test: `src/lib/tienda/cobro.test.ts`

**Interfaces:**
- Produces: `export function cancelarCobrosVencidos(db: DB, ahora?: Date): Promise<number>`. Pasa a `cancelado` los pedidos `pendiente` con `paymentMethod: "efipay_tienda"` y `linkPagoVenceAt` de hace más de 48 h. En la ruta se llama en su propio `try`, después de las campañas, como el barrido del agente.

- [ ] **Step 1: Write the failing test:** `"cancela solo los de la tienda vencidos hace más de 48 h"`, con tres filas: una vencida hace 49 h (se cancela), una vencida hace 47 h (sigue) y un pedido de otro `paymentMethod` vencido (sigue).
- [ ] **Step 2:** FAIL. **Step 3:** implementa. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(tienda): cancelar cobros de la tienda vencidos hace 48 h`.

### Task 10: La tienda avisa a Lula (repo luladev-tienda)

**Files** (en `~/dev/luladev-tienda/apps/backend/src`):
- Create: `lib/avisar-lula.ts`, `lib/__tests__/avisar-lula.unit.spec.ts`, `subscribers/avisar-lula.ts`, `jobs/reintentar-avisos-lula.ts`
- Modify: `lib/env.ts` (`LULA_URL: z.url().optional()` y `LULA_WEBHOOK_SECRET: secreto.optional()`, usando el `secreto` que ya existe en ese archivo)

**Interfaces:**
- Produces:
  ```ts
  export const MARCA_AVISADO = "lula_avisado_at";
  export function firmar(cuerpo: string, secreto: string): string; // HMAC-SHA256 hex
  export function avisoDe(pedido: { id: string; display_id: number; total: number; metadata: Record<string, unknown> | null; cart_id: string }): string | null; // JSON del cuerpo; null si metadata.origen !== "lula"
  export function avisarLula(o: { url: string; secreto: string; cuerpo: string; fetch?: typeof fetch }): Promise<boolean>; // POST {url}/api/webhook/tienda-pedido con x-lula-firma; true si 2xx; nunca lanza; tope 10 s
  ```
- El cuerpo es `{orderId, displayId, cartId, total, metadata}`, la misma forma que `AvisoPedido` de la Tarea 7.
- **El suscriptor (`order.placed`, `subscriberId: "luladev-avisar-lula"`):**
  - Lee `id`, `display_id`, `total`, `metadata` y el `cart_id` con `query.graph` sobre la entidad `order_cart`, igual que `jobs/revisar-pagos-efipay.ts`.
  - Si `avisarLula` da true, actualiza `order.metadata[MARCA_AVISADO]` con el módulo de pedidos (`Modules.ORDER`, `updateOrders`), conservando la metadata que ya había.
  - Nunca lanza.
- **El trabajo:** corre cada 10 minutos (`schedule: "*/10 * * * *"`) y pide los pedidos de las últimas 48 h con `metadata`. En código filtra `origen === "lula"` sin `MARCA_AVISADO` y repite el aviso.

- [ ] **Step 1: Write the failing tests:**
  - `"avisoDe ignora pedidos que no vienen de Lula"`.
  - `"firmar coincide con un HMAC conocido"`: compara con `createHmac("sha256","s".repeat(32)).update("{}").digest("hex")`.
  - `"avisarLula manda la firma y devuelve false sin lanzar si Lula falla"`, con fetch falso que da 500 y otro que lanza.
- [ ] **Step 2:** `cd apps/backend && bun run test:unit -- avisar-lula` → FAIL.
- [ ] **Step 3:** implementa la lib, el suscriptor, el trabajo y el env.
- [ ] **Step 4:** PASS, `bunx tsc --noEmit` está limpio y `bun run test:unit` está completo y verde.
- [ ] **Step 5:** commit en luladev-tienda `feat(lula): avisar a Lula cuando se paga un pedido armado en el chat`.

### Task 11: Sincronizar cancelación y despacho (los dos repos)

**Files:**
- Lula: modifica `src/lib/tienda/aviso-pedido.ts`, `src/lib/tienda/mensajes.ts`, `src/lib/tienda/plantillas.ts` y `src/lib/tienda/cobro.ts` (agrega `lula_conversacion_url` a la metadata de la bolsa). Tests en los mismos `*.test.ts`.
- Tienda: modifica `lib/avisar-lula.ts` y `jobs/reintentar-avisos-lula.ts`, y crea `subscribers/avisar-lula-estado.ts` (`order.canceled` y `shipment.created`).

**Interfaces:**
- `AvisoPedido` gana `tipo: "pagado" | "cancelado" | "despachado"` y `guia?: { numero: string; url?: string | null; transportadora?: string | null }`. Un cuerpo sin `tipo` se toma como `"pagado"`, para que la Tarea 10 siga sirviendo.
- **Tienda:**
  - `avisoDe(pedido, tipo, guia?)` y `MARCA_AVISADO` pasan a `marcaAvisado(tipo) => \`lula_avisado_${tipo}_at\``. El viejo `lula_avisado_at` cuenta como `pagado`.
  - Para `shipment.created`, el evento trae el id del fulfillment. Con `query.graph` se resuelve `order_fulfillment` → `order_id`, y del fulfillment se leen `labels.tracking_number` y `labels.tracking_url`.
- **Lula:**
  - `export function textoDespachado(displayId: number, guia: {numero: string; url?: string | null; transportadora?: string | null}): string`. Con `{numero:"240012345678", url:null, transportadora:"Interrapidísimo"}` y 1234 da `"Tu pedido #1234 ya salió con Interrapidísimo. Guía: 240012345678."`. Con url agrega `"\nSíguelo aquí: <url>"`, y sin transportadora omite « con …».
  - `PLANTILLAS_TIENDA` suma `pedido_despachado`, con el cuerpo del spec.

- [ ] **Step 1: Write the failing tests:**
  - Lula: `"cancelado pasa el pedido a cancelado con nota y no escribe al cliente"`.
  - Lula: `"despachado guarda dispatchedAt y la guía y avisa al cliente"`.
  - Lula: `"despachado repetido no avisa dos veces"`.
  - Lula: `"aviso sin tipo se toma como pagado"`.
  - Lula: `"la bolsa lleva lula_conversacion_url"`.
  - Tienda: `"avisoDe arma el cuerpo de despachado con la guía"` y `"marcaAvisado por tipo"`.
- [ ] **Step 2:** FAIL en los dos repos. **Step 3:** implementa. **Step 4:** PASS, y tsc y lint están limpios en los dos.
- [ ] **Step 5:** commits `feat(tienda): Lula sigue la cancelación y el despacho de Medusa` (wa-blast) y `feat(lula): avisar a Lula de cancelaciones y despachos` (luladev-tienda).

### Task 12: Despliegue y prueba real

Los dos repos quedan desplegados y probados de punta a punta.

- [ ] **Step 1:** genera los secretos (`openssl rand -hex 32`, el mismo valor en los dos lados) sin imprimirlos. Escríbelos con `sed`/`echo >>` en `/opt/wa-blast/.env.local` (`LULA_TIENDA_WEBHOOK_SECRET`) y en `/opt/luladev-tienda/backend.env` (`LULA_WEBHOOK_SECRET`, `LULA_URL=https://whats.luladev.com`). Respalda antes cada archivo con `.bak-lula-cobro-<fecha>`.
- [ ] **Step 2:** despliega la tienda (`~/dev/luladev-tienda/deploy/desplegar.sh`) y Lula (`~/Documents/wa-blast/deploy/deploy.sh`, después del commit). Las migraciones de Lula corren en el deploy. Revisa el health check de ambos.
- [ ] **Step 3:** en la org de luladev de Lula, actualiza `agent_tools` con SQL por `ssh` (respalda `data.db` antes): agrega y activa `opciones_envio_tienda` y `cobrar_en_tienda`, y desactiva `crear_pedido`, `calcular_total` y `generar_link_pago`.
- [ ] **Step 4:** en Configuración › Meta de Lula, Luis pulsa «Crear las que faltan». `pedido_pagado` y `pedido_despachado` quedan en PENDING.
- [ ] **Step 5:** prueba real en el chat de prueba de Luis, con un producto barato:
  - Lula pide los datos, manda las opciones y luego el resumen con link.
  - **Luis paga.** Es plata real, así que lo hace él.
  - Luego se comprueba: el pedido existe en Medusa con `metadata.origen = "lula"` y `lula_avisado_at`, el pedido de Lula está en `pagado` con el link al admin, y la confirmación llegó por WhatsApp. Después Luis crea el envío con una guía de prueba en el admin de Medusa, y se comprueba que el pedido de Lula queda despachado y que el cliente recibe la guía.
- [ ] **Step 6:** actualiza la memoria `project_luladev_laura_resend_nov28.md`, o crea una aparte para este cobro, con lo que quedó y las trampas encontradas.
