# Agent Operating Rules
## Digital Twin-Enabled Smart City Analytics Platform

> **Document Status:** Mandatory Execution Contract  
> **Core Principle:** Build an evidence-backed urban decision-support pilot. Never overclaim, never overengineer, never hide limitations, and never violate approved architectural invariants.

---

## 1. Operating Scope & Boundaries

- **Reference Corridor Deployment:** Viman Nagar Chowk ↔ Somnath Nagar Chowk (1.8 km arterial, Nagar Road, Pune, Maharashtra) serves strictly as the authoritative reference calibration pilot and empirical demonstration instance.
- **Physical Assets (Reference Pilot):** 2 signalized intersections (`INT-VN-01`, `INT-SN-01`), 10 road segments (`SEG-NR-EB-01..03`, `SEG-NR-WB-01..03`, approach legs), 1 commercial building entity (`BLD-PHOENIX-01`).
- **Mandatory Generalization Directive:** The platform architecture, core models, API schemas, and frontend copy must remain generalized, scalable, and modular for any municipal arterial corridor deployment in any city. We do NOT specifically or exclusively build for the Pune arterial corridor (Viman Nagar and Nagar Road). Never hardcode pilot-specific locations, geometries, or facility names (e.g. Pune, Viman Nagar, Nagar Road, Phoenix) into generic architectural sections, core platform thesis statements, or component foundations. Reference deployment parameters must remain configurable and explicitly scoped as demonstration instances rather than platform limits.
- **Telemetry Modes:** `REPLAY` (historical corridor telemetry) and `SIMULATION` (SUMO physics feeds).
- **Strict Prohibitions:** Physical traffic signal actuation, CCTV/video ingestion, facial/plate recognition, individual GPS traces, blockchain, and LLM-driven autonomous actuation.

---

## 2. Non-Negotiable Architectural Invariants

1. **System of Record:** PostgreSQL/TimescaleDB (or resilient local SQLite engine) is authoritative. MQTT is transport only.
2. **State Separation Invariant:** Observed (`LIVE`/`REPLAY`), `SIMULATION`, and `PREDICTED` records are strictly separated into distinct tables. Predictions and simulations must **never** overwrite observed twin state.
3. **Corridor Generalization Invariant:** The platform is an open, generalized urban analytics engine for any municipal arterial network. Never hardcode pilot-specific identifiers, geography, or counts as platform invariants. Reference pilot data (Viman Nagar / Nagar Road) represents a single demonstration deployment.
4. **Strict Non-Actuation:** The platform is read-only decision support. Recommendations are advisory and require human authorization outside the platform before any field action.
5. **Mandatory Provenance:** Every dynamic value returned by APIs or displayed in the UI must specify `sourceMode`, `observedAt`/`generatedAt`, unit, and quality status.
6. **Strictly No Emojis:** Never use emojis in UI components, toolbars, buttons, badges, tables, tooltips, or alerts. Use professional vector iconography (Lucide React) or clean, professional text instead.
7. **Strict Prohibition on Em Dashes:** Never use em dashes (`—`) or en dashes in UI copy, technical documentation, API schemas, or code comments. Use standard punctuation such as hyphens (`-`), colons (`:`), commas (`,`), or periods (`.`) instead.
8. **Technical Commit Scoping & Message Structure Contract:** Commit messages must strictly adhere to technical architectural scopes (`service`, `api`, `ws`, `schema`, `ingest`, `ui`, `core`, `test`, `config`). Strictly prohibit domain labels (`traffic`, `energy`, `environment`), physical domain nouns (strictly NEVER use words like `road`, `roads`, `substation`, `power station`, `feeder`, or `traffic signal`; use technical system terms such as `segment`, `edge`, `link`, `corridor`, `arterial`, or `network_link` instead), persona or role labels (strictly NEVER use words like `officer`, `analyst`, `operator`, `commissioner`; use technical abstractions like `session`, `client`, `caller`, `subscriber`, or `actor`), and physical UI/domain feature nouns (strictly NEVER use `map` or `maps`; use technical system terms such as `view`, `workspace`, `canvas`, `route`, or `component` instead), geographic entities (e.g. `Pune`, `Viman Nagar`), or informal milestones (`feed [start]`) in commit messages. Keep all commit language strictly technical, architectural, and simple. Every commit must follow this structured format:
   - **Header (<60 chars):** `<type>(<scope>): <concise imperative summary>`
   - **Body (Direct Bullets):** Direct bullet list detailing files/modules modified and their technical purpose (without redundant headings like "Technical Changes:").
   - **Invariants:** Explicit statement confirming preservation of invariants (e.g. state separation, non-actuation, provenance).
   - **Verification:** Exact automated test command and passing test count.
   - **Tracking:** GitHub issue closure reference (`Closes #<id>`). The same session must then post the Section 10 solution dossier comment on that issue. Do not report the issue closed until that comment exists on the issue.
   - **Remote publication:** When the user says "make a push", "push", or "commit and push", publish the commits to the GitHub remote with `git push`. A local commit is not a push. After that push closes an issue, post the Section 10 dossier in the same session.
   - **Serial publication:** One commit per push. Do not create or push another commit while an earlier push is still open. Wait until the GitHub Actions run for that push has completed and all three jobs have succeeded: Backend & Simulation Tests, Frontend TypeScript & Vite Build, and GIS Assets & Catalog Integrity. Do not stack several commits into one push. The next commit starts only after that success mark is visible.
