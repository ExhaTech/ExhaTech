-- Quita el módulo Inventario: tablas D1 ya no se usan.
-- Las migraciones 0003–0007 se conservan porque ya pudieron aplicarse.

DROP TABLE IF EXISTS inventory_order_items;
DROP TABLE IF EXISTS inventory_orders;
DROP TABLE IF EXISTS inventory_purchase_items;
DROP TABLE IF EXISTS inventory_purchases;
DROP TABLE IF EXISTS inventory_products;
DROP TABLE IF EXISTS inventory_settings;
