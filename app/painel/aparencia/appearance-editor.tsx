"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ColorInput } from "@/components/painel/color-input";
import { updateStoreAppearanceAction } from "@/features/settings/appearance-actions";
import { initialStoreAppearanceState, type StorefrontTemplate, STOREFRONT_TEMPLATE_LABELS } from "@/features/settings/appearance-schema";
import type { StaffBanner } from "@/features/settings/banner-schema";
import { getTenantMediaPublicUrl } from "@/features/settings/logo-storage";
import type { StoreFormat } from "@/features/settings/store-formats";
import type { PublicBanner } from "@/features/storefront/banners";
import type { PublicCategory, PublicProductSummary } from "@/features/storefront/catalog";
import { DEFAULT_STORE_PRIMARY_COLOR, DEFAULT_STORE_SECONDARY_COLOR } from "@/lib/color/store-theme";
import { BannerManager } from "./banner-manager";
import { FormatCatalog } from "./format-catalog";
import { LivePreviewFrame } from "./live-preview-frame";
import { LogoUploader } from "./logo-uploader";
import { TemplateSelector } from "./template-selector";

interface TenantIdentity {
  id: string;
  slug: string;
  name: string;
  segment: string | null;
  description: string | null;
  instagramHandle: string | null;
  whatsappPhone: string | null;
  contactEmail: string | null;
}

function SaveButton({ canEdit, onClick, saving }: { canEdit: boolean; onClick: () => void; saving: boolean }) {
  if (!canEdit) return null;
  return (
    <button
      className="rounded-lg bg-primary-container px-6 py-3 font-label text-label-md text-on-primary-container transition-colors hover:bg-primary-container/90 disabled:cursor-not-allowed disabled:opacity-60"
      disabled={saving}
      onClick={onClick}
      type="button"
    >
      {saving ? "Salvando…" : "Salvar alterações"}
    </button>
  );
}

/**
 * Sprint 1 — Fase C2 (correção estrutural). Editor visual em duas colunas
 * — esquerda = controles (Identidade visual/Cores/Modelos/Banners),
 * direita = `LivePreviewFrame` (loja real). Nome/descrição NÃO são mais
 * editados aqui (correção desta fase — antes duplicavam Configurações
 * Geral): a seção "Identidade" virou "Identidade visual", só a logo. O
 * preview continua mostrando nome/descrição reais — vêm de `tenant`
 * (prop, fonte única: `tenants.name`/`description`, a mesma que
 * Configurações edita), nunca de estado local paralelo.
 *
 * `handleSave` agora só chama `updateStoreAppearanceAction` (cor/modelo)
 * — não há mais um segundo formulário de perfil aqui.
 */
