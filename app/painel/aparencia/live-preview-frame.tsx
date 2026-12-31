"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  APPEARANCE_PREVIEW_MESSAGE_TYPE,
  isAppearancePreviewReadyMessage,
  type AppearancePreviewMessage,
} from "@/features/storefront/preview-message";

const PREVIEW_URL = "/painel-preview/aparencia";

const VIEWPORT = {
  desktop: { width: 1280, height: 900 },
  mobile: { width: 390, height: 844 },
} as const;

/**
 * Sprint 1 — Fase B3/C2 — ajuste final do preview Mobile. Sem teto de
 * escala para o dispositivo mobile — o antigo `Math.min(1, ...)` deixava
 * o quadro sempre do tamanho físico real (390×844), então em qualquer
 * painel maior que isso (praticamente sempre) sobrava uma moldura preta
 * enorme ao redor. Um teto alto (nunca infinito, para não borrar/pixelar
 * num monitor gigante) ainda deixa a escala crescer para preencher a
 * área disponível de verdade.
 */
const MAX_MOBILE_SCALE = 3;

/**
 * Abaixo de xl a prévia fica empilhada e a coluna não tem altura definida: escalar pelo menor entre largura e altura
 * dava ~90 px de largura no celular. Ali a escala vem só da largura, com teto de tamanho real (390 px) em tablet.
 */
const MAX_STACKED_MOBILE_SCALE = 1;

