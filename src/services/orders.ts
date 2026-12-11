import { supabase } from "../lib/supabase.ts";

export type OrderItem = {
  productId?: string;
  slug?: string;
  name: string;
  qty: number;
  price: number;
  variant?: string;
  [key: string]: unknown;
};

export type OrderPayload = {
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  items: OrderItem[];
  total: number;
  payment_method?: "whatsapp" | "nave" | "mercadopago";
};

export type CreatedOrder = {
  id: string;
  tracking_token: string;
};

export type CreateOrderOptions = {
  supabaseClient?: typeof supabase;
  trackingToken?: string;
};

export type OrderStatusSummary = {
  tracking_token: string;
  payment_status: string;
  payment_method: string;
  shipping_status: string;
  total: number;
};

function generateTrackingToken() {
  // 16 bytes = 128 bits de entropía criptográfica (32 caracteres hex)
  return Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Calcula y valida el total exacto de la orden a partir de sus ítems.
 * Evita inconsistencias de redondeo o totales manipulados.
 */
export function calculateOrderTotal(items: OrderItem[]): number {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("El pedido debe contener al menos un producto.");
  }

  let sum = 0;
  for (const item of items) {
    const qty = Number(item.qty);
    const price = Number(item.price);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new Error(`Cantidad inválida para el producto "${item.name}".`);
    }
    if (!Number.isFinite(price) || price < 0) {
      throw new Error(`Precio inválido para el producto "${item.name}".`);
    }
    sum += qty * price;
  }

  const rounded = Math.round(sum * 100) / 100;
  if (!Number.isFinite(rounded) || rounded <= 0) {
    throw new Error("El total del pedido debe ser mayor a cero.");
  }
  return rounded;
}

/**
 * Genera una huella determinística para detectar reintentos idénticos
 * del mismo carrito + comprador en la misma sesión y evitar pedidos duplicados.
 */
export function buildOrderFingerprint(input: {
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  payment_method: "whatsapp" | "nave";
  items: OrderItem[];
}): string {
  const normalizedItems = input.items
    .map((i) => ({
      id: String(i.id ?? ""),
      name: String(i.name ?? "").trim(),
      variant: String(i.variant ?? "").trim(),
      qty: Number(i.qty),
      price: Number(i.price),
    }))
    .sort((a, b) =>
      `${a.id}:${a.name}:${a.variant}`.localeCompare(
        `${b.id}:${b.name}:${b.variant}`
      )
    );

  return JSON.stringify({
    name: input.customer_name.trim().toLowerCase(),
    phone: input.customer_phone.trim(),
    email: (input.customer_email || "").trim().toLowerCase(),
    method: input.payment_method,
    items: normalizedItems,
  });
}

/**
 * Arma el mensaje estándar del pedido para derivar a WhatsApp.
 */
export function buildWhatsAppOrderMessage(
  items: OrderItem[],
  total: number,
  trackingToken: string,
  formatPriceFn: (n: number) => string = (n) =>
    `$${Math.round(n).toLocaleString("es-AR")}`
): string {
  const lines = items.map((i, idx) => {
    const variant = i.variant ? ` · ${i.variant}` : "";
    return `${idx + 1}. ${i.name}${variant} — ${i.qty} x ${formatPriceFn(i.price)} = ${formatPriceFn(i.qty * i.price)}`;
  });

  return (
    `¡Hola Hockey Cuyo! Quiero realizar el siguiente pedido:\n\n` +
    lines.join("\n") +
    `\n\nTOTAL: ${formatPriceFn(total)}\n\nCódigo de pedido: #${trackingToken.slice(0, 8).toUpperCase()}\n\n¿Me confirman disponibilidad y forma de pago/envío?`
  );
}

function isRlsSelectError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const msg = String(error.message || "").toLowerCase();
  return (
    code === "42501" ||
    msg.includes("row-level security") ||
    msg.includes("permission denied") ||
    msg.includes("policy")
  );
}

export async function createOrder(
  data: OrderPayload,
  options?: CreateOrderOptions
): Promise<CreatedOrder> {
  if (!data.customer_name?.trim() || !data.customer_phone?.trim()) {
    throw new Error("Nombre y teléfono son obligatorios para crear el pedido.");
  }

  const computedTotal = calculateOrderTotal(data.items);
  if (Math.abs(Number(data.total) - computedTotal) > 0.01) {
    throw new Error(
      "El total del pedido no coincide con los productos seleccionados."
    );
  }

  const client = options?.supabaseClient || supabase;
  const trackingToken = options?.trackingToken || generateTrackingToken();
  const paymentMethod = data.payment_method || "whatsapp";

  const orderRow = {
    customer_name: data.customer_name.trim(),
    customer_phone: data.customer_phone.trim(),
    customer_email: data.customer_email?.trim() || null,
    items: data.items,
    total: computedTotal,
    tracking_token: trackingToken,
    payment_status: "pendiente",
    payment_method: paymentMethod,
    shipping_status: "preparando",
  };

  const { data: inserted, error } = await client
    .from("orders")
    .insert([orderRow])
    .select("id, tracking_token")
    .single();

  if (!error && inserted) {
    return {
      id: inserted.id,
      tracking_token: inserted.tracking_token || trackingToken,
    };
  }

  // Si se ejecutó desde el navegador con clave anónima y RLS permite INSERT pero
  // bloquea SELECT (RETURNING), reintentamos el INSERT sin .select() para no
  // romper WhatsApp ni depender de lectura anónima.
  if (!options?.supabaseClient && isRlsSelectError(error)) {
    const { error: insertOnlyError } = await client
      .from("orders")
      .insert([orderRow]);

    if (!insertOnlyError) {
      return {
        id: "",
        tracking_token: trackingToken,
      };
    }
    console.error("Error creating order (insert-only fallback):", insertOnlyError);
    throw new Error("No se pudo crear la orden en la base de datos.");
  }

  console.error("Error creating order:", error);
  throw new Error("No se pudo crear la orden en la base de datos.");
}

