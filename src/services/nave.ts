/**
 * Nave Payment Gateway Service — Hockey Cuyo
 *
 * Microservicios oficiales Nave / Ranty (según especificación estricta de Nave):
 *
 * Auth M2M:
 *   Sandbox:    https://homoservices.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate
 *   Producción: https://services.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate
 *
 * Payment Requests (Ecommerce):
 *   Sandbox:    https://api-sandbox.ranty.io/integrations/payment_requests/ecommerce
 *   Producción: https://api.ranty.io/integrations/payment_requests/ecommerce
 *
 * Payments MS (Consulta de pagos):
 *   Sandbox:    https://api-sandbox.ranty.io/integrations/payments/{payment_id}
 *   Producción: https://api.ranty.io/integrations/payments/{payment_id}
 */

import { createClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

export type NaveEnv = "sandbox" | "production";

export type NaveEnvConfig = {
  environment: NaveEnv;
  authUrl: string;
  paymentRequestsUrl: string;
  paymentsBaseUrl: string;
  clientId: string;
  clientSecret: string;
  audience: string;
  posId: string;
};

export type NaveProductItem = {
  id?: string;
  name: string;
  description?: string;
  quantity: number;
  price?: number;
  unit_price?: {
    currency: string;
    value: string;
  };
};

export type NavePaymentRequestPayload = {
  external_payment_id: string;
  tracking_token: string;
  amount: number;
  products: NaveProductItem[];
  buyer: {
    name: string;
    phone: string;
    user_email?: string;
    email?: string;
  };
};

export type NavePaymentRequestResult = {
  /** ID del payment request según el campo documentado por Nave.
   *  La API puede devolver este valor como `id` o como `payment_request_id`
   *  dentro del objeto `data`. Siempre se normaliza a este campo. */
  payment_request_id: string;
  checkout_url: string;
  transaction_id?: string;
  qr_data?: string;
};

type NaveWebhookPayload = {
  payment_id?: string;
  external_payment_id?: string;
  payment_check_url?: string;
  [key: string]: unknown;
};

type NavePaymentStatus = {
  name: string;
  [key: string]: unknown;
};

type NavePaymentResponse = {
  id?: string;
  status?: NavePaymentStatus | string;
  external_payment_id?: string;
  [key: string]: unknown;
};

// ---------------------------------------------------------------------------
// Dominios oficiales Nave
// ---------------------------------------------------------------------------

export const NAVE_DOMAINS = {
  sandbox: {
    auth: "https://homoservices.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate",
    paymentRequests: "https://api-sandbox.ranty.io/integrations/payment_requests/ecommerce",
    payments: "https://api-sandbox.ranty.io/integrations/payments",
  },
  production: {
    auth: "https://services.apinaranja.com/security-ms/api/security/auth0/b2b/m2msPrivate",
    paymentRequests: "https://api.ranty.io/integrations/payment_requests/ecommerce",
    payments: "https://api.ranty.io/integrations/payments",
  },
} as const;

// ---------------------------------------------------------------------------
// Helpers de configuración
// ---------------------------------------------------------------------------

function getEnvVar(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`[nave] Variable de entorno faltante: ${name}`);
  }
  return value;
}

export function getNaveConfig(environment: NaveEnv = "sandbox"): NaveEnvConfig {
  const prefix = environment === "sandbox" ? "NAVE_SANDBOX" : "NAVE_PROD";
  const domains = NAVE_DOMAINS[environment];

  return {
    environment,
    authUrl: domains.auth,
    paymentRequestsUrl: domains.paymentRequests,
    paymentsBaseUrl: domains.payments,
    clientId: getEnvVar(`${prefix}_CLIENT_ID`),
    clientSecret: getEnvVar(`${prefix}_CLIENT_SECRET`),
    audience: getEnvVar(`${prefix}_AUDIENCE`),
    posId: getEnvVar(`${prefix}_POS_ID`),
  };
}

export function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";

  // IMPORTANTE: Solo se acepta la Service Role Key — NUNCA la clave anónima.
  // La clave anónima (VITE_SUPABASE_ANON_KEY) es pública y no tiene permisos
  // de escritura server-side. Usar la anon key aquí sería una falla silenciosa
  // de seguridad que corrompería el procesamiento de webhooks.
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

  if (!url) {
    throw new Error(
      "[nave] Configuración de Supabase incompleta: falta SUPABASE_URL"
    );
  }
  if (!serviceKey) {
    throw new Error(
      "[nave] Configuración de Supabase incompleta: falta SUPABASE_SERVICE_ROLE_KEY. " +
        "No se puede usar la clave anónima (VITE_SUPABASE_ANON_KEY) para operaciones de servidor."
    );
  }
  return createClient(url, serviceKey);
}

