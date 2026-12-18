// A conservative filter for snippets which could reappear in a later prompt.
export function sensitiveSnippet(text: string) {
  return /:\/\/|www\.|bearer\s|\b(?:gh[pousr]_|github_pat_|lin_api_|sk-)|(?:token|secret|password|api[_-]?key)\s*[:=]|[a-z0-9_-]{32}/iu.test(
    text,
  );
}
