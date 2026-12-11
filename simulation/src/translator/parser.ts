/** tree-sitter-java, loaded once per process. */
import { Language, Parser, type Node, type Tree } from "web-tree-sitter";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let parser: Parser | null = null;

export async function getParser(): Promise<Parser> {
  if (parser) return parser;
  await Parser.init();
  const wasm = require.resolve("tree-sitter-java/tree-sitter-java.wasm");
  const lang = await Language.load(wasm);
  parser = new Parser();
  parser.setLanguage(lang);
  return parser;
}

export async function parseJava(text: string): Promise<Tree> {
  const p = await getParser();
  const tree = p.parse(text);
  if (!tree) throw new Error("tree-sitter returned no tree");
  return tree;
}

export type { Node, Tree };

/** Named children of a node. */
export function named(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0; i < n.namedChildCount; i++) out.push(n.namedChild(i)!);
  return out;
}

/** All children with a given field name. */
export function fieldAll(n: Node, field: string): Node[] {
  return n.childrenForFieldName(field).filter((c): c is Node => c !== null);
}

/** First syntax error in a tree, if any. */
export function firstError(n: Node): Node | null {
  if (n.type === "ERROR" || n.isMissing) return n;
  if (!n.hasError) return null;
  for (let i = 0; i < n.childCount; i++) {
    const e = firstError(n.child(i)!);
    if (e) return e;
  }
  return n;
}
