# Auditoría global de Lula — 29 nov 2026

Rama: `auditoria-nov29` (desde `main` bc1bbb5, que es lo que corre en whats.luladev.com).
Línea base antes de tocar nada: lint 0 errores, tsc limpio, 1074 tests verdes.

Cinco auditorías de solo lectura, una por frente, más una pasada visual en el navegador
con la cuenta demo local. Prefijos: AG agente IA · IN bandeja, webhook y llamadas ·
PE pedidos, tienda y pagos · CA campañas, plantillas, flows y contactos ·
CF configuración, auth, roles y shell · UX pasada visual.

## Críticos (verificados a mano)

| Id | Qué pasa | Dónde |
|---|---|---|
| AG-1 | Una org puede escribir la configuración del agente de otra: el patch del cliente se guarda sin filtrar y un `orgId` en el payload pisa el de la sesión | `lib/agent/admin.ts`, `lib/agent/config.ts` |
| CF-1 | El Access Token de Meta y el App Secret salen descifrados en el HTML de Configuración › Meta | `configuracion/meta/page.tsx` |
| CA-1 | Campaña por etiquetas o contactos con plantilla con variables: los valores que escribe el usuario no llegan al servidor y Meta rechaza todos los envíos | `campanas/nueva/wizard.tsx`, `actions.ts` |
| CA-2 | Teléfonos de Excel sin normalizar: un contacto dado de baja con otro formato recibe marketing | `campanas/nueva/actions.ts`, `worker.ts`, `flows/nueva/actions.ts` |
| IN-1 | Un mensaje nuevo nunca reabre un chat resuelto: queda escondido en «Resueltas» | `lib/inbox/store.ts` |

## Decisiones que quedan para Luis (no se aplican en esta ronda)

- AG-8: `registrar_pago` marca pagado solo porque el modelo lo pide. Propuesta: dejarlo «por verificar» y que una persona confirme.
- AG-9: los links de pago de pedidos usan la cuenta Efipay de la plataforma, no la de cada org.
- PE-5: anti-replay del webhook de la tienda (firmar con timestamp) exige desplegar la tienda a la vez.
- CF-4: índice único sobre `meta_phone_id` exige revisar duplicados en la base de producción primero.
- CF-1: rotar el token de Meta y el App Secret de las orgs, porque ya estuvieron en el HTML.
- CF-11: Content-Security-Policy (primero en modo reporte).
- CF-10: selector de organización para usuarios con varias.

## Estado por hallazgo

Cierre de la ronda: tsc limpio, lint 0 errores, 1351 tests verdes (229 archivos).
Migración nueva: `0045_spotty_magdalene.sql` (tabla `optout_registry` y `campaigns.status_reason`).

### Hecho

**Agente IA (AG)**
- AG-1 lista blanca del patch de configuración; el `orgId` de la sesión siempre gana.
- Acciones de agente e IA solo para dueño o administrador (`requireOrgAdmin`).
- SSRF: `lib/security/assert-public-url.ts` para URLs que el agente consulta.
- Herramientas base activas aunque no tengan fila guardada.
- Errores transitorios del proveedor: reintento por la cola (candado de 25 min), no en caliente.
- Respuesta vacía o sin proveedor configurado: pasa a una persona y se avisa en el panel.
- Historial: marcadores de adjuntos, recorte solo cuando hay truncado (AG-15), desempate por rowid.
- Timeouts de 60 s y un solo reintento del SDK; Gemini agrupa las respuestas de herramientas.
- `recopilar_datos` con lista blanca; `enviar-checkout` filtra por org; búsqueda de catálogo por tokens.
- `calcular_total` usa el precio del servidor, no el que dice el modelo.
- AG-4: guardar la dirección conserva la cotización de envío; `cotizar-envio` guarda todas las opciones.

