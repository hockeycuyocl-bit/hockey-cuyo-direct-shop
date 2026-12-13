import assert from "node:assert/strict";
import { handleNaveWebhookRequest, reconcileNaveOrder } from "../services/nave.ts";

for (const k of ["CLIENT_ID", "CLIENT_SECRET", "AUDIENCE", "POS_ID"]) process.env["NAVE_PROD_" + k] = "fake";

const ID = "11111111-1111-1111-1111-111111111111";
let order: Record<string, any> = {};
let status = "APPROVED";
let lastPayment = "p1";

const db: any = {
  from() {
    const f: Record<string, unknown> = {};
    let upd: object | undefined;
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => ((f[c] = v), q),
      or: () => q,
      update: (u: object) => ((upd = u), q),
      maybeSingle: async () => ({
        data: !f.gateway_payment_id || order.gateway_payment_id === f.gateway_payment_id ? { ...order } : null,
      }),
      then: (resolve: (v: unknown) => void) => {
        if (upd) Object.assign(order, upd);
        resolve({ error: null });
      },
    };
    return q;
  },
};

globalThis.fetch = (async (input: unknown) => {
  const url = String(input);
  const body = url.includes("m2ms")
    ? { access_token: "t", expires_in: 3600 }
    : url.includes("/payment_requests/")
      ? { payment_attempts: { payments: [{ payment_id: lastPayment, status: "APPROVED" }] } }
      : { id: url.split("/").pop(), external_payment_id: ID, status: { name: status }, transactions: [{ amount: { value: "100.00" } }] };
  return new Response(JSON.stringify(body));
}) as typeof fetch;
console.log = () => {};
console.warn = () => {};

const reset = () =>
  (order = { id: ID, total: 100, payment_status: "pendiente", gateway_payment_id: null, payment_request_id: "pr1" });

async function send(paymentId: string, s: string, scheme = "https://") {
  status = s;
  const res = await handleNaveWebhookRequest(
    new Request("https://x/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payment_id: paymentId, external_payment_id: ID, payment_check_url: `${scheme}api.ranty.io/integrations/payments/${paymentId}` }),
    }),
    "production",
    undefined,
    { supabaseAdmin: db }
  );
  assert.equal(res.status, 200);
}

reset(); await send("a", "APPROVED", ""); assert.equal(order.payment_status, "pagado");
reset(); await send("b1", "REJECTED"); await send("b2", "APPROVED"); assert.equal(order.payment_status, "pagado");
await send("b3", "REFUNDED"); assert.equal(order.payment_status, "pagado", "otro pago no revierte el pedido");
await send("b2", "REFUNDED"); assert.equal(order.payment_status, "reembolsado");
reset(); lastPayment = "r1"; status = "APPROVED";
await reconcileNaveOrder({ id: ID, payment_request_id: "pr1" }, "production", { supabaseAdmin: db });
assert.equal(order.payment_status, "pagado", "se confirma aunque no llegue el aviso");
process.stdout.write("📊 Estados Nave: OK\n");
