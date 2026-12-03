import {
  createContext,
  useContext,
  useId,
  type AriaAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '../../lib/cn';

// Three fragments, composed once per control as
// `cn(controlBase, invalid ? controlInvalid : controlNormal, className)`.
// Keeping the state classes out of the base means a control never carries
// both the normal and the invalid border and relies on source order to win.
//
// Focus is the *field* half of the focus model in src/index.css (section 13):
// a box-shadow halo that follows the input's radius, shown on :focus-visible
// only, plus a border step that also covers the mouse case. `outline-hidden`
// leaves a transparent outline in place for Windows High Contrast, which is
// the one environment that ignores the halo.
// The type step is paired with a coarse-pointer override rather than left to
// the base layer: iOS Safari zooms the viewport when a focused field renders
// below 16px, and a `font-size` in @layer base loses to this utility. `touch:`
// is a capability variant (see src/index.css), so a finger gets 16px and a
// mouse keeps the dense 15px.
const controlBase =
  'w-full rounded-md border bg-cream px-3 py-2 text-15 text-ink placeholder:text-ink-faint transition-colors touch:text-16 focus-visible:outline-hidden focus-visible:field-ring';
const controlNormal = 'border-line-strong focus:border-forest';
const controlInvalid = 'border-danger/60 focus:border-danger';

type FieldA11y = {
  /** IDs of hint/error paragraphs rendered by the surrounding Field. */
  describedBy?: string;
  /** Marks the control as required for assistive technology. */
  required?: AriaAttributes['aria-required'];
};

const FieldA11yContext = createContext<FieldA11y | undefined>(undefined);

/**
 * Merge aria attributes contributed by a surrounding <Field> (hint/error
 * description, required flag) with anything the caller passed explicitly.
 * Caller-provided values always win.
 */
function useFieldA11y(props: {
  'aria-describedby'?: string;
  'aria-required'?: AriaAttributes['aria-required'];
}): FieldA11y {
  const ctx = useContext(FieldA11yContext);
  const describedBy = props['aria-describedby'] ?? ctx?.describedBy;
  const required = props['aria-required'] ?? ctx?.required;
  return { describedBy, required };
}

export function Input({
  className,
  invalid = false,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  const a11y = useFieldA11y(props);
  return (
    <input
      aria-invalid={invalid || undefined}
      aria-describedby={a11y.describedBy}
      aria-required={a11y.required}
      className={cn(controlBase, invalid ? controlInvalid : controlNormal, className)}
      {...props}
    />
  );
}

export function Textarea({
  className,
  invalid = false,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  const a11y = useFieldA11y(props);
  return (
    <textarea
      aria-invalid={invalid || undefined}
      aria-describedby={a11y.describedBy}
      aria-required={a11y.required}
      className={cn(
        controlBase,
        invalid ? controlInvalid : controlNormal,
        'min-h-24 resize-y',
        className,
      )}
      {...props}
    />
  );
}

export function Select({
  className,
  invalid = false,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  const a11y = useFieldA11y(props);
  return (
    <select
      aria-invalid={invalid || undefined}
      aria-describedby={a11y.describedBy}
      aria-required={a11y.required}
      className={cn(
        controlBase,
        invalid ? controlInvalid : controlNormal,
        'cursor-pointer',
        className,
      )}
      {...props}
    />
  );
}

export function Field({
  label,
  htmlFor,
  error,
  hint,
  required,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: ReactNode;
}) {
  const hintId = useId();
  const errorId = useId();
  const describedBy = [hint && !error ? hintId : undefined, error ? errorId : undefined]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-ink-muted">
        {label}
        {required ? (
          <span className="ml-0.5 text-danger" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      <FieldA11yContext.Provider value={{ describedBy: describedBy || undefined, required }}>
        {children}
      </FieldA11yContext.Provider>
      {hint && !error ? (
        <p id={hintId} className="text-xs text-ink-faint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
