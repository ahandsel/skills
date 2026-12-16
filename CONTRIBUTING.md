# Contributing

Bug reports, fixes, and new skills are welcome.
[Open an issue][issues] before you start a large change, so that we can agree on the approach first.

To install and use the skills, see the [README](README.md).


## Report a problem

Include these details in the issue:

* The skill name, and the prompt that you used.
* The client and its version, from `claude --version` or `codex --version`.
* What you expected, and what happened.

Remove tokens, private URLs, and other sensitive data from any output that you paste.


## Set up the repository

The lint tooling needs Node.js 24 or later and pnpm 11 or later.
`.node-version` pins the exact Node.js version.

```sh
git clone https://github.com/ahandsel/skills.git
cd skills
pnpm install
npm ci --prefix skills-ref
```

| Command          | What it does                                                    |
| ---------------- | --------------------------------------------------------------- |
| `pnpm index`     | List the `pnpm` scripts in `package.json`                       |
| `pnpm lint`      | Run `lint-code`, then `lint-md`, and fail when either one fails |
| `pnpm lint-code` | Format every file with Prettier                                 |
| `pnpm lint-md`   | Lint and fix every Markdown file with markdownlint-cli2         |
| `pnpm test`      | Run every bundled test (`node --test '*/tests/*.test.mjs'`)     |

The `skills-ref` tests need its dependencies, so run `npm ci --prefix skills-ref` before `pnpm test`.


## Add a skill

1. Create a top-level folder with a kebab-case name that describes the task, such as `my-skill/`.
2. Add a `SKILL.md` file whose frontmatter `name` matches the folder name:

   ```markdown
   ---
   name: my-skill
   description: What the skill does and when an agent should use it.
   license: MIT
   ---

   # My skill

   Step-by-step instructions for the agent.
   ```

3. Keep `SKILL.md` focused on the workflow, and move long reference material into a `references/` folder.
4. Add the skill to the matching table in the [Skills](README.md#skills) section of the README.
   If it needs a signed-in CLI, an MCP server, or another skill, also add it to the [Requirements](README.md#requirements) section.
5. Add tests for any helper script in `my-skill/tests/<name>.test.mjs`.
6. Validate the skill with `node skills-ref/scripts/skills-ref.mjs validate my-skill`.
7. Run `pnpm lint` and `pnpm test`, and review the diff before you commit.

Each skill must stand alone, so that it works when someone installs only that folder.
[AGENTS.md](AGENTS.md) holds that rule, the repository layout, and the full conventions for skills, scripts, permissions, and writing style.


## Test a skill in a client

Claude Code loads every skill in a clone of this repository, because `.claude/skills` is a symbolic link to the repository root.
Codex does not, because the repository has no `.agents/skills` folder.
To try your working copy in Codex, link it into your user folder:

```sh
mkdir -p ~/.agents/skills
ln -s "$PWD/my-skill" ~/.agents/skills/my-skill
```


## Checks on pull requests

* The [lint workflow](.github/workflows/lint.yaml) runs `pnpm lint` and fails when the lint step changes a tracked file.
  Run `pnpm lint` locally, and commit the result.
* The [test workflow](.github/workflows/test.yaml) validates every `SKILL.md` file and runs `pnpm test`.

Both workflows also run on pushes to `main`.


## License

By contributing, you agree that your contribution is released under the [MIT License](LICENSE).
When you adapt a skill from another project, keep the upstream license file in the skill folder, name that license in the `license` field, and credit the project in a Credits section.

<!-- Links -->

[issues]: https://github.com/ahandsel/skills/issues
