-- Older completed orders have no recorded check-in. Paid cancellations without a refund timestamp remain pending.
ALTER TABLE booking_order
 ADD COLUMN checked_in_at DATETIME NULL,
 ADD COLUMN no_show_at DATETIME NULL,
 ADD COLUMN refunded_at DATETIME NULL,
 DROP CHECK ck_order_status,
 ADD CONSTRAINT ck_order_lifecycle_status CHECK (
  status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED','CANCELLED','EXPIRED')
  OR (order_type='HOTEL' AND status IN ('CHECKED_IN','NO_SHOW'))),
 ADD CONSTRAINT ck_order_checked_in CHECK (
  (checked_in_at IS NULL AND status<>'CHECKED_IN')
  OR (checked_in_at IS NOT NULL AND order_type='HOTEL' AND confirmed_at IS NOT NULL AND status IN ('CHECKED_IN','COMPLETED'))),
 ADD CONSTRAINT ck_order_no_show CHECK (
  (no_show_at IS NULL AND status<>'NO_SHOW')
  OR (no_show_at IS NOT NULL AND order_type='HOTEL' AND confirmed_at IS NOT NULL AND status='NO_SHOW')),
 ADD CONSTRAINT ck_order_refunded CHECK (
  refunded_at IS NULL OR (order_type='HOTEL' AND status='CANCELLED' AND confirmed_at IS NOT NULL AND cancelled_at IS NOT NULL));

-- The cancellation and its mock refund are distinct events with the same final order status.
ALTER TABLE order_event
 ADD UNIQUE KEY uk_order_action (order_id,action),
 DROP INDEX uk_order_target,
 DROP CHECK ck_event_action,
 ADD CONSTRAINT ck_event_lifecycle_action CHECK (action IN ('CREATE','DEMO_PAY','CANCEL','EXPIRE','COMPLETE','CHECK_IN','NO_SHOW','DEMO_REFUND'));
