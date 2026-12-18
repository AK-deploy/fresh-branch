import { describe, expect, it } from "vitest";
import { NightStopped, TirionStopped, TransientError, firstSentence, isTransient } from "../src/failures.js";

describe("isTransient", () => {
  it("is true for the network, a time-out and a 5xx answer", () => {
    expect(isTransient(new TransientError("x"))).toBe(true);
    expect(isTransient(new Error("gh: HTTP 502 Bad Gateway"))).toBe(true);
    expect(isTransient(new Error("sonarcloud.io answered 503 for /api/qualitygates."))).toBe(true);
    expect(isTransient(new Error("fetch failed"))).toBe(true);
    expect(isTransient(Object.assign(new Error("oops"), { code: "ECONNRESET" }))).toBe(true);
    expect(isTransient("The request timed out")).toBe(true);
  });

  // Real-looking texts as toolRunner and httpGetJson write them: the command, its exit code and the first stderr line.
  const gh = (stderr: string) => new Error(`The command "gh pr create --draft" failed with code 1: ${stderr}`);
  const git = (verb: string, stderr: string) => new Error(`The command "git ${verb} origin" failed with code 128: ${stderr}`);

  it.each([
    ["DNS, git over https", git("push", "fatal: unable to access 'https://github.com/me/copy/': Could not resolve host: github.com")],
    ["DNS, git over ssh", git("fetch", "ssh: Could not resolve hostname github.com: nodename nor servname provided, or not known")],
    ["connection refused", git("ls-remote", "fatal: unable to access 'https://github.com/me/copy/': Failed to connect to github.com port 443 after 21 ms: Couldn't connect to server")],
    ["connection reset", git("push", "fatal: unable to access 'https://github.com/me/copy/': Recv failure: Connection reset by peer")],
    ["TLS", git("fetch", "fatal: unable to access 'https://github.com/me/copy/': gnutls_handshake() failed: The TLS connection was non-properly terminated.")],
    ["TLS from OpenSSL", git("push", "fatal: unable to access 'https://github.com/me/copy/': OpenSSL SSL_read: SSL_ERROR_SYSCALL, errno 54")],
    ["a hung-up remote", git("push", "fatal: the remote end hung up unexpectedly")],
    ["a git time-out", git("ls-remote", "fatal: unable to access 'https://github.com/me/copy/': Operation timed out after 300000 milliseconds")],
    ["gh offline", gh("error connecting to api.github.com")],
    ["gh dial error", gh('Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host')],
    ["gh HTTP 502", gh("HTTP 502: Bad Gateway (https://api.github.com/graphql)")],
    ["gh HTTP 503", gh("HTTP 503: Service Unavailable (https://api.github.com/repos/me/copy/pulls)")],
    ["gh HTTP 429", gh("HTTP 429: Too Many Requests (https://api.github.com/graphql)")],
    ["GitHub's secondary rate limit", gh("HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.")],
    ["GitHub's primary rate limit", gh("GraphQL: API rate limit exceeded for user ID 123.")],
    ["gh auth status failing", new Error('The command "gh auth status" failed with code 1: github.com')],
    ["an expired gh token", gh("HTTP 401: Bad credentials (https://api.github.com/graphql)")],
    ["no gh login", new Error("You are not logged into any GitHub hosts. To log in, run: gh auth login")],
    ["SonarQube 500", new Error("sonarcloud.io answered 500 for /api/qualitygates/project_status.")],
    ["SonarQube 429", new Error("sonarcloud.io answered 429 for /api/issues/search.")],
    ["a fetch time-out", Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })],
    ["fetch with a cause", new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) })],
    ["a cause that carries only a code", new Error("The request did not finish.", { cause: { code: "UND_ERR_SOCKET" } })],
  ])("is true for %s", (_name, error) => {
    expect(isTransient(error)).toBe(true);
  });

  it.each([
    ["repository not found", git("ls-remote", "remote: Repository not found.")],
    ["ssh permission denied", git("push", "git@github.com: Permission denied (publickey).")],
    ["https permission denied", git("push", "remote: Permission to me/copy.git denied to someone.")],
    ["gh 403 without a rate limit", gh("HTTP 403: Resource not accessible by integration (https://api.github.com/graphql)")],
    ["gh 404", gh("HTTP 404: Not Found (https://api.github.com/repos/me/nothing)")],
    ["a pull request that is not there", new Error("Pull request 6970 was not found in me/copy.")],
    ["a rejected push", git("push", "! [rejected] port/6970 -> port/6970 (non-fast-forward)")],
    ["a pull request number with a 5 in front", new Error("Pull request 512 is closed without a merge, so it was not merged.")],
  ])("is false for %s", (_name, error) => {
    expect(isTransient(error)).toBe(false);
  });

  it("is false for the item's own trouble and for whole-night causes", () => {
    expect(isTransient(new Error("sonarcloud.io answered 404 for /api/x."))).toBe(false);
    expect(isTransient(new Error("The answer was not JSON."))).toBe(false);
    expect(isTransient(new NightStopped("network down"))).toBe(false);
    expect(isTransient(new TirionStopped("timed_out", "timed out"))).toBe(false);
  });
});

describe("firstSentence", () => {
  it("keeps the first sentence of a message", () => {
    expect(firstSentence(new Error("The worktree is broken. Nothing else."))).toBe("The worktree is broken.");
    expect(firstSentence(new Error("no full stop here"))).toBe("no full stop here.");
    expect(firstSentence("Line one\n  goes on. Two.")).toBe("Line one goes on.");
    expect(firstSentence(new Error(""))).toBe("It failed without saying why.");
  });
});

describe("TirionStopped", () => {
  it("carries the classification and the reset time", () => {
    const stop = new TirionStopped("window_limit", "Limit.", 123);
    expect([stop.name, stop.classification, stop.resetAt]).toEqual(["TirionStopped", "window_limit", 123]);
    expect(new TirionStopped("failed", "x").resetAt).toBeNull();
  });
});
