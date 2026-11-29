# Lula cobra con link de Efipay sobre una bolsa de Medusa

Fecha: 2026-11-28 · Repos: `wa-blast` (Lula) y `luladev-tienda` (Medusa + vitrina)

## Para qué

Luis quiere que Lula, el agente de WhatsApp de luladev, cierre la venta dentro del chat:
1. Genera un link de pago directo con Efipay.
2. Cuando el cliente paga, queda el pedido en Medusa (donde se alista y despacha).
3. También queda el pedido en Lula, con el link al pedido de Medusa.

Hoy el cliente tiene que ir a luladev.com y repetir la compra. Lula ya trae un `generar_link_pago`, pero tiene tres problemas:
- Cobra con el total que arma Lula.
- Nunca se entera del pago: el webhook de Lula responde 503 porque falta `EFIPAY_WEBHOOK_TOKEN`.
- No crea nada en Medusa.

Regla de Luis: **el modelo no calcula ni escribe totales**. Una herramienta arma y envía el resumen de forma determinista, así el modelo no puede alucinar precios, envío ni total.

## Metas

- El cliente recibe en WhatsApp un resumen armado por código. Lleva productos, cantidades, precio de cada uno, envío, total, link de pago y hora de vencimiento, y todas las cifras salen de Medusa.
- Al pagar, el pedido se crea en Medusa con la lógica que ya existe en la tienda (sesión Efipay, aviso, trabajo de revisión, correos y aviso a Luis).
- El pedido de Lula pasa a `pagado` y guarda el id y el link del pedido en el admin de Medusa (`https://admin.luladev.com/app/orders/{id}`).
- El cliente recibe por WhatsApp la confirmación del pago con el número de pedido de Medusa.

## Fuera de alcance

- Bre-B, efectivo y Addi desde el chat. Por ahora solo el link de Efipay (tarjeta, PSE, Nequi, etc.).
- Hacer la guía de envío: sigue a mano, como hoy.
- Otras orgs de Lula. Esto queda solo para orgs cuyo catálogo es Medusa.
- Reemplazar el `generar_link_pago` actual para orgs sin Medusa.

## Lo que no puede pasar

- Que el modelo escriba un total, un precio o un costo de envío por su cuenta. El texto con cifras sale de la herramienta y llega al cliente sin pasar por el modelo.
- Que se cobre una cifra distinta de la que muestra Medusa.
- Dos cobros vivos para la misma bolsa. Efipay no deja anular un link, y la vitrina ya evita esto con `enlaceAnterior`.
- Un pedido pagado en Medusa que Lula no se entera de que existe, o un pedido duplicado.

## Cómo funciona hoy (lo que se reutiliza)

**Tienda (Medusa v2).** La vitrina, `apps/storefront/src/lib/pagar.ts`, cobra con la API pública y su llave publicable, en este orden:
1. `POST /store/carts/:id` con correo y direcciones.
2. Envío: una opción fija, o Envia con `GET /store/carts/:id/transportadoras?ciudad=&departamento=` y después `POST /store/carts/:id/shipping-methods {option_id, data:{transportadora}}`.
3. `POST /store/payment-collections {cart_id}`.
4. `POST /store/payment-collections/:id/payment-sessions {provider_id:"pp_efipay_efipay", data:{cart_id, cliente:{nombre, correo, celular}}}`.
5. El link sale en `payment_sessions[].data.url`.

El link vence a las 2 horas y la vitrina no emite otro mientras uno siga vivo. Medusa cierra la bolsa y crea el pedido solo cuando Efipay dice aprobado, por tres caminos:
- El regreso a `/pagar/regreso`.
- El aviso `/hooks/payment/efipay_efipay`.
- El trabajo `revisar-pagos-efipay`, que corre cada 10 minutos.

`completeCartWorkflow` copia `cart.metadata` al pedido (`core-flows/dist/cart/workflows/complete-cart.js`, línea 456). Ya existe el suscriptor `pedido-nuevo` sobre `order.placed`, que manda el correo al comprador y avisa a Luis.

**Lula (wa-blast).**
- El catálogo Medusa vive en `src/lib/agent/integrations/catalog/medusa.ts`. Usa `backendUrl`, `publishableKey` y `regionId` de la integración de la org, y `buscar_producto` ya devuelve ids de variante de Medusa.
- La tabla `orders` tiene `itemsJson`, `totalCop`, `status` (pendiente/confirmado/pagado/cancelado), `paymentMethod`, `shippingAddressJson` y `shippingQuoteJson`.
- `enviar_foto_producto` demuestra que una herramienta puede mandar el mensaje de WhatsApp ella misma, con `_record-outbound`.
- Ya hay un timer de systemd que llama `/api/cron/run-scheduled`.

