import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useCart } from "@/lib/cart";
import { formatPrice, WHATSAPP_NUMBER } from "@/data/catalog";
import type { OrderStatusSummary } from "@/services/orders";

const PENDING_CHECKOUT_KEY = "hc_pending_checkout_v1";

type ConfirmacionSearch = {
  token?: string;
};

type LookupState = "loading" | "ready" | "not_found" | "error";

export const Route = createFileRoute("/checkout/confirmacion")({
  validateSearch: (search: Record<string, unknown>): ConfirmacionSearch => ({
    token: typeof search.token === "string" ? search.token : undefined,
  }),
  component: CheckoutConfirmacionPage,
});

function CheckoutConfirmacionPage() {
  const { token } = useSearch({ from: "/checkout/confirmacion" });
  const cart = useCart();
  const clearCartRef = useRef(cart.clear);
  clearCartRef.current = cart.clear;
  const clearedCartRef = useRef(false);
  const [order, setOrder] = useState<OrderStatusSummary | null>(null);
  const [lookupState, setLookupState] = useState<LookupState>("loading");

  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const maxAttempts = 5;

    async function fetchOrderStatus(): Promise<{
      state: Exclude<LookupState, "loading">;
      order: OrderStatusSummary | null;
    }> {
      if (!token) {
        return { state: "not_found", order: null };
      }

      // Única fuente de verdad: endpoint de servidor que consulta la base de datos
      // con credenciales privadas (nunca confiar en parámetros manipulables de URL)
      try {
        const res = await fetch(`/api/orders/status?token=${encodeURIComponent(token)}`, {
          cache: "no-store",
        });

        if (res.status === 400 || res.status === 404) {
          return { state: "not_found", order: null };
        }

        if (!res.ok) {
          return { state: "error", order: null };
        }

        const json = (await res.json()) as { order?: OrderStatusSummary };
        if (!json?.order || !json.order.payment_status) {
          return { state: "not_found", order: null };
        }

        return { state: "ready", order: json.order };
      } catch {
        return { state: "error", order: null };
      }
    }

    async function loadOrder() {
      if (!token) {
        setOrder(null);
        setLookupState("not_found");
        return;
      }

      const result = await fetchOrderStatus();
      if (cancelled) return;

      setOrder(result.order);
      setLookupState(result.state);

      if (result.state !== "ready" || !result.order) {
        return;
      }

      const data = result.order;

      // Solo limpiamos carrito e intento pendiente cuando el servidor confirma
      // desde base de datos que el pago fue aprobado ('pagado').
      if (data.payment_status === "pagado" && !clearedCartRef.current) {
        clearedCartRef.current = true;
        clearCartRef.current();
        try {
          sessionStorage.removeItem(PENDING_CHECKOUT_KEY);
        } catch {
          // Ignorar si sessionStorage no está disponible
        }
        return;
      }

      // Si fue cancelado/rechazado/reversado, borramos el intento pendiente para permitir
      // reintentar creando uno nuevo, pero CONSERVAMOS el carrito del comprador.
      if (
        data.payment_status === "cancelado" ||
        data.payment_status === "reembolsado" ||
        data.payment_status === "reversado" ||
        data.payment_status === "contracargo"
      ) {
        try {
          sessionStorage.removeItem(PENDING_CHECKOUT_KEY);
        } catch {
          // Ignorar si sessionStorage no está disponible
        }
        return;
      }

      // Si sigue pendiente en Nave, reconsultamos brevemente por si el webhook
      // termina de impactar segundos después de la redirección
      if (
        data.payment_status === "pendiente" &&
        data.payment_method === "nave" &&
        attempts < maxAttempts
      ) {
        attempts += 1;
        pollTimer = setTimeout(loadOrder, 2500);
      }
    }

    setLookupState("loading");
    loadOrder();
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [token]);

  const paymentStatus = lookupState === "ready" ? order?.payment_status : undefined;
  const isSuccess = paymentStatus === "pagado";
  const isRejectedOrCancelled =
    paymentStatus === "cancelado" ||
    paymentStatus === "reembolsado" ||
    paymentStatus === "reversado" ||
    paymentStatus === "contracargo";
  const isPending = lookupState === "ready" && paymentStatus === "pendiente";
  const shortOrderCode = token ? token.slice(0, 8).toUpperCase() : "";

  return (
    <div className="checkout-confirm-shell">
      {lookupState === "loading" ? (
        <div className="checkout-confirm-card">
          <p style={{ color: "var(--muted)", margin: 0 }}>Verificando estado real del pedido...</p>
        </div>
      ) : lookupState === "not_found" ? (
        <div className="checkout-confirm-card">
          <div style={{ fontSize: "48px", marginBottom: "14px" }}>🔎</div>
          <h1 style={{ fontSize: "24px", color: "var(--fg)", marginBottom: "12px", fontWeight: 700 }}>
            No encontramos ese pedido
          </h1>
          <p style={{ color: "var(--muted)", fontSize: "15px", marginBottom: "24px", lineHeight: 1.55 }}>
            El código de seguimiento no existe o es inválido. Si estabas realizando una compra, tu carrito sigue intacto para que puedas continuar.
          </p>
          <div className="checkout-confirm-actions">
            <Link to="/checkout" className="btn-primary" style={{ padding: "12px 22px" }}>
              Ir al checkout
            </Link>
            <a
              href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
                shortOrderCode
                  ? `Hola, no puedo ver el estado de mi pedido #${shortOrderCode}. ¿Me ayudan?`
                  : "Hola, tuve un inconveniente verificando mi pedido. ¿Me ayudan?"
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-wa-primary"
              style={{ padding: "12px 22px" }}
            >
              Consultar por WhatsApp
            </a>
          </div>
        </div>
      ) : lookupState === "error" ? (
        <div
          className="checkout-confirm-card"
          style={{ borderColor: "rgba(255, 192, 31, .4)" }}
        >
          <div style={{ fontSize: "48px", marginBottom: "14px" }}>⏳</div>
          <h1 style={{ fontSize: "24px", color: "var(--accent-2)", marginBottom: "12px", fontWeight: 700 }}>
            No pudimos verificar el estado ahora
          </h1>
          <p style={{ color: "var(--muted)", fontSize: "15px", marginBottom: "24px", lineHeight: 1.55 }}>
            Hubo un inconveniente temporal al consultar tu pedido. Podés recargar la página en unos segundos o escribirnos por WhatsApp.
          </p>
          <div className="checkout-confirm-actions">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-primary"
              style={{ padding: "12px 22px", cursor: "pointer" }}
            >
              Reintentar verificación
            </button>
            <a
              href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
                shortOrderCode
                  ? `¡Hola! Consulto por el estado de mi pedido #${shortOrderCode}`
                  : "¡Hola! Consulto por el estado de mi pedido"
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-wa-primary"
              style={{ padding: "12px 22px" }}
            >
              Consultar por WhatsApp
            </a>
          </div>
        </div>
      ) : isSuccess && order ? (
        <div
          className="checkout-confirm-card"
          style={{ borderColor: "rgba(37, 211, 102, .45)" }}
        >
          <div style={{ fontSize: "48px", marginBottom: "14px" }}>🎉</div>
          <h1 style={{ fontSize: "26px", color: "#4ade80", marginBottom: "12px", fontWeight: 700 }}>
            {order.payment_method === "nave" ? "¡Pago confirmado con Nave!" : "¡Pedido confirmado!"}
          </h1>
          <p style={{ color: "var(--muted)", fontSize: "16px", marginBottom: "20px", lineHeight: 1.55 }}>
            Muchas gracias por tu compra. Ya estamos preparando tu pedido.
          </p>
          {order.tracking_token && (
            <p style={{ fontSize: "14px", color: "var(--muted)", marginBottom: "20px" }}>
              Código de seguimiento:{" "}
              <strong style={{ color: "var(--fg)" }}>
                #{order.tracking_token.slice(0, 8).toUpperCase()}
              </strong>
            </p>
          )}
          <div
            style={{
              background: "var(--bg-3)",
              border: "1px solid var(--border)",
              borderRadius: "12px",
              padding: "16px",
              textAlign: "left",
              marginBottom: "24px",
              display: "grid",
              gap: "8px",
            }}
          >
            <p style={{ margin: 0 }}>
              <strong>Total pagado:</strong> {formatPrice(order.total)}
            </p>
            <p style={{ margin: 0 }}>
              <strong>Estado del envío:</strong> {order.shipping_status}
            </p>
          </div>
          <div className="checkout-confirm-actions">
            <a
              href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
                `¡Hola! Ya pagué con Nave el pedido #${shortOrderCode} por ${formatPrice(order.total)}. Quiero coordinar la entrega.`
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-wa-primary"
              style={{ padding: "12px 22px" }}
            >
              Coordinar entrega por WhatsApp
            </a>
            <Link to="/" className="btn-primary" style={{ padding: "12px 22px" }}>
              Volver a la tienda
            </Link>
          </div>
        </div>
      ) : isPending && order ? (
        <div
          className="checkout-confirm-card"
          style={{ borderColor: "rgba(255, 192, 31, .4)" }}
        >
          <div style={{ fontSize: "48px", marginBottom: "14px" }}>⏳</div>
          <h1 style={{ fontSize: "24px", color: "var(--accent-2)", marginBottom: "12px", fontWeight: 700 }}>
            Pago en proceso
          </h1>
          <p style={{ color: "var(--muted)", fontSize: "15px", marginBottom: "20px", lineHeight: 1.55 }}>
            Nave está procesando tu pago. En cuanto se confirme recibirás la notificación y tu pedido pasará a preparación.
          </p>
          {order.tracking_token && (
            <p style={{ fontSize: "14px", color: "var(--muted)", marginBottom: "10px" }}>
              Código de pedido:{" "}
              <strong style={{ color: "var(--fg)" }}>
                #{order.tracking_token.slice(0, 8).toUpperCase()}
              </strong>
            </p>
          )}
          {Number.isFinite(Number(order.total)) && Number(order.total) > 0 && (
            <p style={{ fontSize: "14px", color: "var(--muted)", marginBottom: "24px" }}>
              Importe del pedido:{" "}
              <strong style={{ color: "var(--fg)" }}>{formatPrice(order.total)}</strong>
            </p>
          )}
          <div className="checkout-confirm-actions">
            <Link to="/checkout" className="btn-ghost" style={{ padding: "12px 22px", justifyContent: "center" }}>
              Volver al checkout
            </Link>
            <a
              href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
                `¡Hola! Consulto por el estado de mi pedido #${order.tracking_token.slice(0, 8).toUpperCase()}`
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-wa-primary"
              style={{ padding: "12px 22px" }}
            >
              Consultar por WhatsApp
            </a>
          </div>
        </div>
      ) : isRejectedOrCancelled ? (
        <div
          className="checkout-confirm-card"
          style={{ borderColor: "rgba(255, 42, 42, .45)" }}
        >
          <div style={{ fontSize: "48px", marginBottom: "14px" }}>⚠️</div>
          <h1 style={{ fontSize: "24px", color: "var(--accent-glow)", marginBottom: "12px", fontWeight: 700 }}>
            No pudimos procesar el pago
          </h1>
          <p style={{ color: "var(--muted)", fontSize: "15px", marginBottom: "24px", lineHeight: 1.55 }}>
            El pago fue cancelado, rechazado o revertido por la entidad emisora. Tu carrito sigue guardado; podés intentar nuevamente o coordinar por WhatsApp.
          </p>
          <div className="checkout-confirm-actions">
            <Link to="/checkout" className="btn-primary" style={{ padding: "12px 22px" }}>
              Reintentar compra
            </Link>
            <a
              href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
                shortOrderCode
                  ? `Hola, tuve un problema al pagar con Nave en el pedido #${shortOrderCode}. ¿Podemos coordinar?`
                  : "Hola, tuve un problema al pagar con Nave. ¿Podemos coordinar?"
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-wa-primary"
              style={{ padding: "12px 22px" }}
            >
              Hablar con un asesor
            </a>
          </div>
        </div>
      ) : (
        <div
          className="checkout-confirm-card"
          style={{ borderColor: "rgba(255, 192, 31, .4)" }}
        >
          <div style={{ fontSize: "48px", marginBottom: "14px" }}>⏳</div>
          <h1 style={{ fontSize: "24px", color: "var(--accent-2)", marginBottom: "12px", fontWeight: 700 }}>
            No pudimos verificar el estado ahora
          </h1>
          <p style={{ color: "var(--muted)", fontSize: "15px", marginBottom: "24px", lineHeight: 1.55 }}>
            El estado del pedido todavía no pudo confirmarse. Tu carrito se conserva; podés recargar en unos segundos o consultarnos por WhatsApp.
          </p>
          <div className="checkout-confirm-actions">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-primary"
              style={{ padding: "12px 22px", cursor: "pointer" }}
            >
              Reintentar verificación
            </button>
            <a
              href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
                shortOrderCode
                  ? `¡Hola! Consulto por el estado de mi pedido #${shortOrderCode}`
                  : "¡Hola! Consulto por el estado de mi pedido"
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-wa-primary"
              style={{ padding: "12px 22px" }}
            >
              Consultar por WhatsApp
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
