import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useCart } from "@/lib/cart";
import {
  buildOrderFingerprint,
  buildWhatsAppOrderMessage,
  calculateOrderTotal,
  createOrder,
} from "@/services/orders";
import { formatPrice, WHATSAPP_NUMBER } from "@/data/catalog";

export const Route = createFileRoute("/checkout/")({
  component: CheckoutPage,
});

type PaymentMethodOption = "nave" | "whatsapp";

const PENDING_CHECKOUT_KEY = "hc_pending_checkout_v1";

type PendingCheckoutRecord = {
  fingerprint: string;
  orderId?: string;
  trackingToken: string;
  paymentMethod: PaymentMethodOption;
};

function readPendingCheckout(): PendingCheckoutRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(PENDING_CHECKOUT_KEY);
    return raw ? (JSON.parse(raw) as PendingCheckoutRecord) : null;
  } catch {
    return null;
  }
}

function savePendingCheckout(record: PendingCheckoutRecord) {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(PENDING_CHECKOUT_KEY, JSON.stringify(record));
  } catch {
    // sessionStorage puede no estar disponible en modo restringido
  }
}

// Control de disponibilidad operativa de Nave (solo habilitable cuando las credenciales estén activadas)
const isNaveOperational = import.meta.env.VITE_NAVE_ENABLED === "true";

