ALTER TABLE booking_order
 ADD COLUMN refund_attempt INT UNSIGNED NOT NULL DEFAULT 0,
 ADD COLUMN refund_rejected_at DATETIME NULL;

UPDATE booking_order SET refund_attempt=1 WHERE refund_requested_at IS NOT NULL;

-- Keep existing payment expiry and terminal order snapshots intact.
UPDATE booking_order
 SET cancel_deadline=DATE_ADD(check_in, INTERVAL 1 DAY),
     product_snapshot=JSON_SET(product_snapshot, '$.cancelPolicyText',
       '演示住宿：未入住时可在入住日次日 00:00 前取消。已模拟支付的订单取消后，预订人可提交模拟退款申请。')
 WHERE order_type='HOTEL' AND status IN ('PENDING_PAYMENT','CONFIRMED')
   AND cancel_deadline=TIMESTAMP(check_in, '14:00:00');

ALTER TABLE booking_order
 ADD CONSTRAINT ck_order_refund_attempt CHECK (
  (refund_attempt=0 AND refund_requested_at IS NULL)
  OR (refund_attempt>0 AND refund_requested_at IS NOT NULL)),
 ADD CONSTRAINT ck_order_refund_rejected CHECK (
  refund_rejected_at IS NULL OR (refund_attempt>0 AND refunded_at IS NULL));

ALTER TABLE order_event ADD COLUMN refund_attempt INT UNSIGNED NOT NULL DEFAULT 0;

UPDATE order_event e JOIN booking_order o ON o.id=e.order_id
 SET e.refund_attempt=1
 WHERE o.refund_attempt=1 AND e.action IN ('REFUND_REQUEST','DEMO_REFUND');

ALTER TABLE order_event
 ADD UNIQUE KEY uk_order_action_attempt (order_id,action,refund_attempt),
 DROP INDEX uk_order_action,
 DROP CHECK ck_event_refund_request_action,
 ADD CONSTRAINT ck_event_refund_review_action CHECK (action IN (
  'CREATE','DEMO_PAY','CANCEL','EXPIRE','COMPLETE','CHECK_IN','NO_SHOW','REFUND_REQUEST','DEMO_REFUND','REFUND_REJECT')),
 ADD CONSTRAINT ck_event_refund_attempt CHECK (
  (action='REFUND_REJECT' AND refund_attempt>0)
  OR action IN ('REFUND_REQUEST','DEMO_REFUND')
  OR (action NOT IN ('REFUND_REQUEST','DEMO_REFUND','REFUND_REJECT') AND refund_attempt=0));
