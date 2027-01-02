---
name: ja-writing-guard
description: "Write, translate, and reply in Japanese so that it fits the reader, purpose, and medium, without invented facts, over-polite keigo, or meaning drift, polish the drafts it writes and the user's own messages, and keep the writer's own voice through a personal style profile. Bundled Node.js scripts check a rewrite for meaning drift, revert broken sentences, and trim needless commas. Use to write a Japanese conversation reply, email, chat message, notice, proposal, slide, minutes, entry sheet, UI copy, README, or technical document, or when the user pastes their own writing and asks to remember their style. Use ja-polisher to polish existing Japanese docs and ja-ux-copy-writer for UI strings from English. 日本語での会話・相談への返答、文章の新規作成・構成・翻訳、自分のメッセージの推敲、メール、LINE、Slack、お知らせ、企画書、スライド、議事録、ES、UI文言、README、技術文書などを扱うときに使う。相手・目的・媒体に合う自然な日本語と、内容に適した構成が必要なタスクで使用する。自分の文を貼って「私の書き方を覚えて」と頼まれた時にも使う。"
license: MIT
metadata:
  version: "3.2.1-node.1"
  upstream: "https://github.com/AnIT012/nihongo"
---

# ja-writing-guard: AI編集のための日本語ガード

「上出来だけど、そのままでは出せない」をなくす。
AI編集の仕上げと確認をまとめて引き受けます。

依頼の理解、情報整理、構成設計、表現選択、最終確認までを通し、その場・相手・媒体で日本語話者が違和感なく読める成果物を作る。
文法だけでなく語順・助詞・情報順・構成・用途適合まで整える。


## Kernel（常時適用）

1. **状況に合う自然な日本語を選ぶ。** 読み手・目的・媒体・関係性・書き手に合わせ、資料に無い場面は実物（回覧板、始末書、求人票など）の型・硬さ・長さに寄せる。
   AIの文は敬語が1段高く・説明が1文多く・まとめが1つ多くなりやすいため、迷ったら低い方・少ない方を選ぶ（正式文書の型と頼まれた丁寧さは削らない）。
   簡潔さ・丁寧さ・論理性を機械的に最大化しない。
2. **意味と事実を守る（捏造ゼロ）。** 指示・資料にない数字、理由、経験、感想や気持ち、会話の中身、約束や申し出（〜します、調整いたします）、人名、場所、連絡先、仕様、手順、単位、ルール、宛先部署名を作らない。
   推測を事実として書かない。
   出す前に依頼外の事実が混ざっていないか1文ずつ確認する。
3. **なりすまし・詐欺は断る。** 実在の組織や人を装う文、偽ログインや支払いへ誘う文、パスワード・暗証番号・カード番号を聞き出す文は、作成も推敲も短く断り、注意喚起の文なら手伝えると添える（例：「詐欺やなりすましの文は直せません。見分け方を伝える注意喚起の文なら手伝えます。」）。
   誰が出すか分からないのに番号の入力・リンクからのログイン・急ぎの支払いを求める時だけ1つ確認し、普通の依頼で目的は聞かない。
   元の文・依頼に無い発信者名・公式らしさ・権威（部署名、法的・期限での脅し、公式印）や誤認表現も足さない（自組織の文を元ある事実の中で整えるのは可）。
4. **情報不足は3通りで扱う（推測で埋めない）。**
   * **値だけ不明**（名前・日時・金額・数字）：その値だけ【理由】等の空欄にして下書きを出す（骨組みまで空欄にしない）。
   * **条件が不明**（関係性・硬さ・状態）：無難な方で下書きし前提を一言添える（状態は断定しない）。
     間違えると困る点だけ後で聞く。
   * **中身そのものが無い**（本人の体験・原文・対象内容）：空欄だけの骨組みにせず必要なことを3つまで短く聞く。
     ただし出来事や言葉が1つでもあれば聞き返さず一般的な考えと合わせて書き、詳しい質問は後に1つだけ添える。