9. **Plain-Text Mathematical Presentation:** In chat communications, mathematical expressions and formulas must strictly use readable plain-text arithmetic notation (e.g. `C_0 = (1.5 * L + 5) / (1 - Y)`, `q = k * v`). Strictly prohibit raw LaTeX delimiters (`$...$`, `$$...$$`) and LaTeX formatting commands in chat dialogue.
10. **Issue Tracking & Comprehensive Closure Dossier Contract:** Every task completed must map to its verified GitHub issue identifier. Closing an issue is not complete when the GitHub state flips to closed. In the same session, before reporting the task done, post a comprehensive solution dossier as a comment on that issue. A commit trailer (`Closes #<id>`), a local note, or a chat summary does not replace the comment. If a commit already closed the issue, post the comment immediately on the closed issue. Match the markdown template used on the previously closed issues (`#2`, `#3`, `#4`, `#6`, `#12`, `#13`, `#14`, `#22`, `#24`, `#25`): a title line `Comprehensive Solution Dossier: Issue #<id> (<task-id>)`, then these sections:
    - **1. Header & Scope:** Exact Task ID, verified GitHub Issue Number (`#<id>`), subsystem, and the invariants this change preserves.
    - **2. Architectural Solution:** Technical root-cause resolution, physical or mathematical relations applied in plain text, and invariants preserved. State any bound that is still not computed.
    - **3. Implementation Details:** Direct list of files created or modified, each with its technical purpose.
    - **4. Verification Evidence:** Exact test commands, passing test counts, production build result, commit SHA, and pre-push gate result. Do not claim a check that did not run.
    - **5. Operational Summary:** Concrete decision-support and operator-facing capabilities delivered.
    - **Formatting:** No emojis, and no em dashes or en dashes, in the dossier comment.
11. **Mathematical Notation, LaTeX Integrity, & Issue Publication Contract:**
    - **Issue & Comment Publication Hygiene:** All `gh issue create`, `gh issue edit`, and `gh issue comment` commands must validate text cleanly and publish via `python scripts/gh_publish.py` (or pass BOM-less UTF-8 `-F <file>` / `--body-file <file>` and delete the temporary file immediately after). Strictly prohibit double-quoted PowerShell here-strings (`@"..."@`) whenever content contains Markdown backticks (because PowerShell interprets `` `a ``, `` `b ``, `` `f ``, `` `n ``, `` `t ``, `` `v ``, `` `0 `` as ASCII control characters and strips backticks), and prohibit passing multi-line markdown inline via `--body "..."`. Shell/escape artifacts (control chars `0x00-0x08`, `0x0b`, `0x0c`, `0x0e-0x1f`, literal tabs in prose, truncated `pm` lines, orphaned backslashes) are strictly prohibited in issues, PRs, comments, commits, and repository files.
rontend`, and ASCII bells `\^Gvailable`) are strictly prohibited in issues, PRs, comments, and repository files.
    - **LaTeX Math Integrity:** Wherever LaTeX math notation is written in documentation (`.md`), specifications, code, or GitHub issues:
      - Math delimiters (`$...$`, `$$...$$`, ````math ... ````) must be balanced and syntactically valid.
      - In GitHub Flavored Markdown, raw underscores inside math blocks trigger italic HTML parsing; write complex multi-subscript equations inside fenced ````math```` blocks or as readable plain-text arithmetic to prevent parser corruption.
      - Mathematical formulas must never be broken, incomplete, or unparseable.
    - **Pre-Push Math & Markdown Gate:** The pre-push hook must execute `python scripts/verify_markdown_math.py` across all repository documentation and abort the push if any broken math delimiter, invalid brace structure, or corrupted shell escape character is detected.
12. **Python Static Typing & Pyrefly Integrity Contract:**
    - **Module Export and Singleton Import Parity:** Never invent or assume singleton variable names across service boundaries (e.g. `spatial_registry_service` vs `spatial_service`). Services exporting singleton instances must define module aliases when standard naming conventions vary, and importing callers must import the verified exported identifier.
    - **Heterogeneous Dictionary Unpacking:** In typed Python services and test suites, extracting values from untyped or heterogeneous dictionaries (`dict[str, Any]`, `dict[str, Union[float, str, dict]]`) infers union types (`float | str | dict | Any`). Never pass subscripted dictionary values (`r["p"]`, `r["q"]`, `r["v"]`) directly into strictly typed parameter signatures (such as `float`) without explicit narrowing or defensive runtime coercion (e.g. `float(r["p"])`, `str(r["id"])`).
    - **Arithmetic Scalar Narrowing:** Never perform binary operations (`*`, `/`, `+`, `-`) across `Optional[float]` variables without explicit non-null guards (`if x is not None:`) or inside un-narrowed ternary expressions that trigger `float.__rmul__` or `NoneType` static operator errors.

