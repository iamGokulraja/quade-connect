import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { BarChart3, CheckSquare, Cpu, FileText, FolderKanban, GraduationCap, Search, Sparkles, UserRound } from "lucide-react";

import { supabase } from "../lib/supabaseClient";
import { ROLE_BASE } from "../lib/constants";
import { ACCENTS } from "../lib/accents";
import { roleLabel } from "../hooks/spotlight";
import { NAV } from "../config/nav";

const LIMIT = 5;
const projectPage = (role, id) => {
  const base = ROLE_BASE[role];
  if (role === "client") return `${base}/projects`;
  if (role === "qc") return `${base}/projects`;
  if (role === "hr") return null;
  return `${base}/projects/${id}`;
};
const peoplePage = (role) => (role === "admin" || role === "hr" ? `${ROLE_BASE[role]}/people` : role === "client" ? null : `${ROLE_BASE[role]}/chat`);
const documentsPage = (role) => (role === "client" ? null : `${ROLE_BASE[role]}/documents`);

const like = (t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

async function search(me, term) {
  const p = like(term);
  const role = me.role;
  const jobs = [];
  if (projectPage(role, "x")) jobs.push(supabase.from("projects").select("id,name,status").ilike("name", p).limit(LIMIT)
    .then(({ data }) => (data || []).map((r) => ({ key: `p${r.id}`, group: "Projects", icon: FolderKanban, accent: "blue", title: r.name, sub: (r.status || "").replace(/_/g, " "), to: projectPage(role, r.id) }))));
  if (peoplePage(role)) jobs.push(supabase.from("profiles").select("id,full_name,email,role").eq("is_active", true).or(`full_name.ilike.${p},email.ilike.${p}`).limit(LIMIT)
    .then(({ data }) => (data || []).map((r) => ({ key: `u${r.id}`, group: "People", icon: UserRound, accent: "pink", title: r.full_name || "Unnamed person", sub: roleLabel(r.role), to: peoplePage(role) }))));
  if (role !== "client" && role !== "hr" && role !== "qc") jobs.push(supabase.from("tasks").select("id,title,project_id,status").ilike("title", p).limit(LIMIT)
    .then(({ data }) => (data || []).map((r) => ({ key: `t${r.id}`, group: "Tasks", icon: CheckSquare, accent: "violet", title: r.title, sub: (r.status || "").replace(/_/g, " "), to: projectPage(role, r.project_id) })).filter((r) => r.to)));
  if (role !== "client") {
    jobs.push(supabase.from("qc_pdfs").select("id,file_name,project_id").ilike("file_name", p).limit(LIMIT)
      .then(({ data }) => (data || []).map((r) => ({ key: `f${r.id}`, group: "Files", icon: FileText, accent: "amber", title: r.file_name, sub: "Drawing / PDF", to: projectPage(role, r.project_id) })).filter((r) => r.to)));
    if (documentsPage(role)) jobs.push(supabase.from("doc_files").select("id,file_name").ilike("file_name", p).limit(LIMIT)
      .then(({ data }) => (data || []).map((r) => ({ key: `d${r.id}`, group: "Files", icon: FileText, accent: "amber", title: r.file_name, sub: "Document", to: documentsPage(role) }))));
  }
  const settled = await Promise.allSettled(jobs);
  return settled.flatMap((s) => (s.status === "fulfilled" ? s.value : []));
}

// Unified Global Search + Command Palette (Ctrl+K)
export default function GlobalSearch({ me }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [active, setActive] = useState(0);
  const [blink, setBlink] = useState(false);
  const input = useRef(null);
  const box = useRef(null);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
        input.current?.focus();
        input.current?.select();
        setBlink(false);
        requestAnimationFrame(() => setBlink(true));
      }
    };
    const onDown = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, []);
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 250); return () => clearTimeout(t); }, [text]);
  useEffect(() => setActive(0), [term, open]);

  const quickCommands = useMemo(() => {
    const sections = NAV[me.role] || [];
    const navItems = sections.flatMap((sec) =>
      sec.items.map((it) => ({
        key: `cmd-${it.to}`,
        group: sec.title,
        icon: it.icon,
        accent: "blue",
        title: it.label,
        sub: `Go to ${it.label}`,
        to: it.to,
      }))
    );
    const actions = [
      {
        key: "act-ai",
        group: "Quick Actions",
        icon: Sparkles,
        accent: "violet",
        title: "Ask QUADE Assist",
        sub: "Open AI workplace copilot",
        action: () => window.dispatchEvent(new CustomEvent("quade:open-ai-chat")),
      },
      ...(me.role === "admin"
        ? [{ key: "act-analytics", group: "Quick Actions", icon: BarChart3, accent: "cyan", title: "Executive Analytics", sub: "Profitability & QC telemetry", to: "/admin/analytics" }]
        : []),
      ...(["qc", "admin"].includes(me.role)
        ? [{ key: "act-qc-auto", group: "Quick Actions", icon: Cpu, accent: "cyan", title: "QC Automation (R1–R6 + B1)", sub: "Automated drawing inspection", to: `/${me.role === "admin" ? "admin/qc-automation" : "qc/automation"}` }]
        : []),
      ...(me.role !== "client" && me.role !== "hr"
        ? [{ key: "act-learn", group: "Quick Actions", icon: GraduationCap, accent: "violet", title: "Learning Center", sub: "AWI Millwork & QC SOP Academy", to: `${ROLE_BASE[me.role]}/learning` }]
        : []),
    ];
    const allCmds = [...actions, ...navItems];
    if (!text.trim()) return allCmds.slice(0, 10);
    const q = text.trim().toLowerCase();
    return allCmds.filter((c) => c.title.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q)).slice(0, 6);
  }, [me.role, text]);

  const q = useQuery({ queryKey: ["global-search", me.id, term], enabled: term.length >= 2, staleTime: 30000, queryFn: () => search(me, term) });
  const dbResults = term.length >= 2 ? (q.data || []) : [];
  const results = useMemo(() => {
    const merged = term.length >= 2 ? [...dbResults, ...quickCommands] : quickCommands;
    const seen = new Set();
    return merged.filter((item) => {
      if (seen.has(item.key)) return false;
      seen.add(item.key);
      return true;
    });
  }, [dbResults, quickCommands, term]);

  const groups = useMemo(() => {
    const m = new Map();
    results.forEach((r) => m.set(r.group, [...(m.get(r.group) || []), r]));
    return [...m.entries()];
  }, [results]);

  const go = (r) => {
    setOpen(false);
    setText("");
    input.current?.blur();
    if (r.action) r.action();
    else if (r.to) navigate(r.to);
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") { setOpen(false); input.current?.blur(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, results.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && results[active]) go(results[active]);
  };

  let n = -1;
  return (
    <div ref={box} className="relative min-w-0 flex-1">
      <label className={`flex items-center gap-2.5 rounded-xl border bg-[#111C32] px-3.5 py-2 transition-colors focus-within:border-sky-400 focus-within:shadow-[0_0_0_3px_rgba(56,189,248,0.18)] ${blink ? "qc-search-blink" : ""} border-slate-700`}
        onAnimationEnd={() => setBlink(false)}>
        <Search size={16} className="shrink-0 text-sky-400" />
        <input ref={input} value={text} onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
          placeholder="Search projects, people, tasks, files, or jump to a command…" aria-label="Search or run command" role="combobox" aria-expanded={open} aria-controls="global-search-results" autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-slate-500" />
        <kbd className="hidden shrink-0 rounded-md border border-slate-600 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400 sm:block">Ctrl K</kbd>
      </label>

      {open && (
        <div id="global-search-results" role="listbox" className="absolute inset-x-0 top-full z-50 mt-2 max-h-[64vh] overflow-y-auto rounded-2xl border border-slate-700 bg-[#0D172A] p-2 shadow-2xl">
          {term.length >= 2 && q.isFetching && <p className="px-3 py-2 text-xs text-slate-500">Searching workspace records…</p>}
          {results.length === 0 && !q.isFetching && <p className="px-3 py-6 text-center text-sm text-slate-500">No results for “{term}”.</p>}
          {groups.map(([group, rows]) => (
            <div key={group} className="mb-1">
              <p className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">{group}</p>
              {rows.map((r) => {
                n += 1; const i = n; const a = ACCENTS[r.accent] || ACCENTS.blue; const Icon = r.icon;
                return (
                  <button key={r.key} role="option" aria-selected={active === i} onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => go(r)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left ${active === i ? "bg-white/[0.07]" : ""}`}>
                    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${a.tile}`}><Icon size={16} /></span>
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-white">{r.title}</span>{r.sub && <span className="block truncate text-xs text-slate-400">{r.sub}</span>}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
