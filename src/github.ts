// Read-only GitHub access for Intake. Every call is a `gh api graphql` query; nothing here writes.
import type { LinkedIssue, PullRecord } from "./intake.js";

export interface GitHubReader {
  listOpenPulls(repo: string): Promise<PullRecord[]>;
  getPull(repo: string, n: number): Promise<PullRecord>;
  getIssue(repo: string, n: number): Promise<LinkedIssue>;
}

/** Runs `gh` with these arguments and returns its standard output. */
export type CommandRunner = (args: string[]) => Promise<string>;

const FILES_PAGE = 100;
const PULLS_PAGE = 25;

const ISSUE_FIELDS = `
  number
  state
  labels(first: 50) { nodes { name } }
  closedEvents: timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login } } } }
  comments(last: 30) { nodes { author { login } body } }
`;

const PULL_FIELDS = `
  number
  title
  state
  isDraft
  createdAt
  headRefOid
  mergeable
  additions
  deletions
  authorAssociation
  author { __typename login }
  files(first: ${FILES_PAGE}) { nodes { path } pageInfo { hasNextPage endCursor } }
  closingIssuesReferences(first: 20) { nodes { ${ISSUE_FIELDS} } }
`;

const LIST_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: ${PULLS_PAGE}, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      nodes { ${PULL_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const PULL_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { ${PULL_FIELDS} }
  }
}`;

const FILES_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: ${FILES_PAGE}, after: $after) { nodes { path } pageInfo { hasNextPage endCursor } }
    }
  }
}`;

