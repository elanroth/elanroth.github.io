import { useEffect, useMemo, useState } from "react";

/**
 * Turing Degrees — an interactive map of the degree structure.
 *
 * Left: a Hasse-style diagram of landmark degrees (0, 0', 0'', a minimal degree,
 * an incomparable pair and its join, a jump-inversion witness). Right: the
 * classical theorems that put each landmark on the map, and for each one what
 * mathlib's `Mathlib.Computability.TuringDegree` already says about it.
 *
 * Nothing here is computed from Lean; the Lean snippets are quoted from mathlib.
 */

type NodeId = "zero" | "a" | "b" | "join" | "m" | "zp" | "c" | "zpp" | "omega";

type DegreeNode = {
  id: NodeId;
  label: string;
  x: number;
  y: number;
  ce?: boolean;
  title: string;
  body: string;
};

type Edge = [NodeId, NodeId];

type LeanStatus = "mathlib" | "partial" | "open";

type Theorem = {
  id: string;
  short: string;
  title: string;
  year?: string;
  statement: string;
  why: string;
  nodes: NodeId[];
  edges?: Edge[];
  lean: LeanStatus;
  leanNote: string;
  leanCode?: string;
  leanLink?: string;
};

const DOCS = "https://leanprover-community.github.io/mathlib4_docs/Mathlib/Computability/TuringDegree.html";

const NODES: DegreeNode[] = [
  {
    id: "zero",
    label: "0",
    x: 50,
    y: 92,
    ce: true,
    title: "0 — the computable degree",
    body: "Every computable set and every partial recursive function lives here. It is the least degree: a computable function is reducible to anything at all.",
  },
  {
    id: "m",
    label: "m",
    x: 14,
    y: 72,
    title: "m — a minimal degree",
    body: "A degree strictly above 0 with nothing strictly between it and 0. Spector built one below 0''; Sacks later found one below 0'. Minimal degrees are never c.e.",
  },
  {
    id: "a",
    label: "a",
    x: 34,
    y: 66,
    ce: true,
    title: "a — a c.e. degree",
    body: "The degree of a computably enumerable set that is neither computable nor as hard as the halting problem. Friedberg and Muchnik built a and b so that neither computes the other.",
  },
  {
    id: "b",
    label: "b",
    x: 66,
    y: 66,
    ce: true,
    title: "b — a c.e. degree incomparable with a",
    body: "The partner of a. Neither a ≤ᵀ b nor b ≤ᵀ a, so the Turing degrees are not a linear order, not even among the c.e. degrees.",
  },
  {
    id: "join",
    label: "a ⊕ b",
    x: 50,
    y: 52,
    ce: true,
    title: "a ⊕ b — the join",
    body: "The degree of A ⊕ B = {2n : n ∈ A} ∪ {2n+1 : n ∈ B}. It computes both a and b, and anything that computes both computes it, so it is their least upper bound.",
  },
  {
    id: "zp",
    label: "0′",
    x: 50,
    y: 40,
    ce: true,
    title: "0′ — the halting problem",
    body: "The jump of 0: the degree of the set of programs that halt on their own code. Every c.e. set is computable from it, and it is itself c.e., so it is the greatest c.e. degree.",
  },
  {
    id: "c",
    label: "c",
    x: 80,
    y: 28,
    title: "c — a jump-inversion witness",
    body: "A degree with c′ = 0″. Friedberg showed every degree at or above 0′ is the jump of something, so the jump is onto the cone above 0′.",
  },
  {
    id: "zpp",
    label: "0″",
    x: 50,
    y: 16,
    title: "0″ — the double jump",
    body: "The halting problem relative to the halting problem. Deciding whether a program halts on every input (totality) sits exactly here.",
  },
  {
    id: "omega",
    label: "⋮",
    x: 50,
    y: 5,
    title: "0‴, 0⁗, … — the arithmetical hierarchy",
    body: "Iterating the jump climbs through the arithmetical sets one quantifier at a time (Post's theorem). Their union, 0^(ω), is the degree of first-order arithmetic.",
  },
];

const EDGES: Edge[] = [
  ["zero", "m"],
  ["zero", "a"],
  ["zero", "b"],
  ["a", "join"],
  ["b", "join"],
  ["join", "zp"],
  ["m", "zp"],
  ["zp", "c"],
  ["c", "zpp"],
  ["zp", "zpp"],
  ["zpp", "omega"],
];

