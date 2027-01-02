"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { ProductGalleryUploader } from "@/components/painel/product-gallery-uploader";
import { ProductOptionsEditor } from "@/components/painel/product-options-editor";
import { VariantsTable } from "@/components/painel/variants-table";
import { VARIANTS_SECTION_ID, variantGap, variantGapCopy } from "@/features/products/variant-coverage";
import { Icon } from "@/components/ui/icon";
import { SelectField } from "@/components/ui/select-field";
import { TextField } from "@/components/ui/text-field";
import { TextareaField } from "@/components/ui/textarea-field";
import { createProductAction, updateProductAction } from "@/features/products/actions";
import {
  emptyStagedConfigProgress,
  persistStagedProductConfiguration,
  type StagedConfigProgress,
} from "@/features/products/persist-staged-configuration";
import { computeSaveStatus, isCriticalSaveInProgress, saveButtonLabel } from "@/features/products/save-status";
import { scheduleNavigationRetry } from "@/features/products/navigation-retry";
import { DuplicateProductButton } from "@/components/painel/duplicate-product-button";
import { SubmitButton } from "@/components/ui/submit-button";
import { initialProductState, type ProductGalleryImage } from "@/features/products/schema";
import type { ProductOptionWithValues, ProductVariantRow } from "@/features/products/variants-data";

type ConfigPersistStatus = "idle" | "pending" | "success" | "error";

/** Campos da criação que ficam em "Mais detalhes" (JON-272): erro do servidor em qualquer um deles abre a seção. */
const HIDDEN_FIELD_KEYS = ["description", "categoryId", "promotionalPrice", "sku", "barcode", "lowStockThreshold", "weight", "height", "width", "length"] as const;

/** JON-222 visual 6 — botão base com estados; o rótulo pós-criação (salvando imagens, falhou, salvo) vem de `saveButtonLabel`. */
function SaveButton({
  label,
  disabled,
  pendingLabel = "Salvando…",
  fullWidth,
  intent,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  pendingLabel?: string;
  fullWidth?: boolean;
  /** Só na criação: qual dos dois botões de envio foi tocado ("Publicar produto" ou "Salvar e cadastrar outro"). */
  intent?: SubmitIntent;
  onPress?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <SubmitButton
      disabled={disabled}
      fullWidth={fullWidth}
      icon={intent === "another" ? "add" : "save"}
      name={intent ? "intent" : undefined}
      onClick={onPress}
      pendingLabel={pendingLabel}
      value={intent}
      {...(intent === "another" ? { variant: "secondary" as const } : {})}
    >
      {label}
    </SubmitButton>
  );
}

type SubmitIntent = "publish" | "another";

interface ProductFormProps {
  categories: { id: string; name: string }[];
  product?: {
    id: string;
    name: string;
    description: string | null;
    price: number;
    promotional_price: number | null;
    sku: string | null;
    barcode?: string | null;
    category_id: string | null;
    main_image: string | null;
    /** D3.2-B Ponto 2A — kg/cm, fundação para uma futura cotação por transportadora. `null` = não informado (produtos antigos). */
    weight: number | null;
    height: number | null;
    width: number | null;
    length: number | null;
  };
  /** D13.1 — galeria já ordenada (primeira = principal). Só é buscada/passada quando `product` existe (mesma regra de sempre: imagem só na edição, nunca na criação — o path depende de um product_id real). */
  galleryImages?: ProductGalleryImage[];
  /** D19.1.2 — `null` = "estoque não controlado ainda" (D19.1.1 §8), nunca 0/ilimitado — os campos ficam em branco, nunca pré-preenchidos com um valor inventado. */
  inventory?: { stock_quantity: number; low_stock_threshold: number | null } | null;
  /** D20.6 Fase 3.3 — opções+valores já cadastrados, mesma regra de galleryImages: só existe quando `product` existe (opções são configuradas depois do produto salvo, nunca na criação). */
  initialOptions?: ProductOptionWithValues[];
  /** D20.6 Fase 3.3 — variantes já geradas, mesma regra acima. */
  initialVariants?: ProductVariantRow[];
  /** JON-272 parte B — só na edição: quem pode criar produto vê "Duplicar produto" na barra de cima. */
  canDuplicate?: boolean;
  /** JON-273 B — atalho "Simular preço" (só com `margin.view` e o recurso no plano). Abre em outra aba para não perder o que foi digitado. */
  calculatorHref?: string;
  /** JON-272 parte B — "Salvar e cadastrar outro": a categoria do produto que acabou de ser salvo, já escolhida no formulário novo. */
  initialCategoryId?: string;
}

