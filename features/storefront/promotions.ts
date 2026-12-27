import "server-only";

/**
 * Sprint 1 — Fase B2 §8: ofertas da página inicial. JON-222 visual 4 (item D):
 * consulta própria e limitada em `catalog.ts` (antes filtrava o catálogo
 * inteiro em memória, que a API corta em 1.000 linhas).
 */
export { getStorefrontPromotions, STOREFRONT_PROMOTIONS_LIMIT } from "./catalog";
