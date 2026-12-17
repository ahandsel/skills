#!/usr/bin/env node

// fetch-pr-comments.mjs notes
//
// General notes:
// * Purpose: dump every comment on the pull request for the current git branch as JSON, so a review pass can see the conversation, the review submissions, and the inline threads together.
// * Uses `gh api graphql`, because the inline threads carry the grouping and the `isResolved` and `isOutdated` state that the REST endpoints do not expose. That resolution state is what separates a comment still worth addressing from one already closed out.
// * String variables (owner, repository, thread id, and cursors) go through `-f`, which sends them as strings, and only the integer pull request number goes through `-F`, because `-F` turns a value such as `2048` into a number that GraphQL rejects for a `String` variable.
// * The owner and repository come from the pull request url, which names the base repository, never from the head repository, which on a fork pull request is the fork. The head repository owner is reported as `head_owner` only, so the reader can tell a fork pull request apart.
// * Requires the GitHub CLI installed and authenticated, and the current branch to have an open pull request. `gh pr view` also returns a merged or closed one, so the script stops unless the state is `OPEN`.
// * Adapted from the gh-address-comments skill in openai/skills (Apache License 2.0); LICENSE.txt in the skill folder holds the license.
//
// Usage:
//   node <skill-dir>/scripts/fetch-pr-comments.mjs
//   node <skill-dir>/scripts/fetch-pr-comments.mjs > pr-comments.json
//   node <skill-dir>/scripts/fetch-pr-comments.mjs --help
//
// Output:
// * A JSON object on stdout with `pull_request`, `conversation_comments`, `reviews`, and `review_threads` keys, indented two spaces.
// * Progress and warning lines go to stderr, so redirecting stdout yields clean JSON.
// * The summary line counts the unresolved threads, the outdated ones among them, and the resolved threads, so a skipped thread is visible.
// * Exits 0 on success, 1 when the fetch fails (not authenticated, no open pull request for the branch, GraphQL error), and 2 on an unknown option.
//
// Version history:
// * v1.7 - 2026-12-17 - Exit 1 when the pull request of the branch is merged or closed, instead of returning its comments as if it were open. Count the outdated and the resolved threads in the summary line.
// * v1.6 - 2026-12-08 - Request `headRepositoryOwner` with the pull request and report it as `pull_request.head_owner` (null when the fork was deleted), so a fork pull request is visible in the output and the tests can model one. The GraphQL calls still read the base repository from the url.
// * v1.5 - 2026-12-08 - Pass the owner, repository, thread id, and cursors with `-f` instead of `-F`, so a numeric repository name such as `2048` stays a string and no longer fails with `Could not coerce value 2048 to String`.
// * v1.4 - 2026-12-07 - Generalized for use as a standalone skill: usage lines name <skill-dir> instead of a repository path, and the notes credit the upstream skill.
// * v1.3 - 2026-09-30 - Restore indentation on comments inside fetchAll after the sentence-per-line pass.
// * v1.2 - 2026-09-30 - Apply sentence-per-line formatting to comments.
// * v1.1 - 2026-09-30 - Paginate the comments inside each review thread, which were capped at the first 100, so a long thread is no longer truncated.
// * v1.0 - 2026-08-28 - Initial release. Ports fetch_comments.py to a Node.js ES module and fixes two defects in the original: the pagination loop re-appended the first page of any connection that had already finished, duplicating those comments, and the repository was resolved from the head repository, which is the fork rather than the pull request's own repository on a cross-repository pull request.

import { execFileSync } from 'node:child_process';

const QUERY = `query(
  $owner: String!,
  $repo: String!,
  $number: Int!,
  $commentsCursor: String,
  $reviewsCursor: String,
  $threadsCursor: String
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      number
      url
      title
      state

      # Top-level "Conversation" comments (issue comments on the PR)
      comments(first: 100, after: $commentsCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          body
          createdAt
          updatedAt
          author { login }
        }
      }

      # Review submissions (Approve / Request changes / Comment), with body if present
      reviews(first: 100, after: $reviewsCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          state
          body
          submittedAt
          author { login }
        }
      }

      # Inline review threads (grouped), includes resolved state
      reviewThreads(first: 100, after: $threadsCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          diffSide
          startLine
          startDiffSide
          originalLine
          originalStartLine
          resolvedBy { login }
          comments(first: 100) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              body
              createdAt
              updatedAt
              author { login }
            }
          }
        }
      }
    }
  }
}
`;

