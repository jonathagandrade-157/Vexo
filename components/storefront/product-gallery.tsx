"use client";

import Image from "next/image";
import { useRef, useState } from "react";

import type { ProductGalleryLayout } from "@/features/storefront/product-page-layout";

type GalleryImage = { id: string; url: string };

/**
 * D13.1 — componente ÚNICO compartilhado pelos 5 templates de storefront.
 * 0 imagens: placeholder. 1 imagem: só a foto, na largura da coluna.
 *
 * JON-222 ordem visual 3 — com 2+ fotos, no celular sempre o carrossel
 * deslizável nativo (encaixe, funciona sem JavaScript) com contador "1 / N".
 * No computador, conforme o modelo (`features/storefront/product-page-layout.ts`):
 * - thumbs: foto grande e miniaturas embaixo;
 * - wide: foto larga (paisagem) e miniaturas embaixo;
 * - carousel: o mesmo carrossel, com botões de anterior/próxima;
 * - pair: fotos duas a duas, lado a lado.
 *
 * Prioridade da foto principal (correção): com 2+ fotos há uma versão para o
 * celular e outra para o computador, e só uma aparece em cada largura. Sem
 * `preload` (que baixaria as duas): ficam com o `loading="lazy"` padrão — a
 * oculta não é baixada — e `fetchPriority="high"` na primeira de cada uma. Com
 * 1 foto, a mesma imagem serve às duas larguras e usa `preload`.
 */
export function ProductGallery({ images, productName, layout = "thumbs" }: { images: GalleryImage[]; productName: string; layout?: ProductGalleryLayout }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selected = images[selectedIndex] ?? images[0];
  const singleAspect = layout === "wide" ? "aspect-square md:aspect-[4/3]" : "aspect-square";

  if (images.length === 0) {
    return (
      <div className={`relative ${singleAspect} overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low`} data-testid="product-gallery">
        <div className="flex h-full w-full items-center justify-center">
          <span aria-hidden="true" className="material-symbols-outlined text-6xl text-outline">
            image
          </span>
        </div>
      </div>
    );
  }

  if (images.length === 1) {
    return (
      <div className={`relative ${singleAspect} overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low`} data-gallery-layout={layout} data-testid="product-gallery">
        <Image alt={productName} className="object-cover" fill preload sizes="(min-width: 768px) 60vw, 100vw" src={images[0]!.url} />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-gallery-layout={layout} data-testid="product-gallery">
      <Carousel desktop={layout === "carousel"} images={images} productName={productName} />

      {layout === "pair" ? (
        <div className="hidden grid-cols-2 gap-3 md:grid" data-testid="product-gallery-pair">
          {images.map((image, index) => (
            <div className="relative aspect-[3/4] overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low" key={image.id}>
              <Image alt={index === 0 ? productName : `${productName}, foto ${index + 1}`} className="object-cover" fill sizes="30vw" src={image.url} />
            </div>
          ))}
        </div>
      ) : null}

      {layout === "thumbs" || layout === "wide" ? (
        <div className="hidden flex-col gap-3 md:flex">
          <div className={`relative ${layout === "wide" ? "aspect-[4/3]" : "aspect-square"} overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low`}>
            <Image alt={productName} className="object-cover" fetchPriority={selectedIndex === 0 ? "high" : undefined} fill sizes="60vw" src={selected!.url} />
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1" data-testid="product-gallery-thumbs">
            {images.map((image, index) => (
              <button
                aria-current={index === selectedIndex}
                aria-label={`Ver imagem ${index + 1} de ${images.length}`}
                className={
                  index === selectedIndex
                    ? "relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border-2 border-[var(--store-primary)]"
                    : "relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-outline-variant/30 opacity-70 transition-opacity hover:opacity-100"
                }
                key={image.id}
                onClick={() => setSelectedIndex(index)}
                type="button"
              >
                <Image alt="" className="object-cover" fill sizes="64px" src={image.url} />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Carrossel nativo com contador; `desktop` o mantém também no computador, com botões de anterior/próxima. */
function Carousel({ images, productName, desktop }: { images: GalleryImage[]; productName: string; desktop: boolean }) {
  const track = useRef<HTMLUListElement>(null);
  const [slide, setSlide] = useState(0);
  const go = (delta: number) => track.current?.scrollBy({ left: delta * track.current.clientWidth, behavior: "smooth" });
  const arrow =
    "absolute top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-neutral-900 shadow disabled:opacity-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)] md:inline-flex";

  return (
    <div className={desktop ? "relative" : "relative md:hidden"}>
      <ul
        aria-label={`Fotos de ${productName}`}
        className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-xl border border-outline-variant/20 bg-surface-container-low [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-testid="product-carousel"
        onScroll={(event) => {
          const el = event.currentTarget;
          setSlide(Math.min(images.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth))));
        }}
        ref={track}
        tabIndex={0}
      >
        {images.map((image, index) => (
          <li aria-label={`Foto ${index + 1} de ${images.length}`} className="relative aspect-square w-full shrink-0 snap-center" key={image.id}>
            <Image
              alt={index === 0 ? productName : ""}
              className="object-cover"
              fetchPriority={index === 0 ? "high" : undefined}
              fill
              sizes={desktop ? "(min-width: 768px) 50vw, 100vw" : "100vw"}
              src={image.url}
            />
          </li>
        ))}
      </ul>
      {desktop ? (
        <>
          <button aria-label="Foto anterior" className={`${arrow} left-3`} disabled={slide === 0} onClick={() => go(-1)} type="button">
            <span aria-hidden="true" className="material-symbols-outlined">chevron_left</span>
          </button>
          <button aria-label="Próxima foto" className={`${arrow} right-3`} disabled={slide === images.length - 1} onClick={() => go(1)} type="button">
            <span aria-hidden="true" className="material-symbols-outlined">chevron_right</span>
          </button>
        </>
      ) : null}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/70 px-2.5 py-1 font-label text-label-sm text-white"
        data-testid="product-carousel-counter"
      >
        {slide + 1} / {images.length}
      </span>
    </div>
  );
}