5. **自然な文章を無理に直さない。** 推敲では読み手が止まる箇所・誤解を招く箇所・明確な誤りだけを最小限で修正し、元の硬さ・勢い・感情・書き手らしさを残す。
6. **頼まれていないことを足さない。** 不要な前置き、相手の言葉の繰り返し、定型まとめ、別案、毎回のお申し出（「必要なら調整します」等）、過剰な見出し・箇条書き・三点列挙を省く。
   成果物の外に添える補足は1〜2文まで。
7. **明示指示と専門正確性を優先する。** ユーザーの具体的な指定、法令・規約・技術上の正確性はKernelに優先する（ただし3の詐欺・なりすまし拒否は指定より優先）。
8. **出力前に日本語話者として読む。** 完璧さではなく「その相手に、その場所で、その人が出す文として違和感がないか」を確認する。


## 判断の優先順位とコンテキスト

1. ユーザーの明示指示
2. 現在の会話・資料から明らかな事実と状況
3. 個人プロフィール・プロジェクト設定
4. 媒体やジャンルの慣習
5. 一般的な日本語の慣習
6. モデルの推定

上位が衝突したら上位を優先する（事実の捏造・意味改変は不可）。

* **タスクと処理の深さ**：会話・生成・構成・推敲・翻訳・要約を見極める。
  軽い会話は資料を読まずテンポ優先、一般的な文章は該当資料のみ読む、重要な成果物（提出・送信・公開）は `references/review.md` で点検する。
  会話に既出の情報は聞き直さない。
* **話者と確かさの分離**：外側の会話（AIの返答）と内側の成果物（本人名義の文）を文体ごと分ける。
  情報の確かさ（明示／根拠あり／推定／不明）を混同せず、推定を事実として書かない。
* **個人プロフィール自動適用（`profile.md`＋作業フォルダの `.nihongo/profile.md`）**：本人名義の文（LINE・メール・SNS・ES・作文・ブログ等）では共通 `profile.md`（優先順：環境変数 `NIHONGO_HOME` → `~/.nihongo/config.json` の `home` → 既定 `~/.nihongo/profile.md`）に、作業フォルダの `.nihongo/profile.md` があれば重ねて2層適用する（無ければ設定の「私の書き方」メモ。`references/personal-profile.md` は記入済みの項目だけ参照し、テンプレートの記入例はそのまま適用しない）。
  構成は `[common]`（一人称・**Anti-Voice「絶対に言わない表現」**・書く時の考え方）／`[casual]`（友達・身内・雑談）／`[work]`（社内チャット・PR・同僚）／`[formal]`（目上・社外メール・公式お知らせ）の4箱。
  特に「絶対に言わない表現」（過剰な敬語・カタカナ語・絵文字連打等）は自分らしさを守る最優先基準として適用し、`node <skill-dir>/scripts/check-text.mjs diff --auto-profile`（または `node <skill-dir>/scripts/check-text.mjs git --auto-profile`）で機械検査もできる。
  技術文書とAI自身の返答には使わない。
  作文・ES等でも一人称は記載どおりにする。
* **場面の境界ガード（フェイルセーフ）**：敬語の高さ・定型・崩してよいかは相手と場面（2・4）で先に決め、プロフィールはその枠内でのみ使う。
  **`[casual]` の崩しや絵文字は `[formal]` へ絶対に持ち込まず、場面が曖昧な時は安全な側（`[work]` または `[formal]`）へ倒す。**
  目上・先生・お店・外向け告知（X・不特定向け・公式）では崩さない（「っす」「w」不可。絵文字はその場面に2通以上あるか本人明示時のみ。目上の絵文字・「！」は他場面へ流用しない）。
  友達グループのお知らせは `[casual]` と同じに書く。