// Fetches the remaining comments of one review thread, for a thread that holds more than the first page returned by the main query.
const THREAD_COMMENTS_QUERY = `query($threadId: ID!, $cursor: String) {
  node(id: $threadId) {
    ... on PullRequestReviewThread {
      comments(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          body
          createdAt
          updatedAt
          author { login }
        }
      }
    }
  }
}
`;

const HELP = `Fetch every comment on the pull request for the current git branch.

Usage:
  node <skill-dir>/scripts/fetch-pr-comments.mjs [--help]

Emits a JSON object on stdout with these keys:
  pull_request           Number, url, title, state, owner, repo, and head_owner.
                         owner and repo name the base repository; head_owner is
                         the head repository's owner, which differs on a fork.
  conversation_comments  Top-level comments on the pull request.
  reviews                Review submissions, with state and body.
  review_threads         Inline threads, each with isResolved, isOutdated, path, line, resolvedBy, and its comments.

Requires the GitHub CLI, authenticated with 'gh auth login', and an open pull request for the current branch.

Exit codes:
  0  The JSON was written.
  1  The fetch failed: not authenticated, no open pull request, or a GraphQL error.
  2  An unknown option was given.
`;

function fail(code, message) {
  console.error(`❌ ${message}`);
  process.exit(code);
}

function run(args, input) {
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = error.stderr ? String(error.stderr).trim() : error.message;
    throw new Error(`gh ${args.join(' ')}\n${stderr}`);
  }
}

function runJson(args, input) {
  const out = run(args, input);
  try {
    return JSON.parse(out);
  } catch (error) {
    throw new Error(
      `Failed to parse JSON from 'gh ${args.join(' ')}': ${error.message}\nRaw:\n${out}`,
    );
  }
}

function ensureGhAuthenticated() {
  try {
    run(['auth', 'status']);
  } catch {
    fail(
      1,
      "Not authenticated. Run 'gh auth login' to authenticate the GitHub CLI.",
    );
  }
}

// Resolves the pull request's own repository, which is the base repository.
// The pull request number belongs to the base repository, not to the head repository, so a fork's owner and name would look up the wrong repository (or none at all) on a cross-repository pull request.
// The url always names the base.
function resolveCurrentPrRef() {
  let pr;
  try {
    pr = runJson(['pr', 'view', '--json', 'number,url,headRepositoryOwner']);
  } catch (error) {
    fail(1, `No pull request found for the current branch.\n${error.message}`);
  }

  const match = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(pr.url ?? '');
  if (!match) {
    fail(
      1,
      `Could not read the owner and repository from the pull request url: ${pr.url}`,
    );
  }

  return {
    owner: match[1],
    repo: match[2],
    number: Number(pr.number ?? match[3]),
    // Reported only; never used to look up the pull request.
    headOwner: pr.headRepositoryOwner?.login ?? null,
  };
}

function graphql({
  owner,
  repo,
  number,
  commentsCursor,
  reviewsCursor,
  threadsCursor,
}) {
  const args = [
    'api',
    'graphql',
    '-F',
    'query=@-',
    '-f',
    `owner=${owner}`,
    '-f',
    `repo=${repo}`,
    '-F',
    `number=${number}`,
  ];

  // Only send a cursor that has a value, so the variable stays null rather than an empty string.
  // `-f` keeps every string variable a string; `-F` would turn a numeric repository name or cursor into a number.
  if (commentsCursor) args.push('-f', `commentsCursor=${commentsCursor}`);
  if (reviewsCursor) args.push('-f', `reviewsCursor=${reviewsCursor}`);
  if (threadsCursor) args.push('-f', `threadsCursor=${threadsCursor}`);

  return runJson(args, QUERY);
}