export function AppearanceEditor({
  canEdit,
  tenant,
  categories,
  products,
  promotions,
  banners,
  staffBanners,
  initialLogoPath,
  initialPrimaryColor,
  initialSecondaryColor,
  initialTemplate,
}: {
  canEdit: boolean;
  tenant: TenantIdentity;
  categories: PublicCategory[];
  products: PublicProductSummary[];
  promotions: PublicProductSummary[];
  banners: PublicBanner[];
  staffBanners: StaffBanner[];
  initialLogoPath: string | null;
  initialPrimaryColor: string | null;
  initialSecondaryColor: string | null;
  initialTemplate: StorefrontTemplate;
}) {
  const [logoUrl, setLogoUrl] = useState<string | null>(initialLogoPath ? getTenantMediaPublicUrl(initialLogoPath) : null);
  const [primaryColor, setPrimaryColor] = useState(initialPrimaryColor ?? DEFAULT_STORE_PRIMARY_COLOR);
  const [secondaryColor, setSecondaryColor] = useState(initialSecondaryColor ?? DEFAULT_STORE_SECONDARY_COLOR);
  const [template, setTemplate] = useState<StorefrontTemplate>(initialTemplate);
  // Modelo publicado: trocar o card só muda a prévia até "Aplicar modelo" (ou "Salvar alterações").
  const [savedTemplate, setSavedTemplate] = useState<StorefrontTemplate>(initialTemplate);
  const [suggestedPalette, setSuggestedPalette] = useState<string[]>([]);
  // JON-222 visual 3 — formato na prévia e o que estava antes dele (para "Desfazer").
  const [pendingFormat, setPendingFormat] = useState<{ format: StoreFormat; previous: { primaryColor: string; secondaryColor: string; template: StorefrontTemplate } } | null>(null);
  const [saveState, setSaveState] = useState<{ status: "idle" | "saving" | "success" | "error"; message?: string }>({
    status: "idle",
  });

  function applyPalette() {
    if (suggestedPalette.length === 0) return;
    if (suggestedPalette[0]) setPrimaryColor(suggestedPalette[0]);
    if (suggestedPalette[1]) setSecondaryColor(suggestedPalette[1]);
  }

  // Abaixo de xl a prévia fica no fim da página: ao tocar num modelo, o aviso com "Aplicar modelo" e "Ver prévia" vem para a tela.
  const confirmRef = useRef<HTMLDivElement>(null);
  const revealConfirm = useRef(false);
  useEffect(() => {
    if (!revealConfirm.current) return;
    revealConfirm.current = false;
    confirmRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [template]);

  function selectTemplate(next: StorefrontTemplate) {
    revealConfirm.current = next !== savedTemplate && window.matchMedia("(max-width: 1279px)").matches;
    setTemplate(next);
  }

  async function handleSave(successMessage = "Alterações salvas.") {
    setSaveState({ status: "saving" });

    const appearanceForm = new FormData();
    appearanceForm.set("primaryColor", primaryColor);
    appearanceForm.set("secondaryColor", secondaryColor);
    appearanceForm.set("storefrontTemplate", template);
    const appearanceResult = await updateStoreAppearanceAction(initialStoreAppearanceState, appearanceForm);
    if (appearanceResult.status === "error") {
      setSaveState({ status: "error", message: appearanceResult.message ?? "Não foi possível salvar a aparência." });
      return false;
    }

    setSaveState({ status: "success", message: successMessage });
    setPendingFormat(null);
    setSavedTemplate(template);
    return true;
  }

  function previewFormat(format: StoreFormat) {
    // Guarda o estado de antes só na primeira prévia; trocar de formato na prévia não perde o original.
    setPendingFormat((current) => ({ format, previous: current?.previous ?? { primaryColor, secondaryColor, template } }));
    setPrimaryColor(format.primaryColor);
    setSecondaryColor(format.secondaryColor);
    setTemplate(format.template);
    setSaveState({ status: "idle" });
  }

  function cancelFormat() {
    if (!pendingFormat) return;
    setPrimaryColor(pendingFormat.previous.primaryColor);
    setSecondaryColor(pendingFormat.previous.secondaryColor);
    setTemplate(pendingFormat.previous.template);
    setPendingFormat(null);
  }

  async function confirmFormat() {
    if (!pendingFormat) return;
    await handleSave(`Formato ${pendingFormat.format.name} aplicado.`);
  }

  const templateActions = (
    <>
      <button
        className="inline-flex min-h-11 items-center rounded-lg bg-primary-container px-5 font-label text-label-md text-on-primary-container transition-colors hover:bg-primary-container/90 disabled:cursor-not-allowed disabled:opacity-60"
        disabled={!canEdit || saveState.status === "saving"}
        onClick={() => void handleSave(`Modelo ${STOREFRONT_TEMPLATE_LABELS[template]} aplicado.`)}
        type="button"
      >
        {saveState.status === "saving" ? "Aplicando…" : "Aplicar modelo"}
      </button>
      <button
        className="inline-flex min-h-11 items-center rounded-lg border border-surface-container-highest px-5 font-label text-label-md text-on-surface"
        disabled={saveState.status === "saving"}
        onClick={() => setTemplate(savedTemplate)}
        type="button"
      >
        Desfazer
      </button>
    </>
  );
  const templatePending = template !== savedTemplate && !pendingFormat;

  const previewPayload = useMemo(
    () => ({
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        segment: tenant.segment,
        description: tenant.description,
        instagram_handle: tenant.instagramHandle,
        whatsapp_phone: tenant.whatsappPhone,
        contact_email: tenant.contactEmail,
        logo_url: logoUrl,
        primary_color: primaryColor,
        secondary_color: secondaryColor,
        storefront_template: template,
        // Fase D2-B: checkout_mode não afeta nenhum template Home — este
        // preview nunca renderiza checkout, só a Home — valor fixo aqui é
        // só para satisfazer o shape de PublicTenant, sem significado.
        checkout_mode: "vexo" as const,
      },
      categories,
      products,
      promotions,
      banners,
    }),
    [tenant, logoUrl, primaryColor, secondaryColor, template, categories, products, promotions, banners],
  );

  return (
    // Sprint 1 — Fase C2 correção: `minmax(360px, 2fr) minmax(0, 3fr)` em
    // vez de `2fr 3fr` puro — sem o `minmax`, um iframe de 1280px dentro
    // da coluna direita (mesmo escalado visualmente por `transform`, que
    // não muda o tamanho de LAYOUT) contribuía um min-content bem maior
    // que 60% da largura disponível, e o grid "roubava" quase todo o
    // espaço da coluna esquerda para tentar satisfazer isso — o bug
    // relatado ("só aparece a pré-visualização"). O piso de 360px na
    // esquerda e o teto explícito de 0 na direita eliminam essa disputa.
    <div className="grid min-w-0 grid-cols-1 gap-6 xl:h-[calc(100vh-200px)] xl:grid-cols-[minmax(360px,2fr)_minmax(0,3fr)]">
      <div className="flex min-w-0 flex-col gap-6 xl:overflow-y-auto xl:pr-2">
        <section className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6">
          <h2 className="mb-1 font-headline text-headline-sm text-on-surface">Identidade visual</h2>
          <p className="mb-4 border-b border-surface-container-highest pb-4 font-body text-body-sm text-on-surface-variant">
            Nome e descrição são editados em Configurações — aqui você cuida só da logo.
          </p>
          <LogoUploader canEdit={canEdit} initialLogoPath={initialLogoPath} onDisplayUrlChange={setLogoUrl} onPaletteExtracted={setSuggestedPalette} />
        </section>

        <section className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6">
          <h2 className="mb-4 border-b border-surface-container-highest pb-4 font-headline text-headline-sm text-on-surface">
            Cores
          </h2>
          <div className="flex flex-col gap-4">
            {suggestedPalette.length > 0 ? (
              <div className="flex flex-col gap-2">
                <p className="font-label text-label-md uppercase text-on-surface-variant">Paleta sugerida pela sua logo</p>
                <div className="flex items-center gap-3">
                  <div className="flex gap-2">
                    {suggestedPalette.map((color) => (
                      <span
                        className="h-8 w-8 rounded-full border border-surface-container-highest"
                        key={color}
                        style={{ backgroundColor: color }}
                        title={color}
                      />
                    ))}
                  </div>
                  <button
                    className="rounded-lg bg-primary-container px-4 py-2 font-label text-label-sm text-on-primary-container transition-colors hover:bg-primary-container/90"
                    disabled={!canEdit}
                    onClick={applyPalette}
                    type="button"
                  >
                    Aplicar paleta
                  </button>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <ColorInput disabled={!canEdit} label="Cor primária" name="primaryColor" onChange={setPrimaryColor} value={primaryColor} />
              <ColorInput
                disabled={!canEdit}
                label="Cor secundária"
                name="secondaryColor"
                onChange={setSecondaryColor}
                value={secondaryColor}
              />
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6">
          <h2 className="mb-1 font-headline text-headline-sm text-on-surface">Modelos</h2>
          <p className="mb-4 border-b border-surface-container-highest pb-4 font-body text-body-sm text-on-surface-variant">
            Escolha o estilo que melhor representa sua marca.
          </p>
          {templatePending ? (
            <div aria-label="Confirmar modelo" className="mb-4 flex scroll-mt-24 flex-col gap-3 rounded-xl border-2 border-primary bg-primary/5 p-4" data-testid="template-confirm" ref={confirmRef} role="region">
              <p className="font-body text-body-sm text-on-surface">
                Na prévia: <strong>{STOREFRONT_TEMPLATE_LABELS[template]}</strong>, com os produtos da sua loja. A loja publicada continua no{" "}
                <strong>{STOREFRONT_TEMPLATE_LABELS[savedTemplate]}</strong> até você aplicar. Logo, cores, banners e produtos não mudam.
              </p>
              <div className="flex flex-wrap gap-3">
                {templateActions}
                <a className="inline-flex min-h-11 items-center rounded-lg px-3 font-label text-label-md text-primary underline underline-offset-4 xl:hidden" href="#previa">
                  Ver prévia
                </a>
              </div>
            </div>
          ) : null}
          <TemplateSelector disabled={!canEdit} onChange={selectTemplate} primaryColor={primaryColor} secondaryColor={secondaryColor} value={template} />
        </section>

        <section className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6">
          <h2 className="mb-1 font-headline text-headline-sm text-on-surface">Formatos prontos</h2>
          <p className="mb-4 border-b border-surface-container-highest pb-4 font-body text-body-sm text-on-surface-variant">
            Combinações dos modelos acima com cores pensadas para cada segmento. Veja na prévia e só aplique se gostar: nada muda na loja antes de você confirmar.
          </p>
          <FormatCatalog
            canEdit={canEdit}
            onCancel={cancelFormat}
            onConfirm={confirmFormat}
            onPreview={previewFormat}
            pending={pendingFormat?.format ?? null}
            saving={saveState.status === "saving"}
          />
        </section>

        <section className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6">
          <h2 className="mb-1 font-headline text-headline-sm text-on-surface">Banners</h2>
          <p className="mb-4 border-b border-surface-container-highest pb-4 font-body text-body-sm text-on-surface-variant">
            Carrossel de imagens no topo da loja — até 5 banners.
          </p>
          <BannerManager banners={staffBanners} canEdit={canEdit} />
        </section>

        {saveState.status === "error" ? (
          <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error" role="alert">
            {saveState.message}
          </p>
        ) : null}
        {saveState.status === "success" ? (
          <p className="rounded-lg border border-[#10B981]/30 bg-[#10B981]/10 px-4 py-2 text-body-sm text-[#10B981]" role="status">
            {saveState.message}
          </p>
        ) : null}

        <div>
          <SaveButton canEdit={canEdit} onClick={() => void handleSave()} saving={saveState.status === "saving"} />
        </div>
      </div>

      <div className="min-w-0 xl:h-full">
        <LivePreviewFrame
          pendingBar={
            templatePending ? (
              <div aria-label="Aplicar modelo na loja" className="flex flex-wrap items-center gap-3 rounded-xl border-2 border-primary bg-primary/5 p-3 xl:hidden" data-testid="preview-template-actions" role="region">
                <p className="w-full font-body text-body-sm text-on-surface">
                  Prévia: <strong>{STOREFRONT_TEMPLATE_LABELS[template]}</strong>. A loja publicada segue no <strong>{STOREFRONT_TEMPLATE_LABELS[savedTemplate]}</strong>.
                </p>
                {templateActions}
              </div>
            ) : null
          }
          payload={previewPayload}
          publicStoreHref={`/loja/${tenant.slug}`}
        />
      </div>
    </div>
  );
}
