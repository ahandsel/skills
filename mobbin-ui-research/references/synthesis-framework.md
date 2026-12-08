# UX synthesis framework

Analyze Mobbin results through these lenses, then structure the output using the appropriate template.

---


## Part 1: Analysis lenses


### 1. Screen moment

What part of the user journey is this?
For example, first launch, onboarding, core task, settings, or error recovery.


### 2. User job

What is the user trying to accomplish at this moment?
What triggered them to be on this screen?


### 3. Information hierarchy

What appears first, second, and last?
What gets the most visual weight?
What is the reading order?


### 4. Trust mechanism

How does the interface reduce uncertainty or anxiety?
Look for security messages, fee breakdowns, confirmation checklists, familiar brand cues, social proof, and progress indicators.


### 5. Action model

What is the primary CTA?
What is secondary?
Is there a destructive action, and how is it visually separated?
How many actions compete for attention?


### 6. Progressive disclosure

What is hidden until needed?
Look for expandable sections, "learn more" links, advanced settings behind toggles, tooltips, and info icons.


### 7. Recovery

What happens when the user is blocked, makes an error, or wants to go back?
Look for error states, undo options, back buttons, help links, and retry mechanisms.


### 8. Reusable pattern

What specific UI pattern could be extracted and applied to the user's product?
Name it concretely (for example, "inline fee breakdown with expandable details", not "good transparency").

---


## Part 2: Output templates

Choose the template that best fits the user's research goal.


### Template A: Research summary (default)

Use when the user wants to understand patterns across a category or a flow type.
Lead with the screen comparison table so the user can scan before reading prose.

```markdown
# Mobbin research summary

## Research goal

Briefly restate the goal.

## Searches used

List the concrete Mobbin queries used and the platforms searched.

## Screens reviewed

| App | Pattern | Notable detail | Link          |
| --- | ------- | -------------- | ------------- |
| ... | ...     | ...            | [Mobbin](url) |

One row per screen referenced. Every row MUST have a Mobbin link.

## Pattern clusters

Group the rows above into 2-5 recurring UI patterns. Attribute each to specific apps (linked).

## Key observations

Explain what the screens reveal about product design thinking.

## UX opportunities

Translate findings into design opportunities for the user's product.

## Recommendations

Give concrete, actionable design recommendations.

## Reusable patterns

List reusable UI patterns the user can apply, with app references.
```


### Template B: Competitive comparison

Use when the user wants to compare how different apps handle the same screen or flow.

```markdown
# Competitive UI comparison

## Screen or flow compared

What specific moment is being compared.

## Comparison table

| App | Pattern | Strength | Weakness | Reusable idea |
| --- | ------- | -------- | -------- | ------------- |
| ... | ...     | ...      | ...      | ...           |

## Winner analysis

Which approach works best and why.

## Recommendation

What the user's product should adopt, combine, or avoid.
```


### Template C: Product decision log

Use when the user wants to formalize research into a design decision.

```markdown
# Product decision log

## Context

What prompted this research, and which product area is affected.

## Problem

The specific UX problem being solved.

## Options considered

List the patterns found, with app references.

## Decision

The recommended approach.

## Rationale

Why this approach, grounded in the Mobbin findings.

## Consequences

What this decision enables and constrains.

## Success metrics

How to measure whether this decision worked.
```

---


## Choosing a template

* The user says "research X patterns" or "how do apps handle X" -> **Template A**
* The user says "compare how apps do X" or "competitive audit" -> **Template B**
* The user says "help me decide" or "what should we do for X" -> **Template C**
* If unclear, default to **Template A** and offer to convert to another format.
