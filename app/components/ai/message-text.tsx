// Minimal, safe Markdown rendering for assistant replies: paragraphs, headings, lists, tables,
// code blocks, inline code, bold and links. Never injects HTML; links are limited to admin paths
// and https URLs.
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";

function inline(text: string, keyBase: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\(([^)\s]+)\))|(\*[^*\s][^*]*\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const key = keyBase + ":" + index++;
    if (match[1]) parts.push(<code key={key} className="rounded bg-soft px-1 py-0.5 text-[0.85em]">{match[1].slice(1, -1)}</code>);
    else if (match[2]) parts.push(<strong key={key}>{match[2].slice(2, -2)}</strong>);
    else if (match[3]) {
      const label = match[3].slice(1, match[3].indexOf("]"));
      const href = match[4];
      if (href.startsWith("/admin")) parts.push(<Link key={key} to={href} className="text-accent underline underline-offset-2">{label}</Link>);
      else if (/^https:\/\//.test(href)) parts.push(<a key={key} href={href} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">{label}</a>);
      else parts.push(label);
    }
    else if (match[5]) parts.push(<em key={key}>{match[5].slice(1, -1)}</em>);
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function MessageText({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++]);
      i++;
      blocks.push(<pre key={key++} className="max-h-80 overflow-auto rounded-md bg-soft p-2 text-xs"><code>{body.join("\n")}</code></pre>);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split("|").map((cell) => cell.trim()));
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(<div key={key++} className="overflow-x-auto"><table className="w-full border-collapse text-xs">
        <thead><tr>{head?.map((cell, c) => <th key={c} className="border-b border-border px-2 py-1 text-left font-semibold">{inline(cell, `h${key}${c}`)}</th>)}</tr></thead>
        <tbody>{body.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c} className="border-b border-border/60 px-2 py-1 align-top">{inline(cell, `t${key}${r}${c}`)}</td>)}</tr>)}</tbody>
      </table></div>);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(<p key={key++} className="font-semibold">{inline(heading[2], "h" + key)}</p>);
      i++;
      continue;
    }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+[.)])\s+/, ""));
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={key++} className={(ordered ? "list-decimal" : "list-disc") + " space-y-0.5 pl-5"}>
        {items.map((item, n) => <li key={n}>{inline(item, `l${key}${n}`)}</li>)}</List>);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*([-*]|\d+[.)])\s+|\s*\|)/.test(lines[i])) paragraph.push(lines[i++]);
    blocks.push(<p key={key++}>{paragraph.map((part, n) => <Fragment key={n}>{n > 0 && <br />}{inline(part, `p${key}${n}`)}</Fragment>)}</p>);
  }
  return <div className="space-y-2 break-words text-sm leading-relaxed">{blocks}</div>;
}
