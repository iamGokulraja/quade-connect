import { Fragment } from "react";
import { useNavigate } from "react-router-dom";

function inlineParts(text, navigate) {
  const tokens = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\((?:\/[^\s)]+|https:\/\/[^\s)]+)\))/g;
  return text.split(tokens).filter(Boolean).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index} className="font-semibold text-white">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={index} className="rounded bg-slate-950/70 px-1 py-0.5 font-mono text-[0.9em] text-sky-200">{part.slice(1, -1)}</code>;
    if (part.startsWith("*") && part.endsWith("*")) return <em key={index}>{part.slice(1, -1)}</em>;
    const link = part.match(/^\[([^\]]+)\]\((\/[^\s)]+|https:\/\/[^\s)]+)\)$/);
    if (link) {
      const [, label, href] = link;
      return href.startsWith("/")
        ? <button key={index} type="button" onClick={() => navigate(href)} className="font-semibold text-sky-300 underline decoration-sky-300/40 underline-offset-2 hover:text-white">{label}</button>
        : <a key={index} href={href} target="_blank" rel="noreferrer" className="font-semibold text-sky-300 underline decoration-sky-300/40 underline-offset-2 hover:text-white">{label}</a>;
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

export default function MarkdownMessage({ content }) {
  const navigate = useNavigate();
  const lines = String(content || "").split(/\r?\n/);
  const blocks = [];
  let paragraph = [];
  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ type: "p", text: paragraph.join(" ") });
    paragraph = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) { flushParagraph(); continue; }
    const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
    const bullet = trimmed.match(/^[-*]\s+(.+)$/);
    const numbered = trimmed.match(/^\d+[.)]\s+(.+)$/);
    const quote = trimmed.match(/^>\s?(.+)$/);
    if (heading) { flushParagraph(); blocks.push({ type: `h${heading[1].length}`, text: heading[2] }); }
    else if (bullet) { flushParagraph(); blocks.push({ type: "li", text: bullet[1] }); }
    else if (numbered) { flushParagraph(); blocks.push({ type: "li", text: numbered[1], number: numbered[0].match(/^\d+/)?.[0] || true }); }
    else if (quote) { flushParagraph(); blocks.push({ type: "quote", text: quote[1] }); }
    else paragraph.push(trimmed);
  }
  flushParagraph();

  return <div className="space-y-2 break-words text-sm leading-relaxed text-slate-200">
    {blocks.map((block, index) => {
      const children = inlineParts(block.text, navigate);
      if (block.type.startsWith("h")) return <h3 key={index} className="pt-1 font-semibold text-white">{children}</h3>;
      if (block.type === "li") return <p key={index} className="flex gap-2 pl-1"><span className="min-w-3 text-sky-300">{block.number === true ? "•" : block.number ? `${block.number}.` : "•"}</span><span>{children}</span></p>;
      if (block.type === "quote") return <blockquote key={index} className="border-l-2 border-sky-400/60 pl-3 text-slate-300">{children}</blockquote>;
      return <p key={index}>{children}</p>;
    })}
  </div>;
}
