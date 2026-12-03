# Osiris harness QA report

The walkthrough checked private workspace and profile retrieval after reauthentication and then forced one provider outage. The running API returned the same identity, session ID, and title that PostgreSQL held. The outage saved no chat messages and settled one failed dispatch. A separate invalid-input check exposed a session creation defect. The correction distinguishes an omitted ID from an explicit `null`.

## Revision and fixtures

| Item | Selected value |
| --- | --- |
| Baseline commit | `dfccd215cf3e91dc60705f69649729aa0ad27ede` (`master`, no tag at this commit) |
| Retest source | Baseline plus the QA changes in this checkout. Corrected `WorkspaceRepository.php` Git blob `fcf9d6d2e893b3fab4c39e6948adfb7935981b98`. |
| OpenAPI | API revision `3.0.0`, OpenAPI `3.1.0`, Git blob `64b992e15cd145d2b42dda6458c399e8be23c10b`. The retest uses the same contract. [OpenAPI](openapi.yaml) |
| Saved Postman collection | Git blob `94d115eae1c43bf5bb966353ed791d09473d4c89`. [Owner workflow](../requests/Osiris.local.postman_collection.json) |
| Run date and host | December 2, 2026 EST (December 3 UTC), Windows PowerShell `5.1.26100.9818`, Docker Engine `29.8.0`, Compose `5.5.1` |

`test.ps1` starts the project PHP API and PostgreSQL 16 on a disposable internal Docker network. It applies the schema, migrations `001`–`011`, and app-role grants to two databases. Only the populated database receives the checked-in demo seed. The script provisions `demo_one` and `demo_two` as owners, `qa_member` as a member, `qa_viewer` as a viewer, `qa_admin` as an admin, and `qa_empty` in the unseeded database. The API uses `osiris_app`. The test runner uses a separate lab database connection to check committed rows. [Lab runner](../test.ps1) · [Seed SQL](../database/seeds/demo.sql)

The walkthrough uses real PHP request handling, authentication, HTTP transport, response serialization, dispatch accounting, and PostgreSQL writes. A private HTTP fixture takes the place of the Ollama server. It sends a `503` with a private diagnostic marker. The OpenAI key is a synthetic value used only to verify account-scoped storage. The lab has no paid inference. GitHub is offline except for explicit fixture-mode requests in the broad suite. [HTTP/SQL cases](../scripts/test-workspace-api.py) · [Ollama fixture](../scripts/test-ollama-transport.py)

## Demonstration

### Plan and run the persisted workspace case

