# Session title prompt

## 公共入口

`index.ts` 统一导出 `TITLE_PROMPT`；`lib/session-title.ts` 使用相对路径 `../tsgw/session-title` 经该公共入口导入，兼容 `lib/session-title.test.mjs` 的无别名配置 jiti 加载方式。生成请求与会话生命周期仍归宿主。

## Scope and implementation
Only the fork's title instruction lives here: retain transcript-supported task dates, periods and deadlines, express dates briefly, follow explicit corrections and never infer calendar dates without a reliable reference.

## External integration inventory
| File / function | Integration |
| --- | --- |
| `lib/session-title.ts` / `buildTitleRequest()` | Imports `TITLE_PROMPT` through the relative module entry `../tsgw/session-title` and appends it to the upstream bounded transcript. |

## Host dependencies and upgrade checks
Keep the upstream request builder, model/thinking selection, timeouts, transcript budget, usage accounting and auto-name route. No current-date injection, extra request or title post-processing. Changes to the upstream prompt contract require review of this text, not a copy of the generator.

## Verification
`node --test lib/session-title.test.mjs`（通过无别名配置的 jiti 加载宿主及模块入口，验证标题请求构造与生成行为）。
