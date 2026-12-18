import { supabase } from "../lib/supabase.ts";
import { getCategorySlugsForScope } from "../data/catalog.ts";

export type InstallmentPlan = {
  installments: number;
  active: boolean;
  surcharge_percent: number;
};

export type InstallmentSettings = {
  id: string;
  plans: InstallmentPlan[];
  payment_methods_text: string;
  global_enabled: boolean;
  updated_at?: string;
};

export type ProductInstallmentsConfig = {
  product_id?: string;
  enabled: boolean;
  plans: InstallmentPlan[];
  updated_at?: string;
};

export type ComputedInstallmentPlan = InstallmentPlan & {
  publishedPrice: number;
  total: number;
  installmentAmount: number;
  hasSurcharge: boolean;
  label: "sin interés" | "con recargo";
};

export const INSTALLMENT_SETTINGS_ID = "patinaje";
export const GLOBAL_SWITCH_SETTINGS_ID = "global_switch";

export const DEFAULT_PAYMENT_METHODS_TEXT =
  "Tarjetas vinculadas en MODO o en tu app bancaria, a través de Nave.";

export const DEFAULT_INSTALLMENT_PLANS: InstallmentPlan[] = [
  { installments: 3, active: true, surcharge_percent: 0 },
  { installments: 6, active: true, surcharge_percent: 0 },
  { installments: 9, active: false, surcharge_percent: 0 },
  { installments: 12, active: false, surcharge_percent: 0 },
  { installments: 18, active: false, surcharge_percent: 0 },
];

export function cloneDefaultInstallmentPlans(): InstallmentPlan[] {
  return DEFAULT_INSTALLMENT_PLANS.map((plan) => ({ ...plan }));
}

export function normalizeInstallmentPlans(rawPlans: unknown): InstallmentPlan[] {
  if (!Array.isArray(rawPlans)) {
    return cloneDefaultInstallmentPlans();
  }

  const byCount = new Map<number, InstallmentPlan>();
  for (const item of rawPlans) {
    if (!item || typeof item !== "object") continue;
    const rawCount = Number((item as { installments?: unknown }).installments);
    if (!Number.isInteger(rawCount) || rawCount < 1) continue;
    const rawActive = Boolean((item as { active?: unknown }).active);
    const rawSurcharge = Number((item as { surcharge_percent?: unknown }).surcharge_percent);
    const surcharge_percent =
      Number.isFinite(rawSurcharge) && rawSurcharge >= 0
        ? Math.round(rawSurcharge * 100) / 100
        : 0;
    byCount.set(rawCount, {
      installments: rawCount,
      active: rawActive,
      surcharge_percent,
    });
  }

  if (byCount.size === 0) {
    return cloneDefaultInstallmentPlans();
  }

  const result: InstallmentPlan[] = DEFAULT_INSTALLMENT_PLANS.map((def) => {
    const match = byCount.get(def.installments);
    return match ? { ...match } : { ...def };
  });

  const defaultCounts = new Set(DEFAULT_INSTALLMENT_PLANS.map((p) => p.installments));
  const extras = Array.from(byCount.values())
    .filter((p) => !defaultCounts.has(p.installments))
    .sort((a, b) => a.installments - b.installments);

  return [...result, ...extras].sort((a, b) => a.installments - b.installments);
}

export function parseGlobalSwitchState(row?: { plans?: unknown } | null): boolean {
  if (!row || row.plans === null || row.plans === undefined) {
    return true;
  }
  if (typeof row.plans === "object" && !Array.isArray(row.plans)) {
    const flag = (row.plans as { enabled?: unknown }).enabled;
    if (typeof flag === "boolean") {
      return flag;
    }
  }
  return true;
}

export function getPublishedPrice(price?: number | null, promoPrice?: number | null): number {
  const promo = Number(promoPrice ?? 0);
  if (Number.isFinite(promo) && promo > 0) {
    return promo;
  }
  const regular = Number(price ?? 0);
  return Number.isFinite(regular) && regular > 0 ? regular : 0;
}