const THEOREMS: Theorem[] = [
  {
    id: "preorder",
    short: "≤ᵀ is a preorder",
    title: "Turing reducibility is reflexive and transitive",
    statement: "f ≤ᵀ f, and if f ≤ᵀ g and g ≤ᵀ h then f ≤ᵀ h.",
    why: "This is what lets the arrows compose: a path upward in the diagram is itself a reduction. Without transitivity there would be no structure to draw.",
    nodes: ["zero", "a", "join", "zp", "zpp", "omega"],
    edges: [["zero", "a"], ["a", "join"], ["join", "zp"], ["zp", "zpp"], ["zpp", "omega"]],
    lean: "mathlib",
    leanNote: "In mathlib as TuringReducible.refl, TuringReducible.trans and an IsPreorder instance.",
    leanCode: `abbrev TuringReducible (f g : ℕ →. ℕ) : Prop :=
  RecursiveIn {g} f

theorem TuringReducible.trans {f g h : ℕ →. ℕ}
    (hg : f ≤ᵀ g) (hh : g ≤ᵀ h) : f ≤ᵀ h

instance : IsPreorder (ℕ →. ℕ) TuringReducible`,
    leanLink: `${DOCS}#TuringReducible`,
  },
  {
    id: "degrees",
    short: "Degrees are a partial order",
    title: "A Turing degree is an equivalence class under ≡ᵀ",
    statement: "f ≡ᵀ g iff f ≤ᵀ g and g ≤ᵀ f. The degrees are the classes of this relation, ordered by ≤ᵀ on representatives.",
    why: "Every dot in the diagram is a whole class of functions that compute each other. Antisymmetrizing a preorder is exactly how you turn 'can simulate' into 'is as hard as'.",
    nodes: NODES.map((n) => n.id),
    lean: "mathlib",
    leanNote: "In mathlib: TuringDegree is the Antisymmetrization of ≤ᵀ, with the inherited PartialOrder instance.",
    leanCode: `abbrev TuringEquivalent (f g : ℕ →. ℕ) : Prop :=
  AntisymmRel TuringReducible f g

abbrev TuringDegree :=
  Antisymmetrization (ℕ →. ℕ) TuringReducible

instance : PartialOrder TuringDegree`,
    leanLink: `${DOCS}#TuringDegree`,
  },
  {
    id: "least",
    short: "0 is the least degree",
    title: "The computable functions sit at the bottom",
    statement: "f is partial recursive iff f ≤ᵀ g for every g.",
    why: "Computable means 'needs no oracle', so a computable function reduces to anything. Conversely, reducing to a constant oracle gives you nothing, so f must already be computable.",
    nodes: ["zero", "m", "a", "b"],
    edges: [["zero", "m"], ["zero", "a"], ["zero", "b"]],
    lean: "mathlib",
    leanNote: "In mathlib as partrec_iff_forall_turingReducible, via Partrec.turingReducible and TuringReducible.partrec_of_const.",
    leanCode: `theorem Partrec.turingReducible {f g : ℕ →. ℕ}
    (pF : Partrec f) : f ≤ᵀ g

theorem partrec_iff_forall_turingReducible {f : ℕ →. ℕ} :
    Partrec f ↔ ∀ g, f ≤ᵀ g`,
    leanLink: `${DOCS}#partrec_iff_forall_turingReducible`,
  },
  {
    id: "join",
    short: "Join is a least upper bound",
    title: "Any two degrees have a least upper bound",
    statement: "deg(A ⊕ B) is the least degree above both deg(A) and deg(B). So the degrees form an upper semilattice.",
    why: "Two incomparable degrees still have a canonical common ancestor. The dot labelled a ⊕ b is exactly this: interleave the two sets and you can read off either one.",
    nodes: ["a", "b", "join"],
    edges: [["a", "join"], ["b", "join"]],
    lean: "partial",
    leanNote: "Not yet in mathlib: the docs page defines the order but no join or SemilatticeSup instance. The join of partial functions is a natural next contribution.",
    leanCode: `-- not in mathlib yet; the shape it would take
def join (f g : ℕ →. ℕ) : ℕ →. ℕ :=
  fun n => if n % 2 = 0 then f (n / 2) else g (n / 2)

instance : SemilatticeSup TuringDegree`,
  },
  {
    id: "jump",
    short: "The jump goes strictly up",
    title: "a <ᵀ a′ for every degree a",
    statement: "The halting problem relative to A is computable from nothing weaker than A, and A cannot compute it. So 0 < 0′ < 0″ < …",
    why: "Relativize the undecidability of halting. This is the ladder up the centre of the diagram, and Post's theorem ties each rung to one more quantifier of arithmetic.",
    nodes: ["zero", "zp", "zpp", "omega"],
    edges: [["join", "zp"], ["zp", "zpp"], ["zpp", "omega"]],
    lean: "open",
    leanNote: "Not in mathlib. The jump needs a universal oracle machine over ℕ →. ℕ, which mathlib's RecursiveIn does not yet package.",
  },
  {
    id: "kleene-post",
    short: "Kleene–Post: incomparable degrees",
    title: "There are incomparable degrees below 0′",
    year: "1954",
    statement: "There exist A, B ≤ᵀ 0′ with A ≰ᵀ B and B ≰ᵀ A.",
    why: "The first finite-extension argument. It shows the degrees are not a line, and it is the template for every priority construction that followed.",
    nodes: ["a", "b", "zp"],
    edges: [["a", "join"], ["b", "join"], ["join", "zp"]],
    lean: "open",
    leanNote: "Not formalized. A finite-extension construction over mathlib's Partrec machinery is feasible and would be the first non-trivial degree-theoretic theorem there.",
  },
  {
    id: "friedberg-muchnik",
    short: "Friedberg–Muchnik: Post's problem",
    title: "There are incomparable c.e. degrees",
    year: "1956–57",
    statement: "There exist c.e. sets A, B with A ≰ᵀ B and B ≰ᵀ A. In particular 0 < deg(A) < 0′: Post's problem has a positive answer.",
    why: "Kleene–Post gave incomparables, but not c.e. ones. The finite-injury priority method, invented independently by Friedberg and Muchnik, makes the construction effective enough to stay c.e.",
    nodes: ["zero", "a", "b", "zp"],
    edges: [["zero", "a"], ["zero", "b"]],
    lean: "open",
    leanNote: "Not formalized. Priority arguments are the natural stress test for a Lean computability library.",
  },
  {
    id: "spector",
    short: "Spector: a minimal degree",
    title: "There is a minimal degree",
    year: "1956",
    statement: "There is a degree m > 0 such that no degree lies strictly between 0 and m. Sacks (1961) found one below 0′.",
    why: "So the degrees are not dense everywhere, in contrast to the c.e. degrees, which Sacks showed are dense. Minimal degrees are built by forcing with perfect trees rather than finite extensions.",
    nodes: ["zero", "m", "zp"],
    edges: [["zero", "m"], ["m", "zp"]],
    lean: "open",
    leanNote: "Not formalized.",
  },
  {
    id: "jump-inversion",
    short: "Friedberg jump inversion",
    title: "Every degree above 0′ is a jump",
    year: "1957",
    statement: "For every d ≥ 0′ there is a c with c′ = d. In fact c can be chosen with c ⊕ 0′ = d.",
    why: "The jump is not just strictly increasing; it is onto the cone above 0′. The dot c is the witness for d = 0″.",
    nodes: ["zp", "c", "zpp"],
    edges: [["zp", "c"], ["c", "zpp"]],
    lean: "open",
    leanNote: "Not formalized; depends on a jump operator first.",
  },
];

