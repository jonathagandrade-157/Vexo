import { z } from "zod";

const emailSchema = z.string().trim().toLowerCase().email().max(254);

/** Mesmo formato gravado pelo checkout (trim + minúsculas). `null` quando não é um e-mail. */
export function normalizeBuyerEmail(raw: unknown): string | null {
  const parsed = emailSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** "ma***@exemplo.com": para dizer ao comprador para onde foi o código sem repetir o endereço inteiro. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const visible = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return `${visible}***@${domain}`;
}
