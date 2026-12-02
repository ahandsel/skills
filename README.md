# skills

A library of reusable agent skills.

Each skill is a folder with a `SKILL.md` file that teaches an AI coding agent how to handle one kind of task.
The agent reads the `description` in each skill's frontmatter and loads the full instructions only when a task matches it.


## Skills

No skills have been added yet.
Each new skill gets a row here, with a link to its folder and a one-line summary.


## Use a skill

Clone the repository first:

```sh
git clone https://github.com/ahandsel/skills.git
```


### Claude Code

Inside a clone of this repository, Claude Code loads every skill as a project skill, because `.claude/skills` is a symbolic link to the repository root.

To use a skill in your other projects, link or copy its folder into a Claude Code skills folder:

* `~/.claude/skills/<skill-name>/` makes the skill available in every project.
* `<project>/.claude/skills/<skill-name>/` makes the skill available in that project only.

For example, this command links a skill into your personal skills folder:

```sh
ln -s "$PWD/skills/<skill-name>" ~/.claude/skills/<skill-name>
```

A link picks up changes when you pull this repository, and a copy does not.


### Other agents

Other agents that read the `SKILL.md` format can use the same folders.
Place a skill folder wherever your agent looks for skills, as its documentation describes.


## Repository layout

```text
<skill-name>/           One skill per top-level folder
  SKILL.md              Skill instructions with YAML frontmatter
  scripts/              Optional helper scripts for the skill
  references/           Optional reference docs that the skill loads on demand
.claude/                Claude Code setup
.github/workflows/      CI workflows
.vscode/                Editor settings for the lint tooling
scripts/                Repository tooling, not a skill
```


## Add a skill

1. Create a top-level folder with a kebab-case name, such as `my-skill/`.
2. Add a `SKILL.md` file whose frontmatter `name` matches the folder name:

   ```markdown
   ---
   name: my-skill
   description: What the skill does and when an agent should use it.
   ---

   # My skill

   Step-by-step instructions for the agent.
   ```

3. Keep `SKILL.md` focused on the workflow, and move long reference material into a `references/` folder.
4. Add the skill to the [Skills](#skills) section of this README.
5. Run `pnpm lint` and review the diff before you commit.

[AGENTS.md](AGENTS.md) holds the full conventions for skills, scripts, and writing style.


## Development

The lint tooling needs Node.js 24 or later and pnpm 11 or later.
`.node-version` pins the exact Node.js version.

```sh
pnpm install
```

| Command                 | What it does                                                       |
| ----------------------- | ------------------------------------------------------------------ |
| `pnpm index`            | List the `pnpm` scripts in `package.json`                          |
| `pnpm lint`             | Run `lint-code`, then `lint-md`, and fail when either one fails    |
| `pnpm lint-code`        | Format every file with Prettier                                    |
| `pnpm lint-md`          | Lint and fix every Markdown file with markdownlint-cli2            |
| `pnpm setup-pre-commit` | Install a git pre-commit hook that runs `pnpm lint` before commits |

The [lint workflow](.github/workflows/lint.yaml) runs `pnpm lint` on pull requests and on pushes to `main`.
It fails when the lint step changes a tracked file, so run `pnpm lint` locally and commit the result.


## License

This repository is released under the [MIT License](LICENSE).
