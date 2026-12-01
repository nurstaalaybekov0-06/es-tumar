import { Fragment, type ReactNode } from "react";

/**
 * Маленький безопасный Markdown для текстов `content/*` (ТЗ 8.24.3): заголовки `##`/`###`, абзацы, списки `-` и `1.`,
 * **жирный**. HTML и синтаксис ссылок остаются текстом. Интерактивные ссылки задаёт вызывающий компонент.
 */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>,
  );
}

export function Markdown({ source, headingClassName = "text-xl font-semibold" }: { source: string; headingClassName?: string }) {
  const blocks: ReactNode[] = [];
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (line.startsWith("### ")) {
      blocks.push(<h3 key={i} className="font-semibold">{inline(line.slice(4))}</h3>);
      i += 1;
    } else if (line.startsWith("## ")) {
      blocks.push(<h2 key={i} className={headingClassName}>{inline(line.slice(3))}</h2>);
      i += 1;
    } else if (/^(- |\d+\. )/.test(line)) {
      const ordered = /^\d+\. /.test(line);
      const prefix = ordered ? /^\d+\. / : /^- /;
      const items: ReactNode[] = [];
      const start = i;
      while (i < lines.length && prefix.test(lines[i] ?? "")) {
        items.push(<li key={i}>{inline((lines[i] ?? "").replace(prefix, ""))}</li>);
        i += 1;
      }
      blocks.push(
        ordered ? <ol key={start} className="list-decimal space-y-1 pl-6">{items}</ol> : <ul key={start} className="list-disc space-y-1 pl-6">{items}</ul>,
      );
    } else {
      const start = i;
      const text: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim() && !/^(#{2,3} |- |\d+\. )/.test(lines[i] ?? "")) {
        text.push((lines[i] ?? "").trim());
        i += 1;
      }
      blocks.push(<p key={start} className="max-w-prose">{inline(text.join(" "))}</p>);
    }
  }
  return <div className="flex flex-col gap-3">{blocks}</div>;
}
