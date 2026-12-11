/**
 * Test suite local para los webhooks de Nave.
 * Ejecutar con: npx tsx src/tests/nave-webhook.test.ts
 *
 * Prueba directamente la función handleNaveWebhookRequest
 * sin necesitar un servidor HTTP externo.
 */

import {
  handleNaveWebhookRequest,
  createNavePaymentRequest,
  getSupabaseAdmin,
  isAllowedPaymentCheckUrl,
} from "../services/nave.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRequest(
  method: string,
  body?: unknown,
  contentType = "application/json"
): Request {
  const init: RequestInit = {
    method,
    headers: { "Content-Type": contentType },
  };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request("https://hockeycuyo.com.ar/api/nave/webhook/sandbox", init);
}

async function runTest(
  name: string,
  fn: () => Promise<void>
): Promise<boolean> {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`  ❌ ${name}`);
    console.log(`     → ${msg}`);
    return false;
  }
}

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(msg);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

async function main() {
  let passed = 0;
  let failed = 0;

  const track = (ok: boolean) => (ok ? passed++ : failed++);

  console.log("\n🧪 Pruebas del Webhook de Nave\n");
  console.log("─".repeat(60));

  // ── Test 1: Método GET rechazado con 405 ──
  track(
    await runTest("GET devuelve 405 Method Not Allowed", async () => {
      const req = new Request(
        "https://hockeycuyo.com.ar/api/nave/webhook/sandbox",
        { method: "GET" }
      );
      const res = await handleNaveWebhookRequest(req, "sandbox");
      assert(res.status === 405, `Esperado 405, recibido ${res.status}`);
      const body = await res.json();
      assert(body.error !== undefined, "Debe tener campo error");
      assert(
        res.headers.get("Allow") === "POST",
        "Debe incluir header Allow: POST"
      );
    })
  );

  // ── Test 2: PUT rechazado con 405 ──
  track(
    await runTest("PUT devuelve 405 Method Not Allowed", async () => {
      const req = new Request(
        "https://hockeycuyo.com.ar/api/nave/webhook/sandbox",
        { method: "PUT" }
      );
      const res = await handleNaveWebhookRequest(req, "sandbox");
      assert(res.status === 405, `Esperado 405, recibido ${res.status}`);
    })
  );

  // ── Test 3: Content-Type incorrecto ──
  track(
    await runTest("Content-Type text/plain devuelve 400", async () => {
      const req = makeRequest("POST", "hello", "text/plain");
      const res = await handleNaveWebhookRequest(req, "sandbox");
      assert(res.status === 400, `Esperado 400, recibido ${res.status}`);
      const body = await res.json();
      assert(
        body.error?.includes("application/json"),
        "Debe indicar que se requiere application/json"
      );
    })
  );

  // ── Test 4: Body JSON inválido ──
  track(
    await runTest("Body JSON mal formado devuelve 400", async () => {
      const req = new Request(
        "https://hockeycuyo.com.ar/api/nave/webhook/sandbox",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{ invalid json",
        }
      );
      const res = await handleNaveWebhookRequest(req, "sandbox");
      assert(res.status === 400, `Esperado 400, recibido ${res.status}`);
    })
  );

  // ── Test 5: Body es un array (no objeto) ──
  track(
    await runTest("Body array devuelve 400", async () => {
      const req = makeRequest("POST", [1, 2, 3]);
      const res = await handleNaveWebhookRequest(req, "sandbox");
      assert(res.status === 400, `Esperado 400, recibido ${res.status}`);
    })
  );

  // ── Test 6: Payload sin payment_id / payment_check_url / external_payment_id ──
  track(
    await runTest("Payload sin payment_id, payment_check_url o external_payment_id devuelve 400", async () => {
      const resNoPid = await handleNaveWebhookRequest(
        makeRequest("POST", {
          external_payment_id: "ref_1",
          payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/p1",
        }),
        "sandbox"
      );
      assert(resNoPid.status === 400, `Esperado 400 sin payment_id, recibido ${resNoPid.status}`);

      const resNoUrl = await handleNaveWebhookRequest(
        makeRequest("POST", {
          payment_id: "p1",
          external_payment_id: "ref_1",
        }),
        "sandbox"
      );
      assert(resNoUrl.status === 400, `Esperado 400 sin payment_check_url, recibido ${resNoUrl.status}`);

      const resNoExt = await handleNaveWebhookRequest(
        makeRequest("POST", {
          payment_id: "p1",
          payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/p1",
        }),
        "sandbox"
      );
      assert(resNoExt.status === 400, `Esperado 400 sin external_payment_id, recibido ${resNoExt.status}`);
    })
  );

  // ── Test 7: Payload válido con los 3 campos pero sin credenciales configuradas ──
  track(
    await runTest(
      "Payload válido sin credenciales devuelve 500 controlado sin filtrar nombres de variables",
      async () => {
        const req = makeRequest("POST", {
          payment_id: "test_pay_123",
          external_payment_id: "ref_456",
          payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/test_pay_123",
        });
        const res = await handleNaveWebhookRequest(req, "sandbox");
        assert(res.status === 500, `Esperado 500, recibido ${res.status}`);
        const body = await res.json();
        assert(
          body.error?.includes("Configuración"),
          "Debe devolver mensaje controlado de configuración"
        );
        assert(
          body.detail === undefined && !JSON.stringify(body).includes("NAVE_SANDBOX"),
          "No debe filtrar detail ni nombres de variables internas en la respuesta HTTP"
        );
      }
    )
  );

  // ── Test 8: Separación Sandbox/Producción ──
  track(
    await runTest(
      "Producción usa variables NAVE_PROD aisladas de Sandbox y no filtra detalles internos",
      async () => {
        process.env.NAVE_SANDBOX_CLIENT_ID = "only_sandbox_id";
        process.env.NAVE_SANDBOX_CLIENT_SECRET = "only_sandbox_sec";
        process.env.NAVE_SANDBOX_AUDIENCE = "only_sandbox_aud";
        process.env.NAVE_SANDBOX_POS_ID = "only_sandbox_pos";
        try {
          const req = makeRequest("POST", {
            payment_id: "test_pay_789",
            external_payment_id: "ref_789",
            payment_check_url: "https://api.ranty.io/integrations/payments/test_pay_789",
          });
          const res = await handleNaveWebhookRequest(req, "production");
          assert(res.status === 500, `Esperado 500, recibido ${res.status}`);
          const body = await res.json();
          assert(
            body.error?.includes("Configuración"),
            `Debe devolver error controlado, recibido: ${JSON.stringify(body)}`
          );
          assert(
            body.detail === undefined && !JSON.stringify(body).includes("NAVE_PROD"),
            "No debe exponer NAVE_PROD ni detail al cliente"
          );
        } finally {
          delete process.env.NAVE_SANDBOX_CLIENT_ID;
          delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          delete process.env.NAVE_SANDBOX_AUDIENCE;
          delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 9: Manejo consistente ante llamadas repetidas sin credenciales ──
  track(
    await runTest(
      "Llamadas repetidas sin credenciales responden con el mismo error controlado",
      async () => {
        const req1 = makeRequest("POST", {
          payment_id: "dup_pay_001",
          external_payment_id: "ref_dup_001",
          payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/dup_pay_001",
        });
        const res1 = await handleNaveWebhookRequest(req1, "sandbox");

        const req2 = makeRequest("POST", {
          payment_id: "dup_pay_001",
          external_payment_id: "ref_dup_001",
          payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/dup_pay_001",
        });
        const res2 = await handleNaveWebhookRequest(req2, "sandbox");

        // Sin credenciales configuradas en el entorno local, ambas devuelven 500 controlado
        assert(
          res1.status === res2.status && res1.status === 500,
          `Ambas respuestas deben devolver 500 controlado: ${res1.status} vs ${res2.status}`
        );
      }
    )
  );

  // ── Test 10: Payload oficial de createNavePaymentRequest cumple especificaciones ──
  track(
    await runTest(
      "createNavePaymentRequest: transactions es array, unit_price, user_email, strings de 2 decimales, external_payment_id <= 36",
      async () => {
        const originalFetch = globalThis.fetch;
        let interceptedBody: any = null;

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const urlStr = String(input);
          if (urlStr.includes("auth0") || urlStr.includes("m2msPrivate")) {
            return new Response(
              JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("payment_requests")) {
            interceptedBody = JSON.parse(init?.body as string);
            return new Response(
              JSON.stringify({
                payment_request_id: "pr_123",
                checkout_url: "https://nave.example.com/checkout/123",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input, init);
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          await createNavePaymentRequest({
            external_payment_id: "12345678-1234-1234-1234-123456789012-extra-long",
            tracking_token: "tok_abc",
            amount: 15000,
            products: [
              { id: "p1", name: "Palo Hockey", quantity: 1, price: 15000 },
            ],
            buyer: {
              name: "Juan Perez",
              phone: "2615555555",
              email: "juan@example.com",
            },
          });

          assert(interceptedBody !== null, "Debe interceptar el body");

          // external_payment_id truncado a máx 36 chars
          assert(
            interceptedBody.external_payment_id.length <= 36,
            "external_payment_id debe tener máx 36 caracteres"
          );

          // transactions debe ser un ARRAY (documentación oficial de Nave)
          assert(
            Array.isArray(interceptedBody.transactions),
            `transactions debe ser un array, recibido: ${typeof interceptedBody.transactions}`
          );
          assert(
            interceptedBody.transactions.length >= 1,
            "transactions debe tener al menos un elemento"
          );

          const tx = interceptedBody.transactions[0];
          assert(
            tx.amount?.value === "15000.00",
            `Importe total debe tener 2 decimales string, recibido: ${tx.amount?.value}`
          );

          const prod = tx.products[0];
          assert(prod.name === "Palo Hockey", "Producto debe tener name");
          assert(
            prod.description !== undefined && prod.description.length > 0,
            "Producto debe tener description"
          );
          assert(prod.quantity === 1, "Producto debe tener quantity");
          assert(prod.unit_price !== undefined, "Producto debe tener unit_price");
          assert(
            prod.unit_price.currency === "ARS",
            "unit_price currency debe ser ARS"
          );
          assert(
            prod.unit_price.value === "15000.00",
            `unit_price value debe ser string con 2 decimales, recibido: ${prod.unit_price.value}`
          );
          assert(prod.price === undefined, "Producto NO debe tener campo price");
          assert(
            prod.id === undefined,
            "Producto NO debe incluir campo id (no documentado en Nave products)"
          );

          // buyer.user_email (no buyer.email)
          assert(
            interceptedBody.buyer.user_email === "juan@example.com",
            "buyer debe tener user_email"
          );
          assert(
            interceptedBody.buyer.email === undefined,
            "buyer NO debe tener campo email"
          );
        } finally {
          globalThis.fetch = originalFetch;
        }
      }
    )
  );

  // ── Test 11: Respuesta de Nave con campo `id` (identificador oficial documentado) ──
  track(
    await runTest(
      "createNavePaymentRequest: acepta campo `id` como identificador del payment request",
      async () => {
        const originalFetch = globalThis.fetch;

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const urlStr = String(input);
          if (urlStr.includes("auth0") || urlStr.includes("m2msPrivate")) {
            return new Response(
              JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("payment_requests")) {
            // Simulamos la respuesta con el campo `id` (documentado por Nave)
            // en lugar de `payment_request_id`
            return new Response(
              JSON.stringify({
                data: {
                  id: "pr_id_oficial_nave",
                  checkout_url: "https://nave.example.com/checkout/oficial",
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input, init);
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          const result = await createNavePaymentRequest({
            external_payment_id: "test-id-para-campo-id",
            tracking_token: "tok_id_test",
            amount: 5000,
            products: [{ name: "Producto Test", quantity: 1, price: 5000 }],
            buyer: { name: "Test User", phone: "2610000000", user_email: "test@example.com" },
          });

          assert(
            result.payment_request_id === "pr_id_oficial_nave",
            `payment_request_id debe ser el valor de data.id, recibido: ${result.payment_request_id}`
          );
          assert(
            result.checkout_url === "https://nave.example.com/checkout/oficial",
            `checkout_url incorrecto: ${result.checkout_url}`
          );
        } finally {
          globalThis.fetch = originalFetch;
        }
      }
    )
  );

  // ── Test 12: getSupabaseAdmin falla explícitamente sin SUPABASE_SERVICE_ROLE_KEY ──
  track(
    await runTest(
      "getSupabaseAdmin: falla explícitamente si falta SUPABASE_SERVICE_ROLE_KEY (no usa clave anónima)",
      async () => {
        const originalServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        const originalAnonKey = process.env.VITE_SUPABASE_ANON_KEY;
        const originalUrl = process.env.SUPABASE_URL;

        try {
          // Simular entorno donde existe la clave anónima pero NO la service role
          process.env.SUPABASE_URL = "https://test.supabase.co";
          process.env.SUPABASE_SERVICE_ROLE_KEY = "";
          process.env.VITE_SUPABASE_ANON_KEY = "anon_key_publica_que_no_debe_usarse";

          let errorThrown = false;
          let errorMessage = "";
          try {
            getSupabaseAdmin();
          } catch (err: unknown) {
            errorThrown = true;
            errorMessage = err instanceof Error ? err.message : String(err);
          }

          assert(errorThrown, "getSupabaseAdmin debe lanzar un error si falta SUPABASE_SERVICE_ROLE_KEY");
          assert(
            errorMessage.includes("SERVICE_ROLE_KEY"),
            `El error debe mencionar SUPABASE_SERVICE_ROLE_KEY, recibido: "${errorMessage}"`
          );
          assert(
            !errorMessage.includes("anon"),
            "El error no debe mencionar ni usar la clave anónima"
          );
        } finally {
          // Restaurar variables originales
          if (originalServiceKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceKey;
          else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
          if (originalAnonKey !== undefined) process.env.VITE_SUPABASE_ANON_KEY = originalAnonKey;
          else delete process.env.VITE_SUPABASE_ANON_KEY;
          if (originalUrl !== undefined) process.env.SUPABASE_URL = originalUrl;
          else delete process.env.SUPABASE_URL;
        }
      }
    )
  );

  // ── Test 13: Confirmación de pago solamente con APPROVED y rechazo/pendiente controlados ──
  track(
    await runTest(
      "Webhook: solo marca orden como 'pagado' cuando Nave devuelve estado APPROVED (PENDING no confirma)",
      async () => {
        const originalFetch = globalThis.fetch;
        const prevEnv = {
          id: process.env.NAVE_SANDBOX_CLIENT_ID,
          sec: process.env.NAVE_SANDBOX_CLIENT_SECRET,
          aud: process.env.NAVE_SANDBOX_AUDIENCE,
          pos: process.env.NAVE_SANDBOX_POS_ID,
        };

        let currentNaveStatus = "PENDING";
        const orderRow: Record<string, any> = {
          id: "11111111-1111-4111-8111-111111111111",
          payment_status: "pendiente",
          payment_method: "nave",
          payment_request_id: "pr_test_001",
          gateway_payment_id: null,
          gateway_metadata: null,
        };

        const mockSupabase: any = {
          from() {
            const filters: Record<string, any> = {};
            const builder: any = {
              select() { return builder; },
              eq(col: string, val: any) { filters[col] = val; return builder; },
              or(expr: string) { filters._or = expr; return builder; },
              async maybeSingle() {
                if (filters.gateway_payment_id && orderRow.gateway_payment_id === filters.gateway_payment_id) {
                  return { data: { ...orderRow }, error: null };
                }
                if (filters._or && filters._or.includes(orderRow.id)) {
                  return { data: { ...orderRow }, error: null };
                }
                return { data: null, error: null };
              },
              update(data: Record<string, any>) {
                return {
                  async eq(_col: string, id: string) {
                    if (id === orderRow.id) {
                      Object.assign(orderRow, data);
                    }
                    return { error: null };
                  },
                };
              },
            };
            return builder;
          },
        };

        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const urlStr = String(input);
          if (urlStr.includes("m2msPrivate")) {
            return new Response(
              JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("/payments/")) {
            return new Response(
              JSON.stringify({
                id: "pay_ok_100",
                external_payment_id: orderRow.id,
                status: { name: currentNaveStatus },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input);
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          // 1) Estado PENDING no debe confirmar la orden
          const resPending = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_ok_100",
              external_payment_id: orderRow.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_ok_100",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );
          assert(resPending.status === 200, "PENDING debe responder 200");
          assert(
            orderRow.payment_status === "pendiente",
            `Estado PENDING no puede marcar 'pagado', quedó: ${orderRow.payment_status}`
          );

          // 2) Estado APPROVED sí debe confirmar la orden
          currentNaveStatus = "APPROVED";
          const resApproved = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_ok_100",
              external_payment_id: orderRow.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_ok_100",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );
          assert(resApproved.status === 200, "APPROVED debe responder 200");
          assert(
            orderRow.payment_status === "pagado",
            `Estado APPROVED debe marcar 'pagado', quedó: ${orderRow.payment_status}`
          );
          assert(
            orderRow.gateway_payment_id === "pay_ok_100",
            "Debe guardar gateway_payment_id"
          );
        } finally {
          globalThis.fetch = originalFetch;
          if (prevEnv.id !== undefined) process.env.NAVE_SANDBOX_CLIENT_ID = prevEnv.id;
          else delete process.env.NAVE_SANDBOX_CLIENT_ID;
          if (prevEnv.sec !== undefined) process.env.NAVE_SANDBOX_CLIENT_SECRET = prevEnv.sec;
          else delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          if (prevEnv.aud !== undefined) process.env.NAVE_SANDBOX_AUDIENCE = prevEnv.aud;
          else delete process.env.NAVE_SANDBOX_AUDIENCE;
          if (prevEnv.pos !== undefined) process.env.NAVE_SANDBOX_POS_ID = prevEnv.pos;
          else delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 14: Webhook repetido (idempotencia) no vuelve a consultar Nave ni modifica orden pagada ──
  track(
    await runTest(
      "Webhook repetido: si la orden ya está 'pagado', responde 200 already_processed sin re-consultar Nave",
      async () => {
        const originalFetch = globalThis.fetch;
        let paymentLookupCalls = 0;
        let updateCalls = 0;

        const paidOrder = {
          id: "22222222-2222-4222-8222-222222222222",
          payment_status: "pagado",
          gateway_payment_id: "pay_dup_999",
        };

        const mockSupabase: any = {
          from() {
            const builder: any = {
              select() { return builder; },
              eq() { return builder; },
              async maybeSingle() {
                return { data: paidOrder, error: null };
              },
              update() {
                updateCalls += 1;
                return { eq: async () => ({ error: null }) };
              },
            };
            return builder;
          },
        };

        globalThis.fetch = (async () => {
          paymentLookupCalls += 1;
          return new Response("no debería llamarse", { status: 500 });
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          const res = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_dup_999",
              external_payment_id: paidOrder.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_dup_999",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );

          assert(res.status === 200, `Esperado 200, recibido ${res.status}`);
          const body = await res.json();
          assert(
            body.already_processed === true,
            "Debe informar already_processed: true"
          );
          assert(
            paymentLookupCalls === 0,
            `No debe consultar Nave de nuevo cuando ya está pagado (llamadas: ${paymentLookupCalls})`
          );
          assert(
            updateCalls === 0,
            "No debe sobreescribir la orden ya pagada"
          );
        } finally {
          globalThis.fetch = originalFetch;
          delete process.env.NAVE_SANDBOX_CLIENT_ID;
          delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          delete process.env.NAVE_SANDBOX_AUDIENCE;
          delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 15: Validación estricta de payment_check_url (anti-SSRF, ruta exacta, ID y entorno) ──
  track(
    await runTest(
      "isAllowedPaymentCheckUrl rechaza dominios falsos, HTTP, rutas inválidas, ID distinto y cruce sandbox/producción",
      async () => {
        assert(
          isAllowedPaymentCheckUrl("https://api-sandbox.ranty.io/integrations/payments/123", "sandbox", "123") === true,
          "Debe aceptar URL oficial sandbox con ID coincidente"
        );
        assert(
          isAllowedPaymentCheckUrl("https://api.ranty.io/integrations/payments/123", "production", "123") === true,
          "Debe aceptar URL oficial producción con ID coincidente"
        );
        assert(
          isAllowedPaymentCheckUrl("https://evilranty.io/integrations/payments/123", "production", "123") === false,
          "Debe rechazar dominio falso terminado en ranty.io"
        );
        assert(
          isAllowedPaymentCheckUrl("http://api.ranty.io/integrations/payments/123", "production", "123") === false,
          "Debe rechazar HTTP no cifrado"
        );
        assert(
          isAllowedPaymentCheckUrl("https://api-sandbox.ranty.io/integrations/payments/123", "production", "123") === false,
          "Debe rechazar URL de sandbox en webhook de producción"
        );
        assert(
          isAllowedPaymentCheckUrl("https://api-sandbox.ranty.io/integrations/payments/otro_id", "sandbox", "123") === false,
          "Debe rechazar URL cuyo identificador de ruta no coincide con payment_id"
        );
        assert(
          isAllowedPaymentCheckUrl("https://api-sandbox.ranty.io/otro/path/123", "sandbox", "123") === false,
          "Debe rechazar ruta distinta a /integrations/payments/{payment_id}"
        );
        assert(
          isAllowedPaymentCheckUrl("https://api-sandbox.ranty.io/integrations/payments/123?redirect=https://evil.com", "sandbox", "123") === false,
          "Debe rechazar query strings sospechosas"
        );
      }
    )
  );

  // ── Test 16: Webhook falso con referencia inconsistente o monto menor no marca 'pagado' ──
  track(
    await runTest(
      "Webhook rechaza con 400 si Nave devuelve external_payment_id de otra orden o monto insuficiente",
      async () => {
        const originalFetch = globalThis.fetch;
        const orderRow: Record<string, any> = {
          id: "44444444-4444-4444-8444-444444444444",
          total: 100000,
          payment_status: "pendiente",
          payment_method: "nave",
          payment_request_id: "pr_real_444",
          gateway_payment_id: null,
        };

        const mockSupabase: any = {
          from() {
            const filters: Record<string, any> = {};
            const builder: any = {
              select() { return builder; },
              eq(col: string, val: any) { filters[col] = val; return builder; },
              or(expr: string) { filters._or = expr; return builder; },
              async maybeSingle() {
                if (filters._or && filters._or.includes(orderRow.id)) {
                  return { data: { ...orderRow }, error: null };
                }
                return { data: null, error: null };
              },
              update(data: Record<string, any>) {
                return {
                  async eq(_col: string, id: string) {
                    if (id === orderRow.id) Object.assign(orderRow, data);
                    return { error: null };
                  },
                };
              },
            };
            return builder;
          },
        };

        let naveMockMode: "wrong_ref" | "low_amount" = "wrong_ref";
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const urlStr = String(input);
          if (urlStr.includes("m2msPrivate")) {
            return new Response(
              JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("/payments/")) {
            if (naveMockMode === "wrong_ref") {
              return new Response(
                JSON.stringify({
                  id: "pay_ajeno_1",
                  external_payment_id: "99999999-9999-4999-8999-999999999999",
                  status: { name: "APPROVED" },
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
              );
            }
            return new Response(
              JSON.stringify({
                id: "pay_parcial_2",
                external_payment_id: orderRow.id,
                amount: { currency: "ARS", value: "10.00" },
                status: { name: "APPROVED" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input);
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          // Caso 1: payment_id pertenece a otra orden según Nave
          const resWrongRef = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_ajeno_1",
              external_payment_id: orderRow.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_ajeno_1",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );
          assert(resWrongRef.status === 400, `Esperado 400 por ref ajena, recibido ${resWrongRef.status}`);
          assert(orderRow.payment_status === "pendiente", "No debe marcar 'pagado' ante ref ajena");

          // Caso 2: monto aprobado menor al total real de la orden
          naveMockMode = "low_amount";
          const resLowAmount = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_parcial_2",
              external_payment_id: orderRow.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_parcial_2",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );
          assert(resLowAmount.status === 400, `Esperado 400 por monto menor, recibido ${resLowAmount.status}`);
          assert(orderRow.payment_status === "pendiente", "No debe marcar 'pagado' si monto es menor");
        } finally {
          globalThis.fetch = originalFetch;
          delete process.env.NAVE_SANDBOX_CLIENT_ID;
          delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          delete process.env.NAVE_SANDBOX_AUDIENCE;
          delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 17: Pedido REJECTED pasa a 'cancelado' y luego no puede pasar a 'pagado' ──
  track(
    await runTest(
      "Webhook: REJECTED marca 'cancelado' y una notificación posterior APPROVED no sobreescribe 'cancelado' a 'pagado'",
      async () => {
        const originalFetch = globalThis.fetch;
        const orderRow: Record<string, any> = {
          id: "55555555-5555-4555-8555-555555555555",
          total: 25000,
          payment_status: "pendiente",
          payment_method: "nave",
          payment_request_id: "pr_cancel_555",
          gateway_payment_id: null,
        };

        const mockSupabase: any = {
          from() {
            const filters: Record<string, any> = {};
            const builder: any = {
              select() { return builder; },
              eq(col: string, val: any) { filters[col] = val; return builder; },
              or(expr: string) { filters._or = expr; return builder; },
              async maybeSingle() {
                if (filters.gateway_payment_id && orderRow.gateway_payment_id === filters.gateway_payment_id) {
                  return { data: { ...orderRow }, error: null };
                }
                if (filters._or && filters._or.includes(orderRow.id)) {
                  return { data: { ...orderRow }, error: null };
                }
                return { data: null, error: null };
              },
              update(data: Record<string, any>) {
                return {
                  async eq(_col: string, id: string) {
                    if (id === orderRow.id) Object.assign(orderRow, data);
                    return { error: null };
                  },
                };
              },
            };
            return builder;
          },
        };

        let naveStatus = "REJECTED";
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const urlStr = String(input);
          if (urlStr.includes("m2msPrivate")) {
            return new Response(
              JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("/payments/")) {
            return new Response(
              JSON.stringify({
                id: "pay_rej_555",
                external_payment_id: orderRow.id,
                payment_request_id: "pr_cancel_555",
                amount: { currency: "ARS", value: "25000.00" },
                status: { name: naveStatus },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input);
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          const resRej = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_rej_555",
              external_payment_id: orderRow.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_rej_555",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );
          assert(resRej.status === 200, `Esperado 200, recibido ${resRej.status}`);
          assert(orderRow.payment_status === "cancelado", `Debe marcar 'cancelado', quedó ${orderRow.payment_status}`);

          naveStatus = "APPROVED";
          const resAfter = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_rej_555",
              external_payment_id: orderRow.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_rej_555",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );
          assert(resAfter.status === 200, "Debe responder 200 controlado");
          assert(
            orderRow.payment_status === "cancelado",
            `Un pedido cancelado no puede pasar a 'pagado', quedó: ${orderRow.payment_status}`
          );
        } finally {
          globalThis.fetch = originalFetch;
          delete process.env.NAVE_SANDBOX_CLIENT_ID;
          delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          delete process.env.NAVE_SANDBOX_AUDIENCE;
          delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 18: Notificaciones concurrentes duplicadas del mismo payment_id se deduplican ──
  track(
    await runTest(
      "Webhook concurrente duplicado ejecuta una sola consulta a Nave y una sola actualización",
      async () => {
        const originalFetch = globalThis.fetch;
        let paymentLookupCalls = 0;
        let updateCalls = 0;

        const orderRow: Record<string, any> = {
          id: "66666666-6666-4666-8666-666666666666",
          total: 30000,
          payment_status: "pendiente",
          payment_method: "nave",
          payment_request_id: "pr_conc_666",
          gateway_payment_id: null,
        };

        const mockSupabase: any = {
          from() {
            const filters: Record<string, any> = {};
            const builder: any = {
              select() { return builder; },
              eq(col: string, val: any) { filters[col] = val; return builder; },
              or(expr: string) { filters._or = expr; return builder; },
              async maybeSingle() {
                if (filters._or && filters._or.includes(orderRow.id)) {
                  return { data: { ...orderRow }, error: null };
                }
                return { data: null, error: null };
              },
              update(data: Record<string, any>) {
                updateCalls += 1;
                return {
                  async eq(_col: string, id: string) {
                    if (id === orderRow.id) Object.assign(orderRow, data);
                    return { error: null };
                  },
                };
              },
            };
            return builder;
          },
        };

        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const urlStr = String(input);
          if (urlStr.includes("m2msPrivate")) {
            return new Response(
              JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("/payments/")) {
            paymentLookupCalls += 1;
            await new Promise((r) => setTimeout(r, 40));
            return new Response(
              JSON.stringify({
                id: "pay_conc_666",
                external_payment_id: orderRow.id,
                amount: { currency: "ARS", value: "30000.00" },
                status: { name: "APPROVED" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input);
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          const [r1, r2] = await Promise.all([
            handleNaveWebhookRequest(
              makeRequest("POST", {
                payment_id: "pay_conc_666",
                external_payment_id: orderRow.id,
                payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_conc_666",
              }),
              "sandbox",
              undefined,
              { supabaseAdmin: mockSupabase }
            ),
            handleNaveWebhookRequest(
              makeRequest("POST", {
                payment_id: "pay_conc_666",
                external_payment_id: orderRow.id,
                payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_conc_666",
              }),
              "sandbox",
              undefined,
              { supabaseAdmin: mockSupabase }
            ),
          ]);

          assert(r1.status === 200 && r2.status === 200, "Ambos deben responder 200");
          assert(paymentLookupCalls === 1, `Debe consultar Nave 1 vez, llamadas: ${paymentLookupCalls}`);
          assert(updateCalls === 1, `Debe actualizar DB 1 vez, updates: ${updateCalls}`);
          assert(orderRow.payment_status === "pagado", "La orden debe quedar pagada");
        } finally {
          globalThis.fetch = originalFetch;
          delete process.env.NAVE_SANDBOX_CLIENT_ID;
          delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          delete process.env.NAVE_SANDBOX_AUDIENCE;
          delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 19: Webhook rechaza payment_check_url maliciosa sin realizar fetch y rechaza payment_id incorrecto ──
  track(
    await runTest(
      "Webhook rechaza payment_check_url maliciosa sin fetch saliente y rechaza payment_id distinto devuelto por Nave",
      async () => {
        const originalFetch = globalThis.fetch;
        let outboundFetchCount = 0;

        const orderRow: Record<string, any> = {
          id: "77777777-7777-4777-8777-777777777777",
          total: 40000,
          payment_status: "pendiente",
          payment_method: "nave",
          payment_request_id: "pr_sec_777",
          gateway_payment_id: null,
        };

        const mockSupabase: any = {
          from() {
            const filters: Record<string, any> = {};
            const builder: any = {
              select() { return builder; },
              eq(col: string, val: any) { filters[col] = val; return builder; },
              or(expr: string) { filters._or = expr; return builder; },
              async maybeSingle() {
                if (filters._or && filters._or.includes(orderRow.id)) {
                  return { data: { ...orderRow }, error: null };
                }
                return { data: null, error: null };
              },
              update(data: Record<string, any>) {
                return {
                  async eq(_col: string, id: string) {
                    if (id === orderRow.id) Object.assign(orderRow, data);
                    return { error: null };
                  },
                };
              },
            };
            return builder;
          },
        };

        globalThis.fetch = (async (input: RequestInfo | URL) => {
          outboundFetchCount += 1;
          const urlStr = String(input);
          if (urlStr.includes("m2msPrivate")) {
            return new Response(
              JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("/payments/")) {
            return new Response(
              JSON.stringify({
                id: "pay_DISTINTO_al_del_webhook",
                external_payment_id: orderRow.id,
                amount: { currency: "ARS", value: "40000.00" },
                status: { name: "APPROVED" },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input);
        }) as typeof fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          const maliciousUrls = [
            "https://evil.example.com/integrations/payments/pay_sec_777",
            "http://api-sandbox.ranty.io/integrations/payments/pay_sec_777",
            "https://api.ranty.io/integrations/payments/pay_sec_777",
            "https://api-sandbox.ranty.io/integrations/payments/pay_OTRO",
          ];

          for (const badUrl of maliciousUrls) {
            const resBad = await handleNaveWebhookRequest(
              makeRequest("POST", {
                payment_id: "pay_sec_777",
                external_payment_id: orderRow.id,
                payment_check_url: badUrl,
              }),
              "sandbox",
              undefined,
              { supabaseAdmin: mockSupabase }
            );
            assert(resBad.status === 400, `URL maliciosa ${badUrl} debe dar 400, recibido ${resBad.status}`);
          }
          assert(
            outboundFetchCount === 0,
            `No debe realizar fetch externo ante URLs maliciosas (llamadas: ${outboundFetchCount})`
          );

          const resMismatchId = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_sec_777",
              external_payment_id: orderRow.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_sec_777",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: mockSupabase }
          );
          assert(resMismatchId.status === 400, `payment_id distinto en Nave debe dar 400, recibido ${resMismatchId.status}`);
          assert(orderRow.payment_status === "pendiente", "Orden debe seguir pendiente ante payment_id inconsistente");
        } finally {
          globalThis.fetch = originalFetch;
          delete process.env.NAVE_SANDBOX_CLIENT_ID;
          delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          delete process.env.NAVE_SANDBOX_AUDIENCE;
          delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 20: Estados CANCELLED, REFUNDED, PURCHASE_REVERSED, CHARGED_BACK y error de conexión Nave ──
  track(
    await runTest(
      "Webhook preserva CANCELLED, REFUNDED, PURCHASE_REVERSED, CHARGED_BACK sin marcar 'pagado' y maneja error de conexión Nave",
      async () => {
        const originalFetch = globalThis.fetch;

        try {
          process.env.NAVE_SANDBOX_CLIENT_ID = "mock_client";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "mock_secret";
          process.env.NAVE_SANDBOX_AUDIENCE = "mock_aud";
          process.env.NAVE_SANDBOX_POS_ID = "mock_pos";

          const expectedMap: Array<[string, string]> = [
            ["CANCELLED", "cancelado"],
            ["REFUNDED", "reembolsado"],
            ["PURCHASE_REVERSED", "reversado"],
            ["CHARGED_BACK", "contracargo"],
          ];

          for (let i = 0; i < expectedMap.length; i++) {
            const [naveStatus, expectedLocalStatus] = expectedMap[i];
            const orderRow: Record<string, any> = {
              id: `88888888-8888-4888-8888-88888888888${i}`,
              total: 15000,
              payment_status: "pendiente",
              payment_method: "nave",
              payment_request_id: `pr_state_${i}`,
              gateway_payment_id: null,
              gateway_metadata: null,
            };
            const mockSupabase: any = {
              from() {
                const filters: Record<string, any> = {};
                const builder: any = {
                  select() { return builder; },
                  eq(col: string, val: any) { filters[col] = val; return builder; },
                  or(expr: string) { filters._or = expr; return builder; },
                  async maybeSingle() {
                    if (filters._or && filters._or.includes(orderRow.id)) {
                      return { data: { ...orderRow }, error: null };
                    }
                    return { data: null, error: null };
                  },
                  update(data: Record<string, any>) {
                    return {
                      async eq(_col: string, id: string) {
                        if (id === orderRow.id) Object.assign(orderRow, data);
                        return { error: null };
                      },
                    };
                  },
                };
                return builder;
              },
            };

            const payId = `pay_state_${i}`;
            let returnedStatus = naveStatus;
            globalThis.fetch = (async (input: RequestInfo | URL) => {
              const urlStr = String(input);
              if (urlStr.includes("m2msPrivate")) {
                return new Response(
                  JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
                  { status: 200, headers: { "Content-Type": "application/json" } }
                );
              }
              return new Response(
                JSON.stringify({
                  id: payId,
                  external_payment_id: orderRow.id,
                  amount: { currency: "ARS", value: "15000.00" },
                  status: { name: returnedStatus },
                }),
                { status: 200, headers: { "Content-Type": "application/json" } }
              );
            }) as typeof fetch;

            const resState = await handleNaveWebhookRequest(
              makeRequest("POST", {
                payment_id: payId,
                external_payment_id: orderRow.id,
                payment_check_url: `https://api-sandbox.ranty.io/integrations/payments/${payId}`,
              }),
              "sandbox",
              undefined,
              { supabaseAdmin: mockSupabase }
            );
            assert(resState.status === 200, `${naveStatus} debe responder 200`);
            assert(
              orderRow.payment_status === expectedLocalStatus,
              `${naveStatus} debe guardar '${expectedLocalStatus}', quedó '${orderRow.payment_status}'`
            );
            assert(
              orderRow.gateway_metadata?.status?.name === naveStatus,
              `Debe preservar ${naveStatus} en gateway_metadata`
            );

            // Un webhook APPROVED posterior no puede revertir este estado terminal a 'pagado'
            returnedStatus = "APPROVED";
            await handleNaveWebhookRequest(
              makeRequest("POST", {
                payment_id: payId,
                external_payment_id: orderRow.id,
                payment_check_url: `https://api-sandbox.ranty.io/integrations/payments/${payId}`,
              }),
              "sandbox",
              undefined,
              { supabaseAdmin: mockSupabase }
            );
            assert(
              orderRow.payment_status === expectedLocalStatus,
              `${naveStatus} no puede convertirse luego en 'pagado'`
            );
          }

          // Caso error de conexión al consultar pago en Nave
          const errOrder: Record<string, any> = {
            id: "99999999-9999-4999-8999-999999999990",
            total: 10000,
            payment_status: "pendiente",
            payment_method: "nave",
            payment_request_id: "pr_neterr_1",
            gateway_payment_id: null,
          };
          const errSupabase: any = {
            from() {
              const filters: Record<string, any> = {};
              const builder: any = {
                select() { return builder; },
                eq(col: string, val: any) { filters[col] = val; return builder; },
                or(expr: string) { filters._or = expr; return builder; },
                async maybeSingle() {
                  if (filters._or && filters._or.includes(errOrder.id)) {
                    return { data: { ...errOrder }, error: null };
                  }
                  return { data: null, error: null };
                },
                update() {
                  return { async eq() { return { error: null }; } };
                },
              };
              return builder;
            },
          };
          globalThis.fetch = (async (input: RequestInfo | URL) => {
            const urlStr = String(input);
            if (urlStr.includes("m2msPrivate")) {
              return new Response(
                JSON.stringify({ access_token: "mock_token", expires_in: 3600 }),
                { status: 200, headers: { "Content-Type": "application/json" } }
              );
            }
            throw new Error("Simulated network failure to Nave");
          }) as typeof fetch;

          const resNetErr = await handleNaveWebhookRequest(
            makeRequest("POST", {
              payment_id: "pay_neterr_1",
              external_payment_id: errOrder.id,
              payment_check_url: "https://api-sandbox.ranty.io/integrations/payments/pay_neterr_1",
            }),
            "sandbox",
            undefined,
            { supabaseAdmin: errSupabase }
          );
          assert(resNetErr.status === 500, `Error de conexión Nave debe devolver 500, recibido ${resNetErr.status}`);
          const errBody = await resNetErr.json();
          assert(errBody.detail === undefined, "Error de conexión no debe filtrar detail");
          assert(errOrder.payment_status === "pendiente", "Orden debe permanecer pendiente ante error de red");
        } finally {
          globalThis.fetch = originalFetch;
          delete process.env.NAVE_SANDBOX_CLIENT_ID;
          delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          delete process.env.NAVE_SANDBOX_AUDIENCE;
          delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Resumen ──
  console.log("─".repeat(60));
  console.log(`\n📊 Resultado: ${passed} pasaron, ${failed} fallaron\n`);

  process.exit(failed > 0 ? 1 : 0);
}

main();