export function formatInstallmentCurrency(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `$${safe.toLocaleString("es-AR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

export function calculateInstallmentPlan(
  publishedPrice: number,
  plan: InstallmentPlan
): ComputedInstallmentPlan {
  const safePrice = Number.isFinite(publishedPrice) && publishedPrice > 0 ? publishedPrice : 0;
  const safeSurcharge =
    Number.isFinite(plan.surcharge_percent) && plan.surcharge_percent > 0
      ? plan.surcharge_percent
      : 0;
  const safeCount =
    Number.isInteger(plan.installments) && plan.installments > 0 ? plan.installments : 1;

  const total = Math.round(safePrice * (1 + safeSurcharge / 100));
  const installmentAmount = Math.round(total / safeCount);
  const hasSurcharge = safeSurcharge > 0;

  return {
    installments: safeCount,
    active: Boolean(plan.active),
    surcharge_percent: safeSurcharge,
    publishedPrice: safePrice,
    total,
    installmentAmount,
    hasSurcharge,
    label: hasSurcharge ? "con recargo" : "sin interés",
  };
}

export function calculateAllInstallments(
  publishedPrice: number,
  plans: InstallmentPlan[]
): ComputedInstallmentPlan[] {
  return normalizeInstallmentPlans(plans).map((plan) =>
    calculateInstallmentPlan(publishedPrice, plan)
  );
}

export function getMaxInterestFreePlan(
  computedPlans: ComputedInstallmentPlan[]
): ComputedInstallmentPlan | null {
  const candidates = computedPlans.filter((p) => p.active && !p.hasSurcharge);
  if (candidates.length === 0) return null;
  return candidates.reduce((best, curr) =>
    curr.installments > best.installments ? curr : best
  );
}

export function getLowestActiveInstallmentPlan(
  computedPlans: ComputedInstallmentPlan[]
): ComputedInstallmentPlan | null {
  const active = computedPlans.filter((p) => p.active);
  if (active.length === 0) return null;
  return active.reduce((best, curr) =>
    curr.installments > best.installments ? curr : best
  );
}

export function getDefaultInstallmentSettings(): InstallmentSettings {
  return {
    id: INSTALLMENT_SETTINGS_ID,
    plans: cloneDefaultInstallmentPlans(),
    payment_methods_text: DEFAULT_PAYMENT_METHODS_TEXT,
    global_enabled: true,
  };
}

export async function getInstallmentSettings(): Promise<InstallmentSettings> {
  try {
    const { data, error } = await supabase
      .from("installment_settings")
      .select("id, plans, payment_methods_text, updated_at")
      .in("id", [INSTALLMENT_SETTINGS_ID, GLOBAL_SWITCH_SETTINGS_ID]);

    if (error || !data || data.length === 0) {
      return getDefaultInstallmentSettings();
    }

    const templateRow = data.find((r) => r.id === INSTALLMENT_SETTINGS_ID);
    const switchRow = data.find((r) => r.id === GLOBAL_SWITCH_SETTINGS_ID);

    return {
      id: templateRow?.id || INSTALLMENT_SETTINGS_ID,
      plans: normalizeInstallmentPlans(templateRow?.plans),
      payment_methods_text:
        typeof templateRow?.payment_methods_text === "string" &&
        templateRow.payment_methods_text.trim()
          ? templateRow.payment_methods_text.trim()
          : DEFAULT_PAYMENT_METHODS_TEXT,
      global_enabled: parseGlobalSwitchState(switchRow),
      updated_at: templateRow?.updated_at || switchRow?.updated_at,
    };
  } catch (err) {
    console.warn("[installments] Error leyendo plantilla general:", err);
    return getDefaultInstallmentSettings();
  }
}

export async function saveInstallmentSettings(input: {
  plans: InstallmentPlan[];
  payment_methods_text: string;
  global_enabled?: boolean;
}): Promise<InstallmentSettings> {
  const now = new Date().toISOString();
  const normalizedPlans = normalizeInstallmentPlans(input.plans);
  const cleanText =
    input.payment_methods_text.trim() || DEFAULT_PAYMENT_METHODS_TEXT;
  const globalEnabled = input.global_enabled !== false;

  const rows = [
    {
      id: INSTALLMENT_SETTINGS_ID,
      plans: normalizedPlans,
      payment_methods_text: cleanText,
      updated_at: now,
    },
    {
      id: GLOBAL_SWITCH_SETTINGS_ID,
      plans: { enabled: globalEnabled },
      payment_methods_text: "Mostrar cuotas en toda la tienda",
      updated_at: now,
    },
  ];

  const { error } = await supabase
    .from("installment_settings")
    .upsert(rows, { onConflict: "id" });

  if (error) {
    throw new Error(
      error.message || "No se pudo guardar la configuración general de cuotas en Supabase."
    );
  }

  return {
    id: INSTALLMENT_SETTINGS_ID,
    plans: normalizedPlans,
    payment_methods_text: cleanText,
    global_enabled: globalEnabled,
    updated_at: now,
  };
}

export async function getProductInstallments(
  productId: string
): Promise<ProductInstallmentsConfig | null> {
  if (!productId) return null;
  try {
    const { data, error } = await supabase
      .from("product_installments")
      .select("product_id, enabled, plans, updated_at")
      .eq("product_id", productId)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return {
      product_id: data.product_id,
      enabled: data.enabled === true,
      plans: normalizeInstallmentPlans(data.plans),
      updated_at: data.updated_at,
    };
  } catch (err) {
    console.warn("[installments] Error leyendo cuotas del producto:", err);
    return null;
  }
}

export async function saveProductInstallments(
  productId: string,
  config: { enabled: boolean; plans: InstallmentPlan[] }
): Promise<ProductInstallmentsConfig> {
  const payload = {
    product_id: productId,
    enabled: Boolean(config.enabled),
    plans: normalizeInstallmentPlans(config.plans),
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from("product_installments")
    .upsert(payload, { onConflict: "product_id" })
    .select("product_id, enabled, plans, updated_at")
    .single();

  if (error || !data) {
    throw new Error(
      error?.message || "No se pudieron guardar las cuotas del producto."
    );
  }

  return {
    product_id: data.product_id,
    enabled: data.enabled === true,
    plans: normalizeInstallmentPlans(data.plans),
    updated_at: data.updated_at,
  };
}

export async function countProductsForInstallmentsScope(
  scope: string = "all"
): Promise<number> {
  const slugs = getCategorySlugsForScope(scope);
  if (slugs !== null && slugs.length === 0) return 0;

  let query = supabase
    .from("products")
    .select("id", { count: "exact", head: true });

  if (slugs !== null) {
    query = query.in("category_slug", slugs);
  }

  const { count, error } = await query;

  if (error) {
    throw new Error(
      error.message || "No se pudo contar los productos para el alcance seleccionado."
    );
  }

  return count ?? 0;
}

export async function applyTemplateToProductsScope(
  scope: string = "all",
  options?: { overwriteExisting?: boolean }
): Promise<{ updatedCount: number; skippedCount: number }> {
  const slugs = getCategorySlugsForScope(scope);
  if (slugs !== null && slugs.length === 0) {
    return { updatedCount: 0, skippedCount: 0 };
  }

  const [settings, productsRes] = await Promise.all([
    getInstallmentSettings(),
    (async () => {
      let query = supabase.from("products").select("id");
      if (slugs !== null) {
        query = query.in("category_slug", slugs);
      }
      return query;
    })(),
  ]);

  if (productsRes.error) {
    throw new Error(
      productsRes.error.message ||
        "No se pudieron obtener los productos para aplicar la plantilla."
    );
  }

  const allIds = (productsRes.data || []).map((row) => row.id).filter(Boolean);
  if (allIds.length === 0) {
    return { updatedCount: 0, skippedCount: 0 };
  }

  let targetIds = allIds;
  let skippedCount = 0;

  if (options?.overwriteExisting === false) {
    const { data: existingRows, error: existingErr } = await supabase
      .from("product_installments")
      .select("product_id");

    if (existingErr) {
      throw new Error(
        existingErr.message || "No se pudieron consultar configuraciones existentes."
      );
    }

    const existingSet = new Set((existingRows || []).map((r) => r.product_id));
    targetIds = allIds.filter((id) => !existingSet.has(id));
    skippedCount = allIds.length - targetIds.length;
  }

  if (targetIds.length === 0) {
    return { updatedCount: 0, skippedCount };
  }

  const normalizedPlans = normalizeInstallmentPlans(settings.plans);
  const timestamp = new Date().toISOString();
  const rows = targetIds.map((product_id) => ({
    product_id,
    enabled: true,
    plans: normalizedPlans,
    updated_at: timestamp,
  }));

  const chunkSize = 50;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const { error: upsertError } = await supabase
      .from("product_installments")
      .upsert(chunk, { onConflict: "product_id" });

    if (upsertError) {
      throw new Error(
        upsertError.message ||
          "Error al aplicar la plantilla general a los productos."
      );
    }
  }

  return { updatedCount: targetIds.length, skippedCount };
}

export type StorefrontInstallmentsData = {
  enabled: boolean;
  plans: InstallmentPlan[];
  paymentMethodsText: string;
};

/**
 * Carga en tienda únicamente si:
 * 1) El interruptor general ("Mostrar cuotas en toda la tienda") está encendido,
 * 2) El producto tiene fila en `product_installments` con `enabled = true`, y
 * 3) Al menos un plan está activo.
 * Aplica a todas las categorías. Ante fallo o interruptor apagado devuelve null.
 */
export async function getStorefrontProductInstallments(
  productId: string
): Promise<StorefrontInstallmentsData | null> {
  if (!productId) {
    return null;
  }

  try {
    const [{ data: prodRow, error: prodErr }, { data: settingsRows, error: settingsErr }] =
      await Promise.all([
        supabase
          .from("product_installments")
          .select("enabled, plans")
          .eq("product_id", productId)
          .maybeSingle(),
        supabase
          .from("installment_settings")
          .select("id, plans, payment_methods_text")
          .in("id", [INSTALLMENT_SETTINGS_ID, GLOBAL_SWITCH_SETTINGS_ID]),
      ]);

    if (settingsErr) {
      return null;
    }

    const switchRow = settingsRows?.find((r) => r.id === GLOBAL_SWITCH_SETTINGS_ID);
    if (!parseGlobalSwitchState(switchRow)) {
      return null;
    }

    if (prodErr || !prodRow || prodRow.enabled !== true) {
      return null;
    }

    const plans = normalizeInstallmentPlans(prodRow.plans);
    if (!plans.some((p) => p.active)) {
      return null;
    }

    const templateRow = settingsRows?.find((r) => r.id === INSTALLMENT_SETTINGS_ID);
    const paymentMethodsText =
      typeof templateRow?.payment_methods_text === "string" &&
      templateRow.payment_methods_text.trim()
        ? templateRow.payment_methods_text.trim()
        : DEFAULT_PAYMENT_METHODS_TEXT;

    return {
      enabled: true,
      plans,
      paymentMethodsText,
    };
  } catch (err) {
    console.warn("[installments] Error cargando cuotas para la tienda:", err);
    return null;
  }
}
