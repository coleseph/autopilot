import type { Manifest } from './manifest.js';

/** What a manifest change relaxes compared with the base, so the reviewer sees it (design section 5). */
export function thresholdsLowered(base: Manifest, head: Manifest): string[] {
  const out: string[] = [];
  for (const bg of base.graders) {
    const hg = head.graders.find((g) => g.id === bg.id && g.rubric === bg.rubric);
    if (!hg) {
      out.push(`grader ${bg.id} removed`);
      continue;
    }
    if (hg.gate.min < bg.gate.min)
      out.push(`${bg.id} min ${String(bg.gate.min)} -> ${String(hg.gate.min)}`);
    if ((hg.gate.maxDrop ?? 0) > (bg.gate.maxDrop ?? 0)) out.push(`${bg.id} maxDrop raised`);
    for (const d of bg.on) if (!hg.on.includes(d)) out.push(`${bg.id} no longer runs on ${d}`);
  }
  for (const [name, bd] of Object.entries(base.datasets)) {
    const hd = head.datasets[name as keyof typeof head.datasets];
    if (!hd) out.push(`dataset ${name} removed`);
    else if (hd.minCases < bd.minCases)
      out.push(`${name} minCases ${String(bd.minCases)} -> ${String(hd.minCases)}`);
  }
  return out;
}
