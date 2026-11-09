CREATE TABLE ticket_product (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 scenic_id BIGINT UNSIGNED NOT NULL, name VARCHAR(64) NOT NULL, booking_notice TEXT NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'ENABLED',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(scenic_id) REFERENCES scenic_spot(id),
 UNIQUE KEY uk_ticket_name(scenic_id,name), INDEX ix_ticket_scenic(scenic_id,status),
 CONSTRAINT ck_ticket_status CHECK(status IN ('ENABLED','DISABLED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE ticket_inventory (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, ticket_product_id BIGINT UNSIGNED NOT NULL,
 use_date DATE NOT NULL, price_cents BIGINT UNSIGNED NOT NULL,
 total_count INT UNSIGNED NOT NULL, held_count INT UNSIGNED NOT NULL DEFAULT 0,
 sold_count INT UNSIGNED NOT NULL DEFAULT 0, sale_status VARCHAR(16) NOT NULL DEFAULT 'OPEN',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(ticket_product_id) REFERENCES ticket_product(id), UNIQUE KEY uk_ticket_date(ticket_product_id,use_date),
 CONSTRAINT ck_ticket_stock CHECK(held_count+sold_count<=total_count AND total_count<=1000000),
 CONSTRAINT ck_ticket_price CHECK(price_cents<=100000000),
 CONSTRAINT ck_ticket_sale CHECK(sale_status IN ('OPEN','CLOSED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE booking_order (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, order_no VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 user_id BIGINT UNSIGNED NOT NULL, client_request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 request_hash CHAR(64) CHARACTER SET ascii NOT NULL, order_type VARCHAR(16) NOT NULL,
 ticket_product_id BIGINT UNSIGNED NULL, room_type_id BIGINT UNSIGNED NULL,
 use_date DATE NULL, check_in DATE NULL, check_out DATE NULL,
 quantity INT UNSIGNED NOT NULL, amount_cents BIGINT UNSIGNED NOT NULL, product_snapshot JSON NOT NULL,
 contact_name VARCHAR(32) NOT NULL, contact_phone_cipher VARBINARY(256) NOT NULL,
 phone_key_version VARCHAR(16) NOT NULL, contact_phone_last4 CHAR(4) NOT NULL,
 payment_mode VARCHAR(16) NOT NULL DEFAULT 'DEMO', status VARCHAR(24) NOT NULL DEFAULT 'PENDING_PAYMENT',
 expires_at DATETIME NOT NULL, cancel_deadline DATETIME NOT NULL,
 confirmed_at DATETIME NULL, completed_at DATETIME NULL, cancelled_at DATETIME NULL,
 cancel_reason VARCHAR(255) NULL, expired_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(user_id) REFERENCES app_user(id), FOREIGN KEY(ticket_product_id) REFERENCES ticket_product(id),
 UNIQUE KEY uk_order_request(user_id,client_request_id), INDEX ix_order_user(user_id,created_at,id),
 INDEX ix_order_expiry(status,expires_at,id), INDEX ix_order_type(order_type,created_at), INDEX ix_order_confirmed(confirmed_at),
 CONSTRAINT ck_order_type CHECK(
  (order_type='TICKET' AND ticket_product_id IS NOT NULL AND use_date IS NOT NULL AND room_type_id IS NULL AND check_in IS NULL AND check_out IS NULL)
  OR (order_type='HOTEL' AND room_type_id IS NOT NULL AND check_in IS NOT NULL AND check_out IS NOT NULL AND ticket_product_id IS NULL AND use_date IS NULL AND DATEDIFF(check_out,check_in) BETWEEN 1 AND 14)),
 CONSTRAINT ck_order_quantity CHECK(quantity BETWEEN 1 AND 5),
 CONSTRAINT ck_order_status CHECK(status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED','CANCELLED','EXPIRED')),
 CONSTRAINT ck_order_mode CHECK(payment_mode='DEMO')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE order_inventory (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, order_id BIGINT UNSIGNED NOT NULL,
 ticket_inventory_id BIGINT UNSIGNED NULL, room_inventory_id BIGINT UNSIGNED NULL,
 inventory_date DATE NOT NULL, quantity INT UNSIGNED NOT NULL, unit_price_cents BIGINT UNSIGNED NOT NULL,
 state VARCHAR(16) NOT NULL DEFAULT 'HELD',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(order_id) REFERENCES booking_order(id), FOREIGN KEY(ticket_inventory_id) REFERENCES ticket_inventory(id),
 UNIQUE KEY uk_order_date(order_id,inventory_date), INDEX ix_line_ticket(ticket_inventory_id,state), INDEX ix_line_room(room_inventory_id,state),
 CONSTRAINT ck_line_product CHECK((ticket_inventory_id IS NOT NULL AND room_inventory_id IS NULL) OR (room_inventory_id IS NOT NULL AND ticket_inventory_id IS NULL)),
 CONSTRAINT ck_line_quantity CHECK(quantity BETWEEN 1 AND 5), CONSTRAINT ck_line_state CHECK(state IN ('HELD','SOLD','RELEASED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE order_event (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, order_id BIGINT UNSIGNED NOT NULL,
 from_status VARCHAR(24) NULL, to_status VARCHAR(24) NOT NULL, action VARCHAR(32) NOT NULL,
 actor_type VARCHAR(16) NOT NULL, actor_id BIGINT UNSIGNED NULL, reason VARCHAR(255) NULL,
 request_id VARCHAR(64) NOT NULL, created_at DATETIME NOT NULL,
 FOREIGN KEY(order_id) REFERENCES booking_order(id), UNIQUE KEY uk_order_target(order_id,to_status),
 INDEX ix_event_order(order_id,created_at,id),
 CONSTRAINT ck_event_action CHECK(action IN ('CREATE','DEMO_PAY','CANCEL','EXPIRE','COMPLETE')),
 CONSTRAINT ck_event_actor CHECK((actor_type='SYSTEM' AND actor_id IS NULL) OR (actor_type IN ('USER','ADMIN') AND actor_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
