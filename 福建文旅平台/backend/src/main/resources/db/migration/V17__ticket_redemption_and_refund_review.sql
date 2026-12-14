ALTER TABLE booking_order
 ADD COLUMN unused_at DATETIME NULL,
 ADD INDEX ix_order_ticket_usage (order_type,status,use_date,id),
 DROP CHECK ck_order_lifecycle_status,
 ADD CONSTRAINT ck_order_lifecycle_status CHECK (
  status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED','CANCELLED','EXPIRED')
  OR (order_type='HOTEL' AND status IN ('CHECKED_IN','NO_SHOW'))
  OR (order_type='TICKET' AND status='UNUSED')),
 ADD CONSTRAINT ck_order_unused CHECK (
  (unused_at IS NULL AND status<>'UNUSED')
  OR (unused_at IS NOT NULL AND order_type='TICKET' AND status='UNUSED'
      AND confirmed_at IS NOT NULL AND completed_at IS NULL
      AND unused_at=DATE_ADD(use_date, INTERVAL 1 DAY))),
 DROP CHECK ck_order_refund_requested,
 DROP CHECK ck_order_refunded,
 ADD CONSTRAINT ck_order_refund_eligibility CHECK (
  (refund_requested_at IS NULL AND refunded_at IS NULL)
  OR (status='CANCELLED' AND confirmed_at IS NOT NULL AND cancelled_at IS NOT NULL
      AND (order_type='HOTEL' OR (order_type='TICKET' AND cancelled_at<cancel_deadline))));

ALTER TABLE order_event
 DROP CHECK ck_event_refund_review_action,
 ADD CONSTRAINT ck_event_booking_action CHECK (action IN (
  'CREATE','DEMO_PAY','CANCEL','EXPIRE','COMPLETE','CHECK_IN','NO_SHOW','MARK_UNUSED',
  'REFUND_REQUEST','DEMO_REFUND','REFUND_REJECT'));
