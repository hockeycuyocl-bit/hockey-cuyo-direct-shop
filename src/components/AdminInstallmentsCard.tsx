import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { RotateCcw, CopyCheck, Settings } from "lucide-react";
import { toast } from "sonner";
import { getInstallmentScopeOptions } from "@/data/catalog";
import {
  applyTemplateToProductsScope,
  calculateAllInstallments,
  countProductsForInstallmentsScope,
  formatInstallmentCurrency,
  getInstallmentSettings,
  getLowestActiveInstallmentPlan,
  getMaxInterestFreePlan,
  getPublishedPrice,
  type InstallmentPlan,
} from "@/services/installments";

export type AdminInstallmentsCardProps = {
  price: number;
  promoPrice?: number;
  enabled: boolean;
  plans: InstallmentPlan[];
  globalEnabled?: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onPlansChange: (plans: InstallmentPlan[]) => void;
  loading?: boolean;
};

export function AdminInstallmentsCard({
  price,
  promoPrice,
  enabled,
  plans,
  globalEnabled = true,
  onEnabledChange,
  onPlansChange,
  loading = false,
}: AdminInstallmentsCardProps) {
  const scopeOptions = useMemo(() => getInstallmentScopeOptions(), []);
  const [selectedScope, setSelectedScope] = useState<string>("all");
  const [restoring, setRestoring] = useState(false);
  const [countingTargets, setCountingTargets] = useState(false);
  const [applyingAll, setApplyingAll] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    scope: string;
    scopeLabel: string;
    count: number;
  } | null>(null);

  const publishedPrice = getPublishedPrice(price, promoPrice);
  const computedPlans = calculateAllInstallments(publishedPrice, plans);
  const maxInterestFree = getMaxInterestFreePlan(computedPlans);
  const fallbackPlan = getLowestActiveInstallmentPlan(computedPlans);

  const handleTogglePlan = (installments: number, checked: boolean) => {
    onPlansChange(
      plans.map((p) =>
        p.installments === installments ? { ...p, active: checked } : p
      )
    );
  };

  const handleSurchargeChange = (installments: number, rawValue: string) => {
    const parsed = rawValue === "" ? 0 : Number(rawValue.replace(",", "."));
    const safe = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    onPlansChange(
      plans.map((p) =>
        p.installments === installments ? { ...p, surcharge_percent: safe } : p
      )
    );
  };

  const handleRestoreDefaults = async () => {
    setRestoring(true);
    try {
      const settings = await getInstallmentSettings();
      onPlansChange(settings.plans);
      toast.success("Valores restaurados desde la plantilla general.");
    } catch (err) {
      console.error(err);
      toast.error("No se pudo cargar la plantilla general.");
    } finally {
      setRestoring(false);
    }
  };

  const handleRequestApplyTemplate = async () => {
    setCountingTargets(true);
    try {
      const totalProducts = await countProductsForInstallmentsScope(selectedScope);
      const scopeLabel =
        scopeOptions.find((o) => o.value === selectedScope)?.label ||
        "Todos los productos";
      setConfirmState({
        scope: selectedScope,
        scopeLabel,
        count: totalProducts,
      });
    } catch (err) {
      console.error(err);
      toast.error("No se pudo contar los productos para el alcance seleccionado.");
    } finally {
      setCountingTargets(false);
    }
  };

  const handleConfirmApplyTemplate = async () => {
    if (!confirmState) return;
    setApplyingAll(true);
    try {
      const { updatedCount } = await applyTemplateToProductsScope(
        confirmState.scope,
        { overwriteExisting: true }
      );
      setConfirmState(null);
      toast.success(
        `Plantilla general aplicada a ${updatedCount} producto${updatedCount === 1 ? "" : "s"}.`
      );
    } catch (err) {
      console.error(err);
      const msg =
        err instanceof Error
          ? err.message
          : "No se pudo aplicar la plantilla general.";
      toast.error(msg);
    } finally {
      setApplyingAll(false);
    }
  };

  return (
    <div className="adm-card">
      <div className="adm-label-row" style={{ flexWrap: "wrap", gap: 8 }}>
        <div>
          <h3 className="adm-card-h">Cuotas</h3>
          <p className="adm-card-sub" style={{ marginBottom: 0 }}>
            Configuración de planes de cuotas para este producto en la tienda.
          </p>
        </div>
        <Link
          to="/admin/config/medios-de-pago"
          className="adm-btn ghost"
          style={{ fontSize: 12, padding: "6px 10px" }}
        >
          <Settings size={14} /> Plantilla general y medios de pago
        </Link>
      </div>

      {!globalEnabled && (
        <div
          style={{
            marginTop: 12,
            padding: "10px 12px",
            borderRadius: 8,
            background: "#fef2f2",
            border: "1px solid #fecaca",
            color: "#991b1b",
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          El interruptor general &quot;Mostrar cuotas en toda la tienda&quot; está
          APAGADO. Este producto no mostrará cuotas hasta encenderlo en Medios de pago.
        </div>
      )}

      <label className="adm-check" style={{ marginTop: 12 }}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={loading}
          onChange={(e) => onEnabledChange(e.target.checked)}
        />
        <span>Mostrar cuotas en la tienda para este producto</span>
      </label>

      <div
        style={{
          marginTop: 12,
          marginBottom: 14,
          fontSize: 13,
          color: "var(--a-muted)",
        }}
      >
        Se calculan sobre el precio publicado:{" "}
        <strong style={{ color: "var(--a-text)" }}>
          {formatInstallmentCurrency(publishedPrice)}
        </strong>
      </div>

      <div style={{ overflowX: "auto" }}>
        <table className="adm-table" style={{ minWidth: 520 }}>
          <thead>
            <tr>
              <th>Activo</th>
              <th>Cuotas</th>
              <th>Recargo %</th>
              <th>Etiqueta</th>
              <th>Valor cuota</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {computedPlans.map((plan) => (
              <tr key={plan.installments} style={{ opacity: plan.active ? 1 : 0.6 }}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Activar ${plan.installments} cuotas`}
                    checked={plan.active}
                    disabled={loading}
                    onChange={(e) => handleTogglePlan(plan.installments, e.target.checked)}
                  />
                </td>
                <td style={{ fontWeight: 600 }}>{plan.installments} cuotas</td>
                <td style={{ width: 120 }}>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    aria-label={`Recargo porcentaje para ${plan.installments} cuotas`}
                    className="adm-input"
                    style={{ padding: "6px 8px", width: 96 }}
                    value={plan.surcharge_percent}
                    disabled={loading}
                    onChange={(e) =>
                      handleSurchargeChange(plan.installments, e.target.value)
                    }
                  />
                </td>
                <td>
                  <span className={`adm-pill ${plan.hasSurcharge ? "warn" : "ok"}`}>
                    {plan.label}
                  </span>
                </td>
                <td style={{ fontWeight: 600 }}>
                  {formatInstallmentCurrency(plan.installmentAmount)}
                </td>
                <td>{formatInstallmentCurrency(plan.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Vista previa en negro y naranja */}
      <div
        style={{
          marginTop: 16,
          background: "#0a0a0c",
          border: "1px solid #f97316",
          borderRadius: 10,
          padding: "12px 16px",
          color: "#ffffff",
        }}
      >
        <div
          style={{
            fontSize: 11,
            textTransform: "uppercase",
            letterSpacing: "0.08em",
            color: "#fb923c",
            fontWeight: 700,
            marginBottom: 4,
          }}
        >
          Vista previa en tienda
        </div>
        {enabled && maxInterestFree ? (
          <div style={{ fontSize: 15, fontWeight: 700 }}>
            Hasta {maxInterestFree.installments} cuotas{" "}
            <span style={{ color: "#f97316" }}>sin interés</span> de{" "}
            <span style={{ color: "#f97316" }}>
              {formatInstallmentCurrency(maxInterestFree.installmentAmount)}
            </span>
          </div>
        ) : enabled && fallbackPlan ? (
          <div style={{ fontSize: 14, fontWeight: 600 }}>
            Hasta {fallbackPlan.installments} cuotas de{" "}
            <span style={{ color: "#f97316" }}>
              {formatInstallmentCurrency(fallbackPlan.installmentAmount)}
            </span>{" "}
            <span style={{ color: "#a1a1aa", fontSize: 13 }}>
              (Total: {formatInstallmentCurrency(fallbackPlan.total)})
            </span>
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "#a1a1aa" }}>
            No se mostrarán cuotas en la tienda (interruptor apagado o sin planes activos).
          </div>
        )}
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 12,
          marginTop: 16,
        }}
      >
        <div>
          <button
            type="button"
            className="adm-btn"
            onClick={handleRestoreDefaults}
            disabled={restoring || loading}
          >
            <RotateCcw size={15} />
            {restoring ? "Restaurando..." : "Restaurar valores por defecto"}
          </button>
        </div>

        <div
          style={{
            padding: 12,
            borderRadius: 10,
            border: "1px solid var(--a-border)",
            background: "var(--a-bg)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 10,
          }}
        >
          <select
            aria-label="Alcance para aplicar la plantilla general"
            className="adm-select"
            style={{ width: "auto", minWidth: 240, flex: "1 1 240px" }}
            value={selectedScope}
            disabled={loading || countingTargets || applyingAll}
            onChange={(e) => {
              setSelectedScope(e.target.value);
              setConfirmState(null);
            }}
          >
            {scopeOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="adm-btn"
            onClick={handleRequestApplyTemplate}
            disabled={countingTargets || applyingAll || loading}
          >
            <CopyCheck size={15} />
            {countingTargets
              ? "Calculando..."
              : "Aplicar la plantilla general a todos los productos"}
          </button>
        </div>
      </div>

      {confirmState && (
        <div
          style={{
            marginTop: 14,
            padding: 14,
            borderRadius: 10,
            border: "1px solid #f59e0b",
            background: "#fffbeb",
            color: "#78350f",
            fontSize: 13,
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            Confirmar aplicación de plantilla general
          </div>
          <p style={{ margin: "0 0 10px" }}>
            Se aplicará la plantilla general guardada (y cuotas activas) a{" "}
            <strong>{confirmState.count}</strong> producto
            {confirmState.count === 1 ? "" : "s"} en el alcance:{" "}
            <strong>{confirmState.scopeLabel}</strong>.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="adm-btn primary"
              onClick={handleConfirmApplyTemplate}
              disabled={applyingAll || confirmState.count === 0}
            >
              {applyingAll
                ? "Aplicando..."
                : `Sí, aplicar a ${confirmState.count} producto${confirmState.count === 1 ? "" : "s"}`}
            </button>
            <button
              type="button"
              className="adm-btn"
              onClick={() => setConfirmState(null)}
              disabled={applyingAll}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