// ---------------------------------------------------------------------------
// Autenticación M2M
// ---------------------------------------------------------------------------

const tokenCache: Record<string, { token: string; expiresAt: number }> = {};

async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, init);
      if (attempt >= 3 || (res.status < 500 && res.status !== 429)) return res;
    } catch (err) {
      if (attempt >= 3) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
  }
}

export async function getNaveAccessToken(config: NaveEnvConfig): Promise<string> {
  const cacheKey = config.environment;
  const cached = tokenCache[cacheKey];
  if (cached && cached.expiresAt > Date.now() + 30_000) {
    return cached.token;
  }

  const response = await fetchWithRetry(config.authUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      audience: config.audience,
    }),
  });

  if (!response.ok) {
    const rawText = await response.text().catch(() => "");
    const safeText = sanitizeLogText(rawText, [config.clientSecret]);
    throw new Error(
      `[nave] Error de autenticación M2M (${config.environment}): ${response.status} ${safeText}`
    );
  }

  const data = (await response.json()) as {
    access_token?: string;
    token?: string;
    expires_in?: number;
  };

  const token = data.access_token || data.token;
  if (!token) {
    throw new Error("[nave] Respuesta de auth sin token");
  }

  const expiresIn = data.expires_in || 3600;
  tokenCache[cacheKey] = {
    token,
    expiresAt: Date.now() + expiresIn * 1000,
  };

  return token;
}

// ---------------------------------------------------------------------------
// Creación de Payment Request (Ecommerce) según esquema oficial de Nave
// ---------------------------------------------------------------------------

export async function createNavePaymentRequest(
  payload: NavePaymentRequestPayload,
  environment: NaveEnv = "sandbox",
  originUrl = "https://hockeycuyo.com.ar"
): Promise<NavePaymentRequestResult> {
  const config = getNaveConfig(environment);
  const token = await getNaveAccessToken(config);

  // Esquema oficial de Nave:
  // - external_payment_id (máx. 36 caracteres)
  // - seller.pos_id
  // - transactions (ARRAY): cada elemento tiene amount y products
  //   - amount.currency / value (string con dos decimales)
  //   - products: unit_price con currency y value con dos decimales
  // - buyer (user_email, name, phone)
  // - additional_info.callback_url
  // - duration_time
  const externalPaymentId = String(payload.external_payment_id).trim().slice(0, 36);
  if (!externalPaymentId) {
    throw new Error("[nave] external_payment_id es requerido y no puede estar vacío");
  }
  if (!Number.isFinite(Number(payload.amount)) || Number(payload.amount) <= 0) {
    throw new Error("[nave] El importe del Payment Request debe ser mayor a cero");
  }
  if (!Array.isArray(payload.products) || payload.products.length === 0) {
    throw new Error("[nave] El Payment Request debe incluir al menos un producto");
  }

  const buyerEmail = payload.buyer.user_email || payload.buyer.email;

  const requestBody = {
    external_payment_id: externalPaymentId,
    seller: {
      pos_id: config.posId,
    },
    // La documentación oficial de Nave especifica transactions como ARRAY
    transactions: [
      {
        amount: {
          currency: "ARS",
          value: Number(payload.amount).toFixed(2),
        },
        // Cada producto según contrato oficial de Nave:
        // - name
        // - description
        // - quantity
        // - unit_price: { currency, value }
        // (Nota: `id` no está documentado en products de Nave)
        products: payload.products.map((p) => {
          const rawPrice = p.price ?? (p.unit_price ? Number(p.unit_price.value) : 0);
          return {
            name: p.name,
            description: p.description || p.name,
            quantity: p.quantity,
            unit_price: {
              currency: "ARS",
              value: Number(rawPrice).toFixed(2),
            },
          };
        }),
      },
    ],
    buyer: {
      name: payload.buyer.name,
      phone: payload.buyer.phone,
      ...(buyerEmail ? { user_email: buyerEmail } : {}),
    },
    additional_info: {
      callback_url: `${originUrl}/checkout/confirmacion?token=${payload.tracking_token}`,
    },
    duration_time: 1800,
  };

  const response = await fetch(config.paymentRequestsUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `[nave] Error creando Payment Request (${response.status}): ${errorText}`
    );
  }

  const resJson = (await response.json()) as {
    data?: {
      id?: string;
      payment_request_id?: string;
      checkout_url?: string;
      transaction_id?: string;
      qr_data?: string;
    };
    id?: string;
    payment_request_id?: string;
    checkout_url?: string;
    transaction_id?: string;
    qr_data?: string;
  };

  // La documentación oficial de Nave indica que el identificador se devuelve
  // como `id` dentro de un objeto `data`. Se mantiene compatibilidad con
  // `payment_request_id` por si varía entre versiones de la API.
  const data = resJson.data || resJson;
  const paymentRequestId = data.id || data.payment_request_id;
  const checkoutUrl = data.checkout_url;

  if (!paymentRequestId || !checkoutUrl) {
    throw new Error(
      `[nave] Respuesta de Payment Request incompleta: falta checkout_url o identificador (id/payment_request_id). ` +
        `Respuesta recibida: ${JSON.stringify(resJson)}`
    );
  }

  return {
    payment_request_id: paymentRequestId,
    checkout_url: checkoutUrl,
    transaction_id: data.transaction_id,
    qr_data: data.qr_data,
  };
}

