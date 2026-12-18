-- ============================================================================
-- Rollback / Reversión: Módulo de Cuotas para Patinaje Artístico
-- Fecha: 2026-12-17
-- Elimina únicamente las 2 tablas y políticas creadas por 20261217_create_installments.sql.
-- No toca `products` ni ninguna tabla previa de la tienda.
-- ============================================================================

DROP POLICY IF EXISTS "Escritura admin de product_installments" ON public.product_installments;
DROP POLICY IF EXISTS "Lectura publica de product_installments" ON public.product_installments;
DROP POLICY IF EXISTS "Escritura admin de installment_settings" ON public.installment_settings;
DROP POLICY IF EXISTS "Lectura publica de installment_settings" ON public.installment_settings;

DROP TABLE IF EXISTS public.product_installments;
DROP TABLE IF EXISTS public.installment_settings;