/** Página dedicada (não modal) — igual ao padrão de `vexo_adicionar_produto_desktop` (Stitch), que mostra "Adicionar Produto" como página própria com "Voltar", diferente de categorias (modal inline). */
export function ProductForm({ categories, product, galleryImages, inventory, initialOptions, initialVariants, canDuplicate, initialCategoryId, calculatorHref }: ProductFormProps) {
  const router = useRouter();
  const action = product ? updateProductAction : createProductAction;
  const [state, formAction] = useActionState(action, initialProductState);

  // D20.7 — id do produto para o resto do formulário usar: o já existente
  // (edição), ou o que `createProductAction` acabou de devolver (criação
  // recém-concluída nesta mesma instância do componente — a Action não
  // redireciona mais sozinha, ver features/products/actions.ts). Nenhuma
  // navegação de página acontece só por causa disso — é o que permite
  // `ProductGalleryUploader`/`ProductOptionsEditor`/`VariantsTable`
  // continuarem com os MESMOS dados staged (um `File` selecionado, ou
  // opções/valores/variantes montados em memória) já preenchidos.
  const effectiveProductId = product?.id ?? (state.status === "success" ? state.productId : undefined);
  const justCreated = !product && state.status === "success" && Boolean(state.productId);
  const hasNavigatedRef = useRef(false);
  // JON-272 parte C — cancela a "nova tentativa" de navegação quando este formulário desmonta (ver navigation-retry.ts).
  const cancelNavigationRetryRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelNavigationRetryRef.current?.(), []);
  // JON-272 parte B — qual botão enviou ("Publicar produto" abre a edição; "Salvar e cadastrar outro" reabre o formulário vazio) e a categoria
  // escolhida nesse momento (o formulário novo a mantém). Ref para os callbacks assíncronos; estado só para o rótulo do botão tocado.
  const intentRef = useRef<SubmitIntent>("publish");
  const keptCategoryRef = useRef("");
  const [intent, setIntent] = useState<SubmitIntent>("publish");
  function recordSubmit(next: SubmitIntent, event: React.MouseEvent<HTMLButtonElement>) {
    intentRef.current = next;
    setIntent(next);
    const select = event.currentTarget.form?.elements.namedItem("categoryId");
    keptCategoryRef.current = select instanceof HTMLSelectElement ? select.value : "";
  }
  const [gallerySettled, setGallerySettled] = useState(false);
  const [galleryUploadsHadFailure, setGalleryUploadsHadFailure] = useState(false);

  // D20.6 Fase 3.3 — estado "levantado" para ProductForm: ProductOptionsEditor
  // e VariantsTable são dois componentes independentes (cada um com seu
  // próprio useState interno, Fases 3.1/3.2), mas VariantsTable precisa do
  // nome/posição ATUAL de cada opção/valor para montar o rótulo da
  // combinação (ex.: "Preto / P"). Sem isto, renomear um valor em
  // ProductOptionsEditor e gerar variantes na sequência mostraria o rótulo
  // antigo até a página recarregar — nunca um bug de dado (a geração no
  // servidor sempre lê o estado real do banco), só um rótulo desatualizado
  // na tela. `onOptionsChange` (Fase 3.3, prop opcional/aditiva) mantém as
  // duas visões sincronizadas sem precisar de contexto/store global.
  //
  // D20.8 — a MESMA lista `options` agora também serve de estado staged
  // (opções/valores montados ANTES do primeiro save, quando `product` é
  // undefined): `ProductOptionsEditor`/`VariantsTable` decidem sozinhos,
  // por `productId`, se leem/escrevem via Server Action ou só localmente
  // (nunca uma segunda árvore de estado paralela). `stagedVariants` é o
  // equivalente para a tabela de variantes — só relevante antes do save,
  // vazio depois (a edição usa `initialVariants`, sem mudança).
  const [options, setOptions] = useState<ProductOptionWithValues[]>(initialOptions ?? []);
  const [stagedVariants, setStagedVariants] = useState<ProductVariantRow[]>([]);
  // JON-222 rev4 — lista que a tabela mostra agora (edição e criação), para o aviso de "sem variante ativa".
  const [currentVariants, setCurrentVariants] = useState<ProductVariantRow[]>(initialVariants ?? []);
  const gap = product ? variantGap(options.length, currentVariants) : null;
  const gapCopy = gap ? variantGapCopy(gap, currentVariants.length) : null;

  // D20.8 — preço do produto precisa estar disponível em JS (não só no
  // DOM) para semear o preço-padrão de uma variante staged recém-gerada
  // (mesma regra de generateProductVariantsAction: preço da variante nova
  // = preço do produto) — único campo do formulário que passa a ser
  // controlado por esse motivo; todos os outros continuam `defaultValue`
  // (não controlados), sem mudança de comportamento.
  // JON-272 — estoque já vem com 1 na criação de um produto simples (quem vende uma peça não digita nada). Com opções/variações o estoque é de cada
  // variação: o 1 de padrão não vale e o campo do produto começa vazio, como sempre foi (nunca cria um saldo "do produto" ao lado dos das variações).
  // Se a pessoa digitou ela mesma, o que digitou fica.
  const [stockValue, setStockValue] = useState<string | null>(null);
  const [priceValue, setPriceValue] = useState(product?.price !== undefined ? String(product.price) : "");
  const defaultVariantPrice = Number(priceValue.replace(",", ".")) || 0;
  const stockShown = stockValue ?? (options.length > 0 ? "" : "1");

  // JON-272 — na criação só aparecem nome, preço, estoque e foto; o resto fica em "Mais detalhes", recolhido. Se o servidor recusar um
  // campo que está lá dentro (código de barras repetido, peso inválido…), abre sozinho: nunca esconde o erro de quem tentou publicar.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [seenState, setSeenState] = useState(state);
  if (state !== seenState) {
    setSeenState(state);
    if (!product && HIDDEN_FIELD_KEYS.some((key) => state.fieldErrors?.[key])) setDetailsOpen(true);
  }

  const [configPersistState, setConfigPersistState] = useState<{
    status: ConfigPersistStatus;
    message?: string;
    progress: StagedConfigProgress;
  }>({ status: "idle", progress: emptyStagedConfigProgress() });

  // D20.8/D20.7 — refs (não state) para as duas condições de "pode
  // navegar": lidas dentro de callbacks assíncronos que podem retomar
  // depois de várias renderizações (mesmo motivo de hasNavigatedRef já
  // existente) — um `useState` lido por uma closure antiga poderia ficar
  // desatualizado; um ref lido a qualquer momento reflete sempre o valor
  // mais recente.
  const gallerySettledRef = useRef(false);
  const galleryHasFailureRef = useRef(false);
  const configStatusRef = useRef<ConfigPersistStatus>("idle");

  /** D20.7/D20.8 — só navega quando TODO staging pendente (imagens E opções/valores/variantes) chegou a um estado terminal sem falha — nunca antes, nunca com uma falha pendente (o lojista precisa ver o que falhou e poder tentar de novo, ainda nesta tela). */
  function attemptNavigate() {
    if (hasNavigatedRef.current || !effectiveProductId) return;
    const status = computeSaveStatus({
      isEditMode: false,
      justCreated: true,
      gallerySettled: gallerySettledRef.current,
      galleryHasFailure: galleryHasFailureRef.current,
      configStatus: configStatusRef.current,
      stockSaveFailed: state.stockSaveFailed,
    });
    if (status !== "done") return;
    hasNavigatedRef.current = true;
    const target =
      intentRef.current === "another"
        ? `/painel/produtos/novo?salvo=${effectiveProductId}${keptCategoryRef.current ? `&categoria=${keptCategoryRef.current}` : ""}`
        : `/painel/produtos/${effectiveProductId}/editar`;
    const formLocation = window.location.pathname + window.location.search;
    router.push(target);
    // Uma atualização do servidor ainda em curso (revalidate das ações de
    // variação) pode descartar a navegação client-side. Só se ESTE formulário
    // ainda estiver montado (a navegação foi descartada), tenta de novo. A
    // tentativa é cancelada ao desmontar: sem isso, quem voltava e abria
    // "Adicionar produto" dentro dos 2 s era levado para o produto anterior
    // (a URL era a mesma, a tela era outra). Ver navigation-retry.ts (JON-272 C).
    cancelNavigationRetryRef.current?.();
    cancelNavigationRetryRef.current = scheduleNavigationRetry({
      target,
      formLocation,
      delayMs: 2000,
      readLocation: () => window.location.pathname + window.location.search,
      replace: (to) => router.replace(to),
    });
  }

  /** D20.7 — chamado toda vez que uma rodada de envio dos arquivos pendentes de ProductGalleryUploader termina. */
  function handleGalleryUploadsSettled({ hasPending }: { hasPending: boolean }) {
    gallerySettledRef.current = true;
    galleryHasFailureRef.current = hasPending;
    setGallerySettled(true);
    setGalleryUploadsHadFailure(hasPending);
    attemptNavigate();
  }

  /**
   * D20.8 — depois que `createProductAction` devolve um `productId` real,
   * persiste as opções/valores/variantes staged usando as MESMAS Server
   * Actions de D20.6 (persist-staged-configuration.ts). Nunca recria o
   * produto (ele já existe); numa falha, o progresso já feito fica
   * guardado em `configPersistState.progress` — uma nova chamada com o
   * MESMO progress (retry, "Tentar novamente") pula tudo que já foi
   * persistido, nunca duplica nada.
   */
  async function runConfigPersistence(pid: string) {
    if (options.length === 0) {
      configStatusRef.current = "success";
      setConfigPersistState((s) => ({ ...s, status: "success", message: undefined }));
      attemptNavigate();
      return;
    }

    configStatusRef.current = "pending";
    setConfigPersistState((s) => ({ ...s, status: "pending", message: undefined }));
    const result = await persistStagedProductConfiguration({
      productId: pid,
      stagedOptions: options,
      stagedVariants,
      progress: configPersistState.progress,
    });
    configStatusRef.current = result.status;
    setConfigPersistState({ status: result.status, message: result.message, progress: result.progress });
    attemptNavigate();
  }

  function handleRetryConfigPersistence() {
    if (!effectiveProductId) return;
    void runConfigPersistence(effectiveProductId);
  }

  const previousProductIdForConfigRef = useRef(effectiveProductId);
  useEffect(() => {
    if (effectiveProductId && !previousProductIdForConfigRef.current) {
      void runConfigPersistence(effectiveProductId);
    }
    previousProductIdForConfigRef.current = effectiveProductId;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dispara só na transição undefined→definido (guardada por previousProductIdForConfigRef); `options`/`stagedVariants`/`runConfigPersistence` de propósito fora das deps, a leitura relevante é sempre a do render corrente (mesmo padrão do efeito de transição de productId em ProductGalleryUploader, D20.7).
  }, [effectiveProductId]);

  // D20.9.1 — B1: "Produto salvo" só é verdade depois que imagens (D20.7) E
  // opções/valores/variantes (D20.8) terminam, nunca só porque
  // createProductAction retornou sucesso — ver features/products/
  // save-status.ts para a derivação em si (pura, testada isoladamente).
  const saveStatus = computeSaveStatus({
    stockSaveFailed: state.stockSaveFailed,
    isEditMode: Boolean(product),
    justCreated,
    gallerySettled,
    galleryHasFailure: galleryUploadsHadFailure,
    configStatus: configPersistState.status,
  });
  const isSavingCritically = isCriticalSaveInProgress(saveStatus);

  // Rede de segurança contra corrida: o retorno da galeria pode ter sido
  // criado num render em que o produto ainda não tinha id, e as variações
  // podem terminar antes dele; nesse caso nenhum callback navegava, embora a
  // tela já mostrasse "Produto salvo". Quando o estado derivado chega a
  // "done", navega (hasNavigatedRef impede navegar duas vezes).
  useEffect(() => {
    if (!product && saveStatus === "done") attemptNavigate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- attemptNavigate é recriada a cada render e lê refs; o gatilho é só a mudança de saveStatus.
  }, [saveStatus]);

  // D20.9.1 — B2: enquanto a persistência crítica pós-criação estiver em
  // andamento (opções/valores/variantes/imagens ainda salvando), um
  // fechamento de aba/reload/navegação para outro site precisa de uma
  // confirmação explícita do navegador — `beforeunload` nunca dispara para
  // uma navegação client-side do próprio Next.js (router.push), só para
  // sair do app de verdade, então nunca interfere no redirect automático
  // de `attemptNavigate` quando tudo terminar com sucesso. Mensagem
  // customizada não é garantida por nenhum navegador moderno (todos usam o
  // texto padrão deles) — `event.preventDefault()`/`returnValue` é o
  // suficiente para acionar esse prompt nativo.
  useEffect(() => {
    if (!isSavingCritically) return;
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isSavingCritically]);

  /** D20.9.1 — B2: navegação interna controlada pelo próprio app (o único link "Voltar" deste formulário) — intercepta e confirma com o lojista antes de sair, só enquanto `isSavingCritically`. Fora desse estado, o Link navega normalmente, sem nenhuma mudança de comportamento. */
  function handleBackLinkClick(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!isSavingCritically) return;
    event.preventDefault();
    const confirmed = window.confirm("Este produto ainda está sendo salvo. Deseja realmente sair?");
    if (confirmed) router.push("/painel/produtos");
  }

  const nameField = (
    <TextField
      defaultValue={product?.name}
      error={state.fieldErrors?.name}
      icon="inventory_2"
      id="name"
      label="Nome do produto"
      name="name"
      placeholder="Ex: Camiseta Premium Algodão"
    />
  );

  const descriptionField = (
    <TextareaField
      defaultValue={product?.description ?? undefined}
      error={state.fieldErrors?.description}
      id="description"
      label="Descrição"
      name="description"
      rows={5}
    />
  );

  const categoryField = (
    <SelectField
      defaultValue={product?.category_id ?? initialCategoryId ?? ""}
      error={state.fieldErrors?.categoryId}
      id="categoryId"
      label="Categoria"
      name="categoryId"
      options={[{ value: "", label: "Sem categoria" }, ...categories.map((c) => ({ value: c.id, label: c.name }))]}
      placeholder="Selecione uma categoria"
    />
  );

  const priceField = (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="font-label text-label-md text-on-surface-variant" htmlFor="price">
          Preço de venda
        </label>
        {/* Na mesma linha do rótulo: não acrescenta altura, então o "Publicar produto" continua na primeira tela a 360×800 (JON-272). */}
        {calculatorHref ? (
          <a className="font-label text-label-sm text-primary underline-offset-2 hover:underline" data-testid="product-form-simulate-price" href={calculatorHref} rel="noopener" target="_blank">
            Simular preço<span className="sr-only"> (abre em outra aba)</span>
          </a>
        ) : null}
      </div>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 font-label text-label-md text-on-surface-variant">
          R$
        </span>
        <input
          className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest py-2.5 pl-10 pr-3 font-body text-body-sm text-on-surface focus:outline-none"
          id="price"
          min="0"
          name="price"
          onChange={(e) => setPriceValue(e.target.value)}
          placeholder="0,00"
          required
          step="0.01"
          type="number"
          value={priceValue}
        />
      </div>
      {state.fieldErrors?.price ? (
        <p className="text-label-sm text-error">{state.fieldErrors.price}</p>
      ) : null}
    </div>
  );

  const promoField = (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-on-surface-variant" htmlFor="promotionalPrice">
        Preço promocional (opcional)
      </label>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 font-label text-label-md text-on-surface-variant">
          R$
        </span>
        <input
          className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest py-2.5 pl-10 pr-3 font-body text-body-sm text-on-surface focus:outline-none"
          defaultValue={product?.promotional_price ?? undefined}
          id="promotionalPrice"
          min="0"
          name="promotionalPrice"
          placeholder="0,00"
          step="0.01"
          type="number"
        />
      </div>
      {state.fieldErrors?.promotionalPrice ? (
        <p className="text-label-sm text-error">{state.fieldErrors.promotionalPrice}</p>
      ) : null}
    </div>
  );

  const skuField = (
    <TextField
      defaultValue={product?.sku ?? undefined}
      error={state.fieldErrors?.sku}
      icon="qr_code_2"
      id="sku"
      label="SKU (opcional)"
      name="sku"
      placeholder="Ex: CAM-PRM-ALG"
    />
  );

  const barcodeField = (
    <TextField
      defaultValue={product?.barcode ?? undefined}
      error={state.fieldErrors?.barcode}
      icon="barcode"
      id="barcode"
      label="Código de barras (opcional)"
      name="barcode"
      placeholder="Ex: 7891234567890"
      required={false}
    />
  );

  const stockField = (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-on-surface-variant" htmlFor="stockQuantity">
        Quantidade em estoque
      </label>
      <input
        className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
        {...(product ? { defaultValue: inventory?.stock_quantity } : { value: stockShown, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setStockValue(e.target.value) })}
        id="stockQuantity"
        min="0"
        name="stockQuantity"
        placeholder="Ex: 20"
        step="1"
        type="number"
      />
      {state.fieldErrors?.stockQuantity ? (
        <p className="text-label-sm text-error">{state.fieldErrors.stockQuantity}</p>
      ) : null}
    </div>
  );

  const lowStockField = (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-on-surface-variant" htmlFor="lowStockThreshold">
        Avisar quando o estoque atingir (opcional)
      </label>
      <input
        className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
        defaultValue={inventory?.low_stock_threshold ?? undefined}
        id="lowStockThreshold"
        min="0"
        name="lowStockThreshold"
        placeholder="Ex: 5"
        step="1"
        type="number"
      />
      {state.fieldErrors?.lowStockThreshold ? (
        <p className="text-label-sm text-error">{state.fieldErrors.lowStockThreshold}</p>
      ) : null}
    </div>
  );

  const weightField = (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-on-surface-variant" htmlFor="weight">
        Peso (kg)
      </label>
      <input
        className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
        defaultValue={product?.weight ?? undefined}
        id="weight"
        min="0.001"
        name="weight"
        placeholder="Ex: 0,50"
        step="0.001"
        type="number"
      />
      {state.fieldErrors?.weight ? <p className="text-label-sm text-error">{state.fieldErrors.weight}</p> : null}
    </div>
  );

  const heightField = (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-on-surface-variant" htmlFor="height">
        Altura (cm)
      </label>
      <input
        className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
        defaultValue={product?.height ?? undefined}
        id="height"
        min="0.01"
        name="height"
        placeholder="Ex: 10,00"
        step="0.01"
        type="number"
      />
      {state.fieldErrors?.height ? <p className="text-label-sm text-error">{state.fieldErrors.height}</p> : null}
    </div>
  );

  const widthField = (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-on-surface-variant" htmlFor="width">
        Largura (cm)
      </label>
      <input
        className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
        defaultValue={product?.width ?? undefined}
        id="width"
        min="0.01"
        name="width"
        placeholder="Ex: 15,00"
        step="0.01"
        type="number"
      />
      {state.fieldErrors?.width ? <p className="text-label-sm text-error">{state.fieldErrors.width}</p> : null}
    </div>
  );

  const lengthField = (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-on-surface-variant" htmlFor="length">
        Comprimento (cm)
      </label>
      <input
        className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
        defaultValue={product?.length ?? undefined}
        id="length"
        min="0.01"
        name="length"
        placeholder="Ex: 20,00"
        step="0.01"
        type="number"
      />
      {state.fieldErrors?.length ? <p className="text-label-sm text-error">{state.fieldErrors.length}</p> : null}
    </div>
  );

  const galleryBlock = (
    <>
      <ProductGalleryUploader
        compact={!product}
        initialImages={galleryImages ?? []}
        onUploadsSettled={!product ? handleGalleryUploadsSettled : undefined}
        productId={effectiveProductId}
      />
      {justCreated && galleryUploadsHadFailure ? (
        <p className="mt-3 font-body text-body-sm text-on-surface-variant" role="status">
          Produto criado, mas algumas imagens não foram enviadas — veja acima.
        </p>
      ) : null}
    </>
  );

  const optionsSection = (
    <section className="mt-6 rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6">
      <h2 className="mb-2 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
        <Icon name="tune" size={24} className="text-primary" />
        Opções do produto
      </h2>
      <p className="mb-6 font-body text-body-sm text-on-surface-variant">
        Opcional. Adicione opções e valores para gerar automaticamente as variações deste produto — produtos simples, sem nenhuma
        opção, continuam funcionando exatamente como antes.
      </p>
      <ProductOptionsEditor
        initialOptions={options}
        onOptionsChange={setOptions}
        onStagedOptionsChange={setOptions}
        productId={product?.id}
        stagedOptions={options}
      />
    </section>
  );

  const variantsSection = (
    <section className="mt-6 scroll-mt-24 rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6" id={VARIANTS_SECTION_ID}>
      <VariantsTable
        defaultPrice={defaultVariantPrice}
        initialOptions={options}
        initialVariants={initialVariants ?? []}
        onCurrentVariantsChange={setCurrentVariants}
        onVariantsChange={setStagedVariants}
        productId={product?.id}
        variants={stagedVariants}
      />
    </section>
  );

  const saveButton = (
    <SaveButton
      disabled={justCreated}
      fullWidth={!product}
      intent={product ? undefined : "publish"}
      label={product || intent === "publish" ? saveButtonLabel(saveStatus) : "Publicar produto"}
      onPress={product ? undefined : (event) => recordSubmit("publish", event)}
      pendingLabel={product ? "Salvando…" : "Publicando…"}
    />
  );
  const saveAndAnotherButton = product ? null : (
    <SaveButton
      disabled={justCreated}
      fullWidth
      intent="another"
      label={intent === "another" ? saveButtonLabel(saveStatus) : "Salvar e cadastrar outro"}
      onPress={(event) => recordSubmit("another", event)}
      pendingLabel="Salvando…"
    />
  );

  return (
    <form action={formAction} noValidate>
      {product ? <input name="productId" type="hidden" value={product.id} /> : null}

      <div className={`sticky top-16 in-data-[menu-format=c]:md:top-[6.75rem] z-10 -mx-margin-mobile ${product ? "mb-8" : "mb-6 md:mb-8"} flex items-center justify-between gap-4 border-b border-outline-variant bg-surface/95 px-margin-mobile py-4 backdrop-blur-md md:-mx-margin-desktop md:px-margin-desktop`}>
        <div className="flex items-center gap-4">
          <Link
            className="flex items-center gap-1 text-on-surface-variant transition-colors hover:text-primary"
            href="/painel/produtos"
            onClick={handleBackLinkClick}
          >
            <Icon name="arrow_back" size={22} />
            <span className="font-label text-label-md">Voltar</span>
          </Link>
          <div className="hidden h-6 w-px bg-outline-variant md:block" />
          <h1 className={product ? "hidden font-headline text-headline-sm text-on-surface md:block" : "font-headline text-headline-sm text-on-surface"}>
            {product ? "Editar produto" : "Adicionar produto"}
          </h1>
        </div>
        {/* JON-272 — na edição o botão continua na barra fixa; na criação ele vem logo depois dos campos (abaixo), onde o polegar termina de preencher. */}
        {product ? (
          canDuplicate ? (
            <div className="flex items-center gap-2">
              <DuplicateProductButton productId={product.id} />
              {saveButton}
            </div>
          ) : (
            saveButton
          )
        ) : null}
      </div>

      {justCreated && state.stockSaveFailed ? (
        <p className="mb-6 rounded-lg border border-error/30 bg-error-container/10 p-4 font-body text-body-sm text-error" role="alert">
          Produto criado, mas o estoque não foi salvo. Não cadastre o produto novamente.{" "}
          <Link className="underline" href={`/painel/produtos/${effectiveProductId}/editar`}>Abrir edição para corrigir o estoque</Link>
        </p>
      ) : null}

      {/* D20.9.1 — B1: feedback visual explícito, distinto do rótulo do botão, enquanto imagens/opções/valores/variantes ainda estão sendo persistidas depois da criação do produto. */}
      {isSavingCritically ? (
        <div className="-mt-4 mb-6 flex items-center gap-2 rounded-lg border border-outline-variant/30 bg-surface-container-lowest px-4 py-2" role="status">
          <Icon name="progress_activity" size={18} spin className="text-primary" />
          <p className="font-body text-body-sm text-on-surface-variant">
            Salvando produto — imagens, opções e variantes ainda estão sendo configuradas. Não feche nem saia desta página.
          </p>
        </div>
      ) : null}

      {gapCopy ? (
        <div
          className="mb-6 flex flex-col gap-2 rounded-lg border-2 border-error/50 bg-error-container p-4 text-on-error-container sm:flex-row sm:items-center sm:justify-between"
          data-gap={gap ?? undefined}
          data-testid="product-variant-gap"
          role="status"
        >
          <div className="flex min-w-0 items-start gap-2">
            <Icon name="warning" size={24} className="mt-0.5 shrink-0" />
            <p className="min-w-0 font-body text-body-md">
              <strong>{gapCopy.label}.</strong> {gapCopy.detail}
            </p>
          </div>
          <a className="shrink-0 rounded-lg border border-current px-4 py-2 text-center font-label text-label-md" href={`#${VARIANTS_SECTION_ID}`}>
            {gapCopy.action}
          </a>
        </div>
      ) : null}

      {product ? (
        <>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <section className="rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6">
            <h2 className="mb-6 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
              <Icon name="info" size={24} className="text-primary" />
              Informações básicas
            </h2>
            <div className="flex flex-col gap-4">
                {nameField}
                {descriptionField}
                {categoryField}
            </div>
          </section>

          <section className="rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6">
            <h2 className="mb-6 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
              <Icon name="image" size={24} className="text-primary" />
              Mídia
            </h2>
            {/*
              D20.7 — antes só disponível na edição (o path do Storage
              dependia de um product_id real). Agora sempre renderizado:
              sem produto ainda, `ProductGalleryUploader` guarda os
              arquivos localmente (preview, reorder, principal, tudo sem
              rede); assim que `effectiveProductId` existir (produto
              criado nesta mesma instância do formulário, sem navegar), o
              próprio componente envia o que foi selecionado.
            */}
            {galleryBlock}
          </section>
        </div>

        <div className="flex flex-col gap-6">
          <section className="rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6">
            <h2 className="mb-6 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
              <Icon name="payments" size={24} className="text-primary" />
              Precificação
            </h2>
            <div className="flex flex-col gap-4">
                {priceField}
                {promoField}
            </div>
          </section>

          <section className="rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6">
            <h2 className="mb-6 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
              <Icon name="tag" size={24} className="text-primary" />
              SKU
            </h2>
            {skuField}
            <div className="mt-4">
              {barcodeField}
            </div>
          </section>

          {/*
            D19.1.2 — ambos opcionais, de propósito: deixar em branco
            (na criação, ou apagando o valor na edição) significa "não
            controlar estoque deste produto" (D19.1.1 §8) — o produto
            continua vendendo normalmente, sem checagem nenhuma. Só
            preencher `stockQuantity` liga o controle real (checagem +
            decremento atômico no checkout).
          */}
          <section className="rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6">
            <h2 className="mb-6 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
              <Icon name="inventory" size={24} className="text-primary" />
              Estoque
            </h2>
            <p className="mb-4 font-body text-body-sm text-on-surface-variant">
              Opcional. Deixe em branco para não controlar o estoque deste produto.
            </p>
            <div className="flex flex-col gap-4">
                {stockField}
                {lowStockField}
            </div>
          </section>

          {/*
            D3.2-B Ponto 2A — todos opcionais, de propósito: um produto sem
            peso/dimensões continua válido em todo o resto do sistema (catálogo,
            carrinho, checkout, pedidos) — só fica de fora de uma futura cotação
            por transportadora enquanto esses campos não forem preenchidos. Sem
            `max`: nenhum teto foi confirmado nesta etapa (auditoria D3.2-B Ponto
            2A). `step="0.01"`/`"0.001"` permite casas decimais; `min="0.01"`/
            `"0.001"` só ajuda a UI a não sugerir 0 — a validação real (rejeitar
            0/negativo) é sempre do servidor (schema Zod + CHECK no banco), nunca
            só do navegador.
          */}
          <section className="rounded-lg border border-surface-container-highest bg-surface-container-lowest p-6">
            <h2 className="mb-6 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
              <Icon name="scale" size={24} className="text-primary" />
              Peso e dimensões
            </h2>
            <p className="mb-4 font-body text-body-sm text-on-surface-variant">
              Opcional. Usado futuramente para calcular o frete por transportadora.
            </p>
            <div className="flex flex-col gap-4">
                {weightField}
                {heightField}
                {widthField}
                {lengthField}
            </div>
          </section>
        </div>
      </div>

      {/*
        D20.8 — antes só disponível na edição (as linhas de
        product_options/product_variants dependiam de um product_id
        real). Agora sempre renderizado: sem produto ainda,
        `ProductOptionsEditor`/`VariantsTable` guardam opções/valores/
        variantes localmente (`options`/`stagedVariants` acima); assim
        que `effectiveProductId` existir (produto criado nesta mesma
        instância do formulário, sem navegar), a persistência roda
        automaticamente (`runConfigPersistence`) usando as mesmas Server
        Actions de sempre.
      */}
      {optionsSection}

      {variantsSection}
        </>
      ) : (
        <>
      <div className="mx-auto w-full max-w-2xl">
      <div className="flex flex-col gap-4 rounded-lg border border-surface-container-highest bg-surface-container-lowest p-4 sm:p-6">
        {nameField}
        <div className="grid grid-cols-2 gap-3">
          {priceField}
          {stockField}
        </div>
        <div className="flex flex-col gap-1.5">
          <p className="font-label text-label-md text-on-surface-variant" id="product-photo-label">
            Foto do produto
          </p>
          {galleryBlock}
        </div>
      </div>

      <details
        className="group mt-4 rounded-lg border border-surface-container-highest bg-surface-container-lowest"
        data-testid="product-more-details"
        onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        open={detailsOpen}
      >
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-label text-label-md text-on-surface sm:px-6 [&::-webkit-details-marker]:hidden">
          <span>
            Mais detalhes
            <span className="ml-2 font-body text-body-sm text-on-surface-variant">descrição, categoria, SKU, peso, variações</span>
          </span>
          <Icon className="shrink-0 text-on-surface-variant transition-transform group-open:rotate-180" name="keyboard_arrow_down" />
        </summary>
        <div className="flex flex-col gap-4 border-t border-surface-container-highest p-4 sm:p-6">
          {descriptionField}
          {categoryField}
          {promoField}
          {skuField}
          {barcodeField}
          {lowStockField}
          <div className="grid grid-cols-2 gap-3">
            {weightField}
            {heightField}
            {widthField}
            {lengthField}
          </div>
          {optionsSection}
          {variantsSection}
        </div>
      </details>

      <div className="mt-6 flex flex-col gap-3">
          {saveButton}
          {saveAndAnotherButton}
        </div>
      </div>
        </>
      )}

      {/* D20.8 — só depois de uma criação (justCreated): o produto já existe (nunca é recriado/apagado por isto), mas a configuração de opções/valores/variantes staged ainda não foi concluída — nunca escondido, sempre com um jeito de tentar de novo ou seguir para a edição manualmente. */}
      {justCreated && configPersistState.status === "error" ? (
        <div className="mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-error/30 bg-error-container/10 px-4 py-2">
          <p className="font-body text-body-sm text-error" role="alert">
            Produto criado, mas a configuração de opções/variantes não foi concluída — {configPersistState.message ?? "tente novamente."}
          </p>
          <button
            className="font-label text-label-sm text-error underline"
            onClick={handleRetryConfigPersistence}
            type="button"
          >
            Tentar novamente
          </button>
          {effectiveProductId ? (
            <Link className="font-label text-label-sm text-primary underline" href={`/painel/produtos/${effectiveProductId}/editar`}>
              Ir para edição agora
            </Link>
          ) : null}
        </div>
      ) : null}

      {state.status === "error" && state.message ? (
        <p className="mt-6 rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 font-body text-body-sm text-error" role="alert">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