// ---------------------------------------------------------------------------
// Consulta Autenticada de Pago (Fuente de Verdad)
// Endpoint: https://api-sandbox.ranty.io/integrations/payments/{payment_id}
// ---------------------------------------------------------------------------

const ALLOWED_CHECK_HOSTS: Record<NaveEnv, readonly string[]> = {
  sandbox: ["api-sandbox.ranty.io"],
  production: ["api.ranty.io"],
};

const NON_APPROVABLE_TERMINAL_STATUSES = new Set([
  "cancelado",
  "reembolsado",
  "reversado",
  "contracargo",
]);

/**
 * Valida estrictamente que payment_check_url use HTTPS, pertenezca al host
 * oficial exacto de Nave para el ambiente activo, apunte a la ruta
 * /integrations/payments/{payment_id} y coincida con el payment_id recibido.
 */
export function normalizePaymentCheckUrl(rawUrl: string): string {
  const url = rawUrl.trim();
  return url.includes("://") ? url : `https://${url}`;
}

export function isAllowedPaymentCheckUrl(
  rawUrl: string,
  environment: NaveEnv,
  expectedPaymentId?: string
): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    if (parsed.search || parsed.hash) return false;

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_CHECK_HOSTS[environment].includes(host)) return false;

    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    const match = /^\/integrations\/payments\/([^/]+)$/.exec(normalizedPath);
    if (!match) return false;

    if (expectedPaymentId !== undefined) {
      const urlPaymentId = decodeURIComponent(match[1]);
      if (urlPaymentId !== expectedPaymentId) return false;
    }

    return true;
  } catch {
    return false;
  }
}

export async function fetchNavePayment(
  paymentId: string,
  config: NaveEnvConfig,
  paymentCheckUrl?: string
): Promise<NavePaymentResponse> {
  if (
    paymentCheckUrl !== undefined &&
    !isAllowedPaymentCheckUrl(paymentCheckUrl, config.environment, paymentId)
  ) {
    throw new Error(
      `[nave] payment_check_url rechazada para entorno ${config.environment}`
    );
  }

  const token = await getNaveAccessToken(config);
  const url = `${config.paymentsBaseUrl}/${encodeURIComponent(paymentId)}`;

  const response = await fetchWithRetry(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `[nave] Error consultando pago ${paymentId} (${config.environment}): ${response.status} ${text}`
    );
  }

  return (await response.json()) as NavePaymentResponse;
}

// ---------------------------------------------------------------------------
// Procesamiento de Webhook con Idempotencia
// ---------------------------------------------------------------------------

function sanitizeLogText(raw: string, extraSecrets: string[] = []): string {
  let clean = raw.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]");
  const secrets = [
    ...extraSecrets,
    process.env.NAVE_SANDBOX_CLIENT_SECRET || "",
    process.env.NAVE_PROD_CLIENT_SECRET || "",
    process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  ];
  for (const secret of secrets) {
    if (secret) {
      clean = clean.split(secret).join("[REDACTED]");
    }
  }
  return clean;
}