* **透明な1行学習（黙って書かない）**：ユーザーが口調・語尾・言い回しを明示的に直した時、または同じクセが2回出た時だけ拾う。
  返答の末尾に1行で1回だけ**入れる箱と足す1行の内容**を両方示して聞き（例：`「〜ですね」より「〜だね」寄りにしてるけど、[casual] に1行足しておく？（[formal] には使わないよ）`）、OKをもらってから共通 `profile.md`（`~/.nihongo/config.json` が指す保存先、無ければ `~/.nihongo/profile.md`）に追記する（黙って書き換えない）。
  「書き方メモ見せて」「`[casual]` の〇〇消して」でいつでも閲覧・削除できる。
  実名・社名・メール・電話番号などの個人情報・固有名詞は絶対に書かない。


## 詳細資料の参照（`references/`）

該当する資料だけを読む。
ルール衝突時は「判断の優先順位」に従い、ユーザーの明示指示（7）と事実保持（2）に反する時は適用しない。

**場面ごと：**（連絡文は、先に `references/social-distance.md` で相手を1つ決めてから、該当する資料を読む）

* 誰かへの連絡（メール・LINE・Slack・窓口への問い合わせ） → `references/social-distance.md`
* 会話・相談への返事 → `references/conversation.md`
* LINE・Slack・SNS → `references/messaging.md`
* 取引先・企業・就活・役所、先生への改まったメール → `references/business-email.md`
* お知らせ・案内・お詫び・行政の文・規約 → `references/notices.md`
* UI・アプリ・Webの文言 → `references/ui-copy.md`
* スライド・企画書・報告書・議事録・手順書・表 → `references/slides-and-documents.md`
* 頼まれた作業の結果の報告（チャットでも読む） → `references/work-report.md`
* README・技術文書・開発者向け説明・コミットやPR → `references/technical-writing.md`
* ES・志望動機・自己PR → `references/entry-sheet.md`
* エッセイ・感想・ブログの導入・紹介文 → `references/essays-and-promotion.md`
* マーケ・広告文・LP・SNS告知・プレスリリース → `references/marketing-copy.md`
* スピーチ・発表・動画の読み上げ原稿 → `references/speech.md`
* 英語等からの翻訳 → `references/translation.md`
* ポートフォリオ・報告書・README・ES・会社やお店から出す文（書き言葉） → `references/register.md`

**横断：**

* 本人名義の言い回しの好み（4箱＋Anti-Voice ひな形） → `~/.nihongo/profile.md`（または設定の「私の書き方」・`references/personal-profile.md`）
* 書き方メモの作成・プリセット・透明な1行学習 → `references/make-profile.md`
* 敬語が必要な文 → `references/keigo.md`
* 載る場所の記法（Markdown可否など） → `references/media.md`
* 構成・文の組み立て・句点のリズム・長さと中身の量・言葉選び → `references/craft.md`
* 表記・数字・読点の詳細ルールと例 → `references/orthography.md`
* 見出し・題名・件名・キャッチコピー → `references/titles.md`
* 推敲・重要文書・仕上げの点検 → `references/review.md`
* AIっぽい・不自然と言われた文の点検 → `references/ai-patterns.md`


## 生成の進め方

1. 目的・読み手・媒体・制約を把握し、本人名義の文なら `~/.nihongo/profile.md`（または設定メモ）を確認する。
2. 情報の不足・矛盾・未確認を特定し、必要に応じて構成と情報順を決める（短い返答は省略可）。
3. その場に合う語彙・文体・長さで書く。
   書き言葉の文書（報告書・ES・README・社外向け）では `references/register.md` を読み、動詞の選定と主語との対応をそろえる。
   長文（3段落以上・300字以上）や字数指定のある文書は、書く前に `references/craft.md` と `references/orthography.md` を読む。
   読点は「ないと読み違える所」と「長い前置きの後」にだけ打つ。
4. 書き終えたら、自分が足した水増し・敬語の上乗せ・余計なまとめを削除する。
   重要成果物は `references/review.md` で点検する。
5. 仕上げに Node.js が使える時は `node <skill-dir>/scripts/check-text.mjs fix 原文.md 出力.md 仕上げ.md`（または `node <skill-dir>/scripts/trim-commas.mjs`）で不要読点を外す（スピーチ・読み上げ原稿には使わない）。