const PHONE_QUERY = "(max-width: 767px)";
function subscribePhone(onChange: () => void) {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
function readPhone() {
  return window.matchMedia(PHONE_QUERY).matches;
}

/** Piso da altura do viewport no computador quando ela acompanha a coluna (janela muito baixa). */
const MIN_DESKTOP_HEIGHT = 480;

/**
 * Sprint 1 — Fase B3 — ajuste final. Host do `<iframe>` que mostra a loja
 * de verdade (mesmos componentes de `components/storefront/`) reagindo às
 * edições locais do editor — nunca salva nada, só reflete. Um `<iframe>`
 * (não uma `<div>` encolhida) é a única forma correta de ter Desktop/
 * Mobile de verdade aqui: cada um tem seu próprio viewport, então
 * `hidden md:flex`/`grid-cols-2 md:grid-cols-4` (Tailwind, baseado na
 * largura real do viewport) respondem de verdade, e o `<header
 * className="fixed">` da storefront volta a se comportar como na loja
 * pública, sem nenhum hack de CSS.
 *
 * O `<iframe>` sempre usa o viewport REAL (1280/390) — nunca `width:
 * 100%` (isso quebraria as media queries reais dos templates). Um
 * wrapper externo aplica `transform: scale()` (medido via
 * `ResizeObserver`) só visualmente; o iframe por dentro continua
 * pensando que tem 1280×900 (Desktop) ou 390×844 (Mobile). Desktop nunca
 * amplia além do tamanho real (`Math.min(1, ...)`, inalterado — o
 * objetivo ali é só nunca cortar). Mobile É apresentado maior que
 * 390×844 quando há espaço (`MAX_MOBILE_SCALE`), calculado a partir da
 * largura E da altura disponíveis (a moldura mobile é estreita e alta;
 * escalar só pela largura sem olhar a altura poderia gerar um quadro
 * mais alto que o próprio painel). Os dois ficam centralizados.
 */
export function LivePreviewFrame({
  payload,
  publicStoreHref,
  pendingBar = null,
}: {
  payload: Omit<AppearancePreviewMessage, "type">;
  publicStoreHref: string;
  /** Abaixo de xl, ações do modelo em prévia ("Aplicar modelo", "Desfazer") logo acima do quadro. */
  pendingBar?: React.ReactNode;
}) {
  // No celular, a prévia já abre no modo celular; a escolha do lojista nos botões vale depois disso.
  const isPhone = useSyncExternalStore(subscribePhone, readPhone, () => false);
  const [chosenDevice, setDevice] = useState<"desktop" | "mobile" | null>(null);
  const device = chosenDevice ?? (isPhone ? "mobile" : "desktop");
  const [ready, setReady] = useState(false);
  const [scale, setScale] = useState(1);
  // Altura do viewport do iframe no computador: acompanha a coluna (altura disponível ÷ escala) quando ela tem altura fixa (xl).
  const [desktopHeight, setDesktopHeight] = useState<number>(VIEWPORT.desktop.height);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const viewport = device === "desktop" ? { width: VIEWPORT.desktop.width, height: desktopHeight } : VIEWPORT.mobile;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    function recomputeScale() {
      // clientWidth/Height incluem o padding do contêiner: sem descontar, o quadro saía 32 px mais largo e cortava a borda direita.
      const style = getComputedStyle(container!);
      const availableWidth = container!.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const availableHeight = container!.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);

      if (device === "desktop") {
        // Nunca amplia além do tamanho real — só evita que o quadro fique maior que a coluna. A largura real de 1280 fica.
        const desktopScale = Math.min(1, availableWidth / VIEWPORT.desktop.width);
        setScale(desktopScale);
        // Na coluna de altura fixa (xl), a prévia preenche a altura; empilhada (abaixo de xl), a coluna cresce com o conteúdo e fica 900.
        const fillsHeight = window.matchMedia("(min-width: 1280px)").matches && availableHeight > 0;
        setDesktopHeight(fillsHeight ? Math.max(MIN_DESKTOP_HEIGHT, Math.floor(availableHeight / desktopScale)) : VIEWPORT.desktop.height);
        return;
      }

      const scaleToFitWidth = availableWidth / VIEWPORT.mobile.width;
      if (!window.matchMedia("(min-width: 1280px)").matches) {
        // Empilhada (abaixo de xl): só a largura manda; a altura vem da escala.
        setScale(Math.min(scaleToFitWidth, MAX_STACKED_MOBILE_SCALE));
        return;
      }
      // xl, coluna de altura fixa: preenche largura E altura (o menor manda, como "object-fit: contain"), sem o teto de 1.
      const scaleToFitHeight = availableHeight / VIEWPORT.mobile.height;
      setScale(Math.min(scaleToFitWidth, scaleToFitHeight, MAX_MOBILE_SCALE));
    }

    recomputeScale();
    const observer = new ResizeObserver(recomputeScale);
    observer.observe(container);
    return () => observer.disconnect();
  }, [device]);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (isAppearancePreviewReadyMessage(event.data)) setReady(true);
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const message: AppearancePreviewMessage = { type: APPEARANCE_PREVIEW_MESSAGE_TYPE, ...payload };
    iframeRef.current?.contentWindow?.postMessage(message, window.location.origin);
  }, [ready, payload]);

  const footprintWidth = viewport.width * scale;
  const footprintHeight = viewport.height * scale;

  return (
    <div className="flex h-full min-w-0 scroll-mt-24 flex-col gap-4" data-testid="live-preview" id="previa">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-headline text-headline-sm text-on-surface">Pré-visualização</h2>
        <div className="flex flex-wrap items-center gap-3">
          <div aria-label="Tamanho da prévia" className="flex overflow-hidden rounded-lg border border-surface-container-highest" role="group">
            <button
              className={
                device === "desktop"
                  ? "flex min-h-11 items-center gap-1.5 whitespace-nowrap bg-primary-container px-3 py-1.5 font-label text-label-sm text-on-primary-container"
                  : "flex min-h-11 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 font-label text-label-sm text-on-surface-variant transition-colors hover:text-on-surface"
              }
              aria-pressed={device === "desktop"}
              onClick={() => setDevice("desktop")}
              type="button"
            >
              <span aria-hidden className="material-symbols-outlined text-[16px]">desktop_windows</span>
              Computador
            </button>
            <button
              className={
                device === "mobile"
                  ? "flex min-h-11 items-center gap-1.5 whitespace-nowrap bg-primary-container px-3 py-1.5 font-label text-label-sm text-on-primary-container"
                  : "flex min-h-11 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 font-label text-label-sm text-on-surface-variant transition-colors hover:text-on-surface"
              }
              aria-pressed={device === "mobile"}
              onClick={() => setDevice("mobile")}
              type="button"
            >
              <span aria-hidden className="material-symbols-outlined text-[16px]">smartphone</span>
              Celular
            </button>
          </div>
          <a
            className="flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-lg border border-surface-container-highest px-3 py-1.5 font-label text-label-sm text-on-surface-variant transition-colors hover:border-primary/50 hover:text-on-surface"
            href={publicStoreHref}
            rel="noopener noreferrer"
            target="_blank"
          >
            <span aria-hidden className="material-symbols-outlined text-[16px]">open_in_new</span>
            Abrir loja
          </a>
        </div>
      </div>

      {pendingBar}

      {/* Região que rola: precisa de foco por teclado (axe: scrollable-region-focusable) e de nome, para quem não usa o mouse. */}
      <div
        aria-label="Prévia da loja"
        className="min-h-0 w-full min-w-0 flex-1 overflow-x-hidden overflow-y-auto rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4"
        data-testid="preview-container"
        ref={containerRef}
        role="region"
        tabIndex={0}
      >
        <div
          style={{
            width: footprintWidth,
            height: footprintHeight,
            marginLeft: "auto",
            marginRight: "auto",
            overflow: "hidden",
          }}
        >
          <div style={{ width: viewport.width, height: viewport.height, transform: `scale(${scale})`, transformOrigin: "top left" }}>
            <iframe
              className="block rounded-lg border border-surface-container-highest bg-white"
              height={viewport.height}
              ref={iframeRef}
              src={PREVIEW_URL}
              title="Pré-visualização da loja"
              width={viewport.width}
            />
          </div>
        </div>
      </div>

      <p className="font-body text-body-sm text-on-surface-variant">
        Prévia real da loja com os dados atuais (ainda não salvos) — links de produto, carrinho e checkout ficam
        desativados aqui.
      </p>
    </div>
  );
}
