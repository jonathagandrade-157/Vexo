"use client";

import { CopyButton } from "@/components/ui/copy-button";

/**
 * Copia o código de rastreio. O código também fica visível e selecionável
 * ao lado (funciona sem JavaScript); se a área de transferência estiver
 * bloqueada, o aviso pede para copiar à mão. JON-222 visual 6: o botão de
 * copiar é o mesmo do resto do VEXO.
 */
export function TrackingCodeCopy({ code }: { code: string }) {
  return (
    <CopyButton
      copiedAnnouncement={`Código ${code} copiado.`}
      data-testid="tracking-copy"
      failedNotice="Não deu para copiar. Selecione o código e copie."
      label="Copiar código"
      noticeTestId="tracking-copy-failed"
      surface="store"
      value={code}
    />
  );
}