1. **Plan WSP-01/WSP-05.** Sign in as `qa_member`, create a private session titled `QA persisted harness session` and expect `201`. Sign out. Expect `401` with the old cookie. Sign in again and expect `200` for `/auth/me` and for the saved session URL. Compare the returned profile and session with the rows in `users` and `sessions`. Expect a second owner to get `404` on that same URL.
2. **Run `./test.ps1 -Harness`.** Read the lines beginning `PLAN` and `PASS WSP-01` or `PASS WSP-05`. The new login returned `usr_qa_member`, `qa_member`, and `member`. The stored session kept its ID and title, and PostgreSQL showed `owner_id=usr_qa_member` and `project_id=NULL`. The second owner and viewer saw `404`, and an attempted rename by the second owner left the title intact. See the request IDs in the [HTTP evidence](evidence/osiris-harness-http.txt).
3. **Run the outage in the same walkthrough.** The selected Ollama fixture received one dispatch and answered `503`. Osiris returned `502 ai_upstream_failure` with a matching request ID in the header and body. The public response and its recovery page omitted the private marker. The messages endpoint and SQL both showed zero turns. `chat_dispatches` had one failed Ollama row with both message IDs null, and the budget showed one spent unit and zero reserved. The recovery link did not dispatch again. This exercises the declared `chatInSession` failure policy. [Chat policy](openapi.yaml#L1016) · [Budget policy](../README.md#external-services-and-configuration)

### Show the defect, correction, and retest

**WSP-06** expected `POST /sessions` with `{"id":null,"title":"Invalid explicit ID"}` to return `422`. `CreateSession.id` is optional and string-valued when present. On the baseline, the request returned `201` (`e55ab10a89e48b6f`) and inserted one session row and one insert audit event. The test failed with exit `1`. [CreateSession schema](openapi.yaml#L2070) · [Before and after transcript](evidence/osiris-harness-http.txt)

`WorkspaceRepository::create` previously used null coalescing, so explicit `null` selected a generated ID. It now checks whether the key exists and passes the supplied value into the existing ID validator. The retest returned `422` in JSON (`aeee44cc30b6652a`) and YAML (`ee2cc9fd97085206`). Both session and insert audit counts held steady. The walkthrough created a session with its ID omitted. The broad suite exercised valid explicit IDs through the shared creation path. [Correction](../backend/src/WorkspaceRepository.php#L139) · [Regression](../scripts/test-workspace-api.py#L1256)

## Requirements and named checks

| Case | Expected result under the contract | Evidence |
| --- | --- | --- |
| WSP-01 · Persisted profile | `/auth/me` gives `200` for the new login with the exact stored ID, username, and role. Revoked cookie gives `401`. | [`harness_demo`](../scripts/test-workspace-api.py#L1272), [`pages_and_identity`](../scripts/test-workspace-api.py#L157) |
| WSP-02 · Item and populated list | `ses_101` is `200` with `Investigate crash`. The unpaged owner list is `200`, a plain array of three seeded rows matching SQL. | [`harness_demo`](../scripts/test-workspace-api.py#L1272), [`pages_and_identity`](../scripts/test-workspace-api.py#L157) |
| WSP-03 · Empty list | The migrated, unseeded database returns `200 []` for its member's unpaged sessions. | [`harness_demo`](../scripts/test-workspace-api.py#L1272), [`pages_and_identity`](../scripts/test-workspace-api.py#L157) |
| WSP-04 · Missing item and bad query | A missing ID gives structured `404`. `limit=0` gives `400`. Error IDs agree with headers. | [`harness_demo`](../scripts/test-workspace-api.py#L1272), [`collections`](../scripts/test-workspace-api.py#L270) |
| WSP-05 · Private workspace and roles | Create gives `201` and reload `200`. Another owner and a viewer get `404` on the item and cannot list it. Other-owner write gives `404`. The broad run also checks admin isolation and a viewer's `403` on a visible public item write. | [`harness_demo`](../scripts/test-workspace-api.py#L1272), [`standalone_sessions`](../scripts/test-workspace-api.py#L684), [`crud_and_formats`](../scripts/test-workspace-api.py#L300) |
| WSP-06 · Invalid ID and ownership field | Unknown `ownerId` and explicit null `id` give `422`. Rejected operations leave title, owner, session count, and insert audit count intact. Omission and valid explicit IDs succeed. | [`harness_demo`](../scripts/test-workspace-api.py#L1272), [`reject_explicit_null_session_id`](../scripts/test-workspace-api.py#L1256), [`crud_and_formats`](../scripts/test-workspace-api.py#L300) |
| LLM-01 · Saved provider profile | `/api/runtime` gives `200` and shows the member's configured and disconnected state after reauthentication. Another owner stays unconfigured. The database holds a sealed credential and the API returns configuration metadata. | [`harness_demo`](../scripts/test-workspace-api.py#L1272), [`chat`](../scripts/test-workspace-api.py#L634), [`sdk_login_isolation`](../scripts/test-workspace-api.py#L1221) |
| LLM-02 · Safe provider outage | One fixture `503` maps to public `502 ai_upstream_failure`. The API omits upstream detail and writes zero chat turns. SQL shows a failed dispatch with the reservation settled. Recovery causes no retry. | [`harness_demo`](../scripts/test-workspace-api.py#L1272) |
| LLM-03 · Atomic persistence | A simulated second insert failure gives `422`, leaving no turns or insert audit entry. With the trigger removed, the same request gives `200` and both turns read back from API and SQL. | [`synthetic_chat`](../scripts/test-workspace-api.py#L1101) |
| PM-01 · Saved owner workflow | Run all requests in order. Expected successes and documented `400`, `401`, `403`, `404`, `406`, `415`, `422` pass. Cleanup restores fixture row counts. Dispatch count is zero. | [Newman evidence](evidence/postman-owner-workflow.txt) |

The named HTTP cases live in the [OpenAPI-validating integration suite](../scripts/test-workspace-api.py). The [Postman collection](../requests/Osiris.local.postman_collection.json) adds an independent client run against a fresh fixture database.

The focused retest exited `0` after 38 HTTP exchanges and 31 main API log correlations. The full retest exited `0` after 699 exchanges and 521 correlations. The log check matched the request IDs and looked for the synthetic password, key, session cookies, CSRF tokens, and prompt. [Integration results](evidence/osiris-harness-http.txt)

## Unit tests, coverage, and Postman

The focused PHP run covered provider handling, model catalog, and workspace policies. It passed 124 checks. A 240-character SDK model ID was accepted and a 241-character ID was rejected. A malformed provider reply and an upstream `503` returned sanitized errors. The credential checks exercised binding ciphertext to its owner and provider. The separate Bun router suite passed 26 tests, including no silent provider fallback. [Unit and coverage output](evidence/llm-unit-coverage.txt)

Xdebug `3.5.3` on PHP `8.4.28` measured distinct executable lines reached at least once across the three focused PHP processes. For example, `AIProvider.php` reached `63/169` lines (`37.28%`), `ModelToolsProtocol.php` reached `110/112` (`98.21%`), and `WorkspaceRepository.php` reached `11/200` (`5.50%`). The repository unit coverage comes from isolated validation paths. The separately run HTTP suite exercised database behavior without coverage instrumentation. [Per-file denominators and unit output](evidence/llm-unit-coverage.txt)

Newman `6.2.3` ran the full saved Postman collection using `Osiris.qa.postman_environment.json` with a generated password and a dynamic loopback URL. It reported **33 requests, 41 passed assertions, and zero failures**. The non-2xx responses above passed their assertions. The first setup attempt failed before Newman because Docker did not publish the port on an internal network. The corrected runner uses a disposable bridge, publishes only the API to loopback, and runs the API with provider access disabled or unconfigured. The corrected run exited `0`. The Node `DEP0176` warning was nonfatal. [Newman output and cleanup SQL](evidence/postman-owner-workflow.txt)

## Reproduce

Use the checkout containing the QA changes. From the repository root in Windows PowerShell, with Docker Desktop using Linux containers and Node/npm available for Newman, run:

```powershell
git rev-parse HEAD
git rev-parse HEAD:docs/openapi.yaml
.\scripts\run-llm-unit-coverage.ps1
.\test.ps1 -Harness
.\test.ps1
.\requests\run-postman-qa.ps1
```

`-Harness` selects the short API walkthrough after standard lab setup and unit checks. The full run adds the other HTTP/SQL cases. The Postman runner fills the [environment template](../requests/Osiris.qa.postman_environment.json) in a temporary file and runs the saved requests with the cookie jar. Docker and npm may need network access for images and dependencies. The scripts remove their temporary databases and containers. The test accounts and keys are generated for the lab, independently of the operator configuration.

GitHub Actions runs the same walkthrough with `./test.ps1 -Shard Harness`. Coverage, the saved Postman collection, broader HTTP cases, and Chromium each run on their own jobs. See the [shard commands](workspace-verification.md#run-a-ci-shard-locally) for local replay.

The local CI rollout replay passed all six shards. Workspace completed 439 HTTP exchanges, Providers completed 274, and Harness completed 38. Chromium passed the workspace and GitHub drawer walkthroughs. Newman passed 41 assertions across 33 requests, and the focused coverage replay passed 124 checks. The workflow passed `actionlint`.

To reproduce the failing case, create a temporary detached worktree of `dfccd215cf3e91dc60705f69649729aa0ad27ede`. Copy in only `test.ps1`, `scripts/test-workspace-api.py`, and `scripts/test-ollama-transport.py` from the QA checkout. Run `./test.ps1 -Harness` in that worktree and look for `expected (422,), got 201` and the two SQL deltas. Run the same command in the corrected checkout to observe both `422` responses and zero insert deltas. [Before and after evidence](evidence/osiris-harness-http.txt)

## Blocked and not run

- Live inference, provider account sign-in against external services, and live GitHub calls were outside this synthetic run. The outage verifies the direct adapter and public API contract for the injected failure. Router failure mapping passed at unit scope.
- The coverage driver instrumented only the focused PHP suite. Main API request-log correlation covers the ordinary API listener. The separate provider-fixture listener is checked through HTTP response IDs, fixture request count, and PostgreSQL assertions.
- The Postman desktop GUI and an operator restart with a retained volume were outside the local runs. Persistence here means committed state read through a new authenticated session.
- The external Project guide and published assessment instructions were unavailable in the checkout. This report follows the supplied checklist and repository contract. Course submission, publication, and independent sign-off were not verified.
