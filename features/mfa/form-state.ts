/** Estado dos formulários do 2FA. Fica fora de actions.ts porque um arquivo "use server" só pode exportar funções. */
export type MfaFormState = { status: "idle" | "error"; message?: string };
export const initialMfaFormState: MfaFormState = { status: "idle" };
