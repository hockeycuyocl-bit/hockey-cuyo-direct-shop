import "./lib/error-capture.ts";

import { consumeLastCapturedError } from "./lib/error-capture.ts";
import { renderErrorPage } from "./lib/error-page.ts";
import {
  handleNaveWebhookRequest,
  reconcileNaveOrder,
  createNavePaymentRequest,
  getSupabaseAdmin,
  type NaveEnv,
} from "./services/nave.ts";
import {
  createOrder,
  buildOrderFingerprint,
  calculateOrderTotal,
  findRecentDuplicatePendingOrder,
  findReusablePendingOrder,
  resolveTrustedOrderItems,
  type OrderPayload,
} from "./services/orders.ts";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

const TRACKING_TOKEN_REGEX = /^[a-f0-9]{12,64}$/i;
const PAYMENT_REQUEST_CACHE_TTL_MS = 25 * 60 * 1000;

function sanitizeServerLogMessage(raw: string): string {
  let clean = raw.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]");
  const secretKeys = [
    process.env.NAVE_SANDBOX_CLIENT_SECRET,
    process.env.NAVE_PROD_CLIENT_SECRET,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
  ];
  for (const secret of secretKeys) {
    if (secret) {
      clean = clean.split(secret).join("[REDACTED]");
    }
  }
  return clean;
}

// Lock en memoria por huella de intento para evitar duplicados ante solicitudes simultáneas
const inFlightPaymentRequests = new Map<
  string,
  Promise<{ status: number; body: string }>
>();

// Caché acotada de Payment Requests generados por orden pendiente para no duplicar
// solicitudes en Nave si falla transitoriamente la persistencia en base de datos.
const createdPaymentRequestsCache = new Map<
  string,
  {
    payment_request_id: string;
    checkout_url: string;
    persisted: boolean;
    expiresAt: number;
  }
>();

function getCachedPaymentRequest(cacheKey: string) {
  const now = Date.now();
  for (const [key, entry] of createdPaymentRequestsCache.entries()) {
    if (entry.expiresAt <= now) {
      createdPaymentRequestsCache.delete(key);
    }
  }
  const hit = createdPaymentRequestsCache.get(cacheKey);
  if (!hit || hit.expiresAt <= now) return null;
  return hit;
}