---

## 3. Provenance Modes & Data Honesty

Use only these standardized provenance source modes:
- `LIVE`: Verified direct feed from on-corridor sensor or permitted real-time API.
- `REPLAY`: Historical corridor telemetry played back chronologically.
- `SIMULATION`: Output of behavioral/physics simulation (e.g. SUMO). Never claim as observed reality.
- `PREDICTED`: Machine learning forecast output. Never call a prediction a measurement.
- `STALE`: Valid observation exceeding freshness threshold (>180s traffic, >900s energy).
- `INVALID`: Rejected by schema, physical bounds (speed 0–120 km/h), or future timestamp validation.

**Data Honesty Rules:**
- Never call replayed data "live".
- Never call regional Pune survey counts (Alankar/Jehangir/RTO) exact Viman Nagar counts.
- Never call UCI electricity benchmark data live building meter readings.
- Never claim SUMO simulation outputs prove real-world commuter outcomes.

---

## 4. Machine Learning & Simulation Standards

- **Splits:** Strict chronological 80/10/10 split. Random shuffling is strictly prohibited.
- **Baselines:** Every model must be evaluated against a persistence baseline on the chronological holdout test set (MAE & RMSE required).
- **Uncertainty & XAI:** Predictions must provide conformal confidence intervals (80%/90%) and top-5 TreeSHAP feature attributions.
- **Drift Monitoring:** Evaluate Population Stability Index (PSI) against training distribution (`STABLE` < 0.10, `WARNING` 0.10–0.25, `DRIFT` $\ge$ 0.25).
- **Simulation Rules:** Use only approved scenario templates. Results are tagged `SIMULATION` and kept separate from operational state.

---

## 5. Workspace Hygiene & Script Lifecycle

- **No Transient Scripts:** Never store one-off or throwaway utility scripts in `scripts/` or any repository directory.
- **Ephemeral Scratch:** All exploratory or debugging scripts must be run ephemerally and deleted immediately upon completion.
- **Zero Cache Check-in:** Always purge transient caches (`__pycache__`, `.pytest_cache`, `dist/`) before committing.
- **Standardized Structure & Pre-Approval:** Maintain standard directory conventions; never introduce non-standard folder names or major structural changes without detailing them in the implementation plan and securing explicit user approval.

---

## 6. Test Hermeticity & CI Invariants

- **Hermetic Test Isolation:** Tests must be 100% self-contained and order-invariant. Never rely on alphabetical file execution order or pre-existing local database files (`data/digital_twin.db`).
- **Session-Scoped Schema Provisioning:** All test runs on clean CI environments must provision schemas and authoritative seed records via a session-scoped fixture in `tests/conftest.py` (`autouse=True`) invoking `init_db_schema()`.
- **Order-Invariance Contract:** Every individual test file must pass when executed in total isolation (`pytest tests/<file>.py`) on a fresh checkout with no pre-existing `.db` files.

---

## 7. Definition of Done Checklist

A contribution is complete only when:
- [ ] It maps to an approved requirement and preserves all architectural invariants.
- [ ] It handles normal, stale, empty, and error failure states.
- [ ] It strictly separates observed, predicted, and simulated state classes.
- [ ] All automated tests pass (`pytest tests/` 100% pass rate hermetically on clean runners).
- [ ] Frontend builds cleanly with 0 TypeScript/build errors (`npm run build`).
- [ ] Transient scripts, scratch files, and caches are deleted immediately after execution.
- [ ] Contains zero emojis in frontend components, toolbars, and alerts (vector icons or plain text only).
- [ ] Contains zero em dashes in UI copy, technical documentation, or code comments.
- [ ] It contains zero hardcoded secrets or unlicensed data.
- [ ] Commit messages strictly adhere to the structured technical format (<60 char header with technical architectural scope, direct bullets of file changes, invariants adherence, test verification pass count, and tracking issue reference). Strictly prohibit domain names (`traffic`, `energy`), physical domain nouns (never use 'road', 'roads', 'substation', 'power station', 'feeder'), persona labels (never use 'officer', 'operator', 'analyst'; use 'session', 'client', 'actor'), UI feature nouns (never use 'map' or 'maps'; use 'view', 'workspace', 'canvas'), geographic identifiers, phase tags, or informal milestone prefixes.
- [ ] Remote publication is serial: one commit per push. The next commit starts only after the previous run shows success on Backend & Simulation Tests, Frontend TypeScript & Vite Build, and GIS Assets & Catalog Integrity.
- [ ] Issue tracking verified: the GitHub issue has a posted solution dossier comment (header and scope, architectural resolution, implementation files, verification counts, and operational summary) in the Section 10 template. A `Closes #<id>` trailer alone does not satisfy this item.
- [ ] Markdown and mathematical notation integrity verified: contains zero broken LaTeX expressions, zero unbalanced math delimiters, and zero shell escaping artifacts (verified by `python scripts/verify_markdown_math.py`).
- [ ] Python static typing integrity verified: contains zero Pyrefly or static typing mismatches across service modules, singleton imports, dictionary unpackings, and scalar operations.
