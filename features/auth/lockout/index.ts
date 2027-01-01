import "server-only";

import { authEmailKey } from "../rate-limit";
import { lookupAccount } from "./account-lookup";
import { beginSignIn, finishSignIn, type BeginResult, type FinishResult, type LockoutDeps, type SignInContext } from "./service";
import { rpcLockoutStore } from "./store";

export { LOCKED_MESSAGE, INVALID_CREDENTIALS_MESSAGE, LAST_ATTEMPT_MESSAGE, LOCKOUT_UNAVAILABLE_MESSAGE } from "./policy";
export type { BeginResult, FinishResult, SignInContext } from "./service";

const deps: LockoutDeps = {
  store: rpcLockoutStore,
  accountOf: lookupAccount,
  emailKey: authEmailKey,
  log: (event, data) => console.warn(`[auth-lockout] ${event}`, data),
};

export const beginLockoutCheck = (context: SignInContext): Promise<BeginResult> => beginSignIn(context, deps);
export const finishLockoutCheck = (
  begun: Extract<BeginResult, { kind: "go" }>,
  passwordOk: boolean,
): Promise<FinishResult> => finishSignIn(begun, passwordOk, deps);

/** Tira o bloqueio de uma conta (redefinição de senha concluída ou "Desbloquear" do master). */
export const unlockAccountByEmail = (email: string): Promise<boolean> => rpcLockoutStore.unlockAccount(authEmailKey(email));

/** Segundos que faltam do bloqueio da conta (0 = livre, `null` = contador fora do ar). */
export const accountLockRemainingByEmail = (email: string): Promise<number | null> =>
  rpcLockoutStore.accountLockRemaining(authEmailKey(email));