const ISSUE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { ${ISSUE_FIELDS} }
  }
}`;

interface Connection<T> {
  nodes?: (T | null)[] | null;
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null;
}

interface IssueNode {
  number: number;
  state: string;
  labels?: Connection<{ name: string }> | null;
  closedEvents?: Connection<{ actor?: { login?: string } | null }> | null;
  comments?: Connection<{ author?: { login?: string } | null; body?: string | null }> | null;
}

interface PullNode {
  number: number;
  title: string;
  state?: string;
  isDraft: boolean;
  createdAt: string;
  headRefOid?: string | null;
  mergeable: string;
  additions: number;
  deletions: number;
  authorAssociation?: string | null;
  author?: { __typename?: string; login?: string } | null;
  files?: Connection<{ path: string }> | null;
  closingIssuesReferences?: Connection<IssueNode> | null;
}

const MAINTAINER_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

function nodesOf<T>(connection: Connection<T> | null | undefined): T[] {
  return (connection?.nodes ?? []).filter((node): node is T => node !== null && node !== undefined);
}

export function parseRepo(repo: string): { owner: string; name: string } {
  const match = /^([\w.-]+)\/([\w.-]+)$/.exec(repo);
  if (!match) throw new Error(`The repository "${repo}" is not written as owner/name.`);
  return { owner: match[1]!, name: match[2]! };
}

export function mapIssue(node: IssueNode): LinkedIssue {
  const state = node.state === "OPEN" ? "OPEN" : "CLOSED";
  const issue: LinkedIssue = {
    number: node.number,
    state,
    labels: nodesOf(node.labels).map((label) => label.name),
  };
  if (state === "CLOSED") {
    const closedBy = nodesOf(node.closedEvents).at(-1)?.actor?.login;
    if (closedBy) {
      issue.closedByLogin = closedBy;
      const closing = nodesOf(node.comments)
        .filter((comment) => comment.author?.login === closedBy && comment.body)
        .at(-1);
      if (closing?.body) issue.sweepComment = closing.body;
    }
  }
  return issue;
}

export function mapPull(node: PullNode, files: string[]): PullRecord {
  const mergeable =
    node.mergeable === "CONFLICTING" || node.mergeable === "MERGEABLE" ? node.mergeable : "UNKNOWN";
  const state = node.state === "OPEN" || node.state === "CLOSED" || node.state === "MERGED" ? node.state : undefined;
  const record: PullRecord = {
    number: node.number,
    title: node.title,
    author: node.author?.login ?? "ghost",
    authorType: node.author?.__typename === "Bot" ? "Bot" : "User",
    isDraft: node.isDraft,
    createdAt: node.createdAt,
    mergeable,
    additions: node.additions,
    deletions: node.deletions,
    files,
    linkedIssues: nodesOf(node.closingIssuesReferences).map(mapIssue),
    isMaintainer: MAINTAINER_ASSOCIATIONS.has(node.authorAssociation ?? ""),
  };
  if (state) record.state = state;
  if (node.headRefOid) record.headSha = node.headRefOid;
  return record;
}

type Variables = Record<string, string | number | null | undefined>;

/** Runs one GraphQL query through `gh api graphql`. A mutation is refused, so nothing here can write. */
async function graphql<T>(run: CommandRunner, text: string, variables: Variables): Promise<T> {
  if (/\bmutation\b/i.test(text)) throw new Error("Fresh Branch only reads from GitHub, so a mutation is refused.");
  const args = ["api", "graphql", "-f", `query=${text}`];
  for (const [key, value] of Object.entries(variables)) {
    if (value === null || value === undefined) continue;
    args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
  }
  const parsed = JSON.parse(await run(args)) as { data?: T; errors?: { message?: string }[] };
  if (parsed.errors?.length) {
    throw new Error(`GitHub answered with an error: ${parsed.errors.map((e) => e.message ?? "unknown").join("; ")}`);
  }
  if (!parsed.data) throw new Error("GitHub answered without any data.");
  return parsed.data;
}

/** One edit of an issue's text, from GitHub's edit history. */
export interface IssueEdit {
  /** Who made the edit; null when GitHub no longer names the account. */
  login: string | null;
  /** When the edit was made, as GitHub writes it (ISO, UTC). */
  editedAt: string;
  /**
   * The whole text of the issue as it was after this edit. GitHub names this field `diff`, but it is not a diff: it
   * is the full body at that revision.
   */
  body: string;
}

/** Who edited the decision issue, and who owns the copy. */
export interface IssueHistory {
  /** Every edit of the issue, newest first. */
  issueEdits(repo: string, n: number): Promise<IssueEdit[]>;
  /** The login of the account that owns the repository. */
  repoOwner(repo: string): Promise<string>;
}

const EDITS_PAGE = 100;
const MAX_EDIT_PAGES = 10;

const EDITS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      userContentEdits(first: ${EDITS_PAGE}, after: $after) {
        nodes { editor { login } editedAt diff }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

interface EditNode {
  editor?: { login?: string | null } | null;
  editedAt: string;
  diff?: string | null;
}

export function ghIssueHistory(run: CommandRunner): IssueHistory {
  return {
    async issueEdits(repo, n) {
      const { owner, name } = parseRepo(repo);
      const edits: IssueEdit[] = [];
      let after: string | null = null;
      for (let page = 0; page < MAX_EDIT_PAGES; page += 1) {
        const data: { repository: { issue: { userContentEdits: Connection<EditNode> | null } | null } } = await graphql(run, EDITS_QUERY, { owner, name, number: n, after });
        const issue = data.repository.issue;
        if (!issue) throw new Error(`Issue ${n} was not found in ${repo}.`);
        const connection: Connection<EditNode> | null = issue.userContentEdits;
        for (const node of nodesOf(connection)) {
          edits.push({ login: node.editor?.login ?? null, editedAt: node.editedAt, body: node.diff ?? "" });
        }
        const info = connection?.pageInfo;
        if (!info?.hasNextPage || !info.endCursor) break;
        after = info.endCursor;
      }
      return edits;
    },

    async repoOwner(repo) {
      parseRepo(repo);
      const parsed = JSON.parse(await run(["api", `repos/${repo}`])) as { owner?: { login?: string } | null };
      const login = parsed.owner?.login;
      if (!login) throw new Error(`GitHub did not name the owner of ${repo}.`);
      return login;
    },
  };
}

/**
 * The default branch of a repository, read with `gh repo view <repo> --json defaultBranchRef`. There is no fallback name:
 * an answer that names no branch (an empty repository has none) is an error that names the repository.
 */
export async function readDefaultBranch(run: CommandRunner, repo: string): Promise<string> {
  parseRepo(repo);
  const answer = await run(["repo", "view", repo, "--json", "defaultBranchRef"]);
  let name: unknown;
  try {
    name = (JSON.parse(answer) as { defaultBranchRef?: { name?: unknown } | null } | null)?.defaultBranchRef?.name;
  } catch {
    name = undefined;
  }
  if (typeof name !== "string" || name.trim() === "") throw new Error(`GitHub did not name the default branch of ${repo}.`);
  return name.trim();
}

export function ghReader(run: CommandRunner): GitHubReader {
  const query = <T>(text: string, variables: Variables): Promise<T> => graphql<T>(run, text, variables);

  async function allFiles(repo: string, node: PullNode): Promise<string[]> {
    const { owner, name } = parseRepo(repo);
    const paths = nodesOf(node.files).map((file) => file.path);
    let page = node.files?.pageInfo;
    while (page?.hasNextPage && page.endCursor) {
      const data = await query<{ repository: { pullRequest: { files: Connection<{ path: string }> } } }>(
        FILES_QUERY,
        { owner, name, number: node.number, after: page.endCursor },
      );
      const files = data.repository.pullRequest.files;
      paths.push(...nodesOf(files).map((file) => file.path));
      page = files.pageInfo;
    }
    return paths;
  }

  return {
    async listOpenPulls(repo) {
      const { owner, name } = parseRepo(repo);
      const pulls: PullRecord[] = [];
      let after: string | null = null;
      for (;;) {
        const data: { repository: { pullRequests: Connection<PullNode> } } = await query(LIST_QUERY, {
          owner,
          name,
          after,
        });
        const connection = data.repository.pullRequests;
        for (const node of nodesOf(connection)) pulls.push(mapPull(node, await allFiles(repo, node)));
        const page = connection.pageInfo;
        if (!page?.hasNextPage || !page.endCursor) return pulls;
        after = page.endCursor;
      }
    },

    async getPull(repo, n) {
      const { owner, name } = parseRepo(repo);
      const data = await query<{ repository: { pullRequest: PullNode | null } }>(PULL_QUERY, {
        owner,
        name,
        number: n,
      });
      const node = data.repository.pullRequest;
      if (!node) throw new Error(`Pull request ${n} was not found in ${repo}.`);
      return mapPull(node, await allFiles(repo, node));
    },

    async getIssue(repo, n) {
      const { owner, name } = parseRepo(repo);
      const data = await query<{ repository: { issue: IssueNode | null } }>(ISSUE_QUERY, {
        owner,
        name,
        number: n,
      });
      if (!data.repository.issue) throw new Error(`Issue ${n} was not found in ${repo}.`);
      return mapIssue(data.repository.issue);
    },
  };
}
