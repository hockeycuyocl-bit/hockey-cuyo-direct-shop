import { waLink } from "@/data/catalog";
import {
  formatInstallmentCurrency,
  getLowestActiveInstallmentPlan,
  getMaxInterestFreePlan,
  type ComputedInstallmentPlan,
} from "@/services/installments";

export function ProductInstallmentsBanner({
  plans,
  onOpenTab,
}: {
  plans: ComputedInstallmentPlan[];
  onOpenTab: () => void;
}) {
  const maxInterestFree = getMaxInterestFreePlan(plans);
  const lowestActive = getLowestActiveInstallmentPlan(plans);

  if (!maxInterestFree && !lowestActive) {
    return null;
  }

  return (
    <button
      type="button"
      className="pd-cuotas-banner"
      onClick={onOpenTab}
    >
      {maxInterestFree ? (
        <span>
          Hasta <strong>{maxInterestFree.installments} cuotas sin interés</strong> de{" "}
          <strong className="pd-cuotas-highlight">
            {formatInstallmentCurrency(maxInterestFree.installmentAmount)}
          </strong>
        </span>
      ) : (
        <span>
          Hasta <strong>{lowestActive!.installments} cuotas</strong> de{" "}
          <strong className="pd-cuotas-highlight">
            {formatInstallmentCurrency(lowestActive!.installmentAmount)}
          </strong>
        </span>
      )}
      <span className="pd-cuotas-chevron" aria-hidden="true">
        ›
      </span>
    </button>
  );
}

export function ProductInstallmentsTab({
  productName,
  publishedPrice,
  plans,
  paymentMethodsText,
}: {
  productName: string;
  publishedPrice: number;
  plans: ComputedInstallmentPlan[];
  paymentMethodsText: string;
}) {
  const activePlans = plans.filter((p) => p.active);
  if (activePlans.length === 0) {
    return null;
  }

  return (
    <div className="pd-cuotas-panel">
      <div className="pd-cuotas-price-head">
        <span>Precio publicado</span>
        <strong>{formatInstallmentCurrency(publishedPrice)}</strong>
      </div>

      <ul className="pd-cuotas-list">
        {activePlans.map((plan) => {
          const isSixInterestFree =
            plan.installments === 6 && !plan.hasSurcharge;
          return (
            <li
              key={plan.installments}
              className={`pd-cuotas-row${isSixInterestFree ? " is-featured" : ""}`}
            >
              <div className="pd-cuotas-row-main">
                <div className="pd-cuotas-row-title">
                  <strong>{plan.installments} cuotas</strong> de{" "}
                  <span className="pd-cuotas-amount">
                    {formatInstallmentCurrency(plan.installmentAmount)}
                  </span>
                </div>
                {plan.hasSurcharge && (
                  <div className="pd-cuotas-total">
                    Total: {formatInstallmentCurrency(plan.total)}
                  </div>
                )}
              </div>

              <div className="pd-cuotas-badges">
                {!plan.hasSurcharge && (
                  <span className="pd-cuotas-badge-free">sin interés</span>
                )}
                {isSixInterestFree && (
                  <span className="pd-cuotas-badge-destacada">Recomendada</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="pd-cuotas-methods">
        <div className="pd-cuotas-methods-title">Medios de pago</div>
        <p className="pd-cuotas-methods-text">{paymentMethodsText}</p>
      </div>

      <div className="pd-cuotas-wa">
        <span>¿Dudas con las cuotas? </span>
        <a
          href={waLink(
            `¡Hola Hockey Cuyo! Tengo una consulta sobre las cuotas para ${productName}.`
          )}
          target="_blank"
          rel="noopener noreferrer"
        >
          Escribinos por WhatsApp
        </a>
      </div>
    </div>
  );
}