## Enfoques considerados

1. **Bolsa en Medusa (elegido por Luis).** Lula arma una bolsa real de Medusa con la API pública y crea la sesión de Efipay de la tienda. Medusa calcula precios, envío y total, y crea el pedido al pagar con su lógica ya probada. Lula solo se entera del pedido.
   - A favor: una sola fuente de cifras, cero lógica de pago nueva, y los correos, avisos y revisiones de la tienda funcionan igual.
   - En contra: Lula depende de que Medusa esté arriba para cobrar.
2. **Lula cobra con su Efipay y luego crea el pedido en Medusa con la API de admin.** Lula pondría las cifras, y habría que copiar en Lula toda la lógica de aviso, revisión y reversos que ya tiene la tienda.
3. **Mandar al cliente a luladev.com con la bolsa precargada.** Es más simple, pero no es un link de pago directo y el cliente sigue llenando el formulario.

## Diseño

### 1. Datos que junta el agente

El agente conversa como hoy y junta los datos:
- Productos, con el id de variante que da `buscar_producto`.
- Cantidades.
- Nombre completo.
- Correo: Medusa lo exige para cerrar la bolsa y ahí llega la confirmación.
- Dirección, barrio, ciudad y departamento.

El celular sale del contacto de WhatsApp. No inventa ninguno de estos datos: si falta uno, lo pide.

### 2. Herramienta nueva `cobrar_en_tienda`

Es determinista y solo se registra en orgs con catálogo Medusa.
- **Entrada:** `items: [{variantId, cantidad}]`, `cliente: {nombre, correo}`, `direccion: {linea1, linea2?, ciudad, departamento}` y la elección de envío (ver la pregunta abierta 1).
- **No recibe:** precios, totales ni costo de envío. El esquema no tiene dónde ponerlos.

Lo que hace, en orden:
1. Busca si la conversación ya tiene un pedido de Lula `pendiente` con `medusaCartId`.
   - Si su link sigue vivo y los items, la dirección y el envío son los mismos, reenvía ese mismo resumen y link sin crear otro cobro.
   - Si cambió algo y el link sigue vivo, no cobra de nuevo. Le dice al modelo que el cliente tiene un link vigente hasta la hora H y que debe esperar a que venza o pagar ese.
   - Es la misma regla que `enlaceAnterior` en la vitrina.
2. Crea la bolsa con `POST /store/carts {region_id, email, items, metadata}`. Si hay una bolsa reutilizable sin cobro vivo, la actualiza.
   - `metadata = {origen:"lula", lula_org_id, lula_conversacion_id, lula_pedido_id}`.
3. Pone la dirección de envío y de facturación. El teléfono va en formato colombiano.
4. Envío: pide las opciones a la tienda y aplica la elegida (pregunta abierta 1).
5. Crea la colección de pago y la sesión `pp_efipay_efipay` con `cliente:{nombre, correo, celular}`.
6. Lee la bolsa final de Medusa: items con título, variante, cantidad y precio unitario, más subtotal, envío y total.
7. Guarda o actualiza el pedido de Lula:
   - `status: pendiente`, `paymentMethod: "efipay_tienda"`.
   - `itemsJson`, `totalCop` y `shippingQuoteJson` copiados de Medusa.
   - `shippingAddressJson`, `medusaCartId` y la hora de vencimiento del link.
8. Arma el resumen con código (plantilla fija, formato COP) y lo **envía ella misma** por WhatsApp con `_record-outbound`. Así queda en la bandeja como mensaje de Lula.
9. Al modelo le devuelve solo `{enviado: true, venceA: "3:45 p. m."}` y la instrucción de no repetir cifras ni el link, solo acompañar ("te lo dejé arriba").

Si algo falla (Medusa caída, variante inexistente o sin inventario, dirección que Envia no cubre), devuelve un error claro para que el modelo le pida al cliente lo que falta o escale. Nunca da un total aproximado.

Resumen de ejemplo (la plantilla exacta queda al constructor):

```
Tu pedido en luladev:
• 1 × Cargador Xiaomi 20W USB-C · $39.900
• 2 × Cable USB-C 1 m · $25.800
Envío (Interrapidísimo): $12.000
*Total: $77.700*

Paga aquí: https://…efipay…
El link sirve hasta las 3:45 p. m.
```

### 3. Guardas en el prompt