const inFlightWebhooks = new Map<
  string,
  Promise<{ status: number; body: Record<string, unknown> }>
>();

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value
  );
}

async function findOrderByCorrelation(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  correlationRef: string
) {
  if (!correlationRef) return null;

  // Si es UUID válido podemos consultar por id o payment_request_id sin riesgo
  // de error 22P02 en columnas tipo uuid de PostgreSQL.
  const query = isUuid(correlationRef)
    ? supabase
        .from("orders")
        .select("id, total, payment_status, gateway_payment_id, payment_request_id")
        .or(`id.eq.${correlationRef},payment_request_id.eq.${correlationRef}`)
        .maybeSingle()
    : supabase
        .from("orders")
        .select("id, total, payment_status, gateway_payment_id, payment_request_id")
        .eq("payment_request_id", correlationRef)
        .maybeSingle();

  const { data } = await query;
  return data;
}

function extractNavePaymentAmount(navePayment: NavePaymentResponse): number | null {
  const rawObj = navePayment as unknown as Record<string, unknown>;
  const amountObj = rawObj.amount as Record<string, unknown> | number | undefined;
  const totalAmountObj = rawObj.total_amount as Record<string, unknown> | undefined;
  const direct =
    (typeof amountObj === "object" && amountObj !== null ? amountObj.value : undefined) ??
    totalAmountObj?.value;
  if (direct !== undefined && direct !== null) {
    const parsed = Number(direct);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof amountObj === "number" && Number.isFinite(amountObj)) {
    return amountObj;
  }
  const txs = rawObj.transactions as Array<{ amount?: { value?: unknown } }> | undefined;
  const txVal = txs?.[0]?.amount?.value;
  if (txVal !== undefined && txVal !== null) {
    const parsed = Number(txVal);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

async function processWebhook(
  payload: NaveWebhookPayload,
  environment: NaveEnv,
  deps?: { supabaseAdmin?: ReturnType<typeof getSupabaseAdmin> }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const paymentId = payload.payment_id;
  if (!paymentId || typeof paymentId !== "string" || !paymentId.trim()) {
    return {
      status: 400,
      body: { error: "Payload inválido: falta payment_id" },
    };
  }

  const paymentCheckUrl = payload.payment_check_url;
  if (
    !paymentCheckUrl ||
    typeof paymentCheckUrl !== "string" ||
    !paymentCheckUrl.trim()
  ) {
    return {
      status: 400,
      body: { error: "Payload inválido: falta payment_check_url" },
    };
  }

  const externalPaymentId = payload.external_payment_id;
  if (
    !externalPaymentId ||
    typeof externalPaymentId !== "string" ||
    !externalPaymentId.trim()
  ) {
    return {
      status: 400,
      body: { error: "Payload inválido: falta external_payment_id" },
    };
  }

  const normalizedPaymentId = paymentId.trim();
  const normalizedCheckUrl = normalizePaymentCheckUrl(paymentCheckUrl);
  const normalizedExternalId = externalPaymentId.trim();

  if (
    !isAllowedPaymentCheckUrl(
      normalizedCheckUrl,
      environment,
      normalizedPaymentId
    )
  ) {
    console.warn(
      `[nave][${environment}] payment_check_url rechazada antes de consultar proveedor: ${normalizedCheckUrl}`
    );
    return {
      status: 400,
      body: { error: "Payload inválido: payment_check_url no autorizada" },
    };
  }

  const lockKey = `${environment}:${normalizedPaymentId}`;
  const activeRun = inFlightWebhooks.get(lockKey);
  if (activeRun) {
    const shared = await activeRun;
    return {
      status: shared.status,
      body: shared.status === 200 ? { received: true, already_processed: true } : shared.body,
    };
  }

  const runPromise = processWebhookInternal(
    {
      ...payload,
      payment_id: normalizedPaymentId,
      payment_check_url: normalizedCheckUrl,
      external_payment_id: normalizedExternalId,
    },
    environment,
    deps
  );
  inFlightWebhooks.set(lockKey, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightWebhooks.delete(lockKey);
  }
}

async function processWebhookInternal(
  payload: NaveWebhookPayload,
  environment: NaveEnv,
  deps?: { supabaseAdmin?: ReturnType<typeof getSupabaseAdmin> }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const paymentId = String(payload.payment_id);

  let config: NaveEnvConfig;
  try {
    config = getNaveConfig(environment);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[nave][${environment}] Config error:`, sanitizeLogText(msg));
    return {
      status: 500,
      body: {
        error: "Configuración de Nave incompleta para este entorno",
      },
    };
  }

  let supabase: ReturnType<typeof getSupabaseAdmin>;
  try {
    supabase = deps?.supabaseAdmin || getSupabaseAdmin();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[nave][${environment}] Supabase config error:`, sanitizeLogText(msg));
    return {
      status: 500,
      body: { error: "Configuración de base de datos incompleta" },
    };
  }

  // 1. Buscar si este pago ya está asociado a un pedido. No se corta acá aunque
  // esté 'pagado': después pueden llegar devoluciones o contracargos.
  const { data: existingOrder } = await supabase
    .from("orders")
    .select("id, total, payment_status, gateway_payment_id, payment_request_id")
    .eq("gateway_payment_id", paymentId)
    .maybeSingle();

  // 2. Correlación inicial: buscar por external_payment_id (order.id o payment_request_id)
  let matchedOrder: {
    id: string;
    total?: number | null;
    payment_status?: string | null;
    payment_request_id?: string | null;
  } | null = existingOrder
    ? {
        id: existingOrder.id,
        total: (existingOrder as { total?: number }).total,
        payment_status: existingOrder.payment_status,
        payment_request_id: (existingOrder as { payment_request_id?: string }).payment_request_id,
      }
    : null;
  const correlationRef =
    typeof payload.external_payment_id === "string"
      ? payload.external_payment_id.trim()
      : "";

  if (!matchedOrder && correlationRef) {
    const refOrder = await findOrderByCorrelation(supabase, correlationRef);

    if (refOrder) {
      matchedOrder = {
        id: refOrder.id,
        total: (refOrder as { total?: number }).total,
        payment_status: refOrder.payment_status,
        payment_request_id: (refOrder as { payment_request_id?: string }).payment_request_id,
      };
    }
  }

  // 3. Consultar estado real a Nave (Fuente de Verdad)
  // Si el webhook mínimo vino sin external_payment_id, Nave devuelve external_payment_id aquí.
  let navePayment: NavePaymentResponse;
  try {
    navePayment = await fetchNavePayment(
      paymentId,
      config,
      payload.payment_check_url
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `[nave][${environment}] Error consultando pago a Nave:`,
      sanitizeLogText(msg, [config.clientSecret])
    );
    return {
      status: 500,
      body: { error: "Error temporal al verificar pago con Nave" },
    };
  }

  // Correlación de respaldo usando external_payment_id de la respuesta oficial de Nave
  if (!matchedOrder && typeof navePayment.external_payment_id === "string") {
    const fallbackOrder = await findOrderByCorrelation(
      supabase,
      navePayment.external_payment_id.trim()
    );
    if (fallbackOrder) {
      matchedOrder = {
        id: fallbackOrder.id,
        total: (fallbackOrder as { total?: number }).total,
        payment_status: fallbackOrder.payment_status,
        payment_request_id: (fallbackOrder as { payment_request_id?: string }).payment_request_id,
      };
    }
  }

  if (!matchedOrder) {
    console.warn(
      `[nave][${environment}] No se encontró orden para payment_id=${paymentId}, external_payment_id=${correlationRef || navePayment.external_payment_id || ""}`
    );
    return {
      status: 200,
      body: {
        received: true,
        warning: "No se encontró orden asociada a este pago",
      },
    };
  }

  const orderId = matchedOrder.id;

  // Verificación de correspondencia de payment_id contra la respuesta autenticada de Nave
  if (
    typeof navePayment.id === "string" &&
    navePayment.id.trim() !== "" &&
    navePayment.id.trim() !== paymentId
  ) {
    console.warn(
      `[nave][${environment}] payment_id inconsistente: webhook=${paymentId}, Nave=${navePayment.id.trim()}`
    );
    return {
      status: 400,
      body: { error: "Identificador de pago inconsistente con la consulta oficial" },
    };
  }

  // Verificación anti-suplantación: si Nave devuelve external_payment_id en la consulta
  // oficial, debe coincidir con la orden correlacionada (o su payment_request_id)
  if (
    typeof navePayment.external_payment_id === "string" &&
    navePayment.external_payment_id.trim() !== ""
  ) {
    const officialRef = navePayment.external_payment_id.trim();
    const matchesOrder =
      officialRef === orderId ||
      (matchedOrder.payment_request_id &&
        officialRef === matchedOrder.payment_request_id);
    if (!matchesOrder) {
      console.warn(
        `[nave][${environment}] Referencia inconsistente en webhook: orden=${orderId}, Nave external_payment_id=${officialRef}`
      );
      return {
        status: 400,
        body: { error: "Referencia de pago inconsistente con la orden" },
      };
    }
  }

  // Verificación adicional si Nave incluye payment_request_id en la consulta de pago
  const officialPaymentRequestId =
    typeof (navePayment as Record<string, unknown>).payment_request_id === "string"
      ? String((navePayment as Record<string, unknown>).payment_request_id).trim()
      : "";
  if (
    officialPaymentRequestId &&
    matchedOrder.payment_request_id &&
    officialPaymentRequestId !== matchedOrder.payment_request_id
  ) {
    console.warn(
      `[nave][${environment}] payment_request_id inconsistente en webhook: orden=${orderId}`
    );
    return {
      status: 400,
      body: { error: "Referencia de solicitud de pago inconsistente con la orden" },
    };
  }

  const rawStatus = navePayment.status;
  const statusName =
    typeof rawStatus === "string"
      ? rawStatus.trim().toUpperCase()
      : rawStatus?.name?.trim().toUpperCase() || "UNKNOWN";

  // Si la orden ya estaba en un estado terminal no aprobable (cancelado, reembolsado,
  // reversado o contracargo), nunca debe convertirse automáticamente en 'pagado'.
  if (
    matchedOrder.payment_status &&
    NON_APPROVABLE_TERMINAL_STATUSES.has(matchedOrder.payment_status)
  ) {
    if (statusName === "APPROVED") {
      console.warn(
        `[nave][${environment}] Se recibió pago APROBADO (${paymentId}) para orden ${orderId} que ya figuraba '${matchedOrder.payment_status}'. Se preserva estado para revisión manual.`
      );
    }
    return {
      status: 200,
      body: { received: true, already_processed: true },
    };
  }

  // Un pedido pagado solo cambia por una devolución/anulación de SU MISMO pago.
  const REVERSALS = ["REFUNDED", "CANCELLED", "PURCHASE_REVERSED", "CHARGED_BACK", "CHARGEBACK_REVIEW"];
  if (matchedOrder.payment_status === "pagado") {
    const samePayment = existingOrder?.gateway_payment_id === paymentId;
    if (!samePayment || !REVERSALS.includes(statusName)) {
      if (!samePayment && statusName === "APPROVED") {
        console.warn(
          `[nave][${environment}] POSIBLE COBRO DOBLE: orden ${orderId} ya pagada y llegó otro pago aprobado ${paymentId}. Revisar en Nave.`
        );
      }
      return { status: 200, body: { received: true, already_processed: true } };
    }
  }

  // Verificar que el monto informado por Nave cubra el total de la orden antes de aprobar
  if (
    statusName === "APPROVED" &&
    matchedOrder.total !== undefined &&
    matchedOrder.total !== null &&
    Number(matchedOrder.total) > 0
  ) {
    const paidAmount = extractNavePaymentAmount(navePayment);
    if (paidAmount !== null && paidAmount + 0.01 < Number(matchedOrder.total)) {
      console.warn(
        `[nave][${environment}] Monto aprobado (${paidAmount}) menor al total de orden (${matchedOrder.total})`
      );
      return {
        status: 400,
        body: { error: "El importe aprobado no coincide con el total de la orden" },
      };
    }
  }

  // 4. Actualizar orden según veredicto oficial (únicamente APPROVED confirma pago)
  // Un intento rechazado o pendiente no se asocia como pago del pedido:
  // el cliente puede reintentar con otra tarjeta.
  const updateData: Record<string, unknown> = {
    gateway_metadata: navePayment,
    ...(statusName === "APPROVED" || REVERSALS.includes(statusName)
      ? { gateway_payment_id: paymentId }
      : {}),
  };

  let statusUpdated = false;
  if (statusName === "APPROVED") {
    updateData.payment_status = "pagado";
    updateData.payment_method = "nave";
    statusUpdated = true;
    console.log(
      `[nave][${environment}] Pago ${paymentId} APROBADO -> orden ${orderId} marcada como 'pagado'`
    );
  } else if (statusName === "CANCELLED") {
    updateData.payment_status = "cancelado";
    statusUpdated = true;
    console.log(
      `[nave][${environment}] Pago ${paymentId} ${statusName} -> orden ${orderId} marcada como 'cancelado'`
    );
  } else if (statusName === "REFUNDED") {
    updateData.payment_status = "reembolsado";
    statusUpdated = true;
    console.log(
      `[nave][${environment}] Pago ${paymentId} REFUNDED -> orden ${orderId} marcada como 'reembolsado'`
    );
  } else if (statusName === "PURCHASE_REVERSED") {
    updateData.payment_status = "reversado";
    statusUpdated = true;
    console.log(
      `[nave][${environment}] Pago ${paymentId} PURCHASE_REVERSED -> orden ${orderId} marcada como 'reversado'`
    );
  } else if (statusName === "CHARGEBACK_REVIEW") {
    console.warn(
      `[nave][${environment}] CONTRACARGO EN REVISIÓN: orden ${orderId}. No despachar sin revisar en Nave.`
    );
  } else if (statusName === "CHARGED_BACK") {
    updateData.payment_status = "contracargo";
    statusUpdated = true;
    console.log(
      `[nave][${environment}] Pago ${paymentId} CHARGED_BACK -> orden ${orderId} marcada como 'contracargo'`
    );
  }

  const { error: updateError } = await supabase
    .from("orders")
    .update(updateData)
    .eq("id", orderId);

  if (updateError) {
    console.error(
      `[nave][${environment}] Error actualizando orden ${orderId}:`,
      updateError
    );
    return {
      status: 500,
      body: { error: "Error al actualizar la orden" },
    };
  }

  return {
    status: 200,
    body: {
      received: true,
      order_id: orderId,
      payment_status: statusName,
      updated: statusUpdated,
    },
  };
}

// ---------------------------------------------------------------------------
// Respaldo documentado por Nave: consultar la intención si no llegó el aviso
// ---------------------------------------------------------------------------

export async function reconcileNaveOrder(
  order: { id: string; payment_request_id: string },
  environment: NaveEnv,
  deps?: { supabaseAdmin?: ReturnType<typeof getSupabaseAdmin> }
): Promise<void> {
  const config = getNaveConfig(environment);
  const token = await getNaveAccessToken(config);
  const base = config.paymentRequestsUrl.replace(/\/ecommerce$/, "");
  const res = await fetchWithRetry(`${base}/${encodeURIComponent(order.payment_request_id)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!res.ok) return;
  const json = (await res.json()) as {
    data?: unknown;
    payment_attempts?: { payments?: Array<{ payment_id?: string; status?: string }> };
  };
  const data = (json.data || json) as typeof json;
  const approved = data.payment_attempts?.payments?.find(
    (p) => p.status?.toUpperCase() === "APPROVED"
  );
  if (!approved?.payment_id) return;
  await processWebhook(
    {
      payment_id: approved.payment_id,
      external_payment_id: order.id,
      payment_check_url: `${config.paymentsBaseUrl}/${approved.payment_id}`,
    },
    environment,
    deps
  );
}

// ---------------------------------------------------------------------------
// Handler HTTP principal (invocado desde server.ts)
// ---------------------------------------------------------------------------

export async function handleNaveWebhookRequest(
  request: Request,
  environment: NaveEnv,
  _env?: unknown,
  deps?: { supabaseAdmin?: ReturnType<typeof getSupabaseAdmin> }
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Método no permitido. Se requiere POST." }),
      {
        status: 405,
        headers: {
          "Content-Type": "application/json",
          Allow: "POST",
        },
      }
    );
  }

  let payload: NaveWebhookPayload;
  try {
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      return new Response(
        JSON.stringify({
          error: "Content-Type debe ser application/json",
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    payload = (await request.json()) as NaveWebhookPayload;
  } catch {
    return new Response(
      JSON.stringify({ error: "Body JSON inválido" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }
    );
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return new Response(
      JSON.stringify({ error: "Payload debe ser un objeto JSON" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }
    );
  }

  const result = await processWebhook(payload, environment, deps);

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { "Content-Type": "application/json" },
  });
}
