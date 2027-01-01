import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  AtSign,
  Ban,
  Bell,
  Calendar,
  ChevronDown,
  ChevronUp,
  Circle,
  CloudOff,
  Copy,
  Eye,
  ExternalLink,
  Filter,
  Flag,
  Globe,
  HelpCircle,
  History,
  Hourglass,
  ImagePlus,
  Inbox,
  Info,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Link2Off,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Monitor,
  MoreVertical,
  Package,
  PackageX,
  Palette,
  Pencil,
  Power,
  QrCode,
  Receipt,
  RefreshCw,
  Rocket,
  Save,
  Scale,
  Settings,
  Shield,
  ShoppingBag,
  Smartphone,
  SortAsc,
  Star,
  Store,
  ToggleRight,
  UserRound,
  Users,
  UsersRound,
  Verified,
  Wallet,
  Warehouse,
  Award,
  BadgeCheck,
  ClipboardCheck,
  ClipboardList,
  Network,
  PackageOpen,
  Type,
  Smile,
  ShieldCheck,
  Printer,
  ScanBarcode,
  Megaphone,
  Database,
  Table,
  Ruler,
  Grid3x3,
  EyeOff,
  type LucideIcon,
  Link as LinkIcon,
  Upload,
  ChartColumn,
  Download,
  HeartPulse,
} from "lucide-react";

import { CORE_ICONS } from "@/components/ui/icon-core";
import { STORE_ICONS } from "@/components/ui/icon-store";

/**
 * JON-265 — ícones lineares do Only Seller (lucide, traço de 1,75, 16 a 20 px).
 *
 * Aceita os nomes antigos (do tempo dos Material Symbols, já removidos) para que telas e props `icon`
 * já existentes migrem sem mudar de contrato. Nome desconhecido cai num
 * círculo vazio (nunca quebra a tela). Os ícones são decorativos por padrão
 * (`aria-hidden`); quando o ícone sozinho tem sentido, passe `label`.
 */
const ICONS: Record<string, LucideIcon> = {
  ...CORE_ICONS,
  ...STORE_ICONS,
  add_photo_alternate: ImagePlus,
  alternate_email: AtSign,
  account_balance: Landmark,
  account_balance_wallet: Wallet,
  arrow_back: ArrowLeft,
  arrow_downward: ArrowDown,
  arrow_upward: ArrowUp,
  badge: BadgeCheck,
  block: Ban,
  content_copy: Copy,
  cloud_off: CloudOff,
  dashboard: LayoutDashboard,
  desktop_windows: Monitor,
  edit: Pencil,
  event: Calendar,
  filter_alt_off: Filter,
  flag: Flag,
  group: Users,
  groups: UsersRound,
  help: HelpCircle,
  history: History,
  hourglass_disabled: Hourglass,
  hourglass_empty: Hourglass,
  hub: Network,
  inbox: Inbox,
  info: Info,
  inventory: Package,
  key: KeyRound,
  keyboard_arrow_down: ChevronDown,
  keyboard_arrow_up: ChevronUp,
  language: Globe,
  link: LinkIcon,
  link_off: Link2Off,
  location_on: MapPin,
  lock: Lock,
  logout: LogOut,
  mark_email_read: Mail,
  more_vert: MoreVertical,
  move_to_inbox: PackageOpen,
  notifications: Bell,
  open_in_new: ExternalLink,
  palette: Palette,
  pending_actions: ClipboardList,
  point_of_sale: Receipt,
  power_settings_new: Power,
  priority_high: AlertTriangle,
  production_quantity_limits: PackageX,
  qr_code_2: QrCode,
  rocket_launch: Rocket,
  save: Save,
  scale: Scale,
  security: Shield,
  settings: Settings,
  shield_person: Shield,
  shopping_bag: ShoppingBag,
  smartphone: Smartphone,
  sort: SortAsc,
  space_dashboard: LayoutDashboard,
  star: Star,
  store: Store,
  sync_problem: RefreshCw,
  task_alt: ClipboardCheck,
  title: Type,
  toggle_on: ToggleRight,
  tune: Settings,
  verified: Verified,
  visibility: Eye,
  warehouse: Warehouse,
  warning: AlertTriangle,
  workspace_premium: Award,
  groups_2: Smile,
  admin_panel_settings: ShieldCheck,
  print: Printer,
  barcode: ScanBarcode,
  campaign: Megaphone,
  database: Database,
  dataset: Table,
  straighten: Ruler,
  texture: Grid3x3,
  visibility_off: EyeOff,
  user_round: UserRound,
  upload: Upload,
  bar_chart: ChartColumn,
  download: Download,
  monitor_heart: HeartPulse,
};

export type IconName = string;

export function Icon({
  name,
  size = 20,
  className,
  label,
  spin = false,
}: {
  name: IconName;
  size?: number;
  className?: string;
  /** Texto acessível quando o ícone sozinho carrega o sentido. Sem ele, o ícone é decorativo. */
  label?: string;
  spin?: boolean;
}) {
  const Cmp = ICONS[name] ?? Circle;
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

export function hasIcon(name: string): boolean {
  return name in ICONS;
}