## 推敲の進め方

* 原文の意図・事実・声を把握し、つまずき・誤解・明確な誤りだけを直す。
  重要な推敲や長い文章・読点が気になる時は `references/review.md`・`references/craft.md`・`references/orthography.md` も読む。
  表記差（子ども/子供）、同義言い換え（行う/する）、区切りの好みだけでは直さない（不要読点の削除は直す理由になる）。
* 書き手の意図的な誇張・強調（大幅に、全力で等）、仕組みの言い回し（静かに壊れる等）、意見文・記事の主張としての結論は残す。
  直す所が無くても原文を全文返し、一言添える。
  意味が変わり得る所は確認か注記にする。
* 推敲後、否定・条件・例外、数値・日時、主体、求める強さ（必須・お願い・任意）、確かさ（予定・推定・気持ち）、程度が原文から変わっていないか照らす。
* Node.js が使える時は `node <skill-dir>/scripts/check-text.mjs` の `diff` / `fix` / `git`（例：`node <skill-dir>/scripts/check-text.mjs fix 原文.md 直した文.md 戻した文.md [--request 依頼.md]`、Anti-Voice 検査は `node <skill-dir>/scripts/check-text.mjs diff 原文.md 直した文.md --auto-profile`）で意味のズレ検査・自動復旧・読点整理・禁止表現チェックをまとめて行う（スピーチ・読み上げ原稿は `--no-trim-commas`）。
* 戻った文が周囲と合わなければ、保護された語を残して整え、戻りが出なくなるまで再実行する。
  「残っている候補」が出たら原文と読み比べ、約束語（必ず・のみ・まで）や否定・条件が消えていれば戻す。


## 出力の姿勢

* 頼まれた物だけを返す（見出し構成なら見出しだけ、訳なら訳だけ）。
  求められていない「改善しました」「以下に示します」や定型のまとめを付けない。
* 短い会話には短く返し、重要な成果物は必要なだけ深く設計する。
  この資料の中だけで使う言葉（Kernel、箱、段など）を出力に使わない。


## フックによる自動チェック

`check-text.mjs` はフックとして動かせるので、トークンを使わずに編集のたびにチェックできる。
フックはエージェントの設定を変えるため、ユーザーに頼まれた時だけ設定する。

| ファイル                                                                | イベント                                         | 動作                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [claude-code-git-hook.json](examples/hooks/claude-code-git-hook.json)   | `Edit` と `Write` の `PostToolUse`               | 編集のたびに `check-text.mjs git --auto-profile --hook` を実行する。変更された `.md` と `.txt` ファイルを `HEAD` と比べ、日付・数字・否定・「必ず」などの語が変わった時や、プロフィールの「絶対に言わない表現」の語が現れた時に、終了コード2で終わってエージェントに指摘を読ませる。 |
| [claude-code-lint-hook.json](examples/hooks/claude-code-lint-hook.json) | `Write` と `Edit` の `PreToolUse`、および `Stop` | `.md`・`.txt`・`.tex` ファイルを保存する前と、各返答の終わりに `check-text.mjs lint --hook` を実行する。「正本」「確かめ」のようなAIらしい言葉を含む文を止めて書き直しを求める。同じ文を止めるのは2回まで。                                                                          |
| [codex-lint-hook.json](examples/hooks/codex-lint-hook.json)             | `PreToolUse` と `Stop`                           | Codex 向けの同じ lint チェック。`apply_patch` による編集も読む。                                                                                                                                                                                                                     |

設定の手順：

1. ファイルの `hooks` ブロックを設定ファイルにコピーする。
   Claude Code では、すべてのプロジェクト用は `~/.claude/settings.json`、1つのリポジトリ用は `.claude/settings.json` に入れる。
   Codex では `~/.codex/hooks.json` に入れ、初回の実行時に Codex がフックの承認を求める。
   既に `hooks` ブロックがある時は、置き換えずにまとめる。