function CheckoutPage() {
  const cart = useCart();
  const navigate = useNavigate();
  const submittingRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodOption>(
    isNaveOperational ? "nave" : "whatsapp"
  );
  const [form, setForm] = useState({ name: "", phone: "", email: "" });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (cart.items.length === 0) {
    return (
      <div className="checkout-shell" style={{ textAlign: "center" }}>
        <h2>Tu carrito está vacío</h2>
        <button
          onClick={() => navigate({ to: "/" })}
          className="btn-primary"
          style={{ marginTop: "20px" }}
        >
          Volver a la tienda
        </button>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true);
    setErrorMessage(null);

    let validatedTotal = cart.total;
    try {
      validatedTotal = calculateOrderTotal(cart.items);
    } catch (validationErr: unknown) {
      const msg =
        validationErr instanceof Error
          ? validationErr.message
          : "Los productos del carrito no son válidos.";
      setErrorMessage(msg);
      submittingRef.current = false;
      setLoading(false);
      return;
    }

    const fingerprint = buildOrderFingerprint({
      customer_name: form.name,
      customer_phone: form.phone,
      customer_email: form.email || undefined,
      payment_method: paymentMethod,
      items: cart.items,
    });
    const pending = readPendingCheckout();

    // ── Opción A: Pago Online con Nave Checkout ──
    if (paymentMethod === "nave") {
      if (!isNaveOperational) {
        setErrorMessage(
          "El pago online con Nave se encuentra temporalmente en proceso de habilitación. Podés finalizar tu compra coordinando directamente por WhatsApp."
        );
        setPaymentMethod("whatsapp");
        submittingRef.current = false;
        setLoading(false);
        return;
      }

      try {
        const reusableOrder =
          pending &&
          pending.fingerprint === fingerprint &&
          pending.paymentMethod === "nave" &&
          pending.orderId
            ? { id: pending.orderId, tracking_token: pending.trackingToken }
            : undefined;

        const response = await fetch("/api/nave/create-payment", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            orderData: {
              customer_name: form.name.trim(),
              customer_phone: form.phone.trim(),
              customer_email: form.email.trim() || undefined,
              items: cart.items,
              total: validatedTotal,
            },
            existingOrder: reusableOrder,
          }),
        });

        const data = await response.json();

        if (!response.ok || !data.success || !data.checkout_url) {
          throw new Error(
            data.error || "No se pudo conectar con la pasarela de Nave en este momento."
          );
        }

        // Guardamos el intento en sesión SIN vaciar el carrito todavía:
        // si el comprador vuelve atrás o cancela en Nave, conserva sus productos.
        // El carrito se limpia únicamente al confirmar el pago en /checkout/confirmacion.
        if (data.tracking_token) {
          savePendingCheckout({
            fingerprint,
            orderId: data.order_id,
            trackingToken: data.tracking_token,
            paymentMethod: "nave",
          });
        }

        window.location.href = data.checkout_url;
        return;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("Error iniciando pago con Nave:", msg);
        setErrorMessage(
          "El pago online con Nave no está disponible en este momento. Tu carrito sigue guardado; podés finalizar tu pedido directamente por WhatsApp."
        );
        setPaymentMethod("whatsapp");
        submittingRef.current = false;
        setLoading(false);
        return;
      }
    }

    // ── Opción B: Pedido habitual por WhatsApp ──
    try {
      let trackingToken =
        pending &&
        pending.fingerprint === fingerprint &&
        pending.paymentMethod === "whatsapp" &&
        pending.trackingToken
          ? pending.trackingToken
          : "";

      if (!trackingToken) {
        const order = await createOrder({
          customer_name: form.name.trim(),
          customer_phone: form.phone.trim(),
          customer_email: form.email.trim() || undefined,
          items: cart.items,
          total: validatedTotal,
          payment_method: "whatsapp",
        });
        trackingToken = order.tracking_token;
        savePendingCheckout({
          fingerprint,
          orderId: order.id,
          trackingToken,
          paymentMethod: "whatsapp",
        });
      }

      const msg = buildWhatsAppOrderMessage(
        cart.items,
        validatedTotal,
        trackingToken,
        formatPrice
      );

      cart.clear();
      window.location.href = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(msg)}`;
    } catch (err) {
      console.error("Error procesando orden WhatsApp:", err);
      setErrorMessage(
        "No pudimos registrar tu pedido en este momento. Tus productos siguen en el carrito; por favor intentá nuevamente."
      );
      submittingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="checkout-shell">
      <div className="checkout-head">
        <h1 className="checkout-title">Finalizar compra</h1>
        <p className="checkout-sub">
          Revisá tu pedido, ingresá tus datos y elegí el medio de pago.
        </p>
      </div>

      {errorMessage && <div className="checkout-alert">{errorMessage}</div>}

      <div className="checkout-grid">
        <form
          onSubmit={handleSubmit}
          className="checkout-card"
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          {/* Selector de Método de Pago */}
          <div className="checkout-field">
            <label>Elegí cómo querés pagar:</label>
            <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "4px" }}>
              <label
                className={`checkout-method${
                  !isNaveOperational
                    ? " is-disabled"
                    : paymentMethod === "nave"
                    ? " is-nave-active"
                    : ""
                }`}
                style={{ cursor: isNaveOperational ? "pointer" : "not-allowed" }}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="nave"
                  disabled={!isNaveOperational}
                  checked={paymentMethod === "nave"}
                  onChange={() => isNaveOperational && setPaymentMethod("nave")}
                  style={{ marginTop: "3px" }}
                />
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong
                      style={{
                        fontSize: "15px",
                        color: isNaveOperational ? "var(--fg)" : "var(--muted)",
                      }}
                    >
                      MODO, app de tu banco o QR (Nave)
                    </strong>
                    {!isNaveOperational && (
                      <span
                        style={{
                          fontSize: "11px",
                          fontWeight: 600,
                          padding: "2px 7px",
                          borderRadius: "4px",
                          backgroundColor: "rgba(255, 192, 31, .16)",
                          color: "#fde68a",
                        }}
                      >
                        En activación
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: "12px", color: "var(--muted)", display: "block", marginTop: "3px" }}>
                    {isNaveOperational
                      ? "Pagá con las tarjetas que ya tenés cargadas en MODO o en la app de tu banco."
                      : "Disponible próximamente. Actualmente coordinamos pagos por WhatsApp."}
                  </span>
                </div>
              </label>

              <label
                className={`checkout-method${paymentMethod === "whatsapp" ? " is-wa-active" : ""}`}
                style={{ cursor: "pointer" }}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="whatsapp"
                  checked={paymentMethod === "whatsapp"}
                  onChange={() => setPaymentMethod("whatsapp")}
                  style={{ marginTop: "3px" }}
                />
                <div style={{ flex: 1 }}>
                  <strong style={{ display: "block", fontSize: "15px", color: "var(--fg)" }}>
                    Coordinar por WhatsApp
                  </strong>
                  <span style={{ fontSize: "12px", color: "var(--muted)", display: "block", marginTop: "3px" }}>
                    Transferencia bancaria o efectivo coordinado directamente con un asesor.
                  </span>
                </div>
              </label>
            </div>
          </div>

          {/* Datos del Cliente */}
          <div className="checkout-field">
            <label htmlFor="checkout-name">Nombre y Apellido *</label>
            <input
              id="checkout-name"
              type="text"
              required
              className="checkout-input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Ej: Juan Pérez"
            />
          </div>

          <div className="checkout-field">
            <label htmlFor="checkout-phone">Teléfono (WhatsApp) *</label>
            <input
              id="checkout-phone"
              type="tel"
              required
              className="checkout-input"
              placeholder="Ej: 2611234567"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
          </div>

          <div className="checkout-field">
            <label htmlFor="checkout-email">
              Email {paymentMethod === "nave" ? "*" : "(Opcional)"}
            </label>
            <input
              id="checkout-email"
              type="email"
              required={paymentMethod === "nave"}
              className="checkout-input"
              placeholder="tuemail@ejemplo.com"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className={paymentMethod === "nave" ? "btn-primary" : "btn-wa-primary"}
            style={{
              padding: "16px 20px",
              fontSize: "15px",
              marginTop: "4px",
              textAlign: "center",
              justifyContent: "center",
              width: "100%",
              cursor: loading ? "wait" : "pointer",
            }}
          >
            {loading
              ? "Procesando..."
              : paymentMethod === "nave"
              ? `Pagar con Nave — ${formatPrice(cart.total)}`
              : "Confirmar pedido por WhatsApp"}
          </button>
        </form>

        {/* Resumen del pedido visible en mobile y desktop */}
        <aside className="checkout-card checkout-summary-card" aria-label="Resumen del pedido">
          <h2 className="checkout-summary-title">Resumen de tu pedido</h2>
          <ul className="checkout-summary-list">
            {cart.items.map((item) => (
              <li key={item.id} className="checkout-summary-item">
                <div>
                  <div style={{ fontWeight: 600, color: "var(--fg)" }}>{item.name}</div>
                  {item.variant && (
                    <div style={{ fontSize: "12px", color: "var(--muted)", marginTop: "2px" }}>
                      {item.variant}
                    </div>
                  )}
                  <div style={{ fontSize: "12px", color: "var(--muted)", marginTop: "2px" }}>
                    Cantidad: {item.qty} × {formatPrice(item.price)}
                  </div>
                </div>
                <strong style={{ whiteSpace: "nowrap", color: "var(--fg)" }}>
                  {formatPrice(item.price * item.qty)}
                </strong>
              </li>
            ))}
          </ul>
          <div className="checkout-summary-total">
            <span>Total</span>
            <strong>{formatPrice(cart.total)}</strong>
          </div>
        </aside>
      </div>
    </div>
  );
}
