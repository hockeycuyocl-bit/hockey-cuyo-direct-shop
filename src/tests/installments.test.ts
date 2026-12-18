import assert from "node:assert/strict";
import {
  getCategorySlugsForScope,
  getInstallmentScopeOptions,
} from "../data/catalog.ts";
import {
  DEFAULT_INSTALLMENT_PLANS,
  DEFAULT_PAYMENT_METHODS_TEXT,
  calculateInstallmentPlan,
  calculateAllInstallments,
  formatInstallmentCurrency,
  getMaxInterestFreePlan,
  getPublishedPrice,
  normalizeInstallmentPlans,
  parseGlobalSwitchState,
} from "../services/installments.ts";

console.log("🧪 Pruebas de Cuotas — Todo el Catálogo\n");

// 1. Alcances de categorías (todas las categorías + filtros por deporte/grupo)
const scopes = getInstallmentScopeOptions();
assert(scopes.some((s) => s.value === "all"));
assert(scopes.some((s) => s.value === "section:hockey"));
assert(scopes.some((s) => s.value === "section:patinaje"));
assert(scopes.some((s) => s.value === "section:patines"));
assert.equal(getCategorySlugsForScope("all"), null);
const hockeySlugs = getCategorySlugsForScope("section:hockey");
const patinajeSlugs = getCategorySlugsForScope("section:patinaje");
const sticksSlugs = getCategorySlugsForScope("group:hockey:sticks");
assert(Array.isArray(hockeySlugs) && hockeySlugs.includes("sticks"));
assert(Array.isArray(patinajeSlugs) && patinajeSlugs.includes("botas-artistico"));
assert.deepEqual(sticksSlugs, ["sticks"]);
console.log("  ✅ Alcances por todo el catálogo, deporte y categoría funcionan correctamente");

// 2. Plantilla por defecto: solo 3 y 6 activos con 0%, 9/12/18 inactivos con 0%
assert.deepEqual(
  DEFAULT_INSTALLMENT_PLANS.map((p) => [p.installments, p.active, p.surcharge_percent]),
  [
    [3, true, 0],
    [6, true, 0],
    [9, false, 0],
    [12, false, 0],
    [18, false, 0],
  ]
);
assert.equal(
  DEFAULT_PAYMENT_METHODS_TEXT,
  "Tarjetas vinculadas en MODO o en tu app bancaria, a través de Nave."
);
console.log("  ✅ Plantilla general inicial correcta (3 y 6 activas 0%, 9/12/18 inactivas 0%)");

// 3. Interruptor general en DB: encendido por defecto, respeta false explícito
assert.equal(parseGlobalSwitchState(null), true);
assert.equal(parseGlobalSwitchState(undefined), true);
assert.equal(parseGlobalSwitchState({ plans: { enabled: true } }), true);
assert.equal(parseGlobalSwitchState({ plans: { enabled: false } }), false);
console.log("  ✅ Interruptor general: encendido por defecto y apaga cuando enabled=false");

// 4. Precio publicado: promoPrice si existe (> 0), sino price
assert.equal(getPublishedPrice(21760, 17999), 17999);
assert.equal(getPublishedPrice(21760, 0), 21760);
assert.equal(getPublishedPrice(21760, undefined), 21760);
assert.equal(getPublishedPrice(0, null), 0);
console.log("  ✅ Precio publicado resuelve promoPrice vs price correctamente");

// 5. Cálculo exacto con redondeo y decimales en recargo
const p3 = calculateInstallmentPlan(100000, {
  installments: 3,
  active: true,
  surcharge_percent: 0,
});
assert.equal(p3.total, 100000);
assert.equal(p3.installmentAmount, 33333);
assert.equal(p3.hasSurcharge, false);
assert.equal(p3.label, "sin interés");

const p9 = calculateInstallmentPlan(17999, {
  installments: 9,
  active: true,
  surcharge_percent: 12.5,
});
assert.equal(p9.total, Math.round(17999 * 1.125));
assert.equal(p9.installmentAmount, Math.round(Math.round(17999 * 1.125) / 9));
assert.equal(p9.hasSurcharge, true);
assert.equal(p9.label, "con recargo");
assert.equal(formatInstallmentCurrency(p9.installmentAmount), "$2.250");
assert.equal(formatInstallmentCurrency(p9.total), "$20.249");
console.log("  ✅ Fórmula total/cuota con recargo decimal, redondeo y formato es-AR sin decimales");

// 6. Máximo plan sin interés activo
const computed = calculateAllInstallments(120000, [
  { installments: 3, active: true, surcharge_percent: 0 },
  { installments: 6, active: true, surcharge_percent: 0 },
  { installments: 9, active: true, surcharge_percent: 15 },
  { installments: 12, active: false, surcharge_percent: 0 },
]);
const best = getMaxInterestFreePlan(computed);
assert.equal(best?.installments, 6);
assert.equal(best?.installmentAmount, 20000);

const onlySurcharge = calculateAllInstallments(120000, [
  { installments: 3, active: false, surcharge_percent: 0 },
  { installments: 6, active: true, surcharge_percent: 10 },
]);
assert.equal(getMaxInterestFreePlan(onlySurcharge), null);
console.log("  ✅ Selección automática del plan sin interés de mayor cantidad de cuotas");

// 7. Normalización tolerante
assert.equal(normalizeInstallmentPlans(null).length, 5);
assert.equal(normalizeInstallmentPlans("invalid").length, 5);
console.log("  ✅ Normalización segura ante datos faltantes\n");
console.log("📊 Resultado: todas las pruebas de cuotas pasaron.");
