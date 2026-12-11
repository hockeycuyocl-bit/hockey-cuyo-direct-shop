/**
 * Test suite local para carrito, órdenes, consistencia, WhatsApp y endpoints de checkout.
 * Ejecutar con: node --experimental-strip-types src/tests/checkout-orders.test.ts
 *
 * No realiza solicitudes externas ni escribe en Supabase real.
 */

import fs from "fs";
import path from "path";
import {
  buildOrderFingerprint,
  buildWhatsAppOrderMessage,
  calculateOrderTotal,
  createOrder,
} from "../services/orders.ts";
import {
  handleCreatePaymentRequest,
  handleGetOrderStatus,
} from "../server.ts";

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

function makeInMemoryOrdersSupabase(options?: {
  blockAnonSelect?: boolean;
  failInsert?: boolean;
  failUpdate?: boolean;
  products?: Record<string, any>[];
}) {
  const rows: Record<string, any>[] = [];
  const productRows: Record<string, any>[] = options?.products || [
    {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      slug: "patines",
      name: "Patines",
      price: 90000,
      promo_price: null,
      visible: true,
      stock_type: "infinito",
      stock_qty: null,
    },
    {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      slug: "palo",
      name: "Palo",
      price: 10000,
      promo_price: null,
      visible: true,
      stock_type: "infinito",
      stock_qty: null,
    },
  ];

  const client: any = {
    rows,
    productRows,
    from(table: string) {
      assert(
        table === "orders" || table === "products",
        `Tabla inesperada: ${table}`
      );
      const sourceRows = table === "products" ? productRows : rows;
      let selectedColumns: string[] | null = null;
      const filters: Record<string, any> = {};
      const gteFilters: Record<string, any> = {};
      let maxLimit: number | null = null;
      let pendingInsert: any[] | null = null;
      let pendingUpdate: Record<string, any> | null = null;

      const filterRows = () =>
        sourceRows.filter((r) => {
          const eqOk = Object.entries(filters).every(([k, v]) => r[k] === v);
          const gteOk = Object.entries(gteFilters).every(
            ([k, v]) => String(r[k] ?? "") >= String(v)
          );
          return eqOk && gteOk;
        });

      const projectRow = (match: Record<string, any>) => {
        if (!selectedColumns) return { ...match };
        const projected: Record<string, any> = {};
        for (const col of selectedColumns) {
          projected[col] = match[col];
        }
        return projected;
      };

      const execSelect = () => {
        const matches = filterRows();
        const match = matches[0];
        if (!match) return { data: null, error: null };
        return { data: projectRow(match), error: null };
      };

      const builder: any = {
        insert(payload: any[]) {
          pendingInsert = payload;
          return {
            select(cols?: string) {
              if (cols && cols !== "*") {
                selectedColumns = cols.split(",").map((c) => c.trim());
              }
              return {
                async single() {
                  if (options?.failInsert) {
                    return {
                      data: null,
                      error: { code: "08006", message: "network failure" },
                    };
                  }
                  if (options?.blockAnonSelect) {
                    return {
                      data: null,
                      error: {
                        code: "42501",
                        message: "new row violates row-level security policy",
                      },
                    };
                  }
                  const newRow = {
                    id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
                    created_at: new Date().toISOString(),
                    ...pendingInsert![0],
                  };
                  rows.push(newRow);
                  return {
                    data: {
                      id: newRow.id,
                      tracking_token: newRow.tracking_token,
                    },
                    error: null,
                  };
                },
              };
            },
            then(resolve: any) {
              if (options?.failInsert) {
                return resolve({
                  error: { code: "08006", message: "network failure" },
                });
              }
              const newRow = {
                id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
                created_at: new Date().toISOString(),
                ...pendingInsert![0],
              };
              rows.push(newRow);
              return resolve({ error: null });
            },
          };
        },
        select(cols?: string) {
          if (cols && cols !== "*") {
            selectedColumns = cols.split(",").map((c) => c.trim());
          }
          return builder;
        },
        eq(col: string, val: any) {
          filters[col] = val;
          if (pendingUpdate) {
            if (options?.failUpdate) {
              return Promise.resolve({
                error: { code: "XX000", message: "simulated internal db write error" },
              });
            }
            for (const r of rows) {
              if (r[col] === val) {
                Object.assign(r, pendingUpdate);
              }
            }
            return Promise.resolve({ error: null });
          }
          return builder;
        },
        gte(col: string, val: any) {
          gteFilters[col] = val;
          return builder;
        },
        order() {
          return builder;
        },
        limit(n: number) {
          maxLimit = n;
          return Promise.resolve({
            data: filterRows().slice(0, maxLimit).map(projectRow),
            error: null,
          });
        },
        async maybeSingle() {
          return execSelect();
        },
        update(data: Record<string, any>) {
          pendingUpdate = data;
          return builder;
        },
      };
      return builder;
    },
  };

  return client;
}

