import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { BrandMark } from "@/components/ui/brand-mark";
import { FunctionGroupSection } from "@/components/marketing/function-group-section";
import { MarketingHeader } from "@/components/marketing/marketing-header";
import { PricingSection } from "@/components/marketing/pricing-section";
import { SaleProfitPreview, StockPreview } from "@/components/marketing/product-preview";
import { listPublicPlans } from "@/features/commercial/public-plans";
import { getGroup } from "@/features/marketing/site-functions";

const TITLE = "Only Seller — Venda no site e no balcão com um estoque só";
const DESCRIPTION =
  "Loja online, balcão, estoque, compras, expedição e lucro por venda no mesmo painel. Marketplaces em homologação. Teste grátis.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  // `openGraph` da página substitui o do layout inteiro (mesclagem rasa): repete tipo, idioma e nome do site.
  openGraph: {
    type: "website",
    locale: "pt_BR",
    siteName: "Only Seller",
    title: TITLE,
    description: DESCRIPTION,
    url: "/",
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

// Planos podem mudar a qualquer momento no Painel MASTER — mesma
// justificativa de `app/loja/[slug]/page.tsx` para `force-dynamic`: a
// seção de preços consulta o banco a cada request, nunca fica presa a um
// snapshot gerado em build time.
export const dynamic = "force-dynamic";

const FAQ_ITEMS = [
  {
    question: "Como funciona o período de teste?",
    answer: "Você cria sua conta e sua loja fica disponível por um período de teste gratuito, sem precisar cadastrar um cartão de crédito.",
  },
  {
    question: "Já vende nos marketplaces?",
    answer:
      "Mercado Livre, Shopee e TikTok Shop estão no painel, mas em homologação: ainda não foram provados com uma conta real. Hoje o que funciona de ponta a ponta é a loja online e o balcão.",
  },
  {
    question: "Como o cliente paga?",
    answer:
      "No balcão você registra dinheiro e Pix. Na loja online o cliente pode enviar o pedido pelo WhatsApp e combinar o pagamento com você. O pagamento online pelo Mercado Pago está em homologação.",
  },
  {
    question: "Emite nota fiscal?",
    answer:
      "Ainda não prometemos a emissão. O que já existe é o acesso do seu contador, com exportação dos dados por competência.",
  },
  {
    question: "Posso usar meu próprio domínio?",
    answer:
      "Sim. Você pode começar com o endereço da Only Seller e, quando tiver um domínio próprio, configurá-lo no painel com validação de DNS.",
  },
  {
    question: "Tem limite de produtos cadastrados?",
    answer: "Cada plano tem seus próprios limites, definidos pela Only Seller e visíveis antes da assinatura.",
  },
];

const PRIMARY_CTA =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-brand-ink px-7 text-base font-semibold text-brand-ink-fg transition-[background-color,transform] duration-(--dur-state) hover:bg-brand-ink-raised active:scale-[0.97]";
const SECONDARY_CTA =
  "inline-flex min-h-12 items-center justify-center rounded-lg border-2 border-brand-paper px-7 text-base font-semibold text-brand-paper transition-[background-color,transform] duration-(--dur-state) hover:bg-brand-red-deep active:scale-[0.97]";

export default async function MarketingHomePage() {
  const plans = await listPublicPlans();
  const vender = getGroup("vender");
  const controlar = getGroup("controlar");
  const saber = getGroup("saber");
  const equipe = getGroup("equipe");

  return (
    <div className="overflow-x-hidden bg-app text-fg">
      <MarketingHeader hasPlans={plans.length > 0} />

      <main>
        {/* Abertura: a promessa, uma ação principal e a prova do produto */}
        <section aria-labelledby="titulo-principal" className="bg-brand-red px-5 pb-16 pt-12 text-brand-paper md:px-10 md:pb-24 md:pt-20" data-tone="red" id="inicio">
          <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[1.1fr_0.9fr]">
            <div>
              <h1 className="text-4xl font-bold leading-[1.04] tracking-tight sm:text-5xl lg:text-6xl" id="titulo-principal">
                Venda no site e no balcão com um estoque só
              </h1>
              <p className="mt-5 max-w-xl text-lg font-medium">
                Pedidos, caixa, estoque e lucro por venda no mesmo painel. Os marketplaces já estão lá, em homologação.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link className={PRIMARY_CTA} href="/cadastro">
                  Começar o teste grátis
                  <ArrowRight absoluteStrokeWidth aria-hidden="true" size={18} strokeWidth={2} />
                </Link>
                <a className={SECONDARY_CTA} href="#funcoes">
                  Ver o que já funciona
                </a>
              </div>
              <p className="mt-4 text-sm font-medium">Sem cartão de crédito para testar.</p>
            </div>
            <SaleProfitPreview />
          </div>
        </section>

        <FunctionGroupSection group={vender} id="funcoes" tone="paper" />
        <FunctionGroupSection aside={<StockPreview />} group={controlar} tone="ink" />
        <FunctionGroupSection group={saber} tone="red" />
        <FunctionGroupSection group={equipe} tone="paper" />

        <PricingSection plans={plans} />

        <section aria-labelledby="duvidas-titulo" className="bg-brand-paper px-5 py-16 text-brand-paper-fg md:px-10 md:py-24" data-tone="paper" id="duvidas">
          <div className="mx-auto max-w-3xl">
            <h2 className="text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl" id="duvidas-titulo">
              Dúvidas
            </h2>
            <div className="mt-10 divide-y divide-brand-paper-line border-y border-brand-paper-line">
              {FAQ_ITEMS.map((item) => (
                <details className="group py-1" key={item.question}>
                  <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 text-lg font-bold [&::-webkit-details-marker]:hidden">
                    {item.question}
                    <span aria-hidden="true" className="text-2xl font-medium leading-none group-open:hidden">+</span>
                    <span aria-hidden="true" className="hidden text-2xl font-medium leading-none group-open:inline">−</span>
                  </summary>
                  <p className="pb-5 text-base text-brand-paper-muted">{item.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section aria-labelledby="chamada-final" className="bg-brand-red px-5 py-20 text-brand-paper md:px-10 md:py-28" data-tone="red">
          <div className="mx-auto max-w-6xl">
            <h2 className="max-w-3xl text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl" id="chamada-final">
              Comece pelo estoque. O resto se encaixa.
            </h2>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link className={PRIMARY_CTA} href="/cadastro">
                Começar o teste grátis
                <ArrowRight absoluteStrokeWidth aria-hidden="true" size={18} strokeWidth={2} />
              </Link>
              <Link className={SECONDARY_CTA} href="/login">
                Já tenho conta
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-brand-ink px-5 py-14 text-brand-ink-fg md:px-10">
        <div className="mx-auto grid max-w-6xl grid-cols-2 gap-8 md:grid-cols-4">
          <div className="col-span-2">
            <div style={{ ["--logo-ink" as string]: "rgb(var(--color-brand-ink-fg))" }}>
              <BrandMark />
            </div>
            <p className="mt-4 max-w-xs text-sm text-brand-ink-muted">
              Plataforma para vender no site e no balcão com um estoque só.
            </p>
          </div>
          <nav aria-label="Rodapé: produto e conta" className="flex flex-col gap-1 text-sm">
            <a className="inline-flex min-h-11 items-center font-semibold hover:underline" href="#funcoes">Funções</a>
            {plans.length > 0 ? (
              <a className="inline-flex min-h-11 items-center font-semibold hover:underline" href="#planos">Planos</a>
            ) : null}
            <Link className="inline-flex min-h-11 items-center font-semibold hover:underline" href="/login">Entrar</Link>
            <Link className="inline-flex min-h-11 items-center font-semibold hover:underline" href="/cadastro">Criar conta</Link>
          </nav>
          <nav aria-label="Rodapé: legal" className="flex flex-col gap-1 text-sm">
            <Link className="inline-flex min-h-11 items-center font-semibold hover:underline" href="/termos">Termos de Uso</Link>
            <Link className="inline-flex min-h-11 items-center font-semibold hover:underline" href="/privacidade">Privacidade</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
