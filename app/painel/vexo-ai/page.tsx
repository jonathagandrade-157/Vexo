import type { Metadata } from "next";

import { ComingSoon } from "@/components/painel/coming-soon";

export const metadata: Metadata = { title: "Inteligência artificial — Only Seller" };

export default function VexoAiPage() {
  return (
    <ComingSoon
      description="Os recursos de inteligência artificial da Only Seller chegam em uma etapa futura do produto."
      icon="auto_awesome"
      title="Only Seller AI Spark"
    />
  );
}