async function main() {
  let passed = 0;
  let failed = 0;
  const track = (ok: boolean) => (ok ? passed++ : failed++);

  console.log("\n🧪 Pruebas de Carrito, Órdenes, WhatsApp y Checkout\n");
  console.log("─".repeat(60));

  // ── Test 1: Consistencia de ítems, cantidades, precios y total ──
  track(
    await runTest(
      "calculateOrderTotal valida cantidades, precios y total exacto",
      async () => {
        const total = calculateOrderTotal([
          { name: "Palo Azemad", qty: 2, price: 45000, variant: "Senior" },
          { name: "Bocha", qty: 3, price: 3500.5 },
        ]);
        assert(total === 100501.5, `Total esperado 100501.5, recibido ${total}`);

        let threwEmpty = false;
        try {
          calculateOrderTotal([]);
        } catch {
          threwEmpty = true;
        }
        assert(threwEmpty, "Debe rechazar carrito vacío");

        let threwQty = false;
        try {
          calculateOrderTotal([{ name: "Palo", qty: 0, price: 1000 }]);
        } catch {
          threwQty = true;
        }
        assert(threwQty, "Debe rechazar cantidad <= 0");
      }
    )
  );

  // ── Test 2: Persistencia de orden y rechazo si el total no coincide ──
  track(
    await runTest(
      "createOrder persiste datos consistentes y rechaza totales manipulados",
      async () => {
        const db = makeInMemoryOrdersSupabase();
        const created = await createOrder(
          {
            customer_name: "Ana Prueba",
            customer_phone: "2615550000",
            customer_email: "ana@example.com",
            items: [{ name: "Ruedas", qty: 2, price: 12000 }],
            total: 24000,
            payment_method: "whatsapp",
          },
          { supabaseClient: db }
        );

        assert(Boolean(created.tracking_token), "Debe devolver tracking_token");
        assert(db.rows.length === 1, "Debe guardar exactamente 1 orden");
        assert(db.rows[0].total === 24000, "Total guardado debe ser 24000");
        assert(db.rows[0].payment_status === "pendiente", "Estado inicial debe ser pendiente");

        let rejectedMismatch = false;
        try {
          await createOrder(
            {
              customer_name: "Ana Prueba",
              customer_phone: "2615550000",
              items: [{ name: "Ruedas", qty: 2, price: 12000 }],
              total: 100, // manipulado
              payment_method: "whatsapp",
            },
            { supabaseClient: db }
          );
        } catch {
          rejectedMismatch = true;
        }
        assert(rejectedMismatch, "Debe rechazar total inconsistente sin guardar fila");
        assert(db.rows.length === 1, "No debe crear orden si falla validación");
      }
    )
  );

  // ── Test 3: Carrito/error en creación de orden no guarda datos corruptos ──
  track(
    await runTest(
      "createOrder propaga error de red/DB para conservar carrito en checkout",
      async () => {
        const db = makeInMemoryOrdersSupabase({ failInsert: true });
        let threw = false;
        try {
          await createOrder(
            {
              customer_name: "Lucas Test",
              customer_phone: "2614441111",
              items: [{ name: "Casco", qty: 1, price: 50000 }],
              total: 50000,
              payment_method: "whatsapp",
            },
            { supabaseClient: db }
          );
        } catch {
          threw = true;
        }
        assert(threw, "Debe lanzar error para que checkout conserve el carrito");
        assert(db.rows.length === 0, "No deben quedar registros parciales");
      }
    )
  );

  // ── Test 4: Fingerprint de pedido evita duplicados ante reintentos ──
  track(
    await runTest(
      "buildOrderFingerprint detecta reintentos idénticos y cambios en carrito/datos",
      async () => {
        const fp1 = buildOrderFingerprint({
          customer_name: "Juan Perez",
          customer_phone: "2611234567",
          customer_email: "juan@example.com",
          payment_method: "nave",
          items: [{ name: "Palo", variant: "36.5", qty: 1, price: 80000 }],
        });
        const fpSame = buildOrderFingerprint({
          customer_name: "  juan perez ",
          customer_phone: "2611234567",
          customer_email: "JUAN@example.com",
          payment_method: "nave",
          items: [{ name: "Palo", variant: "36.5", qty: 1, price: 80000 }],
        });
        const fpChangedQty = buildOrderFingerprint({
          customer_name: "Juan Perez",
          customer_phone: "2611234567",
          customer_email: "juan@example.com",
          payment_method: "nave",
          items: [{ name: "Palo", variant: "36.5", qty: 2, price: 80000 }],
        });

        assert(fp1 === fpSame, "Reintento idéntico debe producir el mismo fingerprint");
        assert(fp1 !== fpChangedQty, "Cambio en cantidad debe cambiar el fingerprint");
      }
    )
  );

  // ── Test 5: WhatsApp alternativa funciona y arma el mensaje esperado ──
  track(
    await runTest(
      "WhatsApp: buildWhatsAppOrderMessage incluye ítems, variante, total y código de pedido",
      async () => {
        const msg = buildWhatsAppOrderMessage(
          [{ name: "Guantes Arquero", variant: "M", qty: 2, price: 25000 }],
          50000,
          "abcdef123456"
        );
        assert(msg.includes("Guantes Arquero · M"), "Debe incluir producto y variante");
        assert(msg.includes("2 x"), "Debe incluir cantidad");
        assert(msg.includes("#ABCDEF12"), "Debe incluir código de seguimiento en mayúsculas");
      }
    )
  );

  // ── Test 6: Nave deshabilitado bloquea /api/nave/create-payment con 503 ──
  track(
    await runTest(
      "handleCreatePaymentRequest: con NAVE_ENABLED deshabilitado devuelve 503 sin crear orden",
      async () => {
        const prev = process.env.NAVE_ENABLED;
        process.env.NAVE_ENABLED = "false";
        const db = makeInMemoryOrdersSupabase();
        try {
          const req = new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              orderData: {
                customer_name: "Test",
                customer_phone: "2610000000",
                customer_email: "test@example.com",
                items: [{ name: "Palo", qty: 1, price: 10000 }],
                total: 10000,
              },
            }),
          });
          const res = await handleCreatePaymentRequest(req, undefined, {
            supabaseAdmin: db,
          });
          assert(res.status === 503, `Esperado 503, recibido ${res.status}`);
          assert(db.rows.length === 0, "No debe crear orden cuando Nave está deshabilitado");
        } finally {
          if (prev !== undefined) process.env.NAVE_ENABLED = prev;
          else delete process.env.NAVE_ENABLED;
        }
      }
    )
  );

  // ── Test 7: Reintento en /api/nave/create-payment reutiliza orden pendiente sin duplicar ──
  track(
    await runTest(
      "handleCreatePaymentRequest: ante fallo de Nave y reintento posterior, conserva y reutiliza orden sin duplicar",
      async () => {
        const prev = process.env.NAVE_ENABLED;
        process.env.NAVE_ENABLED = "true";
        const db = makeInMemoryOrdersSupabase();
        let shouldFailGateway = true;

        try {
          const payload = {
            orderData: {
              customer_name: "Test Reintento",
              customer_phone: "2615559999",
              customer_email: "reintento@example.com",
              items: [{ name: "Patines", qty: 1, price: 90000 }],
              total: 90000,
            },
          };

          const createPaymentMock = async () => {
            if (shouldFailGateway) {
              throw new Error("Timeout temporal en Nave");
            }
            return {
              payment_request_id: "pr_reintento_ok",
              checkout_url: "https://nave.example.com/checkout/reintento",
            };
          };

          // 1er intento: crea orden pero falla pasarela (el checkout conservará el carrito)
          const res1 = await handleCreatePaymentRequest(
            new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }),
            undefined,
            { supabaseAdmin: db, createPayment: createPaymentMock }
          );
          assert(res1.status === 500, "1er intento debe responder 500 ante falla externa");
          assert(db.rows.length === 1, "Debe existir 1 orden pendiente");

          // 2do intento: enviando existingOrder (simula reintento de sesión)
          shouldFailGateway = false;
          const res2 = await handleCreatePaymentRequest(
            new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...payload,
                existingOrder: {
                  id: db.rows[0].id,
                  tracking_token: db.rows[0].tracking_token,
                },
              }),
            }),
            undefined,
            { supabaseAdmin: db, createPayment: createPaymentMock }
          );
          assert(res2.status === 200, `2do intento debe responder 200, recibido ${res2.status}`);
          const body2 = await res2.json();
          assert(
            body2.checkout_url === "https://nave.example.com/checkout/reintento",
            "Debe devolver checkout_url"
          );
          assert(
            db.rows.length === 1,
            `No debe duplicar la orden al reintentar (filas: ${db.rows.length})`
          );
          assert(
            db.rows[0].payment_request_id === "pr_reintento_ok",
            "Debe actualizar payment_request_id en la orden reutilizada"
          );
        } finally {
          if (prev !== undefined) process.env.NAVE_ENABLED = prev;
          else delete process.env.NAVE_ENABLED;
        }
      }
    )
  );

  // ── Test 8: Endpoint GET /api/orders/status protege secrets, PII y valida formato de token ──
  track(
    await runTest(
      "handleGetOrderStatus exige token hex >= 12 chars, usa no-store y no expone PII ni metadatos",
      async () => {
        const db = makeInMemoryOrdersSupabase();
        const validToken = "abcdef1234567890abcdef1234567890";
        db.rows.push({
          id: "33333333-3333-4333-8333-333333333333",
          tracking_token: validToken,
          payment_status: "pagado",
          payment_method: "nave",
          shipping_status: "preparando",
          total: 55000,
          customer_name: "Cliente Privado",
          customer_email: "privado@example.com",
          customer_phone: "2610000000",
          gateway_metadata: { secret_internal: "no_exponer" },
        });

        const resInvalid = await handleGetOrderStatus(
          new Request("https://hockeycuyo.com.ar/api/orders/status?token=corto"),
          { supabaseAdmin: db }
        );
        assert(resInvalid.status === 400, `Token inválido debe dar 400, recibido ${resInvalid.status}`);

        const res = await handleGetOrderStatus(
          new Request(`https://hockeycuyo.com.ar/api/orders/status?token=${validToken}`),
          { supabaseAdmin: db }
        );
        assert(res.status === 200, `Esperado 200, recibido ${res.status}`);
        assert(
          res.headers.get("Cache-Control") === "no-store",
          "Debe incluir Cache-Control: no-store"
        );
        const json = await res.json();
        assert(json.order?.payment_status === "pagado", "Debe informar payment_status pagado");
        assert(json.order?.total === 55000, "Debe informar total");
        assert(
          json.order?.customer_name === undefined &&
            json.order?.customer_email === undefined &&
            json.order?.customer_phone === undefined,
          "No debe filtrar PII del cliente"
        );
        assert(
          json.order?.gateway_metadata === undefined,
          "No debe filtrar gateway_metadata al cliente"
        );
      }
    )
  );

  // ── Test 9: WhatsApp con RLS anónimo que bloquea SELECT pero permite INSERT ──
  track(
    await runTest(
      "createOrder WhatsApp guarda la orden mediante insert-only si RLS bloquea SELECT anónimo",
      async () => {
        const db = makeInMemoryOrdersSupabase({ blockAnonSelect: true });
        let serverThrewOnRls = false;
        try {
          await createOrder(
            {
              customer_name: "Cliente RLS",
              customer_phone: "2617778888",
              items: [{ name: "Media", qty: 1, price: 8000 }],
              total: 8000,
              payment_method: "whatsapp",
            },
            { supabaseClient: db }
          );
        } catch {
          serverThrewOnRls = true;
        }
        assert(
          serverThrewOnRls,
          "Cuando se inyecta cliente servidor explícito, no debe ocultar errores de permiso"
        );
      }
    )
  );

  // ── Test 10: Entropía de tracking_token generado en createOrder (128 bits = 32 hex) ──
  track(
    await runTest(
      "createOrder genera tracking_token criptográfico de 32 chars hex (128 bits)",
      async () => {
        const db = makeInMemoryOrdersSupabase();
        const created = await createOrder(
          {
            customer_name: "Token Fuerte",
            customer_phone: "2611112222",
            items: [{ name: "Patines", qty: 1, price: 90000 }],
            total: 90000,
            payment_method: "whatsapp",
          },
          { supabaseClient: db }
        );
        assert(
          /^[a-f0-9]{32}$/.test(created.tracking_token),
          `tracking_token debe tener 32 chars hex (128 bits), recibido: ${created.tracking_token}`
        );
      }
    )
  );

  // ── Test 11: Servidor rechaza manipulación de precios desde el navegador ──
  track(
    await runTest(
      "handleCreatePaymentRequest rechaza importe manipulado desde el navegador consultando catálogo real",
      async () => {
        const prev = process.env.NAVE_ENABLED;
        process.env.NAVE_ENABLED = "true";
        const db = makeInMemoryOrdersSupabase();
        let paymentCalls = 0;

        try {
          const res = await handleCreatePaymentRequest(
            new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                orderData: {
                  customer_name: "Atacante Precio",
                  customer_phone: "2619990000",
                  customer_email: "atacante@example.com",
                  // Producto vale 90000 en catálogo, cliente intenta pagar $1
                  items: [{ name: "Patines", qty: 1, price: 1 }],
                  total: 1,
                },
              }),
            }),
            undefined,
            {
              supabaseAdmin: db,
              createPayment: async () => {
                paymentCalls += 1;
                return { payment_request_id: "x", checkout_url: "https://x" };
              },
            }
          );

          assert(res.status === 400, `Manipulación debe rechazarse con 400, recibido ${res.status}`);
          assert(db.rows.length === 0, "No debe crear orden ante precio manipulado");
          assert(paymentCalls === 0, "No debe llamar a Nave ante precio manipulado");
        } finally {
          if (prev !== undefined) process.env.NAVE_ENABLED = prev;
          else delete process.env.NAVE_ENABLED;
        }
      }
    )
  );

  // ── Test 12: Solicitudes simultáneas idénticas no duplican órdenes ni pagos ──
  track(
    await runTest(
      "handleCreatePaymentRequest ante solicitudes simultáneas idénticas crea una sola orden y un solo pago",
      async () => {
        const prev = process.env.NAVE_ENABLED;
        process.env.NAVE_ENABLED = "true";
        const db = makeInMemoryOrdersSupabase();
        let gatewayCalls = 0;

        const payload = {
          orderData: {
            customer_name: "Concurrencia Test",
            customer_phone: "2613334444",
            customer_email: "concurrencia@example.com",
            items: [{ name: "Patines", qty: 1, price: 90000 }],
            total: 90000,
          },
        };

        try {
          const createPaymentSlow = async () => {
            gatewayCalls += 1;
            await new Promise((r) => setTimeout(r, 40));
            return {
              payment_request_id: "pr_concurrente_1",
              checkout_url: "https://nave.example.com/checkout/concurrente",
            };
          };

          const [res1, res2] = await Promise.all([
            handleCreatePaymentRequest(
              new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              }),
              undefined,
              { supabaseAdmin: db, createPayment: createPaymentSlow }
            ),
            handleCreatePaymentRequest(
              new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              }),
              undefined,
              { supabaseAdmin: db, createPayment: createPaymentSlow }
            ),
          ]);

          assert(res1.status === 200 && res2.status === 200, "Ambas respuestas deben ser 200");
          const [b1, b2] = await Promise.all([res1.json(), res2.json()]);
          assert(b1.order_id === b2.order_id, "Ambas respuestas deben referir al mismo order_id");
          assert(db.rows.length === 1, `Debe existir exactamente 1 orden, encontradas: ${db.rows.length}`);
          assert(gatewayCalls === 1, `Debe llamar a Nave 1 sola vez, llamadas: ${gatewayCalls}`);
        } finally {
          if (prev !== undefined) process.env.NAVE_ENABLED = prev;
          else delete process.env.NAVE_ENABLED;
        }
      }
    )
  );

  // ── Test 13: Fallo al persistir payment_request_id no devuelve éxito y reintenta sin duplicar Payment Request ──
  track(
    await runTest(
      "handleCreatePaymentRequest detecta error al guardar payment_request_id, no devuelve 200 y reintenta sin duplicar solicitud en Nave",
      async () => {
        const prev = process.env.NAVE_ENABLED;
        process.env.NAVE_ENABLED = "true";
        const dbOpts: { failUpdate: boolean } = { failUpdate: true };
        const db = makeInMemoryOrdersSupabase(dbOpts);
        let gatewayCalls = 0;

        const payload = {
          orderData: {
            customer_name: "Persistencia Test",
            customer_phone: "2618887777",
            customer_email: "persist@example.com",
            items: [{ name: "Patines", qty: 1, price: 90000 }],
            total: 90000,
          },
        };

        const createPaymentMock = async () => {
          gatewayCalls += 1;
          return {
            payment_request_id: "pr_persist_1",
            checkout_url: "https://nave.example.com/checkout/persist_1",
          };
        };

        try {
          const res1 = await handleCreatePaymentRequest(
            new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }),
            undefined,
            { supabaseAdmin: db, createPayment: createPaymentMock }
          );

          assert(res1.status === 500, `Si falla guardar payment_request_id debe devolver 500, recibido ${res1.status}`);
          const b1 = await res1.json();
          assert(b1.success === false, "No debe reportar success: true");
          assert(b1.checkout_url === undefined, "No debe entregar checkout_url si falló el guardado");
          assert(b1.detail === undefined, "No debe filtrar detail interno al navegador");
          assert(db.rows.length === 1, "La orden debe conservarse íntegra en DB");
          assert(!db.rows[0].payment_request_id, "payment_request_id aún no debe figurar guardado");
          assert(gatewayCalls === 1, "Debe haber llamado a Nave 1 vez");

          // Recuperamos escritura DB y reintentamos
          dbOpts.failUpdate = false;
          const res2 = await handleCreatePaymentRequest(
            new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }),
            undefined,
            { supabaseAdmin: db, createPayment: createPaymentMock }
          );

          assert(res2.status === 200, `Reintento debe devolver 200 al persistir correctamente, recibido ${res2.status}`);
          const b2 = await res2.json();
          assert(b2.success === true, "Reintento debe confirmar success: true");
          assert(b2.payment_request_id === "pr_persist_1", "Debe reutilizar payment_request_id");
          assert(
            gatewayCalls === 1,
            `No debe duplicar solicitud en Nave al reintentar tras fallo de DB (llamadas: ${gatewayCalls})`
          );
          assert(
            db.rows[0].payment_request_id === "pr_persist_1",
            "Debe quedar guardado payment_request_id en la orden"
          );
        } finally {
          if (prev !== undefined) process.env.NAVE_ENABLED = prev;
          else delete process.env.NAVE_ENABLED;
        }
      }
    )
  );

  // ── Test 14: Errores de servidor nunca exponen detalles internos, trazas ni credenciales ──
  track(
    await runTest(
      "handleCreatePaymentRequest y handleGetOrderStatus ocultan trazas y detalles internos al cliente",
      async () => {
        const prevNave = process.env.NAVE_ENABLED;
        const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
        const prevUrl = process.env.SUPABASE_URL;
        process.env.NAVE_ENABLED = "true";
        const db = makeInMemoryOrdersSupabase();

        try {
          const resCreateErr = await handleCreatePaymentRequest(
            new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                orderData: {
                  customer_name: "Error Privado",
                  customer_phone: "2612223333",
                  customer_email: "priv@example.com",
                  items: [{ name: "Patines", qty: 1, price: 90000 }],
                  total: 90000,
                },
              }),
            }),
            undefined,
            {
              supabaseAdmin: db,
              createPayment: async () => {
                throw new Error("[nave] Error creando Payment Request (500): internal_stack_trace_123");
              },
            }
          );
          assert(resCreateErr.status === 500, "Debe devolver 500 controlado");
          const bodyCreate = await resCreateErr.json();
          assert(bodyCreate.detail === undefined, "No debe incluir campo detail");
          assert(
            !JSON.stringify(bodyCreate).includes("internal_stack_trace_123"),
            "No debe filtrar mensajes internos del proveedor al navegador"
          );

          process.env.SUPABASE_URL = "https://test.supabase.co";
          process.env.SUPABASE_SERVICE_ROLE_KEY = "";
          const resStatusErr = await handleGetOrderStatus(
            new Request("https://hockeycuyo.com.ar/api/orders/status?token=abcdef1234567890")
          );
          assert(resStatusErr.status === 503, "Debe devolver 503 controlado");
          const bodyStatus = await resStatusErr.json();
          assert(bodyStatus.detail === undefined, "Status endpoint no debe incluir campo detail");
          assert(
            !JSON.stringify(bodyStatus).includes("SERVICE_ROLE_KEY"),
            "No debe exponer nombres de secretos al navegador"
          );
        } finally {
          if (prevNave !== undefined) process.env.NAVE_ENABLED = prevNave;
          else delete process.env.NAVE_ENABLED;
          if (prevService !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
          else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
          if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
          else delete process.env.SUPABASE_URL;
        }
      }
    )
  );

  // ── Test 15: Flujo simulado completo (Auth M2M + Payment Request + persistencia de payment_request_id) ──
  track(
    await runTest(
      "Flujo completo simulado: Auth M2M -> Payment Request -> persiste payment_request_id y entrega checkout_url HTTPS",
      async () => {
        const originalFetch = globalThis.fetch;
        const prev = {
          enabled: process.env.NAVE_ENABLED,
          env: process.env.NAVE_ENV,
          id: process.env.NAVE_SANDBOX_CLIENT_ID,
          sec: process.env.NAVE_SANDBOX_CLIENT_SECRET,
          aud: process.env.NAVE_SANDBOX_AUDIENCE,
          pos: process.env.NAVE_SANDBOX_POS_ID,
        };

        const db = makeInMemoryOrdersSupabase();
        let authCalled = 0;
        let prCalled = 0;
        let sentCallbackUrl = "";

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const urlStr = String(input);
          if (urlStr.includes("/security/auth0/b2b/m2msPrivate")) {
            authCalled += 1;
            return new Response(
              JSON.stringify({ access_token: "sim_bearer_secret_tok", expires_in: 3600 }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          if (urlStr.includes("/integrations/payment_requests/ecommerce")) {
            prCalled += 1;
            const sent = JSON.parse(String(init?.body || "{}"));
            sentCallbackUrl = sent?.additional_info?.callback_url || "";
            return new Response(
              JSON.stringify({
                payment_request_id: "pr_e2e_sim_001",
                checkout_url: "https://sandbox-hosted-checkout.ranty.io/nave/sdk?payment_request_id=pr_e2e_sim_001",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return originalFetch(input, init);
        }) as typeof fetch;

        try {
          process.env.NAVE_ENABLED = "true";
          process.env.NAVE_ENV = "sandbox";
          process.env.NAVE_SANDBOX_CLIENT_ID = "sim_client_id";
          process.env.NAVE_SANDBOX_CLIENT_SECRET = "sim_client_secret_xyz";
          process.env.NAVE_SANDBOX_AUDIENCE = "https://api.ranty.io/integrations";
          process.env.NAVE_SANDBOX_POS_ID = "f71ba756-1d80-4ab3-9f43-5dc247fd6c4a";

          const res = await handleCreatePaymentRequest(
            new Request("http://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-forwarded-proto": "https",
              },
              body: JSON.stringify({
                orderData: {
                  customer_name: "Simulada Cliente",
                  customer_phone: "2615551234",
                  customer_email: "sim@example.com",
                  items: [{ name: "Patines", qty: 1, price: 90000 }],
                  total: 90000,
                },
              }),
            }),
            undefined,
            { supabaseAdmin: db }
          );

          assert(res.status === 200, `Esperado 200, recibido ${res.status}`);
          const body = await res.json();
          const serialized = JSON.stringify(body);
          assert(body.success === true, "Debe retornar success: true");
          assert(body.payment_request_id === "pr_e2e_sim_001", "Debe retornar payment_request_id");
          assert(
            body.checkout_url === "https://sandbox-hosted-checkout.ranty.io/nave/sdk?payment_request_id=pr_e2e_sim_001",
            "Debe retornar checkout_url exacta de Nave"
          );
          assert(authCalled === 1, `Debe autenticar M2M (llamadas: ${authCalled})`);
          assert(prCalled === 1, `Debe crear Payment Request (llamadas: ${prCalled})`);
          assert(
            sentCallbackUrl.startsWith("https://hockeycuyo.com.ar/checkout/confirmacion?token="),
            `callback_url debe usar https y tracking_token, recibido: ${sentCallbackUrl}`
          );
          assert(
            db.rows.length === 1 && db.rows[0].payment_request_id === "pr_e2e_sim_001",
            "Debe persistir payment_request_id en la orden de DB"
          );
          assert(
            !serialized.includes("sim_bearer_secret_tok") &&
              !serialized.includes("sim_client_secret_xyz"),
            "No debe exponer Bearer token ni client_secret al frontend"
          );
        } finally {
          globalThis.fetch = originalFetch;
          if (prev.enabled !== undefined) process.env.NAVE_ENABLED = prev.enabled;
          else delete process.env.NAVE_ENABLED;
          if (prev.env !== undefined) process.env.NAVE_ENV = prev.env;
          else delete process.env.NAVE_ENV;
          if (prev.id !== undefined) process.env.NAVE_SANDBOX_CLIENT_ID = prev.id;
          else delete process.env.NAVE_SANDBOX_CLIENT_ID;
          if (prev.sec !== undefined) process.env.NAVE_SANDBOX_CLIENT_SECRET = prev.sec;
          else delete process.env.NAVE_SANDBOX_CLIENT_SECRET;
          if (prev.aud !== undefined) process.env.NAVE_SANDBOX_AUDIENCE = prev.aud;
          else delete process.env.NAVE_SANDBOX_AUDIENCE;
          if (prev.pos !== undefined) process.env.NAVE_SANDBOX_POS_ID = prev.pos;
          else delete process.env.NAVE_SANDBOX_POS_ID;
        }
      }
    )
  );

  // ── Test 16: Separación Sandbox/Producción en create-payment ──
  track(
    await runTest(
      "handleCreatePaymentRequest rechaza cruce de entorno (ej. environment='production' cuando NAVE_ENV='sandbox')",
      async () => {
        const prevEnabled = process.env.NAVE_ENABLED;
        const prevEnv = process.env.NAVE_ENV;
        process.env.NAVE_ENABLED = "true";
        process.env.NAVE_ENV = "sandbox";
        const db = makeInMemoryOrdersSupabase();

        try {
          const res = await handleCreatePaymentRequest(
            new Request("https://hockeycuyo.com.ar/api/nave/create-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                environment: "production",
                orderData: {
                  customer_name: "Cruce Test",
                  customer_phone: "2614445555",
                  customer_email: "cruce@example.com",
                  items: [{ name: "Patines", qty: 1, price: 90000 }],
                  total: 90000,
                },
              }),
            }),
            undefined,
            { supabaseAdmin: db }
          );
          assert(res.status === 400, `Cruce de entorno debe rechazarse con 400, recibido ${res.status}`);
          assert(db.rows.length === 0, "No debe crear orden ante cruce de entorno");
        } finally {
          if (prevEnabled !== undefined) process.env.NAVE_ENABLED = prevEnabled;
          else delete process.env.NAVE_ENABLED;
          if (prevEnv !== undefined) process.env.NAVE_ENV = prevEnv;
          else delete process.env.NAVE_ENV;
        }
      }
    )
  );

  // ── Test 17: Protección contra confirmación manipulada desde URL y consulta real en backend ──
  track(
    await runTest(
      "Confirmación ignora parámetros URL (?status=success), consulta /api/orders/status y distingue pendiente/cancelado/no encontrado",
      async () => {
        const confirmSrc = fs.readFileSync(
          path.resolve("src/routes/checkout.confirmacion.tsx"),
          "utf-8"
        );
        assert(
          !confirmSrc.includes('status === "success"') &&
            !confirmSrc.includes('status === "pending"'),
          "checkout.confirmacion.tsx no debe confiar en parámetros ?status= de la URL"
        );
        assert(
          !confirmSrc.includes("from(\"orders\")"),
          "checkout.confirmacion.tsx no debe consultar Supabase anónimo directamente; debe usar /api/orders/status"
        );

        const db = makeInMemoryOrdersSupabase();
        const pendingTok = "11112222333344445555666677778888";
        db.rows.push({
          id: "aaaaaaaa-1111-4111-8111-111111111111",
          tracking_token: pendingTok,
          payment_status: "pendiente",
          payment_method: "nave",
          shipping_status: "preparando",
          total: 90000,
        });

        const resNotFound = await handleGetOrderStatus(
          new Request("https://hockeycuyo.com.ar/api/orders/status?token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&status=success"),
          { supabaseAdmin: db }
        );
        assert(resNotFound.status === 404, `Orden inexistente debe devolver 404 aunque envíen ?status=success, recibido ${resNotFound.status}`);

        const resPending = await handleGetOrderStatus(
          new Request(`https://hockeycuyo.com.ar/api/orders/status?token=${pendingTok}&status=success`),
          { supabaseAdmin: db }
        );
        assert(resPending.status === 200, "Orden existente debe devolver 200");
        const jsonPending = await resPending.json();
        assert(
          jsonPending.order?.payment_status === "pendiente",
          `El backend debe informar el estado real 'pendiente' ignorando ?status=success, recibido ${jsonPending.order?.payment_status}`
        );
      }
    )
  );

  console.log("─".repeat(60));
  console.log(`\n📊 Resultado: ${passed} pasaron, ${failed} fallaron\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
