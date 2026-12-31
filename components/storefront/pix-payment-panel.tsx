"use client";

import { useState } from "react";

import { CopyButton } from "@/components/ui/copy-button";
import { PIX_KEY_TYPE_LABELS, type PixKeyType } from "@/lib/pix/key-types";
import { IconCore as Icon } from "@/components/ui/icon-core";

function formatBRL(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}


export interface PixPaymentPanelProps {
  amount: number;
  pixKey: string;
  pixKeyType: PixKeyType;
  recipientName: string;
  copyPasteCode: string;
  qrCodeSvg: string;
}

/**
 * Fase D2-B.2 — painel de pagamento PIX na página de confirmação do
 * pedido (`app/loja/[slug]/pedido/[orderId]/page.tsx`). Todos os dados
 * (valor/chave/nome/QR/Copia-e-Cola) já vêm prontos do servidor
 * (`features/checkout/pix-payment.ts::getPixPaymentDetails`) — este
 * componente só exibe, nunca recalcula nada.
 *
 * `qrCodeSvg` é um SVG gerado inteiramente no servidor
 * (`lib/pix/qr-code.ts`) a partir do payload EMV já sanitizado — nunca
 * contém dado vindo do cliente, por isso é seguro injetar via
 * `dangerouslySetInnerHTML` (mesmo raciocínio de qualquer SVG
 * server-rendered a partir de dado 100% controlado pelo backend).
 *
 * Nunca afirma "pagamento aprovado/confirmado/processado" — o texto deixa
 * claro que a confirmação é manual, pela loja.
 */
export function PixPaymentPanel({ amount, pixKey, pixKeyType, recipientName, copyPasteCode, qrCodeSvg }: PixPaymentPanelProps) {
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
      <h2 className="flex items-center gap-2 font-headline text-headline-sm text-on-surface">
        <Icon name="bolt" size={24} className="text-[var(--store-primary-text)]" />
        Pagamento via Pix
      </h2>

      <div className="text-center">
        <p className="font-body text-body-sm text-on-surface-variant">Valor a pagar</p>
        <p className="font-headline text-headline-md text-on-surface">{formatBRL(amount)}</p>
      </div>

      <div
        aria-hidden="true"
        className="mx-auto w-full max-w-[240px] overflow-hidden rounded-lg bg-white p-3 [&_svg]:h-auto [&_svg]:w-full"
        dangerouslySetInnerHTML={{ __html: qrCodeSvg }}
      />
      <p className="text-center font-body text-body-sm text-on-surface-variant">
        Escaneie o QR Code usando o aplicativo do seu banco.
      </p>

      <div className="rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-4">
        <p className="font-body text-body-sm text-on-surface-variant">
          Chave Pix ({PIX_KEY_TYPE_LABELS[pixKeyType]}) — {recipientName}
        </p>
        <p className="mt-1 break-all font-label text-label-md text-on-surface">{pixKey}</p>
        <div className="mt-3">
          <CopyButton copiedLabel="Chave copiada" data-testid="pix-copy-key" failedNotice="Não deu para copiar. Selecione a chave acima e copie." label="Copiar chave Pix" surface="store" value={pixKey} />
        </div>
      </div>

      <div className="rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-4">
        <p className="font-body text-body-sm text-on-surface-variant">Pix Copia e Cola</p>
        <p className="mt-1 max-h-24 overflow-y-auto break-all font-mono text-body-sm text-on-surface">{copyPasteCode}</p>
        <div className="mt-3">
          <CopyButton copiedLabel="Código copiado" data-testid="pix-copy-code" failedNotice="Não deu para copiar. Selecione o código acima e copie." label="Copiar código Pix" surface="store" value={copyPasteCode} />
        </div>
      </div>

      <p className="rounded-lg border border-tertiary/40 bg-tertiary-container px-4 py-3 font-body text-body-sm text-on-tertiary-container">
        Após realizar o pagamento, envie o comprovante pelo WhatsApp para a loja confirmar. O pagamento não é aprovado
        automaticamente pela Only Seller.
      </p>
    </div>
  );
}
