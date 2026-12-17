# Shopping Price Hub — multilingual product translation structure

Branch: `feature/shopping-price-hub`
Scope: Etap B, Krok 2 (design only; no runtime behavior or database schema changes).

## Goals and invariants

- Keep one canonical `shopping_products` row and one stable product ID.
- Keep every price observation and barcode association attached to that same product ID.
- Support exactly the application languages `pl`, `fr`, `en`, and `de` in this feature.
- Store at most one effective display name per product and target language.
- Distinguish generated names from names manually corrected by the user.
- Recalculate generated names after a canonical-name edit without overwriting manual corrections.
- Perform translation locally in the application container. No remote endpoint, API key, external service, or runtime network request.

## Proposed persistence model

### 1. Canonical source language

Add `name_language` to `shopping_products` in a later schema/migration step.

- SQLite text column.
- Allowed values: `pl`, `fr`, `en`, `de`.
- Default: `fr`, matching the existing French-first product entry experience; all create/update paths must explicitly pass the active app language when known.
- Existing rows are backfilled to `fr` as a safe deterministic default. This is metadata only; it does not rewrite existing names or price history.

The canonical `name` remains the user's source-language name. It is not copied into the translations table for its own language.

### 2. `shopping_product_translations`

One child row for each translated language:

| Column | Type | Rules |
| --- | --- | --- |
| `id` | TEXT | Primary key, generated with the existing `generateId` helper |
| `product_id` | TEXT | NOT NULL, FK to `shopping_products.id`, ON DELETE CASCADE |
| `language` | TEXT | NOT NULL, one of `pl`, `fr`, `en`, `de`; must differ from the product's source language at write time |
| `name` | TEXT | NOT NULL, trimmed, non-empty, maximum 160 characters |
| `source` | TEXT | NOT NULL, either `automatic` or `manual` |
| `source_name_hash` | TEXT | Nullable; hash/version marker of the canonical source name used for automatic generation |
| `created_at` | INTEGER | NOT NULL |
| `updated_at` | INTEGER | NOT NULL |

Constraints and indexes:

- Unique index on (`product_id`, `language`): one translation per target language.
- Index on (`language`, `name`) for language-specific lookup.
- Foreign key cascade removes translations with their canonical product.
- Language and source values are validated in application code and constrained in SQLite where migration conventions allow.
- The owner is derived through the parent product; do not duplicate `user_id` in this child table.

### Why use a child table rather than four columns

A normalized child table avoids schema changes when adding another supported language, keeps provenance beside each translated value, and supports language-aware search without changing product identity. Four fixed columns would make manual/automatic provenance and future language expansion awkward.

## Write and recalculation rules

### Create

1. Create or resolve the canonical product using the existing product matching rules.
2. Record the canonical name and its source language.
3. Generate translations for the other three supported languages locally.
4. Insert generated rows with `source='automatic'` and a marker for the exact canonical source name.
5. If the product already exists, do not create a second product or overwrite its manual translations.

### Edit canonical name

Within the same database transaction as the product update:

1. Update `shopping_products.name` and `name_language` on the existing product ID.
2. For each non-source language, regenerate only rows whose `source='automatic'`.
3. Never overwrite a row whose `source='manual'`.
4. If the source language changes, remove the now-redundant translation row for that new source language; preserve other manual translations and regenerate only automatic ones.
5. Do not insert, update, reorder, or delete price observations, barcode associations, receipts, or receipt snapshots.

### Edit a translated name manually

- Upsert the row for the chosen target language with `source='manual'`.
- Clear `source_name_hash` because the value is no longer controlled by the automatic generator.
- A later canonical-name edit must leave this value untouched.
- Provide an explicit “reset to automatic translation” action in a later UI step; it changes the row back to generated content.

### Regeneration and errors

- Translation generation must be deterministic and synchronous/local.
- A missing dictionary entry must not produce a guessed or misleading translation. Use a documented fallback policy: keep the canonical name as a temporary display fallback and mark that target as not generated, rather than persisting a false translation.
- Dictionary/rule versioning belongs in the translator module, not as a user-visible dependency.
- Translation failures must not prevent saving the canonical product name. Generated rows may be retried on a subsequent edit or explicit regeneration.

## Read and display rules

- Resolve the display name by requested application language:
  1. canonical name if requested language equals `name_language`;
  2. saved translation for requested language;
  3. canonical name as fallback if no translation exists.
- API responses should return the canonical fields plus a language-keyed translation collection; callers must retain `id` as the identity.
- Do not replace `name` in persistence or mutate historical receipt snapshots according to the current UI language.
- Product detail/editor UI should show the canonical name and allow editing the translated values separately.

## Search, matching, and sharing

- Search the canonical name, brand, and saved translations in the same set of catalog owners already permitted by the current catalog-sharing rules.
- Duplicate matching may compare incoming text against canonical names and translations, but must return the canonical product row and ID.
- Keep barcode priority and existing brand/package-size safeguards.
- Receipt ingestion must use the same alias-aware matcher before creating a product.
- Do not make translations globally visible if the parent product is not visible to the requesting user.

## API contract proposal for later integration

- Create/update product accepts optional `nameLanguage` and `translations`.
- `translations` is a list of { `language`, `name`, `source`? } values; clients may submit manual edits only. The server remains authoritative for automatic values and provenance.
- Product reads include `nameLanguage` and a language-keyed translation list.
- Search results include canonical `id`, canonical `name`, and optionally the resolved display name for the requested language.
- The server validates supported language codes, string lengths, non-empty names, ownership, and catalog visibility. Clients cannot mark arbitrary text as `automatic`.

## Migration and rollout plan

1. Add `name_language` to `shopping_products` with a deterministic `fr` backfill.
2. Create `shopping_product_translations` and its unique/search indexes.
3. Update Drizzle schema and migration journal/snapshot using the repository's migration workflow.
4. Deploy code that can read the new fields with fallback behavior; existing records remain usable.
5. Populate translations locally when products are created or edited. Existing catalog rows can be backfilled in a later bounded batch, without touching price history.

No migration is included in this design-only step.

## Acceptance criteria for implementation

- A product has one canonical ID regardless of language.
- A product created in each of PL/FR/EN/DE records the correct source language.
- At most one translation exists per product/language.
- Automatic translations are recalculated after canonical-name edits.
- Manual translations survive canonical-name edits byte-for-byte.
- Changing the source language does not create duplicate products.
- Search and receipt matching find translated names but return the canonical product ID.
- Catalog-sharing permissions apply equally to translated lookup.
- Price history and barcode associations remain unchanged after all name edits.
- The translation path makes no network requests and requires no API key.
