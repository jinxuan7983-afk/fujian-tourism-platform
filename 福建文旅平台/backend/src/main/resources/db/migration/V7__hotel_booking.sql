CREATE TABLE hotel (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(100) NOT NULL, city VARCHAR(32) NOT NULL, scenic_id BIGINT UNSIGNED NULL,
 address VARCHAR(255) NOT NULL, latitude DECIMAL(9,6) NOT NULL, longitude DECIMAL(10,6) NOT NULL,
 description MEDIUMTEXT NOT NULL, cover_asset_id BIGINT UNSIGNED NOT NULL, gallery_asset_ids JSON NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(scenic_id) REFERENCES scenic_spot(id), FOREIGN KEY(cover_asset_id) REFERENCES file_asset(id),
 INDEX ix_hotel_public(status,city,id), INDEX ix_hotel_scenic(scenic_id,status,id),
 CONSTRAINT ck_hotel_status CHECK(status IN ('DRAFT','PUBLISHED','HIDDEN')),
 CONSTRAINT ck_hotel_coordinates CHECK(latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE room_type (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, hotel_id BIGINT UNSIGNED NOT NULL,
 name VARCHAR(64) NOT NULL, bed_description VARCHAR(100) NOT NULL, max_guests INT UNSIGNED NOT NULL,
 facilities VARCHAR(500) NOT NULL, cover_asset_id BIGINT UNSIGNED NULL, status VARCHAR(16) NOT NULL DEFAULT 'ENABLED',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(hotel_id) REFERENCES hotel(id), FOREIGN KEY(cover_asset_id) REFERENCES file_asset(id),
 UNIQUE KEY uk_room_name(hotel_id,name), INDEX ix_room_hotel(hotel_id,status,id),
 CONSTRAINT ck_room_status CHECK(status IN ('ENABLED','DISABLED')),
 CONSTRAINT ck_room_guests CHECK(max_guests BETWEEN 1 AND 20)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE room_inventory (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, room_type_id BIGINT UNSIGNED NOT NULL, stay_date DATE NOT NULL,
 price_cents BIGINT UNSIGNED NOT NULL, total_count INT UNSIGNED NOT NULL,
 held_count INT UNSIGNED NOT NULL DEFAULT 0, sold_count INT UNSIGNED NOT NULL DEFAULT 0,
 sale_status VARCHAR(16) NOT NULL DEFAULT 'OPEN',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(room_type_id) REFERENCES room_type(id), UNIQUE KEY uk_room_day(room_type_id,stay_date),
 CONSTRAINT ck_room_counts CHECK(total_count>=held_count+sold_count AND total_count<=1000000),
 CONSTRAINT ck_room_price CHECK(price_cents<=100000000),
 CONSTRAINT ck_room_sale CHECK(sale_status IN ('OPEN','CLOSED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
ALTER TABLE booking_order ADD CONSTRAINT fk_order_room FOREIGN KEY(room_type_id) REFERENCES room_type(id);
ALTER TABLE order_inventory ADD CONSTRAINT fk_line_room FOREIGN KEY(room_inventory_id) REFERENCES room_inventory(id);
