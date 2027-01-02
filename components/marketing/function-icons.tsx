import {
  Building2,
  ChartNoAxesCombined,
  CircleDollarSign,
  CreditCard,
  FileDown,
  Landmark,
  Lock,
  Network,
  PackageOpen,
  ScanBarcode,
  Store,
  Ticket,
  Truck,
  Undo2,
  Upload,
  Users,
  Warehouse,
  type LucideIcon,
} from "lucide-react";

/** Um ícone linear por função do site (JON-274). A chave é o `id` de `features/marketing/site-functions.ts`. */
const ICONS: Record<string, LucideIcon> = {
  loja: Store,
  pdv: CreditCard,
  cupons: Ticket,
  marketplaces: Network,
  "pagamento-online": Landmark,
  estoque: Warehouse,
  series: ScanBarcode,
  compras: PackageOpen,
  expedicao: Truck,
  "pos-venda": Undo2,
  "envio-saldo": Upload,
  lucro: CircleDollarSign,
  margem: ChartNoAxesCombined,
  financeiro: Landmark,
  contador: FileDown,
  permissoes: Lock,
  filiais: Building2,
  clientes: Users,
};

export function FunctionIcon({ id, size = 22 }: { id: string; size?: number }) {
  const Cmp = ICONS[id] ?? Store;
  return <Cmp absoluteStrokeWidth aria-hidden="true" size={size} strokeWidth={1.75} />;
}