/**
 * Resuelve precios, nombres y disponibilidad reales de los ítems desde la tabla
 * `products` de Supabase en el servidor. Impide que el navegador manipule
 * importes o compre productos inexistentes/ocultos/sin stock.
 */
export async function resolveTrustedOrderItems(
  client: typeof supabase,
  items: OrderItem[]
): Promise<{ items: OrderItem[]; total: number }> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("El pedido debe contener al menos un producto.");
  }

  const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const trustedItems: OrderItem[] = [];

  for (const item of items) {
    const qty = Number(item.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new Error(`Cantidad inválida para el producto "${item.name}".`);
    }

    let productRow: {
      id: string;
      slug: string;
      name: string;
      price: number;
      promo_price: number | null;
      visible: boolean;
      stock_type: string | null;
      stock_qty: number | null;
    } | null = null;

    if (typeof item.productId === "string" && uuidRegex.test(item.productId)) {
      const { data } = await client
        .from("products")
        .select("id, slug, name, price, promo_price, visible, stock_type, stock_qty")
        .eq("id", item.productId)
        .maybeSingle();
      productRow = data;
    }

    if (!productRow && typeof item.slug === "string" && item.slug.trim()) {
      const { data } = await client
        .from("products")
        .select("id, slug, name, price, promo_price, visible, stock_type, stock_qty")
        .eq("slug", item.slug.trim())
        .maybeSingle();
      productRow = data;
    }

    if (!productRow && typeof item.name === "string" && item.name.trim()) {
      const { data } = await client
        .from("products")
        .select("id, slug, name, price, promo_price, visible, stock_type, stock_qty")
        .eq("name", item.name.trim())
        .maybeSingle();
      productRow = data;
    }

    if (!productRow || productRow.visible === false) {
      throw new Error(
        `El producto "${item.name || "desconocido"}" no está disponible en el catálogo.`
      );
    }

    if (
      productRow.stock_type === "limitado" &&
      Number(productRow.stock_qty ?? 0) < qty
    ) {
      throw new Error(
        `Stock insuficiente para "${productRow.name}".`
      );
    }

    const promo = Number(productRow.promo_price);
    const regular = Number(productRow.price);
    const officialPrice =
      Number.isFinite(promo) && promo > 0 ? promo : regular;

    if (!Number.isFinite(officialPrice) || officialPrice <= 0) {
      throw new Error(
        `Precio de catálogo inválido para "${productRow.name}".`
      );
    }

    trustedItems.push({
      ...item,
      productId: productRow.id,
      slug: productRow.slug,
      name: productRow.name,
      qty,
      price: officialPrice,
    });
  }

  return {
    items: trustedItems,
    total: calculateOrderTotal(trustedItems),
  };
}

/**
 * Busca una orden pendiente reciente del mismo comprador e idéntico carrito
 * como segunda barrera contra duplicados (incluso sin existingOrder en sesión).
 */
export async function findRecentDuplicatePendingOrder(
  client: typeof supabase,
  customerPhone: string,
  fingerprint: string,
  expectedTotal: number
): Promise<CreatedOrder | null> {
  if (!customerPhone) return null;

  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data, error } = await client
    .from("orders")
    .select("id, tracking_token, customer_name, customer_phone, customer_email, items, total, payment_status, payment_method, created_at")
    .eq("customer_phone", customerPhone.trim())
    .eq("payment_method", "nave")
    .eq("payment_status", "pendiente")
    .gte("created_at", tenMinutesAgo)
    .order("created_at", { ascending: false })
    .limit(5);

  if (error || !Array.isArray(data)) return null;

  for (const row of data) {
    if (Math.abs(Number(row.total) - expectedTotal) > 0.01) continue;
    if (!Array.isArray(row.items)) continue;
    const rowFp = buildOrderFingerprint({
      customer_name: String(row.customer_name || ""),
      customer_phone: String(row.customer_phone || ""),
      customer_email: row.customer_email || undefined,
      payment_method: "nave",
      items: row.items as OrderItem[],
    });
    if (rowFp === fingerprint) {
      return {
        id: row.id,
        tracking_token: row.tracking_token,
      };
    }
  }

  return null;
}

/**
 * Reutiliza una orden pendiente de Nave perteneciente al mismo intento
 * si el comprador reintenta tras un error temporal o vuelve atrás sin pagar.
 */
export async function findReusablePendingOrder(
  client: typeof supabase,
  orderId: string,
  trackingToken: string,
  expectedTotal: number
): Promise<CreatedOrder | null> {
  if (!orderId || !trackingToken) return null;

  const { data, error } = await client
    .from("orders")
    .select("id, tracking_token, total, payment_status, payment_method")
    .eq("id", orderId)
    .eq("tracking_token", trackingToken)
    .maybeSingle();

  if (error || !data) return null;
  if (
    data.payment_status === "pendiente" &&
    data.payment_method === "nave" &&
    Math.abs(Number(data.total) - expectedTotal) <= 0.01
  ) {
    return {
      id: data.id,
      tracking_token: data.tracking_token,
    };
  }

  return null;
}
