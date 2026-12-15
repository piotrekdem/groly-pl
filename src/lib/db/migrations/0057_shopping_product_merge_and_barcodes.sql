CREATE TABLE shopping_product_barcodes (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES shopping_products(id) ON DELETE CASCADE,
  barcode TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX shopping_product_barcodes_user_barcode_unique ON shopping_product_barcodes(user_id, barcode);
--> statement-breakpoint
CREATE INDEX shopping_product_barcodes_product_idx ON shopping_product_barcodes(product_id);
--> statement-breakpoint
INSERT OR IGNORE INTO shopping_product_barcodes (id, user_id, product_id, barcode, created_at)
SELECT 'legacy-' || id, user_id, id, barcode, created_at FROM shopping_products
WHERE barcode IS NOT NULL AND trim(barcode) <> '';
--> statement-breakpoint
CREATE TABLE shopping_receipt_item_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receipt_id TEXT NOT NULL REFERENCES shopping_receipts(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  store_name TEXT,
  price REAL NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit TEXT,
  currency TEXT NOT NULL DEFAULT 'EUR',
  purchased_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX shopping_receipt_item_snapshots_receipt_idx ON shopping_receipt_item_snapshots(receipt_id);