function fetchRemainingThreadComments(thread) {
  let info = thread.comments?.pageInfo;
  while (info?.hasNextPage) {
    let payload;
    try {
      payload = runJson(
        [
          'api',
          'graphql',
          '-F',
          'query=@-',
          '-f',
          `threadId=${thread.id}`,
          '-f',
          `cursor=${info.endCursor}`,
        ],
        THREAD_COMMENTS_QUERY,
      );
    } catch (error) {
      fail(1, error.message);
    }

    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      fail(
        1,
        `GitHub GraphQL errors:\n${JSON.stringify(payload.errors, null, 2)}`,
      );
    }

    const page = payload?.data?.node?.comments;
    if (!page) {
      fail(1, `Review thread ${thread.id} was not found.`);
    }
    thread.comments.nodes.push(...(page.nodes ?? []));
    info = page.pageInfo;
  }

  // The cursor is only needed while paging, so the output keeps the same shape as before.
  if (thread.comments) delete thread.comments.pageInfo;
}

function fetchAll(ref) {
  const conversationComments = [];
  const reviews = [];
  const reviewThreads = [];

  let commentsCursor = null;
  let reviewsCursor = null;
  let threadsCursor = null;

  // A connection that has run out of pages is marked done.
  // The query always returns its first page when its cursor is null, so without these flags the finished connections would be appended again on every later round.
  let commentsDone = false;
  let reviewsDone = false;
  let threadsDone = false;

  let prMeta = null;

  for (;;) {
    let payload;
    try {
      payload = graphql({
        ...ref,
        commentsCursor,
        reviewsCursor,
        threadsCursor,
      });
    } catch (error) {
      fail(1, error.message);
    }

    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      fail(
        1,
        `GitHub GraphQL errors:\n${JSON.stringify(payload.errors, null, 2)}`,
      );
    }

    const pr = payload?.data?.repository?.pullRequest;
    if (!pr) {
      fail(
        1,
        `Pull request ${ref.owner}/${ref.repo}#${ref.number} was not found.`,
      );
    }

    if (prMeta === null) {
      // `gh pr view` falls back to a merged or closed pull request of the branch.
      if (pr.state !== 'OPEN') {
        fail(
          1,
          `Pull request ${ref.owner}/${ref.repo}#${ref.number} of the current branch is ${pr.state}, not open.`,
        );
      }
      prMeta = {
        number: pr.number,
        url: pr.url,
        title: pr.title,
        state: pr.state,
        owner: ref.owner,
        repo: ref.repo,
        head_owner: ref.headOwner,
      };
    }

    if (!commentsDone) {
      conversationComments.push(...(pr.comments?.nodes ?? []));
      const info = pr.comments?.pageInfo;
      commentsCursor = info?.hasNextPage ? info.endCursor : null;
      commentsDone = !commentsCursor;
    }

    if (!reviewsDone) {
      reviews.push(...(pr.reviews?.nodes ?? []));
      const info = pr.reviews?.pageInfo;
      reviewsCursor = info?.hasNextPage ? info.endCursor : null;
      reviewsDone = !reviewsCursor;
    }

    if (!threadsDone) {
      reviewThreads.push(...(pr.reviewThreads?.nodes ?? []));
      const info = pr.reviewThreads?.pageInfo;
      threadsCursor = info?.hasNextPage ? info.endCursor : null;
      threadsDone = !threadsCursor;
    }

    if (commentsDone && reviewsDone && threadsDone) {
      break;
    }
  }

  for (const thread of reviewThreads) {
    fetchRemainingThreadComments(thread);
  }

  return {
    pull_request: prMeta,
    conversation_comments: conversationComments,
    reviews,
    review_threads: reviewThreads,
  };
}

function main() {
  for (const arg of process.argv.slice(2)) {
    if (arg === '-h' || arg === '--help') {
      process.stdout.write(HELP);
      process.exit(0);
    }
    fail(2, `Unknown option: ${arg}. Run with --help for usage.`);
  }

  ensureGhAuthenticated();
  const ref = resolveCurrentPrRef();
  const result = fetchAll(ref);

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);

  const unresolved = result.review_threads.filter(
    (thread) => !thread.isResolved,
  );
  const outdated = unresolved.filter((thread) => thread.isOutdated).length;
  const resolved = result.review_threads.length - unresolved.length;
  console.error(
    `✅ ${ref.owner}/${ref.repo}#${ref.number}: ${result.conversation_comments.length} conversation comment(s), ${result.reviews.length} review(s), ${result.review_threads.length} inline thread(s) (${unresolved.length} unresolved), ${outdated} of the unresolved outdated, ${resolved} resolved.`,
  );
}

main();