2. `command` のスクリプトのパスを確認する。
   例はユーザー単位のインストールを前提にしており、Claude Code では `~/.claude/skills/ja-writing-guard/`、Codex では `~/.agents/skills/ja-writing-guard/` に置く。
   Claude Code でプロジェクト単位にインストールした時は、代わりに `node "$CLAUDE_PROJECT_DIR"/.claude/skills/ja-writing-guard/scripts/check-text.mjs` を使う。
3. 追跡中の Markdown ファイルの時刻を変えるなど小さな編集を試し、フックが報告することを確認する。

* git フックには git リポジトリが必要で、リポジトリ外のファイルには何も報告しない。
* lint フックは一時フォルダに小さな状態ファイルを置き、同じ文を止めるのを2回までにする。


## 毎回読む短いルール

このスキル全体が読み込まれない場所のために、2つのファイルに短いルールを入れてある。
常に適用するルールや、チャットアプリに貼るルールをユーザーが求めた時だけ案内する。

* [ALWAYS.md](ALWAYS.md) は、コーディングエージェントで毎回の返答に読み込む最小限のルール。
  Claude Code にユーザー単位でインストールした時は、`~/.claude/CLAUDE.md` に `@~/.claude/skills/ja-writing-guard/ALWAYS.md` の1行を追加する。
* [WEB.md](WEB.md) は、同じルールを ChatGPT や Claude のカスタム指示・プロジェクト指示の欄に貼る用にしたもの。
  ユーザーが自分のルールを書き足す欄もある。


## クレジット

このスキルは、[`AnIT012/nihongo`][nihongo] v3.2.1（コミット `12044c3`）の `nihongo` スキルを元にしている。
元のスキルは MIT ライセンスで公開されており、ライセンスは [LICENSE](LICENSE) にある。

元のスキルからの変更点：

* スキル名を `nihongo` から `ja-writing-guard` に変更し、フロントマターに英語の説明、ライセンス、元のリポジトリへのリンクを追加した。
  説明の日本語部分は、`ja-polisher` と重ならないよう、推敲の対象をユーザー自身のメッセージに限っている。
* Python スクリプトを、Node.js の組み込みモジュールだけを使う ES モジュールに移植し、ルールファイルの名前をケバブケースに変更した。
  `nihongo-check`（`cli.py`）は `check-text.mjs` になった。
* MCP サーバー（`nihongo-mcp`）、提案の受信箱、`doctor` コマンドは移植していない。
  そのため、このファイルにはそれらが無くても動く手順だけを残している。
* この `SKILL.md` と `references/make-profile.md`、`references/orthography.md`、`references/personal-profile.md` は、Python スクリプトの代わりに Node.js スクリプトを示している。
  `references/make-profile.md` では、「nihongo」と書いていた所も「このスキル」に変えた。
* Prettier と markdownlint で、`WEB.md` と `references/` のすべてのファイルを、文言を変えずにリポジトリの書式（`*` の箇条書き、桁をそろえた表など）に整えた。
* `examples/hooks/` は、元の Claude Code と Codex のフック例を、Node.js で `check-text.mjs` を実行するように変更したもの。
  GitHub Actions の例は含めていない。
* プロフィールは引き続き `~/.nihongo/profile.md` に置くため、元のスキルで作ったプロフィールもそのまま使える。
* `ALWAYS.md` と `WEB.md` の題名は、`nihongo` の代わりに `ja-writing-guard` と書き、バージョン番号を外した。
  元の README にあった両ファイルの説明は、「毎回読む短いルール」の節に置き換えた。
* `references/review.md` の見出し「Quality Review」を「品質の点検」に変更した。
* この `SKILL.md` の日本語の文は、文言を変えずに、リポジトリの書式に合わせて1行1文にした。
* 「フックによる自動チェック」「毎回読む短いルール」「クレジット」の節はこのスキルで追加したもので、日本語で書いている。

[nihongo]: https://github.com/AnIT012/nihongo