- La descripción de `cobrar_en_tienda` y una sección del prompt dicen tres cosas: los precios y totales los da solo la herramienta, si el cliente pregunta el total la respuesta es "te lo envié en el resumen", y no se escriben cifras de dinero inventadas.
- `calcular_total` y `generar_link_pago` no se ofrecen en orgs con Medusa, para que el modelo no tenga dos caminos.
- En esas orgs, `crear_pedido` queda solo para pedidos sin pago en línea, o se oculta (lo decide el constructor; ver la pregunta 3).

### 4. Aviso de pago: Medusa → Lula

- **Tienda, suscriptor nuevo `avisar-lula` sobre `order.placed`:**
  - Si `order.metadata.origen === "lula"`, hace `POST` a `{LULA_URL}/api/webhook/tienda-pedido` con `{orderId, displayId, cartId, total, metadata}`, firmado con HMAC-SHA256 del cuerpo usando `LULA_WEBHOOK_SECRET`.
  - Si Lula responde 2xx, marca `order.metadata.lula_avisado_at`.
  - Nunca lanza un error que dañe el pedido.
- **Respaldo en la tienda:** el trabajo `revisar-pagos-efipay`, que ya corre cada 10 minutos, reintenta los pedidos con `origen: "lula"` sin `lula_avisado_at` de las últimas 48 horas.
- **Lula, ruta nueva `/api/webhook/tienda-pedido`:**
  - Verifica la firma y busca el pedido por `lula_pedido_id` y `medusaCartId`.
  - Es idempotente: si ya está `pagado` con ese `medusaOrderId`, responde 200 sin hacer nada.
  - Si no, lo pasa a `pagado` y guarda `medusaOrderId`, `medusaDisplayId` y `medusaOrderUrl`.
  - Manda al cliente la confirmación determinista por WhatsApp ("Recibimos tu pago. Tu pedido es el #1234…").
  - La confirmación se envía aunque la ventana de 24 h se haya cerrado: si está cerrada, va con plantilla. Ver la pregunta 2.
  - Si el total que llega no es el `totalCop` guardado, igual marca pagado (Medusa manda) y deja una nota interna en la conversación.

### 5. Cambios de datos en Lula

Migración en `orders`:
- `medusa_cart_id`
- `medusa_order_id`
- `medusa_display_id`
- `medusa_order_url`
- `link_pago_vence_at`
- `link_pago_url`

El pedido muestra en el panel de Lula el link "Ver en Medusa".

### 6. Configuración

- **Lula:** la integración Medusa de la org ya trae `backendUrl` y `publishableKey`. Se agrega `LULA_TIENDA_WEBHOOK_SECRET` en `.env.local`.
- **Tienda:** se agregan `LULA_URL` y `LULA_WEBHOOK_SECRET` en `backend.env`.

## Decisiones tomadas tras la revisión (llamadas de Claude, Luis puede corregirlas)

- **Orden de las operaciones.** La herramienta genera el id del pedido de Lula primero y crea la fila en `pendiente` antes de tocar Medusa, para que `lula_pedido_id` ya exista cuando se escribe en la metadata de la bolsa. Si Medusa falla antes de que exista el link, la fila se borra y no queda un pedido a medias.
- **Dónde se guarda el link.** A la migración se suma `link_pago_url`. Sin ella, reenviar el link vivo obligaría a pedirlo de nuevo a Medusa.
- **Envío.** Lula usa la misma regla que la vitrina (`elegirEnvios` en `pagar.ts`): opciones fijas según la ciudad, más las transportadoras de Envia donde haya cobertura. Las dos las sirve la tienda, así que Lula no copia tarifas. Donde no haya ninguna opción, la herramienta devuelve error y el agente escala.
- **Link vencido o pago rechazado.** El pedido sigue en `pendiente`. Si el cliente vuelve a pedir el link después de que venció, se crea una sesión nueva sobre la misma bolsa y se reenvía el resumen. Un pedido `pendiente` con link vencido hace más de 48 horas pasa a `cancelado` en el cron de Lula. Mientras el link no vence, Efipay deja reintentar un pago rechazado en ese mismo link.
- **Webhook y orgs.** El webhook no confía en `lula_org_id` del cuerpo. Busca el pedido por `lula_pedido_id`, verifica que su `medusa_cart_id` coincida con `cartId` y usa la org guardada en la fila.
- **Inventario.** Medusa ya valida el inventario al crear la bolsa y al agregar items (`confirmVariantInventoryWorkflow` en `create-carts` y `add-to-cart`), así que una variante agotada falla antes del cobro. Si alguien compra la última unidad mientras el link está vivo, el caso lo cubre la revisión de "cobros sin pedido" que la tienda ya tiene, y que le avisa a Luis.
- **Celular.** Se usa el número del contacto de WhatsApp. Si es colombiano (+57), van los últimos 10 dígitos, como hace hoy el cliente de Efipay. Si no es colombiano, la herramienta no cobra y el agente escala, porque el envío es solo nacional.

