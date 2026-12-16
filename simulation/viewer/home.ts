/** Home page: the simulations from /api/sims, one card each; clicking a card opens its main page. */
import type { SimEntry } from "./sims/registry.ts";

// links from before the home page existed (/?replay=...) belong to the match replay viewer
if (new URLSearchParams(location.search).has("replay")) location.replace(`/match${location.search}`);

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function main(): Promise<void> {
  const sims = (await (await fetch("/api/sims")).json()) as SimEntry[];
  document.getElementById("sims")!.innerHTML = sims
    .map(
      (s) => `<li class="card" data-sim="${esc(s.id)}">
  <h2><a href="${esc(s.pages[0]!.href)}">${esc(s.title)}</a></h2>
  <p>${esc(s.summary)}</p>
  <code>${esc(s.cli)}</code>
</li>`,
    )
    .join("");
}

void main();
