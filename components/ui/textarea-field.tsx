/** Mesmo padrão de TextField, para o único campo opcional desta etapa (descrição da marca). */
export function TextareaField({
  id,
  name,
  label,
  placeholder,
  error,
  defaultValue,
  rows = 3,
  disabled,
  onChange,
}: {
  id: string;
  name: string;
  label: string;
  placeholder?: string;
  error?: string;
  defaultValue?: string;
  rows?: number;
  disabled?: boolean;
  /** Opcional — mesmo padrão de `TextField` (Etapa 12): listener adicional para um Client Component reagir ao valor digitado sem tornar o campo controlado. */
  onChange?: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="font-label text-label-md text-fg-muted" htmlFor={id}>
        {label}
      </label>
      <textarea
        className="input-focus-glow w-full resize-none rounded-field border border-line bg-field px-3 py-2.5 font-body text-body-sm text-fg transition-colors placeholder:text-fg-muted/70 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        id={id}
        name={name}
        placeholder={placeholder}
        defaultValue={defaultValue}
        rows={rows}
        disabled={disabled}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error ? (
        <p className="text-label-sm text-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
