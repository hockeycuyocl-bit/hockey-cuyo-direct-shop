-- ============================================================================
-- Migración aditiva: Módulo de Cuotas para Patinaje Artístico
-- Fecha: 2026-12-17
-- Compatible hacia atrás: solo crea 2 tablas nuevas; no modifica ni elimina
-- columnas en `products`, `orders`, `product_images` ni otras tablas.
-- ============================================================================

-- 1. Plantilla general de cuotas y texto único de "Medios de pago"
CREATE TABLE IF NOT EXISTS public.installment_settings (
  id TEXT PRIMARY KEY DEFAULT 'patinaje',
  plans JSONB NOT NULL DEFAULT '[
    {"installments": 3,  "active": true,  "surcharge_percent": 0},
    {"installments": 6,  "active": true,  "surcharge_percent": 0},
    {"installments": 9,  "active": false, "surcharge_percent": 0},
    {"installments": 12, "active": false, "surcharge_percent": 0},
    {"installments": 18, "active": false, "surcharge_percent": 0}
  ]'::jsonb,
  payment_methods_text TEXT NOT NULL DEFAULT 'Tarjetas vinculadas en MODO o en tu app bancaria, a través de Nave.',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Semilla inicial idempotente (3 y 6 cuotas activas con 0 %; 9, 12 y 18 inactivas con 0 %)
INSERT INTO public.installment_settings (id, plans, payment_methods_text)
VALUES (
  'patinaje',
  '[
    {"installments": 3,  "active": true,  "surcharge_percent": 0},
    {"installments": 6,  "active": true,  "surcharge_percent": 0},
    {"installments": 9,  "active": false, "surcharge_percent": 0},
    {"installments": 12, "active": false, "surcharge_percent": 0},
    {"installments": 18, "active": false, "surcharge_percent": 0}
  ]'::jsonb,
  'Tarjetas vinculadas en MODO o en tu app bancaria, a través de Nave.'
)
ON CONFLICT (id) DO NOTHING;

-- Semilla inicial del interruptor general de toda la tienda (encendido por defecto)
INSERT INTO public.installment_settings (id, plans, payment_methods_text)
VALUES (
  'global_switch',
  '{"enabled": true}'::jsonb,
  'Mostrar cuotas en toda la tienda'
)
ON CONFLICT (id) DO NOTHING;

-- 2. Configuración individual de cuotas por producto
CREATE TABLE IF NOT EXISTS public.product_installments (
  product_id UUID PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  plans JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Políticas RLS idempotentes (DROP POLICY IF EXISTS antes de cada CREATE POLICY)
ALTER TABLE public.installment_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_installments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Lectura publica de installment_settings" ON public.installment_settings;
CREATE POLICY "Lectura publica de installment_settings"
  ON public.installment_settings
  FOR SELECT
  TO public
  USING (true);

DROP POLICY IF EXISTS "Escritura admin de installment_settings" ON public.installment_settings;
CREATE POLICY "Escritura admin de installment_settings"
  ON public.installment_settings
  FOR ALL
  TO public
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Lectura publica de product_installments" ON public.product_installments;
CREATE POLICY "Lectura publica de product_installments"
  ON public.product_installments
  FOR SELECT
  TO public
  USING (true);

DROP POLICY IF EXISTS "Escritura admin de product_installments" ON public.product_installments;
CREATE POLICY "Escritura admin de product_installments"
  ON public.product_installments
  FOR ALL
  TO public
  USING (true)
  WITH CHECK (true);
