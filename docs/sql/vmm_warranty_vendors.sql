-- =============================================================================
-- VMM CRM — Warranty / OEM vendor email master
-- =============================================================================
-- Used by the Warranty Vendor Emails screen and by escalation routing when a
-- complaint is logged with warranty_status = 'Under Warranty'.
--
-- Routing priority for normal cases stays unchanged:
--   manual override → store AMC vendor → OEM escalation matrix → FM fallback
-- For Under Warranty cases the order is:
--   manual override → this table → store AMC vendor → OEM matrix → FM fallback
--
-- Addresses are seeded only from the July 2025 workbook
-- ("VMM all data - July 2025 (4).xlsx") and the OEM escalation matrices already
-- encoded in src/auth/escalationMatrix.js. Brands with no known address stay
-- blank on purpose so an admin can add them from the UI.
--
-- Run this file after docs/sql/vmm_amc_vendors.sql. The CRM keeps working
-- without it by falling back to browser storage (vmm_warranty_vendor_master).
-- =============================================================================

CREATE TABLE IF NOT EXISTS `vmm_warranty_vendors` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `vendor_name`  VARCHAR(200) NOT NULL                COMMENT 'Brand / manufacturer from the Warranty step',
  `vendor_email` VARCHAR(255)     NULL                COMMENT 'Comma-separated addresses allowed',
  `vendor_phone` VARCHAR(100)     NULL,
  `aliases`      VARCHAR(500)     NULL                COMMENT 'Comma-separated alternate spellings',
  `source`       VARCHAR(200)     NULL                COMMENT 'Where the address came from',
  `is_active`    TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_warranty_vendor` (`vendor_name`),
  KEY `idx_warranty_active` (`is_active`)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  COMMENT='Warranty / OEM brand email master for Under Warranty routing';

-- -----------------------------------------------------------------------------
-- Seed data — INSERT IGNORE never overwrites an address an admin has edited.
-- -----------------------------------------------------------------------------
INSERT IGNORE INTO `vmm_warranty_vendors`
  (`vendor_name`, `vendor_email`, `vendor_phone`, `aliases`, `source`)
VALUES
  ('Adtech', 'ajay@adtechindia.in, reji@adtechindia.in', '9650706661, 9895714127', 'adtech,sensormatic', 'Sensomatic AMC list'),
  ('Blue Star', 'nadhelpdesk@bluestarindia.com', '1800 209 1144 / 1860 266 6666', 'bluestar', 'Blue Star escalation matrix'),
  ('Carrier', 'customersupport@carrier.com', '1800-3000-3545, 1800-1021-421', 'carrier', 'AC AMC list'),
  ('Cummins', 'meghana.borulkar@cummins.com', NULL, 'cummins', 'OEM escalation matrix'),
  ('Fuji Electric', 'support.fei@fujielectric.com', '078-1000-9955', 'fujielectric,fujitech', 'Fuji Electric escalation matrix'),
  ('Hitachi', 'corporateserve@jci-hitachi.com', '07947563202', 'jcihitachi,johnson,johnsoncontrols', 'JCI Hitachi escalation matrix'),
  ('Hublit', 'customer.care@hublit.com', '9289426248', 'hublit', 'All LED vendor escalation matrix'),
  ('Kirloskar', 'ashish.pandey@kirloskar.com', NULL, 'kirloskar', 'OEM escalation matrix'),
  ('KONE', 'rupesh.sanodiya@kone.com', '18001081234 / 18004254254', 'kone', 'KONE escalation matrix'),
  ('Krykard Atandra', 'customer.support@atandra.in', '+91 9025107000', 'atandra,krykard', 'KRYKARD / Atandra escalation matrix'),
  ('Renesola', 'varun.kumar@renesolaindia.com', '8130467555', 'renesola', 'All LED vendor escalation matrix'),
  ('Surya', 'info.eopl@theladdagroup.com', '9968862355', 'surya', 'All LED vendor escalation matrix');

-- -----------------------------------------------------------------------------
-- API contract
-- -----------------------------------------------------------------------------
-- Dev (Vite middleware in vite.config.js):
--   GET  /api/warranty-vendors           → { rows: [{ id, vendorName, vendorEmail, vendorPhone, aliases, source }] }
--   POST /api/warranty-vendors           → upsert one row { vendorName, vendorEmail, vendorPhone, aliases, source }
--   POST /api/warranty-vendors/import    → bulk upsert { rows: [...] }, response { success, imported }
--
-- Production PHP endpoints implemented in server/webhook/index.php:
--   vmm-warranty-vendors          (GET  list)
--   vmm-warranty-vendor-save      (POST single upsert)
--   vmm-warranty-vendors-import   (POST bulk upsert)
--   vmm-amc-vendors-import        (POST bulk AMC upsert)
--   vmm-warranty-vendor-save      returns { row } with aliases split into an array
--
-- The AMC bulk import writes to vmm_amc_vendors using the existing unique key
-- (store_code, service_type), so re-importing an updated sheet is safe. Bulk
-- imports preserve an existing email/phone when the CSV cell is blank.
-- -----------------------------------------------------------------------------
