import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";

import { LEGAL_VERSIONS, type LegalVersions } from "@/features/legal/versions";

export const PENDING_SIGNUP_COOKIE = "vexo_pending_signup";
export const PENDING_SIGNUP_TTL = 3600;
const context = Buffer.from("vexo:pending-signup:v1");
const legalVersion = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Versões de cada documento que a pessoa aceitou, seladas junto com a hora do aceite. */
const termsVersionsSchema = z.object({ terms: legalVersion, privacy: legalVersion }).strict();
// Envelope sem os campos de aceite (emitido antes desta versão) não passa no schema estrito:
// vira "sem envelope" e a pessoa, já com a conta, preenche de novo os dados da loja.
const pendingSchema = z.object({
  userId: z.string().uuid(), storeName: z.string().min(2).max(120),
  fullName: z.string().min(2).max(120), phone: z.string().min(10).max(32),
  documentHash: z.string().regex(/^[a-f0-9]{64}$/),
  // Quando e onde os termos foram aceitos: vai para terms_acceptances quando a loja é criada.
  termsAcceptedAt: z.number().int().positive(), termsSource: z.enum(["signup_account", "store_details_form"]),
  termsVersions: termsVersionsSchema,
  expiresAt: z.number().int().positive(),
}).strict();
export type EnrollmentInput = Omit<z.infer<typeof pendingSchema>, "expiresAt">;
const key = (secret: string, ctx: Buffer) => createHmac("sha256", secret).update(ctx).digest();

function seal(payload: unknown, ctx: Buffer, secret: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret, ctx), nonce);
  cipher.setAAD(ctx);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

function open(value: string | undefined, ctx: Buffer, secret: string): unknown {
  if (!value || value.length > 3500 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length <= 28) return null;
  const decipher = createDecipheriv("aes-256-gcm", key(secret, ctx), bytes.subarray(0, 12));
  decipher.setAAD(ctx); decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
}

// Only server-computed document HMACs enter this encrypted, authenticated
// envelope. Passwords, plaintext documents and editable user_metadata do not.
export function sealPendingSignup(input: EnrollmentInput, secret: string, now = Date.now()): string {
  return seal(pendingSchema.parse({ ...input, expiresAt: now + PENDING_SIGNUP_TTL * 1000 }), context, secret);
}

export function openPendingSignup(value: string | undefined, userId: string, secret: string, now = Date.now()): EnrollmentInput | null {
  try {
    const data = pendingSchema.parse(open(value, context, secret));
    if (data.userId !== userId || data.expiresAt <= now || data.expiresAt > now + PENDING_SIGNUP_TTL * 1000) return null;
    const { expiresAt: _expiry, ...input } = data;
    return input;
  } catch { return null; }
}

/**
 * JON-222 visual 4 (item B) — cadastro em duas etapas. A etapa 1 cria a conta
 * (e-mail, senha, termos e anti-robô, tudo conferido no servidor) e deixa
 * neste navegador a prova selada de que ESTA conta aceitou os termos. A etapa
 * 2 (dados da loja) a usa para: (a) sem sessão, porque o e-mail ainda não foi
 * confirmado, guardar os dados da loja no envelope acima até a confirmação;
 * (b) com sessão, dispensar o aceite repetido. Sem a prova (outro navegador,
 * depois de 24 h), a etapa 2 pede o aceite de novo. Nada aqui vem de
 * metadados editáveis; o id da conta vem da resposta do Auth no servidor.
 */
export const SIGNUP_ACCOUNT_COOKIE = "vexo_signup_account";
export const SIGNUP_ACCOUNT_TTL = 24 * 3600;
const accountContext = Buffer.from("vexo:signup-account:v1");
const accountSchema = z
  .object({ userId: z.string().uuid(), termsAcceptedAt: z.number().int().positive(), termsVersions: termsVersionsSchema, expiresAt: z.number().int().positive() })
  .strict();
export type SignupAccount = Omit<z.infer<typeof accountSchema>, "expiresAt">;

/** A prova leva as versões vigentes NA ETAPA 1: é o que a pessoa leu e aceitou. */
export function sealSignupAccount(userId: string, secret: string, now = Date.now(), termsVersions: LegalVersions = LEGAL_VERSIONS): string {
  return seal(
    accountSchema.parse({ userId, termsAcceptedAt: now, termsVersions: { ...termsVersions }, expiresAt: now + SIGNUP_ACCOUNT_TTL * 1000 }),
    accountContext,
    secret,
  );
}

export function openSignupAccount(value: string | undefined, secret: string, now = Date.now()): SignupAccount | null {
  try {
    const data = accountSchema.parse(open(value, accountContext, secret));
    if (data.expiresAt <= now || data.expiresAt > now + SIGNUP_ACCOUNT_TTL * 1000) return null;
    return { userId: data.userId, termsAcceptedAt: data.termsAcceptedAt, termsVersions: data.termsVersions };
  } catch { return null; }
}
