-- Prior refunds may have a completion time without a recorded user request.
ALTER TABLE booking_order
 ADD COLUMN refund_requested_at DATETIME NULL,
 ADD CONSTRAINT ck_order_refund_requested CHECK (
  refund_requested_at IS NULL OR (order_type='HOTEL' AND status='CANCELLED' AND confirmed_at IS NOT NULL AND cancelled_at IS NOT NULL));

ALTER TABLE order_event
 DROP CHECK ck_event_lifecycle_action,
 ADD CONSTRAINT ck_event_refund_request_action CHECK (action IN (
  'CREATE','DEMO_PAY','CANCEL','EXPIRE','COMPLETE','CHECK_IN','NO_SHOW','REFUND_REQUEST','DEMO_REFUND'));
