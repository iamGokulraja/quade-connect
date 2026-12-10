// ClickUp-style colour accents. Class names are written out in full so Tailwind can see them.
export const ACCENTS = {
  blue:    { text: "text-sky-400",     tile: "bg-sky-500/15 text-sky-300",         solid: "from-sky-500 to-blue-600",       glow: "shadow-[0_0_18px_rgba(56,189,248,0.5)]",  bar: "bg-sky-500",     border: "border-sky-500/25" },
  violet:  { text: "text-violet-400",  tile: "bg-violet-500/15 text-violet-300",   solid: "from-violet-500 to-purple-600",  glow: "shadow-[0_0_18px_rgba(139,92,246,0.5)]",  bar: "bg-violet-500",  border: "border-violet-500/25" },
  pink:    { text: "text-pink-400",    tile: "bg-pink-500/15 text-pink-300",       solid: "from-pink-500 to-rose-600",      glow: "shadow-[0_0_18px_rgba(236,72,153,0.5)]",  bar: "bg-pink-500",    border: "border-pink-500/25" },
  emerald: { text: "text-emerald-400", tile: "bg-emerald-500/15 text-emerald-300", solid: "from-emerald-500 to-teal-600",   glow: "shadow-[0_0_18px_rgba(16,185,129,0.5)]",  bar: "bg-emerald-500", border: "border-emerald-500/25" },
  amber:   { text: "text-amber-400",   tile: "bg-amber-500/15 text-amber-300",     solid: "from-amber-500 to-orange-600",   glow: "shadow-[0_0_18px_rgba(245,158,11,0.5)]",  bar: "bg-amber-500",   border: "border-amber-500/25" },
  cyan:    { text: "text-cyan-400",    tile: "bg-cyan-500/15 text-cyan-300",       solid: "from-cyan-500 to-sky-600",       glow: "shadow-[0_0_18px_rgba(34,211,238,0.5)]",  bar: "bg-cyan-500",    border: "border-cyan-500/25" },
  orange:  { text: "text-orange-400",  tile: "bg-orange-500/15 text-orange-300",   solid: "from-orange-500 to-red-500",     glow: "shadow-[0_0_18px_rgba(249,115,22,0.5)]",  bar: "bg-orange-500",  border: "border-orange-500/25" },
  red:     { text: "text-red-400",     tile: "bg-red-500/15 text-red-300",         solid: "from-red-500 to-rose-600",       glow: "shadow-[0_0_18px_rgba(239,68,68,0.5)]",   bar: "bg-red-500",     border: "border-red-500/25" },
  slate:   { text: "text-slate-300",   tile: "bg-slate-500/15 text-slate-300",     solid: "from-slate-500 to-slate-600",    glow: "",                                         bar: "bg-slate-500",   border: "border-slate-700/70" },
};

// Sidebar colour by the last part of the page address, so one rule covers every role.
const BY_PAGE = {
  projects: "blue", portfolio: "violet", analytics: "cyan", work: "blue", worklog: "violet", team: "cyan", "team-leads": "cyan", teams: "cyan",
  people: "pink", hierarchy: "cyan", leave: "emerald", attendance: "emerald", documents: "amber", chat: "cyan",
  spotlight: "pink", moments: "orange", kpi: "amber", "kpi-settings": "slate", "qc-reports": "orange", reviews: "orange",
  automation: "cyan", learning: "violet", reports: "violet", "formula-settings": "slate", overview: "blue", new: "emerald", files: "amber", messages: "cyan",
};
export const accentForPath = (to = "") => ACCENTS[BY_PAGE[to.split("/").filter(Boolean).pop()] || "blue"];
