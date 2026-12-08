# Default Japanese UX copy rules

Use these rules only where the repository has no Japanese style guide, no UI component guide, and no existing Japanese copy to follow.
A repository rule always outranks a rule here, and existing copy outranks both, as the rule priority in the skill says.
Tell the user which of these defaults you applied.


## Notation

* Write ASCII letters and digits in half-width form: `ID`, `3 件`, not `ＩＤ`, `３件`.
* Never use half-width katakana.
* End a Japanese sentence with `。`, and separate clauses with `、`.
  Do not use `，` or `．`.
* Use full-width parentheses and brackets around Japanese text: `（）`, `「」`, `『』`.
* After Japanese text, use the full-width colon `：` with no space after it, as in `例：name@example.com`.
  Keep a half-width `:` only inside a technical string, such as a time (`10:30`), a URL, or code.
* Write the wave dash as `〜` (U+301C), as in `〜できます`, not the full-width tilde `～` (U+FF5E).
* Spacing between Japanese and alphanumerics: follow the existing copy.
  When there is none, put a half-width space between Japanese and a half-width word or number, as in `3 件のファイル` and `Google アカウント`, and use the same choice in every row.
* Do not put a space between a number and a unit that is a single symbol, such as `%`: `50%`.
* Write katakana loanwords with the long vowel mark: `ユーザー`, `サーバー`, `フォルダー`.
* Avoid `！` and `？` unless the English copy is a real question, such as a confirmation dialog title.


## Tone

* Use `です` and `ます` in messages, descriptions, and any full sentence, including a tooltip that explains something.
* Do not use `です` or `ます` in labels: buttons, menu items, tabs, column headers, page titles, headings, and a tooltip that only names an action or an element.
  End them with a noun or the plain form of a verb.
* Keep one style per string, and the same style for the same kind of element across the table.


## Natural Japanese, not translated Japanese

* Drop pronouns that the English needs but Japanese does not, such as `あなたの`.
* Drop "please" when the Japanese already reads as a request; do not turn every instruction into `〜してください`.
* Prefer `〜できます` over `〜することができます`, and a direct verb over `〜を行う`.
* Prefer the active voice unless the subject is unknown or unimportant.
* Use a Japanese word over a katakana loanword when the Japanese word is the common one in software UI.
* Keep the copy short; Japanese UI text often has less room than the English.


## UI components

| Component           | Default                                                                                                                                      | Example                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Button              | A noun or a short verb phrase, without `です`, `ます`, or `する`                                                                             | `Save` -> `保存`, `Next` -> `次へ`, `Add member` -> `メンバーを追加`                                            |
| Link                | Say where the link goes or what it does; never `こちら` alone                                                                                | `Learn more` -> `詳細を見る`                                                                                    |
| Text field          | The label is a noun; the placeholder is an example or a short hint                                                                           | `Email address` -> `メールアドレス`, placeholder `例：name@example.com`                                         |
| Tooltip             | A noun phrase without `です` or `ます` when it names an action or an element; one sentence with `です` and `ます` when it explains something | `Copy link` -> `リンクをコピー`, `Only admins can change this setting.` -> `この設定は管理者のみ変更できます。` |
| Error message       | Say what happened and how to fix it, with `です` and `ます`, without blaming the user                                                        | `Invalid email` -> `メールアドレスの形式が正しくありません。`                                                   |
| Confirmation title  | A question that names the action                                                                                                             | `Delete this file?` -> `このファイルを削除しますか？`                                                           |
| Toast or status     | One sentence in the past tense when the action is done                                                                                       | `Saved` -> `保存しました。`                                                                                     |
| Page title, heading | A noun phrase without `。`                                                                                                                   | `Account settings` -> `アカウント設定`                                                                          |
| Accessible name     | Say the purpose of the element, and match its visible label when it has one                                                                  | `Close` -> `閉じる`                                                                                             |