**Bandeja, webhook y llamadas (IN)**
- IN-1 un mensaje nuevo reabre el chat resuelto.
- Layout sin desbordes (min-w-0, encabezado que envuelve), menú de etiquetas, composer con try/finally.
- Límites de adjuntos por tipo y validación en `sendMediaAction`.
- Marcar leído con el último entrante y evento `lula:inbox-refresh`; vista previa, teléfono y hora de Bogotá unificados.
- Lista con estados de error y vacío, «Buscar en todas», búsqueda por dígitos del teléfono.
- `graphFetch` nunca lanza (timeout y error desconocido); 131026 queda como no entregable.
- Estado de un mensaje que aún no existe: libera el candado y responde 500 para que Meta reintente (menos de 10 min).
- Descarga de medios con timeout, tope de 25 MB y sin bloquear el webhook; `serve-file` con Range.
- Cuerpo del webhook con tope de 1 MB; descartes sin autenticar registrados en mínimo y con tope.
- Purga: descartes 7 días y `message_events` 60 días desde el cron.
- Cron con `Authorization: Bearer` y comparación en tiempo constante (`?secret=` sigue por compatibilidad).
- Llamadas: estados terminales protegidos, subida al finalizar, avisos y accesibilidad, filtros en /llamadas.
- Reenvío de webhook con `redirect: manual` y revalidación del host en cada envío.

**Pedidos, tienda y pagos (PE)**
- Pago por checkout: valida monto y estado y deja nota; reutiliza el link vigente.
- Total del pedido = productos + envío en un solo lugar (`payments/total.ts`).
- Facturación solo para dueño o administrador, plan inválido rechazado, transacciones, sin bajar de plan por error, botón de renovar.
- Pedidos pagados en Medusa no se mueven a estados que no corresponden; nota al cancelar uno despachado y al reactivar.
- Tablero: columnas abiertas sin límite, «Hoy» por hora de Bogotá en SQL, sondeo de 20 s con aviso de error, selector «Mover a…».
- Hoja del pedido como diálogo accesible; formato de pesos único.
- Imágenes de producto validadas por bytes mágicos; página `/pago-recibido`; número de pedido dentro de la transacción.

**Campañas, plantillas, flows y contactos (CA)**
- CA-1 los valores de variables llegan al servidor (`lib/campaigns/params.ts`).
- CA-2 teléfonos normalizados y deduplicados en importación, campañas y flows.
- Registro de bajas persistente (`optout_registry`): sobrevive a borrar el contacto y se respeta en todos los envíos.
- CA-10 palabra de baja: mensaje exacto o de máximo 3 palabras que empieza por ella; CANCELAR solo exacto.
- CSV con protección contra fórmulas y BOM; programación validada en hora de Bogotá.
- Confirmación antes de enviar con vista previa de la audiencia; detener campaña (pendientes quedan omitidos).
- Interruptor por fallas: la campaña se detiene con motivo visible.
- Importación con límites y lotes de 500; el upsert no pisa campos existentes.
- Flows: avisos de ventana de 24 h y mensajes claros de no entregable o timeout.
- Reintentos excluyen filas dudosas; el worker revisa la suscripción.
- Carrusel validado con zod; etiquetas de estado unificadas; borrar contacto, etiqueta o campaña solo para administradores.

**Configuración, auth y shell (CF)**
- CF-1 el token de Meta y el App Secret ya no salen al navegador (campo vacío = conservar).
- Configuración y conexión solo para dueño o administrador; los miembros ven en solo lectura.
- Mensajes de error seguros para el usuario (`safe-error.ts`).
- Registro cerrado (`DISABLE_SIGNUP`) con excepción para invitados; nadie crea organizaciones por su cuenta.
- `?next=` seguro tras iniciar sesión; reglas de equipo para quitar o cambiar rol.
- Correos en español con HTML escapado.
- Sesión cacheada por petición; loading y 404 propios; navegación accesible, salto al contenido y cajón móvil como diálogo.
- Panel en modo oscuro y grilla 2×2; panel de admin sin N+1.

### Pendiente o diferido

- IN-8 / PE-9: cambiar el sondeo por eventos del servidor (SSE).
- AG-17: búsqueda semántica (RAG) en el catálogo.
- CA-16: limitador de envío compartido entre campañas y bandeja.
- CF-30: límite de intentos de login guardado en base de datos (hoy en memoria).
- PE-16: índice único de número de pedido por org (revisar duplicados en producción primero).
- CA-20: selector de contactos con búsqueda para campañas por contactos.
- `assertPublicUrl` también en las URLs de Medusa y Shopify.
- Decidir si CANCELAR debe seguir siendo palabra de baja por defecto.

### Para después del deploy

1. `bash deploy/deploy.sh` corre la migración 0045.
2. Actualizar el cron: `WA_BLAST_HOST=root@158.220.123.213 bash deploy/setup-cron.sh` (pasa a Bearer).
3. Rotar el token de Meta y el App Secret de las orgs (ver CF-1 arriba).
4. Estar atento a 500 en el webhook de Meta: ahora son intencionales cuando llega el estado antes que el mensaje.
