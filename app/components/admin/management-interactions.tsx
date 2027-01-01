import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import { adminButton, adminInput } from "./management-ui";

export function ManagementDialog({ title, description, close, children }: {
  title: string; description: string; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const detail = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby={heading} aria-describedby={detail}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onPointerDown={(event) => { if (event.target === event.currentTarget) close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    className="m-auto max-h-[90dvh] w-[min(42rem,calc(100%-2rem))] overflow-auto rounded-2xl border border-border bg-surface text-text shadow-2xl backdrop:bg-black/60">
    <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-border bg-surface p-5">
      <div><h2 id={heading} className="text-xl font-semibold">{title}</h2>
        <p id={detail} className="mt-1 text-sm text-muted">{description}</p></div>
      <button type="button" className={adminButton} aria-label="Close dialog" onClick={close}><X size={16} /></button>
    </header>
    {children}
  </dialog>;
}

export function SearchCombobox({ label, name, options, value, onSelect, required, empty = "None" }: {
  label: string; name?: string; options: [string, string][]; value: string;
  onSelect: (value: string) => void; required?: boolean; empty?: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const caption = options.find(([key]) => key === value)?.[1] ?? (value ? "Unavailable selection" : "");
  const matches = [...(required ? [] : [["", empty]] as [string, string][]),
    ...options.filter(([, text]) => text.toLowerCase().includes(query.trim().toLowerCase()))];
  function select(key: string) {
    onSelect(key);
    setOpen(false);
    setQuery("");
    setActive(-1);
  }
  return <div className="relative min-w-0">
    <label htmlFor={id} className="block text-sm font-medium">{label}</label>
    {name && <input type="hidden" name={name} value={value} />}
    <div className="relative">
      <input ref={input} id={id} role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={id + "-list"} aria-activedescendant={open && active >= 0 ? id + "-" + active : undefined}
        className={adminInput + " pr-9"} type="search" autoComplete="off" required={required && !value}
        value={open ? query : caption} placeholder={value ? caption : required ? "Choose…" : empty}
        onFocus={() => { setOpen(true); setQuery(""); setActive(-1); }}
        onBlur={() => setOpen(false)}
        onChange={(event) => { setOpen(true); setQuery(event.target.value); setActive(-1); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            const next = event.key === "ArrowDown" ? Math.min(matches.length - 1, active + 1) : Math.max(0, active - 1);
            setActive(matches.length ? next : -1);
            document.getElementById(id + "-" + next)?.scrollIntoView({ block: "nearest" });
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            if (matches[active]) select(matches[active][0]);
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }} />
      <button type="button" tabIndex={-1} aria-label={label + " options"} className="absolute inset-y-0 right-0 px-2 text-muted"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => { if (open) setOpen(false); else { input.current?.focus(); setOpen(true); } }}><ChevronDown size={16} /></button>
    </div>
    <ul id={id + "-list"} role="listbox" aria-label={label} hidden={!open}
      className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-border bg-surface p-1 shadow-lg">
      {open && matches.map(([key, text], index) => <li key={key} id={id + "-" + index} role="option" aria-selected={key === value}
        className={"cursor-pointer rounded px-3 py-2 text-sm hover:bg-soft " + (active === index ? "bg-soft" : "")}
        onMouseDown={(event) => event.preventDefault()} onClick={() => select(key)}>{text}</li>)}
      {open && !matches.length && <li className="px-3 py-2 text-sm text-muted">No matching options</li>}
    </ul>
  </div>;
}
