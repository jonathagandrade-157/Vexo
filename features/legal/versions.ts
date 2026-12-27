/**
 * Versão de cada documento legal = a data de "Última atualização" da página.
 * Mudou o texto de /termos ou /privacidade: troque a data lá e aqui (o teste
 * tests/unit/terms-acceptance.test.ts confere que as duas batem), e o
 * próximo cadastro registra o aceite da versão nova.
 */
export const LEGAL_VERSIONS = { terms: "2026-09-30", privacy: "2026-09-30" } as const;
export type LegalDocument = keyof typeof LEGAL_VERSIONS;
/** Versões que a pessoa aceitou (podem ser anteriores às vigentes, se a página mudou no meio do cadastro). */
export type LegalVersions = Record<LegalDocument, string>;
