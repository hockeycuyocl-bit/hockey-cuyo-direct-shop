import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Save, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  calculateAllInstallments,
  cloneDefaultInstallmentPlans,
  DEFAULT_PAYMENT_METHODS_TEXT,
  formatInstallmentCurrency,
  getInstallmentSettings,
  saveInstallmentSettings,
  type InstallmentPlan,
} from "@/services/installments";

export const Route = createFileRoute("/admin/config/medios-de-pago")({
  component: MediosDePagoConfigPage,
});

function MediosDePagoConfigPage() {
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [plans, setPlans] = useState<InstallmentPlan[]>(cloneDefaultInstallmentPlans);
  const [paymentMethodsText, setPaymentMethodsText] = useState(
    DEFAULT_PAYMENT_METHODS_TEXT
  );
  const [previewAmount, setPreviewAmount] = useState<number>(300000);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let mounted = true;
    getInstallmentSettings()
      .then((settings) => {
        if (!mounted) return;
        setGlobalEnabled(settings.global_enabled);
        setPlans(settings.plans);
        setPaymentMethodsText(settings.payment_methods_text);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const computedPreview = calculateAllInstallments(previewAmount, plans);

  const handleTogglePlan = (installments: number, checked: boolean) => {
    setPlans((prev) =>
      prev.map((p) =>
        p.installments === installments ? { ...p, active: checked } : p
      )
    );
  };

  const handleSurchargeChange = (installments: number, rawValue: string) => {
    const parsed = rawValue === "" ? 0 : Number(rawValue.replace(",", "."));
    const safe = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    setPlans((prev) =>
      prev.map((p) =>
        p.installments === installments ? { ...p, surcharge_percent: safe } : p
      )
    );
  };

  const handleRestoreInitial = () => {
    setGlobalEnabled(true);
    setPlans(cloneDefaultInstallmentPlans());
    setPaymentMethodsText(DEFAULT_PAYMENT_METHODS_TEXT);
    toast.info("Valores iniciales cargados. Presioná Guardar para persistir.");
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await saveInstallmentSettings({
        plans,
        payment_methods_text: paymentMethodsText,
        global_enabled: globalEnabled,
      });
      setGlobalEnabled(saved.global_enabled);
      setPlans(saved.plans);
      setPaymentMethodsText(saved.payment_methods_text);
      toast.success("Configuración general de cuotas y medios de pago guardada.");
    } catch (err) {
      console.error(err);
      const msg =
        err instanceof Error ? err.message : "Error al guardar la configuración.";
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="admin-page-head">
        <div>
          <h1 className="admin-h1">Medios de pago y plantilla de cuotas</h1>
          <p className="admin-sub">
            Control general de cuotas en toda la tienda, plantilla por defecto y texto
            visible en las fichas de producto.
          </p>
        </div>
        <div className="admin-page-actions">
          <button
            type="button"
            className="adm-btn"
            onClick={handleRestoreInitial}
            disabled={loading || saving}
          >
            <RotateCcw size={15} /> Restaurar iniciales
          </button>
          <button
            type="button"
            className="adm-btn primary"
            onClick={handleSave}
            disabled={loading || saving}
          >
            <Save size={15} /> {saving ? "Guardando..." : "Guardar configuración"}
          </button>
        </div>
      </div>

      {/* Interruptor general */}
      <div className="adm-card">
        <div className="adm-label-row" style={{ flexWrap: "wrap", gap: 8 }}>
          <div>
            <h3 className="adm-card-h">Interruptor general</h3>
            <p className="adm-card-sub" style={{ marginBottom: 0 }}>
              Permite encender o apagar las cuotas en toda la tienda al instante sin
              modificar los planes guardados ni volver a desplegar.
            </p>
          </div>
          <span className={`adm-pill ${globalEnabled ? "ok" : "warn"}`}>
            {globalEnabled ? "Encendido" : "Apagado"}
          </span>
        </div>

        <label className="adm-check" style={{ marginTop: 12 }}>
          <input
            type="checkbox"
            checked={globalEnabled}
            disabled={loading}
            onChange={(e) => setGlobalEnabled(e.target.checked)}
          />
          <span style={{ fontWeight: 600 }}>
            Mostrar cuotas en toda la tienda
          </span>
        </label>

        {!globalEnabled && (
          <div
            style={{
              marginTop: 10,
              padding: "10px 12px",
              borderRadius: 8,
              background: "#fffbeb",
              border: "1px solid #f59e0b",
              color: "#92400e",
              fontSize: 13,
            }}
          >
            Apagado: ningún producto mostrará cuotas en la tienda (aunque tenga planes
            activos). Volvé a marcar la casilla y guardá cuando quieras mostrarlas.
          </div>
        )}
      </div>

      <div className="adm-card">
        <h3 className="adm-card-h">Plantilla general de cuotas</h3>
        <p className="adm-card-sub">
          Esta plantilla se precarga en productos nuevos, al usar &quot;Restaurar
          valores por defecto&quot; o al aplicar masivamente.
        </p>

        <div className="adm-field" style={{ maxWidth: 260 }}>
          <label htmlFor="installment-preview-price">
            Monto de referencia para vista previa
          </label>
          <input
            id="installment-preview-price"
            className="adm-input"
            type="number"
            min="0"
            value={previewAmount || ""}
            onChange={(e) => setPreviewAmount(e.target.value ? +e.target.value : 0)}
          />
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
              {computedPreview.map((plan) => (
                <tr key={plan.installments} style={{ opacity: plan.active ? 1 : 0.6 }}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Activar ${plan.installments} cuotas en plantilla`}
                      checked={plan.active}
                      disabled={loading}
                      onChange={(e) =>
                        handleTogglePlan(plan.installments, e.target.checked)
                      }
                    />
                  </td>
                  <td style={{ fontWeight: 600 }}>{plan.installments} cuotas</td>
                  <td style={{ width: 120 }}>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      aria-label={`Recargo plantilla para ${plan.installments} cuotas`}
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
      </div>

      <div className="adm-card">
        <h3 className="adm-card-h">Medios de pago</h3>
        <p className="adm-card-sub">
          Texto único general que se muestra debajo de la tabla de cuotas en la tienda.
        </p>
        <div className="adm-field" style={{ marginBottom: 0 }}>
          <label htmlFor="payment-methods-text">Texto de medios de pago</label>
          <textarea
            id="payment-methods-text"
            className="adm-textarea"
            style={{ minHeight: 88 }}
            disabled={loading}
            value={paymentMethodsText}
            onChange={(e) => setPaymentMethodsText(e.target.value)}
          />
        </div>
      </div>
    </>
  );
}