const STATUS: Record<LeanStatus, { label: string; tone: string }> = {
  mathlib: { label: "In mathlib", tone: "ok" },
  partial: { label: "Order in mathlib, join not yet", tone: "mid" },
  open: { label: "Classical, not yet formalized", tone: "off" },
};

const CSS = `
.td-root {
  --bg: #fbfaf6; --panel: #ffffff; --line: #d4cfc0; --fg: #0d0d0d; --muted: #7a7468;
  --accent: #4a3590; --accent-dark: #291d5f; --accent-soft: #e7e1f3; --accent-hi: #b9a8ec;
  --chip: #f1eee4; --code-bg: #f3f0eb; --ok: #2f6b4f; --ok-soft: #e3efe8; --mid: #8a5a00; --mid-soft: #f6ecd2; --off: #7a7468; --off-soft: #eeebe4;
  --serif: "Fraunces", "Iowan Old Style", Charter, Georgia, serif;
  --sans: "Inter", -apple-system, system-ui, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, Menlo, monospace;
  min-height: 100vh; background: var(--bg); color: var(--fg); font: 15px/1.55 var(--sans);
  padding: 28px max(16px, env(safe-area-inset-right, 0px)) 48px max(16px, env(safe-area-inset-left, 0px));
}
@media (prefers-color-scheme: dark) {
  .td-root {
    --bg: #15131c; --panel: #1f1b2a; --line: #3a3448; --fg: #ece9f5; --muted: #a39fb8;
    --accent: #b9a8ec; --accent-dark: #d9cdfb; --accent-soft: #2b2340; --accent-hi: #6b58b8;
    --chip: #272234; --code-bg: #262131; --ok: #7cc39b; --ok-soft: #22352b; --mid: #e0b35a; --mid-soft: #3a3020; --off: #a39fb8; --off-soft: #2a2733;
  }
}
.td-root *, .td-root *::before, .td-root *::after { box-sizing: border-box; }
.td-wrap { max-width: 1120px; margin: 0 auto; display: grid; gap: 22px; }
.td-head { display: grid; gap: 6px; }
.td-head h1 { font: 800 clamp(26px, 4vw, 36px)/1.1 var(--serif); margin: 0; letter-spacing: -0.01em; text-wrap: balance; }
.td-lede { margin: 0; color: var(--muted); max-width: 70ch; }
.td-lede b { color: var(--fg); font-weight: 600; }
.td-main { display: grid; grid-template-columns: minmax(0, 520px) minmax(0, 1fr); gap: 28px; align-items: start; }
@media (max-width: 880px) { .td-main { grid-template-columns: minmax(0, 1fr); } }
.td-board { display: grid; gap: 10px; min-width: 0; }
.td-svg { width: 100%; height: auto; display: block; background: var(--panel); border: 2px solid var(--fg); border-radius: 16px; box-shadow: 6px 6px 0 var(--accent); }
.td-svg .edge { stroke: var(--line); stroke-width: 1.6; fill: none; transition: stroke .15s, stroke-width .15s, opacity .15s; }
.td-svg .edge.hot { stroke: var(--accent); stroke-width: 2.6; }
.td-svg.focus .edge:not(.hot) { opacity: .35; }
.td-svg .node { cursor: pointer; }
.td-svg .node circle { fill: var(--panel); stroke: var(--fg); stroke-width: 1.8; transition: fill .15s, stroke .15s, r .15s, opacity .15s; }
.td-svg .node.ce circle { fill: var(--accent-soft); }
.td-svg .node.hot circle { fill: var(--accent); stroke: var(--accent-dark); }
.td-svg .node.sel circle { stroke-width: 3; }
.td-svg.focus .node:not(.hot) { opacity: .4; }
.td-svg .node text { font: 600 4.2px var(--serif); fill: var(--fg); text-anchor: middle; dominant-baseline: central; pointer-events: none; }
.td-svg .node.hot text { fill: #fff; }
@media (prefers-color-scheme: dark) { .td-svg .node.hot text { fill: #15131c; } }
.td-svg .node:focus-visible { outline: none; }
.td-svg .node:focus-visible circle { stroke: var(--accent-hi); stroke-width: 3; }
.td-svg .region { fill: var(--accent-soft); opacity: .45; stroke: none; }
.td-svg .region-label { font: 600 3.2px var(--sans); fill: var(--muted); letter-spacing: .08em; text-transform: uppercase; }
.td-legend { display: flex; flex-wrap: wrap; gap: 14px; color: var(--muted); font-size: 13px; align-items: center; }
.td-legend span { display: inline-flex; align-items: center; gap: 6px; }
.td-legend i { width: 12px; height: 12px; border-radius: 50%; border: 1.6px solid var(--fg); display: inline-block; }
.td-legend i.ce { background: var(--accent-soft); }
.td-legend i.hot { background: var(--accent); border-color: var(--accent-dark); }
.td-panel { display: grid; gap: 14px; min-width: 0; }
.td-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.td-chip { font: 500 13px var(--sans); color: var(--fg); background: var(--chip); border: 1px solid var(--line); border-radius: 999px; padding: 5px 12px; cursor: pointer; transition: background .12s, border-color .12s; }
.td-chip:hover { border-color: var(--muted); }
.td-chip.on { background: var(--accent); border-color: var(--accent-dark); color: #fff; }
@media (prefers-color-scheme: dark) { .td-chip.on { color: #15131c; } }
.td-chip:focus-visible, .td-btn:focus-visible, .td-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.td-card { background: var(--panel); border: 2px solid var(--fg); border-radius: 16px; padding: 16px 18px; display: grid; gap: 10px; box-shadow: 5px 5px 0 var(--accent); min-width: 0; }
.td-card h2 { font: 600 11px/1.2 var(--sans); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 0; }
.td-card h3 { font: 700 20px/1.25 var(--serif); margin: 0; letter-spacing: -0.005em; }
.td-card p { margin: 0; }
.td-year { color: var(--muted); font-weight: 500; font-size: 14px; margin-left: 8px; }
.td-statement { font-family: var(--serif); font-size: 17px; line-height: 1.5; padding-left: 12px; border-left: 3px solid var(--accent); }
.td-why { color: var(--muted); }
.td-badge { display: inline-flex; align-items: center; gap: 7px; font: 600 12.5px var(--sans); padding: 4px 10px; border-radius: 999px; width: fit-content; }
.td-badge::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
.td-badge.ok { color: var(--ok); background: var(--ok-soft); }
.td-badge.mid { color: var(--mid); background: var(--mid-soft); }
.td-badge.off { color: var(--off); background: var(--off-soft); }
.td-lean { font: 12.5px/1.55 var(--mono); background: var(--code-bg); border-radius: 8px; padding: 10px 12px; overflow-x: auto; white-space: pre; margin: 0; }
.td-note { font-size: 13.5px; color: var(--muted); }
.td-link { color: var(--accent); font-weight: 600; text-decoration: none; }
.td-link:hover { text-decoration: underline; }
.td-nav { display: flex; gap: 8px; align-items: center; }
.td-btn { font: 500 13px var(--sans); color: var(--fg); background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 6px 11px; cursor: pointer; min-width: 40px; }
.td-btn:hover:not(:disabled) { border-color: var(--muted); }
.td-btn:disabled { opacity: .4; cursor: default; }
.td-count { margin-left: auto; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.td-foot { color: var(--muted); font-size: 13px; max-width: 86ch; }
.td-foot code { font: 12px var(--mono); background: var(--code-bg); padding: 1px 5px; border-radius: 4px; }
.td-foot a { color: var(--accent); }
`;

const FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700;9..144,800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap";

function edgeKey(e: Edge) {
  return `${e[0]}-${e[1]}`;
}

export function TuringDegreesApp() {
  const [theoremIdx, setTheoremIdx] = useState(0);
  const [selectedNode, setSelectedNode] = useState<NodeId | null>(null);

  const theorem = THEOREMS[theoremIdx];
  const nodeById = useMemo(() => Object.fromEntries(NODES.map((n) => [n.id, n])) as Record<NodeId, DegreeNode>, []);

  // The highlight comes from the selected node when there is one, else from the theorem.
  const hot = useMemo(() => {
    if (selectedNode) {
      const nodes = new Set<NodeId>([selectedNode]);
      const edges = new Set<string>();
      for (const e of EDGES) {
        if (e[0] === selectedNode || e[1] === selectedNode) {
          edges.add(edgeKey(e));
          nodes.add(e[0]);
          nodes.add(e[1]);
        }
      }
      return { nodes, edges };
    }
    return { nodes: new Set<NodeId>(theorem.nodes), edges: new Set((theorem.edges ?? []).map(edgeKey)) };
  }, [selectedNode, theorem]);

  useEffect(() => {
    document.title = "Turing Degrees · Elan Roth";
  }, []);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
      if (ev.key === "ArrowRight") {
        setSelectedNode(null);
        setTheoremIdx((i) => Math.min(THEOREMS.length - 1, i + 1));
      } else if (ev.key === "ArrowLeft") {
        setSelectedNode(null);
        setTheoremIdx((i) => Math.max(0, i - 1));
      } else if (ev.key === "Escape") {
        setSelectedNode(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pickTheorem = (i: number) => {
    setSelectedNode(null);
    setTheoremIdx(i);
  };

  const status = STATUS[theorem.lean];
  const node = selectedNode ? nodeById[selectedNode] : null;

  return (
    <div className="td-root">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link rel="stylesheet" href={FONTS_HREF} />
      <style>{CSS}</style>
      <div className="td-wrap">
        <header className="td-head">
          <h1>Turing Degrees</h1>
          <p className="td-lede">
            A map of how hard non-computable problems are. A dot is a <b>degree</b>: everything that can be computed from a given
            oracle, with a line meaning the lower dot is computable from the upper one. Pick a theorem to see which landmarks it
            placed, and what <b>mathlib</b> already knows about it.
          </p>
        </header>

        <div className="td-main">
          <div className="td-board">
            <svg
              className={`td-svg${hot.nodes.size < NODES.length ? " focus" : ""}`}
              viewBox="0 0 100 100"
              role="img"
              aria-label="Hasse diagram of landmark Turing degrees"
            >
              <rect className="region" x="18" y="34" width="64" height="63" rx="6" />
              <text className="region-label" x="80" y="94.4" textAnchor="end">c.e. degrees</text>
              {EDGES.map((e) => {
                const a = nodeById[e[0]];
                const b = nodeById[e[1]];
                return (
                  <line
                    key={edgeKey(e)}
                    className={`edge${hot.edges.has(edgeKey(e)) ? " hot" : ""}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                  />
                );
              })}
              {NODES.map((n) => {
                const isHot = hot.nodes.has(n.id);
                const cls = `node${n.ce ? " ce" : ""}${isHot ? " hot" : ""}${selectedNode === n.id ? " sel" : ""}`;
                return (
                  <g
                    key={n.id}
                    className={cls}
                    tabIndex={0}
                    role="button"
                    aria-label={n.title}
                    aria-pressed={selectedNode === n.id}
                    onClick={() => setSelectedNode((cur) => (cur === n.id ? null : n.id))}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        setSelectedNode((cur) => (cur === n.id ? null : n.id));
                      }
                    }}
                  >
                    <circle cx={n.x} cy={n.y} r={n.id === "join" ? 6.2 : n.id === "omega" ? 4.2 : 5} />
                    <text x={n.x} y={n.y + 0.2}>
                      {n.label}
                    </text>
                  </g>
                );
              })}
            </svg>
            <div className="td-legend">
              <span>
                <i className="ce" /> computably enumerable
              </span>
              <span>
                <i /> not c.e.
              </span>
              <span>
                <i className="hot" /> placed by the selected theorem
              </span>
            </div>
          </div>

          <div className="td-panel">
            <div className="td-chips" role="tablist" aria-label="Theorems">
              {THEOREMS.map((t, i) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={!selectedNode && i === theoremIdx}
                  className={`td-chip${!selectedNode && i === theoremIdx ? " on" : ""}`}
                  onClick={() => pickTheorem(i)}
                >
                  {t.short}
                </button>
              ))}
            </div>

            {node ? (
              <div className="td-card">
                <h2>Degree</h2>
                <h3>{node.title}</h3>
                <p>{node.body}</p>
                <button type="button" className="td-btn" style={{ width: "fit-content" }} onClick={() => setSelectedNode(null)}>
                  Back to theorems
                </button>
              </div>
            ) : (
              <div className="td-card">
                <h2>Theorem</h2>
                <h3>
                  {theorem.title}
                  {theorem.year && <span className="td-year">{theorem.year}</span>}
                </h3>
                <p className="td-statement">{theorem.statement}</p>
                <p className="td-why">{theorem.why}</p>
                <div className="td-nav">
                  <button type="button" className="td-btn" onClick={() => pickTheorem(theoremIdx - 1)} disabled={theoremIdx === 0} aria-label="Previous theorem">
                    ◀
                  </button>
                  <button
                    type="button"
                    className="td-btn"
                    onClick={() => pickTheorem(theoremIdx + 1)}
                    disabled={theoremIdx === THEOREMS.length - 1}
                    aria-label="Next theorem"
                  >
                    ▶
                  </button>
                  <span className="td-count">
                    {theoremIdx + 1} / {THEOREMS.length}
                  </span>
                </div>
              </div>
            )}

            {!node && (
              <div className="td-card">
                <h2>In Lean</h2>
                <span className={`td-badge ${status.tone}`}>{status.label}</span>
                <p className="td-note">{theorem.leanNote}</p>
                {theorem.leanCode && <pre className="td-lean">{theorem.leanCode}</pre>}
                {theorem.leanLink && (
                  <a className="td-link" href={theorem.leanLink} target="_blank" rel="noreferrer">
                    Open in the mathlib docs →
                  </a>
                )}
              </div>
            )}
          </div>
        </div>

        <footer className="td-foot">
          The order, the degrees and the bottom element come from{" "}
          <a href={DOCS} target="_blank" rel="noreferrer">
            <code>Mathlib.Computability.TuringDegree</code>
          </a>
          , which I contributed to mathlib. The rest of the map is classical computability theory (Soare, <i>Recursively Enumerable
          Sets and Degrees</i>; Odifreddi, <i>Classical Recursion Theory</i>). Keys: ← → step through theorems, Esc clears a selected degree.
        </footer>
      </div>
    </div>
  );
}
