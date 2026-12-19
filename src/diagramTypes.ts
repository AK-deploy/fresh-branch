// The diagram types of the project and the one name they are compared by. Shared by the queue (which reads a pull
// request's type) and the Examiner (which counts fixtures outside it).

/** The diagram types of the project, by the name its folders and files use (see `canonicalType`). */
export const DIAGRAM_TYPES: ReadonlySet<string> = new Set([
  "flowchart",
  "sequence",
  "class",
  "state",
  "er",
  "gantt",
  "pie",
  "sankey",
  "xychart",
  "mindmap",
  "timeline",
  "journey",
  "git",
  "gitgraph",
  "c4",
  "quadrantchart",
  "requirement",
  "block",
  "kanban",
  "architecture",
  "packet",
  "radar",
  "treemap",
  "railroad",
  "info",
  "agentflow",
  "cynefin",
  "eventmodeling",
  "ishikawa",
  "treeview",
  "usecase",
  "venn",
  "wardley",
  "zenuml",
]);

/** A diagram type's name in one form: lower case, without a `-v2`, `-elk` or `diagram` ending or any punctuation. */
export function canonicalType(name: string): string {
  let text = name.toLowerCase();
  for (;;) {
    const next = text.replace(/[-_ ]?(?:v\d+|elk|diagram)$/, "");
    if (next === text) break;
    text = next;
  }
  return text.replaceAll(/[^a-z0-9]/g, "");
}
