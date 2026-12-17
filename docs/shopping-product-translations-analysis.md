# Shopping Price Hub — multilingual product model analysis

Branch: `feature/shopping-price-hub`
Scope: Etap B, Krok 1 (read-only model inspection; no application/schema changes).

## Existing persistence model

- `shopping_products` is the canonical, user-owned product record. It has a stable text `id`, `user_id`, one primary `name`, optional `brand`, `barcode`, `unit`, and timestamps.
- `shopping_price_observations.product_id` references `shopping_products.id`. Price history is therefore attached to the product identity, not to its display name.
- `shopping_product_barcodes.product_id` also references the canonical product identity; multiple barcodes can already belong to one product.
- `shopping_receipt_item_snapshots` stores a historical `product_name` snapshot for receipt lines whose catalog product is removed. This is intentionally a receipt snapshot, not an alternative product identity.
- Existing migrations are sequential through `0057_shopping_product_merge_and_barcodes.sql`.

## Existing write and lookup paths

- `src/routes/api/shopping-hub/+server.ts`: GET assembles products and price histories by product ID; POST resolves a barcode or uses `findMatchingShoppingProduct` before inserting; PUT updates the existing product row by ID and optionally appends a price observation; DELETE snapshots receipt rows and deletes the product.
- `src/routes/api/shopping-hub/search/+server.ts`: searches visible catalogs by primary product name and brand, with catalog-sharing permissions applied by owner.
- `src/routes/api/shopping-hub/receipts/+server.ts`: receipt ingestion resolves each line against the owner's current catalog, creates a product only when no match is found, and stores each price observation against the resolved product ID.
- `src/lib/server/shopping-product-matcher.ts`: matching is conservative and language-neutral today. It normalizes Unicode, units/package sizes and brands, then compares the primary name; it has no concept of translated aliases.
- `src/routes/zakupy-ceny/+page.svelte`: the product editor currently edits the primary name, brand and unit and sends PUT to the same API. Product display and receipt labels currently use the primary name.

## Consequences for the approved architecture

1. Keep `shopping_products.id` as the single canonical identity. Do not create a product per language and do not change the foreign-key relationship used by price observations.
2. Store language alternatives as child records keyed to the canonical product ID (one row per product and language, for `pl`, `fr`, `en`, `de`). Enforce referential cleanup and uniqueness at the database level.
3. Each language row needs provenance distinguishing automatically generated text from a manually edited value. When the primary name changes, regenerate only automatic values; retain manual values exactly as entered. This makes the user's manual corrections durable and avoids replacing them during recalculation.
4. The local translation engine should be deterministic application code plus bundled food vocabulary/rules. No HTTP client, remote translation endpoint, API key, or external runtime dependency is needed or permitted.
5. Search and duplicate matching must consider the primary name and all saved aliases, but always return the same canonical product ID. Apply the same alias-aware resolution to normal product creation and receipt ingestion so imports do not create language-based duplicates.
6. Apply existing catalog-sharing permissions to alias lookup exactly as to the owning product. Do not expose aliases for products whose catalog is not visible to the requesting user.
7. Price observations, barcode associations, and receipt snapshots remain attached to their current entities. Editing names must not insert, move, or delete price observations. Receipt snapshots remain historical text.

## Implementation touchpoints for later steps

- Schema and next sequential Drizzle migration: `src/lib/db/schema.ts`, `src/lib/db/migrations/`, migration journal/snapshot metadata.
- Local dictionary and rule-based translator: a server-side module under `src/lib/server/`, with unit tests and no network access.
- Name recalculation and manual-override handling: product POST/PUT path in `src/routes/api/shopping-hub/+server.ts`.
- Alias-aware search: `src/routes/api/shopping-hub/search/+server.ts`.
- Alias-aware duplicate resolution: `src/lib/server/shopping-product-matcher.ts` plus receipt ingestion in `src/routes/api/shopping-hub/receipts/+server.ts`.
- Language-aware display and editable translations: `src/routes/zakupy-ceny/+page.svelte`.
- Keep the work confined to `feature/shopping-price-hub`; do not modify `main`, `polish-translation`, backup branches, or production deployments.

## Step 1 conclusion

The existing schema already provides the key invariant required by the user: one product ID owns all price observations. The safest extension is a normalized per-language alias table with an explicit manual/automatic provenance flag, plus alias-aware search/matching. No application code or database schema was changed during this inspection.
