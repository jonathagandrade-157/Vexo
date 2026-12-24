"use client";

import Image from "next/image";
import { useState } from "react";

/**
 * D13.1 — componente ÚNICO compartilhado pelos 5 templates de storefront.
 * 0 imagens: placeholder. 1 imagem: só a foto.
 *
 * JON-222 ordem visual 3 — com 2+ fotos:
 * - celular: carrossel deslizável nativo (rolagem horizontal com encaixe, funciona
 *   sem JavaScript) e contador "1 / N", atualizado ao deslizar;
 * - computador: foto grande e miniaturas clicáveis embaixo.
 */
export function ProductGallery({ images, productName }: { images: { id: string; url: string }[]; productName: string }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [slide, setSlide] = useState(0);
  const selected = images[selectedIndex] ?? images[0];

  if (images.length === 0) {
    return (
      <div className="relative aspect-square overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low" data-testid="product-gallery">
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
      <div className="relative aspect-square overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low" data-testid="product-gallery">
        <Image alt={productName} className="object-cover" fill priority sizes="(min-width: 768px) 45vw, 100vw" src={images[0]!.url} />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="product-gallery">
      <div className="relative md:hidden">
        <ul
          aria-label={`Fotos de ${productName}`}
          className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-xl border border-outline-variant/20 bg-surface-container-low [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-testid="product-carousel"
          onScroll={(event) => {
            const track = event.currentTarget;
            setSlide(Math.min(images.length - 1, Math.max(0, Math.round(track.scrollLeft / track.clientWidth))));
          }}
          tabIndex={0}
        >
          {images.map((image, index) => (
            <li aria-label={`Foto ${index + 1} de ${images.length}`} className="relative aspect-square w-full shrink-0 snap-center" key={image.id}>
              <Image alt={index === 0 ? productName : ""} className="object-cover" fill priority={index === 0} sizes="100vw" src={image.url} />
            </li>
          ))}
        </ul>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/70 px-2.5 py-1 font-label text-label-sm text-white"
          data-testid="product-carousel-counter"
        >
          {slide + 1} / {images.length}
        </span>
      </div>

      <div className="hidden flex-col gap-3 md:flex">
        <div className="relative aspect-square overflow-hidden rounded-xl border border-outline-variant/20 bg-surface-container-low">
          <Image alt={productName} className="object-cover" fill sizes="45vw" src={selected!.url} />
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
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
    </div>
  );
}
