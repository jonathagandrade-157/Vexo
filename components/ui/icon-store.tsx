import dynamic from "next/dynamic";
import {
  ArrowRight,
  Building2,
  Camera,
  ChartLine,
  CircleDollarSign,
  CircleSlash,
  Clock,
  CreditCard,
  Hourglass,
  House,
  Image as ImageIcon,
  Layers,
  ListFilter,
  Mail,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  Receipt,
  Search,
  SearchX,
  ShoppingCart,
  Signpost,
  Store,
  Tag,
  Tags,
  Trash2,
  Truck,
  User,
  UserCheck,
  Zap,
  type LucideIcon,
} from "lucide-react";

/** Nível 2 dos ícones da vitrine (ver `icon-core.tsx`). Nome desconhecido cai no mapa completo, também sob demanda. */
export const STORE_ICONS: Record<string, LucideIcon> = {
  add_shopping_cart: ShoppingCart,
  apartment: Building2,
  arrow_forward: ArrowRight,
  bolt: Zap,
  call: Phone,
  cancel: CircleSlash,
  category: Layers,
  chat: MessageCircle,
  credit_card: CreditCard,
  credit_card_off: CreditCard,
  delete: Trash2,
  filter_list: ListFilter,
  home: House,
  hourglass_top: Hourglass,
  how_to_reg: UserCheck,
  image: ImageIcon,
  inventory_2: Package,
  local_shipping: Truck,
  location_city: Building2,
  mail: Mail,
  payments: CircleDollarSign,
  person: User,
  photo_camera: Camera,
  pin_drop: MapPin,
  receipt_long: Receipt,
  schedule: Clock,
  search: Search,
  search_off: SearchX,
  sell: Tag,
  shopping_cart: ShoppingCart,
  signpost: Signpost,
  storefront: Store,
  tag: Tags,
  timeline: ChartLine,
};

const FullIcon = dynamic(() => import("./icon").then((mod) => mod.Icon), { ssr: true });

export function hasStoreIcon(name: string): boolean {
  return name in STORE_ICONS;
}

export function StoreIcon({
  name,
  size = 20,
  className,
  label,
  spin = false,
}: {
  name: string;
  size?: number;
  className?: string;
  label?: string;
  spin?: boolean;
}) {
  const Cmp = STORE_ICONS[name];
  if (!Cmp) return <FullIcon className={className} label={label} name={name} size={size} spin={spin} />;
  return (
    <Cmp
      absoluteStrokeWidth
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={[spin ? "animate-spin motion-reduce:animate-none" : "", "shrink-0", className ?? ""].filter(Boolean).join(" ")}
      role={label ? "img" : undefined}
      size={size}
      strokeWidth={1.75}
    />
  );
}
