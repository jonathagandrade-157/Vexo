import { IconCore as Icon } from "@/components/ui/icon-core";

/**
 * Mesmo padrão visual de TextField (rótulo 12 px/600, foco com contorno
 * sólido), para o `<select>` de segmento e UF.
 */
export function SelectField({
  id,
  name,
  label,
  placeholder,
  options,
  error,
  defaultValue,
  value,
  onChange,
  disabled,
}: {
  id: string;
  name: string;
  label: string;
  placeholder: string;
  options: readonly { value: string; label: string }[];
  error?: string;
  defaultValue?: string;
  /** D3.2-A — mesmo raciocínio de TextField.value: opcional, só para autofill programático (UF do endereço pelo CEP no checkout). Exige `onChange` quando presente. */
  value?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-fg-muted" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <select
          className="field-focus w-full appearance-none rounded-field border border-line bg-field px-3 py-2.5 pr-9 font-body text-body-sm text-fg transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          id={id}
          name={name}
          {...(value !== undefined ? { value } : { defaultValue: defaultValue ?? "" })}
          onChange={onChange ? (e) => onChange(e.target.value) : undefined}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          required
        >
          <option disabled value="">
            {placeholder}
          </option>
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-fg-muted">
          <Icon name="keyboard_arrow_down" size={16} />
        </span>
      </div>
      {error ? (
        <p className="text-label-sm text-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
