"use client";

import dynamic from "next/dynamic";

/** O sonner (~9 KB gzip) baixa depois da hidratação, fora do caminho do primeiro desenho. */
const ToasterHost = dynamic(() => import("./toaster-host"), { ssr: false });

export function ToasterLoader() {
  return <ToasterHost />;
}
