# Output templates


## Single mode

Answer in the language the user wrote in, and keep the candidates in Japanese.
Repeat the block for each English string.

```markdown
**English:** <English copy>
**Context:** <where and when it shows> - **Component:** <component type, or "none">
**Sources:** <style guide path>, <component guide path>, <existing copy path> (or "built-in defaults")

1. **<candidate 1>**
   * Fits when: <the situation where this candidate is the best choice>
2. **<candidate 2>**
   * Fits when: <...>
3. **<candidate 3>**
   * Fits when: <...>

**Recommendation:** 1. <candidate 1> - <the reason, naming the rule (A, B, C, or D) that decided it>.
```

Example:

```markdown
**English:** Save
**Context:** Settings page footer, saves the form - **Component:** button
**Sources:** built-in defaults

1. **保存**
   * Fits when: the button is a standard form action, as most save buttons are.
2. **変更を保存**
   * Fits when: the page has other save-like actions and the button needs to say what it saves.
3. **保存する**
   * Fits when: the existing copy writes button labels in the plain verb form.

**Recommendation:** 1. 保存 - the button rule (C) asks for a noun label, and no existing copy (D) contradicts it.
```


## Table mode report

1. **Summary** - the file, the table kind, where the Japanese copy went (the column, the `-ja.csv` file, or the `## Japanese copy` section), the rows written, the rows kept, and the rows skipped.
2. **Sources** - the style guide, component guides, glossary, and existing copy you used, and the built-in defaults you applied.
3. **Rows to confirm** - each row where the context was missing or ambiguous, or where two candidates were close, with the key, the copy you wrote, and the alternative.
4. **Consistency decisions** - terms you standardized across rows, and the existing copy each choice follows.
5. **Checker result** - the final checker summary, and each warning you kept, with the reason.