// Handler para consultar estado de orden desde el servidor sin exponer service_role
// ni depender de políticas SELECT anónimas sobre la tabla orders
export async function handleGetOrderStatus(
  request: Request,
  deps?: { supabaseAdmin?: ReturnType<typeof getSupabaseAdmin> }
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ error: "Método no permitido. Se requiere GET." }), {
      status: 405,
      headers: { "Content-Type": "application/json", Allow: "GET" },
    });
  }

  const url = new URL(request.url);
  const token = (url.searchParams.get("token") || "").trim();
  if (!token || !TRACKING_TOKEN_REGEX.test(token)) {
    return new Response(JSON.stringify({ error: "Token de seguimiento inválido" }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  let supabase: ReturnType<typeof getSupabaseAdmin>;
  try {
    supabase = deps?.supabaseAdmin || getSupabaseAdmin();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[api/orders/status] Error de configuración en servidor:", sanitizeServerLogMessage(msg));
    return new Response(
      JSON.stringify({
        error: "No se pudo consultar el estado del pedido en este momento.",
      }),
      {
        status: 503,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      }
    );
  }

  // Solo devolvemos campos de estado del pedido (sin datos personales PII ni metadatos de Nave)
  const readOrder = () =>
    supabase
      .from("orders")
      .select("tracking_token, payment_status, payment_method, shipping_status, total")
      .eq("tracking_token", token)
      .maybeSingle();

  let { data, error } = await readOrder();

  // Respaldo: si sigue pendiente, preguntarle directamente a Nave
  if (!error && data?.payment_method === "nave" && data.payment_status === "pendiente") {
    try {
      const { data: ref } = await supabase
        .from("orders")
        .select("id, payment_request_id")
        .eq("tracking_token", token)
        .maybeSingle();
      if (ref?.payment_request_id) {
        const env: NaveEnv = process.env.NAVE_ENV === "production" ? "production" : "sandbox";
        await reconcileNaveOrder(ref, env, { supabaseAdmin: supabase });
        ({ data, error } = await readOrder());
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[api/orders/status] No se pudo consultar a Nave:", sanitizeServerLogMessage(msg));
    }
  }

  if (error) {
    console.error("[api/orders/status] Error consultando pedido:", sanitizeServerLogMessage(error.message));
    return new Response(JSON.stringify({ error: "Error consultando el pedido." }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  if (!data) {
    return new Response(JSON.stringify({ error: "Pedido no encontrado" }), {
      status: 404,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  return new Response(JSON.stringify({ order: data }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// Handler para crear Payment Request desde el servidor (mantiene secretos protegidos)
export async function handleCreatePaymentRequest(
  request: Request,
  _env?: unknown,
  deps?: {
    supabaseAdmin?: ReturnType<typeof getSupabaseAdmin>;
    createPayment?: typeof createNavePaymentRequest;
    resolveItems?: typeof resolveTrustedOrderItems;
  }
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Método no permitido. Se requiere POST." }), {
      status: 405,
      headers: { "Content-Type": "application/json", Allow: "POST" },
    });
  }

  try {
    let body: {
      orderData: OrderPayload;
      environment?: NaveEnv;
      existingOrder?: { id?: string; tracking_token?: string };
    };

    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response(
        JSON.stringify({ success: false, error: "Formato de solicitud inválido." }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    if (!body || !body.orderData) {
      return new Response(JSON.stringify({ error: "Faltan datos de la orden (orderData)" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const { orderData } = body;
    const configuredEnv: NaveEnv =
      process.env.NAVE_ENV === "production" ? "production" : "sandbox";
    if (body.environment !== undefined && body.environment !== configuredEnv) {
      return new Response(
        JSON.stringify({ success: false, error: "Entorno de pago no permitido." }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    const environment: NaveEnv = configuredEnv;

    // Bloqueo de seguridad: no permitir iniciar cobros con Nave hasta que la autenticación esté validada y habilitada explícitamente
    const isNaveEnabled = process.env.NAVE_ENABLED === "true";
    if (!isNaveEnabled) {
      return new Response(
        JSON.stringify({
          success: false,
          error:
            "La pasarela de pago online Nave se encuentra en proceso de activación técnica. Por favor realizá tu compra coordinando por WhatsApp.",
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    if (!orderData.customer_name?.trim() || !orderData.customer_phone?.trim()) {
      return new Response(
        JSON.stringify({ success: false, error: "Nombre y teléfono son obligatorios." }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    if (!orderData.customer_email?.trim()) {
      return new Response(
        JSON.stringify({ success: false, error: "El email es obligatorio para pagar con Nave." }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    // Validar sintaxis básica de ítems antes de consultar catálogo en servidor
    const clientTotal = calculateOrderTotal(orderData.items);
    if (Math.abs(Number(orderData.total) - clientTotal) > 0.01) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "El total de la orden no coincide con los productos del carrito.",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    // Exigir cliente administrativo en servidor antes de consultar catálogo o crear órdenes
    const supabase = deps?.supabaseAdmin || getSupabaseAdmin();

    // Recalcular precios e importes autoritativos desde la tabla `products` en Supabase
    // para que ningún atacante pueda manipular precios desde el navegador
    let trustedItems = orderData.items;
    let trustedTotal = clientTotal;
    try {
      const resolveFn = deps?.resolveItems || resolveTrustedOrderItems;
      const resolved = await resolveFn(supabase as never, orderData.items);
      trustedItems = resolved.items;
      trustedTotal = resolved.total;
    } catch (catalogErr: unknown) {
      const msg =
        catalogErr instanceof Error ? catalogErr.message : "Productos inválidos en el carrito.";
      return new Response(
        JSON.stringify({ success: false, error: msg }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    if (Math.abs(Number(orderData.total) - trustedTotal) > 0.01) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "El importe del pedido no coincide con los precios vigentes del catálogo.",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const lockKey = buildOrderFingerprint({
      customer_name: orderData.customer_name,
      customer_phone: orderData.customer_phone,
      customer_email: orderData.customer_email,
      payment_method: "nave",
      items: trustedItems,
    });

    // Si hay otra solicitud simultánea idéntica en curso, esperar su resultado
    // en lugar de crear una orden o Payment Request duplicado
    const existingInFlight = inFlightPaymentRequests.get(lockKey);
    if (existingInFlight) {
      const shared = await existingInFlight;
      return new Response(shared.body, {
        status: shared.status,
        headers: { "Content-Type": "application/json" },
      });
    }

    const workPromise = (async (): Promise<{ status: number; body: string }> => {
      // 1. Reutilizar orden pendiente del mismo intento o duplicado reciente si existe
      let orderRecord = null;
      if (body.existingOrder?.id && body.existingOrder?.tracking_token) {
        orderRecord = await findReusablePendingOrder(
          supabase as never,
          body.existingOrder.id,
          body.existingOrder.tracking_token,
          trustedTotal
        );
      }

      if (!orderRecord) {
        orderRecord = await findRecentDuplicatePendingOrder(
          supabase as never,
          orderData.customer_phone,
          lockKey,
          trustedTotal
        );
      }

      if (!orderRecord) {
        orderRecord = await createOrder(
          {
            ...orderData,
            items: trustedItems,
            total: trustedTotal,
            payment_method: "nave",
          },
          { supabaseClient: supabase as never }
        );
      }

      const url = new URL(request.url);
      const forwardedProto = request.headers
        .get("x-forwarded-proto")
        ?.split(",")[0]
        ?.trim();
      const protocol = forwardedProto === "https" ? "https:" : url.protocol;
      const originUrl = `${protocol}//${url.host}`;
      const prCacheKey = `${environment}:${orderRecord.id}:${orderRecord.tracking_token}`;

      // 2. Reutilizar Payment Request ya creado para esta orden si existe en caché vigente,
      //    evitando solicitudes duplicadas en Nave ante fallos previos de persistencia DB.
      const cachedPr = getCachedPaymentRequest(prCacheKey);
      let paymentRequestId = cachedPr?.payment_request_id || "";
      let checkoutUrl = cachedPr?.checkout_url || "";

      if (!cachedPr) {
        const createPaymentFn = deps?.createPayment || createNavePaymentRequest;
        const naveResult = await createPaymentFn(
          {
            external_payment_id: orderRecord.id,
            tracking_token: orderRecord.tracking_token,
            amount: trustedTotal,
            products: trustedItems.map((i, idx) => ({
              id: (i.id as string) || String(idx + 1),
              name: i.name + (i.variant ? ` · ${i.variant}` : ""),
              quantity: i.qty,
              price: i.price,
            })),
            buyer: {
              name: orderData.customer_name.trim(),
              phone: orderData.customer_phone.trim(),
              user_email: orderData.customer_email!.trim(),
            },
          },
          environment,
          originUrl
        );
        paymentRequestId = naveResult.payment_request_id;
        checkoutUrl = naveResult.checkout_url;
        createdPaymentRequestsCache.set(prCacheKey, {
          payment_request_id: paymentRequestId,
          checkout_url: checkoutUrl,
          persisted: false,
          expiresAt: Date.now() + PAYMENT_REQUEST_CACHE_TTL_MS,
        });
      }

      // 3. Persistir payment_request_id en la orden y verificar explícitamente { error }
      let saveErrorMsg: string | null = null;
      try {
        const { error: updateError } = await supabase
          .from("orders")
          .update({ payment_request_id: paymentRequestId })
          .eq("id", orderRecord.id);

        if (updateError) {
          saveErrorMsg = updateError.message || "Error al actualizar payment_request_id";
        }
      } catch (saveErr: unknown) {
        saveErrorMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);
      }

      if (saveErrorMsg) {
        console.error(
          `[api/nave/create-payment] Error guardando payment_request_id en orden ${orderRecord.id}:`,
          sanitizeServerLogMessage(saveErrorMsg)
        );
        return {
          status: 500,
          body: JSON.stringify({
            success: false,
            error:
              "No se pudo registrar la solicitud de pago en el pedido. Por favor intentá nuevamente.",
          }),
        };
      }

      createdPaymentRequestsCache.set(prCacheKey, {
        payment_request_id: paymentRequestId,
        checkout_url: checkoutUrl,
        persisted: true,
        expiresAt: Date.now() + PAYMENT_REQUEST_CACHE_TTL_MS,
      });

      // 4. Devolver la checkout_url al frontend solo si la persistencia fue exitosa
      return {
        status: 200,
        body: JSON.stringify({
          success: true,
          order_id: orderRecord.id,
          tracking_token: orderRecord.tracking_token,
          payment_request_id: paymentRequestId,
          checkout_url: checkoutUrl,
        }),
      };
    })();

    inFlightPaymentRequests.set(lockKey, workPromise);
    try {
      const result = await workPromise;
      return new Response(result.body, {
        status: result.status,
        headers: { "Content-Type": "application/json" },
      });
    } finally {
      inFlightPaymentRequests.delete(lockKey);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[api/nave/create-payment] Error:", sanitizeServerLogMessage(msg));
    return new Response(
      JSON.stringify({
        success: false,
        error: "No se pudo iniciar el pago con Nave en este momento.",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const url = new URL(request.url);

      // Webhooks oficiales de Nave
      if (url.pathname === "/api/nave/webhook/sandbox") {
        return await handleNaveWebhookRequest(request, "sandbox", env);
      }
      if (url.pathname === "/api/nave/webhook/production") {
        return await handleNaveWebhookRequest(request, "production", env);
      }

      // Endpoint backend para crear Payment Request (mantiene secretos en el servidor)
      if (url.pathname === "/api/nave/create-payment") {
        return await handleCreatePaymentRequest(request, env);
      }

      // Endpoint backend para consultar estado de orden (evita exponer service_role o depender de SELECT anónimo)
      if (url.pathname === "/api/orders/status") {
        return await handleGetOrderStatus(request);
      }

      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
  },
};