## Llamadas del constructor (marcadas como tales)

- Nombre de la herramienta (`cobrar_en_tienda`), plantilla exacta del resumen y de la confirmación, y forma de la firma HMAC.
- Cómo se compara "lo mismo" para reutilizar un link vivo (items + dirección + envío).
- Pruebas: unitarias de la herramienta con un Medusa simulado, de la ruta del webhook (firma, idempotencia, total distinto) y del suscriptor. Al final, una prueba real con un producto barato.

## Respuestas a las preguntas abiertas

Las tres las confirmó Luis el 28-nov. La 3 queda por la sincronización: un pedido de `crear_pedido` no tendría su par en Medusa.

1. **Transportadora: la elige el cliente en el chat (Luis, 28-nov)**, como en /pagar de la vitrina. El cobro va en dos pasos:
   - `opciones_envio_tienda` recibe la dirección y devuelve las opciones con su precio. Las muestra la herramienta, no el modelo.
   - `cobrar_en_tienda` recibe el `id` de la opción elegida.

   Si hay una sola opción, se aplica directo y no se pregunta.
2. **Confirmación del pago (Luis, 28-nov): sí lleva plantilla.**
   - Con la ventana de 24 horas abierta, la confirmación sale como texto libre.
   - Con la ventana cerrada, sale la plantilla `pedido_pagado` (categoría utilidad), con el cuerpo «Hola {{1}}, recibimos tu pago de {{2}}. Tu pedido en luladev es el #{{3}} y ya lo estamos alistando.».
   - Si la plantilla no está aprobada, queda una nota interna y basta el correo de Medusa.
   - **Sección «Plantillas de la tienda»** en Configuración › Meta de Lula: muestra las plantillas que necesita el cobro de la tienda y el estado de cada una en la línea conectada (aprobada, pendiente, rechazada, falta), con un botón «Crear las que faltan». Hoy la tienda está en una línea de prueba, y al conectar la línea real se vuelve a pulsar allá. Reutiliza `createTemplate` de `src/lib/meta/graph.ts`, y el nombre y el idioma de la plantilla están en una sola lista en el código.
3. **`crear_pedido` se oculta en orgs con catálogo Medusa.** Todo pedido pasa por el link. La tienda no tiene contraentrega. Si el cliente quiere pagar en efectivo o por Bre-B, el agente lo manda a luladev.com con `enviar_checkout`, que ya existe.

## Sincronización Lula ↔ Medusa (Luis, 28-nov: «que lo que crea Lula se vea en las dos partes»)

- **Lula → Medusa:** el pedido se crea en Medusa al pagar (sección 4). La metadata de la bolsa lleva además `lula_conversacion_url` (`{LULA_URL}/inbox/{conversacionId}`), así que en el admin de Medusa se ve de dónde vino y se abre el chat. Mientras no se paga, en Medusa es solo una bolsa, no un pedido, y los pendientes se ven solo en Lula.
- **Medusa → Lula, el mismo webhook firmado con un campo `tipo`:**
  - `"pagado"` (`order.placed`): lo de la sección 4.
  - `"cancelado"` (`order.canceled`): el pedido de Lula pasa a `cancelado` y queda una nota interna. Al cliente no se le escribe, porque eso lo hace una persona.
  - `"despachado"` (`shipment.created`): el pedido de Lula guarda `dispatchedAt` y la guía (`labels[0].tracking_number` y `tracking_url`) en `shippingQuoteJson.guia`. Al cliente le llega «Tu pedido #{{displayId}} ya salió con {{transportadora}}. Guía: {{numero}}{{, link}}» como texto dentro de 24 h, o con la plantilla `pedido_despachado` fuera de ellas.
- **Plantilla `pedido_despachado`** (es, UTILITY): `Hola {{1}}, tu pedido en luladev #{{2}} ya salió con la guía {{3}}. Si tienes alguna duda, responde este mensaje.`, con ejemplo `["Laura","1234","240012345678"]`. Va en la misma lista de «Plantillas de la tienda».
- Cada aviso marca en la metadata del pedido de Medusa `lula_avisado_<tipo>_at`, y el trabajo de reintento cubre los tres tipos.
