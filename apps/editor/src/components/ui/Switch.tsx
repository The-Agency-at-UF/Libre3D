import type { MouseEvent } from "react";

interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (val: boolean) => void;
}

interface ToggleProps extends SwitchProps {
  title?: string;
}

/**
 * A click must not leave the keyboard on the toggle: the editor's shortcuts (and Space to pan) stop
 * while an input has focus. A field being typed in still loses focus, so it saves what was typed.
 * Tab is what focuses a toggle.
 */
const keepFocusOff = (event: MouseEvent) => {
  event.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
};

/** The toggle alone, for a place with no label of its own beside it. `label` is its accessible name. */
export function Toggle({ label, checked, onChange, title }: ToggleProps) {
  return (
    <span className="toggle" title={title}>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        onMouseDown={keepFocusOff}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="toggle-track" />
    </span>
  );
}

export function Switch({ label, checked, onChange }: SwitchProps) {
  return (
    <div className="prop" style={{ width: "100%" }}>
      <span className="prop-label">{label}</span>
      <Toggle label={label} checked={checked} onChange={onChange} />
    </div>
  );
}
