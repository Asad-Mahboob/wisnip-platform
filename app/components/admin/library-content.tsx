import { useRef, useState, type ReactNode } from "react";
import type { LibraryDraft } from "../../catalogue/model";
import { adminButton, adminInput } from "./management-ui";

function OrderedFields<T>({ title, label, initial, blank, limit = 20, changed, children }: {
  title: string; label: string; initial: T[]; blank: T; limit?: number;
  changed: () => void; children: (value: T, label: string) => ReactNode;
}) {
  const [rows, setRows] = useState(() => initial.map((value, key) => ({ value, key })));
  const nextKey = useRef(initial.length);
  function move(index: number, offset: number) {
    const reordered = [...rows];
    const [row] = reordered.splice(index, 1);
    reordered.splice(index + offset, 0, row);
    setRows(reordered);
    changed();
  }
  return <details className="rounded-lg border border-border p-3">
    <summary className="cursor-pointer text-sm font-medium">{title}</summary>
    <div className="mt-3 space-y-3">
      {rows.map(({ value, key }, index) => {
        const item = label + " " + (index + 1);
        return <fieldset key={key} className="space-y-2 rounded-md border border-border p-3">
          <legend className="px-1 text-sm">{item}</legend>
          {children(value, item)}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={adminButton} aria-label={`Move ${item} up`}
              disabled={index === 0} onClick={() => move(index, -1)}>Move up</button>
            <button type="button" className={adminButton} aria-label={`Move ${item} down`}
              disabled={index === rows.length - 1} onClick={() => move(index, 1)}>Move down</button>
            <button type="button" className={adminButton} aria-label={`Remove ${item}`} onClick={() => {
              setRows(rows.filter(row => row.key !== key));
              changed();
            }}>Remove</button>
          </div>
        </fieldset>;
      })}
      <button type="button" className={adminButton} disabled={rows.length >= limit} onClick={() => {
        setRows([...rows, { value: blank, key: nextKey.current++ }]);
        changed();
      }}>Add {label.toLowerCase()}</button>
    </div>
  </details>;
}

export function LibraryContentFields({ draft, choices, changed }: {
  draft?: LibraryDraft; choices: [string, string][]; changed: () => void;
}) {
  const content = draft?.content;
  return <>
    <p className="text-xs text-muted">
      Use Unicode math symbols or MathML in text and formulas, for example{" "}
      <code className="break-all">{"<math><msup><mi>x</mi><mn>2</mn></msup></math>"}</code>.
    </p>
    <details className="rounded-lg border border-border p-3">
      <summary className="cursor-pointer text-sm font-medium">Detailed explanation</summary>
      <textarea name="explanation" aria-label="Detailed explanation" className={adminInput + " mt-3"}
        rows={5} maxLength={40_000} defaultValue={content?.explanation} />
    </details>
    {([
      ["Examples", "Example", "examples", content?.examples],
      ["Formulas", "Formula", "formulas", content?.formulas],
      ["Derivations", "Derivation", "derivations", content?.derivations?.map(steps => steps.join("\n"))],
    ] as const).map(([title, label, name, initial]) =>
      <OrderedFields key={name} title={title} label={label} initial={initial ?? []} blank="" changed={changed}>
        {(value, item) => <textarea name={name} aria-label={item} className={adminInput}
          rows={name === "derivations" ? 5 : 3} maxLength={name === "derivations" ? undefined : 8000}
          placeholder={name === "derivations" ? "Enter one step per line" : undefined} defaultValue={value} />}
      </OrderedFields>)}
    <OrderedFields title="Visualizations" label="Visualization" initial={content?.visualizations ?? []}
      blank={{ url: "", description: "" }} changed={changed}>
      {(value, item) => <>
        <label className="block text-sm">Image URL
          <input name="visualizationUrl" aria-label={item + " image URL"} type="url" pattern="https://.+" maxLength={2048}
            className={adminInput} defaultValue={value.url} placeholder="https://…" />
        </label>
        <label className="block text-sm">Image description
          <input name="visualizationDescription" className={adminInput} maxLength={1000}
            defaultValue={value.description} />
        </label>
      </>}
    </OrderedFields>
    <OrderedFields title="Related concepts" label="Related concept" initial={draft?.related ?? []}
      blank="" limit={40} changed={changed}>
      {(value, item) => <select name="related" aria-label={item} className={adminInput} defaultValue={value}>
        <option value="">Choose a Library entry</option>
        {value && !choices.some(([id]) => id === value) && <option value={value}>Unavailable entry</option>}
        {choices.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select>}
    </OrderedFields>
  </>;
}
